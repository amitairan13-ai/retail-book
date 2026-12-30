import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, newKey, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Empty, Loading, Modal, PageHead, Pager, Select, useAction, useDebounced, useLoad } from '../components/ui';
import { bpToPct, dateOnly, dateTime, methodName, metresToCm, money, qtyNumber, qtyText, rate, todayIst } from '../format';
import { Icon } from '../components/Icon';
import { message } from '../i18n.js';
import { amountInWords } from '../../../server/src/gst';
import { ModeChips } from './Dashboard';
import { stateName } from '../../../server/src/states';
import { Barcode } from './Labels';

export function BillsPage() {
  const { storeId } = useSession();
  const [q, setQ] = useState('');
  const [from, setFrom] = useState(todayIst(-6));
  const [to, setTo] = useState(todayIst());
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 300);
  const { data, error, loading, reload } = useLoad(() => get(`/bills${qs({ storeId, q: dq, from, to, page, pageSize: 50 })}`), [storeId, dq, from, to, page]);
  const qtyOf = (pcs: number, cm: number) => [pcs ? `${pcs} pc` : '', cm ? qtyText(cm, 'm') : ''].filter(Boolean).join(' + ') || '–';

  return (
    <div>
      <PageHead title="Sales register">
        <Link className="btn btn-primary" to="/billing">
          + New bill
        </Link>
      </PageHead>
      <div className="filters">
        <input aria-label="Search bills" placeholder="Bill no., mobile or customer name" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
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
            <table className="register">
              <thead>
                <tr>
                  <th>Bill no.</th>
                  <th>Date</th>
                  <th>Customer</th>
                  <th className="num">Qty</th>
                  <th className="num">Net amount</th>
                  <th className="num">GST</th>
                  <th>Mode</th>
                  <th className="num">Bill amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.bills.map((b: any) => (
                  <tr key={b.id} className={b.payModes?.includes('udhaar') ? 'row-udhaar' : ''}>
                    <td>
                      <Link to={`/bills/${b.id}`}>{b.invoiceNo}</Link>
                      {b.soldOffline ? <span className="badge" title="Made while offline, uploaded later"> offline</span> : null}
                      {b.hasReturns ? <span className="badge">Returned</span> : null}
                    </td>
                    <td>{dateTime(b.createdAt)}</td>
                    <td>{b.customerMobile ? <>{b.customerName || ''} <span className="muted small">{b.customerMobile}</span></> : <span className="muted">Walk-in</span>}</td>
                    <td className="num">{qtyOf(b.qtyPcs, b.qtyCm)}</td>
                    <td className="num">{money(b.netPaise)}</td>
                    <td className="num">{money(b.gstPaise)}</td>
                    <td>
                      <ModeChips modes={b.payModes} />
                    </td>
                    <td className="num">
                      <strong>{money(b.totalPaise)}</strong>
                    </td>
                    <td className="actions">
                      <Link className="link" to={`/bills/${b.id}`}>
                        View
                      </Link>
                      <Link className="link" to={`/bills/${b.id}?print=1`}>
                        Reprint
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
              {data.totals ? (
                <tfoot>
                  <tr>
                    <th colSpan={3}>Total ({data.total} bills)</th>
                    <th className="num">{qtyOf(data.totals.qtyPcs, data.totals.qtyCm)}</th>
                    <th className="num">{money(data.totals.netPaise)}</th>
                    <th className="num">{money(data.totals.gstPaise)}</th>
                    <th />
                    <th className="num">{money(data.totals.totalPaise)}</th>
                    <th />
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
          <Pager page={page} pageSize={50} total={data.total} onPage={setPage} />
        </>
      ) : null}
    </div>
  );
}

function whatsappText(b: any): string {
  const items = b.lines.map((l: any) => `${l.productName}${l.variantLabel ? ' (' + l.variantLabel + ')' : ''} x ${qtyText(l.qty, l.unit)}  ${money(l.netPaise)}`);
  const head = `*${b.businessName}* · ${b.store.name}`;
  const lines = [
    head,
    `${b.isTaxInvoice ? 'Tax invoice' : 'Bill'} ${b.invoiceNo}`,
    dateTime(b.createdAt),
    '',
    ...items,
    '',
    b.discountPaise > 0 ? `You saved ${money(b.discountPaise)}` : '',
    `*Total ${money(b.totalPaise)}*`,
    ...b.payments.filter((p: any) => p.method === 'udhaar').map((p: any) => `On khata: ${money(p.amountPaise)}${b.customer ? ` · balance ${money(b.customer.khataBalancePaise)}` : ''}`),
    'Thank you for shopping with us!',
  ];
  return message(lines.filter((l, i) => l !== '' || i < lines.length).join('\n'), [head, dateTime(b.createdAt), ...items]);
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

const isInter = (b: any) => (b.igstPaise ?? 0) > 0 || (!!b.placeOfSupply && !!b.store.stateCode && b.placeOfSupply !== b.store.stateCode);
/** A line's amount after discount, before GST is added (excl) or with GST inside it (incl). */
const lineNet = (l: any) => l.grossPaise - l.discountPaise;
const dmy = (d: string) => d.split('-').reverse().join('/');
const TRANSPORT_LABELS: [string, string][] = [
  ['agent', 'Agent'], ['agentPhone', 'Agent ph.'], ['transport', 'Transport'], ['lrNo', 'L.R. No.'], ['caseNo', 'Case No.'], ['station', 'Station'], ['orderNo', 'Order No.'],
];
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
          {[b.customer.name, b.customer.mobile].filter(Boolean).join(' · ')}
        </div>
      ) : !b.buyerGstin ? (
        <div>Walk-in customer</div>
      ) : null}
      {b.buyerAddress ? <div className="small">{b.buyerAddress}</div> : null}
      {b.placeOfSupply ? (
        <div className="small">
          Place of supply: {b.placeOfSupply}-{stateName(b.placeOfSupply)}
          {b.store.stateCode ? (b.placeOfSupply === b.store.stateCode ? ' (same state)' : ' · IGST') : ''}
        </div>
      ) : null}
      {b.dueDate ? <div className="small">Due date: {dmy(b.dueDate)}</div> : null}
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

/** Full-page A4 tax invoice, laid out like a textile market bill book (Amit's Archraj Creation
 *  bill as the template) with everything spec 6.3 asks for. */
export function InvoiceA4({ bill: b }: { bill: any }) {
  const inter = isInter(b);
  const rows = gstByRate(b);
  const stateCode = b.store.stateCode ?? (b.store.gstin ? String(b.store.gstin).slice(0, 2) : null);
  const pcs = b.lines.filter((l: any) => l.unit !== 'm').reduce((a: number, l: any) => a + l.qty, 0);
  const cm = b.lines.filter((l: any) => l.unit === 'm').reduce((a: number, l: any) => a + l.qty, 0);
  const net = b.lines.reduce((a: number, l: any) => a + lineNet(l), 0);
  const brandCol = !!b.showBrandColumn;
  const cols = brandCol ? 11 : 10;
  const tr = (b.transport ?? {}) as Record<string, string>;
  const trParts = TRANSPORT_LABELS.filter(([k]) => tr[k]).map(([k, label]) => `${label}: ${tr[k]}`);
  const bankParts = [b.bankName && `${b.bankName}`, b.bankAccount && `A/c ${b.bankAccount}`, b.bankIfsc && `IFSC ${b.bankIfsc}`].filter(Boolean);
  const buyerState = b.buyerGstin ? String(b.buyerGstin).slice(0, 2) : b.placeOfSupply && b.placeOfSupply !== stateCodeOf(b) ? b.placeOfSupply : null;
  // One mode: just its name. Split or udhaar: each mode with its amount.
  const payText = !b.payments.length
    ? '–'
    : b.payments.length === 1 && b.payments[0].method !== 'udhaar'
      ? payLabel(b.payments[0].method)
      : b.payments.map((p: any) => `${payLabel(p.method)} ${money(p.amountPaise)}`).join(' + ');
  // Empty rows keep the item table a fixed height, like a printed bill book.
  const padRows = Math.max(0, 12 - b.lines.length);
  const customerName = b.buyerName || b.customer?.name || '';
  const date = new Date(b.createdAt);
  const shortDate = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Asia/Kolkata' }).format(date);
  const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(date);
  const terms = String(b.terms || 'Goods once sold will be exchanged only with this bill, within 7 days.\nNo exchange on cut fabric.')
    .split(/\n+/)
    .map((t: string) => t.replace(/^\s*\d+[).]\s*/, '').trim())
    .filter((t: string) => t && !(b.jurisdiction && /^subject to .*jurisdiction\.?$/i.test(t)));
  terms.push(b.jurisdiction ? `Subject to ${b.jurisdiction} jurisdiction.` : 'Subject to local jurisdiction.');
  const prevBal = Number(b.previousBalancePaise ?? 0);
  const pctOf = (bp: number) => `${(bp / 100).toFixed(2)}%`;
  const udhaar = b.payments.find((p: any) => p.method === 'udhaar');
  return (
    <div className="bb">
      <div className="bb-top">
        <span className="bb-header-line">{b.billHeader || ''}</span>
        <span className="bb-phones">{b.store.phone ? `PHONE: ${b.store.phone}` : ''}</span>
      </div>
      <div className="bb-name">{b.businessName}</div>
      <div className="bb-ids">
        <span>{b.store.gstin ? `GSTIN: ${b.store.gstin}` : 'Unregistered (no GSTIN)'}</span>
        <span>{stateCode ? `State: ${stateName(stateCode) || stateCode} (${stateCode})` : ''}</span>
        <span>{b.pan ? `PAN NO.: ${b.pan}` : ''}</span>
      </div>
      <div className="bb-addr">{[b.store.name !== b.businessName ? b.store.name : '', b.store.address].filter(Boolean).join(', ')}</div>
      <div className="bb-doc">
        <span />
        <strong>{b.isTaxInvoice ? 'TAX INVOICE' : 'BILL OF SUPPLY'}</strong>
        <span className="bb-copy">Original for buyer</span>
      </div>

      <div className="bb-party">
        <div className="bb-buyer">
          <div>
            <span className="bb-k">Buyer:</span> <strong>{customerName || (b.customer || b.buyerGstin ? '' : 'CASH CUSTOMER')}</strong>
          </div>
          {b.buyerAddress ? <div className="bb-baddr">{b.buyerAddress}</div> : null}
          {b.customer?.mobile ? (
            <div>
              <span className="bb-k">Mobile:</span> {b.customer.mobile}
            </div>
          ) : null}
          {b.buyerGstin || b.buyerPan ? (
            <div>
              {b.buyerGstin ? (
                <>
                  <span className="bb-k">GSTIN:</span> {b.buyerGstin}
                </>
              ) : null}
              {b.buyerGstin && b.buyerPan ? '  ' : ''}
              {b.buyerPan ? (
                <>
                  <span className="bb-k">PAN:</span> {b.buyerPan}
                </>
              ) : null}
            </div>
          ) : null}
          {buyerState ? (
            <div>
              <span className="bb-k">State:</span> {stateName(buyerState) || buyerState} ({buyerState})
            </div>
          ) : null}
          <div>
            <span className="bb-k">Place of supply:</span> {b.placeOfSupply ? `${b.placeOfSupply}-${stateName(b.placeOfSupply) || ''}` : '–'}
            {inter ? ' · IGST' : ''}
          </div>
        </div>
        <dl className="bb-meta">
          <dt>BILL NO.</dt>
          <dd>
            <strong>{b.invoiceNo}</strong>
          </dd>
          <dt>DATE</dt>
          <dd>
            {shortDate} <span className="bb-time">{time}</span>
          </dd>
          <dt>PAYMENT</dt>
          <dd>{payText}</dd>
          {b.dueDate ? (
            <>
              <dt>DUE DATE</dt>
              <dd>
                <strong>{dmy(b.dueDate)}</strong>
              </dd>
            </>
          ) : null}
        </dl>
      </div>
      {trParts.length || tr.ewayBillNo ? (
        <div className="bb-transport">
          <span>{trParts.join('   ·   ')}</span>
          {tr.ewayBillNo ? (
            <span className="bb-eway">
              <span>
                <span className="bb-k">E-WAY BILL:</span> {tr.ewayBillNo}
              </span>
              <Barcode value={tr.ewayBillNo} compact />
            </span>
          ) : null}
        </div>
      ) : null}
      <OfflineNote b={b} />

      <div className="inv-table-wrap">
        <table className="bb-lines">
          <thead>
            <tr>
              <th className="c-sr">SR</th>
              <th>ITEM NAME</th>
              {brandCol ? <th>BRAND</th> : null}
              <th>SIZE / COLOUR</th>
              <th>HSN</th>
              <th className="num">PCS</th>
              <th className="num">MTRS</th>
              <th className="num">RATE</th>
              <th className="num">AMOUNT</th>
              <th className="num">DISC %</th>
              <th className="num">NET AMOUNT</th>
            </tr>
          </thead>
          <tbody>
            {b.lines.map((l: any) => (
              <tr key={l.id}>
                <td className="c-sr">{l.lineNo}</td>
                <td className="bb-item">{l.productName}</td>
                {brandCol ? <td>{l.brand || ''}</td> : null}
                <td>{l.variantLabel}</td>
                <td>{l.hsn}</td>
                <td className="num">{l.unit === 'm' ? '' : l.qty.toFixed(2)}</td>
                <td className="num">{l.unit === 'm' ? (l.qty / 100).toFixed(2) : ''}</td>
                <td className="num">{(l.unitPricePaise / 100).toFixed(2)}</td>
                <td className="num">{(l.grossPaise / 100).toFixed(2)}</td>
                <td className="num">{l.discountBp ? bpToPct(l.discountBp) : ''}</td>
                <td className="num">{(lineNet(l) / 100).toFixed(2)}</td>
              </tr>
            ))}
            {Array.from({ length: padRows }, (_, i) => (
              <tr key={`pad-${i}`} className="pad" aria-hidden="true">
                <td colSpan={cols}>&nbsp;</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={brandCol ? 5 : 4}>SUB TOTAL</th>
              <th className="num">{pcs ? pcs.toFixed(2) : '0.00'}</th>
              <th className="num">{(cm / 100).toFixed(2)}</th>
              <th />
              <th className="num">{(b.grossPaise / 100).toFixed(2)}</th>
              <th className="num">{b.discountPaise ? `-${(b.discountPaise / 100).toFixed(2)}` : ''}</th>
              <th className="num">{(net / 100).toFixed(2)}</th>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="bb-mid">
        <div className="bb-bank">
          {bankParts.length || b.bankDetails ? (
            <div>
              <span className="bb-k">BANK:</span> {bankParts.length ? bankParts.join(' · ') : b.bankDetails}
            </div>
          ) : null}
          <div>
            <span className="bb-k">REMARKS:</span>{' '}
            {udhaar && b.customer ? `${money(udhaar.amountPaise)} on khata` : ''}
          </div>
        </div>
        <dl className="bb-sum">
          <dt>Total amount</dt>
          <dd>{money(b.grossPaise)}</dd>
          <dt>Less discount</dt>
          <dd>{b.discountPaise ? `−${money(b.discountPaise)}` : money(0)}</dd>
          <dt>Net amount</dt>
          <dd>{money(net)}</dd>
          {b.taxMode === 'excl' && b.isTaxInvoice
            ? rows.map((r) => <FragmentRow key={r.rateBp} label={`GST ${rate(r.rateBp)}`} value={money(r.cgst + r.sgst + r.igst)} />)
            : null}
          <dt>Round off</dt>
          <dd>{money(b.roundOffPaise)}</dd>
        </dl>
      </div>

      {b.isTaxInvoice && rows.length ? (
        <div className="bb-tax">
          {rows.map((r) =>
            inter ? (
              <div key={r.rateBp} className="bb-tax-line">
                <span>IGST @ {pctOf(r.rateBp)} on Taxable Value</span>
                <span className="num">{money(r.taxable)}</span>
                <span>=</span>
                <span className="num">{money(r.igst)}</span>
              </div>
            ) : (
              [
                <div key={`c${r.rateBp}`} className="bb-tax-line">
                  <span>CGST @ {pctOf(r.rateBp / 2)} on Taxable Value</span>
                  <span className="num">{money(r.taxable)}</span>
                  <span>=</span>
                  <span className="num">{money(r.cgst)}</span>
                </div>,
                <div key={`s${r.rateBp}`} className="bb-tax-line">
                  <span>SGST @ {pctOf(r.rateBp / 2)} on Taxable Value</span>
                  <span className="num">{money(r.taxable)}</span>
                  <span>=</span>
                  <span className="num">{money(r.sgst)}</span>
                </div>,
              ]
            ),
          )}
          {b.taxMode !== 'excl' ? <div className="bb-note">Prices are inclusive of GST.</div> : null}
        </div>
      ) : null}

      <div className="bb-total">
        <span>{b.taxMode === 'excl' ? 'GST added on the net amount' : ''}</span>
        <span>Invoice Value</span>
        <strong>{money(b.totalPaise)}</strong>
      </div>
      <div className="bb-words">{amountInWords(b.totalPaise).toUpperCase()}</div>
      {udhaar || prevBal > 0 ? (
        <dl className="bb-due">
          <dt>Previous balance</dt>
          <dd>{money(prevBal)}</dd>
          <dt>This bill on khata</dt>
          <dd>{money(udhaar?.amountPaise ?? 0)}</dd>
          <dt>Total due</dt>
          <dd>
            <strong>{money(prevBal + (udhaar?.amountPaise ?? 0))}</strong>
          </dd>
        </dl>
      ) : null}

      <div className="bb-foot">
        <div className="bb-terms">
          <div className="bb-k">TERMS &amp; CONDITIONS:-</div>
          <ol>
            {terms.map((t: string, i: number) => (
              <li key={i}>{t}</li>
            ))}
          </ol>
        </div>
        <div className="bb-for">FOR {String(b.businessName).toUpperCase()}</div>
      </div>
      <div className="bb-sign">
        <span>CHECKED BY</span>
        <span>DELIVERED BY</span>
        <span>RECEIVER&apos;S SIGNATURE</span>
        <span>AUTH. SIGN</span>
      </div>
      <div className="bb-thanks">Thank you for shopping with us · Please visit again</div>
    </div>
  );
}

function stateCodeOf(b: any): string | null {
  return b.store.stateCode ?? (b.store.gstin ? String(b.store.gstin).slice(0, 2) : null);
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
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
  // The A4 tax invoice is the default; an 80 mm thermal receipt is one tap away.
  // Phones show the narrow receipt; a PC or tablet shows the A4 invoice.
  const shown = format ?? (window.matchMedia?.('(max-width: 760px)').matches ? 'receipt' : 'a4');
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
        <button type="button" className={shown === 'a4' ? 'on' : ''} aria-pressed={shown === 'a4'} onClick={() => pickFormat('a4')}>
          A4 invoice
        </button>
        <button type="button" className={shown === 'receipt' ? 'on' : ''} aria-pressed={shown === 'receipt'} onClick={() => pickFormat('receipt')}>
          Receipt (80 mm)
        </button>
      </div>
      <div className={shown === 'a4' ? 'bill-layout bill-layout-a4' : 'bill-layout'}>
        <div translate="no" className={`card print-area ${shown === 'a4' ? 'print-a4' : ''}`}>{shown === 'a4' ? <InvoiceA4 bill={b} /> : <Receipt bill={b} />}</div>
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
