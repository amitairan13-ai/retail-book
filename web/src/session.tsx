import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { get, post, setUnauthorizedHandler } from './api';
import { isNetworkError, markOffline, markOnline, pendingCount, startOfflineSync, stopOfflineSync } from './offline';

export interface Store {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  gstin: string | null;
  stateCode?: string | null;
  active: boolean;
}

export interface Me {
  user: { id: string; name: string; mobile: string; role: 'owner' | 'manager' | 'cashier'; storeId: string | null; mustChangePassword?: boolean };
  org: { id: string; name: string; allowNegativeStock: boolean; billTerms?: string; taxMode?: 'incl' | 'excl'; billHeader?: string; pan?: string; bankDetails?: string;
    creditDays?: number; jurisdiction?: string; bankName?: string; bankAccount?: string; bankIfsc?: string; showBrandColumn?: boolean };
}

interface SessionValue {
  me: Me | null;
  loading: boolean;
  stores: Store[];
  /** The store this screen is working on. Fixed for staff; owners pick one. */
  storeId: string | null;
  setStoreId: (id: string) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  isOwner: boolean;
  canManage: boolean;
}

const Ctx = createContext<SessionValue | null>(null);
const STORE_KEY = 'rb.storeId';
// Last good login on this device, so the till still opens (and bills) when the internet is down.
// Holds no password or token: the login cookie stays with the browser.
const SESSION_KEY = 'rb.session';

function readCachedSession(): { me: Me; stores: Store[] } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
    return raw && raw.me?.user?.id && raw.me?.org?.id && Array.isArray(raw.stores) ? raw : null;
  } catch {
    return null;
  }
}
const clearCachedSession = () => localStorage.removeItem(SESSION_KEY);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [stores, setStores] = useState<Store[]>([]);
  const [loading, setLoading] = useState(true);
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(STORE_KEY));

  const refresh = useCallback(async () => {
    try {
      const m = await get<Me>('/auth/me');
      const s = await get<{ stores: Store[] }>('/stores');
      setMe(m);
      setStores(s.stores);
      markOnline();
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify({ me: m, stores: s.stores }));
      } catch {
        /* storage full: offline opening just won't be available */
      }
    } catch (err) {
      const cached = isNetworkError(err) ? readCachedSession() : null;
      if (cached) {
        // No internet: open with the last login so the counter keeps billing.
        markOffline();
        setMe(cached.me);
        setStores(cached.stores);
      } else {
        if (!isNetworkError(err)) clearCachedSession();
        setMe(null);
        setStores([]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    setUnauthorizedHandler(() => {
      clearCachedSession();
      setMe(null);
    });
    // Opened offline: check the login again as soon as the internet is back.
    const back = () => void refresh();
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [refresh]);

  useEffect(() => {
    if (me) startOfflineSync({ orgId: me.org.id, userId: me.user.id });
    else stopOfflineSync();
  }, [me]);

  const logout = useCallback(async () => {
    const waiting = await pendingCount().catch(() => 0);
    if (waiting > 0 && !window.confirm(`${waiting} bill(s) made offline have not uploaded yet. They stay on this device and upload when someone from this shop logs in again. Log out anyway?`)) return;
    try {
      await post('/auth/logout');
    } finally {
      clearCachedSession();
      setMe(null);
    }
  }, []);

  const activeStores = stores.filter((s) => s.active);
  let storeId: string | null = null;
  if (me) {
    if (me.user.role !== 'owner') storeId = me.user.storeId;
    else storeId = activeStores.find((s) => s.id === chosen)?.id ?? activeStores[0]?.id ?? null;
  }

  const value = useMemo<SessionValue>(
    () => ({
      me,
      loading,
      stores,
      storeId,
      setStoreId: (id: string) => {
        localStorage.setItem(STORE_KEY, id);
        setChosen(id);
      },
      refresh,
      logout,
      isOwner: me?.user.role === 'owner',
      canManage: me?.user.role === 'owner' || me?.user.role === 'manager',
    }),
    [me, loading, stores, storeId, refresh, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

export function useStore(): Store | undefined {
  const { stores, storeId } = useSession();
  return stores.find((s) => s.id === storeId);
}
