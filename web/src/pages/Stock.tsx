import { useState } from 'react';
import { get, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Field, Loading, Modal, PageHead, Pager, useAction, useDebounced, useLoad, downloadCsv } from '../components/ui';
import { dateTime, money, variantLabel } from '../format';

const KIND: Record<string, string> = {
  purchase: 'Purchase',
  sale: 'Sale',
  return: 'Customer return',
  transfer_out: 'Sent to store',
  transfer_in: 'Received from store',
  transfer_cancel: 'Transfer cancelled',
  adjustment: 'Stock-take',
};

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

  const exportCsv = async () => {
    const all = await get(`/stock${qs({ storeId, q: dq, lowOnly, page: 1, pageSize: 200 })}`);
    downloadCsv(`stock-${storeName ?? 'store'}.csv`, [
      ['Product', 'Size', 'Colour', 'SKU', 'Barcode', 'Qty', 'Reorder at', 'Price'],
      ...all.items.map((i: any) => [i.productName, i.size, i.colour, i.sku, i.barcode, i.qty, i.reorderLevel, (i.pricePaise / 100).toFixed(2)]),
    ]);
  };

  return (
    <div>
      <PageHead title={`Stock · ${storeName ?? ''}`}>
        <Button variant="secondary" onClick={() => void exportCsv()}>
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
                    <td className={`num ${i.qty <= i.reorderLevel ? 'warn-text' : ''}`}>{i.qty}</td>
                    <td className="num">{i.reorderLevel}</td>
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
  const [counted, setCounted] = useState(String(Math.max(0, item.qty)));
  const [reason, setReason] = useState('Stock count');
  const { busy, error, run } = useAction();
  return (
    <Modal title={`Count: ${item.productName} ${variantLabel(item)}`} onClose={onClose}>
      <p>
        The system shows <strong>{item.qty}</strong>. Enter what is actually on the shelf.
      </p>
      <Field label="Counted quantity" inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ''))} />
      <Field label="Reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} hint="e.g. Stock count, Damaged, Lost" />
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button busy={busy} disabled={counted === ''} onClick={() => void run(async () => { await post('/stock/adjust', { storeId, variantId: item.variantId, countedQty: Number(counted), reason }); onDone(); })}>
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
                  <td className={`num ${m.qtyChange < 0 ? 'warn-text' : ''}`}>{m.qtyChange > 0 ? `+${m.qtyChange}` : m.qtyChange}</td>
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
