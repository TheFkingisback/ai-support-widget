import { sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { errorCode, log } from './logger.js';

// A successful commit under these settings waits for a durable standby acknowledgement.
export const synchronousWrites = sql`current_setting('synchronous_commit') in ('on','remote_apply')
  and trim(current_setting('synchronous_standby_names')) <> ''`;

// Each probe commits a write on the shared primary, so a healthy result is reused for successTtlMs;
// a failed one is retried after a second so a recovered origin rejoins quickly.
export function originReadiness(db: PostgresJsDatabase, workerProbe: () => Promise<boolean>, requireSync = false,
  successTtlMs = 30_000) {
  let inflight: Promise<boolean> | undefined;
  let expires = 0;
  let last = false;
  async function check() {
    const checks = await Promise.allSettled([
      db.transaction(async tx => {
        await tx.execute(sql`set local statement_timeout = '2s'`);
        const rows = await tx.execute(sql`update support_origin_probe set checked_at=now() where singleton
          and ${requireSync ? synchronousWrites : sql`true`} returning singleton`);
        return rows.length === 1;
      }), workerProbe(),
    ]);
    for (const check of checks) if (check.status === 'rejected') throw check.reason;
    return checks.every(check => check.status === 'fulfilled' && check.value);
  }
  return async () => {
    if (Date.now() < expires) return last;
    inflight ??= check().catch(error => {
      log.warn('Origin readiness check failed', undefined, { errorCode: errorCode(error) });
      return false;
    }).then(ok => {
      last = ok;
      expires = Date.now() + (ok ? successTtlMs : 1000);
      return ok;
    }).finally(() => { inflight = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([inflight, new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 3500); })]); }
    finally { clearTimeout(timer); }
  };
}
