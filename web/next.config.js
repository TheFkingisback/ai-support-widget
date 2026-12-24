const apiUrl = process.env.NEXT_PUBLIC_API_URL;
const apiOrigin = apiUrl && /^https?:\/\//i.test(apiUrl) ? new URL(apiUrl).origin : '';

const framing = "frame-ancestors 'self'";
const internal = [
  framing,
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  `connect-src 'self' ${apiOrigin}`.trim(),
  "script-src-attr 'none'",
].join('; ');

// App Router hydration needs per-request nonces before enforcing these rules.
// The sandbox widget also injects styles at runtime.
const observation = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
];

// All localized manuals share these inline elements. Trial their hashes only
// in report-only, keeping the script/style fallbacks for older browsers.
const manualElements = [
  "script-src-elem 'self' 'sha256-dx4AdBpdLosLYruk4QyzbXr/+c071FIHaZYeGhcCwVQ='",
  "style-src-elem 'self' 'sha256-6sQBezZJ8/hgEtTn2ji4aN/FDYRYaws4sjjZWArvlbQ='",
];

function documentHeaders(source, policy, elements = []) {
  return {
    source,
    headers: [
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'Content-Security-Policy', value: policy },
      { key: 'Content-Security-Policy-Report-Only', value: [policy, ...observation, ...elements].join('; ') },
      { key: 'Permissions-Policy', value: 'usb=(), serial=(), hid=()' },
    ],
  };
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  outputFileTracingRoot: require('node:path').join(__dirname, '..'),
  async headers() {
    const internalPages = ['/admin/:path*', '/developers/:path*', '/signup/:path*', '/workspace/:path*'];
    const publicPages = ['/', '/trust', '/demo', '/starter/index.html'];
    return [
      ...internalPages.map(source => documentHeaders(source, internal)),
      ...publicPages.map(source => documentHeaders(source, framing)),
      documentHeaders('/integration-v4/:locale/INICIAR.html', framing, manualElements),
    ];
  },
  async redirects() {
    return [{ source: '/devcenter', destination: '/developers', permanent: false }, { source: '/docs', destination: '/developers', permanent: false }];
  },
};
module.exports = nextConfig;
