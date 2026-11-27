import type { Case, Message, SuggestedAction, ApiError } from './types.js';

export interface ApiClientConfig {
  apiUrl: string;
  locale?: string;
  getJwt: () => string;
  onTokenRefresh?: () => Promise<string>;
  signal?: AbortSignal;
}

export interface ApiClient {
  resumeCreation(clientTurnId: string): ReturnType<ApiClient['createCase']>;
  createCase(message: string, context?: Record<string, unknown>, clientTurnId?: string): Promise<{ case: Case; snapshot: { id: string }; aiMessage?: Message }>;
  getCase(caseId: string): Promise<{ case: Case; messages: Message[] }>;
  sendMessage(caseId: string, content: string, replyToMessageId?: string, clientTurnId?: string): Promise<Message>;
  addFeedback(caseId: string, feedback: 'positive' | 'negative'): Promise<void>;
  closeCase(caseId: string, resolution: 'resolved' | 'unresolved', rating?: number): Promise<void>;
  submitSuggestion(caseId: string, content: string): Promise<{ id: string }>;
  executeAction(caseId: string, action: SuggestedAction): Promise<string>;
  escalate(caseId: string, reason?: string): Promise<{ ticketId: string; ticketUrl: string }>;
}

export function createApiClient(config: ApiClientConfig): ApiClient {
  let jwt = config.getJwt();
  let observedJwt = jwt;

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (config.signal?.aborted) throw new Error('Support session closed');
    const current = config.getJwt();
    if (current !== observedJwt) { jwt = current; observedJwt = current; }
    const url = `${config.apiUrl}${path}`;
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${jwt}`,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let res = await fetch(url, {
      signal: config.signal,
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401 && config.onTokenRefresh) {
      jwt = await config.onTokenRefresh();
      if (config.signal?.aborted) throw new Error('Support session closed');
      res = await fetch(url, {
      signal: config.signal,
        method,
        headers: { ...headers, Authorization: `Bearer ${jwt}` },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    }

    if (!res.ok) {
      const err: ApiError = await res.json().catch(() => ({
        statusCode: res.status,
        error: 'UNKNOWN',
        message: res.statusText,
      }));
      throw { ...err, statusCode: res.status };
    }

    return res.json() as Promise<T>;
  }

  // Only identified conversation turns can be recovered after an ambiguous response.
  async function turnRequest<T>(id: string | undefined, path: string, body: unknown): Promise<T> {
    const submit = () => request<T>('POST', path, body);
    if (!id) return submit();
    const deadline = Date.now() + 5 * 60_000;
    let delay = 1000;
    let checkStatus = false;
    while (true) {
      try {
        if (!checkStatus) return await submit();
        const status = await request<{state: 'retry' | 'pending'} | {state: 'complete'; value: T}>(
          'GET', '/api/turns/' + encodeURIComponent(id) + '/status');
        if (status.state === 'complete') return status.value;
        if (status.state === 'retry') return await submit();
      } catch (error) {
        const e = error as Partial<ApiError>;
        const transient = error instanceof TypeError || error instanceof SyntaxError || e.error === 'TURN_IN_PROGRESS'
          || e.error === 'ACTION_CONVERSATION_BUSY' || e.statusCode === 429
          || (e.statusCode !== undefined && e.statusCode >= 500 && e.statusCode <= 599);
        if (!transient || e.error === 'TURN_CONTEXT_PENDING' || config.signal?.aborted || Date.now() >= deadline) throw error;
      }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for the conversation');
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new Error('Support session closed')); };
        const timer = setTimeout(() => { config.signal?.removeEventListener('abort', abort); resolve(); }, delay);
        if (config.signal?.aborted) abort();
        else config.signal?.addEventListener('abort', abort, { once: true });
      });
      delay = Math.min(10_000, delay * 2);
      checkStatus = true;
    }
  }

  return {
    resumeCreation(clientTurnId) {
      return turnRequest(clientTurnId, '/api/turns/' + encodeURIComponent(clientTurnId) + '/resume-creation',
        config.locale ? { locale: config.locale } : {});
    },
    async createCase(message: string, context?: Record<string, unknown>, clientTurnId?: string) {
      return turnRequest<{ case: Case; snapshot: { id: string }; aiMessage?: Message }>(clientTurnId, '/api/cases', {
        message, ...(context ? { context } : {}), ...(clientTurnId ? { clientTurnId } : {}),
        ...(config.locale ? { locale: config.locale } : {}),
      });
    },

    async getCase(caseId: string) {
      return request<{ case: Case; messages: Message[] }>('GET', `/api/cases/${caseId}`);
    },

    async sendMessage(caseId: string, content: string, replyToMessageId?: string, clientTurnId?: string) {
      const data = await turnRequest<{ message: Message }>(clientTurnId, `/api/cases/${caseId}/messages`, {
        content, ...(replyToMessageId ? { replyToMessageId } : {}), ...(clientTurnId ? { clientTurnId } : {}),
        ...(config.locale ? { locale: config.locale } : {}),
      });
      return data.message;
    },

    async addFeedback(caseId: string, feedback: 'positive' | 'negative') {
      await request<{ ok: true }>('POST', `/api/cases/${caseId}/feedback`, { feedback });
    },

    async closeCase(caseId: string, resolution: 'resolved' | 'unresolved', rating?: number) {
      await request<{ ok: true }>('POST', `/api/cases/${caseId}/close`, { resolution, rating });
    },
    submitSuggestion(caseId: string, content: string) {
      return request<{ id: string }>('POST', `/api/cases/${caseId}/suggestions`, { content });
    },

    async executeAction(caseId: string, action: SuggestedAction) {
      const data = await request<{ result: string }>(
        'POST', `/api/cases/${caseId}/actions`, { action },
      );
      return data.result;
    },
    async escalate(caseId: string, reason?: string) {
      return request<{ ticketId: string; ticketUrl: string }>('POST', `/api/cases/${caseId}/escalate`, { reason });
    },
  };
}
