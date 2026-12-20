import pg from 'pg';
import type { Config } from './config.js';

// Postgres returns BIGINT (int8) and NUMERIC as strings. Our money values are
// whole paise and stay far below 2^53, so plain numbers are safe and simpler.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = pg.Pool | pg.PoolClient;

export function createPool(config: Pick<Config, 'databaseUrl' | 'dbPoolMax' | 'dbSsl'>, log?: (err: Error) => void): pg.Pool {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // A stuck query must never hang the billing counter forever.
    statement_timeout: 15_000,
    query_timeout: 20_000,
    ssl: config.dbSsl ? { rejectUnauthorized: false } : undefined,
  });
  // Without this listener an idle connection dropped by the server crashes Node.
  pool.on('error', (err) => {
    if (log) log(err);
    else console.error('postgres pool error', err);
  });
  return pool;
}

/**
 * Run fn inside a transaction. Rolls back on any error, so a failed bill never
 * leaves half-written stock or invoice numbers behind.
 */
export async function withTx<T>(pool: pg.Pool, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true; // connection is unusable; destroy it instead of reusing
    }
    throw err;
  } finally {
    client.release(broken ? true : undefined);
  }
}
