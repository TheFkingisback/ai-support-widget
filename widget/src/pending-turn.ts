interface PendingTurn {
  id: string;
  textHash: string;
  caseId: string | null;
  replyTo?: string;
  expectedCaseId?: string;
}

async function hash(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Store only identifiers in this tab. JWTs, message bodies and application context stay out of storage.
export function pendingTurns(identity: string, apiUrl: string, signal?: AbortSignal) {
  const key = 'ai_support_pending_' + JSON.stringify([apiUrl, identity]);
  let fallback: PendingTurn | null = null;
  function read(): PendingTurn | null {
    try {
      const row = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      return row && /^[0-9a-f-]{36}$/i.test(row.id) && /^[0-9a-f]{64}$/.test(row.textHash)
        && /^[\w-]{1,200}$/.test(row.expectedCaseId) && (row.caseId === null || typeof row.caseId === 'string') ? row : fallback;
    }
    catch { return fallback; }
  }
  function clear(id?: string) {
    if (id && read()?.id !== id) return;
    fallback = null;
    try { sessionStorage.removeItem(key); } catch { /* tab storage unavailable */ }
  }
  return {
    read, clear,
    async restore(caseId: string, messageIds: string[]) {
      const old = read();
      if (!old || old.expectedCaseId !== caseId) return;
      const turnKey = await hash(JSON.stringify([...JSON.parse(identity), old.id]));
      if (messageIds.includes('msg_assistant_' + turnKey)) clear(old.id);
    },
    async start(caseId: string | null, text: string, replyTo?: string) {
      const textHash = await hash(text);
      const old = read();
      if (old && old.textHash === textHash && (old.caseId === caseId || old.expectedCaseId === caseId)) return old;
      const id = crypto.randomUUID();
      const expectedCaseId = caseId ?? 'cas_' + await hash(JSON.stringify([...JSON.parse(identity), id]));
      if (signal?.aborted) throw new Error('Support session closed');
      const turn = { id, textHash, caseId, replyTo, expectedCaseId };
      fallback = turn;
      try { sessionStorage.setItem(key, JSON.stringify(turn)); } catch { /* keep in memory */ }
      return turn;
    },
  };
}
