import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, newKey, patch, post } from '../api';
import { Alert, Button, Empty, Field, Loading, Modal, PageHead, Select, useAction, useLoad } from '../components/ui';
import { dateOnly, money, rate, todayIst, toPaise } from '../format';
import { GST_STATES, stateName } from '../../../server/src/states';

export const SUPPLIER_GST_RATES = [0, 500, 1200, 1800];
const GSTIN_RE = /^\d{2}[A-Z0-9]{13}$/;

export function SuppliersPage() {
  const { data, error, loading, reload } = useLoad(() => get('/suppliers/summary'), []);
  const [editing, setEditing] = useState<any | null>(null);
  const owe = (data?.suppliers ?? []).reduce((a: number, s: any) => a + Math.max(0, Number(s.owePaise)), 0);
  return (
    <div>
      <PageHead title="Suppliers">
        <Button onClick={() => setEditing({})}>Add supplier</Button>
      </PageHead>
      {data ? (
        <div className="stats">
          <div className="card stat">
            <div className="stat-label">You owe suppliers</div>
            <div className="stat-value">{money(owe)}</div>
          </div>
        </div>
      ) : null}
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.suppliers.length === 0 ? (
        <Empty>No suppliers yet. Add one: their GST rate is used for everything you buy from them.</Empty>
      ) : data ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Supplier</th>
                <th>State</th>
                <th className="num">GST</th>
                <th className="num">Credit days</th>
                <th className="num">You owe</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.suppliers.map((s: any) => (
                <tr key={s.id} className={s.active ? '' : 'inactive'}>
                  <td>
                    <Link to={`/suppliers/${s.id}`}>{s.name}</Link>
                    <div className="muted small">{[s.gstin, s.phone].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td>{s.stateName || '–'}</td>
                  <td className="num">{rate(s.gstRateBp)}</td>
                  <td className="num">{s.creditDays}</td>
                  <td className="num">
                    <strong>{money(s.owePaise)}</strong>
                  </td>
                  <td className="num">
                    <button className="link" onClick={() => setEditing(s)}>
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {editing ? (
        <SupplierForm
          supplier={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** Add or edit a supplier. GSTIN fills the state; the GST rate is carried onto every item bought from them. */
export function SupplierForm({ supplier, onClose, onSaved }: { supplier: any | null; onClose: () => void; onSaved: (s: any) => void }) {
  const [f, setF] = useState({
    name: supplier?.name ?? '',
    gstin: supplier?.gstin ?? '',
    stateCode: supplier?.stateCode ?? '',
    phone: supplier?.phone ?? '',
    gstRateBp: String(supplier?.gstRateBp ?? 500),
    creditDays: String(supplier?.creditDays ?? 0),
    transporter: supplier?.transporter ?? '',
    active: supplier?.active ?? true,
  });
  const { busy, error, run } = useAction();
  const gstinOk = f.gstin === '' || GSTIN_RE.test(f.gstin);
  const state = GSTIN_RE.test(f.gstin) ? f.gstin.slice(0, 2) : f.stateCode;
  return (
    <Modal title={supplier ? 'Edit supplier' : 'New supplier'} onClose={onClose}>
      <div className="grid2">
        <Field label="Supplier name" value={f.name} maxLength={160} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Field
          label="GSTIN"
          value={f.gstin}
          maxLength={15}
          onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
          error={gstinOk ? null : 'GSTIN must be 15 characters, starting with the 2-digit state code.'}
          hint={GSTIN_RE.test(f.gstin) ? `State: ${stateName(f.gstin) || f.gstin.slice(0, 2)}` : 'Leave blank if they are not registered.'}
        />
        {!GSTIN_RE.test(f.gstin) ? (
          <Select label="State" value={f.stateCode} onChange={(e) => setF({ ...f, stateCode: e.target.value })}>
            <option value="">Pick a state</option>
            {Object.entries(GST_STATES).map(([code, n]) => (
              <option key={code} value={code}>
                {n}
              </option>
            ))}
          </Select>
        ) : null}
        <Field label="WhatsApp / phone" value={f.phone} maxLength={20} inputMode="tel" onChange={(e) => setF({ ...f, phone: e.target.value })} />
        <Select label="GST rate on their goods" value={f.gstRateBp} onChange={(e) => setF({ ...f, gstRateBp: e.target.value })}>
          {SUPPLIER_GST_RATES.map((r) => (
            <option key={r} value={r}>
              {rate(r)}
            </option>
          ))}
        </Select>
        <Field label="Credit days" value={f.creditDays} inputMode="numeric" maxLength={3} onChange={(e) => setF({ ...f, creditDays: e.target.value.replace(/\D/g, '') })} />
        <Field label="Transporter" value={f.transporter} maxLength={120} onChange={(e) => setF({ ...f, transporter: e.target.value })} />
      </div>
      {supplier ? (
        <label className="check">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Still buying from them
        </label>
      ) : null}
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          onClick={() =>
            void run(async () => {
              if (!f.name.trim()) throw new Error('Enter the supplier name.');
              if (!gstinOk) throw new Error('Check the GSTIN.');
              if (!state) throw new Error('Pick the supplier state (it decides IGST or CGST + SGST).');
              const days = Number(f.creditDays || 0);
              if (days > 365) throw new Error('Credit days can be at most 365.');
              const body = {
                name: f.name.trim(), gstin: f.gstin || null, stateCode: state, phone: f.phone, gstRateBp: Number(f.gstRateBp), creditDays: days, transporter: f.transporter,
              };
              const res = supplier ? await patch(`/suppliers/${supplier.id}`, { ...body, active: f.active }) : await post('/suppliers', body);
              onSaved(res.supplier);
            })
          }
        >
          Save
        </Button>
      </div>
    </Modal>
  );
}

export function SupplierLedgerPage() {
  const { id } = useParams();
  const { data, error, loading, reload } = useLoad(() => get(`/suppliers/${id}/ledger`), [id]);
  const [paying, setPaying] = useState(false);
  if (loading && !data) return <Loading />;
  if (error) return <Alert onRetry={reload}>{error}</Alert>;
  const d = data!;
  const s = d.supplier;
  return (
    <div>
      <PageHead title={s.name}>
        <Button onClick={() => setPaying(true)} disabled={d.owePaise <= 0}>
          Record payment
        </Button>
      </PageHead>
      <p className="muted">
        {[s.gstin && `GSTIN ${s.gstin}`, s.stateName, `GST ${rate(s.gstRateBp)}`, `${s.creditDays} credit days`, s.transporter && `Transport: ${s.transporter}`, s.phone]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className="stats">
        <div className="card stat">
          <div className="stat-label">You owe</div>
          <div className="stat-value">{money(d.owePaise)}</div>
        </div>
        <div className="card stat">
          <div className="stat-label">Next due</div>
          <div className={`stat-value ${d.nextDue && d.nextDue < todayIst() ? 'warn-text' : ''}`}>{d.nextDue ? dateOnly(d.nextDue) : '–'}</div>
        </div>
        <div className="card stat">
          <div className="stat-label">Bought in total</div>
          <div className="stat-value">{money(d.boughtPaise)}</div>
        </div>
      </div>
      {d.entries.length === 0 ? (
        <Empty>No purchases or payments yet.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th className="num">Purchase</th>
                <th className="num">Paid</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {d.entries.map((e: any) => (
                <tr key={e.id}>
                  <td>{dateOnly(e.date)}</td>
                  <td>
                    {e.kind === 'purchase' ? (
                      <Link to={`/purchases/${e.id}`}>
                        Bill {e.ref || '–'}
                        {e.purchaseNo ? ` (P-${e.purchaseNo})` : ''}
                      </Link>
                    ) : (
                      <>
                        Payment · {String(e.method).toUpperCase()}
                        {e.ref ? <span className="muted"> · {e.ref}</span> : null}
                      </>
                    )}
                  </td>
                  <td className="num">{e.kind === 'purchase' ? money(e.amountPaise) : ''}</td>
                  <td className="num">{e.kind === 'payment' ? money(e.amountPaise) : ''}</td>
                  <td className="num">{money(e.balancePaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {paying ? <SupplierPaymentModal supplierId={s.id} owe={d.owePaise} onClose={() => setPaying(false)} onDone={() => { setPaying(false); void reload(); }} /> : null}
    </div>
  );
}

function SupplierPaymentModal({ supplierId, owe, onClose, onDone }: { supplierId: string; owe: number; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ amount: '', method: 'bank', paidOn: todayIst(), note: '' });
  const [key] = useState(newKey);
  const { busy, error, run } = useAction();
  const amount = toPaise(f.amount);
  return (
    <Modal title="Record payment to supplier" onClose={onClose}>
      <p>You owe {money(owe)}.</p>
      <div className="grid2">
        <Field label="Amount ₹" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <Select label="Paid by" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
          <option value="bank">Bank transfer</option>
          <option value="upi">UPI</option>
          <option value="cash">Cash</option>
          <option value="cheque">Cheque</option>
          <option value="card">Card</option>
        </Select>
        <Field label="Date" type="date" value={f.paidOn} max={todayIst()} onChange={(e) => setF({ ...f, paidOn: e.target.value })} />
        <Field label="Note" value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. cheque no." />
      </div>
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          disabled={!amount}
          onClick={() =>
            void run(async () => {
              if (amount! > owe && !window.confirm(`That is more than the ${money(owe)} you owe. Save anyway?`)) return;
              await post(`/suppliers/${supplierId}/payments`, { idempotencyKey: key, amountPaise: amount, method: f.method, paidOn: f.paidOn, note: f.note });
              onDone();
            })
          }
        >
          Save payment
        </Button>
      </div>
    </Modal>
  );
}
