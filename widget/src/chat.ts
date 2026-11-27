import type { ChatPanelConfig, ChatPanel } from './chat-types.js';
import { createPanelLayout } from './chat-layout.js';
import { widgetCopy } from './copy.js';
export type { ChatPanelConfig, ChatPanel } from './chat-types.js';
import type { Message } from './types.js';
import { renderMessage, createCloseFlow, type ChatRendererDeps } from './chat-renderer.js';

export function createChatPanel(config: ChatPanelConfig): ChatPanel {
  const { apiClient, locale, onClose } = config;
  const copy = widgetCopy(locale);
  const { panel, input, sendBtn, endBtn, suggestion, ideaForm, idea, submitIdea, ideaStatus, messagesEl } = createPanelLayout(config, copy);

  let caseId: string | null = config.initialCaseId ?? null;
  let sending = false;
  let lastAssistantMessageId: string | undefined;
  let closeFlowShown = false;
  suggestion.hidden = !caseId;
  ideaForm.addEventListener('submit', async event => {
    event.preventDefault();
    const content = idea.value.trim();
    if (!content || !caseId || submitIdea.disabled) return;
    submitIdea.disabled = true;
    idea.readOnly = true;
    ideaStatus.textContent = '';
    try {
      await apiClient.submitSuggestion(caseId, content);
      ideaStatus.textContent = copy.suggestSent;
      idea.value = '';
    } catch {
      ideaStatus.textContent = copy.suggestFailed;
    } finally {
      submitIdea.disabled = false;
      idea.readOnly = false;
    }
  });

  // Show "End Session" when there's an active case
  if (caseId) endBtn.style.display = '';

  endBtn.addEventListener('click', () => {
    if (!caseId || closeFlowShown) return;
    closeFlowShown = true;
    messagesEl.appendChild(createCloseFlow(getDeps()));
    messagesEl.scrollTop = messagesEl.scrollHeight;
  });

  // Restore previous messages if resuming
  if (config.initialMessages && config.initialMessages.length > 0) {
    for (const msg of config.initialMessages) {
      appendRendered(msg);
    }
  }

  async function sendProgrammatic(text: string): Promise<void> {
    if (!caseId || sending) return;
    sending = true;
    const typing = showTyping();
    try {
      const turn = await config.pending?.start(caseId, text, lastAssistantMessageId);
      const aiMsg = await apiClient.sendMessage(caseId, text, turn ? turn.replyTo : lastAssistantMessageId, turn?.id ?? crypto.randomUUID());
      if (turn) config.pending?.clear(turn.id);
      typing.remove();
      appendRendered(aiMsg);
    } catch {
      typing.remove();
      const errEl = document.createElement('div');
      errEl.className = 'ai-msg system';
      errEl.textContent = copy.responseFailed;
      messagesEl.appendChild(errEl);
    } finally {
      sending = false;
    }
  }

  function getDeps(): ChatRendererDeps {
    return {
      apiClient, locale, messagesEl, panelEl: panel,
      caseId: caseId ?? '',
      onCaseClosed: config.onCaseClosed,
      onSendMessage: sendProgrammatic,
    };
  }

  function showTyping(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'ai-typing';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.textContent = copy.thinking;
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return el;
  }

  function appendRendered(msg: Message): void {
    if (msg.role === 'assistant') lastAssistantMessageId = msg.id;
    messagesEl.appendChild(renderMessage(msg, getDeps()));
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  let previousDraft: { text: string; id?: string; context?: Record<string, unknown> } | undefined;
  async function handleSend(): Promise<void> {
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    sendBtn.setAttribute('disabled', '');
    input.readOnly = true;
    messagesEl.querySelector('[data-send-error]')?.remove();

    const typing = showTyping();
    try {
      const restored = !previousDraft && config.pending?.read()?.id;
      if (previousDraft?.text !== text) {
        const context = !caseId ? (config.getContext ? config.getContext() : config.context) : undefined;
        previousDraft = { text, id: globalThis.crypto?.randomUUID?.(), context: context && JSON.parse(JSON.stringify(context)) as Record<string, unknown> };
      }
      const turn = await config.pending?.start(caseId, text, lastAssistantMessageId);
      const turnId = turn?.id ?? previousDraft.id;
      let aiMsg: Message;
      if (!caseId || turn?.caseId === null) {
        const create = () => apiClient.createCase(text, previousDraft?.context, turnId);
        const result = restored && restored === turnId ? await apiClient.resumeCreation(restored).catch(error => {
          if (error?.error === 'TURN_NOT_FOUND' || error?.error === 'TURN_CONTEXT_PENDING' || error?.statusCode === 404) return create();
          throw error;
        }) : await create();
        caseId = result.case.id;
        suggestion.hidden = false;
        config.onCaseCreated?.(caseId);
        endBtn.style.display = '';
        if (result.aiMessage) aiMsg = result.aiMessage;
        else {
          if (turn) config.pending?.clear(turn.id);
          const followup = await config.pending?.start(caseId, text, lastAssistantMessageId);
          aiMsg = await apiClient.sendMessage(caseId, text, lastAssistantMessageId, followup?.id ?? crypto.randomUUID());
          if (followup) config.pending?.clear(followup.id);
        }
      } else {
        aiMsg = await apiClient.sendMessage(caseId, text, turn ? turn.replyTo : lastAssistantMessageId, turnId);
      }
      typing.remove();
      const userMsg: Message = {
        id: 'local_u', caseId, role: 'user', content: text,
        actions: [], evidence: [], confidence: null, createdAt: new Date().toISOString(),
      };
      appendRendered(userMsg);
      appendRendered(aiMsg);
      input.value = '';
      previousDraft = undefined;
      if (turn) config.pending?.clear(turn.id);
    } catch (failure) {
      typing.remove();
      const unknown = failure && typeof failure === 'object' && 'error' in failure && failure.error === 'TURN_OUTCOME_UNKNOWN';
      const errEl = document.createElement('div');
      errEl.className = 'ai-msg system';
      errEl.dataset.sendError = '';
      errEl.setAttribute('role', 'status');
      errEl.textContent = unknown ? copy.turnResultUnknown : copy.sendFailed + ' ';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = copy.retry;
      retry.addEventListener('click', () => void handleSend());
      if (!unknown) errEl.appendChild(retry);
      messagesEl.appendChild(errEl);
    } finally {
      sending = false;
      input.readOnly = false;
      sendBtn.removeAttribute('disabled');
    }
  }

  sendBtn.addEventListener('click', handleSend);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) handleSend();
  });

  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') onClose();
  });

  return {
    element: panel,
    destroy() { panel.remove(); },
    focus() { input.focus(); },
    hide() { panel.classList.add('hidden'); },
    show() { panel.classList.remove('hidden'); },
  };
}
