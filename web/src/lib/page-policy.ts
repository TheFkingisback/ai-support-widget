import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { baseline, defaults, internal, errorSheet, notFoundSheet, notFoundAttributes } from '../../document-policy';

// Match actual pages, including the dynamic detail routes. A section prefix
// alone also covers missing files, which Next renders with its own 404 styles.
const accountPages = new Set([
  '/signup', '/workspace', '/admin', '/admin/dashboard', '/admin/analytics',
  '/admin/audit', '/admin/sessions', '/admin/tenants',
]);
const adminDetail = /^\/admin\/(?:sessions\/[^/]+|tenants\/[^/]+(?:\/cases)?)$/;
const publicPages = new Set([
  '/', '/trust', '/demo', '/developers',
  '/developers/api-reference', '/developers/authentication', '/developers/changelog',
  '/developers/downloads', '/developers/error-reference', '/developers/integration',
  '/developers/mcp', '/developers/quick-start', '/developers/types', '/developers/widget-sdk',
]);

export function pagePolicy(pathname: string) {
  const section = pathname.split('/')[1];
  const protectedPage = ['admin', 'developers', 'signup', 'workspace'].includes(section);
  // These documents already receive Permissions-Policy from next.config.
  const configured = protectedPage || ['/', '/trust', '/demo'].includes(pathname);

  const nonce = randomBytes(18).toString('base64');
  const development = process.env.NODE_ENV === 'development';
  const scripts = `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ''}`;
  const isolateOpener = accountPages.has(pathname) || adminDetail.test(pathname);
  const styles = `style-src 'self' 'nonce-${nonce}'`;
  const stylePolicy = isolateOpener ? `${styles} ${errorSheet}`
    : publicPages.has(pathname) ? styles : `${styles} ${notFoundSheet}; ${notFoundAttributes}`;
  const base = protectedPage ? internal : baseline;

  // Next selects the first script-src* directive, including script-src-attr.
  const enforced = [scripts, base];
  if (!development) enforced.push(stylePolicy, defaults);
  return {
    configured, isolateOpener,
    privateDocument: isolateOpener && (section === 'admin' || section === 'workspace'),
    enforced: enforced.join('; '),
    observed: [scripts, stylePolicy, defaults, base].join('; '),
  };
}

// Next prerenders the global 500 without a request nonce. Trust only the
// inline scripts and styles shipped in this build, never content supplied by a request.
let globalErrorPolicy: string | undefined;
export function staticErrorPolicy() {
  if (!globalErrorPolicy) {
    const html = readFileSync('.next/server/app/_global-error.html', 'utf8');
    const hash = (value: string) => `'sha256-${createHash('sha256').update(value).digest('base64')}'`;
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map(([, script]) => hash(script));
    const styles = [...html.matchAll(/ style="([^"]*)"/g)].map(([, style]) => hash(style.replaceAll('&quot;', '"')));
    globalErrorPolicy = [
      `script-src 'self' ${scripts.join(' ')}`, baseline, "object-src 'none'", defaults,
      `style-src 'self' ${errorSheet}`, `style-src-attr 'unsafe-hashes' ${styles.join(' ')}`,
    ].join('; ');
  }
  return globalErrorPolicy;
}
