import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, newKey, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Loading, Modal, PageHead, Pager, Select, useAction, useDebounced, useLoad } from '../components/ui';
import { bpToPct, dateTime, methodName, metresToCm, money, qtyNumber, qtyText, rate, todayIst } from '../format';
import { Icon } from '../components/Icon';
import { amountInWords } from '../../../server/src/gst';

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
                      {b.soldOffline ? <span className="badge" title="Made while offline, uploaded later"> offline</span> : null}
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
    ...b.lines.map((l: any) => `${l.productName}${l.variantLabel ? ' (' + l.variantLabel + ')' : ''} x ${qtyText(l.qty, l.unit)}  ${money(l.netPaise)}`),
    '',
    b.discountPaise > 0 ? `You saved ${money(b.discountPaise)}` : '',
    `*Total ${money(b.totalPaise)}*`,
    ...b.payments.filter((p: any) => p.method === 'udhaar').map((p: any) => `On khata: ${money(p.amountPaise)}${b.customer ? ` · balance ${money(b.customer.khataBalancePaise)}` : ''}`),
    'Thank you for shopping with us!',
  ];
  return lines.filter((l, i) => l !== '' || i < lines.length).join('\n');
}

/** GST by rate, as printed under the lines of an Indian tax invoice. */
function gstByRate(b: any) {
  const m = new Map<number, { rateBp: number; taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of b.lines) {
    const r = m.get(l.gstRateBp) ?? { rateBp: l.gstRateBp, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    r.taxable += l.taxablePaise;
    r.cgst += l.cgstPaise;
    r.sgst += l.sgstPaise;
    r.igst += l.igstPaise ?? 0;
    m.set(l.gstRateBp, r);
  }
  return [...m.values()].sort((a, c) => a.rateBp - c.rateBp);
}

const isInter = (b: any) => (b.igstPaise ?? 0) > 0 || (!!b.buyerGstin && !!b.store.stateCode && b.placeOfSupply !== b.store.stateCode);
const payLabel = (method: string) => (method === 'udhaar' ? 'Udhaar (on khata)' : methodName[method]);

function GstSummary({ b }: { b: any }) {
  const rows = gstByRate(b);
  const inter = isInter(b);
  if (!b.isTaxInvoice || rows.length === 0) return null;
  return (
    <table className="r-gst">
      <thead>
        <tr>
          <th>GST rate</th>
          <th className="num">Taxable</th>
          {inter ? <th className="num">IGST</th> : (
            <>
              <th className="num">CGST</th>
              <th className="num">SGST</th>
            </>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.rateBp}>
            <td>{rate(r.rateBp)}</td>
            <td className="num">{money(r.taxable)}</td>
            {inter ? <td className="num">{money(r.igst)}</td> : (
              <>
                <td className="num">{money(r.cgst)}</td>
                <td className="num">{money(r.sgst)}</td>
              </>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TaxTotals({ b }: { b: any }) {
  return (
    <>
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
          <dt>{b.taxMode === 'excl' ? 'Net amount (taxable)' : 'Taxable value'}</dt>
          <dd>{money(b.taxablePaise)}</dd>
          {isInter(b) ? (
            <>
              <dt>IGST</dt>
              <dd>{money(b.igstPaise)}</dd>
            </>
          ) : (
            <>
              <dt>CGST</dt>
              <dd>{money(b.cgstPaise)}</dd>
              <dt>SGST</dt>
              <dd>{money(b.sgstPaise)}</dd>
            </>
          )}
        </>
      ) : null}
      {b.roundOffPaise !== 0 ? (
        <>
          <dt>Round off</dt>
          <dd>{money(b.roundOffPaise)}</dd>
        </>
      ) : null}
    </>
  );
}

function BuyerLines({ b }: { b: any }) {
  return (
    <>
      {b.buyerGstin ? (
        <>
          <div>
            <strong>{b.buyerName}</strong>
          </div>
          <div>GSTIN: {b.buyerGstin}</div>
        </>
      ) : null}
      {b.customer ? (
        <div>
          {b.customer.name ? `${b.customer.name} · ` : ''}
          {b.customer.mobile}
        </div>
      ) : !b.buyerGstin ? (
        <div>Walk-in customer</div>
      ) : null}
      {b.placeOfSupply ? (
        <div className="small">
          Place of supply: {b.placeOfSupply}
          {b.store.stateCode ? (b.placeOfSupply === b.store.stateCode ? ' (same state)' : ' (other state)') : ''}
        </div>
      ) : null}
    </>
  );
}

function KhataNote({ b }: { b: any }) {
  const udhaar = b.payments.find((p: any) => p.method === 'udhaar');
  if (!udhaar || !b.customer) return null;
  if (typeof b.customer.khataBalancePaise !== 'number') return <div className="small">{money(udhaar.amountPaise)} added to khata</div>;
  return <div className="small">Khata balance now: {money(b.customer.khataBalancePaise)}</div>;
}

/** Offline bills: a provisional number until uploaded, then the device number stays as a reference. */
function OfflineNote({ b }: { b: any }) {
  if (!b.soldOffline || !b.deviceRef) return null;
  if (b.invoiceNo === b.deviceRef) return <div className="small center">Provisional bill (made offline). Final bill no. is given when it uploads.</div>;
  return <div className="small">Offline ref: {b.deviceRef}</div>;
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
      <OfflineNote b={b} />
      {b.customer || b.buyerGstin ? (
        <div className="r-buyer">
          <BuyerLines b={b} />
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
                  {l.discountPaise > 0 ? ` · Disc ${l.discountBp ? `${bpToPct(l.discountBp)}%` : money(l.discountPaise)}` : ''}
                </div>
              </td>
              <td className="num">{qtyText(l.qty, l.unit)}</td>
              <td className="num">{money(l.unitPricePaise)}</td>
              <td className="num">{money(l.grossPaise - l.discountPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="totals r-totals">
        <TaxTotals b={b} />
        <dt className="grand">Total</dt>
        <dd className="grand">{money(b.totalPaise)}</dd>
      </dl>
      <div className="small r-words">{amountInWords(b.totalPaise)}</div>
      <GstSummary b={b} />
      <div className="r-pay">
        {b.payments.map((p: any, i: number) => (
          <div key={i}>
            {payLabel(p.method)} {money(p.amountPaise)} {p.reference ? `(${p.reference})` : ''}
          </div>
        ))}
        <KhataNote b={b} />
      </div>
      {b.terms ? <div className="r-terms">{b.terms}</div> : null}
      <div className="center small">{b.taxMode === 'excl' ? 'GST added on the net amount.' : 'Prices include GST.'} Thank you, visit again!</div>
    </div>
  );
}

/** Full-page A4 tax invoice: what a B2B buyer or a CA expects. */
export function InvoiceA4({ bill: b }: { bill: any }) {
  const inter = isInter(b);
  return (
    <div className="invoice">
      <div className="inv-head">
        <div>
          <h1>{b.businessName}</h1>
          <div>{b.store.name}</div>
          {b.store.address ? <div>{b.store.address}</div> : null}
          {b.store.gstin ? (
            <div>
              GSTIN {b.store.gstin} · State code {b.store.stateCode}
            </div>
          ) : null}
          {b.store.phone ? <div>Phone {b.store.phone}</div> : null}
        </div>
        <div className="inv-doc">
          <strong>{b.isTaxInvoice ? 'TAX INVOICE' : 'BILL OF SUPPLY'}</strong>
          <div>Invoice no. {b.invoiceNo}</div>
          <OfflineNote b={b} />
          <div>Date {dateTime(b.createdAt)}</div>
        </div>
      </div>
      <div className="inv-parties">
        <div>
          <div className="inv-label">Billed to {b.buyerGstin ? '(B2B)' : '(B2C)'}</div>
          <BuyerLines b={b} />
        </div>
        <div>
          <div className="inv-label">Payment</div>
          {b.payments.map((p: any, i: number) => (
            <div key={i}>
              {payLabel(p.method)} · {money(p.amountPaise)} {p.reference ? `(${p.reference})` : ''}
            </div>
          ))}
          <KhataNote b={b} />
          <div className="small muted">Cashier {b.cashierName}</div>
        </div>
      </div>
      <table className="inv-lines">
        <thead>
          <tr>
            <th>#</th>
            <th>Item</th>
            <th>HSN</th>
            <th className="num">Qty</th>
            <th className="num">Rate</th>
            {b.discountPaise > 0 ? <th className="num">Disc</th> : null}
            {b.isTaxInvoice ? (
              <>
                <th className="num">Taxable</th>
                <th className="num">GST</th>
                <th className="num">{inter ? 'IGST' : 'GST'} ₹</th>
              </>
            ) : null}
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {b.lines.map((l: any) => (
            <tr key={l.id}>
              <td>{l.lineNo}</td>
              <td>
                {l.productName}
                {l.variantLabel ? <div className="small muted">{l.variantLabel}</div> : null}
              </td>
              <td>{l.hsn}</td>
              <td className="num">{qtyText(l.qty, l.unit)}</td>
              <td className="num">
                {money(l.unitPricePaise)}
                {l.unit === 'm' ? '/m' : ''}
              </td>
              {b.discountPaise > 0 ? <td className="num">{l.discountBp ? `${bpToPct(l.discountBp)}%` : l.discountPaise ? money(l.discountPaise) : ''}</td> : null}
              {b.isTaxInvoice ? (
                <>
                  <td className="num">{money(l.taxablePaise)}</td>
                  <td className="num">{rate(l.gstRateBp)}</td>
                  <td className="num">{money(l.cgstPaise + l.sgstPaise + (l.igstPaise ?? 0))}</td>
                </>
              ) : null}
              <td className="num">{money(l.netPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="inv-foot">
        <div>
          <GstSummary b={b} />
          <div className="r-words">In words: {amountInWords(b.totalPaise)}.</div>
          {b.terms ? <div className="r-terms">{b.terms}</div> : null}
        </div>
        <div>
          <dl className="totals">
            <TaxTotals b={b} />
            <dt className="grand">Total</dt>
            <dd className="grand">{money(b.totalPaise)}</dd>
          </dl>
          <div className="inv-sign">
            <div>For {b.businessName}</div>
            <div style={{ marginTop: '2.5rem' }}>Authorised signatory</div>
          </div>
        </div>
      </div>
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
  const [format, setFormat] = useState<'receipt' | 'a4' | null>(() => {
    const f = localStorage.getItem('rb.printFormat');
    return f === 'a4' || f === 'receipt' ? f : null;
  });
  const isNew = params.get('new') === '1';
  const autoPrint = params.get('print') === '1';
  const printed = useRef(false);
  // F10 on the billing screen: print as soon as the saved bill is on screen, once.
  useEffect(() => {
    if (autoPrint && data && !printed.current) {
      printed.current = true;
      const t = setTimeout(() => window.print(), 150);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [autoPrint, data]);
  if (loading && !data) return <Loading />;
  if (error) return <Alert onRetry={reload}>{error}</Alert>;
  const b = data!.bill;
  const canReturn = canManage && b.lines.some((l: any) => l.returnedQty < l.qty);
  const wa = `https://wa.me/${b.customer ? '91' + b.customer.mobile : ''}?text=${encodeURIComponent(whatsappText(b))}`;
  // B2B buyers usually want the full A4 invoice; walk-in customers the counter receipt.
  const shown = format ?? (b.buyerGstin ? 'a4' : 'receipt');
  const pickFormat = (f: 'receipt' | 'a4') => {
    setFormat(f);
    localStorage.setItem('rb.printFormat', f);
  };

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
      <div className="seg print-switch no-print" role="group" aria-label="Print format">
        <button type="button" className={shown === 'receipt' ? 'on' : ''} aria-pressed={shown === 'receipt'} onClick={() => pickFormat('receipt')}>
          Receipt (80 mm)
        </button>
        <button type="button" className={shown === 'a4' ? 'on' : ''} aria-pressed={shown === 'a4'} onClick={() => pickFormat('a4')}>
          A4 invoice
        </button>
      </div>
      <div className={shown === 'a4' ? 'bill-layout bill-layout-a4' : 'bill-layout'}>
        <div className={`card print-area ${shown === 'a4' ? 'print-a4' : ''}`}>{shown === 'a4' ? <InvoiceA4 bill={b} /> : <Receipt bill={b} />}</div>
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
                    Bought {qtyText(l.qty, l.unit)}, returned {qtyText(l.returnedQty, l.unit)}
                  </div>
                </td>
                <td className="num">
                  {l.unit === 'm' ? (
                    <input
                      className="money-input"
                      aria-label={`Metres of ${l.productName} to return`}
                      inputMode="decimal"
                      disabled={left === 0}
                      placeholder={`up to ${qtyNumber(left, 'm')}`}
                      onChange={(e) => {
                        const cm = metresToCm(e.target.value) ?? 0;
                        setQty({ ...qty, [l.id]: Math.min(cm, left) });
                      }}
                    />
                  ) : (
                    <select aria-label={`Return quantity for ${l.productName}`} value={qty[l.id] ?? 0} disabled={left === 0} onChange={(e) => setQty({ ...qty, [l.id]: Number(e.target.value) })}>
                      {Array.from({ length: left + 1 }, (_, i) => (
                        <option key={i} value={i}>
                          {i}
                        </option>
                      ))}
                    </select>
                  )}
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
        {bill.customer && bill.customer.khataBalancePaise > 0 ? <option value="khata">Reduce khata (owes {money(bill.customer.khataBalancePaise)})</option> : null}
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
