const { starter, manual, permissions } = require('./document-policy');

function documentHeaders(source, isolateOpener = false, staticPolicy) {
  const headers = [
    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
    { key: 'Permissions-Policy', value: permissions },
  ];
  if (isolateOpener) headers.push({ key: 'Cross-Origin-Opener-Policy', value: 'same-origin' });
  // The proxy owns both CSP headers for request-rendered pages.
  if (staticPolicy) headers.push(
    { key: 'Content-Security-Policy', value: staticPolicy },
    { key: 'Content-Security-Policy-Report-Only', value: staticPolicy },
  );
  return { source, headers };
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // Keep the RSC header visible to proxy even when Accept is */*.
  skipProxyUrlNormalize: true,
  poweredByHeader: false,
  outputFileTracingRoot: require('node:path').join(__dirname, '..'),
  async headers() {
    return [
      ...['/admin/:path*', '/signup/:path*', '/workspace/:path*', '/demo'].map(source => documentHeaders(source)),
      ...['/', '/trust', '/developers/:path*'].map(source => documentHeaders(source, true)),
      documentHeaders('/starter/index.html', false, starter),
      documentHeaders('/integration-v4/:locale/INICIAR.html', true, manual),
    ];
  },
  async redirects() {
    return [{ source: '/devcenter', destination: '/developers', permanent: false }, { source: '/docs', destination: '/developers', permanent: false }];
  },
};
module.exports = nextConfig;
