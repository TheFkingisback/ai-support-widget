import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { pendingTurns } from './pending-turn.js';
import { createChatPanel } from './chat.js';
import { createMockApiClient, mockAssistantMessage, mockCase } from './test-helpers.js';

afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });
it('resumes an interrupted creation using its server-side snapshot after the host page changes', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const pending = pendingTurns('["tenant","user"]','https://support.example');
  const original = await pending.start(null,'same first message');
  const api = createMockApiClient();
  vi.mocked(api.resumeCreation).mockResolvedValue({case:{...mockCase(),id:original.expectedCaseId!},
    snapshot:{id:'saved'},aiMessage:mockAssistantMessage()});
  const panel = createChatPanel({ apiClient:api,pending,locale:'en-US',position:'bottom-left',onClose(){},
    initialCaseId:original.expectedCaseId,context:{page:'changed'} });
  panel.element.querySelector('input')!.value = 'same first message';
  panel.element.querySelector<HTMLButtonElement>('.ai-widget-input button')!.click();
  await vi.waitFor(() => expect(api.resumeCreation).toHaveBeenCalledWith(original.id));
  expect(api.createCase).not.toHaveBeenCalled();
  expect(pending.read()).toBeNull();
});
it('restores the original ID and proposal after a reload and clears the intent when history proves completion', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const identity = JSON.stringify(['tenant','user']);
  const fresh = () => pendingTurns(identity, 'https://support.example');
  const api = createMockApiClient();
  const make = (proposal: string) => createChatPanel({ apiClient: api, pending: fresh(), locale: 'en-US',
    position: 'bottom-left', onClose() {}, initialCaseId: 'case', initialMessages: [{ ...mockAssistantMessage(), id: proposal }] });
  const submit = (panel: ReturnType<typeof make>) => {
    panel.element.querySelector('input')!.value = 'confirm';
    panel.element.querySelector<HTMLButtonElement>('.ai-widget-input button')!.click();
  };
  vi.mocked(api.sendMessage).mockRejectedValueOnce(new Error('lost HTTP response'));
  const first = make('shown');
  submit(first);
  await vi.waitFor(() => expect(first.element.querySelector('[data-send-error]')).toBeTruthy());
  const args = vi.mocked(api.sendMessage).mock.calls[0];
  first.destroy();
  const second = make('different-message');
  submit(second);
  await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.sendMessage).mock.calls[1]).toEqual(args);
  expect(fresh().read()).toBeNull();
  const initial = await fresh().start(null, 'private message');
  expect(initial.expectedCaseId).toMatch(/^cas_[a-f0-9]{64}$/);
  expect(JSON.stringify(sessionStorage)).not.toContain('private message');
  expect(pendingTurns('["tenant","another"]', 'https://support.example').read()).toBeNull();
  await fresh().restore(initial.expectedCaseId!, [initial.expectedCaseId!.replace('cas_', 'msg_assistant_')]);
  expect(fresh().read()).toBeNull();
});
