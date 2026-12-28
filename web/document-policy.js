// Shared by static documents in next.config and request-rendered pages in proxy.
const permissions = 'usb=(), serial=(), hid=()';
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

module.exports = { permissions, baseline, internal, defaults, starter, manual };
