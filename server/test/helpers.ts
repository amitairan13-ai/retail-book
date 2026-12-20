import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { buildApp } from '../src/app.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/retailbook_test';

export interface TestCtx {
  app: FastifyInstance;
  pool: pg.Pool;
}

/** Fresh empty database for each test file. */
export async function setup(extra: { adminSetupKey?: string; adminAllowedIps?: string[] } = {}): Promise<TestCtx> {
  const pool = createPool({ databaseUrl: TEST_DB, dbPoolMax: 20, dbSsl: false });
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool, () => {});
  const app = await buildApp({ pool, isProduction: false, sessionDays: 30, webDir: null, rateLimit: false, ...extra });
  await app.ready();
  return { app, pool };
}

export async function teardown(ctx: TestCtx): Promise<void> {
  await ctx.app.close();
  await ctx.pool.end();
}

/** A logged-in API client that keeps its session cookie. */
export class Client {
  cookie = '';
  constructor(private app: FastifyInstance) {}

  async req(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}): Promise<LightMyRequestResponse & { body: string; json: () => any }> {
    const res = await this.app.inject({
      method,
      url,
      payload: body === undefined ? undefined : (body as object),
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
    });
    const set = res.headers['set-cookie'];
    const first = Array.isArray(set) ? set[0] : set;
    if (first?.startsWith('rb_session=')) this.cookie = first.split(';')[0]!;
    return res as any;
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body?: unknown) => this.req('POST', url, body ?? {});
  patch = (url: string, body?: unknown) => this.req('PATCH', url, body ?? {});
}

let mobileCounter = 9000000000;
export const nextMobile = () => String(++mobileCounter);

export async function signupOwner(app: FastifyInstance, opts: { gstin?: string | null; storeCode?: string } = {}) {
  const c = new Client(app);
  const mobile = nextMobile();
  const res = await c.post('/api/auth/signup', {
    businessName: 'Test Fashions',
    ownerName: 'Owner',
    mobile,
    password: 'password123',
    storeName: 'Main Store',
    storeCode: opts.storeCode ?? 'MN',
    gstin: opts.gstin === null ? '' : (opts.gstin ?? '29ABCDE1234F1Z5'),
  });
  if (res.statusCode !== 201) throw new Error('signup failed: ' + res.body);
  const stores = (await c.get('/api/stores')).json().stores;
  return { client: c, mobile, storeId: stores[0].id as string };
}

export async function addUser(owner: Client, app: FastifyInstance, role: 'manager' | 'cashier' | 'owner', storeId?: string) {
  const mobile = nextMobile();
  const res = await owner.post('/api/users', { name: role, mobile, password: 'password123', role, storeId });
  if (res.statusCode !== 201) throw new Error('add user failed: ' + res.body);
  const c = new Client(app);
  const login = await c.post('/api/auth/login', { mobile, password: 'password123' });
  if (login.statusCode !== 200) throw new Error('login failed: ' + login.body);
  return { client: c, id: res.json().user.id as string };
}

/** Creates a product with one variant per price, and stocks each at `stock` units. */
export async function makeProduct(owner: Client, storeId: string, prices: number[], stock = 10, extra: Record<string, unknown> = {}) {
  const res = await owner.post('/api/products', {
    product: { name: 'Cotton Kurta', category: 'Kurta', brand: 'Desi', hsn: '6211', ...extra },
    variants: prices.map((p, i) => ({ size: ['S', 'M', 'L', 'XL', 'XXL'][i % 5], colour: 'Blue', mrpPaise: p, pricePaise: p, costPaise: Math.round(p / 2) })),
  });
  if (res.statusCode !== 201) throw new Error('product failed: ' + res.body);
  const variants = res.json().product.variants as { id: string; barcode: string }[];
  if (stock > 0) {
    const pr = await owner.post('/api/purchases', { storeId, lines: variants.map((v) => ({ variantId: v.id, qty: stock, costPaise: 100 })) });
    if (pr.statusCode !== 201) throw new Error('purchase failed: ' + pr.body);
  }
  return variants;
}

let keyCounter = 0;
export const key = () => `test-key-${Date.now()}-${++keyCounter}`;
