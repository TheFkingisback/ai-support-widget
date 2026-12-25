import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import crypto from 'node:crypto';
import { registerAuth } from './shared/auth.js';
import { AppError } from './shared/errors.js';
import { errorCode, log, setLogLevel } from './shared/logger.js';
import { getEnvSafe } from './shared/env.js';
import { registerGatewayRoutes } from './modules/gateway/gateway.routes.js';
import type { GatewayService } from './modules/gateway/gateway.service.js';
import type { RateLimiter } from './modules/gateway/rate-limiter.js';
import type { SnapshotService } from './modules/snapshot/snapshot.service.js';
import type { OrchestratorService } from './modules/orchestrator/orchestrator.service.js';
import type { EscalationService } from './modules/escalation/escalation.service.js';
import { registerAdminRoutes, type AdminRouteOpts } from './modules/admin/admin.routes.js';
import { registerSessionAdminRoutes, type SessionAdminOpts } from './modules/admin/session-admin.routes.js';
import { registerSwagger } from './shared/swagger.js';
import { sql } from 'drizzle-orm';
import { registerSessionRoutes, type SessionRouteOpts } from './modules/sessions/session.routes.js';
import { registerWorkspaceRoutes, type WorkspaceOptions } from './modules/workspaces/workspace-routes.js';
import type { TurnIdempotency } from './modules/gateway/turn-idempotency.js';

export interface AppDeps {
  originReady?: () => Promise<boolean>;
  requireTurnId?: boolean;
  jwtSecret?: string;
  gatewayService?: GatewayService;
  rateLimiter?: RateLimiter;
  snapshotService?: SnapshotService;
  orchestratorService?: OrchestratorService;
  escalationService?: EscalationService;
  adminRouteOpts?: AdminRouteOpts;
  sessionAdminOpts?: SessionAdminOpts;
  sessionRouteOpts?: SessionRouteOpts;
  workspaceOpts?: WorkspaceOptions;
  turnIdempotency?: TurnIdempotency;
  suggestions?: WorkspaceOptions['suggestions'];
}

export async function buildApp(opts?: AppDeps): Promise<FastifyInstance> {
  const env = getEnvSafe();
  setLogLevel(env.LOG_LEVEL);

  const app = Fastify({
    logger: false,
    trustProxy: env.TRUST_PROXY_HOPS === 1 ? (_address, hop) => hop === 0 : false,
    bodyLimit: 1_048_576,
    genReqId: () => `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
  });

  await app.register(helmet, {
    crossOriginOpenerPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
      },
    },
  });

  // Helmet already supplies base-uri, form-action and frame-ancestors.
  app.addHook('onSend', async (request, reply, payload) => {
    if (/^text\/html(?:\s*;|$)/i.test(String(reply.getHeader('content-type')))) {
      reply.header('Permissions-Policy', 'usb=(), serial=(), hid=()');
      if (request.routeOptions.url === '/api/docs') reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    }
    return payload;
  });

  const allowedOrigins = env.CORS_ORIGINS
    ? env.CORS_ORIGINS.split(',').map((o) => o.trim())
    : ['http://localhost:3000', 'http://localhost:3001'];
  if (!env.CORS_ORIGINS) {
    log.warn('CORS_ORIGINS not set — restricting to localhost. Set CORS_ORIGINS in production.');
  }
  const workspace = opts?.workspaceOpts;
  if (workspace) allowedOrigins.push(workspace.publicOrigin);
  async function allowOrigin(origin: string, tenantId?: string) {
    return allowedOrigins.includes(origin) || Boolean(workspace && await workspace.store.isVerifiedOrigin(origin, tenantId));
  }
  await app.register(cors, { origin(origin, callback) {
    if (!origin) return callback(null, false);
    void allowOrigin(origin).then(allowed => callback(null, allowed), () => callback(null, false));
  } });

  const jwtSecret = opts?.jwtSecret ?? env.WIDGET_JWT_SECRET;
  const jwtMaxAge = env.JWT_MAX_AGE ?? '8h';
  await registerAuth(app, {
    secret: jwtSecret, maxAge: jwtMaxAge,
    verifySession: opts?.sessionRouteOpts ? async (tenantId, id) => {
      const record = await opts.sessionRouteOpts!.store.findByTenant(tenantId);
      return record?.id === id;
    } : undefined,
    verifyOrigin: workspace ? allowOrigin : undefined,
  });

  app.addHook('onRequest', async (request: FastifyRequest) => {
    log.info(`→ ${request.method} ${request.routeOptions.url ?? 'unmatched'}`, request.id as string);
  });

  app.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    log.info(`← ${request.method} ${request.routeOptions.url ?? 'unmatched'} ${reply.statusCode}`, request.id as string, {
      statusCode: reply.statusCode,
      elapsedMs: Math.round(reply.elapsedTime),
    });
  });

  // Error handler returning ApiError format
  app.setErrorHandler(
    async (error: Error, request: FastifyRequest, reply: FastifyReply) => {
      const reqId = request.id as string;

      if (error instanceof AppError) {
        log.error('Request rejected', reqId, {
          errorCode: error.errorCode,
          statusCode: error.statusCode,
        });
        return reply.code(error.statusCode).send({
          statusCode: error.statusCode,
          error: error.errorCode,
          message: error.message,
          ...(error.field && { field: error.field }),
          requestId: reqId,
        });
      }

      log.error('Request failed', reqId, { errorCode: errorCode(error) });
      return reply.code(500).send({
        statusCode: 500,
        error: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: reqId,
      });
    },
  );

  // Swagger API docs
  await registerSwagger(app);

  // Health check — verifies DB and Redis connectivity
  app.get('/api/ready', async (_req, reply) => {
    const ok = await opts?.originReady?.() ?? false;
    return reply.header('Cache-Control', 'no-store').code(ok ? 200 : 503).send({ ok });
  });
  app.get('/api/health', async (_req, reply) => {
    const timeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
      Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

    let dbOk = false;
    let redisOk = false;
    try {
      const { getDb } = await import('./shared/db.js');
      const db = getDb();
      await timeout(db.execute(sql`SELECT 1`), 3000);
      dbOk = true;
    } catch { /* db unreachable or timeout */ }
    try {
      const { getRedis } = await import('./shared/redis.js');
      const redis = getRedis();
      await timeout(redis.ping(), 3000);
      redisOk = true;
    } catch { /* redis unreachable or timeout */ }
    const ok = dbOk && redisOk;
    return reply.code(ok ? 200 : 503).send({
      ok, version: '4.0.0', db: dbOk ? 'ok' : 'error', redis: redisOk ? 'ok' : 'error',
    });
  });

  // Gateway routes (if service provided)
  if (opts?.gatewayService) {
    await registerGatewayRoutes(app, {
      service: opts.gatewayService,
      rateLimiter: opts.rateLimiter,
      snapshotService: opts.snapshotService,
      orchestratorService: opts.orchestratorService,
      escalationService: opts.escalationService,
      turnIdempotency: opts.turnIdempotency,
      requireTurnId: opts.requireTurnId,
      suggestions: opts.suggestions,
    });
  }

  if (opts?.sessionRouteOpts) await registerSessionRoutes(app, opts.sessionRouteOpts);

  if (workspace) await registerWorkspaceRoutes(app, workspace);

  // Admin routes (if opts provided)
  if (opts?.adminRouteOpts) {
    await registerAdminRoutes(app, opts.adminRouteOpts);
  }

  // Session admin routes (if opts provided)
  if (opts?.sessionAdminOpts) {
    await registerSessionAdminRoutes(app, opts.sessionAdminOpts);
  }

  return app;
}
