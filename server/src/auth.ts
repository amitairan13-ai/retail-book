import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Queryable } from './db.js';
import { forbidden, notFound, unauthorized } from './errors.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export type Role = 'owner' | 'manager' | 'cashier';

export interface SessionUser {
  id: string;
  orgId: string;
  name: string;
  mobile: string;
  role: Role;
  storeId: string | null;
  sessionId: string;
  mustChangePassword: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

export const SESSION_COOKIE = 'rb_session';

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT_OPTS);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltB64, keyB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT_OPTS);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A fixed hash so a login for an unknown mobile takes as long as a real one. */
let dummyHash: string | undefined;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= await hashPassword('dummy-password-for-timing');
  await verifyPassword(password, dummyHash);
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(db: Queryable, userId: string, days: number): Promise<{ token: string; expiresAt: Date }> {
  // Housekeeping: drop this user's expired sessions so the table never grows without limit.
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()', [userId]);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000);
  await db.query('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [hashToken(token), userId, expiresAt]);
  return { token, expiresAt };
}

export async function deleteSession(db: Queryable, sessionId: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
}

export async function loadSessionUser(db: Queryable, token: string | undefined): Promise<SessionUser | undefined> {
  if (!token || token.length > 200) return undefined;
  const { rows } = await db.query(
    `SELECT s.id AS session_id, u.id, u.org_id, u.name, u.mobile, u.role, u.store_id, u.must_change_password
       FROM sessions s JOIN users u ON u.id = s.user_id JOIN orgs o ON o.id = u.org_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active AND o.status = 'active'`,
    [hashToken(token)],
  );
  const r = rows[0];
  if (!r) return undefined;
  return { id: r.id, orgId: r.org_id, name: r.name, mobile: r.mobile, role: r.role, storeId: r.store_id, sessionId: r.session_id, mustChangePassword: r.must_change_password };
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): SessionUser {
  const user = requireUser(req);
  if (!roles.includes(user.role)) throw forbidden();
  return user;
}

/**
 * Which store a request acts on. Owners may pick any store in their business.
 * Managers and cashiers are always pinned to their own store.
 */
export async function resolveStore(db: Queryable, user: SessionUser, requested: string | undefined | null): Promise<string> {
  if (user.role !== 'owner') {
    if (requested && requested !== user.storeId) throw forbidden('You can only work with your own store.');
    return user.storeId!;
  }
  if (!requested) throw notFound('Store');
  await assertStoreInOrg(db, user.orgId, requested);
  return requested;
}

/** Like resolveStore, but owners may leave it empty to mean "all stores". */
export async function resolveStoreFilter(db: Queryable, user: SessionUser, requested: string | undefined | null): Promise<string | null> {
  if (user.role !== 'owner') return resolveStore(db, user, requested);
  if (!requested) return null;
  await assertStoreInOrg(db, user.orgId, requested);
  return requested;
}

export async function assertStoreInOrg(db: Queryable, orgId: string, storeId: string): Promise<void> {
  const { rowCount } = await db.query('SELECT 1 FROM stores WHERE id = $1 AND org_id = $2 AND active', [storeId, orgId]);
  if (!rowCount) throw notFound('Store');
}

export function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date, secure: boolean): void {
  reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'strict', path: '/', expires: expiresAt });
}

export function clearSessionCookie(reply: FastifyReply, secure: boolean): void {
  reply.clearCookie(SESSION_COOKIE, { httpOnly: true, secure, sameSite: 'strict', path: '/' });
}
