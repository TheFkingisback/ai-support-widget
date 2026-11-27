import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import Redis from 'ioredis';
import { Queue } from 'bullmq';
import { describe, it, expect, vi } from 'vitest';
import { createQueuedOrchestrator } from '../../modules/orchestrator/queued-orchestrator.js';
import { inTurn } from '../../modules/gateway/turn-identity.js';
import { sessionMcpStore } from '../../modules/sessions/session-mcp.js';

const database = process.env.TURN_TEST_DATABASE_URL;
const cache = process.env.TURN_TEST_REDIS_URL;
describe.skipIf(!database || !cache)('Recovery of persisted conversation work', () => {
  it('restores a missing queue job and its encrypted session in a second process', async () => {
    if (![database!,cache!].every(value => ['localhost','127.0.0.1'].includes(new URL(value).hostname)))
      throw new Error('Use local test services');
    vi.stubEnv('TOKEN_ENCRYPTION_KEY', randomUUID());
    const sql = postgres(database!);
    const db = drizzle(sql);
    const redis = new Redis(cache!);
    const name = 'recover-' + randomUUID();
    const queue = new Queue(name, {connection:{host:new URL(cache!).hostname,port:Number(new URL(cache!).port)}});
    const service = {handleAction:async () => '', handleMessage:vi.fn(async () => ({
      id:'reply',caseId:'case',role:'assistant' as const,content:'answer',actions:[],evidence:[],confidence:null,createdAt:new Date().toISOString()
    }))};
    const producer = await createQueuedOrchestrator(service,cache!,'producer',2,name,db);
    let worker: Awaited<ReturnType<typeof createQueuedOrchestrator>> | undefined;
    try {
      const sessions = sessionMcpStore(redis,db);
      const sid = randomUUID();
      const servers = [{id:'example',url:'https://example.org/mcp',accessToken:'fixture'}];
      await sessions.save({tenantId:'t',userId:'u',sid},servers);
      await redis.del('support:session-mcp:' + sid);
      expect(await sessions.resolve('t','u',sid)).toEqual(servers);
      expect(await sessions.resolve('other','u',sid)).toEqual([]);
      const turn = randomUUID();
      const send = () => inTurn(turn, () => producer.service.handleMessage('case','t','u','hello'));
      const waiting = send();
      await vi.waitFor(async () => expect(await queue.getWaitingCount()).toBe(1), { timeout: 10000 });
      await queue.drain();
      worker = await createQueuedOrchestrator(service,cache!,'worker',2,name,db);
      expect((await waiting).id).toBe('reply');
      expect((await send()).id).toBe('reply');
      expect(service.handleMessage).toHaveBeenCalledTimes(1);
      const [row] = await sql`select payload,outcome from support_queue_turns where queue=${name}`;
      expect(row.payload).toBeNull();
      expect(row.outcome).not.toContain('answer');
    } finally {
      await worker?.close(); await producer.close(); await queue.close();
      redis.disconnect(); await sql.end(); vi.unstubAllEnvs();
    }
  },30000);
});
