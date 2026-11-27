import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GatewayService } from './gateway.service.js';
import type { TurnIdempotency } from './turn-idempotency.js';
import type { RateLimiter } from './rate-limiter.js';
import type { SnapshotService } from '../snapshot/snapshot.service.js';
import type { OrchestratorService } from '../orchestrator/orchestrator.types.js';
import { validateBody } from '../../shared/validation.js';
import { AppError } from '../../shared/errors.js';
import { matchLocale } from '@ai-support/shared/locales';

export function registerCreationRecovery(app: FastifyInstance, turns: TurnIdempotency, gateway: GatewayService,
  snapshots: SnapshotService, orchestrator: OrchestratorService, limiter?: RateLimiter) {
  app.get('/api/turns/:id/status', { preHandler: [app.authenticate] }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = validateBody(z.object({ id: z.string().uuid() }), request.params);
    const { tenantId, userId } = request.authPayload;
    await limiter?.check(`turn-status:${tenantId}:${userId}`, 120, 60000, request.id);
    const status = await turns.status(tenantId, userId, id);
    if (status.state !== 'created') return status;
    const { case: conversation } = await gateway.getCase(status.caseId, tenantId, userId, request.id);
    return { state:'complete', value:{ case:conversation, snapshot:{id:conversation.snapshotId}, aiMessage:status.message } };
  });
  app.post('/api/turns/:id/resume-creation', { preHandler: [app.authenticate] }, async (request, reply) => {
    const { id } = validateBody(z.object({ id: z.string().uuid() }), request.params);
    const { locale } = validateBody(z.object({ locale: z.string().max(100).optional() }).strict(), request.body ?? {});
    const { tenantId, userId, sid, exp, requiresMcp } = request.authPayload;
    await limiter?.check(`create:${tenantId}:${userId}`, 10, 60000, request.id);
    await limiter?.check(`turn-tenant:${tenantId}`, 120, 60000, request.id);
    const result = await turns.resumeCreation(tenantId, userId, id, async caseId => {
      const { case: existing, messages } = await gateway.getCase(caseId, tenantId, userId, request.id).catch(error => {
        if (error instanceof AppError && error.statusCode === 404)
          throw new AppError(503, 'TURN_CONTEXT_PENDING', 'The original case has not been saved');
        throw error;
      });
      const first = messages.find(m => m.role === 'user');
      if (!first) throw new AppError(503, 'TURN_CONTEXT_PENDING', 'The original message is unavailable');
      // Only the snapshot already validated for the original request can be used on this path.
      try { await snapshots.getSnapshot(existing.snapshotId, tenantId, request.id); }
      catch { throw new AppError(503, 'TURN_CONTEXT_PENDING', 'The original context has not been saved'); }
      const aiMessage = await orchestrator.handleMessage(caseId, tenantId, userId, first.content, request.id, undefined,
        { sid, requiresMcp, sessionExpiresAt: exp, skipUserInsert: true, locale: matchLocale(locale) });
      return {case:existing,snapshot:{ id:existing.snapshotId},aiMessage};
    });
    return reply.header('Cache-Control', 'no-store').send(result);
  });
}
