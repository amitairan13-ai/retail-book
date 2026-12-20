// Platform admin sessions. Completely separate from shop sessions:
// own table, own cookie (only sent to /api/admin), short lifetime, idle timeout.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Queryable } from '../db.js';
import { AppError } from '../errors.js';

export const ADMIN_COOKIE = 'rb_admin';
export const ADMIN_COOKIE_PATH = '/api/admin';
/** A session never lives longer than this, however active. */
export const ADMIN_SESSION_HOURS = 8;
/** A session left alone this long is closed. */
export const ADMIN_IDLE_MINUTES = 30;
/** Wrong logins in a row before the account is locked for ADMIN_LOCK_MINUTES. */
export const ADMIN_MAX_FAILED = 5;
export const ADMIN_LOCK_MINUTES = 15;

export interface AdminUser {
  id: string;
  mobile: string | null;
  name: string;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    admin?: AdminUser;
  }
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createAdminSession(db: Queryable, adminId: string, ip: string): Promise<{ token: string; expiresAt: Date }> {
  await db.query('DELETE FROM admin_sessions WHERE admin_id = $1 AND (expires_at < now() OR last_seen_at < now() - make_interval(mins => $2))', [
    adminId,
    ADMIN_IDLE_MINUTES,
  ]);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_HOURS * 3600 * 1000);
  await db.query('INSERT INTO admin_sessions(token_hash, admin_id, expires_at, ip) VALUES ($1, $2, $3, $4)', [hashToken(token), adminId, expiresAt, ip]);
  return { token, expiresAt };
}

/** Loads the admin for a cookie and marks the session as just used. Expired or idle sessions are refused. */
export async function loadAdmin(db: Queryable, token: string | undefined): Promise<AdminUser | undefined> {
  if (!token || token.length > 200) return undefined;
  const { rows } = await db.query(
    `UPDATE admin_sessions s SET last_seen_at = now()
       FROM platform_admins a
      WHERE s.token_hash = $1 AND a.id = s.admin_id AND a.active
        AND s.expires_at > now() AND s.last_seen_at > now() - make_interval(mins => $2)
     RETURNING s.id AS session_id, a.id, a.mobile, a.name`,
    [hashToken(token), ADMIN_IDLE_MINUTES],
  );
  const r = rows[0];
  if (!r) return undefined;
  return { id: r.id, mobile: r.mobile, name: r.name, sessionId: r.session_id };
}

export function requireAdmin(req: FastifyRequest): AdminUser {
  if (!req.admin) throw new AppError(401, 'admin_unauthorized', 'Please log in to the admin console again.');
  return req.admin;
}

export function setAdminCookie(reply: FastifyReply, token: string, expiresAt: Date, secure: boolean): void {
  reply.setCookie(ADMIN_COOKIE, token, { httpOnly: true, secure, sameSite: 'strict', path: ADMIN_COOKIE_PATH, expires: expiresAt });
}

export function clearAdminCookie(reply: FastifyReply, secure: boolean): void {
  reply.clearCookie(ADMIN_COOKIE, { httpOnly: true, secure, sameSite: 'strict', path: ADMIN_COOKIE_PATH });
}

/** Writes one line to the admin audit log. */
export async function audit(
  db: Queryable,
  entry: { adminId: string | null; action: string; orgId?: string | null; details?: Record<string, unknown>; ip: string },
): Promise<void> {
  await db.query('INSERT INTO admin_audit_log(admin_id, action, org_id, details, ip) VALUES ($1, $2, $3, $4, $5)', [
    entry.adminId,
    entry.action,
    entry.orgId ?? null,
    JSON.stringify(entry.details ?? {}),
    entry.ip,
  ]);
}

/** Temporary password for a reset: 12 characters with no look-alikes (0/O, 1/l/I). */
export function tempPassword(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(12);
  let out = '';
  // 256 % 54 bias is negligible for a one-time password that must be changed at once.
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}
