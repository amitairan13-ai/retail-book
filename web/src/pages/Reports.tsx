import { useState } from 'react';
import { get, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Loading, PageHead, useLoad, downloadCsv } from '../components/ui';
import { methodName, money, money0, rate, todayIst, variantLabel } from '../format';

const PRESETS = [
  { label: 'Today', from: 0, to: 0 },
  { label: 'Yesterday', from: -1, to: -1 },
  { label: 'Last 7 days', from: -6, to: 0 },
  { label: 'Last 30 days', from: -29, to: 0 },
];

function monthStart(): string {
  return todayIst().slice(0, 8) + '01';
}

export function ReportsPage() {
  const { storeId, isOwner, stores } = useSession();
  const [from, setFrom] = useState(todayIst());
  const [to, setTo] = useState(todayIst());
  const [allStores, setAllStores] = useState(false);
  const scope = isOwner && allStores ? undefined : storeId;
  const params = qs({ from, to, storeId: scope });

  const summary = useLoad(() => get(`/reports/summary${params}`), [params]);
  const gst = useLoad(() => get(`/reports/gst${params}`), [params]);
  const top = useLoad(() => get(`/reports/top-products${params}`), [params]);
  const byStore = useLoad(() => (isOwner ? get(`/reports/by-store${qs({ from, to })}`) : Promise.resolve(null)), [from, to, isOwner]);
  const slow = useLoad(() => get(`/reports/slow-stock${qs({ storeId: scope, days: 60 })}`), [scope]);
  const s = summary.data;
  const storeName = isOwner && allStores ? 'All stores' : stores.find((x) => x.id === storeId)?.name;

  const exportGst = () => {
    const g = gst.data;
    if (!g) return;
    downloadCsv(`gst-summary-${from}-to-${to}.csv`, [
      ['GST summary', storeName ?? '', `${from} to ${to}`],
      [],
      ['Rate', 'Sales taxable', 'Returns taxable', 'Net taxable', 'CGST', 'SGST'],
      ...g.byRate.map((r: any) => [rate(r.rateBp), r.salesTaxablePaise / 100, r.returnsTaxablePaise / 100, r.netTaxablePaise / 100, r.cgstPaise / 100, r.sgstPaise / 100]),
      [],
      ['HSN', 'Rate', 'Qty', 'Total value', 'Taxable', 'CGST', 'SGST'],
      ...g.byHsn.map((r: any) => [r.hsn || '(none)', rate(r.rateBp), r.qty, r.totalValuePaise / 100, r.taxablePaise / 100, r.cgstPaise / 100, r.sgstPaise / 100]),
      [],
      ['Documents', 'From', 'To', 'Count'],
      ...g.documents.map((d: any) => [d.kind === 'invoice' ? 'Invoices' : 'Credit notes', d.first ?? '', d.last ?? '', d.count]),
    ]);
  };

  return (
    <div>
      <PageHead title={`Reports · ${storeName ?? ''}`} />
      <div className="filters">
        {PRESETS.map((p) => (
          <Button key={p.label} variant="secondary" onClick={() => { setFrom(todayIst(p.from)); setTo(todayIst(p.to)); }}>
            {p.label}
          </Button>
        ))}
        <Button variant="secondary" onClick={() => { setFrom(monthStart()); setTo(todayIst()); }}>
          This month
        </Button>
        <label>
          From <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label>
          To <input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
        {isOwner ? (
          <label className="check">
            <input type="checkbox" checked={allStores} onChange={(e) => setAllStores(e.target.checked)} /> All stores
          </label>
        ) : null}
      </div>

      <Alert onRetry={summary.reload}>{summary.error}</Alert>
      {summary.loading && !s ? <Loading /> : null}
      {s ? (
        <div className="stats">
          <Stat label="Net sales" value={money0(s.netSalesPaise)} />
          <Stat label="Bills" value={String(s.bills)} />
          <Stat label="Pieces sold" value={String(s.itemsSold)} />
          <Stat label="Average bill" value={money0(s.averageBillPaise)} />
          <Stat label="Returns" value={money0(s.returnsPaise)} />
          <Stat label="Discounts given" value={money0(s.discountPaise)} />
          <Stat label="Khata to collect (all time)" value={money0(s.khataOutstandingPaise ?? 0)} />
        </div>
      ) : null}

      {s ? (
        <div className="grid2">
          <div className="card">
            <h2>Money collected</h2>
            {s.payments.length ? (
              <div className="table-wrap plain">
                <table>
                  <tbody>
                    {s.payments.map((p: any) => (
                      <tr key={p.method}>
                        <td>{methodName[p.method]}</td>
                        <td className="num">{money(p.amountPaise)}</td>
                      </tr>
                    ))}
                    {(s.khataCollected ?? []).map((p: any) => (
                      <tr key={`k-${p.method}`}>
                        <td>Khata collected · {methodName[p.method]}</td>
                        <td className="num">{money(p.amountPaise)}</td>
                      </tr>
                    ))}
                    {s.refunds.map((p: any) => (
                      <tr key={`r-${p.method}`}>
                        <td className="muted">Refund · {methodName[p.method]}</td>
                        <td className="num warn-text">−{money(p.amountPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>No sales in these dates.</Empty>
            )}
          </div>
          <div className="card">
            <h2>Day by day</h2>
            <div className="table-wrap tall">
              <table>
                <thead>
                  <tr>
                    <th>Day</th>
                    <th className="num">Bills</th>
                    <th className="num">Sales</th>
                    <th className="num">Returns</th>
                    <th className="num">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {s.daily.map((d: any) => (
                    <tr key={d.day}>
                      <td>{d.day}</td>
                      <td className="num">{d.bills}</td>
                      <td className="num">{money0(d.salesPaise)}</td>
                      <td className="num">{d.returnsPaise ? money0(d.returnsPaise) : '–'}</td>
                      <td className="num">{money0(d.netPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {isOwner && byStore.data ? (
        <div className="card">
          <h2>Stores compared</h2>
          <div className="table-wrap plain">
            <table>
              <thead>
                <tr>
                  <th>Store</th>
                  <th className="num">Bills</th>
                  <th className="num">Sales</th>
                  <th className="num">Returns</th>
                  <th className="num">Net sales</th>
                </tr>
              </thead>
              <tbody>
                {byStore.data.stores.map((r: any) => (
                  <tr key={r.storeId}>
                    <td>
                      {r.code} · {r.name}
                    </td>
                    <td className="num">{r.bills}</td>
                    <td className="num">{money0(r.salesPaise)}</td>
                    <td className="num">{money0(r.returnsPaise)}</td>
                    <td className="num">{money0(r.netSalesPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="card">
        <div className="card-head">
          <h2>GST summary</h2>
          <Button variant="secondary" disabled={!gst.data} onClick={exportGst}>
            Download for your CA (CSV)
          </Button>
        </div>
        <Alert onRetry={gst.reload}>{gst.error}</Alert>
        {gst.data ? (
          gst.data.byRate.length ? (
            <>
              <div className="table-wrap plain">
                <table>
                  <thead>
                    <tr>
                      <th>Rate</th>
                      <th className="num">Net taxable value</th>
                      <th className="num">CGST</th>
                      <th className="num">SGST</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gst.data.byRate.map((r: any) => (
                      <tr key={r.rateBp}>
                        <td>{rate(r.rateBp)}</td>
                        <td className="num">{money(r.netTaxablePaise)}</td>
                        <td className="num">{money(r.cgstPaise)}</td>
                        <td className="num">{money(r.sgstPaise)}</td>
                      </tr>
                    ))}
                    <tr className="total-row">
                      <td>Total</td>
                      <td className="num">{money(gst.data.totals.taxablePaise)}</td>
                      <td className="num">{money(gst.data.totals.cgstPaise)}</td>
                      <td className="num">{money(gst.data.totals.sgstPaise)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="muted small">Returns (credit notes) are already subtracted. The CSV also has the HSN-wise summary and invoice number ranges for GSTR-1.</p>
            </>
          ) : (
            <Empty>No taxable sales in these dates.</Empty>
          )
        ) : null}
      </div>

      <div className="grid2">
        <div className="card">
          <h2>Best sellers</h2>
          {top.data?.products.length ? (
            <div className="table-wrap plain">
              <table>
                <tbody>
                  {top.data.products.map((p: any) => (
                    <tr key={p.variantId}>
                      <td>
                        {p.productName} <span className="muted">{variantLabel(p)}</span>
                      </td>
                      <td className="num">{p.qtySold} pcs</td>
                      <td className="num">{money0(p.revenuePaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>No sales yet.</Empty>
          )}
        </div>
        <div className="card">
          <h2>Not sold in 60 days</h2>
          {slow.data?.items.length ? (
            <div className="table-wrap plain">
              <table>
                <tbody>
                  {slow.data.items.slice(0, 30).map((p: any) => (
                    <tr key={p.variantId}>
                      <td>
                        {p.productName} <span className="muted">{variantLabel(p)}</span>
                      </td>
                      <td className="num">{p.qty} pcs</td>
                      <td className="num">{money0(p.stockValueAtCostPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>Nothing is sitting unsold. </Empty>
          )}
          <p className="muted small">Value shown at cost price. Consider a discount or moving these to another store.</p>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat card">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}
