import { randomBytes } from 'node:crypto';
import { baseline, internal } from '../../document-policy';

export function pagePolicy(pathname: string) {
  const section = pathname.split('/')[1];
  const protectedPage = ['admin', 'developers', 'signup', 'workspace'].includes(section);
  if (!protectedPage && !['/', '/trust', '/demo'].includes(pathname)) return;

  const nonce = randomBytes(18).toString('base64');
  const development = process.env.NODE_ENV === 'development';
  const scripts = `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : ''}`;
  // The workspace SDK injects styles into its shadow DOM at runtime.
  const styles = section === 'workspace' ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`;
  const base = protectedPage ? internal : baseline;

  // Next selects the first script-src* directive, including script-src-attr.
  // Keep chart and development styles in observation until tested separately.
  const enforced = [scripts, base];
  if (!development && section !== 'admin') enforced.push(styles);
  return {
    enforced: enforced.join('; '),
    observed: [scripts, styles, "default-src 'self'", base].join('; '),
  };
}
