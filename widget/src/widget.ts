import { sessionIdentity } from './session-identity.js';
import { pendingTurns } from './pending-turn.js';
import { createWidgetHost } from './widget-host.js';
import type { WidgetConfig, WidgetInstance } from './types.js';
import { createApiClient, type ApiClient } from './api.js';
import { createChatPanel, type ChatPanel } from './chat.js';
import { saveCaseId, loadCaseId, clearCaseId } from './persistence.js';
import { localeInfo } from '@ai-support/shared/locales';
import { messagesFor } from '@ai-support/shared/messages';

export type { WidgetInstance } from './types.js';

export class AISupportWidget {
  private static instance: WidgetInstance | null = null;

  static localization(input?: string) {
    const info = localeInfo(input);
    return { ...info, messages: messagesFor(info.locale) };
  }

  static init(config: WidgetConfig): WidgetInstance {
    AISupportWidget.instance?.destroy();

    let handoffUrl: string | undefined;
    try {
      if (config.handoffUrl) {
        const url = new URL(config.handoffUrl, window.location.href);
        if (url.protocol === 'https:' && !url.username && !url.password) handoffUrl = url.href;
      }
    } catch { /* invalid handoff destination */ }
    const tenantKey = config.tenantKey;
    const identity = sessionIdentity(config.jwt, tenantKey);
    let disposed = false;
    let generation = 0;
    let opening: Promise<void> | null = null;
    const abort = new AbortController();
    const pending = identity && globalThis.crypto?.subtle ? pendingTurns(identity, config.apiUrl, abort.signal) : undefined;
    try { localStorage.removeItem(`ai_support_${tenantKey}_caseId`); } catch { /* unavailable */ }
    const clearStored = () => { if (identity) clearCaseId(identity); };
    const saveStored = (id: string) => { if (!disposed && identity) saveCaseId(identity, id); };
    const { host, shadow, fab, locale, copy, position } = createWidgetHost(config);

    let jwt = config.jwt;
    const apiClient: ApiClient = createApiClient({
      apiUrl: config.apiUrl,
      locale,
      getJwt: () => jwt,
      signal: abort.signal,
      onTokenRefresh: config.onTokenRefresh
        ? async () => {
            const fresh = await config.onTokenRefresh!();
            updateJwt(fresh);
            return jwt;
          }
        : undefined,
    });

    let chatPanel: ChatPanel | null = null;
    let panelVisible = false;

    function handleCaseClosed(): void {
      pending?.clear();
      clearStored();
      chatPanel?.destroy();
      chatPanel = null;
      panelVisible = false;
      fab.setAttribute('aria-expanded', 'false');
      fab.setAttribute('aria-label', copy.open);
    }

    function showPanel(panel: ChatPanel): void {
      shadow.appendChild(panel.element);
      panelVisible = true;
      fab.setAttribute('aria-expanded', 'true');
      fab.setAttribute('aria-label', copy.minimize);
      panel.focus();
    }

    async function openPanel(): Promise<void> {
      const version = generation;
      if (config.onOpen) await config.onOpen();
      if (disposed || generation !== version) return;
      if (chatPanel && !panelVisible) {
        chatPanel.show();
        panelVisible = true;
        fab.setAttribute('aria-expanded', 'true');
        fab.setAttribute('aria-label', copy.minimize);
        chatPanel.focus();
        return;
      }
      if (chatPanel) return;

      const storedCaseId = pending?.read()?.expectedCaseId ?? (identity ? loadCaseId(identity) : null);
      if (storedCaseId) {
        try {
          const { case: caseData, messages } = await apiClient.getCase(storedCaseId);
          if (disposed || generation !== version) return;
          if (caseData.status === 'active' && sessionIdentity(jwt, tenantKey) === identity) {
            await pending?.restore(storedCaseId, messages.map(message => message.id));
            if (disposed || generation !== version) return;
            saveStored(storedCaseId);
            chatPanel = createChatPanel({
              apiClient, locale, position, handoffUrl, pending,
              onClose: minimize, onCaseClosed: handleCaseClosed,
              getContext: () => config.context,
              initialCaseId: storedCaseId,
              initialMessages: messages,
              onCaseCreated: saveStored,
            });
            showPanel(chatPanel);
            return;
          }
          // Case is closed — clear and start fresh
          pending?.clear();
          clearStored();
        } catch (error) {
          if (disposed || generation !== version) return;
          if ((error as { statusCode?: number })?.statusCode !== 404) throw error;
          clearStored();
        }
      }

      if (disposed || generation !== version) return;
      chatPanel = createChatPanel({
        apiClient, locale, position, handoffUrl, pending,
        onClose: minimize, onCaseClosed: handleCaseClosed,
        getContext: () => config.context,
        onCaseCreated: saveStored,
      });
      showPanel(chatPanel);
    }

    function open(): Promise<void> {
      if (disposed) return Promise.reject(new Error('Support session closed'));
      if (opening) return opening;
      opening = openPanel().finally(() => { opening = null; });
      return opening;
    }

    function minimize(): void {
      chatPanel?.hide();
      panelVisible = false;
      fab.setAttribute('aria-expanded', 'false');
      fab.setAttribute('aria-label', copy.open);
      fab.focus();
    }

    function close(): void {
      generation++;
      chatPanel?.destroy();
      chatPanel = null;
      panelVisible = false;
      fab.setAttribute('aria-expanded', 'false');
      fab.setAttribute('aria-label', copy.open);
      fab.focus();
    }

    function destroy(): void {
      if (disposed) return;
      disposed = true;
      abort.abort();
      pending?.clear();
      clearStored();
      close();
      host.remove();
      if (AISupportWidget.instance === instance) AISupportWidget.instance = null;
    }

    fab.addEventListener('click', () => {
      if (panelVisible) minimize();
      else void open().catch(() => { fab.setAttribute('aria-label', copy.unavailable); });
    });

    function updateJwt(newJwt: string): void {
      if (disposed) throw new Error('Support session closed');
      if (sessionIdentity(newJwt, tenantKey) !== identity) {
        destroy();
        throw new Error('Support identity changed; initialize a new widget');
      }
      jwt = newJwt;
    }

    function updateContext(context: Record<string, unknown>): void {
      if (disposed) throw new Error('Support session closed');
      config.context = context;
    }

    const instance: WidgetInstance = { open, close, destroy, updateJwt, updateContext };
    AISupportWidget.instance = instance;
    return instance;
  }
}

// Expose globally for script tag usage
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>)['AISupportWidget'] = AISupportWidget;
}
