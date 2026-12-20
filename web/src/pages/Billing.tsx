import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, get, newKey, post, qs } from '../api';
import { useSession, useStore } from '../session';
import { Alert, Button, Modal, errorText, useAction, useDebounced } from '../components/ui';
import { methodName, money, paiseToInput, rate, toPaise, variantLabel } from '../format';
import { computeBill, type BillTotals, type GstMode } from '../../../server/src/gst';
import { Icon } from '../components/Icon';
import { CameraScanner, cameraScanSupported } from '../components/CameraScanner';

interface CartItem {
  variantId: string;
  productName: string;
  size: string;
  colour: string;
  sku: string;
  pricePaise: number;
  stock: number;
  gstMode: GstMode;
  gstRateBp: number | null;
  qty: number;
  discount: string; // rupees as typed
}

interface Cart {
  key: string;
  items: CartItem[];
  billDiscount: string;
  mobile: string;
  customerName: string;
  b2b: boolean;
  buyerGstin: string;
  buyerName: string;
  heldAt?: string;
  pay: { cash: string; upi: string; card: string; credit: string; creditNo: string; upiRef: string; cardRef: string; udhaar: string };
}

const emptyPay = { cash: '', upi: '', card: '', credit: '', creditNo: '', upiRef: '', cardRef: '', udhaar: '' };
const emptyCart = (): Cart => ({ key: newKey(), items: [], billDiscount: '', mobile: '', customerName: '', b2b: false, buyerGstin: '', buyerName: '', pay: { ...emptyPay } });
const GSTIN_RE = /^\d{2}[A-Z0-9]{13}$/;
const MAX_HELD = 10;

/** Saved carts come from older app versions too: fill in anything missing so nothing crashes. */
function normaliseCart(raw: any): Cart {
  const base = emptyCart();
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return base;
  return { ...base, ...raw, pay: { ...emptyPay, ...(raw.pay ?? {}) } };
}

/** Bills put on hold stay on this device (per store) until resumed, even after a reload. */
function useHeldCarts(storeId: string | null) {
  const storageKey = `rb.held.${storeId}`;
  const read = (): Cart[] => {
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(raw) ? raw.map(normaliseCart).filter((c) => c.items.length > 0) : [];
    } catch {
      return [];
    }
  };
  const [held, setHeld] = useState<Cart[]>(read);
  useEffect(() => setHeld(read()), [storageKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (next: Cart[]) => {
    setHeld(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* storage full: still held in memory for this session */
    }
  };
  return [held, save] as const;
}

/** The cart survives a page reload or a crash, so a half-billed customer is never lost. */
function useSavedCart(storeId: string | null) {
  const storageKey = `rb.cart.${storeId}`;
  const [cart, setCart] = useState<Cart>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return normaliseCart(JSON.parse(raw));
    } catch {
      /* ignore broken saved cart */
    }
    return emptyCart();
  });
  const loadedFor = useRef(storageKey);
  useEffect(() => {
    if (loadedFor.current !== storageKey) {
      loadedFor.current = storageKey;
      try {
        const raw = localStorage.getItem(storageKey);
        setCart(raw ? normaliseCart(JSON.parse(raw)) : emptyCart());
      } catch {
        setCart(emptyCart());
      }
      return;
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(cart));
    } catch {
      /* storage full: cart still works in memory */
    }
  }, [cart, storageKey]);
  return [cart, setCart] as const;
}

export function BillingPage() {
  const { storeId } = useSession();
  const store = useStore();
  const navigate = useNavigate();
  const [cart, setCart] = useSavedCart(storeId);
  const [scan, setScan] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [customer, setCustomer] = useState<{ id: string; name: string; khataBalancePaise: number } | null | 'new'>(null);
  const [held, setHeld] = useHeldCarts(storeId);
  const [showHeld, setShowHeld] = useState(false);
  const printAfterRef = useRef(false);
  const [camera, setCamera] = useState(false);
  const mobileRef = useRef<HTMLInputElement>(null);
  const payRef = useRef<HTMLHeadingElement>(null);
  const completeRef = useRef<() => void>(() => {});
  const payAllRef = useRef<(m: 'cash' | 'upi' | 'card') => void>(() => {});
  const scanRef = useRef<HTMLInputElement>(null);
  const sale = useAction();
  const debounced = useDebounced(search, 250);

  // F2 jumps to the scan box from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        scanRef.current?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        mobileRef.current?.focus();
      } else if (e.key === 'F8') {
        e.preventDefault();
        payAllRef.current('cash');
      } else if (e.key === 'F9' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        completeRef.current();
      } else if (e.key === 'F10') {
        // Save and print in one key, as on the spec's counter screen.
        e.preventDefault();
        printAfterRef.current = true;
        completeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    scanRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    let live = true;
    if (debounced.trim().length < 2) {
      setResults([]);
      return;
    }
    get(`/variants/search${qs({ q: debounced.trim(), storeId })}`)
      .then((r) => live && setResults(r.variants))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [debounced, storeId]);

  // Look up the customer as soon as a full mobile number is typed.
  useEffect(() => {
    let live = true;
    if (!/^[6-9]\d{9}$/.test(cart.mobile)) {
      setCustomer(null);
      return;
    }
    get(`/customers/by-mobile/${cart.mobile}`)
      .then((r) => {
        if (!live) return;
        setCustomer({ id: r.customer.id, name: r.customer.name, khataBalancePaise: r.customer.khataBalancePaise ?? 0 });
        setCart((c) => ({
          ...c,
          customerName: c.customerName || r.customer.name || '',
          // A known business buyer: fill their GSTIN so B2B is one tap.
          buyerGstin: c.buyerGstin || r.customer.gstin || '',
          buyerName: c.buyerName || r.customer.businessName || '',
        }));
      })
      .catch((e) => live && setCustomer(e instanceof ApiError && e.status === 404 ? 'new' : null));
    return () => {
      live = false;
    };
  }, [cart.mobile, setCart]);

  const addVariant = (v: any) => {
    setCart((c) => {
      const existing = c.items.find((i) => i.variantId === v.id);
      if (existing) return { ...c, items: c.items.map((i) => (i.variantId === v.id ? { ...i, qty: i.qty + 1 } : i)) };
      const item: CartItem = {
        variantId: v.id,
        productName: v.productName,
        size: v.size,
        colour: v.colour,
        sku: v.sku,
        pricePaise: v.pricePaise,
        stock: v.stock,
        gstMode: v.gstMode,
        gstRateBp: v.gstRateBp,
        qty: 1,
        discount: '',
      };
      return { ...c, items: [...c.items, item] };
    });
  };

  const addByCode = async (code: string) => {
    setScanError(null);
    try {
      const r = await get(`/variants/lookup${qs({ code, storeId })}`);
      addVariant(r.variant);
    } catch (err) {
      setScanError(`${code}: ${errorText(err)}`);
    }
  };

  const onScan = async (e: FormEvent) => {
    e.preventDefault();
    const code = scan.trim();
    if (!code) return;
    setScan('');
    await addByCode(code);
    // Return to the scan box for the next item, but never steal focus if the cashier has
    // already moved on (e.g. started typing the cash amount while the lookup was running).
    const active = document.activeElement;
    if (!active || active === document.body || active === scanRef.current) scanRef.current?.focus();
  };

  const updateItem = (id: string, patch: Partial<CartItem>) => setCart((c) => ({ ...c, items: c.items.map((i) => (i.variantId === id ? { ...i, ...patch } : i)) }));
  const removeItem = (id: string) => setCart((c) => ({ ...c, items: c.items.filter((i) => i.variantId !== id) }));

  const storeState = store?.gstin ? store.gstin.slice(0, 2) : null;
  const buyerGstin = cart.buyerGstin.trim().toUpperCase();
  const buyerOk = !cart.b2b || (GSTIN_RE.test(buyerGstin) && cart.buyerName.trim().length > 0);
  const interState = !!store?.gstin && cart.b2b && GSTIN_RE.test(buyerGstin) && !!storeState && buyerGstin.slice(0, 2) !== storeState;

  // Live totals with exactly the same maths the server uses.
  const calc = useMemo((): { totals: BillTotals | null; error: string | null } => {
    if (cart.items.length === 0) return { totals: null, error: null };
    const lineDisc = cart.items.map((i) => toPaise(i.discount));
    const billDisc = toPaise(cart.billDiscount);
    if (lineDisc.some((d) => d === null) || billDisc === null) return { totals: null, error: 'Check the discount amounts.' };
    try {
      return {
        totals: computeBill(
          cart.items.map((i, k) => ({ qty: i.qty, unitPricePaise: i.pricePaise, lineDiscountPaise: lineDisc[k]!, gstMode: i.gstMode, fixedRateBp: i.gstRateBp })),
          billDisc,
          !!store?.gstin,
          interState,
        ),
        error: null,
      };
    } catch (e) {
      return { totals: null, error: errorText(e) };
    }
  }, [cart.items, cart.billDiscount, store?.gstin, interState]);

  const totals = calc.totals;
  const paid = ['cash', 'upi', 'card', 'credit', 'udhaar'].map((k) => toPaise(cart.pay[k as 'cash'])) as (number | null)[];
  const validMobile = /^[6-9]\d{9}$/.test(cart.mobile);
  const udhaarPaise = toPaise(cart.pay.udhaar) ?? 0;
  const paidOk = paid.every((p) => p !== null);
  const paidSum = paid.reduce<number>((a, b) => a + (b ?? 0), 0);
  const due = totals?.total ?? 0;
  const remaining = due - paidSum;

  const payAll = (method: 'cash' | 'upi' | 'card') => setCart((c) => ({ ...c, pay: { ...emptyPay, upiRef: c.pay.upiRef, cardRef: c.pay.cardRef, [method]: paiseToInput(due) } }));

  const completeSale = () =>
    sale.run(async () => {
      if (!totals) throw new Error(calc.error ?? 'Add items first.');
      if (!paidOk) throw new Error('Check the payment amounts.');
      if (remaining !== 0) throw new Error(remaining > 0 ? `${money(remaining)} still to collect.` : `Payments are ${money(-remaining)} more than the bill.`);
      const credit = toPaise(cart.pay.credit) ?? 0;
      if (credit > 0 && !cart.pay.creditNo.trim()) throw new Error('Enter the credit note number.');
      if (cart.mobile && !validMobile) throw new Error('Customer mobile must be 10 digits, or leave it blank.');
      if (udhaarPaise > 0 && !validMobile) throw new Error('Udhaar needs the customer mobile number.');
      if (udhaarPaise > 0 && !cart.customerName.trim()) throw new Error('Enter the customer name for the khata.');
      if (cart.b2b && !GSTIN_RE.test(buyerGstin)) throw new Error('Enter the buyer GSTIN (15 characters), or switch to B2C.');
      if (cart.b2b && !cart.buyerName.trim()) throw new Error('Enter the buyer business name for the B2B invoice.');

      let customerId: string | null = null;
      if (cart.mobile) {
        const c = await post('/customers', { mobile: cart.mobile, name: cart.customerName.trim() });
        customerId = c.customer.id;
      }
      const payments = [
        { method: 'cash', amountPaise: toPaise(cart.pay.cash) ?? 0, reference: '' },
        { method: 'upi', amountPaise: toPaise(cart.pay.upi) ?? 0, reference: cart.pay.upiRef.trim() },
        { method: 'card', amountPaise: toPaise(cart.pay.card) ?? 0, reference: cart.pay.cardRef.trim() },
        { method: 'store_credit', amountPaise: credit, reference: cart.pay.creditNo.trim() },
        { method: 'udhaar', amountPaise: udhaarPaise, reference: '' },
      ].filter((p) => p.amountPaise > 0);
      // The same key is re-sent on retry, so a network hiccup can never create two bills.
      const res = await post('/bills', {
        storeId,
        idempotencyKey: cart.key,
        customerId,
        buyer: cart.b2b ? { gstin: buyerGstin, name: cart.buyerName.trim() } : null,
        lines: cart.items.map((i) => ({ variantId: i.variantId, qty: i.qty, discountPaise: toPaise(i.discount) ?? 0 })),
        billDiscountPaise: toPaise(cart.billDiscount) ?? 0,
        payments,
      });
      setCart(emptyCart());
      const print = printAfterRef.current;
      printAfterRef.current = false;
      navigate(`/bills/${res.bill.id}?new=1${print ? '&print=1' : ''}`);
    });

  completeRef.current = () => {
    if (totals && remaining === 0 && paidOk && buyerOk) void completeSale();
    else printAfterRef.current = false;
  };
  payAllRef.current = (m) => totals && payAll(m);

  const clearCart = () => {
    if (cart.items.length === 0 || window.confirm('Clear this bill?')) setCart(emptyCart());
  };

  // Hold: park this customer's bill and serve the next one. Resume brings it back exactly as it was.
  const holdCart = () => {
    if (cart.items.length === 0) return;
    if (held.length >= MAX_HELD) {
      window.alert(`You already have ${MAX_HELD} bills on hold. Finish or clear one first.`);
      return;
    }
    setHeld([...held, { ...cart, heldAt: new Date().toISOString() }]);
    setCart(emptyCart());
    scanRef.current?.focus();
  };
  const resumeHeld = (k: string) => {
    const pick = held.find((h) => h.key === k);
    if (!pick) return;
    const rest = held.filter((h) => h.key !== k);
    // The bill on screen is not lost: it swaps places with the one being resumed.
    setHeld(cart.items.length > 0 ? [...rest, { ...cart, heldAt: new Date().toISOString() }] : rest);
    setCart({ ...pick, heldAt: undefined });
    setShowHeld(false);
  };
  const dropHeld = (k: string) => {
    if (window.confirm('Delete this held bill?')) setHeld(held.filter((h) => h.key !== k));
  };

  return (
    <div className="billing">
      <section className="billing-main">
        <form onSubmit={onScan} className="scan-row">
          <label className="sr-only" htmlFor="scan">
            Scan barcode
          </label>
          <input id="scan" ref={scanRef} className="scan-input" placeholder="Scan barcode or type SKU, then Enter (F2)" value={scan} onChange={(e) => setScan(e.target.value)} autoComplete="off" />
          {cameraScanSupported() ? (
            <Button type="button" variant="secondary" onClick={() => setCamera(true)} aria-label="Scan with camera" title="Scan with camera">
              <Icon name="camera" />
            </Button>
          ) : null}
          <Button type="submit" variant="secondary" className="hide-sm">
            Add
          </Button>
        </form>
        {camera ? <CameraScanner onCode={addByCode} onClose={() => { setCamera(false); scanRef.current?.focus(); }} /> : null}
        <Alert>{scanError}</Alert>
        <div className="search-box with-icon">
          <Icon name="search" size={18} className="field-icon" />
          <label className="sr-only" htmlFor="item-search">
            Search items
          </label>
          <input id="item-search" placeholder="Or search by name, brand, SKU…" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
          {results.length > 0 ? (
            <ul className="search-results" role="listbox">
              {results.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => {
                      addVariant(v);
                      setSearch('');
                      setResults([]);
                      scanRef.current?.focus();
                    }}
                  >
                    <span>
                      <strong>{v.productName}</strong> {variantLabel(v)} <span className="muted">{v.sku}</span>
                    </span>
                    <span>
                      {money(v.pricePaise)} <span className={v.stock > 0 ? 'muted' : 'warn-text'}>· {v.stock} in stock</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {cart.items.length === 0 ? (
          <div className="empty empty-big">
            <Icon name="scan" size={40} />
            <strong>Scan an item to start a bill</strong>
            <span className="muted">Use a barcode scanner, {cameraScanSupported() ? 'the camera button, ' : ''}or search by name.</span>
            <span className="muted hide-sm small">Shortcuts: F2 scan · F4 customer · F8 all cash · F9 complete sale · F10 save &amp; print</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="cart cart-cards">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Price</th>
                  <th className="num">Qty</th>
                  <th className="num">Discount ₹</th>
                  <th className="num">GST</th>
                  <th className="num">Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {cart.items.map((i, k) => {
                  const line = totals?.lines[k];
                  return (
                    <tr key={i.variantId}>
                      <td className="cell-item">
                        <div className="item-name">{i.productName}</div>
                        <div className="muted small">
                          {variantLabel(i)} · {i.sku}
                          {i.qty > i.stock ? <span className="warn-text"> · only {i.stock} in stock</span> : null}
                        </div>
                      </td>
                      <td className="num" data-label="Price">{money(i.pricePaise)}</td>
                      <td className="num cell-qty" data-label="Qty">
                        <div className="qty">
                          <button type="button" aria-label={`One less ${i.productName}`} onClick={() => (i.qty > 1 ? updateItem(i.variantId, { qty: i.qty - 1 }) : removeItem(i.variantId))}>
                            −
                          </button>
                          <input
                            aria-label={`Quantity of ${i.productName}`}
                            inputMode="numeric"
                            value={i.qty}
                            onChange={(e) => {
                              const n = Number(e.target.value.replace(/\D/g, ''));
                              if (n >= 1 && n <= 9999) updateItem(i.variantId, { qty: n });
                            }}
                          />
                          <button type="button" aria-label={`One more ${i.productName}`} onClick={() => updateItem(i.variantId, { qty: Math.min(9999, i.qty + 1) })}>
                            +
                          </button>
                        </div>
                      </td>
                      <td className="num" data-label="Discount ₹">
                        <input className="money-input" aria-label={`Discount on ${i.productName}`} inputMode="decimal" value={i.discount} placeholder="0" onChange={(e) => updateItem(i.variantId, { discount: e.target.value })} />
                      </td>
                      <td className="num small" data-label="GST">{line ? rate(line.rateBp) : '–'}</td>
                      <td className="num cell-amount" data-label="Amount">{line ? money(line.net) : '–'}</td>
                      <td className="cell-remove">
                        <button type="button" className="icon-btn" aria-label={`Remove ${i.productName}`} onClick={() => removeItem(i.variantId)}>
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <aside className="billing-side card">
        <div className="side-head">
          <h2>Customer</h2>
          <div className="seg" role="group" aria-label="Bill type">
            <button type="button" className={!cart.b2b ? 'on' : ''} aria-pressed={!cart.b2b} onClick={() => setCart({ ...cart, b2b: false })}>
              B2C
            </button>
            <button type="button" className={cart.b2b ? 'on' : ''} aria-pressed={cart.b2b} onClick={() => setCart({ ...cart, b2b: true })}>
              B2B (GSTIN)
            </button>
          </div>
        </div>
        <div className="row2">
          <div className="field">
            <label htmlFor="cust-mobile">Mobile</label>
            <input id="cust-mobile" ref={mobileRef} inputMode="numeric" maxLength={10} placeholder="Optional" value={cart.mobile} onChange={(e) => setCart({ ...cart, mobile: e.target.value.replace(/\D/g, '') })} />
          </div>
          <div className="field">
            <label htmlFor="cust-name">Name</label>
            <input id="cust-name" value={cart.customerName} onChange={(e) => setCart({ ...cart, customerName: e.target.value })} placeholder={customer === 'new' ? 'New customer' : ''} />
          </div>
        </div>
        {customer === 'new' ? (
          <div className="field-hint">New customer. Saved with this bill.</div>
        ) : customer ? (
          <div className="field-hint">
            Returning customer.
            {customer.khataBalancePaise > 0 ? <span className="warn-text"> Owes {money(customer.khataBalancePaise)} on khata.</span> : null}
          </div>
        ) : null}
        {cart.b2b ? (
          <div className="b2b-box">
            <div className="row2">
              <div className="field">
                <label htmlFor="buyer-gstin">Buyer GSTIN</label>
                <input
                  id="buyer-gstin"
                  maxLength={15}
                  autoComplete="off"
                  value={cart.buyerGstin}
                  aria-invalid={cart.buyerGstin !== '' && !GSTIN_RE.test(buyerGstin) ? true : undefined}
                  onChange={(e) => setCart({ ...cart, buyerGstin: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                  placeholder="15 characters"
                />
              </div>
              <div className="field">
                <label htmlFor="buyer-name">Business name</label>
                <input id="buyer-name" maxLength={160} value={cart.buyerName} onChange={(e) => setCart({ ...cart, buyerName: e.target.value })} />
              </div>
            </div>
            {!store?.gstin ? (
              <div className="field-hint">Your store has no GSTIN, so this is a bill of supply with no GST.</div>
            ) : GSTIN_RE.test(buyerGstin) ? (
              <div className="field-hint">
                Place of supply: <strong>{interState ? `Other state (${buyerGstin.slice(0, 2)}) → IGST` : 'Same state → CGST + SGST'}</strong>
              </div>
            ) : cart.buyerGstin ? (
              <div className="field-error">GSTIN must be 15 characters, starting with the 2-digit state code.</div>
            ) : null}
          </div>
        ) : null}

        <h2>Bill</h2>
        <div className="field">
          <label htmlFor="bill-disc">Bill discount ₹</label>
          <input id="bill-disc" inputMode="decimal" placeholder="0" value={cart.billDiscount} onChange={(e) => setCart({ ...cart, billDiscount: e.target.value })} />
        </div>
        <Alert>{calc.error}</Alert>
        <dl className="totals">
          <dt>Items</dt>
          <dd>{cart.items.reduce((a, i) => a + i.qty, 0)}</dd>
          {totals && totals.discount > 0 ? (
            <>
              <dt>MRP total</dt>
              <dd>{money(totals.gross)}</dd>
              <dt>Discount</dt>
              <dd>−{money(totals.discount)}</dd>
            </>
          ) : null}
          {totals && totals.roundOff !== 0 ? (
            <>
              <dt>Round off</dt>
              <dd>{money(totals.roundOff)}</dd>
            </>
          ) : null}
          <dt className="grand">To pay</dt>
          <dd className="grand">{money(due)}</dd>
        </dl>

        <h2 id="payment" ref={payRef}>Payment</h2>
        <div className="quick-pay">
          {(['cash', 'upi', 'card'] as const).map((m) => (
            <Button key={m} type="button" variant="secondary" disabled={!totals} onClick={() => payAll(m)}>
              All {methodName[m]}
            </Button>
          ))}
        </div>
        <div className="pay-grid">
          <label htmlFor="pay-cash">Cash</label>
          <input id="pay-cash" inputMode="decimal" value={cart.pay.cash} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, cash: e.target.value } })} />
          <span />
          <label htmlFor="pay-upi">UPI</label>
          <input id="pay-upi" inputMode="decimal" value={cart.pay.upi} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, upi: e.target.value } })} />
          <input aria-label="UPI reference" placeholder="Ref (optional)" value={cart.pay.upiRef} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, upiRef: e.target.value } })} />
          <label htmlFor="pay-card">Card</label>
          <input id="pay-card" inputMode="decimal" value={cart.pay.card} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, card: e.target.value } })} />
          <input aria-label="Card reference" placeholder="Last 4 / ref" value={cart.pay.cardRef} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, cardRef: e.target.value } })} />
          <label htmlFor="pay-credit">Credit note</label>
          <input id="pay-credit" inputMode="decimal" value={cart.pay.credit} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, credit: e.target.value } })} />
          <input aria-label="Credit note number" placeholder="Note no." value={cart.pay.creditNo} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, creditNo: e.target.value.toUpperCase() } })} />
          <label htmlFor="pay-udhaar">Udhaar</label>
          <input
            id="pay-udhaar"
            inputMode="decimal"
            disabled={!validMobile && !cart.pay.udhaar}
            value={cart.pay.udhaar}
            onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, udhaar: e.target.value } })}
          />
          {validMobile ? (
            <button type="button" className="link-btn small" disabled={!totals || remaining + udhaarPaise <= 0} onClick={() => setCart({ ...cart, pay: { ...cart.pay, udhaar: paiseToInput(Math.max(0, remaining + udhaarPaise)) } })}>
              Rest on khata
            </button>
          ) : (
            <span className="muted small">needs mobile</span>
          )}
        </div>
        {totals ? (
          <div className={`remaining ${remaining === 0 ? 'ok' : 'due'}`} role="status">
            {!paidOk ? 'Check the payment amounts.' : remaining === 0 ? 'Payment matches the bill.' : remaining > 0 ? `${money(remaining)} still to collect` : `${money(-remaining)} too much`}
          </div>
        ) : null}
        <Alert>{sale.error}</Alert>
        <Button className="wide big" busy={sale.busy} disabled={!totals || remaining !== 0 || !paidOk || !buyerOk} onClick={() => void completeSale()}>
          Complete sale {totals ? money(due) : ''} <kbd className="hide-sm">F9</kbd>
        </Button>
        <Button
          className="wide hide-sm"
          variant="secondary"
          disabled={!totals || remaining !== 0 || !paidOk || !buyerOk || sale.busy}
          onClick={() => {
            printAfterRef.current = true;
            void completeSale();
          }}
        >
          Save &amp; print bill <kbd>F10</kbd>
        </Button>
        <div className="row2 hold-row">
          <Button variant="secondary" onClick={holdCart} disabled={sale.busy || cart.items.length === 0}>
            Hold bill
          </Button>
          <Button variant="ghost" onClick={clearCart} disabled={sale.busy}>
            Clear bill
          </Button>
        </div>
        {held.length > 0 ? (
          <Button className="wide" variant="ghost" onClick={() => setShowHeld(true)}>
            Bills on hold ({held.length})
          </Button>
        ) : null}
      </aside>

      {showHeld ? (
        <Modal title="Bills on hold" onClose={() => setShowHeld(false)}>
          {held.length === 0 ? <p className="muted">No bills on hold.</p> : null}
          <ul className="plain held-list">
            {held.map((h) => (
              <li key={h.key}>
                <div>
                  <strong>{h.customerName || h.mobile || 'Walk-in'}</strong>
                  <div className="muted small">
                    {h.items.reduce((a, i) => a + i.qty, 0)} items · {h.items.map((i) => i.productName).slice(0, 3).join(', ')}
                    {h.heldAt ? ` · held at ${new Date(h.heldAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ''}
                  </div>
                </div>
                <div className="held-actions">
                  <Button onClick={() => resumeHeld(h.key)}>Resume</Button>
                  <Button variant="ghost" aria-label="Delete held bill" onClick={() => dropHeld(h.key)}>
                    ×
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {cart.items.length > 0 ? <p className="muted small">The bill on screen now will be put on hold when you resume another.</p> : null}
        </Modal>
      ) : null}

      {totals ? (
        <div className="paybar no-print">
          <div>
            <div className="small muted">{cart.items.reduce((a, i) => a + i.qty, 0)} items · to pay</div>
            <strong className="paybar-total">{money(due)}</strong>
          </div>
          {remaining === 0 && paidOk ? (
            <Button busy={sale.busy} onClick={() => void completeSale()}>
              Complete sale
            </Button>
          ) : (
            <Button onClick={() => payRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Take payment</Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
