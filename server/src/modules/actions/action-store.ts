import { and, eq, desc, sql, type SQL } from 'drizzle-orm';
import { setTimeout as delay } from 'node:timers/promises';
import { synchronousWrites } from '../../shared/readiness.js';
import { pgTable, text, jsonb, timestamp, bigserial } from 'drizzle-orm/pg-core';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { AppError } from '../../shared/errors.js';
import { errorCode, log } from '../../shared/logger.js';
import type { ActionRecord, Principal, Proposal, ActionState } from './action-contract.js';

export const actionProposals = pgTable('action_proposals', {
  sequence: bigserial('sequence', { mode: 'number' }).notNull(),
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull(),
  userId: text('user_id').notNull(), caseId: text('case_id').notNull(),
  proposal: jsonb('proposal').$type<Proposal>().notNull(), state: text('state').$type<ActionState>().notNull(),
  connectorHash: text('connector_hash').notNull(), presentedMessageId: text('presented_message_id'),
  confirmationMessageId: text('confirmation_message_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});
export interface ActionStore {
  latest(p: Principal): Promise<ActionRecord | null>;
  save(p: ActionRecord, expected: ActionState): Promise<void>;
  insert(p: ActionRecord): Promise<void>;
}
const scope = (p: Principal) => and(eq(actionProposals.tenantId, p.tenantId),
  eq(actionProposals.userId, p.userId), eq(actionProposals.caseId, p.caseId));
/** Claim transitions atomically before calling a provider. No connection is held during network I/O. */
export function createActionStore(db: PostgresJsDatabase, requireSync = false, requireActionReplay = false): ActionStore {
  return {
    async latest(p) {
      const rows = await db.select().from(actionProposals).where(scope(p))
        .orderBy(desc(actionProposals.sequence)).limit(1);
      return rows[0] ?? null;
    },
    async insert(p) { await db.insert(actionProposals).values(p); },
    async save(p, expected) {
      const updatedAt = new Date();
      const rows = await db.update(actionProposals).set({ state: p.state,
        presentedMessageId: p.presentedMessageId, confirmationMessageId: p.confirmationMessageId, updatedAt,
      }).where(and(scope(p), eq(actionProposals.id, p.id), eq(actionProposals.state, expected),
        requireSync && p.state === 'executing' ? synchronousWrites : undefined)).returning({ id: actionProposals.id });
      if (!rows.length) throw new AppError(409, 'ACTION_STATE_CONFLICT', 'Proposal is unavailable');
      if (!requireActionReplay || p.state !== 'executing') return;
      // updatedAt identifies this claim, so a claim made after a promotion is never mistaken for it.
      const claim = and(scope(p), eq(actionProposals.id, p.id), eq(actionProposals.state, 'executing'),
        eq(actionProposals.updatedAt, updatedAt));
      const replicated = await reachedStandby(claim).catch(error => {
        log.warn('Action claim replication check failed', undefined, { proposalId: p.id, errorCode: errorCode(error) });
        return false;
      });
      if (replicated) return;
      // With one data node down, actions keep working. Losing this node too could repeat an email;
      // providers derive payment keys from the proposal, so a repeated charge is refused.
      const [held] = await db.select({ id: actionProposals.id }).from(actionProposals).where(claim);
      if (!held) throw new AppError(409, 'ACTION_STATE_CONFLICT', 'Proposal is unavailable');
      log.warn('Action dispatched without a standby copy', undefined, { proposalId: p.id });
    },
  };

  // Prefer a claim that is durable on both data nodes: a promotion that lost it would let the
  // same confirmation be dispatched again.
  async function reachedStandby(claim: SQL | undefined): Promise<boolean> {
    const [row] = await db.execute<{ barrier: string }>(sql`
      SELECT pg_current_wal_insert_lsn()::text AS barrier FROM action_proposals WHERE ${claim}`);
    if (!row) return false;
    const deadline = Date.now() + 5000;
    do {
      const [state] = await db.execute<{ safe: boolean }>(sql`
        SELECT sentinel_guard.replayed(${row.barrier}::pg_lsn) AS safe FROM action_proposals WHERE ${claim}`);
      if (state?.safe) return true;
      await delay(150);
    } while (Date.now() < deadline);
    return false;
  }
}
