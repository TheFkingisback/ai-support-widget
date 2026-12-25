// Exercise the built App Router. Testing proxy() alone misses headers replaced
// during routing and scripts emitted without the nonce during streaming.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const host = '127.0.0.1';
const probe = createServer().listen(0, host);
await once(probe, 'listening');
const port = String(probe.address().port);
await new Promise(resolve => probe.close(resolve));
const entry = new URL('../web/.next/standalone/web/server.js', import.meta.url);
const server = spawn(process.execPath, [fileURLToPath(entry)], {
  env: { ...process.env, HOSTNAME: host, PORT: port },
  stdio: 'inherit',
});

async function request(path) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(`http://${host}:${port}${path}`, { signal: AbortSignal.timeout(15000) });
    } catch (error) {
      if (server.exitCode !== null || attempt >= 50 || error.cause?.code !== 'ECONNREFUSED') throw error;
      await delay(200);
    }
  }
}

try {
  const seen = new Set();
  for (const path of ['/', '/trust', '/demo', '/developers', '/admin/dashboard', '/signup', '/workspace', '/']) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('cache-control'), /no-store/, path);
    const policy = response.headers.get('content-security-policy-report-only');
    const nonce = policy?.match(/script-src 'self' 'nonce-([A-Za-z0-9+/]{24})'/)?.[1];
    assert.ok(nonce && !seen.has(nonce), `Missing or reused nonce on ${path}`);
    const enforced = response.headers.get('content-security-policy');
    assert.ok(enforced?.includes(`script-src 'self' 'nonce-${nonce}'`), path);
    assert.ok(policy.includes("default-src 'self'"), path);
    assert.equal(enforced.includes("default-src 'self'"), !path.startsWith('/admin/'), path);
    if (path === '/workspace') {
      assert.ok(enforced.includes(`style-src 'self' 'nonce-${nonce}'`));
      assert.ok(!enforced.includes("'unsafe-inline'"));
    }
    seen.add(nonce);
    const html = await response.text();
    const inline = [...html.matchAll(/<script\b([^>]*)>/gi)].filter(([, attrs]) => !/\ssrc=/.test(attrs));
    assert.ok(inline.length > 0, path);
    for (const [, attrs] of inline) assert.ok(attrs.includes(` nonce="${nonce}"`), `Unmatched script on ${path}`);
  }
} finally {
  server.kill();
}
