import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { durableTurns, type DurableRef } from './durable-turns.js';
import { currentTurn, inTurn } from '../gateway/turn-identity.js';
import { retryable } from '../gateway/turn-idempotency.js';
import { withTenantCapacity } from './tenant-capacity.js';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { bullNamespace, redisNamespace, redisOptions } from '../../shared/redis-options.js';
import type { Message } from '../../shared/types.js';
import { AppError } from '../../shared/errors.js';
import { log } from '../../shared/logger.js';
import { decryptToken, encryptToken } from '../admin/encryption.js';
import type { OrchestratorService } from './orchestrator.types.js';

type Input = { turn?: string; caseId: string; tenantId: string; userId: string; content: string; requestId?: string; options?: Parameters<OrchestratorService['handleMessage']>[6] };
type Outcome = { message: Message } | { error: { status: number; code: string; message: string } };
type JobData = { inputRef: string } | { payload: string } | { probe: true } | { durable: DurableRef };
const payloadTTL = 3600;
type QueueMode = 'inline' | 'producer' | 'worker';

export async function createQueuedOrchestrator(service: OrchestratorService, redisUrl: string, mode: QueueMode, concurrency: number, name = 'support-ai-turns-v1', db?: PostgresJsDatabase, publishDurable = Boolean(db)) {
  const store = db && durableTurns(db, name);
  const connection = redisOptions(redisUrl);
  const namespacedQueue = bullNamespace();
  const namespace = redisNamespace();
  const queue = new Queue<JobData, string>(name, {
    ...namespacedQueue,
    connection: { ...connection, commandTimeout: 5000, maxRetriesPerRequest: 1, enableOfflineQueue: false }, defaultJobOptions: { attempts: 1, removeOnComplete: { age: 3600 }, removeOnFail: true },
  });
  const events = mode === 'worker' ? undefined : new QueueEvents(name, { connection, ...namespacedQueue });
  const redis = new Redis({ ...connection, keyPrefix: namespace ? namespace + ':' : '', commandTimeout: 3000, maxRetriesPerRequest: 1 });
  redis.on('error', () => log.error('Conversation cache unavailable'));
  const worker = mode === 'producer' ? undefined : new Worker<JobData, string>(name, async job => {
    if ('probe' in job.data) return 'ready';
    // Claims and queue events can outlive their retention window on an idle queue.
    // Keep conversation contents in expiring encrypted keys. Drain pre-upgrade jobs too.
    let payload: string | null;
    if ('durable' in job.data) {
      if (!store) throw new Error('Durable turn storage unavailable');
      const row = await store.load(job.data.durable);
      if (!row || row.outcome) return 'stored';
      payload = row.payload;
    } else {
      payload = 'payload' in job.data ? job.data.payload : await redis.get(job.data.inputRef);
    }
    const resultRef = `support:turn-result:${name}:${job.id}`;
    if (!payload) {
      // The previous worker may have persisted the outcome and died before BullMQ acknowledged it.
      if (await redis.exists(resultRef)) return resultRef;
      throw new Error('Queued request expired');
    }
    const input = JSON.parse(decryptToken(payload)) as Input;
    let outcome: Outcome;
    try {
      const ageMs = Date.now() - job.timestamp;
      if (ageMs > 30_000) log.warn('Conversation queue delayed', input.requestId, { ageMs, tenantId: input.tenantId });
      const message = await withTenantCapacity(redis, input.tenantId, Math.max(1, Math.ceil(concurrency / 2)),
        () => inTurn(input.turn, () => service.handleMessage(input.caseId, input.tenantId, input.userId, input.content, input.requestId, undefined, input.options)));
      outcome = { message };
    } catch (failure) {
      // A busy guard rejected this job before the conversation could execute. The saved input
      // remains eligible for dispatch after the crashed worker's short reservation expires.
      if ('durable' in job.data && failure instanceof AppError && failure.errorCode === 'ACTION_CONVERSATION_BUSY')
        throw failure;
      const error = failure instanceof AppError ? { status: failure.statusCode, code: failure.errorCode, message: failure.message }
        : { status: 500, code: 'TURN_PROCESSING_FAILED', message: 'The conversation turn could not be completed' };
      log.warn('Queued conversation turn failed', input.requestId, { errorCode: error.code });
      outcome = { error };
    }
    const encoded = encryptToken(JSON.stringify(outcome));
    if ('durable' in job.data) {
      await store!.finish(job.data.durable, encoded, 'error' in outcome && retryable(outcome.error.status, outcome.error.code));
      return 'stored';
    }
    if ('payload' in job.data) return encoded;
    await redis.eval("redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[2]); return redis.call('DEL',KEYS[2])",
      2, resultRef, job.data.inputRef, encoded, payloadTTL);
    return resultRef;
  }, { connection, ...namespacedQueue, concurrency, maxStalledCount: 1 });
  // BullMQ attaches a closing listener for each pending wait and removes it when that job settles.
  queue.setMaxListeners(0);
  const connectionFailed = () => log.error('Conversation queue connection failed');
  queue.on('error', connectionFailed);
  events?.on('error', connectionFailed);
  worker?.on('error', connectionFailed);
  await Promise.all([queue.waitUntilReady(), events?.waitUntilReady(), worker?.waitUntilReady()]);

  // BullMQ's age policy normally runs only when another job completes. Also retire
  // pre-upgrade job payloads and result events when an installation goes idle.
  let cleaning = false;
  async function pruneCompleted() {
    if (cleaning) return;
    cleaning = true;
    try {
      for (const state of ['completed', 'failed'] as const) {
        while ((await queue.clean(payloadTTL * 1000, 500, state)).length === 500) { /* next batch */ }
      }
      await redis.xtrim(queue.toKey('events'), 'MINID', String(Date.now() - payloadTTL * 1000) + '-0');
    } catch { log.warn('Could not expire old conversation queue entries'); }
    finally { cleaning = false; }
  }
  const cleanup = worker ? setInterval(() => void pruneCompleted(), payloadTTL * 1000) : undefined;
  cleanup?.unref();
  if (worker) await pruneCompleted();

  async function enqueue(ref: DurableRef) {
    await queue.add('turn', { durable: ref }, { jobId: 'durable-' + ref.generation });
  }
  let dispatching: Promise<void> | undefined;
  async function dispatch() {
    if (!store || dispatching) return;
    dispatching = (async () => {
      for (const ref of await store.due()) await enqueue(ref);
    })();
    try { await dispatching; }
    catch { log.warn('Durable conversation dispatch delayed'); }
    finally { dispatching = undefined; }
  }
  const recovery = worker && store ? setInterval(() => void dispatch(), 5000) : undefined;
  recovery?.unref();
  const expiration = worker && store ? setInterval(() => void store.prune().catch(() =>
    log.warn('Durable conversation cleanup delayed')), 60_000) : undefined;
  expiration?.unref();

  async function durableOutcome(input: Input): Promise<Outcome> {
    const ref = await store!.submit(input.turn!, encryptToken(JSON.stringify(input)));
    const deadline = Date.now() + 90_000;
    const existing = await store!.load(ref);
    if (existing?.outcome) return JSON.parse(decryptToken(existing.outcome)) as Outcome;
    await enqueue(ref).catch(() => log.warn('Turn saved for automatic dispatch', input.requestId));
    for (let delay = 200; Date.now() < deadline; delay = Math.min(2000, delay * 2)) {
      await pause(delay);
      const row = await store!.load(ref);
      if (!row) break;
      if (row.outcome) return JSON.parse(decryptToken(row.outcome)) as Outcome;
    }
    throw new Error('Turn outcome not yet available');
  }

  const probeId = 'ready-' + randomUUID();
  return {
    async probe() {
      if (!events || await queue.isPaused()) return false;
      // Reuse one waiting probe during an outage. A fresh completed round trip is required.
      const previous = await queue.getJob(probeId);
      if (previous && ['completed', 'failed'].includes(await previous.getState())) await previous.remove();
      const job = await queue.add('readiness', { probe: true }, { jobId: probeId });
      return (await job.waitUntilFinished(events, 2500)) === 'ready';
    },
    service: {
      ...service,
      async handleMessage(caseId, tenantId, userId, content, requestId, _widgetJwt, options) {
        if (!events) throw new AppError(503, 'TURN_QUEUE_UNAVAILABLE', 'The conversation queue is unavailable');
        const input: Input = { turn: currentTurn(), caseId, tenantId, userId, content, requestId, options };
        let outcome: Outcome;
        try {
          if (publishDurable && store && input.turn) outcome = await durableOutcome(input);
          else {
            const id = input.turn ?? randomUUID();
            const inputRef = `support:turn-input:${name}:${id}`;
            await redis.set(inputRef, encryptToken(JSON.stringify(input)), 'EX', payloadTTL, 'NX');
            const job = await queue.add('turn', { inputRef }, { jobId: id });
            const result = await job.waitUntilFinished(events, 90_000);
            const encoded = result.startsWith('support:turn-result:') ? await redis.get(result) : result;
            if (!encoded) { await job.remove(); throw new Error('Queued result expired'); }
            outcome = JSON.parse(decryptToken(encoded)) as Outcome;
            if ('error' in outcome && retryable(outcome.error.status, outcome.error.code)) await job.remove();
          }
        } catch {
          log.warn('Queue result unavailable within the request deadline', requestId, { tenantId });
          throw new AppError(503, 'TURN_PROCESSING_UNAVAILABLE', 'The conversation turn could not be completed');
        }
        if ('error' in outcome) throw new AppError(outcome.error.status, outcome.error.code, outcome.error.message);
        return outcome.message;
      },
    } satisfies OrchestratorService,
    async close() {
      clearInterval(cleanup);
      clearInterval(recovery); clearInterval(expiration);
      await dispatching?.catch(() => {});
      await worker?.close(); await events?.close(); await queue.close(); redis.disconnect();
    },
  };
}
