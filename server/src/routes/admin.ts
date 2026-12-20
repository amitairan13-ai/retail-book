// Platform admin console API: /api/admin/*
// For the Retail Book owner only. Never reachable with a shop login.
import { timingSafeEqual, createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { withTx } from '../db.js';
import { burnPasswordCheck, hashPassword, verifyPassword } from '../auth.js';
import { AppError, conflict, notFound } from '../errors.js';
import { mobile, name, page, parse, uuid } from '../validate.js';
import {
  ADMIN_COOKIE,
  ADMIN_LOCK_MINUTES,
  ADMIN_MAX_FAILED,
  audit,
  clearAdminCookie,
  createAdminSession,
  loadAdmin,
  requireAdmin,
  setAdminCookie,
  tempPassword,
} from '../admin/session.js';
import { isValidSecret, newTotpSecret, otpauthUrl, verifyTotp } from '../admin/totp.js';

export const PLAN_STORE_LIMITS = { starter: 1, growth: 4, chain: 50 } as const;
const PLANS = ['starter', 'growth', 'chain'] as const;

/** Admin passwords are longer than shop passwords: this account can see every shop. */
const adminPassword = z.string().min(12, 'Admin password must be at least 12 characters').max(128);
const code = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app');

const BAD_LOGIN = 'Wrong mobile number or password.';
const SETUP_LOCK = 727_002;

// Strict per-IP limits on the doors into the console.
const doorLimit = { config: { rateLimit: { max: 5, timeWindow: '1 minute', keyGenerator: (req: { ip: string }) => 'admin-door:' + req.ip } } };

function sameSecret(a: string, b: string): boolean {
  // Hash first so different lengths compare in constant time too.
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const secure = app.opts.isProduction;
  const setupKey = app.opts.adminSetupKey ?? null;
  const allowedIps = app.opts.adminAllowedIps ?? [];

  app.decorateRequest('admin', undefined);

  app.addHook('onRequest', async (req) => {
    // Optional extra wall: only listed IP addresses can even see that the console exists.
    if (allowedIps.length && !allowedIps.includes(req.ip)) throw notFound('Page');
    req.admin = await loadAdmin(app.db, req.cookies[ADMIN_COOKIE]);
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-robots-tag', 'noindex, nofollow');
  });

  // ---------- First-time setup (only while no admin exists) ----------

  async function setupOpen(): Promise<boolean> {
    if (!setupKey) return false;
    const { rows } = await app.db.query('SELECT count(*)::int AS n FROM platform_admins');
    return rows[0].n === 0;
  }

  function checkSetupKey(given: string): void {
    if (!setupKey || !sameSecret(given, setupKey)) throw new AppError(403, 'bad_setup_key', 'That setup key is wrong.');
  }

  app.get('/setup', async () => ({ setupOpen: await setupOpen() }));

  app.post('/setup', doorLimit, async (req, reply) => {
    const body = parse(z.object({ setupKey: z.string().min(1).max(200), name, mobile, password: adminPassword }), req.body);
    if (!setupKey) throw notFound('Page');
    checkSetupKey(body.setupKey);
    const hash = await hashPassword(body.password);
    const adminId = await withTx(app.db, async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock($1)', [SETUP_LOCK]);
      const { rows } = await tx.query('SELECT count(*)::int AS n FROM platform_admins');
      if (rows[0].n > 0) throw notFound('Page');
      const ins = await tx.query<{ id: string }>('INSERT INTO platform_admins(mobile, name, password_hash) VALUES ($1, $2, $3) RETURNING id', [
        body.mobile,
        body.name,
        hash,
      ]);
      const id = ins.rows[0]!.id;
      await audit(tx, { adminId: id, action: 'admin_created', details: { mobile: body.mobile, via: 'setup' }, ip: req.ip });
      return id;
    });
    const session = await createAdminSession(app.db, adminId, req.ip);
    setAdminCookie(reply, session.token, session.expiresAt, secure);
    return reply.status(201).send({ ok: true });
  });

  // ---------- Login ----------

  app.post('/login', doorLimit, async (req, reply) => {
    const body = parse(z.object({ mobile, password: z.string().min(1).max(128), code: z.string().trim().max(10).default('') }), req.body);
    const { rows } = await app.db.query(
      `SELECT id, password_hash, totp_secret, active, locked_until > now() AS locked,
              ceil(extract(epoch FROM locked_until - now()) / 60)::int AS lock_mins
         FROM platform_admins WHERE mobile = $1`,
      [body.mobile],
    );
    const a = rows[0];
    if (!a || !a.active) {
      await burnPasswordCheck(body.password);
      throw new AppError(401, 'bad_credentials', BAD_LOGIN);
    }
    if (a.locked) {
      throw new AppError(423, 'locked', `Too many wrong tries. The console is locked for ${a.lock_mins} more minute${a.lock_mins === 1 ? '' : 's'}.`);
    }
    const passOk = await verifyPassword(body.password, a.password_hash);
    let accepted = passOk;
    if (passOk && a.totp_secret) {
      if (!body.code) {
        // Right password, and this account also uses the authenticator app: ask for the code (not a failed try).
        throw new AppError(401, 'code_required', 'Enter the 6-digit code from your authenticator app.');
      }
      const step = verifyTotp(a.totp_secret, body.code);
      // Accept each code once only: the step must be newer than the last one used.
      accepted =
        step !== null &&
        ((await app.db.query('UPDATE platform_admins SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2', [a.id, step])).rowCount ?? 0) > 0;
    }
    if (!accepted) {
      const upd = await app.db.query(
        `UPDATE platform_admins
            SET failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
                locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
          WHERE id = $1 RETURNING locked_until > now() AS locked`,
        [a.id, ADMIN_MAX_FAILED, ADMIN_LOCK_MINUTES],
      );
      const nowLocked = !!upd.rows[0]?.locked;
      await audit(app.db, { adminId: a.id, action: nowLocked ? 'login_locked' : 'login_failed', ip: req.ip });
      throw new AppError(401, 'bad_credentials', a.totp_secret && passOk ? 'That code is wrong. Try the newest code.' : BAD_LOGIN);
    }
    await app.db.query('UPDATE platform_admins SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [a.id]);
    const session = await createAdminSession(app.db, a.id, req.ip);
    await audit(app.db, { adminId: a.id, action: 'login', ip: req.ip });
    setAdminCookie(reply, session.token, session.expiresAt, secure);
    return { ok: true };
  });

  app.post('/logout', async (req, reply) => {
    if (req.admin) await app.db.query('DELETE FROM admin_sessions WHERE id = $1', [req.admin.sessionId]);
    clearAdminCookie(reply, secure);
    return { ok: true };
  });

  app.get('/me', async (req) => {
    const a = requireAdmin(req);
    const { rows } = await app.db.query('SELECT totp_secret IS NOT NULL AS has2fa FROM platform_admins WHERE id = $1', [a.id]);
    return { admin: { id: a.id, mobile: a.mobile, name: a.name, twoFactor: !!rows[0]?.has2fa } };
  });

  /** Checks the password, and the app code too if the account uses one. */
  async function checkPasswordAndCode(adminId: string, password: string, code: string): Promise<void> {
    const { rows } = await app.db.query('SELECT password_hash, totp_secret FROM platform_admins WHERE id = $1', [adminId]);
    const r = rows[0]!;
    const ok = (await verifyPassword(password, r.password_hash)) && (!r.totp_secret || verifyTotp(r.totp_secret, code) !== null);
    if (!ok) throw new AppError(400, 'bad_credentials', r.totp_secret ? 'Current password or code is wrong.' : 'Current password is wrong.');
  }

  app.post('/change-password', doorLimit, async (req) => {
    const a = requireAdmin(req);
    const body = parse(z.object({ currentPassword: z.string().min(1).max(128), newPassword: adminPassword, code: z.string().trim().max(10).default('') }), req.body);
    await checkPasswordAndCode(a.id, body.currentPassword, body.code);
    const hash = await hashPassword(body.newPassword);
    await withTx(app.db, async (tx) => {
      await tx.query('UPDATE platform_admins SET password_hash = $1 WHERE id = $2', [hash, a.id]);
      await tx.query('DELETE FROM admin_sessions WHERE admin_id = $1 AND id <> $2', [a.id, a.sessionId]);
      await audit(tx, { adminId: a.id, action: 'admin_password_changed', ip: req.ip });
    });
    return { ok: true };
  });

  // ---------- Optional extra security: authenticator app ----------

  app.post('/2fa/start', doorLimit, async (req) => {
    const a = requireAdmin(req);
    const body = parse(z.object({ password: z.string().min(1).max(128) }), req.body);
    const { rows } = await app.db.query('SELECT password_hash, totp_secret FROM platform_admins WHERE id = $1', [a.id]);
    if (rows[0]!.totp_secret) throw conflict('The authenticator app is already turned on.');
    if (!(await verifyPassword(body.password, rows[0]!.password_hash))) throw new AppError(400, 'bad_credentials', 'Password is wrong.');
    const secret = newTotpSecret();
    const url = otpauthUrl(secret, a.mobile ?? a.name);
    return { secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 240 }) };
  });

  app.post('/2fa/enable', doorLimit, async (req) => {
    const a = requireAdmin(req);
    const body = parse(z.object({ secret: z.string().trim(), code }), req.body);
    if (!isValidSecret(body.secret)) throw new AppError(400, 'bad_request', 'Please start again.');
    const step = verifyTotp(body.secret, body.code);
    if (step === null) throw new AppError(400, 'bad_code', 'That code is wrong. Check the time on your phone and try the newest code.');
    const upd = await app.db.query('UPDATE platform_admins SET totp_secret = $2, totp_last_step = $3 WHERE id = $1 AND totp_secret IS NULL', [a.id, body.secret, step]);
    if (!upd.rowCount) throw conflict('The authenticator app is already turned on.');
    await audit(app.db, { adminId: a.id, action: 'admin_2fa_on', ip: req.ip });
    return { ok: true };
  });

  app.post('/2fa/disable', doorLimit, async (req) => {
    const a = requireAdmin(req);
    const body = parse(z.object({ password: z.string().min(1).max(128), code }), req.body);
    await checkPasswordAndCode(a.id, body.password, body.code);
    await app.db.query('UPDATE platform_admins SET totp_secret = NULL, totp_last_step = 0 WHERE id = $1', [a.id]);
    await audit(app.db, { adminId: a.id, action: 'admin_2fa_off', ip: req.ip });
    return { ok: true };
  });

  // ---------- Platform overview ----------

  app.get('/overview', async (req) => {
    requireAdmin(req);
    const { rows } = await app.db.query(`
      WITH ist_today AS (SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS t)
      SELECT
        (SELECT count(*) FROM orgs)::int AS shops,
        (SELECT count(*) FROM orgs WHERE status = 'active')::int AS active_shops,
        (SELECT count(*) FROM orgs WHERE status = 'suspended')::int AS suspended_shops,
        (SELECT count(*) FROM orgs WHERE plan = 'starter')::int AS plan_starter,
        (SELECT count(*) FROM orgs WHERE plan = 'growth')::int AS plan_growth,
        (SELECT count(*) FROM orgs WHERE plan = 'chain')::int AS plan_chain,
        (SELECT count(*) FROM orgs WHERE created_at > now() - interval '7 days')::int AS signups_7d,
        (SELECT count(*) FROM orgs WHERE created_at > now() - interval '30 days')::int AS signups_30d,
        (SELECT count(DISTINCT org_id) FROM bills WHERE created_at > now() - interval '7 days')::int AS billing_shops_7d,
        (SELECT count(*) FROM stores WHERE active)::int AS stores,
        (SELECT count(*) FROM users WHERE active)::int AS users,
        (SELECT count(*) FROM bills WHERE created_at >= (SELECT t FROM ist_today))::int AS bills_today,
        (SELECT coalesce(sum(total_paise), 0) FROM bills WHERE created_at >= (SELECT t FROM ist_today)) AS sales_today_paise,
        (SELECT count(*) FROM bills WHERE created_at > now() - interval '30 days')::int AS bills_30d,
        (SELECT coalesce(sum(total_paise), 0) FROM bills WHERE created_at > now() - interval '30 days') AS sales_30d_paise,
        (SELECT count(*) FROM error_events WHERE created_at > now() - interval '24 hours')::int AS errors_24h
    `);
    const daily = await app.db.query(`
      WITH days AS (
        SELECT g.d::date AS d
          FROM generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date - 29, (now() AT TIME ZONE 'Asia/Kolkata')::date, interval '1 day') AS g(d)
      ),
      s AS (SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS d, count(*) AS n FROM orgs
             WHERE created_at > now() - interval '31 days' GROUP BY 1),
      b AS (SELECT (created_at AT TIME ZONE 'Asia/Kolkata')::date AS d, count(*) AS n FROM bills
             WHERE created_at > now() - interval '31 days' GROUP BY 1)
      SELECT to_char(days.d, 'YYYY-MM-DD') AS day, coalesce(s.n, 0)::int AS signups, coalesce(b.n, 0)::int AS bills
        FROM days LEFT JOIN s ON s.d = days.d LEFT JOIN b ON b.d = days.d
       ORDER BY days.d`);
    const r = rows[0];
    return {
      shops: { total: r.shops, active: r.active_shops, suspended: r.suspended_shops, signups7d: r.signups_7d, signups30d: r.signups_30d, billing7d: r.billing_shops_7d },
      plans: { starter: r.plan_starter, growth: r.plan_growth, chain: r.plan_chain },
      stores: r.stores,
      users: r.users,
      bills: { today: r.bills_today, salesTodayPaise: r.sales_today_paise, last30d: r.bills_30d, sales30dPaise: r.sales_30d_paise },
      errors24h: r.errors_24h,
      daily: daily.rows,
    };
  });

  // ---------- Shops ----------

  const SORTS = {
    newest: 'o.created_at DESC',
    oldest: 'o.created_at ASC',
    name: 'lower(o.name) ASC',
    sales: 'b.sales_30d DESC, o.created_at DESC',
    active: 'last_bill_at DESC NULLS LAST, o.created_at DESC',
  } as const;

  app.get('/shops', async (req) => {
    requireAdmin(req);
    const q = parse(
      z.object({
        q: z.string().trim().max(100).default(''),
        status: z.enum(['active', 'suspended']).optional(),
        plan: z.enum(PLANS).optional(),
        sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS]).default('newest'),
        page,
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      }),
      req.query,
    );
    const like = '%' + likeEscape(q.q) + '%';
    const digits = q.q.replace(/\D/g, '');
    const { rows } = await app.db.query(
      `SELECT o.id, o.name, o.plan, o.status, o.created_at AS "createdAt",
              ow.name AS "ownerName", ow.mobile AS "ownerMobile",
              (SELECT count(*) FROM stores s WHERE s.org_id = o.id AND s.active)::int AS stores,
              (SELECT count(*) FROM users u WHERE u.org_id = o.id AND u.active)::int AS users,
              b.bills_30d::int AS "bills30d", b.sales_30d AS "sales30dPaise",
              (SELECT max(created_at) FROM bills WHERE org_id = o.id) AS last_bill_at,
              (SELECT max(last_login_at) FROM users WHERE org_id = o.id) AS "lastLoginAt",
              count(*) OVER ()::int AS total
         FROM orgs o
         LEFT JOIN LATERAL (SELECT name, mobile FROM users WHERE org_id = o.id AND role = 'owner' ORDER BY created_at LIMIT 1) ow ON true
         LEFT JOIN LATERAL (SELECT count(*) AS bills_30d, coalesce(sum(total_paise), 0) AS sales_30d
                              FROM bills WHERE org_id = o.id AND created_at > now() - interval '30 days') b ON true
        WHERE ($1 = '' OR o.name ILIKE $2
               OR EXISTS (SELECT 1 FROM users u WHERE u.org_id = o.id AND (u.name ILIKE $2 OR ($3 <> '' AND u.mobile LIKE $3 || '%')))
               OR EXISTS (SELECT 1 FROM stores s WHERE s.org_id = o.id AND (s.name ILIKE $2 OR s.gstin = upper($1))))
          AND ($4::text IS NULL OR o.status = $4)
          AND ($5::text IS NULL OR o.plan = $5)
        ORDER BY ${SORTS[q.sort]}
        LIMIT $6 OFFSET $7`,
      [q.q, like, digits.length >= 3 ? digits : '', q.status ?? null, q.plan ?? null, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const total = rows[0]?.total ?? 0;
    const shops = rows.map(({ total: _t, last_bill_at, ...r }) => ({
      ...r,
      lastBillAt: last_bill_at,
      storeLimit: PLAN_STORE_LIMITS[r.plan as keyof typeof PLAN_STORE_LIMITS],
      overPlan: r.stores > PLAN_STORE_LIMITS[r.plan as keyof typeof PLAN_STORE_LIMITS],
    }));
    return { shops, total, page: q.page, pageSize: q.pageSize };
  });

  app.get('/shops/:id', async (req) => {
    requireAdmin(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const org = await app.db.query(
      `SELECT id, name, plan, status, suspended_reason AS "suspendedReason", suspended_at AS "suspendedAt",
              allow_negative_stock AS "allowNegativeStock", created_at AS "createdAt"
         FROM orgs WHERE id = $1`,
      [id],
    );
    if (!org.rows[0]) throw notFound('Shop');
    const [stores, users, usage, daily, auditRows] = await Promise.all([
      app.db.query(
        `SELECT s.id, s.code, s.name, s.gstin, s.active, s.created_at AS "createdAt",
                (SELECT count(*) FROM bills b WHERE b.store_id = s.id AND b.created_at > now() - interval '30 days')::int AS "bills30d",
                (SELECT coalesce(sum(total_paise), 0) FROM bills b WHERE b.store_id = s.id AND b.created_at > now() - interval '30 days') AS "sales30dPaise",
                (SELECT max(created_at) FROM bills b WHERE b.store_id = s.id) AS "lastBillAt"
           FROM stores s WHERE s.org_id = $1 ORDER BY s.created_at`,
        [id],
      ),
      app.db.query(
        `SELECT u.id, u.name, u.mobile, u.role, u.active, s.name AS "storeName", u.last_login_at AS "lastLoginAt",
                u.must_change_password AS "mustChangePassword", u.created_at AS "createdAt"
           FROM users u LEFT JOIN stores s ON s.id = u.store_id
          WHERE u.org_id = $1 ORDER BY (u.role = 'owner') DESC, u.created_at`,
        [id],
      ),
      app.db.query(
        `SELECT (SELECT count(*) FROM products WHERE org_id = $1 AND active)::int AS products,
                (SELECT count(*) FROM variants WHERE org_id = $1 AND active)::int AS variants,
                (SELECT count(*) FROM customers WHERE org_id = $1)::int AS customers,
                (SELECT count(*) FROM bills WHERE org_id = $1)::int AS "billsTotal",
                (SELECT coalesce(sum(total_paise), 0) FROM bills WHERE org_id = $1) AS "salesTotalPaise",
                (SELECT count(*) FROM bills WHERE org_id = $1 AND created_at > now() - interval '30 days')::int AS "bills30d",
                (SELECT coalesce(sum(total_paise), 0) FROM bills WHERE org_id = $1 AND created_at > now() - interval '30 days') AS "sales30dPaise",
                (SELECT count(*) FROM credit_notes WHERE org_id = $1)::int AS returns,
                (SELECT max(created_at) FROM bills WHERE org_id = $1) AS "lastBillAt"`,
        [id],
      ),
      app.db.query(
        `SELECT to_char(g.d, 'YYYY-MM-DD') AS day,
                count(b.id)::int AS bills, coalesce(sum(b.total_paise), 0) AS "salesPaise"
           FROM generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date - 13, (now() AT TIME ZONE 'Asia/Kolkata')::date, interval '1 day') AS g(d)
           LEFT JOIN bills b ON b.org_id = $1 AND b.created_at > now() - interval '15 days'
                            AND (b.created_at AT TIME ZONE 'Asia/Kolkata')::date = g.d::date
          GROUP BY g.d ORDER BY g.d`,
        [id],
      ),
      app.db.query(
        `SELECT l.id, l.action, l.details, l.created_at AS "createdAt", coalesce(a.name || ' · ' || a.mobile, a.email) AS "adminName"
           FROM admin_audit_log l LEFT JOIN platform_admins a ON a.id = l.admin_id
          WHERE l.org_id = $1 ORDER BY l.created_at DESC, l.id DESC LIMIT 50`,
        [id],
      ),
    ]);
    const o = org.rows[0];
    const activeStores = stores.rows.filter((s) => s.active).length;
    const limit = PLAN_STORE_LIMITS[o.plan as keyof typeof PLAN_STORE_LIMITS];
    return {
      shop: { ...o, storeLimit: limit, overPlan: activeStores > limit },
      stores: stores.rows,
      users: users.rows,
      usage: usage.rows[0],
      daily: daily.rows,
      audit: auditRows.rows,
    };
  });

  app.post('/shops/:id/suspend', async (req) => {
    const a = requireAdmin(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ reason: z.string().trim().min(3, 'Write a short reason (it is kept in the audit log)').max(300) }), req.body);
    return withTx(app.db, async (tx) => {
      const cur = await tx.query('SELECT status FROM orgs WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rows[0]) throw notFound('Shop');
      if (cur.rows[0].status === 'suspended') throw conflict('This shop is already suspended.');
      await tx.query(`UPDATE orgs SET status = 'suspended', suspended_reason = $2, suspended_at = now() WHERE id = $1`, [id, body.reason]);
      // Everyone in the shop is logged out at once.
      const del = await tx.query('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE org_id = $1)', [id]);
      await audit(tx, { adminId: a.id, action: 'shop_suspended', orgId: id, details: { reason: body.reason, sessionsEnded: del.rowCount }, ip: req.ip });
      return { ok: true, status: 'suspended' };
    });
  });

  app.post('/shops/:id/reactivate', async (req) => {
    const a = requireAdmin(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return withTx(app.db, async (tx) => {
      const cur = await tx.query('SELECT status FROM orgs WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rows[0]) throw notFound('Shop');
      if (cur.rows[0].status === 'active') throw conflict('This shop is already active.');
      await tx.query(`UPDATE orgs SET status = 'active', suspended_reason = '', suspended_at = NULL WHERE id = $1`, [id]);
      await audit(tx, { adminId: a.id, action: 'shop_reactivated', orgId: id, ip: req.ip });
      return { ok: true, status: 'active' };
    });
  });

  app.patch('/shops/:id/plan', async (req) => {
    const a = requireAdmin(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ plan: z.enum(PLANS) }), req.body);
    return withTx(app.db, async (tx) => {
      const cur = await tx.query('SELECT plan FROM orgs WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rows[0]) throw notFound('Shop');
      const from = cur.rows[0].plan;
      if (from !== body.plan) {
        await tx.query('UPDATE orgs SET plan = $2 WHERE id = $1', [id, body.plan]);
        await audit(tx, { adminId: a.id, action: 'plan_changed', orgId: id, details: { from, to: body.plan }, ip: req.ip });
      }
      return { ok: true, plan: body.plan };
    });
  });

  app.post('/shops/:id/users/:userId/reset-password', async (req) => {
    const a = requireAdmin(req);
    const { id, userId } = parse(z.object({ id: uuid, userId: uuid }), req.params);
    const temp = tempPassword();
    const hash = await hashPassword(temp);
    return withTx(app.db, async (tx) => {
      const { rows } = await tx.query(
        'UPDATE users SET password_hash = $3, must_change_password = true WHERE id = $1 AND org_id = $2 RETURNING mobile, role, name',
        [userId, id, hash],
      );
      if (!rows[0]) throw notFound('User');
      await tx.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      // The temporary password itself is never stored or logged.
      await audit(tx, { adminId: a.id, action: 'password_reset', orgId: id, details: { userId, name: rows[0].name, mobile: rows[0].mobile, role: rows[0].role }, ip: req.ip });
      return { ok: true, tempPassword: temp, mobile: rows[0].mobile };
    });
  });

  // ---------- System health ----------

  app.get('/health', async (req) => {
    requireAdmin(req);
    const t0 = performance.now();
    await app.db.query('SELECT 1');
    const dbLatencyMs = Math.round((performance.now() - t0) * 10) / 10;
    // Housekeeping: keep 30 days of errors.
    await app.db.query(`DELETE FROM error_events WHERE created_at < now() - interval '30 days'`);
    const [db, migrations, errCounts, errors, adminSessions] = await Promise.all([
      app.db.query(
        `SELECT pg_database_size(current_database()) AS size_bytes, current_setting('server_version') AS version,
                (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::int AS connections,
                current_setting('max_connections')::int AS max_connections`,
      ),
      app.db.query('SELECT name, applied_at AS "appliedAt" FROM schema_migrations ORDER BY name'),
      app.db.query(
        `SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS h1,
                count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS h24,
                count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS d7
           FROM error_events`,
      ),
      app.db.query(
        `SELECT e.id, e.request_id AS "requestId", e.method, e.route, e.message, e.created_at AS "createdAt",
                e.org_id AS "orgId", o.name AS "orgName"
           FROM error_events e LEFT JOIN orgs o ON o.id = e.org_id
          ORDER BY e.created_at DESC, e.id DESC LIMIT 50`,
      ),
      app.db.query('SELECT count(*)::int AS n FROM admin_sessions WHERE expires_at > now()'),
    ]);
    const mem = process.memoryUsage();
    return {
      status: errCounts.rows[0].h1 > 20 || dbLatencyMs > 500 ? 'degraded' : 'ok',
      app: {
        uptimeSeconds: Math.round(process.uptime()),
        node: process.version,
        commit: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
        environment: process.env.RAILWAY_ENVIRONMENT_NAME ?? (app.opts.isProduction ? 'production' : 'development'),
        memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
        adminSessions: adminSessions.rows[0].n,
      },
      database: {
        ok: true,
        latencyMs: dbLatencyMs,
        version: db.rows[0].version,
        sizeMb: Math.round((db.rows[0].size_bytes / 1048576) * 10) / 10,
        connections: db.rows[0].connections,
        maxConnections: db.rows[0].max_connections,
        pool: { total: app.db.totalCount, idle: app.db.idleCount, waiting: app.db.waitingCount },
      },
      migrations: migrations.rows,
      errors: { lastHour: errCounts.rows[0].h1, last24h: errCounts.rows[0].h24, last7d: errCounts.rows[0].d7, recent: errors.rows },
    };
  });

  app.get('/audit', async (req) => {
    requireAdmin(req);
    const q = parse(z.object({ page, pageSize: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
    const { rows } = await app.db.query(
      `SELECT l.id, l.action, l.details, l.ip, l.created_at AS "createdAt", coalesce(a.name || ' · ' || a.mobile, a.email) AS "adminName",
              l.org_id AS "orgId", o.name AS "orgName", count(*) OVER ()::int AS total
         FROM admin_audit_log l
         LEFT JOIN platform_admins a ON a.id = l.admin_id
         LEFT JOIN orgs o ON o.id = l.org_id
        ORDER BY l.created_at DESC, l.id DESC LIMIT $1 OFFSET $2`,
      [q.pageSize, (q.page - 1) * q.pageSize],
    );
    return { entries: rows.map(({ total: _t, ...r }) => r), total: rows[0]?.total ?? 0, page: q.page, pageSize: q.pageSize };
  });
}
