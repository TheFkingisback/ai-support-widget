import Redis from 'ioredis';
import { Queue, type ConnectionOptions, type QueueOptions } from 'bullmq';
import { errorCode, log } from './logger.js';
import { bullNamespace, redisNamespace, redisOptions } from './redis-options.js';

let redisClient: Redis | null = null;
let redisConfig: ConnectionOptions | null = null;

export function getRedis(redisUrl?: string): Redis {
  if (redisClient) return redisClient;

  const url = redisUrl ?? process.env.REDIS_URL;
  if (!url) {
    throw new Error('REDIS_URL is not set');
  }

  redisConfig = { ...redisOptions(url), maxRetriesPerRequest: null };

  const namespace = redisNamespace();
  redisClient = new Redis({
    ...redisConfig,
    keyPrefix: namespace ? namespace + ':' : '',
    enableReadyCheck: false,
    commandTimeout: 3000,
  });

  redisClient.on('connect', () => {
    log.info('Redis connected');
  });

  redisClient.on('error', (err) => {
    log.error('Redis error', undefined, { errorCode: errorCode(err) });
  });

  return redisClient;
}

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
    redisConfig = null;
    log.info('Redis connection closed');
  }
}

export function getBullMQConnection(): ConnectionOptions {
  if (redisConfig) return redisConfig;
  getRedis();
  return redisConfig!;
}

export function createQueue(name: string, opts?: Partial<QueueOptions>): Queue {
  return new Queue(name, {
    connection: getBullMQConnection(),
    ...opts,
    ...bullNamespace(),
  });
}
