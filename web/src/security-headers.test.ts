// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { locales } from '@ai-support/shared/locales';
import { config, proxy } from './proxy';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { expect, it, vi } from 'vitest';
import { errorSheet, notFoundSheet, notFoundAttributes } from '../document-policy';
import nextConfig from '../next.config.js';
import manifest from '../public/widget.manifest.json';

async function headersFor(path: string) {
  const url = new URL(path, 'https://support.example');
  const response = await unstable_getResponseFromNextConfig({ url: url.href, nextConfig });
  if (unstable_doesMiddlewareMatch({ config, url: url.href })) {
    const forwarded = proxy(new NextRequest(url));
    forwarded.headers.forEach((value, name) => {
      if (!name.startsWith('x-middleware-')) {
        expect(response.headers.has(name), name).toBe(false);
        response.headers.set(name, value);
      }
    });
  }
  return response.headers;
}

it('disables the Next.js signature', () => {
  expect(nextConfig.poweredByHeader).toBe(false);
});

it('serves the licensed Inter variable font locally', () => {
  const layout = readFileSync(new URL('./app/layout.tsx', import.meta.url), 'utf8');
  expect(layout).toContain('next/font/local');
  expect(layout).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
  const font = readFileSync(new URL('./app/fonts/InterVariable.woff2', import.meta.url));
  expect(font.toString('ascii', 0, 4)).toBe('wOF2');
  expect(readFileSync(new URL('../public/fonts/Inter-OFL.txt', import.meta.url), 'utf8')).toContain('SIL OPEN FONT LICENSE');
});

const baseline = "frame-ancestors 'self'; form-action 'self'; base-uri 'self'";
const publicPages = ['/', '/trust', '/demo?lang=pt-BR'];
const accounts = [
  '/admin', '/admin/analytics', '/admin/dashboard', '/admin/audit', '/admin/tenants', '/admin/tenants/example',
  '/admin/tenants/example/cases', '/admin/sessions', '/admin/sessions/example.id', '/signup', '/workspace', '/workspace?lang=pt-BR',
];
const internalErrors = ['/admin/absent', '/admin/dashboard/file.js', '/workspace/absent.js', '/developers/preview', '/signup/confirm', '/workspace/settings/team'];
const internalPages = [...accounts, ...internalErrors, '/developers', '/developers/downloads'];
const missingPages = [
  '/api/ready', '/api/workspace', '/api/admin/login', '/_next/webpack-hmr',
  '/404', '/administrator', '/developers-extra', '/signup-extra', '/workspaces', '/trust.json',
  '/demo/other', '/missing.html', '/downloads/missing.zip', '/starter/absent.js', '/_next/absent',
];
it.each([...internalPages, ...publicPages, ...missingPages])('sets a unique rendering policy on %s', async path => {
  const headers = await headersFor(path);
  const missing = missingPages.includes(path);
  expect(headers.get('X-Frame-Options')).toBe(missing ? null : 'SAMEORIGIN');
  expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  expect(headers.get('Cache-Control')).toContain('no-store');
  const isolated = accounts.includes(path) || ['/', '/trust'].includes(path) || path.split('/')[1] === 'developers';
  expect(headers.get('Cross-Origin-Opener-Policy')).toBe(isolated ? 'same-origin' : null);
  expect(headers.has('Cross-Origin-Embedder-Policy')).toBe(false);
  const privateDocument = accounts.includes(path) && path !== '/signup';
  expect(headers.get('Cross-Origin-Resource-Policy')).toBe(privateDocument ? 'same-origin' : null);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL;
  const origin = apiUrl && /^https?:\/\//i.test(apiUrl) ? new URL(apiUrl).origin : '';
  const directives = baseline.split('; ');
  if (internalPages.includes(path)) directives.push(
    "object-src 'none'", "font-src 'self'", "img-src 'self' data: blob:",
    `connect-src 'self' ${origin}`.trim(), "script-src-attr 'none'",
  );
  const observed = headers.get('Content-Security-Policy-Report-Only');
  const nonce = observed?.match(/script-src 'self' ('nonce-[A-Za-z0-9+/]{24}')/)?.[1];
  expect(nonce).toBeDefined();
  const styles = `style-src 'self' ${nonce}`;
  const stylePolicy = missing || internalErrors.includes(path) ? [`${styles} ${notFoundSheet}`, notFoundAttributes]
    : [accounts.includes(path) ? `${styles} ${errorSheet}` : styles];
  const script = `script-src 'self' ${nonce}`;
  expect(headers.get('Content-Security-Policy')?.split('; ')).toEqual([script, ...directives, ...stylePolicy, "default-src 'self'"]);
  expect(observed?.split('; ')).toEqual([script, ...stylePolicy, "default-src 'self'", ...directives]);
  expect((await headersFor(path)).get('Content-Security-Policy-Report-Only')).not.toContain(nonce);
});

it.each(['rsc', 'sec-fetch-dest', 'accept'])('excludes data requests identified by %s from document isolation', name => {
  const headers = { [name]: name === 'rsc' ? '1' : name === 'accept' ? 'text/x-component' : 'empty' };
  const response = proxy(new NextRequest('https://support.example/admin/analytics', { headers }));
  expect(response.headers.has('Cross-Origin-Opener-Policy')).toBe(false);
  expect(response.headers.has('Cross-Origin-Resource-Policy')).toBe(false);
});

it('keeps style and default restrictions in observation for development tooling', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  try {
    const headers = await headersFor('/workspace');
    const enforced = headers.get('Content-Security-Policy');
    expect(enforced).toContain("'unsafe-eval'");
    expect(enforced).not.toMatch(/style-src|default-src/);
    expect(headers.get('Content-Security-Policy-Report-Only')).toContain("default-src 'self'");
  } finally {
    vi.unstubAllEnvs();
  }
});

it('uses the generated policy for Next rendering, retaining the selected locale', () => {
  const response = proxy(new NextRequest('https://support.example/demo?lang=pt-BR', {
    headers: { 'Content-Security-Policy': "script-src 'nonce-client'" },
  }));
  const forwarded = response.headers.get('x-middleware-request-content-security-policy');
  expect(forwarded).toBe(response.headers.get('Content-Security-Policy'));
  expect(forwarded).not.toContain('nonce-client');
  expect(forwarded).toMatch(/^script-src 'self' 'nonce-/);
  expect(response.headers.get('x-middleware-request-x-support-locale')).toBe('pt-BR');
});

it('allows the two local starter scripts and the exact SDK stylesheet in the demo iframe', async () => {
  const headers = await headersFor('/starter/index.html?lang=pt-BR');
  expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  expect(headers.has('Cross-Origin-Opener-Policy')).toBe(false);
  expect(headers.has('Cross-Origin-Resource-Policy')).toBe(false);
  const html = readFileSync(new URL('../public/starter/index.html', import.meta.url), 'utf8');
  expect(html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi)).toEqual([
    `<script defer src="/${manifest.file}"></script>`, '<script defer src="/starter/sample.js"></script>',
  ]);
  expect(html).not.toMatch(/\son\w+=/i);
  for (const name of ['Content-Security-Policy', 'Content-Security-Policy-Report-Only']) {
    const directives = headers.get(name)?.split('; ');
    expect(directives).toEqual([...baseline.split('; '), "default-src 'self'", "script-src 'self'",
      expect.stringMatching(/^style-src 'self' 'sha256-[A-Za-z0-9+/]{43}='$/)]);
  }
});

it.each(Object.keys(locales))('enforces exact inline element hashes for the %s manual', async locale => {
  const path = `/integration-v4/${locale}/INICIAR.html`;
  const headers = await headersFor(path);
  expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  const enforced = headers.get('Content-Security-Policy')?.split('; ');
  expect(enforced?.slice(0, 3)).toEqual(baseline.split('; '));
  expect(headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  expect(headers.has('Cross-Origin-Resource-Policy')).toBe(false);
  expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  const html = readFileSync(new URL(`../public${path}`, import.meta.url), 'utf8');
  const elements = [...html.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/g)];
  expect(elements.map(([, tag]) => tag).sort()).toEqual(['script', 'style']);
  const observed = headers.get('Content-Security-Policy-Report-Only')?.split('; ');
  for (const [, tag, content] of elements) {
    const hash = createHash('sha256').update(content).digest('base64');
    expect(enforced).toContain(`${tag}-src-elem 'self' 'sha256-${hash}'`);
    expect(observed).toContain(`${tag}-src-elem 'self' 'sha256-${hash}'`);
  }
  const handlers = [...html.matchAll(/\son\w+="([^"]+)"/gi)].map(match => match[1]);
  expect(handlers).toEqual(['window.print()']);
  const printHash = createHash('sha256').update(handlers[0]).digest('base64');
  for (const policy of [enforced, observed]) {
    expect(policy).toContain(`script-src-attr 'unsafe-hashes' 'sha256-${printHash}'`);
    expect(policy).toContain("default-src 'self'");
    expect(policy?.join('; ')).not.toContain("'unsafe-inline'");
  }
});

it.each([manifest.file, 'widget.js', 'widget.bundle.js'])('serves the released SDK at %s for external sites', async file => {
  const headers = await headersFor('/' + file);
  for (const name of ['Cross-Origin-Resource-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy', 'Permissions-Policy', 'Content-Security-Policy']) expect(headers.has(name)).toBe(false);
  const bundle = readFileSync(new URL('../public/' + file, import.meta.url));
  expect(createHash('sha256').update(bundle).digest('hex')).toBe(manifest.sha256);
});

it('defines each document header once, even before Next.js merges matching rules', async () => {
  const rules = await nextConfig.headers?.() ?? [];
  for (const rule of rules) {
    const names = rule.headers.map(header => header.key.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  }
  for (const path of [...publicPages, ...internalPages, '/starter/index.html', '/integration-v4/en-US/INICIAR.html']) {
    const matches = await Promise.all(rules.map(async rule => {
      const response = await unstable_getResponseFromNextConfig({
        url: new URL(path, 'https://support.example').href,
        nextConfig: { headers: async () => [rule] },
      });
      return response.headers.has('Permissions-Policy');
    }));
    expect(matches.filter(Boolean), path).toHaveLength(1);
  }
});

it.each([
  `/${manifest.file}`, '/widget.js', '/widget.bundle.js', '/widget.v0.3.2.js', '/widget.v0.3.1.js', '/widget.v0.3.0.js',
  '/downloads/ai-support-starter.zip', '/integration-v4/INICIAR.html', '/_next/static/app.js',
  '/_next/image', '/widget.manifest.json', '/downloads/en-US/release-manifest.json',
  '/starter/sample.js', '/fonts/Inter-OFL.txt',
  '/starter/sample.css', '/integration-v4/en-US/GUIA.md', '/downloads/en-US/ai-support-starter.zip',
])('keeps document policies off %s', async path => {
  const headers = await headersFor(path);
  for (const name of [
    'X-Frame-Options', 'Content-Security-Policy', 'Content-Security-Policy-Report-Only', 'Permissions-Policy',
    'Cross-Origin-Embedder-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy',
  ]) expect(headers.has(name)).toBe(false);
});
