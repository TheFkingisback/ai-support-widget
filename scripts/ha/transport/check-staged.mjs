import postgres from 'postgres';
import Redis from 'ioredis';
const db = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 8 });
const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true, connectTimeout: 8000, maxRetriesPerRequest: 1, retryStrategy: () => null });
try {
  await redis.connect();
  const [state] = await db`select pg_is_in_recovery() as standby,
    exists(select from support_origin_probe) as migrated,
    exists(select from pg_extension where extname='vector') as pgvector`;
  const role = await redis.role();
  if (!state.standby || !state.migrated || !state.pgvector || role[0] !== 'slave' || role[3] !== 'connected')
    throw new Error('The staged writer path must reach an up-to-date PostgreSQL and a connected Redis replica');
  console.log('Verified production credentials, schema, pgvector and both read-only writer endpoints.');
} finally {
  redis.disconnect();
  await db.end();
}
