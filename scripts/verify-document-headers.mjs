// Exercise the built App Router. Testing proxy() alone misses headers replaced
// during routing and scripts emitted without the nonce during streaming.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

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

const pages = new Map();
const csp = 'content-security-policy';
const permissions = 'permissions-policy';
const defaultCsp = "frame-ancestors 'self'; form-action 'self'; base-uri 'self'";
const defaultPermissions = 'usb=(), serial=(), hid=()';

try {
  const seen = new Set();
  for (const path of ['/', '/trust', '/demo', '/developers', '/admin/dashboard', '/signup', '/workspace', '/']) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('cache-control'), /no-store/, path);
    const policy = response.headers.get('content-security-policy-report-only');
    const nonce = policy?.match(/script-src 'self' 'nonce-([A-Za-z0-9+/]{24})'/)?.[1];
    assert.ok(nonce && !seen.has(nonce), `Missing or reused nonce on ${path}`);
    const enforced = response.headers.get(csp);
    assert.ok(enforced?.includes(`script-src 'self' 'nonce-${nonce}'`), path);
    assert.equal(response.headers.get(permissions), defaultPermissions, path);
    pages.set(path, { [csp]: enforced, [permissions]: response.headers.get(permissions) });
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

// Replay real Next headers over a Unix socket. The container has no network
// access and the API upstream is intentionally absent to trigger a local 502.
const directory = mkdtempSync(join(tmpdir(), 'supportai-nginx-'));
const types = { '/json': 'application/json', '/script': 'application/javascript', '/download': 'application/zip' };
const upstream = createHttpServer((req, res) => {
  res.setHeader('Content-Type', types[req.url] ?? 'text/html; charset=utf-8');
  if (req.url === '/download') res.setHeader('Content-Disposition', 'attachment');
  res.writeHead(200, pages.get(req.url));
  res.end('fixture');
});
const run = promisify(execFile);
let container;
async function check(path, status, expectedCsp, expectedPermissions, ...args) {
  const { stdout } = await run('docker', ['exec', container, 'curl', '--silent', '--show-error',
    '--http1.1', '--max-time', '10', '--cacert', '/test/fullchain.pem', '--output', '/dev/null',
    '--write-out', '{"status":%{response_code},"headers":%{header_json}}',
    ...args, `https://localhost:8443${path}`]);
  const { status: actual, headers } = JSON.parse(stdout);
  assert.equal(actual, status, path);
  if (status >= 400) {
    assert.match(headers['content-type'][0], /^text\/html(?:;|$)/i, path);
    for (const name of ['cross-origin-opener-policy', 'cross-origin-embedder-policy', 'cross-origin-resource-policy']) {
      assert.equal(headers[name], undefined, path);
    }
  }
  for (const [name, value] of [[csp, expectedCsp], [permissions, expectedPermissions]]) {
    assert.deepEqual(headers[name] ?? [], value ? [value] : [], `${path} ${status} ${name}`);
  }
}

try {
  const config = readFileSync(new URL('../nginx/nginx.conf.template', import.meta.url), 'utf8')
    .replaceAll('${DOMAIN}', 'localhost')
    .replaceAll('/etc/letsencrypt/live/localhost/', '/test/')
    .replace('worker_processes auto;', 'worker_processes 1; pid /tmp/nginx.pid;')
    .replace('listen 80;', 'listen 8080;').replace('listen 443 ', 'listen 8443 ')
    .replace('server:3005', '127.0.0.1:3005').replace('web:3000', 'unix:/test/web.sock');
  writeFileSync(join(directory, 'nginx.conf'), config);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', 'privkey.pem', '-out', 'fullchain.pem'], { cwd: directory, stdio: 'ignore' });
  upstream.listen(join(directory, 'web.sock'));
  await once(upstream, 'listening');
  const { stdout } = await run('docker', ['run', '-d', '--network', 'none', '--read-only', '--cap-drop=ALL',
    '--user', `${process.getuid()}:${process.getgid()}`, '--tmpfs', '/tmp', '--tmpfs', '/var/cache/nginx:mode=1777',
    '-v', `${directory}:/test:ro`, '-v', `${directory}/nginx.conf:/etc/nginx/nginx.conf:ro`,
    '--entrypoint', 'nginx', 'nginx:alpine', '-g', 'daemon off;']);
  container = stdout.trim();
  await run('docker', ['exec', container, 'nginx', '-t']);
  for (const path of ['/', '/api/ready']) {
    await check(path, 413, defaultCsp, defaultPermissions, '-X', 'POST', '-H', 'Content-Length: 1048577');
  }
  await check('/api/ready', 502, defaultCsp, defaultPermissions);
  await check('/html', 200, defaultCsp, defaultPermissions);
  pages.set('/only-csp', { [csp]: "default-src 'none'" });
  pages.set('/only-permissions', { [permissions]: 'camera=()' });
  for (const [path, headers] of pages) {
    await check(path, 200, headers[csp] ?? defaultCsp, headers[permissions] ?? defaultPermissions);
  }
  for (const path of Object.keys(types)) await check(path, 200);
} finally {
  upstream.close();
  try {
    if (container) await run('docker', ['rm', '--force', container]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
