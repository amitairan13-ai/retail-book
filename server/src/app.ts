import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { AppError } from './errors.js';
import { loadSessionUser, SESSION_COOKIE } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { storeRoutes } from './routes/stores.js';
import { userRoutes } from './routes/users.js';
import { productRoutes } from './routes/products.js';
import { stockRoutes } from './routes/stock.js';
import { purchaseRoutes } from './routes/purchases.js';
import { transferRoutes } from './routes/transfers.js';
import { customerRoutes } from './routes/customers.js';
import { purchaseBillRoutes } from './routes/purchase-bills.js';
import { khataRoutes } from './routes/khata.js';
import { billRoutes } from './routes/bills.js';
import { reportRoutes } from './routes/reports.js';
import { backupRoutes } from './routes/backup.js';
import { demoRoutes } from './routes/demo.js';
import { adminRoutes } from './routes/admin.js';

export interface AppOptions {
  pool: pg.Pool;
  isProduction: boolean;
  sessionDays: number;
  logger?: boolean | object;
  /** Folder with the built web app. Defaults to ../web/dist if it exists. */
  webDir?: string | null;
  rateLimit?: boolean;
  /** Secret that opens the one-time admin setup page while no admin exists. */
  adminSetupKey?: string | null;
  /** If set, only these IP addresses can reach /api/admin. */
  adminAllowedIps?: string[];
}

declare module 'fastify' {
  interface FastifyInstance {
    db: pg.Pool;
    opts: AppOptions;
  }
}

function defaultWebDir(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, 'web', 'dist');
    if (existsSync(path.join(candidate, 'index.html'))) return candidate;
    dir = path.dirname(dir);
  }
  return null;
}

const PASSWORD_CHANGE_ALLOWED = new Set(['GET /api/auth/me', 'POST /api/auth/change-password', 'POST /api/auth/logout', 'GET /api/stores']);

const PG_MESSAGES: Record<string, [number, string]> = {
  '23505': [409, 'That already exists. Please use a different value.'],
  '23503': [400, 'A linked item does not exist.'],
  '23514': [400, 'Some values are not allowed. Please check and try again.'],
  '40001': [503, 'The system is busy. Please try again.'],
  '40P01': [503, 'The system is busy. Please try again.'],
  '57014': [503, 'That took too long. Please try again.'],
};

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: true, // Railway terminates TLS in front of us
    bodyLimit: 1024 * 1024,
    requestTimeout: 30_000,
    genReqId: () => crypto.randomUUID(),
  });
  app.decorate('db', opts.pool);
  app.decorate('opts', opts);

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: opts.isProduction ? [] : null,
      },
    },
    hsts: opts.isProduction ? undefined : false,
  });
  if (opts.rateLimit !== false) {
    // Limit per logged-in session, not per IP: a busy store has several tills behind one
    // shop Wi-Fi (one IP), and they must never block each other. Anonymous calls go by IP.
    await app.register(rateLimit, {
      global: true,
      max: 1200,
      timeWindow: '1 minute',
      keyGenerator: (req) => {
        const raw = req.headers.cookie?.match(/(?:^|;\s*)rb_session=([^;]+)/)?.[1];
        return raw ? 's:' + createHash('sha256').update(raw).digest('hex').slice(0, 32) : 'ip:' + req.ip;
      },
    });
  }

  app.decorateRequest('user', undefined);

  // CSRF defence: the session cookie is SameSite=Strict, and on top of that every
  // state-changing API call must be JSON from our own origin.
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin) {
        let originHost: string | undefined;
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = undefined;
        }
        if (originHost !== req.headers.host) throw new AppError(403, 'bad_origin', 'Request blocked for your safety.');
      }
    }
    // The admin console has its own sessions; shop logins are never loaded there.
    if (req.url.startsWith('/api/admin/') || req.url === '/api/admin') return;
    req.user = await loadSessionUser(app.db, req.cookies[SESSION_COOKIE]);
    // After an admin password reset, the person must choose a new password before anything else.
    if (req.user?.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(`${req.method} ${req.url.split('?')[0]}`)) {
      throw new AppError(403, 'password_change_required', 'Please choose a new password to continue.');
    }
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const pgCode = typeof err.code === 'string' ? PG_MESSAGES[err.code] : undefined;
    if (pgCode) {
      req.log.warn({ err }, 'database constraint');
      return reply.status(pgCode[0]).send({ error: { code: 'db_' + err.code, message: pgCode[1] } });
    }
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
      // Fastify's own client errors: bad JSON, body too large, rate limited...
      const message = err.statusCode === 429 ? 'Too many attempts. Please wait a minute and try again.' : err.message;
      return reply.status(err.statusCode).send({ error: { code: 'client_error', message } });
    }
    req.log.error({ err }, 'unhandled error');
    // Keep a copy for the admin console's health page. Best effort: never let this fail the reply.
    app.db
      .query('INSERT INTO error_events(request_id, method, route, message, org_id) VALUES ($1, $2, $3, $4, $5)', [
        String(req.id).slice(0, 100),
        req.method,
        (req.routeOptions?.url ?? req.url.split('?')[0] ?? '').slice(0, 300),
        String(err.message ?? 'unknown').slice(0, 1000),
        req.user?.orgId ?? null,
      ])
      .catch(() => {});
    return reply.status(500).send({ error: { code: 'internal', message: 'Something went wrong on our side. Please try again.', requestId: req.id } });
  });

  app.get('/api/health', async (_req, reply) => {
    try {
      await app.db.query('SELECT 1');
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(storeRoutes);
      await api.register(userRoutes);
      await api.register(productRoutes);
      await api.register(stockRoutes);
      await api.register(purchaseRoutes);
      await api.register(transferRoutes);
      await api.register(customerRoutes);
      await api.register(billRoutes);
      await api.register(khataRoutes);
      await api.register(purchaseBillRoutes);
      await api.register(reportRoutes);
      await api.register(backupRoutes);
      await api.register(demoRoutes);
      await api.register(adminRoutes, { prefix: '/admin' });
    },
    { prefix: '/api' },
  );

  const webDir = opts.webDir === undefined ? defaultWebDir() : opts.webDir;
  if (webDir) {
    await app.register(fastifyStatic, {
      root: webDir,
      wildcard: false,
      cacheControl: false,
      setHeaders(res, filePath) {
        // Hashed build files never change; the page and service worker must always be fresh.
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.header('cache-control', 'public, max-age=31536000, immutable');
        else res.header('cache-control', 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || (req.method !== 'GET' && req.method !== 'HEAD')) {
        return reply.status(404).send({ error: { code: 'not_found', message: 'Not found.' } });
      }
      // Single-page app: every other path loads index.html. Never cache it, so updates reach shops at once.
      reply.header('cache-control', 'no-cache');
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'Not found.' } }));
  }

  return app;
}
