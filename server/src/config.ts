// All configuration comes from environment variables, checked once at startup.
// The app refuses to start with a bad config instead of failing later mid-sale.

function required(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`Missing required environment variable ${name}`);
  return v.trim();
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number`);
  return n;
}

export interface Config {
  databaseUrl: string;
  port: number;
  host: string;
  isProduction: boolean;
  dbPoolMax: number;
  sessionDays: number;
  /** Set DATABASE_SSL=true when the database needs TLS (e.g. Railway public proxy). */
  dbSsl: boolean;
  /** Opens the one-time admin setup page. Only used while no admin account exists. */
  adminSetupKey: string | null;
  /** Comma-separated IPs allowed to reach the admin console. Empty means any IP (login still needs password + code). */
  adminAllowedIps: string[];
}

function adminSetupKey(): string | null {
  const v = process.env.ADMIN_SETUP_KEY?.trim();
  if (!v) return null;
  if (v.length < 24) throw new Error('ADMIN_SETUP_KEY must be at least 24 characters (use a long random value)');
  return v;
}

export function loadConfig(): Config {
  const isProduction = process.env.NODE_ENV === 'production';
  return {
    databaseUrl: required('DATABASE_URL'),
    port: intEnv('PORT', 3000),
    host: process.env.HOST || '0.0.0.0',
    isProduction,
    dbPoolMax: intEnv('DB_POOL_MAX', 10),
    sessionDays: intEnv('SESSION_DAYS', 30),
    dbSsl: process.env.DATABASE_SSL === 'true',
    adminSetupKey: adminSetupKey(),
    adminAllowedIps: (process.env.ADMIN_ALLOWED_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}
