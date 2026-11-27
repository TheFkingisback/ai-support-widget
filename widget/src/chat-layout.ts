import type { ChatPanelConfig } from './chat-types.js';
import type { widgetCopy } from './copy.js';

export function createPanelLayout(config: ChatPanelConfig, copy: ReturnType<typeof widgetCopy>) {
  const { position, onClose } = config;
  const isLeft = position === 'bottom-left';

  const panel = document.createElement('div');
  panel.className = `ai-widget-panel${isLeft ? ' left' : ''}`;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', copy.chat);

  // Header
  const header = document.createElement('div');
  header.className = 'ai-widget-header';
  const title = document.createElement('h2');
  title.className = 'ai-widget-header-title';
  title.textContent = copy.support;
  title.id = 'ai-widget-title';
  panel.setAttribute('aria-labelledby', 'ai-widget-title');
  const closeBtn = document.createElement('button');
  closeBtn.className = 'ai-close-btn';
  closeBtn.textContent = '\u2715';
  closeBtn.setAttribute('aria-label', copy.minimize);
  closeBtn.addEventListener('click', onClose);
  const endBtn = document.createElement('button');
  endBtn.className = 'ai-end-btn';
  endBtn.textContent = copy.end;
  endBtn.setAttribute('aria-label', copy.endLabel);
  endBtn.style.display = 'none';
  header.appendChild(title);
  if (config.handoffUrl) {
    const support = document.createElement('a');
    support.href = config.handoffUrl;
    support.textContent = copy.humanHelp;
    support.className = 'ai-widget-handoff';
    support.target = '_blank';
    support.rel = 'noopener noreferrer';
    header.appendChild(support);
  }
  header.appendChild(endBtn);
  header.appendChild(closeBtn);

  // Messages
  const messagesEl = document.createElement('div');
  messagesEl.className = 'ai-widget-messages';
  messagesEl.setAttribute('role', 'log');
  messagesEl.setAttribute('aria-live', 'polite');
  messagesEl.setAttribute('aria-label', copy.messages);

  // Input
  const inputBar = document.createElement('div');
  inputBar.className = 'ai-widget-input';
  inputBar.setAttribute('role', 'form');
  inputBar.setAttribute('aria-label', copy.composer);
  const input = document.createElement('input');
  input.type = 'text';
  input.dir = 'auto';
  input.placeholder = copy.placeholder;
  input.setAttribute('aria-label', copy.messageLabel);
  const sendBtn = document.createElement('button');
  sendBtn.textContent = copy.send;
  sendBtn.setAttribute('aria-label', copy.sendLabel);
  inputBar.appendChild(input);
  inputBar.appendChild(sendBtn);

  panel.appendChild(header);
  panel.appendChild(messagesEl);
  panel.appendChild(inputBar);

  const suggestion = document.createElement('details');
  suggestion.className = 'ai-suggestion';
  const summary = document.createElement('summary');
  summary.textContent = copy.suggest;
  const ideaForm = document.createElement('form');
  const idea = document.createElement('textarea');
  idea.dir = 'auto';
  idea.required = true;
  idea.maxLength = 2000;
  idea.placeholder = copy.suggestPrompt;
  idea.setAttribute('aria-label', copy.suggestPrompt);
  const submitIdea = document.createElement('button');
  submitIdea.type = 'submit';
  submitIdea.textContent = copy.suggestSend;
  const ideaStatus = document.createElement('span');
  ideaStatus.setAttribute('role', 'status');
  ideaForm.append(idea, submitIdea, ideaStatus);
  suggestion.append(summary, ideaForm);
  panel.appendChild(suggestion);

  return { panel, input, sendBtn, endBtn, suggestion, ideaForm, idea, submitIdea, ideaStatus, messagesEl };
}
