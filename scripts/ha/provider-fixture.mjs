// Loaded only in disposable drill processes. Bind both external providers to the local fixture.
import { mock } from 'node:test';
const target = new URL(process.env.DRILL_PROVIDER);
if (target.hostname !== '127.0.0.1' || process.env.NODE_ENV !== 'test') throw new Error('Local drill only');
const network = new URL('../../server/dist/modules/orchestrator/mcp-network.js', import.meta.url);
const { validateMcpUrl, isPublicAddress } = await import(network);
const localFetch = globalThis.fetch;
mock.module(network, { namedExports: { validateMcpUrl, isPublicAddress,
  createMcpFetch(url) {
    if (url !== 'https://fixture.example/mcp') throw new Error('Unexpected fixture endpoint');
    return (_input, init) => {
      const headers = new Headers(init.headers);
      headers.set('x-drill-origin', process.env.PORT);
      return localFetch(new URL('/mcp', target), { ...init, headers });
    };
  },
} });
globalThis.fetch = (url, init) => {
  if (String(url) !== 'https://openrouter.ai/api/v1/chat/completions') throw new Error('Unexpected model URL');
  return localFetch(new URL('/model', target), init);
};
