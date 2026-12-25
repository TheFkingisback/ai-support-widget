// Shared by static documents in next.config and request-rendered pages in proxy.
const baseline = "frame-ancestors 'self'; form-action 'self'; base-uri 'self'";

const apiUrl = process.env.NEXT_PUBLIC_API_URL;
const apiOrigin = apiUrl && /^https?:\/\//i.test(apiUrl) ? new URL(apiUrl).origin : '';
const internal = [
  baseline,
  "object-src 'none'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  `connect-src 'self' ${apiOrigin}`.trim(),
  "script-src-attr 'none'",
].join('; ');

module.exports = { baseline, internal };
