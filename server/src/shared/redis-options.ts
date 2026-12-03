import type { RedisOptions } from 'ioredis';

export function redisNamespace(): string | undefined {
  const name = process.env.REDIS_NAMESPACE;
  if (!name) return undefined;
  if (!/^[a-z][a-z0-9]{1,23}$/.test(name)) throw new Error('Invalid REDIS_NAMESPACE');
  return name;
}

export function bullNamespace() {
  const name = redisNamespace();
  return name ? { prefix: name + ':bull' } : {};
}

// A primary that vanishes sends no reset, so its sockets stay open and silent for up to two hours.
// BullMQ's blocking reads return within 10 seconds; a longer silence means the connection is dead.
const SILENT_SOCKET_MS = 20_000;

// Sentinel addresses and the advertised Redis addresses must be reachable on the same private mesh.
export function redisOptions(redisUrl: string): RedisOptions {
  const url = new URL(redisUrl);
  const options: RedisOptions = {
    host: url.hostname, port: Number(url.port) || 6379, db: Number(url.pathname.slice(1)) || 0,
    socketTimeout: SILENT_SOCKET_MS,
    ...(url.username && {username: decodeURIComponent(url.username)}),
    ...(url.password && {password: decodeURIComponent(url.password)}),
    ...(url.protocol === 'rediss:' && {tls: {}}),
  };
  if (!process.env.REDIS_SENTINELS) return options;
  if (!process.env.REDIS_SENTINEL_MASTER) throw new Error('REDIS_SENTINEL_MASTER is required');
  const sentinels = process.env.REDIS_SENTINELS.split(',').map(address => {
    const peer = new URL('tcp://' + address.trim());
    if (!peer.hostname || !peer.port || peer.pathname || peer.username || peer.password || peer.search || peer.hash)
      throw new Error('Invalid Redis Sentinel address');
    return {host: peer.hostname.replace(/^\[|\]$/g, ''), port: Number(peer.port)};
  });
  return { ...options, sentinels, name: process.env.REDIS_SENTINEL_MASTER,
    sentinelUsername: process.env.REDIS_SENTINEL_USERNAME,
    sentinelPassword: process.env.REDIS_SENTINEL_PASSWORD, enableTLSForSentinelMode: url.protocol === 'rediss:' };
}
