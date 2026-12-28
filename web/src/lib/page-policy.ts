import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { baseline, defaults, internal } from '../../document-policy';

// New pages keep the fallback in Report-Only until exercised in a browser.
// In particular, default-src would also restrict admin chart styles.
const validated = new Set([
  '/', '/trust', '/demo', '/signup', '/workspace', '/developers',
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
  const styles = `style-src 'self' 'nonce-${nonce}'`;
  const base = protectedPage ? internal : baseline;

  // Next selects the first script-src* directive, including script-src-attr.
  const enforced = [scripts, base];
  // The built-in 404 needs inline styles, as do the admin charts.
  if (!development && configured && section !== 'admin') enforced.push(styles);
  if (!development && validated.has(pathname)) enforced.push(defaults);
  return {
    configured,
    enforced: enforced.join('; '),
    observed: [scripts, styles, defaults, base].join('; '),
  };
}

// Next prerenders the global 500 without a request nonce. Trust only the
// inline scripts shipped in this build, never content supplied by a request.
let globalErrorPolicy: string | undefined;
export function staticErrorPolicy() {
  if (!globalErrorPolicy) {
    const html = readFileSync('.next/server/app/_global-error.html', 'utf8');
    const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)]
      .map(([, script]) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`);
    globalErrorPolicy = [`script-src 'self' ${hashes.join(' ')}`, baseline, "object-src 'none'"].join('; ');
  }
  return globalErrorPolicy;
}
