import { describe, it, expect, afterEach } from 'vitest';
import { AISupportWidget } from './widget.js';
import type { WidgetConfig } from './types.js';

function getConfig(overrides?: Partial<WidgetConfig>): WidgetConfig {
  return {
    tenantKey: 'ten_test1',
    jwt: 'test-jwt-token',
    apiUrl: 'http://localhost:3000',
    theme: 'light',
    position: 'bottom-right',
    locale: 'en-US',
    ...overrides,
  };
}

function getShadow(): ShadowRoot {
  const host = document.getElementById('ai-support-widget');
  expect(host).toBeTruthy();
  return host!.shadowRoot!;
}

describe('Widget SDK', () => {
  afterEach(() => {
    const host = document.getElementById('ai-support-widget');
    if (host) host.remove();
  });

  // Test 1: Widget.init creates Shadow DOM container
  it('creates Shadow DOM container on init', () => {
    AISupportWidget.init(getConfig());
    const host = document.getElementById('ai-support-widget');
    expect(host).toBeTruthy();
    expect(host!.shadowRoot).toBeTruthy();
  });

  // Test 2: Widget.init renders chat button
  it('renders chat FAB button on init', () => {
    AISupportWidget.init(getConfig());
    const shadow = getShadow();
    const fab = shadow.querySelector('.ai-widget-fab');
    expect(fab).toBeTruthy();
    expect(fab!.textContent).toBeTruthy();
  });

  // Test 3: Chat panel opens on button click
  it('opens chat panel on FAB click', () => {
    AISupportWidget.init(getConfig());
    const shadow = getShadow();
    const fab = shadow.querySelector('.ai-widget-fab') as HTMLElement;
    fab.click();
    const panel = shadow.querySelector('.ai-widget-panel');
    expect(panel).toBeTruthy();
  });

  // Test 4: Chat panel hides (minimizes) on close button click
  it('minimizes chat panel on close button click', () => {
    AISupportWidget.init(getConfig());
    const shadow = getShadow();
    (shadow.querySelector('.ai-widget-fab') as HTMLElement).click();
    const panel = shadow.querySelector('.ai-widget-panel') as HTMLElement;
    expect(panel).toBeTruthy();

    const closeBtn = shadow.querySelector('.ai-close-btn') as HTMLElement;
    closeBtn.click();
    // Panel still in DOM but hidden
    expect(panel.classList.contains('hidden')).toBe(true);
  });

  // Test 12: Styles are isolated in Shadow DOM
  it('isolates styles in Shadow DOM', () => {
    AISupportWidget.init(getConfig());
    const shadow = getShadow();
    const styleEl = shadow.querySelector('style');
    expect(styleEl).toBeTruthy();
    expect(styleEl!.textContent).toContain('--ai-support-primary');
    // Styles not in document head (isolated)
    const headStyles = document.querySelectorAll('style');
    for (const s of headStyles) {
      expect(s.textContent).not.toContain('--ai-support-primary');
    }
  });

  it('uses the embedding document style nonce only for the current instance', async () => {
    const styleNonce = 'pTx5U7xB0e2RtO+FKU/ZCg==';
    const instance = AISupportWidget.init(getConfig({ styleNonce, brandColor: '#abc' }));
    await instance.open();
    const style = getShadow().querySelector('style');
    expect(style?.nonce).toBe(styleNonce);
    expect(style?.textContent).toContain('--ai-support-primary: #abc;');
    expect(getShadow().querySelector('.ai-widget-panel')).toBeTruthy();
    AISupportWidget.init(getConfig());
    expect(getShadow().querySelector('style')?.hasAttribute('nonce')).toBe(false);
  });

  it('ignores malformed nonces and limits custom colors to hex', () => {
    AISupportWidget.init(getConfig({ styleNonce: 'two words', brandColor: 'invalid-color' }));
    const style = getShadow().querySelector('style');
    expect(style?.hasAttribute('nonce')).toBe(false);
    expect(style?.textContent).toContain('--ai-support-primary: #2563eb;');
  });

  it('destroys widget and removes from DOM', () => {
    const instance = AISupportWidget.init(getConfig());
    expect(document.getElementById('ai-support-widget')).toBeTruthy();
    instance.destroy();
    expect(document.getElementById('ai-support-widget')).toBeNull();
  });
});
