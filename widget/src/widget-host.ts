import { defaultLocale, localeInfo, matchLocale } from '@ai-support/shared/locales';
import { widgetCopy } from './copy.js';
import { getStyles } from './styles.js';
import type { WidgetConfig } from './types.js';

export function createWidgetHost(config: WidgetConfig) {
  const theme = config.theme ?? 'light';
  const position = config.position ?? 'bottom-right';
  const locale = matchLocale(config.locale) ?? matchLocale(document.documentElement.lang)
    ?? navigator.languages?.map(matchLocale).find(Boolean) ?? defaultLocale;
  const copy = widgetCopy(locale);
  const isLeft = position === 'bottom-left';

  // Create host element and shadow DOM
  const host = document.createElement('div');
  host.id = 'ai-support-widget';
  host.lang = locale;
  host.dir = localeInfo(locale).dir;
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  const nonce = config.styleNonce;
  if (typeof nonce === 'string' && /^[a-zA-Z0-9+/_-]+={0,2}$/.test(nonce)) styleEl.nonce = nonce;
  const color = config.brandColor;
  const hex = typeof color === 'string' && /^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(color);
  styleEl.textContent = getStyles(theme, hex ? color : undefined);
  shadow.appendChild(styleEl);

  // Create floating action button
  const fab = document.createElement('button');
  fab.className = `ai-widget-fab${isLeft ? ' left' : ''}`;
  fab.textContent = '\u{1F4AC}';
  fab.setAttribute('aria-label', copy.open);
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-haspopup', 'dialog');
  shadow.appendChild(fab);
  return { host, shadow, fab, locale, copy, position };
}
