// Admin console calls. Same safety as the shop app (timeouts, plain errors),
// plus: any 401 sends the admin back to the login screen.
import { api, ApiError } from '../api';

let onAdminUnauthorized: (() => void) | null = null;
export function setAdminUnauthorizedHandler(fn: (() => void) | null) {
  onAdminUnauthorized = fn;
}

async function call<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  try {
    return await api<T>(`/admin${path}`, opts);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401 && !['/login', '/setup'].includes(path)) onAdminUnauthorized?.();
    throw e;
  }
}

export const aget = <T = any>(path: string) => call<T>(path);
export const apost = <T = any>(path: string, body: unknown = {}) => call<T>(path, { method: 'POST', body });
export const apatch = <T = any>(path: string, body: unknown) => call<T>(path, { method: 'PATCH', body });

export const PLAN_NAMES: Record<string, string> = { starter: 'Starter', growth: 'Growth', chain: 'Chain' };
export const ACTION_NAMES: Record<string, string> = {
  admin_created: 'Admin account created',
  login: 'Logged in',
  login_failed: 'Wrong login attempt',
  login_locked: 'Locked after wrong attempts',
  admin_password_changed: 'Admin password changed',
  admin_2fa_on: 'Authenticator app turned on',
  admin_2fa_off: 'Authenticator app turned off',
  shop_suspended: 'Shop suspended',
  shop_reactivated: 'Shop reactivated',
  plan_changed: 'Plan changed',
  password_reset: 'Password reset',
  cli_unlock: 'Unlocked from server',
  cli_reset_2fa: 'Authenticator turned off from server',
  cli_reset_password: 'Password reset from server',
};
