import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createQueuedOrchestrator } from '../../modules/orchestrator/queued-orchestrator.js';

const cache = process.env.TURN_TEST_REDIS_URL;

/** Forwards to Redis until stall(), which leaves the existing connections open but silent,
 *  as a host that vanished does: no reset ever reaches the client. New connections still work. */
async function stallingProxy(target: URL) {
  const pairs: [Socket, Socket][] = [];
  const server = createServer(client => {
    const upstream = connect(Number(target.port) || 6379, target.hostname);
    for (const socket of [client, upstream]) socket.on('error', () => {});
    client.pipe(upstream); upstream.pipe(client);
    client.on('close', () => upstream.destroy());
    pairs.push([client, upstream]);
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  return {
    url: 'redis://127.0.0.1:' + (server.address() as AddressInfo).port,
    stall() {
      for (const [client, upstream] of pairs.splice(0)) {
        client.unpipe(upstream); upstream.unpipe(client);
        client.resume(); upstream.resume();
      }
    },
    close() { for (const [client] of pairs) client.destroy(); server.close(); },
  };
}

describe.skipIf(!cache)('Queue connections to a Redis primary that disappeared', () => {
  it('replaces silent connections and answers the readiness probe again', async () => {
    const target = new URL(cache!);
    if (!['localhost', '127.0.0.1'].includes(target.hostname)) throw new Error('Use local test services');
    const proxy = await stallingProxy(target);
    const service = { handleAction: async () => '', handleMessage: vi.fn() };
    const queue = await createQueuedOrchestrator(service, proxy.url, 'inline', 2, 'stall-' + randomUUID());
    const probe = () => queue.probe().catch(() => false);
    try {
      expect(await probe()).toBe(true);
      proxy.stall();
      expect(await probe()).toBe(false);
      await vi.waitFor(async () => expect(await probe()).toBe(true), { timeout: 60_000, interval: 1000 });
    } finally {
      await queue.close(); proxy.close();
    }
  }, 90_000);
});
