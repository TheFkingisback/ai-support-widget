// Exercise the built App Router. Testing proxy() alone misses headers replaced
// during routing and scripts emitted without the nonce during streaming.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
// Match the public files installed by Dockerfile.web.
cpSync(new URL('../web/public/', import.meta.url), new URL('public/', entry), { recursive: true });
const server = spawn(process.execPath, [fileURLToPath(entry)], {
  env: { ...process.env, HOSTNAME: host, PORT: port },
  stdio: 'inherit',
});

async function request(path, headers) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(`http://${host}:${port}${path}`, { headers, signal: AbortSignal.timeout(15000) });
    } catch (error) {
      if (server.exitCode !== null || attempt >= 50 || error.cause?.code !== 'ECONNREFUSED') throw error;
      await delay(200);
    }
  }
}

const pages = new Map();
const report = 'content-security-policy-report-only';
const embedder = 'cross-origin-embedder-policy';
const resource = 'cross-origin-resource-policy';
const csp = 'content-security-policy';
const opener = 'cross-origin-opener-policy';
const permissions = 'permissions-policy';
const defaultCsp = "frame-ancestors 'self'; form-action 'self'; base-uri 'self'";
const defaultPermissions = 'usb=(), serial=(), hid=()';

try {
  const seen = new Set();
  const accounts = ['/admin', '/admin/dashboard', '/admin/analytics', '/admin/audit', '/admin/tenants',
    '/admin/tenants/example', '/admin/tenants/example/cases', '/admin/sessions', '/admin/sessions/example.id', '/signup', '/workspace'];
  const success = ['/', '/trust', '/demo', '/developers', ...accounts, '/admin/analytics', '/'];
  const missing = ['/admin/missing', '/signup/confirm', '/404', '/demo/other', '/trust.json', '/missing.html', '/workspace/absent.js',
    '/downloads/missing.zip', '/starter/absent.js', '/_next/absent', '/_next/webpack-hmr', '/404',
    '/api/ready', '/api/workspace', '/api/admin/login'];
  for (const path of [...success, ...missing, '/_global-error']) {
    const response = await request(path);
    const status = success.includes(path) ? 200 : missing.includes(path) ? 404 : 500;
    const { headers } = response;
    assert.equal(response.status, status, path);
    assert.match(headers.get('content-type'), /^text\/html(?:;|$)/i, path);
    assert.equal(headers.has(embedder), false, path);
    const corp = accounts.includes(path) && path !== '/signup' ? 'same-origin' : null;
    assert.equal(headers.get(resource), corp, path);
    const enforced = headers.get(csp);
    const policy = headers.get(report);
    assert.ok(enforced?.includes(defaultCsp), path);
    assert.equal(enforced.split('script-src ').length, 2, path);
    assert.equal(headers.get(permissions), defaultPermissions, path);
    const coop = accounts.includes(path) || ['/', '/trust', '/developers'].includes(path) ? 'same-origin' : null;
    assert.equal(headers.get(opener), coop, path);
    assert.equal(enforced.split('; ').filter(d => d.startsWith('default-src ')).join(), "default-src 'self'", path);
    assert.ok(!enforced.includes("'unsafe-inline'"), path);
    const html = await response.text();
    if (status >= 400) {
      const hash = value => `'sha256-${createHash('sha256').update(value).digest('base64')}'`;
      const sheet = html.match(/<style>([\s\S]*?)<\/style>/)?.[1];
      const attrs = [...html.matchAll(/ style="([^"]*)"/g)].map(([, value]) => hash(value.replaceAll('&quot;', '"')));
      assert.ok(sheet && attrs.length && enforced.includes(hash(sheet)), path);
      assert.ok(enforced.split('; ').includes(`style-src-attr 'unsafe-hashes' ${attrs.join(' ')}`), path);
    }
    // The API paths only reach the web 404 when connecting directly to Next.
    if (!path.startsWith('/api/')) {
      const policies = { [csp]: enforced, [permissions]: defaultPermissions };
      if (coop) policies[opener] = coop;
      if (corp) policies[resource] = corp;
      if (policy) policies[report] = policy;
      pages.set(path, { status, body: html, headers: policies });
    }
    if (status === 500) {
      const scripts = [...html.matchAll(/<script\b(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
      assert.ok(scripts.length, path);
      const hashes = scripts.map(([, script]) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`);
      assert.equal(enforced.split(';')[0], `script-src 'self' ${hashes.join(' ')}`, path);
      continue;
    }
    assert.match(headers.get('cache-control'), /no-store/, path);
    const nonce = policy?.match(/script-src 'self' 'nonce-([A-Za-z0-9+/]{24})'/)?.[1];
    assert.ok(nonce && !seen.has(nonce), `Missing or reused nonce on ${path}`);
    assert.ok(enforced?.includes(`script-src 'self' 'nonce-${nonce}'`), path);
    assert.ok(policy.includes("default-src 'self'"), path);
    assert.ok(enforced.includes(`style-src 'self' 'nonce-${nonce}'`), path);
    assert.deepEqual(enforced.split('; ').sort(), policy.split('; ').sort(), path);
    seen.add(nonce);
    const inline = [...html.matchAll(/<script\b([^>]*)>/gi)].filter(([, attrs]) => !/\ssrc=/.test(attrs));
    assert.ok(inline.length > 0, path);
    for (const [, attrs] of inline) assert.ok(attrs.includes(` nonce="${nonce}"`), `Unmatched script on ${path}`);
  }
  for (const [path, accept] of [['/admin/analytics', 'text/x-component'], ['/workspace', '*/*']]) {
    const data = await request(path, { rsc: '1', accept });
    assert.match(data.headers.get('content-type'), /^text\/x-component/);
    for (const name of [opener, resource]) assert.equal(data.headers.has(name), false, path);
    await data.arrayBuffer();
  }
  const manifest = JSON.parse(readFileSync(new URL('../web/public/widget.manifest.json', import.meta.url)));
  for (const file of [manifest.file, 'widget.js', 'widget.bundle.js']) {
    const response = await request('/' + file);
    assert.equal(response.status, 200, file);
    assert.match(response.headers.get('content-type'), /javascript/i, file);
    for (const name of [csp, permissions, report, opener, embedder, resource]) assert.equal(response.headers.has(name), false, file);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.sha256, file);
    pages.set('/' + file, { status: 200, body: bytes, headers: { 'content-type': response.headers.get('content-type') } });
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
  const page = pages.get(req.url);
  res.writeHead(page?.status ?? 200, page?.headers);
  res.end(page?.body ?? 'fixture');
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
  assert.equal(headers[embedder], undefined, path);
  if (expectedCsp) assert.match(headers['content-type'][0], /^text\/html(?:;|$)/i, path);
  if (path.endsWith('.js') && status === 200) assert.match(headers['content-type'][0], /javascript/i, path);
  const upstream = pages.get(path)?.status === status ? pages.get(path).headers : {};
  for (const [name, value] of [[csp, expectedCsp], [permissions, expectedPermissions],
    [report, upstream[report]], [opener, upstream[opener]], [resource, upstream[resource]]]) {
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
  for (const [path, { status, headers }] of pages) {
    await check(path, status, headers[csp], headers[permissions]);
  }
  pages.set('/only-csp', { headers: { [csp]: "default-src 'none'" } });
  pages.set('/only-permissions', { headers: { [permissions]: 'camera=()' } });
  await check('/only-csp', 200, "default-src 'none'", defaultPermissions);
  await check('/only-permissions', 200, defaultCsp, 'camera=()');
  for (const path of Object.keys(types)) await check(path, 200);
} finally {
  upstream.close();
  try {
    if (container) await run('docker', ['rm', '--force', container]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
