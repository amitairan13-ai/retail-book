import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Icon } from './components/Icon';
import { canInstall, isInstalled, onInstallChange, promptInstall } from './install';
import { useSession } from './session';
import { ErrorBoundary, Loading } from './components/ui';
import { roleName } from './format';
import { AuthPage } from './pages/Auth';
import { BillingPage } from './pages/Billing';
import { BillsPage, BillDetailPage } from './pages/Bills';
import { ProductsPage, ProductDetailPage, NewProductPage } from './pages/Products';
import { StockPage, StockItemsPage } from './pages/Stock';
import { DashboardPage } from './pages/Dashboard';
import { PurchasesPage, NewPurchasePage } from './pages/Purchases';
import { NewPurchaseBillPage, PurchaseBillPage } from './pages/PurchaseBill';
import { SuppliersPage, SupplierLedgerPage } from './pages/Suppliers';
import { TransfersPage, NewTransferPage } from './pages/Transfers';
import { CustomersPage, CustomerDetailPage } from './pages/Customers';
import { KhataPage } from './pages/Khata';
import { ReportsPage } from './pages/Reports';
import { SettingsPage } from './pages/Settings';
import { LabelsPage } from './pages/Labels';
import { ForcePasswordChange } from './pages/ForcePasswordChange';
import { OfflineBillPage, OfflineBillsPage, SyncBadge } from './pages/Offline';
import { reloadToNewVersion, useNewVersion } from './update';
import { deviceId } from './offline';

type Role = 'owner' | 'manager' | 'cashier';
const ALL: Role[] = ['owner', 'manager', 'cashier'];
const MGR: Role[] = ['owner', 'manager'];
// The spec's top navigation, in its order; extra screens sit under "More".
const NAV: { to: string; label: string; icon: string; roles: Role[] }[] = [
  { to: '/dashboard', label: 'Dashboard', icon: 'reports', roles: MGR },
  { to: '/billing', label: 'Billing', icon: 'billing', roles: ALL },
  { to: '/purchases', label: 'Purchase', icon: 'purchases', roles: MGR },
  { to: '/stock', label: 'Stock', icon: 'stock', roles: ALL },
  { to: '/suppliers', label: 'Suppliers', icon: 'customers', roles: MGR },
  { to: '/khata', label: 'Khata', icon: 'bills', roles: ALL },
  { to: '/bills', label: 'Sales register', icon: 'bills', roles: ALL },
  { to: '/settings', label: 'Settings', icon: 'settings', roles: ALL },
  { to: '/products', label: 'Items (add / edit)', icon: 'products', roles: ALL },
  { to: '/customers', label: 'Customers', icon: 'customers', roles: ALL },
  { to: '/stock-count', label: 'Stock count', icon: 'stock', roles: MGR },
  { to: '/transfers', label: 'Transfers', icon: 'transfers', roles: MGR },
  { to: '/reports', label: 'Reports & GSTR', icon: 'reports', roles: MGR },
];
const TOP_TABS = ['/dashboard', '/billing', '/purchases', '/stock', '/suppliers', '/khata', '/bills', '/settings'];
const MOBILE_TABS = ['/billing', '/bills', '/stock', '/khata'];

function useInstall() {
  const [, force] = useState(0);
  useEffect(() => {
    const off = onInstallChange(() => force((n) => n + 1));
    return () => {
      off();
    };
  }, []);
  return canInstall() && !isInstalled();
}

export function App() {
  const { me, loading, stores, storeId, setStoreId, isOwner, logout } = useSession();
  const location = useLocation();
  const [userOpen, setUserOpen] = useState(false);
  const [topMoreOpen, setTopMoreOpen] = useState(false);
  const [topMorePos, setTopMorePos] = useState({ left: 0, top: 0 });
  const [moreOpen, setMoreOpen] = useState(false);
  const installable = useInstall();
  const newVersion = useNewVersion();
  useEffect(() => {
    setMoreOpen(false);
    setUserOpen(false);
    setTopMoreOpen(false);
  }, [location.pathname]);

  if (loading) return <Loading label="Opening Retail Book…" />;
  if (!me) {
    return (
      <Routes>
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="*" element={<AuthPage mode="login" />} />
      </Routes>
    );
  }
  if (me.user.mustChangePassword) return <ForcePasswordChange />;
  const role = me.user.role;
  // The app opens on the dashboard (cashiers, who cannot see shop totals, open on billing).
  const home = role === 'cashier' ? '/billing' : '/dashboard';
  const flat = NAV.filter((i) => i.roles.includes(role));
  const topMore = flat.filter((n) => !TOP_TABS.includes(n.to));
  const tabs = flat.filter((i) => MOBILE_TABS.includes(i.to));
  const moreItems = flat.filter((i) => !MOBILE_TABS.includes(i.to));
  const activeStores = stores.filter((s) => s.active);
  const currentStore = stores.find((s) => s.id === storeId);
  const initials = me.user.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="shell">
      <header className="topbar no-print">
        <div className="brand">
          <span className="brand-name" translate="no">{me.org.name}</span>
          <span className="brand-sub">
            {currentStore?.gstin ? `GSTIN ${currentStore.gstin}` : 'No GSTIN'} · Counter {deviceId()}
          </span>
        </div>
        <nav className="topnav" aria-label="Main">
          {flat.filter((n) => TOP_TABS.includes(n.to)).map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
              {n.label}
            </NavLink>
          ))}
          {topMore.length ? (
            <div className="top-more">
              <button
                type="button"
                className={topMore.some((m) => location.pathname.startsWith(m.to)) ? 'active' : ''}
                aria-haspopup="true"
                aria-expanded={topMoreOpen}
                onClick={(e) => {
                  // Fixed position, so a tab bar that scrolls sideways on tablets never clips the menu.
                  const r = e.currentTarget.getBoundingClientRect();
                  setTopMorePos({ left: Math.min(r.left, window.innerWidth - 220), top: r.bottom + 6 });
                  setTopMoreOpen(!topMoreOpen);
                }}
              >
                More <span aria-hidden="true">▾</span>
              </button>
              {topMoreOpen ? (
                <div className="top-more-pop" style={topMorePos} onMouseLeave={() => setTopMoreOpen(false)}>
                  {topMore.map((n) => (
                    <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
                      {n.label}
                    </NavLink>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </nav>
        <div className="topbar-right">
          <SyncBadge />
          {isOwner && activeStores.length > 1 ? (
            <label className="store-pick">
              <Icon name="store" size={18} />
              <select value={storeId ?? ''} onChange={(e) => setStoreId(e.target.value)} aria-label="Working store">
                {activeStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="store-chip">
              <Icon name="store" size={18} /> {currentStore?.name}
            </span>
          )}
          <div className="user-menu">
            <button className="avatar" onClick={() => setUserOpen(!userOpen)} aria-haspopup="menu" aria-expanded={userOpen} title={`${me.user.name} · ${roleName[role]}`}>
              {initials}
            </button>
            {userOpen ? (
              <div className="user-pop" role="menu" onMouseLeave={() => setUserOpen(false)}>
                <div className="who">
                  <strong>{me.user.name}</strong>
                  <div className="muted small">{roleName[role]}</div>
                </div>
                {installable ? (
                  <button role="menuitem" onClick={() => void promptInstall()}>
                    <Icon name="install" size={18} /> Install as an app
                  </button>
                ) : null}
                <button role="menuitem" onClick={() => { setUserOpen(false); void logout(); }}>
                  <Icon name="logout" size={18} /> Log out
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <main className="content">
        {newVersion ? (
          <div className="alert alert-info update-bar no-print" role="status">
            <span>A new version of Retail Book is ready.</span>
            <button className="btn btn-primary" onClick={() => void reloadToNewVersion()}>
              Update now
            </button>
          </div>
        ) : null}
        <ErrorBoundary resetKey={location.pathname}>
          {!storeId ? <div className="alert alert-warn">No active store. Add a store in Settings to start billing.</div> : null}
          <Routes>
            <Route path="/" element={<Navigate to={home} replace />} />
            <Route path="/dashboard" element={role === 'cashier' ? <Navigate to="/billing" replace /> : <DashboardPage />} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="/bills" element={<BillsPage />} />
            <Route path="/bills/offline/:key" element={<OfflineBillPage />} />
            <Route path="/offline-bills" element={<OfflineBillsPage />} />
            <Route path="/bills/:id" element={<BillDetailPage />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/products/new" element={<NewProductPage />} />
            <Route path="/products/:id" element={<ProductDetailPage />} />
            <Route path="/labels" element={<LabelsPage />} />
            <Route path="/stock" element={<StockItemsPage />} />
            <Route path="/stock-count" element={<StockPage />} />
            <Route path="/purchases" element={<PurchasesPage />} />
            <Route path="/purchases/new" element={<NewPurchaseBillPage />} />
            <Route path="/purchases/restock" element={<NewPurchasePage />} />
            <Route path="/purchases/:id" element={<PurchaseBillPage />} />
            <Route path="/suppliers" element={<SuppliersPage />} />
            <Route path="/suppliers/:id" element={<SupplierLedgerPage />} />
            <Route path="/transfers" element={<TransfersPage />} />
            <Route path="/transfers/new" element={<NewTransferPage />} />
            <Route path="/khata" element={<KhataPage />} />
            <Route path="/customers" element={<CustomersPage />} />
            <Route path="/customers/:id" element={<CustomerDetailPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to={home} replace />} />
          </Routes>
        </ErrorBoundary>
      </main>

      <nav className="tabbar no-print" aria-label="Main">
        {tabs.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon name={n.icon} size={22} />
            <span>{n.label}</span>
          </NavLink>
        ))}
        <button className={moreOpen || moreItems.some((m) => location.pathname.startsWith(m.to)) ? 'active' : ''} onClick={() => setMoreOpen(true)} aria-haspopup="dialog">
          <Icon name="more" size={22} />
          <span>More</span>
        </button>
      </nav>

      {moreOpen ? (
        <div className="sheet-backdrop no-print" onMouseDown={(e) => e.target === e.currentTarget && setMoreOpen(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="More">
            <div className="sheet-handle" aria-hidden />
            <div className="sheet-grid">
              {moreItems.map((n) => (
                <NavLink key={n.to} to={n.to} className="sheet-item">
                  <Icon name={n.icon} size={24} />
                  <span>{n.label}</span>
                </NavLink>
              ))}
              {installable ? (
                <button className="sheet-item" onClick={() => void promptInstall()}>
                  <Icon name="install" size={24} />
                  <span>Install app</span>
                </button>
              ) : null}
              <button className="sheet-item" onClick={() => void logout()}>
                <Icon name="logout" size={24} />
                <span>Log out</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
