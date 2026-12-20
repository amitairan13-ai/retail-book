import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import {
  burnPasswordCheck,
  clearSessionCookie,
  createSession,
  deleteSession,
  hashPassword,
  requireUser,
  setSessionCookie,
  verifyPassword,
} from '../auth.js';
import { AppError, conflict } from '../errors.js';
import { gstin, mobile, name, parse, password, storeCode } from '../validate.js';

const signupSchema = z.object({
  businessName: name,
  ownerName: name,
  mobile,
  password,
  storeName: name,
  storeCode,
  gstin: gstin.optional().or(z.literal('').transform(() => undefined)),
  taxMode: z.enum(['incl', 'excl']).default('incl'),
});

const loginSchema = z.object({ mobile, password: z.string().min(1).max(128) });

// Brute-force guard on login/signup, per IP. AUTH_RATE_LIMIT only exists so browser tests can sign up many shops.
const authMax = Number(process.env.AUTH_RATE_LIMIT) > 0 ? Number(process.env.AUTH_RATE_LIMIT) : 10;
// Keyed by IP only, so sending made-up session cookies cannot dodge the limit.
const authLimit = { config: { rateLimit: { max: authMax, timeWindow: '1 minute', keyGenerator: (req: { ip: string }) => 'auth:' + req.ip } } };

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const secure = app.opts.isProduction;

  app.post('/auth/signup', authLimit, async (req, reply) => {
    const body = parse(signupSchema, req.body);
    const passwordHash = await hashPassword(body.password);
    const { userId } = await withTx(app.db, async (tx) => {
      const existing = await tx.query('SELECT 1 FROM users WHERE mobile = $1', [body.mobile]);
      if (existing.rowCount) throw conflict('This mobile number is already registered. Please log in.');
      const org = await tx.query<{ id: string }>('INSERT INTO orgs(name, tax_mode) VALUES ($1, $2) RETURNING id', [body.businessName, body.taxMode]);
      const orgId = org.rows[0]!.id;
      await tx.query('INSERT INTO stores(org_id, code, name, gstin, state_code) VALUES ($1, $2, $3, $4, $5)', [
        orgId,
        body.storeCode,
        body.storeName,
        body.gstin ?? null,
        body.gstin ? body.gstin.slice(0, 2) : null,
      ]);
      const user = await tx.query<{ id: string }>(
        `INSERT INTO users(org_id, name, mobile, password_hash, role, last_login_at) VALUES ($1, $2, $3, $4, 'owner', now()) RETURNING id`,
        [orgId, body.ownerName, body.mobile, passwordHash],
      );
      return { userId: user.rows[0]!.id };
    });
    const session = await createSession(app.db, userId, app.opts.sessionDays);
    setSessionCookie(reply, session.token, session.expiresAt, secure);
    return reply.status(201).send({ ok: true });
  });

  app.post('/auth/login', authLimit, async (req, reply) => {
    const body = parse(loginSchema, req.body);
    const { rows } = await app.db.query(
      'SELECT u.id, u.password_hash, u.active, o.status AS org_status FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.mobile = $1',
      [body.mobile],
    );
    const user = rows[0];
    if (!user) {
      await burnPasswordCheck(body.password);
      throw new AppError(401, 'bad_credentials', 'Wrong mobile number or password.');
    }
    const ok = await verifyPassword(body.password, user.password_hash);
    if (!ok) throw new AppError(401, 'bad_credentials', 'Wrong mobile number or password.');
    if (!user.active) throw new AppError(403, 'inactive', 'This account has been switched off. Ask your shop owner.');
    if (user.org_status !== 'active') {
      throw new AppError(403, 'shop_suspended', "This shop's account is paused. Please contact Retail Book support.");
    }
    await app.db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    const session = await createSession(app.db, user.id, app.opts.sessionDays);
    setSessionCookie(reply, session.token, session.expiresAt, secure);
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    if (req.user) await deleteSession(app.db, req.user.sessionId);
    clearSessionCookie(reply, secure);
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const user = requireUser(req);
    const { rows } = await app.db.query(
      `SELECT o.name AS org_name, o.allow_negative_stock, o.bill_terms, o.tax_mode, o.bill_header, o.pan, o.bank_details,
              o.credit_days, o.jurisdiction, o.bank_name, o.bank_account, o.bank_ifsc, o.show_brand_column,
              s.id AS store_id, s.name AS store_name, s.code AS store_code
         FROM orgs o LEFT JOIN stores s ON s.id = $2
        WHERE o.id = $1`,
      [user.orgId, user.storeId],
    );
    const r = rows[0]!;
    return {
      user: { id: user.id, name: user.name, mobile: user.mobile, role: user.role, storeId: user.storeId, mustChangePassword: user.mustChangePassword },
      org: { id: user.orgId, name: r.org_name, allowNegativeStock: r.allow_negative_stock, billTerms: r.bill_terms, taxMode: r.tax_mode, billHeader: r.bill_header, pan: r.pan, bankDetails: r.bank_details,
        creditDays: r.credit_days, jurisdiction: r.jurisdiction, bankName: r.bank_name, bankAccount: r.bank_account, bankIfsc: r.bank_ifsc,
        showBrandColumn: r.show_brand_column },
      store: user.storeId ? { id: r.store_id, name: r.store_name, code: r.store_code } : null,
    };
  });

  app.post('/auth/change-password', authLimit, async (req) => {
    const user = requireUser(req);
    const body = parse(z.object({ currentPassword: z.string().min(1).max(128), newPassword: password }), req.body);
    const { rows } = await app.db.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifyPassword(body.currentPassword, rows[0]!.password_hash))) {
      throw new AppError(400, 'bad_credentials', 'Current password is wrong.');
    }
    const hash = await hashPassword(body.newPassword);
    await withTx(app.db, async (tx) => {
      await tx.query('UPDATE users SET password_hash = $1, must_change_password = false WHERE id = $2', [hash, user.id]);
      // Log out every other device.
      await tx.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [user.id, user.sessionId]);
    });
    return { ok: true };
  });
}
