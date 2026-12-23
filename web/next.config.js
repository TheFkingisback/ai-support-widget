const apiUrl = process.env.NEXT_PUBLIC_API_URL;
const apiOrigin = apiUrl && /^https?:\/\//i.test(apiUrl) ? new URL(apiUrl).origin : '';

const enforced = [
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  `connect-src 'self' ${apiOrigin}`.trim(),
  "script-src-attr 'none'",
].join('; ');

// Keep the default fallback and inline exceptions in observation while
// App Router hydration and the sandbox widget rely on inline scripts/styles.
const reportOnly = [
  enforced,
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
].join('; ');

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  outputFileTracingRoot: require('node:path').join(__dirname, '..'),
  async headers() {
    return ['/admin/:path*', '/developers/:path*', '/signup/:path*', '/workspace/:path*'].map(source => ({
      source,
      headers: [
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Content-Security-Policy', value: enforced },
        { key: 'Content-Security-Policy-Report-Only', value: reportOnly },
        { key: 'Permissions-Policy', value: 'usb=(), serial=(), hid=()' },
      ],
    }));
  },
  async redirects() {
    return [{ source: '/devcenter', destination: '/developers', permanent: false }, { source: '/docs', destination: '/developers', permanent: false }];
  },
};
module.exports = nextConfig;
