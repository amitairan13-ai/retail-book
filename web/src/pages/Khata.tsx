import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, newKey, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Loading, Modal, PageHead, Pager, Select, useAction, useDebounced, useLoad } from '../components/ui';
import { dateOnly, dateTime, money, toPaise } from '../format';
import { Icon } from '../components/Icon';
import { message } from '../i18n.js';

const DAY = 86_400_000;
const daysSince = (iso: string | null) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY)) : null);

const dmy = (d: string) => d.split('-').reverse().join('/');

/** Today in India as 'YYYY-MM-DD'. */
function todayIn(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Due-date chip: overdue in red, due today in amber, otherwise the date. */
export function DueChip({ dueDate }: { dueDate?: string | null }) {
  if (!dueDate) return null;
  const today = todayIn();
  const late = Math.round((Date.parse(today) - Date.parse(dueDate)) / DAY);
  if (late > 0) return <span className="chip chip-bad">Overdue {late} {late === 1 ? 'day' : 'days'}</span>;
  if (late === 0) return <span className="chip chip-warn">Due today</span>;
  return <span className="muted small">Due {dmy(dueDate)}</span>;
}

/** Polite WhatsApp reminder with the amount, ready to send. Only for customers with a mobile. */
export function reminderLink(c: { mobile: string | null; name: string; balancePaise: number; dueDate?: string | null }, shopName: string): string {
  const text = [
    `Namaste ${c.name || 'ji'},`,
    `This is a gentle reminder from ${shopName}. ${money(c.balancePaise)} is pending on your khata${c.dueDate ? ` (due ${dmy(c.dueDate)})` : ''}.`,
    'Please pay at your convenience by cash or UPI at the shop. Thank you!',
  ].join('\n');
  return `https://wa.me/91${c.mobile}?text=${encodeURIComponent(message(text))}`;
}

export function KhataPage() {
  const { me } = useSession();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [paying, setPaying] = useState<any | null>(null);
  const dq = useDebounced(q, 300);
  const { data, error, loading, reload } = useLoad(() => get(`/khata${qs({ q: dq, page, pageSize: 50 })}`), [dq, page]);
  const shop = me?.org.name ?? '';

  return (
    <div>
      <PageHead title="Khata (udhaar)" />
      {data ? (
        <div className="stats">
          <div className="card stat">
            <div className="stat-label">Total to collect</div>
            <div className="stat-value">{money(data.outstandingPaise)}</div>
          </div>
          <div className="card stat">
            <div className="stat-label">Customers who owe</div>
            <div className="stat-value">{data.customersOwing}</div>
          </div>
        </div>
      ) : null}
      <div className="filters">
        <input aria-label="Search khata" placeholder="Mobile or name" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.customers.length === 0 ? (
        <Empty>{dq ? 'No one matching owes anything.' : 'Nobody owes you anything. Udhaar given at billing shows up here.'}</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th className="num">Owes</th>
                  <th>Last udhaar</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.customers.map((c: any) => {
                  const days = daysSince(c.lastUdhaarAt);
                  return (
                    <tr key={c.id}>
                      <td>
                        <Link to={`/customers/${c.id}`}>{c.name || c.businessName || c.mobile}</Link>
                        <div className="muted small">{c.mobile || 'No mobile'}</div>
                      </td>
                      <td className="num">
                        <strong>{money(c.balancePaise)}</strong>
                      </td>
                      <td>
                        {c.lastUdhaarAt ? dateOnly(c.lastUdhaarAt) : '–'}
                        {days !== null ? <div className={days > 30 ? 'warn-text small' : 'muted small'}>{days === 0 ? 'today' : `${days} days`}</div> : null}
                        <DueChip dueDate={c.dueDate} />
                      </td>
                      <td className="num">
                        <div className="row-actions">
                          <Button variant="secondary" onClick={() => setPaying(c)}>
                            Receive payment
                          </Button>
                          {c.mobile ? (
                            <a className="btn btn-ghost" href={reminderLink(c, shop)} target="_blank" rel="noopener noreferrer" aria-label={`Send WhatsApp reminder to ${c.name || c.mobile}`}>
                              <Icon name="whatsapp" size={18} /> Remind
                            </a>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={50} total={data.total} onPage={setPage} />
        </>
      ) : null}
      {paying ? (
        <ReceivePaymentModal
          customer={paying}
          onClose={() => setPaying(null)}
          onDone={() => {
            setPaying(null);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}

export function ReceivePaymentModal({ customer, onClose, onDone }: { customer: { id: string; name: string; mobile: string | null; balancePaise: number }; onClose: () => void; onDone: (balancePaise: number) => void }) {
  const { storeId } = useSession();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'upi' | 'card'>('cash');
  const [note, setNote] = useState('');
  const [key] = useState(newKey);
  const { busy, error, run } = useAction();
  const paise = toPaise(amount);
  const tooMuch = paise !== null && paise > customer.balancePaise;
  return (
    <Modal title={`Receive payment · ${customer.name || customer.mobile}`} onClose={onClose}>
      <p>
        Owes <strong>{money(customer.balancePaise)}</strong>.
      </p>
      <div className="field">
        <label htmlFor="kh-amount">Amount received ₹</label>
        <input id="kh-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={paise === null || tooMuch ? true : undefined} />
        <button type="button" className="link-btn small" onClick={() => setAmount(String(customer.balancePaise / 100))}>
          Full amount
        </button>
      </div>
      <Select label="Paid by" value={method} onChange={(e) => setMethod(e.target.value as 'cash')}>
        <option value="cash">Cash</option>
        <option value="upi">UPI</option>
        <option value="card">Card</option>
      </Select>
      <div className="field">
        <label htmlFor="kh-note">Note</label>
        <input id="kh-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
      </div>
      {tooMuch ? <Alert>That is more than the {money(customer.balancePaise)} owed.</Alert> : null}
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          disabled={!paise || tooMuch}
          onClick={() =>
            void run(async () => {
              const res = await post(`/customers/${customer.id}/khata/payments`, { storeId, idempotencyKey: key, amountPaise: paise, method, note });
              onDone(res.balancePaise);
            })
          }
        >
          Save payment
        </Button>
      </div>
    </Modal>
  );
}

const kindName: Record<string, string> = { sale: 'Udhaar on bill', payment: 'Payment received', return: 'Goods returned' };

/** A customer's khata: running list of udhaar and payments. */
export function KhataLedger({ customerId, name, mobile }: { customerId: string; name: string; mobile: string | null }) {
  const { me } = useSession();
  const [page, setPage] = useState(1);
  const [paying, setPaying] = useState(false);
  const { data, error, loading, reload } = useLoad(() => get(`/customers/${customerId}/khata${qs({ page, pageSize: 50 })}`), [customerId, page]);
  if (loading && !data) return <Loading />;
  if (error) return <Alert onRetry={reload}>{error}</Alert>;
  const c = data!.customer;
  if (data!.entries.length === 0) return null;
  return (
    <div className="card">
      <div className="side-head">
        <h2>
          Khata · owes {money(c.balancePaise)} <DueChip dueDate={c.balancePaise > 0 ? c.dueDate : null} />
        </h2>
        {c.balancePaise > 0 ? (
          <div className="row-actions">
            <Button variant="secondary" onClick={() => setPaying(true)}>
              Receive payment
            </Button>
            {mobile ? (
              <a className="btn btn-ghost" href={reminderLink({ name, mobile, balancePaise: c.balancePaise, dueDate: c.dueDate }, me?.org.name ?? '')} target="_blank" rel="noopener noreferrer">
                <Icon name="whatsapp" size={18} /> Remind
              </a>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Entry</th>
              <th className="num">Udhaar</th>
              <th className="num">Paid / returned</th>
            </tr>
          </thead>
          <tbody>
            {data!.entries.map((e: any) => (
              <tr key={e.id}>
                <td>{dateTime(e.createdAt)}</td>
                <td>
                  {kindName[e.kind]}
                  {e.billId ? (
                    <>
                      {' '}
                      <Link to={`/bills/${e.billId}`}>{e.invoiceNo}</Link>
                    </>
                  ) : null}
                  {e.method ? <span className="muted"> · {e.method.toUpperCase()}</span> : null}
                  {e.note && !e.billId ? <div className="muted small">{e.note}</div> : null}
                  {e.kind === 'sale' && e.dueDate ? <div className="muted small">Due {dmy(e.dueDate)}</div> : null}
                </td>
                <td className="num">{e.amountPaise > 0 ? money(e.amountPaise) : ''}</td>
                <td className="num">{e.amountPaise < 0 ? money(-e.amountPaise) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} pageSize={50} total={data!.total} onPage={setPage} />
      {paying ? (
        <ReceivePaymentModal
          customer={{ id: customerId, name, mobile, balancePaise: c.balancePaise }}
          onClose={() => setPaying(false)}
          onDone={() => {
            setPaying(false);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}
