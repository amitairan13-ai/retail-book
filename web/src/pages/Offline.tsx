import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useSession } from '../session';
import { Alert, Button, Empty, Loading, PageHead } from '../components/ui';
import { dateTime, money } from '../format';
import { Icon } from '../components/Icon';
import { Receipt } from './Bills';
import { discardOutbox, getOutbox, listOutbox, onSyncState, retryFailed, syncOutbox, syncedBillId, type OutboxBill, type SyncState } from '../offline';

function useSyncState() {
  const [s, setS] = useState<SyncState | null>(null);
  useEffect(() => onSyncState(setS), []);
  return s;
}

/** Top-bar pill: offline, bills waiting to upload, or a bill the server refused. */
export function SyncBadge() {
  const s = useSyncState();
  if (!s) return null;
  if (s.failed > 0)
    return (
      <Link to="/offline-bills" className="sync-pill sync-bad" title="Some offline bills need a look">
        {s.failed} offline bill{s.failed > 1 ? 's' : ''} need attention
      </Link>
    );
  if (s.pending > 0)
    return (
      <Link to="/offline-bills" className="sync-pill sync-wait" title="Bills made offline upload by themselves">
        {s.syncing ? 'Uploading…' : `${s.pending} bill${s.pending > 1 ? 's' : ''} to upload`}
      </Link>
    );
  if (!s.online)
    return (
      <span className="sync-pill sync-off" title="Billing still works. Bills upload when the internet is back.">
        Offline: billing still works
      </span>
    );
  return (
    <span className="sync-pill sync-ok" title="Everything is saved on the server. If the internet drops, billing keeps working.">
      <span className="dot" aria-hidden /> Synced · works offline
    </span>
  );
}

/** The receipt of a bill made offline, straight after the sale (prints like any bill). */
export function OfflineBillPage() {
  const { key = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [bill, setBill] = useState<OutboxBill | null | undefined>(undefined);
  const printed = useRef(false);
  const isNew = params.get('new') === '1';
  const autoPrint = params.get('print') === '1';

  useEffect(() => {
    let live = true;
    (async () => {
      const b = await getOutbox(key).catch(() => undefined);
      if (!live) return;
      if (b) return setBill(b);
      // Already uploaded: open the real bill.
      const id = await syncedBillId(key);
      if (!live) return;
      if (id) navigate(`/bills/${id}`, { replace: true });
      else setBill(null);
    })();
    return () => {
      live = false;
    };
  }, [key, navigate]);

  useEffect(() => {
    if (autoPrint && bill && !printed.current) {
      printed.current = true;
      const t = setTimeout(() => window.print(), 150);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [autoPrint, bill]);

  if (bill === undefined) return <Loading />;
  if (bill === null) return <Alert>This offline bill is not on this device.</Alert>;
  const b = bill.receipt as any;
  return (
    <div>
      <PageHead title={`Bill ${bill.deviceRef}`}>
        <Button variant="secondary" onClick={() => window.print()}>
          <Icon name="printer" size={18} /> Print
        </Button>
        <Button onClick={() => navigate('/billing')}>
          <Icon name="plus" size={18} /> New bill
        </Button>
      </PageHead>
      {isNew ? <Alert kind="success">Sale complete. {money(b.totalPaise)} collected.</Alert> : null}
      <Alert kind="warn">
        No internet, so this bill is saved on this device. It uploads by itself when the internet is back, and then gets its final bill number. Do not clear this
        browser's data until it has uploaded.
      </Alert>
      <div className="bill-layout">
        <div className="card print-area" translate="no">
          <Receipt bill={b} />
        </div>
      </div>
    </div>
  );
}

/** Every bill waiting on this device, and any the server refused (with the reason). */
export function OfflineBillsPage() {
  const { isOwner } = useSession();
  const s = useSyncState();
  const [list, setList] = useState<OutboxBill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    listOutbox()
      .then(setList)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    void load();
  }, [s?.pending, s?.failed, s?.syncing]);

  return (
    <div>
      <PageHead title="Offline bills">
        <Button variant="secondary" onClick={() => void syncOutbox().then(load)}>
          Upload now
        </Button>
      </PageHead>
      <p className="muted">Bills made without internet stay on this device until they upload. They upload by themselves every 30 seconds and as soon as the internet is back.</p>
      <Alert>{error}</Alert>
      {s?.lastError && s.pending > 0 ? <Alert kind="warn">Last try: {s.lastError}</Alert> : null}
      {!list ? (
        <Loading />
      ) : list.length === 0 ? (
        <Empty>All bills are uploaded. Nothing is waiting on this device.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Bill</th>
                <th>Sold at</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.key}>
                  <td>
                    <Link to={`/bills/offline/${encodeURIComponent(b.key)}`}>{b.deviceRef}</Link>
                  </td>
                  <td>{dateTime(b.createdAt)}</td>
                  <td className="num">{money((b.receipt as any).totalPaise)}</td>
                  <td>{b.status === 'failed' ? <span className="danger-text">Refused: {b.error}</span> : <span className="badge">waiting</span>}</td>
                  <td className="row-actions">
                    {b.status === 'failed' ? (
                      <>
                        <Button variant="secondary" onClick={() => void retryFailed(b.key).then(load)}>
                          Try again
                        </Button>
                        {isOwner ? (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              if (window.confirm(`Remove ${b.deviceRef} from this device? It will NOT be in your sales or stock. Only do this if you have entered the sale another way.`))
                                void discardOutbox(b.key).then(load);
                            }}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
