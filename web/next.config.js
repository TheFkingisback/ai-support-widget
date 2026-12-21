const apiUrl = process.env.NEXT_PUBLIC_API_URL;
const apiOrigin = apiUrl && /^https?:\/\//i.test(apiUrl) ? new URL(apiUrl).origin : '';

// App Router hydration and component styles use inline content. Observe before enforcing.
const reportOnly = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  `connect-src 'self' ${apiOrigin}`.trim(),
].join('; ');

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  outputFileTracingRoot: require('node:path').join(__dirname, '..'),
  async headers() {
    return ['/admin/:path*', '/developers/:path*'].map(source => ({
      source,
      headers: [
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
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
