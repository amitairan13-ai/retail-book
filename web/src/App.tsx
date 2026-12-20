import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useSession } from './session';
import { ErrorBoundary, Loading } from './components/ui';
import { roleName } from './format';
import { AuthPage } from './pages/Auth';
import { BillingPage } from './pages/Billing';
import { BillsPage, BillDetailPage } from './pages/Bills';
import { ProductsPage, ProductDetailPage, NewProductPage } from './pages/Products';
import { StockPage } from './pages/Stock';
import { PurchasesPage, NewPurchasePage } from './pages/Purchases';
import { TransfersPage, NewTransferPage } from './pages/Transfers';
import { CustomersPage, CustomerDetailPage } from './pages/Customers';
import { ReportsPage } from './pages/Reports';
import { SettingsPage } from './pages/Settings';
import { LabelsPage } from './pages/Labels';

const NAV = [
  { to: '/billing', label: 'Billing', roles: ['owner', 'manager', 'cashier'] },
  { to: '/bills', label: 'Bills', roles: ['owner', 'manager', 'cashier'] },
  { to: '/products', label: 'Products', roles: ['owner', 'manager', 'cashier'] },
  { to: '/stock', label: 'Stock', roles: ['owner', 'manager'] },
  { to: '/purchases', label: 'Purchases', roles: ['owner', 'manager'] },
  { to: '/transfers', label: 'Transfers', roles: ['owner', 'manager'] },
  { to: '/customers', label: 'Customers', roles: ['owner', 'manager', 'cashier'] },
  { to: '/reports', label: 'Reports', roles: ['owner', 'manager'] },
  { to: '/settings', label: 'Settings', roles: ['owner', 'manager', 'cashier'] },
];

export function App() {
  const { me, loading, stores, storeId, setStoreId, isOwner, logout } = useSession();
  const location = useLocation();
  if (loading) return <Loading label="Opening Retail Book…" />;
  if (!me) {
    return (
      <Routes>
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="*" element={<AuthPage mode="login" />} />
      </Routes>
    );
  }
  const nav = NAV.filter((n) => n.roles.includes(me.user.role));
  const activeStores = stores.filter((s) => s.active);
  return (
    <div className="shell">
      <header className="topbar no-print">
        <div className="brand">
          <img src="/icon.svg" alt="" width={28} height={28} />
          <span>{me.org.name}</span>
        </div>
        <div className="topbar-right">
          {isOwner && activeStores.length > 1 ? (
            <label className="store-pick">
              <span className="sr-only">Store</span>
              <select value={storeId ?? ''} onChange={(e) => setStoreId(e.target.value)} aria-label="Working store">
                {activeStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="store-name">{stores.find((s) => s.id === storeId)?.name}</span>
          )}
          <span className="who" title={roleName[me.user.role]}>
            {me.user.name}
          </span>
          <button className="link" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>
      <nav className="sidenav no-print" aria-label="Main">
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'active' : '')}>
            {n.label}
          </NavLink>
        ))}
      </nav>
      <main className="content">
        <ErrorBoundary resetKey={location.pathname}>
          {!storeId ? (
            <div className="alert alert-warn">No active store. Add a store in Settings to start billing.</div>
          ) : null}
          <Routes>
            <Route path="/" element={<Navigate to="/billing" replace />} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="/bills" element={<BillsPage />} />
            <Route path="/bills/:id" element={<BillDetailPage />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/products/new" element={<NewProductPage />} />
            <Route path="/products/:id" element={<ProductDetailPage />} />
            <Route path="/labels" element={<LabelsPage />} />
            <Route path="/stock" element={<StockPage />} />
            <Route path="/purchases" element={<PurchasesPage />} />
            <Route path="/purchases/new" element={<NewPurchasePage />} />
            <Route path="/transfers" element={<TransfersPage />} />
            <Route path="/transfers/new" element={<NewTransferPage />} />
            <Route path="/customers" element={<CustomersPage />} />
            <Route path="/customers/:id" element={<CustomerDetailPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/billing" replace />} />
          </Routes>
        </ErrorBoundary>
      </main>
    </div>
  );
}
