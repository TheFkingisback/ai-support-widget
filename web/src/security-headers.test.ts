// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { locales } from '@ai-support/shared/locales';
import { config, proxy } from './proxy';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { expect, it } from 'vitest';
import nextConfig from '../next.config.js';

async function headersFor(path: string) {
  const response = await unstable_getResponseFromNextConfig({
    url: new URL(path, 'https://support.example').href,
    nextConfig,
  });
  const url = new URL(path, 'https://support.example');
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
const internalPages = [
  '/admin', '/admin/tenants/example/cases', '/admin/sessions/example.id', '/developers', '/developers/downloads',
  '/signup', '/signup/confirm', '/workspace', '/workspace/settings/team', '/workspace?lang=pt-BR',
];

it.each([...internalPages, ...publicPages])('sets a unique rendering policy on %s', async path => {
  const headers = await headersFor(path);
  expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  expect(headers.get('Cache-Control')).toContain('no-store');
  const isolated = ['/', '/trust'].includes(path) || path.startsWith('/developers');
  expect(headers.get('Cross-Origin-Opener-Policy')).toBe(isolated ? 'same-origin' : null);
  for (const name of ['Cross-Origin-Embedder-Policy', 'Cross-Origin-Resource-Policy']) {
    expect(headers.has(name)).toBe(false);
  }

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
  const styleSource = path.startsWith('/workspace') ? "'unsafe-inline'" : nonce;
  const enforced = [`script-src 'self' ${nonce}`, ...directives];
  if (!path.startsWith('/admin')) enforced.push(`style-src 'self' ${styleSource}`);
  expect(headers.get('Content-Security-Policy')?.split('; ')).toEqual(enforced);
  expect(observed?.split('; ')).toEqual([
    `script-src 'self' ${nonce}`, `style-src 'self' ${styleSource}`, "default-src 'self'", ...directives,
  ]);
  expect((await headersFor(path)).get('Content-Security-Policy-Report-Only')).not.toContain(nonce);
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

it('allows the starter iframe and the widget styles', async () => {
  const headers = await headersFor('/starter/index.html?lang=pt-BR');
  expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  expect(headers.get('Content-Security-Policy')).toBe(baseline);
  expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  expect(headers.has('Cross-Origin-Opener-Policy')).toBe(false);
  expect(headers.get('Content-Security-Policy-Report-Only')).toContain("style-src 'self' 'unsafe-inline'");
});

it.each(Object.keys(locales))('enforces exact inline element hashes for the %s manual', async locale => {
  const path = `/integration-v4/${locale}/INICIAR.html`;
  const headers = await headersFor(path);
  expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  const enforced = headers.get('Content-Security-Policy')?.split('; ');
  expect(enforced?.slice(0, 3)).toEqual(baseline.split('; '));
  expect(headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  const html = readFileSync(new URL(`../public${path}`, import.meta.url), 'utf8');
  const elements = [...html.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/g)];
  expect(elements.map(([, tag]) => tag).sort()).toEqual(['script', 'style']);
  const observed = headers.get('Content-Security-Policy-Report-Only')?.split('; ');
  for (const [, tag, content] of elements) {
    const hash = createHash('sha256').update(content).digest('base64');
    expect(enforced).toContain(`${tag}-src-elem 'self' 'sha256-${hash}'`);
    expect(observed).toContain(`${tag}-src-elem 'self' 'sha256-${hash}'`);
    expect(observed).toContain(`${tag}-src 'self' 'unsafe-inline'`);
  }
  expect(observed).toContain("default-src 'self'");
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
  '/widget.js', '/widget.bundle.js', '/widget.v0.3.2.js',
  '/downloads/ai-support-starter.zip', '/integration-v4/INICIAR.html', '/_next/static/app.js',
  '/api/ready', '/api/workspace', '/api/admin/login', '/administrator', '/developers-extra',
  '/signup-extra', '/workspaces', '/trust.json', '/starter/sample.js', '/fonts/Inter-OFL.txt',
  '/demo/other', '/starter/sample.css', '/integration-v4/en-US/GUIA.md', '/downloads/en-US/ai-support-starter.zip',
])('keeps document policies off %s', async path => {
  const headers = await headersFor(path);
  for (const name of [
    'X-Frame-Options', 'Content-Security-Policy', 'Content-Security-Policy-Report-Only',
    'Permissions-Policy', 'Cross-Origin-Embedder-Policy', 'Cross-Origin-Opener-Policy',
    'Cross-Origin-Resource-Policy',
  ]) expect(headers.has(name)).toBe(false);
});
