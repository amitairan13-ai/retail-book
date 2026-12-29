import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, qs } from '../api';
import { useSession } from '../session';
import { Alert, Loading, useLoad } from '../components/ui';
import { dateTime, methodName, money, money0, qtyText, todayIst } from '../format';

type Period = 'today' | 'yesterday' | '7d' | 'month' | 'lastmonth' | 'fy';
const PERIODS: { id: Period; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 days' },
  { id: 'month', label: 'This month' },
  { id: 'lastmonth', label: 'Last month' },
  { id: 'fy', label: 'This financial year' },
];

/** From/to IST days for a period. The financial year runs April to March. */
export function periodRange(p: Period, today = todayIst()): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  switch (p) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 1);
      const s = d.toISOString().slice(0, 10);
      return { from: s, to: s };
    }
    case '7d': {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 6);
      return { from: d.toISOString().slice(0, 10), to: today };
    }
    case 'month':
      return { from: `${y}-${pad(m)}-01`, to: today };
    case 'lastmonth': {
      const ly = m === 1 ? y - 1 : y;
      const lm = m === 1 ? 12 : m - 1;
      return { from: `${ly}-${pad(lm)}-01`, to: `${ly}-${pad(lm)}-${pad(lastDay(ly, lm))}` };
    }
    case 'fy': {
      const start = m >= 4 ? y : y - 1;
      return { from: `${start}-04-01`, to: today };
    }
  }
}

const MODULES = [
  { to: '/billing', title: 'Billing', text: 'Scan barcodes, take cash, UPI, card or udhaar, print the GST bill.' },
  { to: '/purchases/new', title: 'Purchase', text: "Enter a supplier's bill, add to stock, set prices, print labels." },
  { to: '/stock', title: 'Stock', text: 'Every item with stock, cost, selling price, margin and stock value.' },
  { to: '/suppliers', title: 'Suppliers', text: 'Supplier ledger with GST rate, what you owe and payments.' },
  { to: '/khata', title: 'Khata', text: 'Udhaar to collect, payments received, WhatsApp reminders.' },
  { to: '/bills', title: 'Sales register', text: 'Every bill: search, view, reprint, send on WhatsApp.' },
  { to: '/settings', title: 'Settings', text: 'Shop details, GST mode, next bill number, terms, backup.' },
];

export function DashboardPage() {
  const { storeId, me } = useSession();
  const [period, setPeriod] = useState<Period>('today');
  const range = periodRange(period);
  const { data, error, loading, reload } = useLoad(() => get(`/reports/dashboard${qs({ storeId, ...range })}`), [storeId, range.from, range.to]);
  const d = data as any;

  return (
    <div className="dash">
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <div className="muted small" translate="no">{me?.org.name}</div>
        </div>
        <div className="page-actions">
          <label className="sr-only" htmlFor="dash-period">
            Period
          </label>
          <select id="dash-period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
            {PERIODS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <Link className="btn btn-primary" to="/billing">
            + New bill
          </Link>
          <Link className="btn btn-secondary" to="/purchases/new">
            + New purchase
          </Link>
        </div>
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !d ? <Loading /> : null}
      {d ? (
        <>
          <div className="kpis">
            <div className="kpi">
              <span>Sales</span>
              <strong>{money0(d.sales.totalPaise)}</strong>
              <small>
                {d.sales.bills} bills · avg {money0(d.sales.averagePaise)} · discount {money0(d.sales.discountPaise)}
              </small>
            </div>
            <div className="kpi">
              <span>Profit (approx.)</span>
              <strong className={d.profit.paise < 0 ? 'neg' : ''}>{money0(d.profit.paise)}</strong>
              <small>sales − GST − purchase cost of items sold</small>
            </div>
            <div className="kpi">
              <span>GST on sales</span>
              <strong>{money0(d.gstPaise)}</strong>
              <small>to pay to the government</small>
            </div>
            <Link className="kpi kpi-link" to="/khata">
              <span>Udhaar to collect</span>
              <strong className={d.udhaar.paise > 0 ? 'warn' : ''}>{money0(d.udhaar.paise)}</strong>
              <small>{d.udhaar.customers} customers</small>
            </Link>
            <Link className="kpi kpi-link" to="/suppliers">
              <span>To pay suppliers</span>
              <strong>{money0(d.suppliersDue.paise)}</strong>
              <small>{d.suppliersDue.suppliers} suppliers</small>
            </Link>
            <Link className="kpi kpi-link" to="/stock">
              <span>Stock value at cost</span>
              <strong>{money0(d.stock.valuePaise)}</strong>
              <small>
                {d.stock.items} items · {d.stock.low} low
              </small>
            </Link>
          </div>

          <div className="dash-grid">
            <div className="card">
              <h2>Sales by {d.series.by}</h2>
              <BarChart points={d.series.points} />
            </div>
            <div className="card">
              <h2>Payment received by mode</h2>
              <PayModes payments={d.payments} />
            </div>
            <div className="card">
              <h2>Top 5 selling items</h2>
              {d.top.length === 0 ? (
                <p className="muted">No sales in this period.</p>
              ) : (
                <div className="table-wrap plain">
                  <table className="compact">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th className="num">Qty</th>
                        <th className="num">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.top.map((t: any, i: number) => (
                        <tr key={i}>
                          <td>
                            {t.name} <span className="muted small">{t.variant}</span>
                          </td>
                          <td className="num">{qtyText(t.qty, t.unit)}</td>
                          <td className="num">{money(t.amountPaise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="card">
              <h2>
                Low stock <Link className="small" to="/stock?filter=low">see all</Link>
              </h2>
              {d.lowStock.length === 0 ? (
                <p className="muted">Nothing is running low.</p>
              ) : (
                <div className="table-wrap plain">
                  <table className="compact">
                    <thead>
                      <tr>
                        <th>Item</th>
                        <th>Code</th>
                        <th className="num">Left</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.lowStock.map((l: any) => (
                        <tr key={l.variantId}>
                          <td>
                            {l.name} <span className="muted small">{l.variant}</span>
                          </td>
                          <td className="small">{l.barcode}</td>
                          <td className="num">
                            <span className="chip chip-warn">{qtyText(l.qty, l.unit)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="card dash-wide">
              <h2>
                Recent bills <Link className="small" to="/bills">sales register</Link>
              </h2>
              {d.recent.length === 0 ? (
                <p className="muted">No bills in this period.</p>
              ) : (
                <div className="table-wrap plain">
                  <table className="compact">
                    <thead>
                      <tr>
                        <th>Bill no.</th>
                        <th>Date</th>
                        <th>Customer</th>
                        <th>Mode</th>
                        <th className="num">Bill amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.recent.map((b: any) => (
                        <tr key={b.id}>
                          <td>
                            <Link to={`/bills/${b.id}`}>{b.invoiceNo}</Link>
                          </td>
                          <td>{dateTime(b.createdAt)}</td>
                          <td>{b.customerName || b.customerMobile || <span className="muted">Walk-in</span>}</td>
                          <td>
                            <ModeChips modes={b.payModes} />
                          </td>
                          <td className="num">{money(b.totalPaise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}

      <h2 className="dash-modules-title">Modules</h2>
      <div className="modules">
        {MODULES.map((m) => (
          <Link key={m.to} to={m.to} className="module">
            <strong>{m.title}</strong>
            <span className="muted small">{m.text}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

export function ModeChips({ modes }: { modes: string[] }) {
  if (!modes?.length) return <span className="muted">–</span>;
  return (
    <>
      {modes.map((m) => (
        <span key={m} className={`chip ${m === 'udhaar' ? 'chip-warn' : ''}`}>
          {m === 'udhaar' ? 'Udhaar' : methodName[m] ?? m}
        </span>
      ))}
    </>
  );
}

function BarChart({ points }: { points: { key: string; label: string; totalPaise: number; bills: number }[] }) {
  const max = Math.max(1, ...points.map((p) => p.totalPaise));
  if (points.every((p) => p.totalPaise === 0)) return <p className="muted">No sales in this period.</p>;
  // Show every label for short ranges, fewer for long ones so they never overlap.
  const every = points.length <= 12 ? 1 : Math.ceil(points.length / 10);
  return (
    <div className="bars" role="img" aria-label="Sales chart">
      {points.map((p, i) => (
        <div key={p.key} className="bar-col" title={`${p.label}: ${money(p.totalPaise)} · ${p.bills} bills`}>
          <div className="bar-track">
            <div className="bar" style={{ height: `${Math.max(p.totalPaise > 0 ? 2 : 0, (p.totalPaise / max) * 100)}%` }} />
          </div>
          <span className="bar-label">{i % every === 0 ? p.label : ''}</span>
        </div>
      ))}
    </div>
  );
}

function PayModes({ payments }: { payments: { method: string; amountPaise: number }[] }) {
  const shown = payments.filter((p) => p.method !== 'store_credit' || p.amountPaise > 0);
  const total = shown.reduce((a, p) => a + p.amountPaise, 0);
  return (
    <div className="paymodes">
      {shown.map((p) => (
        <div key={p.method} className="paymode">
          <div className="paymode-row">
            <span>{p.method === 'udhaar' ? 'Udhaar' : methodName[p.method]}</span>
            <strong>{money0(p.amountPaise)}</strong>
          </div>
          <div className="meter">
            <div className={`meter-fill ${p.method === 'udhaar' ? 'warn' : ''}`} style={{ width: `${total ? (p.amountPaise / total) * 100 : 0}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
