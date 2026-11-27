import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { ConflictError, RateLimitError } from '../../shared/errors.js';
import postgres from 'postgres';

const acquire = `
  local now=redis.call('TIME'); local ms=now[1]*1000+math.floor(now[2]/1000)
  redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ms)
  if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[1]) then return 0 end
  redis.call('ZADD',KEYS[1],ms+tonumber(ARGV[3]),ARGV[2]); redis.call('PEXPIRE',KEYS[1],180000)
  return 1`;
const renew = `
  if not redis.call('ZSCORE',KEYS[1],ARGV[1]) then return 0 end
  local now=redis.call('TIME')
  redis.call('ZADD',KEYS[1],now[1]*1000+math.floor(now[2]/1000)+tonumber(ARGV[2]),ARGV[1])
  return redis.call('PEXPIRE',KEYS[1],180000)`;

type LeaseClient = Pick<Redis, 'eval' | 'zrem'>;

export function withTenantCapacity<T>(redis: LeaseClient, tenantId: string, slots: number, work: () => Promise<T>) {
  return useSlots(redis, `support:active-turns:${tenantId}`, slots, work,
    new RateLimitError('This workspace is processing other conversations. Retry shortly.'), 15000);
}

export function withConversation<T>(redis: LeaseClient, scope: string, work: () => Promise<T>) {
  return useSlots(redis, `support:conversation:${scope}`, 1, work,
    new ConflictError('A message is already being processed in this conversation', 'ACTION_CONVERSATION_BUSY'));
}

export async function withDurableConversation<T>(databaseUrl: string, redis: LeaseClient, scope: string, work: () => Promise<T>) {
  // One session per active BullMQ worker. Closing the socket releases the lock even if a
  // worker is killed. Never finalize an old transaction on a connection that failed over.
  const session = postgres(databaseUrl, { max: 1, idle_timeout: 0, connect_timeout: 10 });
  try {
    const [lock] = await session`select pg_try_advisory_lock(hashtextextended(${scope}, 1)) as acquired`;
    const busy = new ConflictError('A message is already being processed in this conversation', 'ACTION_CONVERSATION_BUSY');
    if (!lock.acquired) throw busy;
    // Older workers in a rolling deployment still share the Redis guard.
    return await useSlots(redis, `support:conversation:${scope}`, 1, work, busy, 15000);
  } finally {
    await session.end({ timeout: 1 });
  }
}

async function useSlots<T>(redis: LeaseClient, key: string, slots: number, fn: () => Promise<T>, busy: Error, ttl = 180000) {
  const member = randomUUID();
  if (!await redis.eval(acquire, 1, key, slots, member, ttl)) throw busy;
  const timer = setInterval(() => { void redis.eval(renew, 1, key, member, ttl).catch(() => {}); }, ttl / 3);
  timer.unref();
  try { return await fn(); }
  finally { clearInterval(timer); await redis.zrem(key, member).catch(() => {}); }
}
