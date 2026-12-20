import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { buildApp } from '../src/app.js';
import { TEST_DB } from './helpers.js';

let app: FastifyInstance;
let pool: pg.Pool;
beforeAll(async () => {
  pool = createPool({ databaseUrl: TEST_DB, dbPoolMax: 5, dbSsl: false });
  await migrate(pool, () => {});
  app = await buildApp({ pool, isProduction: false, sessionDays: 30, webDir: null });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('login brute-force guard', () => {
  it('blocks the 11th login attempt in a minute, even with a fresh fake cookie each time', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { mobile: '9000000001', password: 'wrong-password' },
        headers: { cookie: `rb_session=fake${i}` },
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
});
