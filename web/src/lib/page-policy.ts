import { randomBytes } from 'node:crypto';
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
  if (!protectedPage && !['/', '/trust', '/demo'].includes(pathname)) return;

  const nonce = randomBytes(18).toString('base64');
  const development = process.env.NODE_ENV === 'development';
  const scripts = `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ''}`;
  const styles = `style-src 'self' 'nonce-${nonce}'`;
  const base = protectedPage ? internal : baseline;

  // Next selects the first script-src* directive, including script-src-attr.
  const enforced = [scripts, base];
  if (!development && section !== 'admin') enforced.push(styles);
  if (!development && validated.has(pathname)) enforced.push(defaults);
  return {
    enforced: enforced.join('; '),
    observed: [scripts, styles, defaults, base].join('; '),
  };
}
