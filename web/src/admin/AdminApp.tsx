import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ErrorBoundary, Loading } from '../components/ui';
import { aget, apost, setAdminUnauthorizedHandler } from './adminApi';
import { AdminLogin, AdminSetup } from './AdminAuth';

const Overview = lazy(() => import('./AdminPages').then((m) => ({ default: m.OverviewPage })));
const Shops = lazy(() => import('./AdminPages').then((m) => ({ default: m.ShopsPage })));
const ShopDetail = lazy(() => import('./AdminPages').then((m) => ({ default: m.ShopDetailPage })));
const Health = lazy(() => import('./AdminPages').then((m) => ({ default: m.HealthPage })));
const Audit = lazy(() => import('./AdminPages').then((m) => ({ default: m.AuditPage })));
const Account = lazy(() => import('./AdminPages').then((m) => ({ default: m.AccountPage })));

interface Admin {
  id: string;
  mobile: string | null;
  name: string;
  twoFactor: boolean;
}

const NAV = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/shops', label: 'Shops' },
  { to: '/admin/health', label: 'System health' },
  { to: '/admin/audit', label: 'Audit log' },
  { to: '/admin/account', label: 'Account' },
];

export function AdminApp() {
  const [admin, setAdmin] = useState<Admin | null>(null);
  const [loading, setLoading] = useState(true);
  const [setupOpen, setSetupOpen] = useState(false);
  const location = useLocation();

  const refresh = useCallback(async () => {
    try {
      const me = await aget<{ admin: Admin }>('/me');
      setAdmin(me.admin);
    } catch {
      setAdmin(null);
      try {
        setSetupOpen((await aget<{ setupOpen: boolean }>('/setup')).setupOpen);
      } catch {
        setSetupOpen(false);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = 'Retail Book Admin';
    void refresh();
    setAdminUnauthorizedHandler(() => setAdmin(null));
    return () => setAdminUnauthorizedHandler(null);
  }, [refresh]);

  if (loading) return <Loading label="Opening admin console…" />;
  if (!admin) {
    return (
      <Routes>
        <Route path="/admin/setup" element={setupOpen ? <AdminSetup onDone={refresh} /> : <Navigate to="/admin" replace />} />
        <Route path="*" element={<AdminLogin onDone={refresh} setupOpen={setupOpen} />} />
      </Routes>
    );
  }

  const logout = async () => {
    try {
      await apost('/logout');
    } finally {
      setAdmin(null);
    }
  };

  return (
    <div className="admin-shell">
      <header className="admin-top">
        <div className="brand">
          <img src="/icon.svg" alt="" width={28} height={28} />
          <span>Retail Book</span>
          <span className="admin-tag">Admin</span>
        </div>
        <nav className="admin-nav" aria-label="Admin">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive ? 'active' : '')}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="admin-user">
          <span className="muted small">{admin.name}</span>
          <button className="btn btn-ghost" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>
      <main className="content admin-content">
        <ErrorBoundary resetKey={location.pathname}>
          <Suspense fallback={<Loading />}>
            <Routes>
              <Route path="/admin" element={<Overview />} />
              <Route path="/admin/shops" element={<Shops />} />
              <Route path="/admin/shops/:id" element={<ShopDetail />} />
              <Route path="/admin/health" element={<Health />} />
              <Route path="/admin/audit" element={<Audit />} />
              <Route path="/admin/account" element={<Account />} />
              <Route path="*" element={<Navigate to="/admin" replace />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
}
