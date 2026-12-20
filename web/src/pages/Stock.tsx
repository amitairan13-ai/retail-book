import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Field, Loading, Modal, PageHead, Pager, useAction, useDebounced, useLoad, downloadCsv } from '../components/ui';
import { bpToPct, dateTime, metresToCm, money, qtyNumber, qtyText, rate, variantLabel } from '../format';

const KIND: Record<string, string> = {
  purchase: 'Purchase',
  sale: 'Sale',
  return: 'Customer return',
  transfer_out: 'Sent to store',
  transfer_in: 'Received from store',
  transfer_cancel: 'Transfer cancelled',
  adjustment: 'Stock-take',
};

type StockFilter = 'all' | 'low' | 'noprice';

/** Low: 2 pieces or less, 5 metres or less, or nothing left (stock in centimetres for metres). */
const isLow = (qty: number, unit: string) => qty <= (unit === 'm' ? 500 : 2);

/** Margin on the selling price before GST (incl shops) over the purchase rate. */
function marginPct(costPaise: number, pricePaise: number, gstRateBp: number, taxMode: 'incl' | 'excl'): string {
  if (!(pricePaise > 0) || !(costPaise > 0)) return '–';
  const net = taxMode === 'incl' ? (pricePaise * 10_000) / (10_000 + gstRateBp) : pricePaise;
  return `${(((net - costPaise) / costPaise) * 100).toFixed(1)}%`;
}

/** Stock (spec 6.7): every item line with stock, cost, selling price, margin and stock value. */
export function StockItemsPage() {
  const { storeId, stores, me, canManage } = useSession();
  const [params, setParams] = useSearchParams();
  const filter = (['all', 'low', 'noprice'].includes(params.get('filter') ?? '') ? params.get('filter') : 'all') as StockFilter;
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [counting, setCounting] = useState<any | null>(null);
  const dq = useDebounced(q, 300);
  const taxMode = me?.org.taxMode === 'excl' ? 'excl' : 'incl';
  const { data, error, loading, reload } = useLoad(() => get(`/stock/items${qs({ storeId, q: dq, filter, page, pageSize: 50 })}`), [storeId, dq, filter, page]);
  const storeName = stores.find((x) => x.id === storeId)?.name;
  const setFilter = (f: StockFilter) => {
    setParams(f === 'all' ? {} : { filter: f });
    setPage(1);
  };

  return (
    <div>
      <PageHead title="Stock">
        <Link className="btn btn-secondary" to="/labels">
          Print labels
        </Link>
        {canManage ? (
          <Link className="btn btn-primary" to="/purchases/new">
            + New purchase
          </Link>
        ) : null}
      </PageHead>
      <div className="filters">
        <input aria-label="Search stock" placeholder="Search name, size / colour, barcode or HSN" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <div className="seg" role="group" aria-label="Show">
          {(
            [
              ['all', 'All'],
              ['low', 'Low stock'],
              ['noprice', 'Price not set'],
            ] as const
          ).map(([f, label]) => (
            <button key={f} type="button" className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}
            </button>
          ))}
        </div>
        <span className="muted small">{storeName}</span>
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.items.length === 0 ? (
        <Empty>{filter === 'low' ? 'Nothing is running low.' : filter === 'noprice' ? 'Every item has a selling price.' : 'No items yet. Enter a supplier bill under Purchase.'}</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table className="stock-table">
              <thead>
                <tr>
                  <th>Barcode</th>
                  <th>Item</th>
                  <th>HSN</th>
                  <th className="num">GST</th>
                  <th className="num">In stock</th>
                  <th className="num">Purchase rate</th>
                  <th className="num">Selling rate</th>
                  <th className="num">Max disc</th>
                  <th className="num">Margin</th>
                  <th className="num">Stock value</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((i: any) => (
                  <tr key={i.variantId}>
                    <td className="mono small">{i.barcode}</td>
                    <td>
                      <div>{i.productName}</div>
                      <div className="muted small">{[variantLabel(i), i.unit === 'm' ? 'metre' : 'piece', i.supplierName].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="small">{i.hsn || '–'}</td>
                    <td className="num">{rate(i.gstRateBp)}</td>
                    <td className="num">{i.qty <= 0 || isLow(i.qty, i.unit) ? <span className="chip chip-warn">{qtyText(i.qty, i.unit)}</span> : qtyText(i.qty, i.unit)}</td>
                    <td className="num">
                      {i.costPaise > 0 ? money(i.costPaise) : '–'}
                      {i.unit === 'm' && i.costPaise > 0 ? '/m' : ''}
                    </td>
                    <td className="num">
                      {i.pricePaise > 0 ? (
                        <>
                          {money(i.pricePaise)}
                          {i.unit === 'm' ? '/m' : ''}
                        </>
                      ) : (
                        <span className="chip chip-warn">not set</span>
                      )}
                    </td>
                    <td className="num">{i.maxDiscountBp ? `${bpToPct(i.maxDiscountBp)}%` : '–'}</td>
                    <td className="num">{marginPct(i.costPaise, i.pricePaise, i.gstRateBp, taxMode)}</td>
                    <td className="num">{money(i.valuePaise)}</td>
                    <td className="actions">
                      <Link className="link" to={`/products/${i.productId}`}>
                        Edit
                      </Link>
                      {canManage ? (
                        <button className="link" onClick={() => setCounting(i)}>
                          Adjust
                        </button>
                      ) : null}
                      <Link className="link" to={`/labels?product=${i.productId}`}>
                        Labels
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={4}>Total ({data.total} items)</th>
                  <th className="num">{[data.totals.pcs ? `${data.totals.pcs} pc` : '', data.totals.cm ? qtyText(data.totals.cm, 'm') : ''].filter(Boolean).join(' + ') || '0'}</th>
                  <th colSpan={4} className="num muted small">
                    Selling (MRP) value {money(data.totals.priceValuePaise)}
                  </th>
                  <th className="num">{money(data.totals.valuePaise)}</th>
                  <th />
                </tr>
              </tfoot>
            </table>
          </div>
          <Pager page={page} pageSize={50} total={data.total} onPage={setPage} />
        </>
      ) : null}
      {counting ? (
        <CountModal item={counting} storeId={storeId} onClose={() => setCounting(null)} onDone={() => { setCounting(null); void reload(); }} />
      ) : null}
    </div>
  );
}

export function StockPage() {
  const { storeId, stores } = useSession();
  const [q, setQ] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [counting, setCounting] = useState<any | null>(null);
  const [history, setHistory] = useState<any | null>(null);
  const dq = useDebounced(q, 300);
  const { data, error, loading, reload } = useLoad(() => get(`/stock${qs({ storeId, q: dq, lowOnly, page, pageSize: 50 })}`), [storeId, dq, lowOnly, page]);
  const storeName = stores.find((s) => s.id === storeId)?.name;

  const exporting = useAction();
  const exportCsv = () =>
    void exporting.run(async () => {
      // Every page, not just the first 200 rows.
      const items: any[] = [];
      for (let p = 1; p <= 500; p++) {
        const r = await get(`/stock${qs({ storeId, q: dq, lowOnly, page: p, pageSize: 200 })}`);
        items.push(...r.items);
        if (items.length >= r.total || r.items.length === 0) break;
      }
      downloadCsv(`stock-${storeName ?? 'store'}.csv`, [
        ['Product', 'Size', 'Colour', 'SKU', 'Barcode', 'Unit', 'Qty', 'Reorder at', 'Price'],
        ...items.map((i: any) => [i.productName, i.size, i.colour, i.sku, i.barcode, i.unit === 'm' ? 'metre' : 'piece', qtyNumber(i.qty, i.unit), qtyNumber(i.reorderLevel, i.unit), (i.pricePaise / 100).toFixed(2)]),
      ]);
    });

  return (
    <div>
      <PageHead title={`Stock count · ${storeName ?? ''}`}>
        <Button variant="secondary" busy={exporting.busy} onClick={exportCsv}>
          Download CSV
        </Button>
      </PageHead>
      <div className="filters">
        <input aria-label="Search stock" placeholder="Search name, SKU, barcode" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <label className="check">
          <input type="checkbox" checked={lowOnly} onChange={(e) => { setLowOnly(e.target.checked); setPage(1); }} /> Low stock only
        </label>
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      <Alert>{exporting.error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.items.length === 0 ? (
        <Empty>{lowOnly ? 'Nothing is running low. ' : 'No stock found.'}</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>SKU</th>
                  <th className="num">In stock</th>
                  <th className="num">Reorder at</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((i: any) => (
                  <tr key={i.variantId}>
                    <td>
                      {i.productName} <span className="muted">{variantLabel(i)}</span>
                    </td>
                    <td>{i.sku}</td>
                    <td className={`num ${i.qty <= i.reorderLevel ? 'warn-text' : ''}`}>{qtyText(i.qty, i.unit)}</td>
                    <td className="num">{qtyText(i.reorderLevel, i.unit)}</td>
                    <td className="actions">
                      <button className="link" onClick={() => setCounting(i)}>
                        Count
                      </button>
                      <button className="link" onClick={() => setHistory(i)}>
                        History
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={50} total={data.total} onPage={setPage} />
        </>
      ) : null}
      {counting ? <CountModal item={counting} storeId={storeId} onClose={() => setCounting(null)} onDone={() => { setCounting(null); void reload(); }} /> : null}
      {history ? <HistoryModal item={history} storeId={storeId} onClose={() => setHistory(null)} /> : null}
    </div>
  );
}

function CountModal({ item, storeId, onClose, onDone }: { item: any; storeId: string | null; onClose: () => void; onDone: () => void }) {
  const metre = item.unit === 'm';
  const [counted, setCounted] = useState(metre ? qtyNumber(Math.max(0, item.qty), 'm') : String(Math.max(0, item.qty)));
  // Metres are stored in centimetres (2.75 m = 275).
  const countedQty = metre ? (/^0*(\.0*)?$/.test(counted.trim()) && counted.trim() !== '' ? 0 : metresToCm(counted)) : counted === '' ? null : Number(counted);
  const [reason, setReason] = useState('Stock count');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Count: ${item.productName} ${variantLabel(item)}`} onClose={onClose}>
      <p>
        The system shows <strong>{qtyText(item.qty, item.unit)}</strong>. Enter what is actually on the shelf.
      </p>
      <Field
        label={metre ? 'Counted metres' : 'Counted quantity'}
        inputMode={metre ? 'decimal' : 'numeric'}
        value={counted}
        onChange={(e) => setCounted(metre ? e.target.value : e.target.value.replace(/\D/g, ''))}
        error={counted !== '' && countedQty === null ? 'Enter metres like 42 or 42.5' : null}
      />
      <Field label="Reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} hint="e.g. Stock count, Damaged, Lost" />
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button busy={busy} disabled={countedQty === null} onClick={() => void run(async () => { await post('/stock/adjust', { storeId, variantId: item.variantId, countedQty, reason }); onDone(); })}>
          Save count
        </Button>
      </div>
    </Modal>
  );
}

function HistoryModal({ item, storeId, onClose }: { item: any; storeId: string | null; onClose: () => void }) {
  const { data, error, loading } = useLoad(() => get(`/stock/movements${qs({ variantId: item.variantId, storeId })}`), [item.variantId, storeId]);
  return (
    <Modal title={`History: ${item.productName} ${variantLabel(item)}`} onClose={onClose}>
      {loading ? <Loading /> : null}
      <Alert>{error}</Alert>
      {data ? (
        data.movements.length ? (
          <table>
            <tbody>
              {data.movements.map((m: any) => (
                <tr key={m.id}>
                  <td className="small">{dateTime(m.createdAt)}</td>
                  <td>
                    {KIND[m.kind] ?? m.kind}
                    {m.note ? <div className="muted small">{m.note}</div> : null}
                  </td>
                  <td className={`num ${m.qtyChange < 0 ? 'warn-text' : ''}`}>{m.qtyChange > 0 ? '+' : ''}{qtyText(m.qtyChange, item.unit)}</td>
                  <td className="small muted">{m.userName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>No changes yet.</Empty>
        )
      ) : null}
      <p className="muted small">Price now: {money(item.pricePaise)}</p>
    </Modal>
  );
}
