import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, newKey, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Loading, Modal, PageHead, Pager, Select, useAction, useDebounced, useLoad } from '../components/ui';
import { dateTime, methodName, money, rate, todayIst } from '../format';
import { Icon } from '../components/Icon';

export function BillsPage() {
  const { storeId } = useSession();
  const [q, setQ] = useState('');
  const [from, setFrom] = useState(todayIst(-6));
  const [to, setTo] = useState(todayIst());
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 300);
  const { data, error, loading, reload } = useLoad(() => get(`/bills${qs({ storeId, q: dq, from, to, page, pageSize: 50 })}`), [storeId, dq, from, to, page]);

  return (
    <div>
      <PageHead title="Bills" />
      <div className="filters">
        <input aria-label="Search bills" placeholder="Bill number or customer mobile" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <label>
          From <input type="date" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </label>
        <label>
          To <input type="date" value={to} min={from} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </label>
      </div>
      <Alert onRetry={reload}>{error}</Alert>
      {loading && !data ? (
        <Loading />
      ) : data?.bills.length === 0 ? (
        <Empty>No bills in these dates.</Empty>
      ) : data ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Bill no.</th>
                  <th>Date</th>
                  <th>Customer</th>
                  <th>Cashier</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.bills.map((b: any) => (
                  <tr key={b.id}>
                    <td>
                      <Link to={`/bills/${b.id}`}>{b.invoiceNo}</Link>
                      {b.hasReturns ? <span className="badge">Returned</span> : null}
                    </td>
                    <td>{dateTime(b.createdAt)}</td>
                    <td>{b.customerMobile ? `${b.customerName || ''} ${b.customerMobile}` : <span className="muted">Walk-in</span>}</td>
                    <td>{b.cashierName}</td>
                    <td className="num">{money(b.totalPaise)}</td>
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

function whatsappText(b: any): string {
  const lines = [
    `*${b.businessName}* · ${b.store.name}`,
    `${b.isTaxInvoice ? 'Tax invoice' : 'Bill'} ${b.invoiceNo}`,
    dateTime(b.createdAt),
    '',
    ...b.lines.map((l: any) => `${l.productName}${l.variantLabel ? ' (' + l.variantLabel + ')' : ''} x${l.qty}  ${money(l.netPaise)}`),
    '',
    b.discountPaise > 0 ? `You saved ${money(b.discountPaise)}` : '',
    `*Total ${money(b.totalPaise)}*`,
    'Thank you for shopping with us!',
  ];
  return lines.filter((l, i) => l !== '' || i < lines.length).join('\n');
}

export function Receipt({ bill: b }: { bill: any }) {
  return (
    <div className="receipt">
      <div className="center">
        <strong className="r-title">{b.businessName}</strong>
        <div>{b.store.name}</div>
        {b.store.address ? <div>{b.store.address}</div> : null}
        {b.store.phone ? <div>Ph: {b.store.phone}</div> : null}
        {b.store.gstin ? <div>GSTIN: {b.store.gstin}</div> : null}
        <div className="r-doc">{b.isTaxInvoice ? 'TAX INVOICE' : 'BILL OF SUPPLY'}</div>
      </div>
      <div className="r-meta">
        <span>No: {b.invoiceNo}</span>
        <span>{dateTime(b.createdAt)}</span>
      </div>
      {b.customer ? (
        <div className="r-meta">
          <span>Customer: {b.customer.name || '-'}</span>
          <span>{b.customer.mobile}</span>
        </div>
      ) : null}
      <table className="r-lines">
        <thead>
          <tr>
            <th>Item</th>
            <th className="num">Qty</th>
            <th className="num">Rate</th>
            <th className="num">Amt</th>
          </tr>
        </thead>
        <tbody>
          {b.lines.map((l: any) => (
            <tr key={l.id}>
              <td>
                {l.productName}
                {l.variantLabel ? <div className="small">{l.variantLabel}</div> : null}
                <div className="small">
                  {l.hsn ? `HSN ${l.hsn} · ` : ''}
                  {b.isTaxInvoice ? `GST ${rate(l.gstRateBp)}` : ''}
                  {l.discountPaise > 0 ? ` · Disc ${money(l.discountPaise)}` : ''}
                </div>
              </td>
              <td className="num">{l.qty}</td>
              <td className="num">{money(l.unitPricePaise)}</td>
              <td className="num">{money(l.netPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="totals r-totals">
        {b.discountPaise > 0 ? (
          <>
            <dt>Gross</dt>
            <dd>{money(b.grossPaise)}</dd>
            <dt>Discount</dt>
            <dd>−{money(b.discountPaise)}</dd>
          </>
        ) : null}
        {b.isTaxInvoice ? (
          <>
            <dt>Taxable value</dt>
            <dd>{money(b.taxablePaise)}</dd>
            <dt>CGST</dt>
            <dd>{money(b.cgstPaise)}</dd>
            <dt>SGST</dt>
            <dd>{money(b.sgstPaise)}</dd>
          </>
        ) : null}
        {b.roundOffPaise !== 0 ? (
          <>
            <dt>Round off</dt>
            <dd>{money(b.roundOffPaise)}</dd>
          </>
        ) : null}
        <dt className="grand">Total</dt>
        <dd className="grand">{money(b.totalPaise)}</dd>
      </dl>
      <div className="r-pay">
        {b.payments.map((p: any, i: number) => (
          <div key={i}>
            {methodName[p.method]} {money(p.amountPaise)} {p.reference ? `(${p.reference})` : ''}
          </div>
        ))}
      </div>
      <div className="center small">Prices include GST. Thank you, visit again!</div>
    </div>
  );
}

export function BillDetailPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { canManage } = useSession();
  const { data, error, loading, reload, setData } = useLoad(() => get(`/bills/${id}`), [id]);
  const [returning, setReturning] = useState(false);
  const isNew = params.get('new') === '1';
  if (loading && !data) return <Loading />;
  if (error) return <Alert onRetry={reload}>{error}</Alert>;
  const b = data!.bill;
  const canReturn = canManage && b.lines.some((l: any) => l.returnedQty < l.qty);
  const wa = `https://wa.me/${b.customer ? '91' + b.customer.mobile : ''}?text=${encodeURIComponent(whatsappText(b))}`;

  return (
    <div>
      <PageHead title={`Bill ${b.invoiceNo}`}>
        <Button variant="secondary" onClick={() => window.print()}>
          <Icon name="printer" size={18} /> Print
        </Button>
        <a className="btn btn-secondary" href={wa} target="_blank" rel="noopener noreferrer">
          <Icon name="whatsapp" size={18} /> WhatsApp
        </a>
        {canReturn ? (
          <Button variant="secondary" onClick={() => setReturning(true)}>
            <Icon name="undo" size={18} /> Return / exchange
          </Button>
        ) : null}
        {isNew ? (
          <Button onClick={() => navigate('/billing')}>
            <Icon name="plus" size={18} /> New bill
          </Button>
        ) : null}
      </PageHead>
      {isNew ? <Alert kind="success">Sale complete. {money(b.totalPaise)} collected.</Alert> : null}
      <div className="bill-layout">
        <div className="card print-area">
          <Receipt bill={b} />
        </div>
        {b.creditNotes.length > 0 ? (
          <div className="card no-print">
            <h2>Returns</h2>
            <ul className="plain">
              {b.creditNotes.map((c: any) => (
                <li key={c.id}>
                  <strong>{c.noteNo}</strong> · {money(c.totalPaise)} · {methodName[c.refundMethod]}
                  {c.refundMethod === 'store_credit' ? ` · ${money(c.balancePaise)} left` : ''}
                  <div className="muted small">
                    {dateTime(c.createdAt)} {c.reason ? `· ${c.reason}` : ''}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      {returning ? (
        <ReturnModal
          bill={b}
          onClose={() => setReturning(false)}
          onDone={(updated) => {
            setData({ bill: updated });
            setReturning(false);
          }}
        />
      ) : null}
    </div>
  );
}

function ReturnModal({ bill, onClose, onDone }: { bill: any; onClose: () => void; onDone: (b: any) => void }) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [method, setMethod] = useState('store_credit');
  const [reason, setReason] = useState('');
  const [key] = useState(newKey);
  const { busy, error, run } = useAction();
  const lines = Object.entries(qty).filter(([, q]) => q > 0).map(([billLineId, q]) => ({ billLineId, qty: q }));
  const estimate = bill.lines.reduce((a: number, l: any) => a + Math.round((l.netPaise * (qty[l.id] ?? 0)) / l.qty), 0);

  return (
    <Modal title="Return items" onClose={onClose}>
      <p className="muted">Pick how many of each item are coming back. Stock goes back to this store.</p>
      <table>
        <tbody>
          {bill.lines.map((l: any) => {
            const left = l.qty - l.returnedQty;
            return (
              <tr key={l.id}>
                <td>
                  {l.productName} <span className="muted small">{l.variantLabel}</span>
                  <div className="muted small">
                    Bought {l.qty}, returned {l.returnedQty}
                  </div>
                </td>
                <td className="num">
                  <select aria-label={`Return quantity for ${l.productName}`} value={qty[l.id] ?? 0} disabled={left === 0} onChange={(e) => setQty({ ...qty, [l.id]: Number(e.target.value) })}>
                    {Array.from({ length: left + 1 }, (_, i) => (
                      <option key={i} value={i}>
                        {i}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Select label="Refund as" value={method} onChange={(e) => setMethod(e.target.value)}>
        <option value="store_credit">Store credit (for an exchange)</option>
        <option value="cash">Cash</option>
        <option value="upi">UPI</option>
        <option value="card">Card</option>
      </Select>
      <div className="field">
        <label htmlFor="ret-reason">Reason</label>
        <input id="ret-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Size did not fit" />
      </div>
      {lines.length ? <p>About {money(estimate)} will be refunded (rounded to the rupee).</p> : null}
      <Alert>{error}</Alert>
      <div className="modal-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          busy={busy}
          disabled={!lines.length}
          onClick={() =>
            void run(async () => {
              const res = await post(`/bills/${bill.id}/returns`, { idempotencyKey: key, lines, refundMethod: method, reason });
              onDone(res.bill);
            })
          }
        >
          Confirm return
        </Button>
      </div>
    </Modal>
  );
}
