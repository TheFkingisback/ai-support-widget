import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

export interface DurableRef { turn: string; generation: string }

export function durableTurns(db: PostgresJsDatabase, queue: string) {
  const scope = (ref: DurableRef) => sql`queue=${queue} and turn_id=${ref.turn} and generation=${ref.generation}`;
  return {
    async submit(turn: string, payload: string): Promise<DurableRef> {
      const rows = await db.execute<{generation: string}>(sql`insert into support_queue_turns as old
        (queue,turn_id,generation,payload) values (${queue},${turn},${randomUUID()},${payload})
        on conflict (queue,turn_id) do update set generation=excluded.generation, payload=excluded.payload,
        outcome=null,retryable=false,dispatch_after=now(),expires_at=excluded.expires_at
        where old.retryable or old.expires_at<=now() returning generation`);
      const row = rows[0] ?? (await db.execute<{generation: string}>(sql`select generation from support_queue_turns
        where queue=${queue} and turn_id=${turn}`))[0];
      if (!row) throw new Error('Turn expired during submission');
      return {turn, generation: row.generation};
    },
    async load(ref: DurableRef) {
      const [row] = await db.execute<{payload: string | null; outcome: string | null}>(sql`select payload,outcome
        from support_queue_turns where ${scope(ref)} and expires_at>now()`);
      return row;
    },
    async finish(ref: DurableRef, outcome: string, retryable: boolean) {
      await db.execute(sql`update support_queue_turns set payload=null,outcome=${outcome},retryable=${retryable}
        where ${scope(ref)} and outcome is null`);
    },
    async due(): Promise<DurableRef[]> {
      return db.execute<DurableRef & Record<string, unknown>>(sql`with batch as (
        select turn_id from support_queue_turns where queue=${queue} and outcome is null
        and dispatch_after<=now() and expires_at>now() order by dispatch_after limit 32 for update skip locked)
        update support_queue_turns t set dispatch_after=now()+interval '20 seconds' from batch
        where t.queue=${queue} and t.turn_id=batch.turn_id returning t.turn_id as turn,t.generation`);
    },
    async prune() {
      await db.execute(sql`delete from support_queue_turns where queue=${queue} and expires_at<=now()`);
      await db.execute(sql`delete from support_mcp_sessions where expires_at<=now()`);
    },
  };
}
