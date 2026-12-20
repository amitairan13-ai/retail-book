import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Loading, PageHead, Pager, Select, useAction, useLoad } from '../components/ui';
import { ItemPicker } from '../components/ItemPicker';
import { dateTime, variantLabel } from '../format';

const STATUS: Record<string, string> = { in_transit: 'On the way', received: 'Received', cancelled: 'Cancelled' };

export function TransfersPage() {
  const { me, stores } = useSession();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useLoad(() => get(`/transfers${qs({ status, page, pageSize: 50 })}`), [status, page]);
  const act = useAction();
  const mine = me?.user.role === 'owner' ? null : me?.user.storeId;
  const close = (id: string, action: 'receive' | 'cancel') =>
    void act.run(async () => {
      if (action === 'cancel' && !window.confirm('Cancel this transfer? Stock goes back to the sending store.')) return;
      await post(`/transfers/${id}/${action}`);
      await reload();
    });

  return (
    <div>
      <PageHead title="Transfers between stores">
        {stores.filter((s) => s.active).length > 1 ? (
          <Link className="btn btn-primary" to="/transfers/new">
            Send stock
          </Link>
        ) : null}
      </PageHead>
      <div className="filters">
        <select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All</option>
          <option value="in_transit">On the way</option>
          <option value="received">Received</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>
      <Alert onRetry={reload}>{error ?? act.error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.transfers.length === 0 ? (
        <Empty>No transfers yet. You need two or more stores to move stock between them.</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Sent</th>
                  <th>From</th>
                  <th>To</th>
                  <th className="num">Pieces</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.transfers.map((t: any) => (
                  <tr key={t.id}>
                    <td>
                      {dateTime(t.createdAt)}
                      <div className="muted small">by {t.createdBy}</div>
                    </td>
                    <td>{t.fromStoreName}</td>
                    <td>{t.toStoreName}</td>
                    <td className="num">{t.totalQty}</td>
                    <td>
                      <span className={`badge badge-${t.status}`}>{STATUS[t.status]}</span>
                    </td>
                    <td className="actions">
                      {t.status === 'in_transit' && (!mine || mine === t.toStoreId) ? (
                        <Button busy={act.busy} onClick={() => close(t.id, 'receive')}>
                          Receive
                        </Button>
                      ) : null}
                      {t.status === 'in_transit' && (!mine || mine === t.fromStoreId) ? (
                        <Button variant="ghost" busy={act.busy} onClick={() => close(t.id, 'cancel')}>
                          Cancel
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={50} total={data.total} onPage={setPage} />
        </>
      ) : null}
    </div>
  );
}

export function NewTransferPage() {
  const { storeId, stores } = useSession();
  const navigate = useNavigate();
  const others = stores.filter((s) => s.active && s.id !== storeId);
  const [to, setTo] = useState(others[0]?.id ?? '');
  const [lines, setLines] = useState<{ v: any; qty: string }[]>([]);
  const { busy, error, run } = useAction();
  const from = stores.find((s) => s.id === storeId);

  return (
    <div>
      <PageHead title={`Send stock from ${from?.name ?? ''}`} />
      <div className="card">
        <Select label="Send to" value={to} onChange={(e) => setTo(e.target.value)}>
          {others.map((s) => (
            <option key={s.id} value={s.id}>
              {s.code} · {s.name}
            </option>
          ))}
        </Select>
        <ItemPicker storeId={storeId} onPick={(v) => !lines.some((l) => l.v.id === v.id) && setLines([...lines, { v, qty: '1' }])} />
        {lines.length ? (
          <table className="edit-table">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Here now</th>
                <th>Qty to send</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.v.id}>
                  <td>
                    {l.v.productName} <span className="muted">{variantLabel(l.v)}</span>
                  </td>
                  <td className="num">{l.v.stock}</td>
                  <td><input aria-label="Quantity" inputMode="numeric" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} /></td>
                  <td><button className="icon-btn" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>Scan or search the items you are sending.</Empty>
        )}
      </div>
      <Alert>{error}</Alert>
      <div className="form-actions">
        <Button
          busy={busy}
          disabled={!to || !lines.length}
          onClick={() =>
            void run(async () => {
              const body = lines.map((l, i) => {
                const q = Number(l.qty);
                if (!Number.isInteger(q) || q < 1) throw new Error(`Row ${i + 1}: enter a quantity.`);
                return { variantId: l.v.id, qty: q };
              });
              await post('/transfers', { fromStoreId: storeId, toStoreId: to, lines: body });
              navigate('/transfers');
            })
          }
        >
          Send
        </Button>
      </div>
    </div>
  );
}
