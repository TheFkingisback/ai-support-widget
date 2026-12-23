// @vitest-environment node
import { readFileSync } from 'node:fs';
import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { expect, it } from 'vitest';
import nextConfig from '../next.config.js';

async function headersFor(path: string) {
  const response = await unstable_getResponseFromNextConfig({
    url: new URL(path, 'https://support.example').href,
    nextConfig,
  });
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

it.each([
  '/admin', '/admin/tenants/example/cases', '/developers', '/developers/downloads',
  '/signup', '/signup/confirm', '/workspace', '/workspace/settings/team', '/workspace?lang=pt-BR',
])(
  'enforces validated directives on %s and keeps inline exceptions in report-only',
  async path => {
    const headers = await headersFor(path);
    expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    const enforced = headers.get('Content-Security-Policy')?.split('; ');
    const observed = headers.get('Content-Security-Policy-Report-Only')?.split('; ');
    const apiUrl = process.env.NEXT_PUBLIC_API_URL;
    const origin = apiUrl && /^https?:\/\//i.test(apiUrl) ? new URL(apiUrl).origin : '';
    const directives = [
      "frame-ancestors 'self'", "base-uri 'self'", "object-src 'none'",
      "font-src 'self'", "img-src 'self' data: blob:", `connect-src 'self' ${origin}`.trim(),
      "script-src-attr 'none'",
    ];
    expect(enforced?.sort()).toEqual([...directives].sort());
    expect(observed?.sort()).toEqual([
      ...directives, "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    ].sort());
    for (const name of ['Cross-Origin-Embedder-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy']) {
      expect(headers.has(name)).toBe(false);
    }
    expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  },
);

it.each([
  '/', '/demo', '/starter/index.html', '/widget.js', '/widget.bundle.js', '/widget.v0.3.2.js',
  '/downloads/ai-support-starter.zip', '/integration-v4/INICIAR.html', '/_next/static/app.js',
  '/api/ready', '/api/workspace', '/api/admin/login', '/administrator', '/developers-extra',
  '/signup-extra', '/workspaces', '/trust', '/starter/sample.js', '/fonts/Inter-OFL.txt',
])('keeps internal page policies off %s', async path => {
  const headers = await headersFor(path);
  for (const name of [
    'X-Frame-Options', 'Content-Security-Policy', 'Content-Security-Policy-Report-Only',
    'Permissions-Policy', 'Cross-Origin-Embedder-Policy', 'Cross-Origin-Opener-Policy',
    'Cross-Origin-Resource-Policy',
  ]) expect(headers.has(name)).toBe(false);
});
