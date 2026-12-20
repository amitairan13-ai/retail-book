import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, newKey, post, qs } from '../api';
import { useSession } from '../session';
import { Alert, Button, Field, Loading, Modal, PageHead, Select, errorText, useAction, useDebounced, useLoad } from '../components/ui';
import { PurchaseTabs } from './Purchases';
import { bpToPct, dateOnly, metresToCm, money, paiseToInput, qtyText, rate, todayIst, toPaise, type Unit } from '../format';
import { computePurchase, earningPerUnit, pctToBp, priceFromMarkup, type PurchaseTotals } from '../../../server/src/gst';
import { stateName } from '../../../server/src/states';
import { SUPPLIER_GST_RATES, SupplierForm } from './Suppliers';

interface Line {
  key: string;
  productId: string | null;
  name: string;
  variant: string;
  unit: Unit;
  hsn: string;
  qty: string;
  rate: string;
  gst: string; // basis points as text
}

const blankLine = (gst: number): Line => ({ key: newKey(), productId: null, name: '', variant: '', unit: 'pc', hsn: '', qty: '', rate: '', gst: String(gst) });
const isBlank = (l: Line) => !l.name.trim() && !l.qty && !l.rate && !l.hsn;
const lineQty = (l: Line) => (l.unit === 'm' ? metresToCm(l.qty) : /^\d{1,7}$/.test(l.qty.trim()) && Number(l.qty) > 0 ? Number(l.qty) : null);

/** Enter moves to the next field, like the counter software shops are used to. */
function enterMovesOn(e: KeyboardEvent<HTMLElement>, onEmptyName?: () => void) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (onEmptyName && (e.target as HTMLInputElement).value.trim() === '') {
    onEmptyName();
    return;
  }
  const all = Array.from(document.querySelectorAll<HTMLElement>('[data-nav]'));
  const i = all.indexOf(e.currentTarget);
  all[i + 1]?.focus();
}

export function NewPurchaseBillPage() {
  const { storeId, stores } = useSession();
  const navigate = useNavigate();
  const suppliers = useLoad(() => get('/suppliers'), []);
  const [supplierId, setSupplierId] = useState('');
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(todayIst());
  const [lines, setLines] = useState<Line[]>([blankLine(500)]);
  const [hasDiscount, setHasDiscount] = useState<'yes' | 'no' | null>(null);
  const [discount, setDiscount] = useState('');
  const [printed, setPrinted] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [saved, setSaved] = useState<any | null>(null);
  const [key] = useState(newKey);
  const { busy, error, setError, run } = useAction();
  const discountYes = useRef<HTMLButtonElement>(null);

  const supplier = (suppliers.data?.suppliers ?? []).find((s: any) => s.id === supplierId);
  const store = stores.find((s) => s.id === storeId);
  const storeState = store?.gstin ? store.gstin.slice(0, 2) : store?.stateCode ?? null;
  const interState = !!supplier?.stateCode && !!storeState && supplier.stateCode !== storeState;

  // Supplier picked: their GST rate fills every line still on the old default.
  const pickSupplier = (id: string) => {
    const old = supplier?.gstRateBp ?? 500;
    const next = (suppliers.data?.suppliers ?? []).find((s: any) => s.id === id);
    setSupplierId(id);
    if (next) setLines((ls) => ls.map((l) => (l.gst === String(old) ? { ...l, gst: String(next.gstRateBp) } : l)));
  };

  const filled = lines.filter((l) => !isBlank(l));
  const discountBp = hasDiscount === 'yes' ? pctToBp(discount) : 0;
  const calc = useMemo((): { t: PurchaseTotals | null; problem: string | null } => {
    if (!filled.length) return { t: null, problem: null };
    for (const [i, l] of filled.entries()) {
      if (!l.name.trim()) return { t: null, problem: `Row ${i + 1}: enter the item name.` };
      if (!/^\d{4,8}$/.test(l.hsn)) return { t: null, problem: `Row ${i + 1}: HSN code is required (4 to 8 digits).` };
      if (!lineQty(l)) return { t: null, problem: `Row ${i + 1}: ${l.unit === 'm' ? 'enter the metres, e.g. 60 or 42.5' : 'pieces must be a whole number'}.` };
      if (!(toPaise(l.rate) ?? 0)) return { t: null, problem: `Row ${i + 1}: enter the rate before GST.` };
    }
    if (discountBp === null) return { t: null, problem: 'Discount must be a % between 0 and 100.' };
    try {
      const t = computePurchase(
        filled.map((l) => ({ qty: lineQty(l)!, unit: l.unit, ratePaise: toPaise(l.rate)!, gstRateBp: Number(l.gst) })),
        discountBp,
        interState,
      );
      return { t, problem: null };
    } catch (e) {
      return { t: null, problem: errorText(e) };
    }
  }, [filled, discountBp, interState]);
  const t = calc.t;
  const printedPaise = printed ? toPaise(printed) : null;
  const matches = t && printedPaise !== null && printed !== '' ? Math.abs(printedPaise - t.total) <= 100 : null;

  // Always keep one empty row at the bottom for the next item.
  useEffect(() => {
    if (!isBlank(lines[lines.length - 1]!)) setLines((ls) => [...ls, blankLine(supplier?.gstRateBp ?? 500)]);
  }, [lines, supplier?.gstRateBp]);

  const setLine = (k: string, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));

  const review = () => {
    setError(null);
    if (!supplierId) return setError('Choose the supplier first.');
    if (!billNo.trim()) return setError("Enter the supplier's bill number.");
    if (!filled.length) return setError('Add at least one item.');
    if (calc.problem) return setError(calc.problem);
    if (hasDiscount === null) return setError('Answer "Did you get a discount on this bill?"');
    if (printedPaise === null && printed !== '') return setError('Check the total printed on their bill.');
    if (matches === false && !window.confirm(`This works out to ${money(t!.total)} but their bill says ${money(printedPaise!)}. Save anyway?`)) return;
    setConfirming(true);
  };

  const save = () =>
    void run(async () => {
      const res = await post('/purchase-bills', {
        storeId,
        idempotencyKey: key,
        supplierId,
        supplierBillNo: billNo.trim(),
        supplierBillDate: billDate,
        discountBp: discountBp ?? 0,
        printedTotalPaise: printed ? printedPaise : null,
        acceptMismatch: matches === false,
        lines: filled.map((l) => ({ productId: l.productId, name: l.name.trim(), variant: l.variant.trim(), unit: l.unit, hsn: l.hsn, qty: lineQty(l), ratePaise: toPaise(l.rate), gstRateBp: Number(l.gst) })),
      });
      setConfirming(false);
      setSaved(res.purchase);
    });

  if (saved) {
    return (
      <PricingStep
        purchase={saved}
        onDone={() => navigate(`/labels?purchase=${saved.id}`)}
        onSkip={() => navigate(`/purchases/${saved.id}`)}
      />
    );
  }

  const pcs = filled.filter((l) => l.unit === 'pc').reduce((a, l) => a + (lineQty(l) ?? 0), 0);
  const cm = filled.filter((l) => l.unit === 'm').reduce((a, l) => a + (lineQty(l) ?? 0), 0);

  return (
    <div>
      <PageHead title="Purchase" />
      <PurchaseTabs />
      <div className="card">
        <h2 className="sec-title">
          <span className="sec-no">1</span> Supplier &amp; bill details
        </h2>
        <div className="purchase-head">
          <div>
            <Select label="Supplier" value={supplierId} onChange={(e) => pickSupplier(e.target.value)}>
              <option value="">Choose supplier</option>
              {(suppliers.data?.suppliers ?? [])
                .filter((s: any) => s.active || s.id === supplierId)
                .map((s: any) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </Select>
            <button className="link" type="button" onClick={() => setAddingSupplier(true)}>
              + New supplier
            </button>
          </div>
          <Field label="Supplier GSTIN" value={supplier?.gstin ?? ''} readOnly placeholder="From supplier ledger" />
          <Field label="Their bill no." value={billNo} maxLength={40} onChange={(e) => setBillNo(e.target.value)} />
          <Field label="Bill date" type="date" value={billDate} max={todayIst()} onChange={(e) => setBillDate(e.target.value)} />
          <div className="ledger-chip" aria-live="polite">
            {supplier ? (
              <>
                <span className="muted small">From supplier ledger</span>
                <strong>
                  GST {rate(supplier.gstRateBp)} · {interState ? 'Other state → IGST' : 'Same state → CGST + SGST'}
                </strong>
                <span className="muted small">{stateName(supplier.stateCode) || 'State not set'}</span>
              </>
            ) : (
              <span className="muted small">Choose a supplier: GST and IGST/CGST fill in from their ledger.</span>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="sec-title">
          <span className="sec-no">2</span> Items
        </h2>
        <div className="table-wrap">
          <table className="edit-table purchase-lines">
            <thead>
              <tr>
                <th>Item name</th>
                <th>Size / colour / design</th>
                <th>Sold by</th>
                <th>HSN</th>
                <th className="num">Qty</th>
                <th className="num">Rate (before GST)</th>
                <th className="num">GST %</th>
                <th className="num">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const idx = filled.indexOf(l);
                return (
                  <tr key={l.key}>
                    <td>
                      <NameInput
                        line={l}
                        supplierId={supplierId}
                        onChange={(p) => setLine(l.key, p)}
                        onKeyDown={(e) => enterMovesOn(e, i === lines.length - 1 && filled.length > 0 ? () => (hasDiscount === null ? discountYes.current?.focus() : undefined) : undefined)}
                      />
                    </td>
                    <td>
                      <input data-nav aria-label={`Size, colour or design, row ${i + 1}`} value={l.variant} maxLength={40} placeholder="e.g. M Navy" onChange={(e) => setLine(l.key, { variant: e.target.value })} onKeyDown={(e) => enterMovesOn(e)} />
                    </td>
                    <td>
                      <div className="seg" role="group" aria-label={`Sold by, row ${i + 1}`}>
                        {(['pc', 'm'] as const).map((u) => (
                          <button
                            key={u}
                            type="button"
                            data-nav
                            className={l.unit === u ? 'on' : ''}
                            aria-pressed={l.unit === u}
                            disabled={!!l.productId && l.unit !== u}
                            title={l.productId && l.unit !== u ? 'This item is fixed to its unit' : undefined}
                            onClick={() => setLine(l.key, { unit: u })}
                            onKeyDown={(e) => enterMovesOn(e)}
                          >
                            {u === 'pc' ? 'Piece' : 'Metre'}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td>
                      <input data-nav aria-label={`HSN, row ${i + 1}`} inputMode="numeric" maxLength={8} value={l.hsn} onChange={(e) => setLine(l.key, { hsn: e.target.value.replace(/\D/g, '') })} onKeyDown={(e) => enterMovesOn(e)} />
                    </td>
                    <td className="num">
                      <input
                        data-nav
                        aria-label={`Quantity, row ${i + 1}`}
                        inputMode={l.unit === 'm' ? 'decimal' : 'numeric'}
                        value={l.qty}
                        placeholder={l.unit === 'm' ? 'metres' : 'pieces'}
                        onChange={(e) => setLine(l.key, { qty: l.unit === 'm' ? e.target.value : e.target.value.replace(/\D/g, '') })}
                        onKeyDown={(e) => enterMovesOn(e)}
                      />
                    </td>
                    <td className="num">
                      <input data-nav aria-label={`Rate before GST, row ${i + 1}`} inputMode="decimal" value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value })} onKeyDown={(e) => enterMovesOn(e)} />
                    </td>
                    <td className="num">
                      <select data-nav aria-label={`GST %, row ${i + 1}`} value={l.gst} onChange={(e) => setLine(l.key, { gst: e.target.value })} onKeyDown={(e) => enterMovesOn(e)}>
                        {[...new Set([...SUPPLIER_GST_RATES, Number(l.gst)])].map((r) => (
                          <option key={r} value={r}>
                            {rate(r)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="num">{idx >= 0 && t ? money(t.lines[idx]!.gross) : ''}</td>
                    <td>
                      {!isBlank(l) ? (
                        <button className="icon-btn" aria-label={`Remove row ${i + 1}`} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>
                          ×
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          Press Enter to move across: name → size → piece/metre → HSN → qty → rate → GST. Enter on an empty name goes to the discount question. HSN and piece/metre are saved on the item for
          every future bill.
        </p>
      </div>

      <div className="purchase-foot">
        <div className={`card ${hasDiscount === null && filled.length ? 'attention' : ''}`}>
          <h2 className="sec-title">
            <span className="sec-no">3</span> Discount &amp; check
          </h2>
          <p className="q-line">
            <strong>Did you get a discount on this bill?</strong>
          </p>
          <div className="seg big-seg" role="group" aria-label="Discount on this bill">
            <button ref={discountYes} type="button" className={hasDiscount === 'yes' ? 'on' : ''} aria-pressed={hasDiscount === 'yes'} onClick={() => setHasDiscount('yes')}>
              Yes
            </button>
            <button type="button" className={hasDiscount === 'no' ? 'on' : ''} aria-pressed={hasDiscount === 'no'} onClick={() => setHasDiscount('no')}>
              No
            </button>
          </div>
          <div className="grid2">
            {hasDiscount === 'yes' ? <Field label="Discount % as on the bill" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} autoFocus /> : null}
            <Field label="Total printed on their bill ₹" inputMode="decimal" value={printed} onChange={(e) => setPrinted(e.target.value)} />
          </div>
          {matches === true ? <div className="alert alert-success">✓ Matches the supplier's bill</div> : null}
          {matches === false ? (
            <div className="alert alert-warn">
              Does not match: this works out to {money(t!.total)}, their bill says {money(printedPaise!)}. Check rates, quantities and discount.
            </div>
          ) : null}
        </div>
        <div className="card">
          <h2>Purchase summary</h2>
          <dl className="totals">
            <dt>Items</dt>
            <dd>{[pcs ? `${pcs} pc` : '', cm ? qtyText(cm, 'm') : ''].filter(Boolean).join(' + ') || '–'}</dd>
            <dt>Gross amount</dt>
            <dd>{t ? money(t.gross) : '–'}</dd>
            {t && t.discount > 0 ? (
              <>
                <dt>Less discount {bpToPct(discountBp ?? 0)}%</dt>
                <dd>−{money(t.discount)}</dd>
              </>
            ) : null}
            <dt>Taxable value</dt>
            <dd>{t ? money(t.net) : '–'}</dd>
            {t ? (
              interState ? (
                <>
                  <dt>IGST</dt>
                  <dd>{money(t.igst)}</dd>
                </>
              ) : (
                <>
                  <dt>CGST</dt>
                  <dd>{money(t.cgst)}</dd>
                  <dt>SGST</dt>
                  <dd>{money(t.sgst)}</dd>
                </>
              )
            ) : null}
            {t && t.roundOff ? (
              <>
                <dt>Round off</dt>
                <dd>{money(t.roundOff)}</dd>
              </>
            ) : null}
            <dt className="grand">Bill total</dt>
            <dd className="grand">{t ? money(t.total) : '–'}</dd>
          </dl>
          {calc.problem && filled.length ? <p className="field-error">{calc.problem}</p> : null}
          <Alert>{error}</Alert>
          <Button className="wide big" onClick={review} disabled={busy}>
            Save purchase
          </Button>
        </div>
      </div>

      {confirming && t ? (
        <Modal title="Add these to stock?" onClose={() => setConfirming(false)}>
          <ul className="plain confirm-list">
            {filled.map((l) => (
              <li key={l.key}>
                <span>
                  {l.name}
                  {l.variant ? ` · ${l.variant}` : ''} <span className="muted">· HSN {l.hsn}</span>
                </span>
                <strong>+{qtyText(lineQty(l)!, l.unit)}</strong>
              </li>
            ))}
          </ul>
          <p className="muted">
            {[pcs ? `${pcs} pieces` : '', cm ? `${qtyText(cm, 'm').replace(' m', ' metres')} of fabric` : ''].filter(Boolean).join(' and ')}, bill total {money(t.total)}. Next you set the selling price and
            discount for each, then print barcodes.
          </p>
          <Alert>{error}</Alert>
          <div className="modal-actions">
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              No, check again
            </Button>
            <Button busy={busy} onClick={save}>
              Yes, add to stock
            </Button>
          </div>
        </Modal>
      ) : null}

      {addingSupplier ? (
        <SupplierForm
          supplier={null}
          onClose={() => setAddingSupplier(false)}
          onSaved={(s) => {
            setAddingSupplier(false);
            suppliers.setData({ suppliers: [...(suppliers.data?.suppliers ?? []), s] });
            pickSupplier(s.id);
            // pickSupplier reads the list before this update lands, so apply the rate directly too.
            setLines((ls) => ls.map((l) => (isBlank(l) || l.gst === '500' ? { ...l, gst: String(s.gstRateBp) } : l)));
          }}
        />
      ) : null}
    </div>
  );
}

/** Item name with suggestions from items already bought; picking one fills HSN, unit and GST. */
function NameInput({ line, supplierId, onChange, onKeyDown }: { line: Line; supplierId: string; onChange: (p: Partial<Line>) => void; onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void }) {
  const dq = useDebounced(line.name, 250);
  const [items, setItems] = useState<any[]>([]);
  const listId = `sugg-${line.key}`;
  useEffect(() => {
    let live = true;
    if (dq.trim().length < 2) {
      setItems([]);
      return;
    }
    get(`/purchase-bills/item-suggestions${qs({ q: dq.trim(), supplierId: supplierId || undefined })}`)
      .then((r) => live && setItems(r.items))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [dq, supplierId]);
  return (
    <>
      <input
        data-nav
        aria-label="Item name"
        list={listId}
        value={line.name}
        maxLength={160}
        onKeyDown={onKeyDown}
        onChange={(e) => {
          const name = e.target.value;
          const hit = items.find((it) => it.name.toLowerCase() === name.trim().toLowerCase() && (!supplierId || it.supplierId === supplierId));
          if (hit) onChange({ name, productId: hit.id, hsn: hit.hsn || line.hsn, unit: hit.unit, gst: String(hit.gstRateBp) });
          else onChange({ name, productId: null });
        }}
      />
      <datalist id={listId}>
        {items.map((it) => (
          <option key={it.id} value={it.name}>
            {it.unit === 'm' ? 'by metre' : 'per piece'} · HSN {it.hsn}
          </option>
        ))}
      </datalist>
    </>
  );
}

/** "Set selling price & discount" for every item of a purchase; then labels. */
export function PricingStep({ purchase, onDone, onSkip }: { purchase: any; onDone: () => void; onSkip: () => void }) {
  const { me } = useSession();
  const taxMode = me?.org.taxMode === 'excl' ? 'excl' : 'incl';
  const [rows, setRows] = useState<Record<string, { price: string; disc: string }>>(() =>
    Object.fromEntries(purchase.lines.map((l: any) => [l.variantId, { price: l.pricePaise ? paiseToInput(l.pricePaise) : '', disc: l.maxDiscountBp ? bpToPct(l.maxDiscountBp) : '' }])),
  );
  const [markup, setMarkup] = useState('');
  const { busy, error, run } = useAction();
  // The same item can appear on two lines: price it once.
  const lines: any[] = [...new Map(purchase.lines.map((l: any) => [l.variantId, l])).values()];
  const applyMarkup = () => {
    const bp = pctToBp(markup);
    if (bp === null) return;
    setRows((r) => {
      const next = { ...r };
      for (const l of lines) next[l.variantId] = { ...next[l.variantId]!, price: paiseToInput(priceFromMarkup(l.costPaise, bp, l.gstRateBp, taxMode)) };
      return next;
    });
  };
  return (
    <div>
      <PageHead title="Set selling price & discount">
        <Button variant="ghost" onClick={onSkip}>
          Do it later
        </Button>
      </PageHead>
      <Alert kind="success">
        Added to stock · Purchase P-{purchase.purchaseNo} · {money(purchase.totalPaise)}
      </Alert>
      <div className="card">
        <p className="muted">
          Cost is from the supplier's bill{purchase.discountBp ? `, after the ${bpToPct(purchase.discountBp)}% bill discount` : ''}, before GST. Type your selling price
          {taxMode === 'incl' ? ' (including GST)' : ' (GST is added at billing)'}; what you earn updates as you type.
        </p>
        <div className="markup-row">
          <Field label="Same markup on cost for all %" inputMode="decimal" value={markup} onChange={(e) => setMarkup(e.target.value)} hint="Prices round up to the next ₹10" />
          <Button variant="secondary" onClick={applyMarkup} disabled={pctToBp(markup) === null || markup === ''}>
            Apply to all
          </Button>
        </div>
        <div className="table-wrap">
          <table className="edit-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>HSN · GST</th>
                <th className="num">Cost</th>
                <th className="num">Selling price{taxMode === 'incl' ? ' (incl. GST)' : ''}</th>
                <th className="num">Max discount %</th>
                <th className="num">You earn after discount</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l: any) => {
                const r = rows[l.variantId]!;
                const price = toPaise(r.price);
                const disc = pctToBp(r.disc);
                const e = price && disc !== null ? earningPerUnit(price, disc, l.gstRateBp, l.costPaise, taxMode) : null;
                const per = l.unit === 'm' ? ' /m' : ' /pc';
                return (
                  <tr key={l.variantId}>
                    <td>
                      {l.name}
                      {l.variant ? <span className="muted"> · {l.variant}</span> : null}
                      <div className="muted small">{qtyText(l.qty, l.unit)}</div>
                    </td>
                    <td className="small">
                      {l.hsn} · {rate(l.gstRateBp)}
                    </td>
                    <td className="num">
                      {money(l.costPaise)}
                      {per}
                    </td>
                    <td className="num">
                      <input aria-label={`Selling price of ${l.name} ${l.variant}`} inputMode="decimal" value={r.price} onChange={(ev) => setRows({ ...rows, [l.variantId]: { ...r, price: ev.target.value } })} />
                    </td>
                    <td className="num">
                      <input aria-label={`Max discount of ${l.name} ${l.variant}`} inputMode="decimal" value={r.disc} placeholder="0" onChange={(ev) => setRows({ ...rows, [l.variantId]: { ...r, disc: ev.target.value } })} />
                    </td>
                    <td className="num">
                      {e ? (
                        <>
                          <strong className={e.earn < 0 ? 'danger-text' : ''}>
                            {money(e.earn)}
                            {per}
                          </strong>
                          <div className="muted small">sells at {money(e.sellsAt)}</div>
                        </>
                      ) : (
                        '–'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Alert>{error}</Alert>
        <div className="form-actions">
          <Button
            busy={busy}
            onClick={() =>
              void run(async () => {
                const items = lines.map((l: any) => {
                  const r = rows[l.variantId]!;
                  const price = toPaise(r.price);
                  const disc = pctToBp(r.disc);
                  if (!price) throw new Error(`Enter a selling price for ${l.name} ${l.variant}.`);
                  if (disc === null) throw new Error(`Max discount for ${l.name} must be 0 to 100%.`);
                  return { variantId: l.variantId, pricePaise: price, maxDiscountBp: disc };
                });
                const losing = items.filter((it, i) => earningPerUnit(it.pricePaise, it.maxDiscountBp, lines[i].gstRateBp, lines[i].costPaise, taxMode).earn < 0);
                if (losing.length && !window.confirm(`${losing.length} item(s) would sell below cost at the max discount. Save anyway?`)) return;
                await post('/variants/pricing', { items });
                onDone();
              })
            }
          >
            Save prices & print labels
          </Button>
        </div>
      </div>
    </div>
  );
}

export function PurchaseBillPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useLoad(() => get(`/purchase-bills/${id}`), [id]);
  const [pricing, setPricing] = useState(false);
  if (loading && !data) return <Loading />;
  if (error) return <Alert onRetry={reload}>{error}</Alert>;
  const p = data!.purchase;
  if (pricing) return <PricingStep purchase={p} onDone={() => navigate(`/labels?purchase=${p.id}`)} onSkip={() => setPricing(false)} />;
  const unpriced = p.lines.filter((l: any) => !l.pricePaise).length;
  return (
    <div>
      <PageHead title={p.purchaseNo ? `Purchase P-${p.purchaseNo}` : 'Purchase'}>
        <Button variant="secondary" onClick={() => setPricing(true)}>
          Set selling prices
        </Button>
        <Link className="btn btn-secondary" to={`/labels?purchase=${p.id}`}>
          Print labels
        </Link>
      </PageHead>
      {unpriced ? <Alert kind="warn">{unpriced} item(s) have no selling price yet, so they cannot be billed.</Alert> : null}
      <p className="muted">
        {[p.supplierName, p.supplierBillNo && `Their bill ${p.supplierBillNo}`, p.supplierBillDate && dateOnly(p.supplierBillDate), p.interState ? 'IGST' : 'CGST + SGST']
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th>Barcode</th>
              <th>HSN</th>
              <th className="num">Qty</th>
              <th className="num">Rate</th>
              <th className="num">GST</th>
              <th className="num">Cost</th>
              <th className="num">Selling price</th>
            </tr>
          </thead>
          <tbody>
            {p.lines.map((l: any, i: number) => (
              <tr key={i}>
                <td>
                  {l.name}
                  {l.variant ? <span className="muted"> · {l.variant}</span> : null}
                </td>
                <td className="mono">{l.barcode}</td>
                <td>{l.hsn}</td>
                <td className="num">{qtyText(l.qty, l.unit)}</td>
                <td className="num">{l.ratePaise != null ? money(l.ratePaise) : '–'}</td>
                <td className="num">{rate(l.gstRateBp)}</td>
                <td className="num">{money(l.costPaise)}</td>
                <td className="num">{l.pricePaise ? money(l.pricePaise) : <span className="badge">not set</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.grossPaise ? (
        <div className="card narrow">
          <dl className="totals">
            <dt>Gross amount</dt>
            <dd>{money(p.grossPaise)}</dd>
            {p.discountPaise ? (
              <>
                <dt>Less discount {bpToPct(p.discountBp)}%</dt>
                <dd>−{money(p.discountPaise)}</dd>
              </>
            ) : null}
            <dt>Net amount</dt>
            <dd>{money(p.netPaise)}</dd>
            <dt>{p.interState ? 'IGST' : 'CGST + SGST'}</dt>
            <dd>{money(p.igstPaise + p.cgstPaise + p.sgstPaise)}</dd>
            {p.roundOffPaise ? (
              <>
                <dt>Round off</dt>
                <dd>{money(p.roundOffPaise)}</dd>
              </>
            ) : null}
            <dt className="grand">Bill total</dt>
            <dd className="grand">{money(p.totalPaise)}</dd>
          </dl>
        </div>
      ) : null}
    </div>
  );
}

