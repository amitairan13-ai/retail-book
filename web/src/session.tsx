import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { get, post, setUnauthorizedHandler } from './api';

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
  org: { id: string; name: string; allowNegativeStock: boolean; billTerms?: string; taxMode?: 'incl' | 'excl' };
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
    } catch {
      setMe(null);
      setStores([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    setUnauthorizedHandler(() => {
      setMe(null);
    });
  }, [refresh]);

  const logout = useCallback(async () => {
    try {
      await post('/auth/logout');
    } finally {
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
