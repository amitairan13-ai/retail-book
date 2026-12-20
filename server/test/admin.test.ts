import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client, key, makeProduct, addUser, setup, signupOwner, teardown, type TestCtx } from './helpers.js';
import { currentStep, totpCode } from '../src/admin/totp.js';
import { runAdminCli } from '../src/admin-cli.js';

const SETUP_KEY = 'test-setup-key-0123456789abcdef';
const ADMIN_MOBILE = '9876500001';
const PASSWORD = 'very-long-admin-password';

let ctx: TestCtx;

class AdminClient {
  cookie = '';
  constructor(private app: FastifyInstance) {}
  async req(method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.inject({
      method,
      url,
      payload: body === undefined ? undefined : (body as object),
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
    });
    const set = res.headers['set-cookie'];
    for (const c of Array.isArray(set) ? set : set ? [set] : []) {
      if (c.startsWith('rb_admin=')) this.cookie = c.split(';')[0]!;
    }
    return res as typeof res & { json: () => any };
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body?: unknown) => this.req('POST', url, body ?? {});
  patch = (url: string, body?: unknown) => this.req('PATCH', url, body ?? {});
}

async function login(app: FastifyInstance): Promise<AdminClient> {
  const a = new AdminClient(app);
  await ctx.pool.query('UPDATE platform_admins SET failed_logins = 0, locked_until = NULL');
  const res = await a.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD });
  if (res.statusCode !== 200) throw new Error('admin login failed: ' + res.body);
  return a;
}

beforeAll(async () => {
  ctx = await setup({ adminSetupKey: SETUP_KEY });
});
afterAll(async () => {
  await teardown(ctx);
});

describe('admin first-time setup', () => {
  it('needs the key, and closes for good once an admin exists', async () => {
    const a = new AdminClient(ctx.app);
    expect((await a.get('/api/admin/setup')).json().setupOpen).toBe(true);
    const body = { setupKey: SETUP_KEY, name: 'Founder', mobile: ADMIN_MOBILE, password: PASSWORD };
    expect((await a.post('/api/admin/setup', { ...body, setupKey: 'wrong-key' })).statusCode).toBe(403);
    expect((await a.post('/api/admin/setup', { ...body, password: 'short' })).statusCode).toBe(400);
    expect((await a.post('/api/admin/setup', { ...body, mobile: '12345' })).statusCode).toBe(400);

    const fin = await a.post('/api/admin/setup', body);
    expect(fin.statusCode).toBe(201);
    const me = (await a.get('/api/admin/me')).json().admin;
    expect(me.mobile).toBe(ADMIN_MOBILE);
    expect(me.twoFactor).toBe(false);

    expect((await a.get('/api/admin/setup')).json().setupOpen).toBe(false);
    expect((await a.post('/api/admin/setup', { ...body, mobile: '9876500002' })).statusCode).toBe(404);
  });
});

describe('admin login security', () => {
  it('logs in with mobile and password; refuses wrong ones with the same message', async () => {
    const a = new AdminClient(ctx.app);
    const wrong = await a.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: 'wrong-password!!' });
    const unknown = await a.post('/api/admin/login', { mobile: '9123456789', password: PASSWORD });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
    expect((await a.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD })).statusCode).toBe(200);
    expect((await a.get('/api/admin/me')).statusCode).toBe(200);
  });

  it('a shop login with the same mobile and password is not an admin login', async () => {
    const shop = new Client(ctx.app);
    const res = await shop.post('/api/auth/signup', {
      businessName: 'Same Number Shop', ownerName: 'X', mobile: ADMIN_MOBILE, password: PASSWORD, storeName: 'S', storeCode: 'SN',
    });
    expect(res.statusCode).toBe(201);
    expect((await shop.get('/api/admin/me')).statusCode).toBe(401);
    expect((await shop.get('/api/admin/shops')).statusCode).toBe(401);
  });

  it('locks the account after 5 wrong tries, even with the right password afterwards', async () => {
    await ctx.pool.query('UPDATE platform_admins SET failed_logins = 0, locked_until = NULL');
    const a = new AdminClient(ctx.app);
    for (let i = 0; i < 5; i++) {
      expect((await a.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: 'wrong-password!!' })).statusCode).toBe(401);
    }
    const locked = await a.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD });
    expect(locked.statusCode).toBe(423);
    expect(locked.json().error.message).toMatch(/locked/i);
    const out: string[] = [];
    expect(await runAdminCli(ctx.pool, ['unlock', ADMIN_MOBILE], (s) => out.push(s))).toBe(0);
    expect((await a.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD })).statusCode).toBe(200);
  });

  it('optional authenticator app: once on, a fresh code is needed and cannot be replayed', async () => {
    const admin = await login(ctx.app);
    expect((await admin.post('/api/admin/2fa/start', { password: 'wrong-password!!' })).statusCode).toBe(400);
    const start = await admin.post('/api/admin/2fa/start', { password: PASSWORD });
    expect(start.statusCode).toBe(200);
    const secret = start.json().secret as string;
    expect(start.json().qr).toMatch(/^data:image\/png;base64,/);
    expect((await admin.post('/api/admin/2fa/enable', { secret, code: totpCode(secret, currentStep() - 5) })).statusCode).toBe(400);
    expect((await admin.post('/api/admin/2fa/enable', { secret, code: totpCode(secret, currentStep()) })).statusCode).toBe(200);
    expect((await admin.get('/api/admin/me')).json().admin.twoFactor).toBe(true);

    const b = new AdminClient(ctx.app);
    // Right password, no code: asked for the code, not counted as a failed try.
    const ask = await b.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD });
    expect(ask.statusCode).toBe(401);
    expect(ask.json().error.code).toBe('code_required');
    // The code used to turn it on can't be reused.
    expect((await b.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD, code: totpCode(secret, currentStep()) })).statusCode).toBe(401);
    const next = totpCode(secret, currentStep() + 1);
    expect((await b.post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD, code: next })).statusCode).toBe(200);
    expect((await new AdminClient(ctx.app).post('/api/admin/login', { mobile: ADMIN_MOBILE, password: PASSWORD, code: next })).statusCode).toBe(401);

    // Lost phone: the server tool turns it off.
    expect(await runAdminCli(ctx.pool, ['reset-2fa', ADMIN_MOBILE], () => {})).toBe(0);
    expect((await login(ctx.app)).cookie).toMatch(/^rb_admin=/);
    expect(await runAdminCli(ctx.pool, ['reset-2fa', '9000000999'], () => {})).toBe(1);
  });

  it('a shop owner login can never open the admin console, and an admin cookie is no shop login', async () => {
    const { client: owner } = await signupOwner(ctx.app);
    expect((await owner.get('/api/admin/shops')).statusCode).toBe(401);
    expect((await owner.get('/api/admin/me')).statusCode).toBe(401);
    const forged = new AdminClient(ctx.app);
    forged.cookie = owner.cookie.replace('rb_session=', 'rb_admin=');
    expect((await forged.get('/api/admin/shops')).statusCode).toBe(401);

    const admin = await login(ctx.app);
    const asShop = new Client(ctx.app);
    asShop.cookie = admin.cookie.replace('rb_admin=', 'rb_session=');
    expect((await asShop.get('/api/auth/me')).statusCode).toBe(401);
    expect((await asShop.get('/api/products')).statusCode).toBe(401);
  });

  it('ends idle sessions, sets no-store, and blocks other websites (CSRF)', async () => {
    const admin = await login(ctx.app);
    const me = await admin.get('/api/admin/me');
    expect(me.headers['cache-control']).toBe('no-store');
    const evil = await admin.req('POST', '/api/admin/logout', {}, { origin: 'https://evil.example' });
    expect(evil.statusCode).toBe(403);
    await ctx.pool.query(`UPDATE admin_sessions SET last_seen_at = now() - interval '31 minutes'`);
    expect((await admin.get('/api/admin/me')).statusCode).toBe(401);
  });

  it('logout ends the session; password change logs out other devices', async () => {
    const other = await login(ctx.app);
    const admin = await login(ctx.app);
    expect((await admin.post('/api/admin/change-password', { currentPassword: 'nope', newPassword: 'another-long-password' })).statusCode).toBe(400);
    expect((await admin.post('/api/admin/change-password', { currentPassword: PASSWORD, newPassword: 'another-long-password' })).statusCode).toBe(200);
    expect((await other.get('/api/admin/me')).statusCode).toBe(401);
    expect((await admin.post('/api/admin/change-password', { currentPassword: 'another-long-password', newPassword: PASSWORD })).statusCode).toBe(200);
    expect((await admin.post('/api/admin/logout')).statusCode).toBe(200);
    expect((await admin.get('/api/admin/me')).statusCode).toBe(401);
  });
});

describe('managing shops', () => {
  it('lists and searches shops with usage numbers', async () => {
    const { client: owner, storeId, mobile } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [50_000]);
    const bill = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 2 }], payments: [{ method: 'cash', amountPaise: 100_000 }] });
    expect(bill.statusCode).toBe(201);
    await ctx.pool.query(`UPDATE orgs SET name = 'Searchable Sarees' WHERE id = (SELECT org_id FROM users WHERE mobile = $1)`, [mobile]);

    const admin = await login(ctx.app);
    const all = await admin.get('/api/admin/shops');
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBeGreaterThanOrEqual(2);

    const byName = (await admin.get('/api/admin/shops?q=sarees')).json();
    expect(byName.shops).toHaveLength(1);
    const shop = byName.shops[0];
    expect(shop.ownerMobile).toBe(mobile);
    expect(shop.bills30d).toBe(1);
    expect(shop.sales30dPaise).toBe(100_000);
    expect(shop.plan).toBe('starter');
    expect(shop.lastBillAt).toBeTruthy();
    expect(shop.lastLoginAt).toBeTruthy();

    expect((await admin.get(`/api/admin/shops?q=${mobile}`)).json().shops[0].id).toBe(shop.id);
    // LIKE wildcards are treated as plain text, not "match everything".
    expect((await admin.get('/api/admin/shops?q=%25')).json().shops).toHaveLength(0);
    expect((await admin.get('/api/admin/shops?status=suspended&q=sarees')).json().shops).toHaveLength(0);
    expect((await admin.get('/api/admin/shops?sort=bogus')).statusCode).toBe(400);
    expect((await admin.get('/api/admin/shops?sort=sales')).statusCode).toBe(200);

    const detail = await admin.get(`/api/admin/shops/${shop.id}`);
    expect(detail.statusCode).toBe(200);
    const d = detail.json();
    expect(d.stores).toHaveLength(1);
    expect(d.users[0].role).toBe('owner');
    expect(d.users[0].password_hash).toBeUndefined();
    expect(JSON.stringify(d)).not.toMatch(/scrypt\$/);
    expect(d.usage.billsTotal).toBe(1);
    expect(d.daily).toHaveLength(14);
    expect((await admin.get('/api/admin/shops/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await admin.get('/api/admin/shops/not-a-uuid')).statusCode).toBe(400);

    const ov = (await admin.get('/api/admin/overview')).json();
    expect(ov.shops.total).toBeGreaterThanOrEqual(2);
    expect(ov.bills.last30d).toBeGreaterThanOrEqual(1);
    expect(ov.daily).toHaveLength(30);
  });

  it('suspending a shop logs everyone out and blocks login; reactivating restores it', async () => {
    const { client: owner, storeId, mobile } = await signupOwner(ctx.app);
    const cashier = await addUser(owner, ctx.app, 'cashier', storeId);
    const orgId = (await owner.get('/api/auth/me')).json().org.id;
    const admin = await login(ctx.app);

    expect((await admin.post(`/api/admin/shops/${orgId}/suspend`, { reason: '' })).statusCode).toBe(400);
    expect((await admin.post(`/api/admin/shops/${orgId}/suspend`, { reason: 'Unpaid invoice' })).statusCode).toBe(200);
    expect((await admin.post(`/api/admin/shops/${orgId}/suspend`, { reason: 'Again' })).statusCode).toBe(409);
    expect((await owner.get('/api/auth/me')).statusCode).toBe(401);
    expect((await cashier.client.get('/api/auth/me')).statusCode).toBe(401);
    const blocked = await new Client(ctx.app).post('/api/auth/login', { mobile, password: 'password123' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.message).toMatch(/paused/);

    expect((await admin.post(`/api/admin/shops/${orgId}/reactivate`)).statusCode).toBe(200);
    expect((await new Client(ctx.app).post('/api/auth/login', { mobile, password: 'password123' })).statusCode).toBe(200);

    const log = (await admin.get(`/api/admin/shops/${orgId}`)).json().audit.map((e: { action: string }) => e.action);
    expect(log).toEqual(['shop_reactivated', 'shop_suspended']);
  });

  it('changes plan and flags shops using more stores than their plan allows', async () => {
    const { client: owner } = await signupOwner(ctx.app);
    await owner.post('/api/stores', { code: 'B2', name: 'Branch 2' });
    const orgId = (await owner.get('/api/auth/me')).json().org.id;
    const admin = await login(ctx.app);
    expect((await admin.get(`/api/admin/shops/${orgId}`)).json().shop.overPlan).toBe(true);
    expect((await admin.patch(`/api/admin/shops/${orgId}/plan`, { plan: 'platinum' })).statusCode).toBe(400);
    expect((await admin.patch(`/api/admin/shops/${orgId}/plan`, { plan: 'growth' })).statusCode).toBe(200);
    const shop = (await admin.get(`/api/admin/shops/${orgId}`)).json().shop;
    expect(shop.plan).toBe('growth');
    expect(shop.overPlan).toBe(false);
  });

  it('resets an owner password: old one stops working, new one forces a change first', async () => {
    const { client: owner, mobile } = await signupOwner(ctx.app);
    const me = (await owner.get('/api/auth/me')).json();
    const admin = await login(ctx.app);

    // A user id from a different shop is refused.
    const other = await signupOwner(ctx.app);
    const otherUserId = (await other.client.get('/api/auth/me')).json().user.id;
    expect((await admin.post(`/api/admin/shops/${me.org.id}/users/${otherUserId}/reset-password`)).statusCode).toBe(404);

    const reset = await admin.post(`/api/admin/shops/${me.org.id}/users/${me.user.id}/reset-password`);
    expect(reset.statusCode).toBe(200);
    const temp = reset.json().tempPassword as string;
    expect(temp).toHaveLength(12);
    expect((await owner.get('/api/auth/me')).statusCode).toBe(401);
    expect((await new Client(ctx.app).post('/api/auth/login', { mobile, password: 'password123' })).statusCode).toBe(401);

    const c = new Client(ctx.app);
    expect((await c.post('/api/auth/login', { mobile, password: temp })).statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).json().user.mustChangePassword).toBe(true);
    const blocked = await c.get('/api/products');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('password_change_required');
    expect((await c.post('/api/auth/change-password', { currentPassword: temp, newPassword: 'brand-new-pass1' })).statusCode).toBe(200);
    expect((await c.get('/api/products')).statusCode).toBe(200);

    // The temporary password is never written to the audit log.
    const { rows } = await ctx.pool.query(`SELECT details::text FROM admin_audit_log WHERE action = 'password_reset'`);
    expect(rows.every((r) => !r.details.includes(temp))).toBe(true);
  });
});

describe('system health and audit', () => {
  it('reports health and records server errors', async () => {
    await ctx.pool.query(`INSERT INTO error_events(request_id, method, route, message) VALUES ('r1', 'GET', '/api/x', 'boom')`);
    const admin = await login(ctx.app);
    const h = await admin.get('/api/admin/health');
    expect(h.statusCode).toBe(200);
    const body = h.json();
    expect(body.database.ok).toBe(true);
    expect(body.migrations.map((m: { name: string }) => m.name)).toContain('002_admin.sql');
    expect(body.errors.recent[0].message).toBe('boom');
    expect(body.errors.last24h).toBeGreaterThanOrEqual(1);

    const log = (await admin.get('/api/admin/audit')).json();
    expect(log.total).toBeGreaterThan(5);
    expect(log.entries[0].adminName).toContain(ADMIN_MOBILE);
  });

  it('every admin endpoint refuses a visitor who is not logged in', async () => {
    const anon = new AdminClient(ctx.app);
    const id = '00000000-0000-4000-8000-000000000000';
    for (const [m, u] of [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/shops'],
      ['GET', `/api/admin/shops/${id}`],
      ['POST', `/api/admin/shops/${id}/suspend`],
      ['POST', `/api/admin/shops/${id}/reactivate`],
      ['PATCH', `/api/admin/shops/${id}/plan`],
      ['POST', `/api/admin/shops/${id}/users/${id}/reset-password`],
      ['GET', '/api/admin/health'],
      ['GET', '/api/admin/audit'],
      ['POST', '/api/admin/change-password'],
    ] as const) {
      const res = await anon.req(m, u, m === 'GET' ? undefined : { reason: 'xxxx', plan: 'chain' });
      expect([u, res.statusCode]).toEqual([u, 401]);
    }
  });
});

describe('admin console IP allowlist', () => {
  it('hides the console from IPs not on the list', async () => {
    const locked = await setup({ adminSetupKey: SETUP_KEY, adminAllowedIps: ['10.9.9.9'] });
    try {
      const res = await locked.app.inject({ method: 'GET', url: '/api/admin/setup' });
      expect(res.statusCode).toBe(404);
      const ok = await locked.app.inject({ method: 'GET', url: '/api/admin/setup', remoteAddress: '10.9.9.9' });
      expect(ok.statusCode).toBe(200);
    } finally {
      await teardown(locked);
    }
  });
});
