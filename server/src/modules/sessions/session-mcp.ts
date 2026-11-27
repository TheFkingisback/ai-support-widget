import type Redis from 'ioredis';
import { sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { z } from 'zod';
import { encryptToken, decryptToken } from '../admin/encryption.js';
import { validateMcpUrl } from '../orchestrator/mcp-network.js';
import { WIDGET_SESSION_SECONDS } from '../../shared/token-policy.js';

export const sessionServers = z.array(z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  url: z.string().max(2048).transform(url => validateMcpUrl(url).href),
  accessToken: z.string().min(1).max(8192).regex(/^[A-Za-z0-9._~+/-]+=*$/)
    .refine(token => !/^(sik_|tsk_)/.test(token), 'Expected a delegated MCP access token'),
}).strict()).max(8).superRefine((servers, ctx) => {
  for (const key of ['id', 'url', 'accessToken'] as const) {
    if (new Set(servers.map(s => s[key])).size !== servers.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate MCP server ' + key });
  }
});
export type SessionServer = z.output<typeof sessionServers>[number];
export interface SessionBinding { tenantId: string; userId: string; sid: string }
export function sessionMcpStore(redis: Pick<Redis, 'get' | 'set'>, db?: PostgresJsDatabase) {
  const key = (sid: string) => 'support:session-mcp:' + sid;
  return {
    async save(binding: SessionBinding, servers: SessionServer[]) {
      const payload = encryptToken(JSON.stringify({ ...binding, servers }));
      if (db) await db.execute(sql`insert into support_mcp_sessions (sid,payload,expires_at)
        values (${binding.sid},${payload},now()+${WIDGET_SESSION_SECONDS} * interval '1 second')
        on conflict (sid) do update set payload=excluded.payload, expires_at=excluded.expires_at`);
      // Older origin versions still read Redis while the release is rolling.
      await redis.set(key(binding.sid), payload, 'EX', WIDGET_SESSION_SECONDS);
    },
    async resolve(tenantId: string, userId: string, sid?: string): Promise<SessionServer[]> {
      if (!sid) return [];
      const rows = db ? await db.execute<{payload: string}>(sql`select payload from support_mcp_sessions
        where sid=${sid} and expires_at>now()`) : [];
      const encrypted = rows[0]?.payload ?? await redis.get(key(sid));
      if (!encrypted) return [];
      const data = JSON.parse(decryptToken(encrypted));
      return data.tenantId === tenantId && data.userId === userId && data.sid === sid ? sessionServers.parse(data.servers) : [];
    },
  };
}
