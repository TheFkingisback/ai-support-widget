import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { starter } from '../../document-policy';
import manifest from '../../public/widget.manifest.json';
import { WorkspaceConsole } from './workspace-console';

vi.mock('@/lib/workspace-api', () => ({
  suggestionStatuses: ['new'],
  workspaceApi: {
    get: async () => ({ name: 'Fixture', role: 'support' }),
    conversations: async () => ({ conversations: [], next: null }),
    suggestions: async () => ({ suggestions: [], next: null }),
    sandbox: async () => ({ tenantKey: 'sample', userId: 'sample', jwt: 'fixture' }),
  },
}));

it('opens the sandbox with the nonce of the live document', async () => {
  const script = document.createElement('script');
  script.nonce = 'qsW9XN6h66H1GmT3xLE7KG2R';
  document.head.append(script);
  // Run the shipped IIFE in the test window, just as a script tag would.
  vi.stubGlobal('AISupportWidget', undefined);
  createRequire(import.meta.url)('../../public/' + manifest.file);
  const view = render(<WorkspaceConsole />);
  try {
    fireEvent.click(await screen.findByText('Open sandbox chat'));
    await waitFor(() => {
      const root = document.getElementById('ai-support-widget')?.shadowRoot;
      const style = root?.querySelector('style');
      expect(style?.nonce).toBe(script.nonce);
      const hash = createHash('sha256').update(style?.textContent ?? '').digest('base64');
      expect(starter).toContain(`style-src 'self' 'sha256-${hash}'`);
      expect(root?.querySelector('.ai-widget-panel')).toBeTruthy();
    });
  } finally {
    view.unmount();
    script.remove();
    vi.unstubAllGlobals();
  }
});
