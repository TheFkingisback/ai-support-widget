// Shared by static documents in next.config and request-rendered pages in proxy.
const permissions = 'usb=(), serial=(), hid=()';
const privateResourcePolicy = 'same-origin';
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

const defaults = "default-src 'self'";

// Next's client error boundary and prerendered 500 share this stylesheet.
// The 404 uses its own stylesheet and four fixed style attributes. Verify
// these hashes against the rendered documents on every release.
const errorSheet = "'sha256-Wwucq8eX2r0YFymkQhDXm5hN0+FfSvI3s4JSSaqa4iw='";
const notFoundSheet = "'sha256-Z5XTK23DFuEMs0PwnyZDO9SWxemQ5HxcpVaBNuUJyWY='";
const notFoundAttributes = [
  "style-src-attr 'unsafe-hashes'",
  "'sha256-B3Jk7Rws8l6DgOhoy0oMP4k8gk16joGygBpDXz05ZXo='",
  "'sha256-62bzXi2UhdWpYgtGCqraCZs6PtBsZ0N+iYsYwCmJyFM='",
  "'sha256-jKE6QZqne5OsrfemNvuLSNoud++NsCOiSlGuIsQns5o='",
  "'sha256-tdnkoSkLUgRhOgw6H8vgY/Cqyq1n8ju33p/Pple8Dyg='",
].join(' ');

// The starter uses the SDK's fixed light theme, verified against getStyles.
const starter = [
  baseline, defaults, "script-src 'self'",
  "style-src 'self' 'sha256-EFXOI2VMk3BESOFSKObvO80JDTYHXqoCsaUAdmYSQSs='",
].join('; ');

// All translations share the same controls, stylesheet and print handler.
const manual = [
  baseline, defaults,
  "script-src-elem 'self' 'sha256-dx4AdBpdLosLYruk4QyzbXr/+c071FIHaZYeGhcCwVQ='",
  "style-src-elem 'self' 'sha256-6sQBezZJ8/hgEtTn2ji4aN/FDYRYaws4sjjZWArvlbQ='",
  "script-src-attr 'unsafe-hashes' 'sha256-MguIPR6qNR8D3B+eAlK+bIRTZe8t3wkOY4B/56Me9FU='",
].join('; ');

module.exports = { permissions, privateResourcePolicy, baseline, internal, defaults, starter, manual, errorSheet, notFoundSheet, notFoundAttributes };
