const { baseline } = require('./document-policy');

// The starter injects widget styles. Manuals have identical inline elements
// across locales, verified byte-for-byte by the header tests.
const inlineFallback = "script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'";
const manualElements = [
  "script-src-elem 'self' 'sha256-dx4AdBpdLosLYruk4QyzbXr/+c071FIHaZYeGhcCwVQ='",
  "style-src-elem 'self' 'sha256-6sQBezZJ8/hgEtTn2ji4aN/FDYRYaws4sjjZWArvlbQ='",
];

function documentHeaders(source, isolateOpener = false, staticPolicy) {
  const headers = [
    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
    { key: 'Permissions-Policy', value: 'usb=(), serial=(), hid=()' },
  ];
  if (isolateOpener) headers.push({ key: 'Cross-Origin-Opener-Policy', value: 'same-origin' });
  // The proxy owns both CSP headers for request-rendered pages.
  if (staticPolicy) headers.push(
    { key: 'Content-Security-Policy', value: staticPolicy },
    { key: 'Content-Security-Policy-Report-Only', value: `${staticPolicy}; default-src 'self'; ${inlineFallback}` },
  );
  return { source, headers };
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  outputFileTracingRoot: require('node:path').join(__dirname, '..'),
  async headers() {
    return [
      ...['/admin/:path*', '/signup/:path*', '/workspace/:path*', '/demo'].map(source => documentHeaders(source)),
      ...['/', '/trust', '/developers/:path*'].map(source => documentHeaders(source, true)),
      documentHeaders('/starter/index.html', false, baseline),
      documentHeaders('/integration-v4/:locale/INICIAR.html', true, [baseline, ...manualElements].join('; ')),
    ];
  },
  async redirects() {
    return [{ source: '/devcenter', destination: '/developers', permanent: false }, { source: '/docs', destination: '/developers', permanent: false }];
  },
};
module.exports = nextConfig;
