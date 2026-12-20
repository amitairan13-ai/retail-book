// Emergency tools for the admin console, run on the server (e.g. `railway ssh`, then
// `node server/dist/src/admin-cli.js <command> <email>`).
//
//   unlock <email>          clear a lock after too many wrong tries
//   reset-2fa <email>       new authenticator secret (lost phone); prints it once
//   reset-password <email>  new temporary password; prints it once
//   list                    list admin accounts
// Every use is written to the admin audit log.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type pg from 'pg';
import { createPool } from './db.js';
import { loadConfig } from './config.js';
import { hashPassword } from './auth.js';
import { audit, tempPassword } from './admin/session.js';
import { newTotpSecret, otpauthUrl } from './admin/totp.js';

export async function runAdminCli(pool: pg.Pool, args: string[], out: (s: string) => void = console.log): Promise<number> {
  const [cmd, rawEmail] = args;
  const email = rawEmail?.trim().toLowerCase();
  if (cmd === 'list') {
    const { rows } = await pool.query('SELECT email, name, active, locked_until, last_login_at FROM platform_admins ORDER BY created_at');
    if (!rows.length) out('No admin accounts yet. Open /admin/setup with ADMIN_SETUP_KEY set.');
    for (const r of rows) out(`${r.email}  ${r.name}  ${r.active ? 'active' : 'off'}${r.locked_until > new Date() ? '  LOCKED' : ''}  last login: ${r.last_login_at?.toISOString() ?? 'never'}`);
    return 0;
  }
  if (!email || !['unlock', 'reset-2fa', 'reset-password'].includes(cmd ?? '')) {
    out('Usage: admin-cli <unlock|reset-2fa|reset-password> <email>  |  admin-cli list');
    return 2;
  }
  const { rows } = await pool.query('SELECT id FROM platform_admins WHERE email = $1', [email]);
  const id = rows[0]?.id as string | undefined;
  if (!id) {
    out(`No admin with email ${email}.`);
    return 1;
  }
  if (cmd === 'unlock') {
    await pool.query('UPDATE platform_admins SET failed_logins = 0, locked_until = NULL WHERE id = $1', [id]);
    out('Unlocked.');
  } else if (cmd === 'reset-2fa') {
    const secret = newTotpSecret();
    await pool.query('UPDATE platform_admins SET totp_secret = $2, totp_last_step = 0, failed_logins = 0, locked_until = NULL WHERE id = $1', [id, secret]);
    await pool.query('DELETE FROM admin_sessions WHERE admin_id = $1', [id]);
    out('New authenticator secret (add it to your app, then this text is gone):');
    out(`  secret: ${secret}`);
    out(`  link:   ${otpauthUrl(secret, email)}`);
  } else {
    const temp = tempPassword() + tempPassword().slice(0, 4);
    await pool.query('UPDATE platform_admins SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [id, await hashPassword(temp)]);
    await pool.query('DELETE FROM admin_sessions WHERE admin_id = $1', [id]);
    out(`Temporary password: ${temp}`);
    out('Log in and change it under Account in the admin console.');
  }
  await audit(pool, { adminId: id, action: `cli_${cmd!.replace('-', '_')}`, ip: 'server-cli' });
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const pool = createPool(loadConfig());
  runAdminCli(pool, process.argv.slice(2))
    .then(async (code) => {
      await pool.end();
      process.exit(code);
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
