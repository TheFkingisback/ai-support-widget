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
      throw err;
    }

    return res.json() as Promise<T>;
  }

  return {
    resumeCreation(clientTurnId) {
      return request('POST', '/api/turns/' + encodeURIComponent(clientTurnId) + '/resume-creation',
        config.locale ? { locale: config.locale } : {});
    },
    async createCase(message: string, context?: Record<string, unknown>, clientTurnId?: string) {
      return request<{ case: Case; snapshot: { id: string }; aiMessage?: Message }>('POST', '/api/cases', {
        message, ...(context ? { context } : {}), ...(clientTurnId ? { clientTurnId } : {}),
        ...(config.locale ? { locale: config.locale } : {}),
      });
    },

    async getCase(caseId: string) {
      return request<{ case: Case; messages: Message[] }>('GET', `/api/cases/${caseId}`);
    },

    async sendMessage(caseId: string, content: string, replyToMessageId?: string, clientTurnId?: string) {
      const data = await request<{ message: Message }>('POST', `/api/cases/${caseId}/messages`, {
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
