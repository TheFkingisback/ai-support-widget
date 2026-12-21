// @vitest-environment node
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

it.each(['/admin', '/admin/tenants/example/cases', '/developers', '/developers/downloads'])(
  'protects %s while keeping CSP in observation mode',
  async path => {
    const headers = await headersFor(path);
    expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(headers.has('Content-Security-Policy')).toBe(false);
    const policy = headers.get('Content-Security-Policy-Report-Only');
    expect(policy).toContain("script-src 'self' 'unsafe-inline'");
    expect(policy).toContain("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com");
    expect(policy).toContain("font-src 'self' https://fonts.gstatic.com");
    expect(headers.get('Permissions-Policy')).toBe('usb=(), serial=(), hid=()');
  },
);

it.each([
  '/', '/demo', '/starter/index.html', '/widget.js', '/widget.bundle.js', '/widget.v0.3.2.js',
  '/downloads/ai-support-starter.zip', '/integration-v4/INICIAR.html', '/_next/static/app.js',
  '/api/ready', '/administrator', '/developers-extra',
])('keeps internal page policies off %s', async path => {
  const headers = await headersFor(path);
  for (const name of [
    'X-Frame-Options', 'Content-Security-Policy', 'Content-Security-Policy-Report-Only',
    'Permissions-Policy', 'Cross-Origin-Embedder-Policy', 'Cross-Origin-Opener-Policy',
    'Cross-Origin-Resource-Policy',
  ]) expect(headers.has(name)).toBe(false);
});
