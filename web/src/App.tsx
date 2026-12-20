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
import { StockPage } from './pages/Stock';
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

type Role = 'owner' | 'manager' | 'cashier';
const ALL: Role[] = ['owner', 'manager', 'cashier'];
const MGR: Role[] = ['owner', 'manager'];
const NAV: { group: string; items: { to: string; label: string; icon: string; roles: Role[] }[] }[] = [
  {
    group: 'Sell',
    items: [
      { to: '/billing', label: 'Billing', icon: 'billing', roles: ALL },
      { to: '/bills', label: 'Bills', icon: 'bills', roles: ALL },
      { to: '/khata', label: 'Khata (udhaar)', icon: 'bills', roles: ALL },
      { to: '/customers', label: 'Customers', icon: 'customers', roles: ALL },
    ],
  },
  {
    group: 'Stock',
    items: [
      { to: '/products', label: 'Products', icon: 'products', roles: ALL },
      { to: '/stock', label: 'Stock', icon: 'stock', roles: MGR },
      { to: '/purchases', label: 'Purchases', icon: 'purchases', roles: MGR },
      { to: '/suppliers', label: 'Suppliers', icon: 'customers', roles: MGR },
      { to: '/transfers', label: 'Transfers', icon: 'transfers', roles: MGR },
    ],
  },
  {
    group: 'Business',
    items: [
      { to: '/reports', label: 'Reports', icon: 'reports', roles: MGR },
      { to: '/settings', label: 'Settings', icon: 'settings', roles: ALL },
    ],
  },
];
const MOBILE_TABS = ['/billing', '/bills', '/products', '/customers'];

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
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('rb.nav') === 'rail');
  const [moreOpen, setMoreOpen] = useState(false);
  const installable = useInstall();
  const newVersion = useNewVersion();
  useEffect(() => setMoreOpen(false), [location.pathname]);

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
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => i.roles.includes(role)) })).filter((g) => g.items.length);
  const flat = groups.flatMap((g) => g.items);
  const tabs = flat.filter((i) => MOBILE_TABS.includes(i.to));
  const moreItems = flat.filter((i) => !MOBILE_TABS.includes(i.to));
  const activeStores = stores.filter((s) => s.active);
  const toggleRail = () => {
    localStorage.setItem('rb.nav', collapsed ? 'full' : 'rail');
    setCollapsed(!collapsed);
  };
  const initials = me.user.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className={`shell ${collapsed ? 'rail' : ''}`}>
      <header className="topbar no-print">
        <div className="brand">
          <img src="/icon.svg" alt="" width={30} height={30} />
          <span className="brand-name">{me.org.name}</span>
        </div>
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
              <Icon name="store" size={18} /> {stores.find((s) => s.id === storeId)?.name}
            </span>
          )}
          <div className="user-chip" title={`${me.user.name} · ${roleName[role]}`}>
            <span className="avatar" aria-hidden>
              {initials}
            </span>
            <span className="user-text">
              <strong>{me.user.name}</strong>
              <span>{roleName[role]}</span>
            </span>
          </div>
        </div>
      </header>

      <nav className="sidenav no-print" aria-label="Main">
        {groups.map((g) => (
          <div className="nav-group" key={g.group}>
            <div className="nav-group-title">{g.group}</div>
            {g.items.map((n) => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')} title={n.label}>
                <Icon name={n.icon} />
                <span className="nav-label">{n.label}</span>
              </NavLink>
            ))}
          </div>
        ))}
        <div className="nav-bottom">
          {installable ? (
            <button className="nav-btn" onClick={() => void promptInstall()} title="Install as an app">
              <Icon name="install" />
              <span className="nav-label">Install app</span>
            </button>
          ) : null}
          <button className="nav-btn" onClick={() => void logout()} title="Log out">
            <Icon name="logout" />
            <span className="nav-label">Log out</span>
          </button>
          <button className="nav-btn collapse-btn" onClick={toggleRail} title={collapsed ? 'Show labels' : 'Hide labels'} aria-label={collapsed ? 'Show menu labels' : 'Hide menu labels'}>
            <Icon name="chevron" className={collapsed ? 'flip' : ''} />
            <span className="nav-label">Collapse menu</span>
          </button>
        </div>
      </nav>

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
            <Route path="/" element={<Navigate to="/billing" replace />} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="/bills" element={<BillsPage />} />
            <Route path="/bills/offline/:key" element={<OfflineBillPage />} />
            <Route path="/offline-bills" element={<OfflineBillsPage />} />
            <Route path="/bills/:id" element={<BillDetailPage />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/products/new" element={<NewProductPage />} />
            <Route path="/products/:id" element={<ProductDetailPage />} />
            <Route path="/labels" element={<LabelsPage />} />
            <Route path="/stock" element={<StockPage />} />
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
            <Route path="*" element={<Navigate to="/billing" replace />} />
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
