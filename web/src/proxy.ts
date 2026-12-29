import { readdirSync } from 'node:fs';
import { NextResponse, type NextRequest } from 'next/server';
import { localizedArtifact } from './lib/artifact-path';
import { permissions, privateResourcePolicy } from '../document-policy';
import { pagePolicy, staticErrorPolicy } from './lib/page-policy';
import { defaultLocale, matchAcceptLanguage, matchLocale } from '@ai-support/shared/locales';

// Missing files also render the HTML 404. Match the shipped assets exactly
// instead of exempting every URL containing a dot or a download prefix.
const publicFiles = new Set(readdirSync('public', { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/').slice('public'.length)));

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (process.env.NODE_ENV === 'development' && pathname === '/_next/webpack-hmr') return NextResponse.next();
  const locale = matchLocale(request.nextUrl.searchParams.get('lang'))
    ?? matchLocale(request.cookies.get('support_locale')?.value)
    ?? matchAcceptLanguage(request.headers.get('accept-language'))
    ?? defaultLocale;
  const artifact = pathname.startsWith('/downloads/') || pathname.startsWith('/integration-v4/');
  if (artifact) {
    const destination = localizedArtifact(pathname, locale);
    if (destination !== pathname) {
      return NextResponse.redirect(new URL(destination + search, request.url), { status: 307, headers: {
        Vary: 'Cookie, Accept-Language', 'Cache-Control': 'private, no-store',
      } });
    }
  }
  if (publicFiles.has(pathname) || /^\/integration-v4\/[^/]+\/INICIAR\.html$/i.test(pathname)) {
    const response = NextResponse.next();
    const tag = pathname.split('/')[2];
    if (artifact && tag && matchLocale(tag) === tag) response.headers.set('Content-Language', tag);
    return response;
  }
  if (pathname === '/_global-error' && process.env.NODE_ENV === 'production') {
    const response = NextResponse.next();
    response.headers.set('Content-Security-Policy', staticErrorPolicy());
    response.headers.set('Permissions-Policy', permissions);
    return response;
  }
  const headers = new Headers(request.headers);
  headers.set('x-support-locale', locale);
  const policy = pagePolicy(pathname);
  // Next reads the nonce from the forwarded CSP during dynamic rendering.
  headers.set('Content-Security-Policy', policy.enforced);
  headers.delete('Content-Security-Policy-Report-Only');
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy.enforced);
  response.headers.set('Content-Security-Policy-Report-Only', policy.observed);
  // App Router data fetches share the document URL.
  const destination = request.headers.get('sec-fetch-dest');
  if (policy.isolateOpener && (!destination || destination === 'document')
    && !request.headers.has('rsc') && !request.headers.get('accept')?.includes('text/x-component')) {
    response.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    if (policy.privateDocument && (request.method === 'GET' || request.method === 'HEAD')) {
      response.headers.set('Cross-Origin-Resource-Policy', privateResourcePolicy);
    }
  }
  if (!policy.configured) response.headers.set('Permissions-Policy', permissions);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Content-Language', locale);
  return response;
}

export const config = {
  // /api/ belongs to Fastify. On the standalone web port it renders a Next HTML 404.
  matcher: ['/((?!_next/static/|_next/image$).*)'],
};
