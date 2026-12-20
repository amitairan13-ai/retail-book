import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, get, newKey, post, qs } from '../api';
import { useSession, useStore } from '../session';
import { Alert, Button, errorText, useAction, useDebounced } from '../components/ui';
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
  pay: { cash: string; upi: string; card: string; credit: string; creditNo: string; upiRef: string; cardRef: string };
}

const emptyPay = { cash: '', upi: '', card: '', credit: '', creditNo: '', upiRef: '', cardRef: '' };
const emptyCart = (): Cart => ({ key: newKey(), items: [], billDiscount: '', mobile: '', customerName: '', pay: { ...emptyPay } });

/** The cart survives a page reload or a crash, so a half-billed customer is never lost. */
function useSavedCart(storeId: string | null) {
  const storageKey = `rb.cart.${storeId}`;
  const [cart, setCart] = useState<Cart>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return { ...emptyCart(), ...JSON.parse(raw) };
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
        setCart(raw ? { ...emptyCart(), ...JSON.parse(raw) } : emptyCart());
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
  const [customer, setCustomer] = useState<{ id: string; name: string } | null | 'new'>(null);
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
        setCustomer({ id: r.customer.id, name: r.customer.name });
        if (r.customer.name) setCart((c) => ({ ...c, customerName: c.customerName || r.customer.name }));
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
        ),
        error: null,
      };
    } catch (e) {
      return { totals: null, error: errorText(e) };
    }
  }, [cart.items, cart.billDiscount, store?.gstin]);

  const totals = calc.totals;
  const paid = ['cash', 'upi', 'card', 'credit'].map((k) => toPaise(cart.pay[k as 'cash'])) as (number | null)[];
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
      if (cart.mobile && !/^[6-9]\d{9}$/.test(cart.mobile)) throw new Error('Customer mobile must be 10 digits, or leave it blank.');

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
      ].filter((p) => p.amountPaise > 0);
      // The same key is re-sent on retry, so a network hiccup can never create two bills.
      const res = await post('/bills', {
        storeId,
        idempotencyKey: cart.key,
        customerId,
        lines: cart.items.map((i) => ({ variantId: i.variantId, qty: i.qty, discountPaise: toPaise(i.discount) ?? 0 })),
        billDiscountPaise: toPaise(cart.billDiscount) ?? 0,
        payments,
      });
      setCart(emptyCart());
      navigate(`/bills/${res.bill.id}?new=1`);
    });

  completeRef.current = () => {
    if (totals && remaining === 0 && paidOk) void completeSale();
  };
  payAllRef.current = (m) => totals && payAll(m);

  const clearCart = () => {
    if (cart.items.length === 0 || window.confirm('Clear this bill?')) setCart(emptyCart());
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
            <span className="muted hide-sm small">Shortcuts: F2 scan · F4 customer · F8 all cash · F9 complete sale</span>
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
        <h2>Customer</h2>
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
        {customer === 'new' ? <div className="field-hint">New customer. Saved with this bill.</div> : customer ? <div className="field-hint">Returning customer.</div> : null}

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
          {totals && store?.gstin ? (
            <>
              <dt>Taxable value</dt>
              <dd>{money(totals.taxable)}</dd>
              <dt>CGST + SGST</dt>
              <dd>{money(totals.cgst + totals.sgst)}</dd>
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
        </div>
        {totals ? (
          <div className={`remaining ${remaining === 0 ? 'ok' : 'due'}`} role="status">
            {!paidOk ? 'Check the payment amounts.' : remaining === 0 ? 'Payment matches the bill.' : remaining > 0 ? `${money(remaining)} still to collect` : `${money(-remaining)} too much`}
          </div>
        ) : null}
        <Alert>{sale.error}</Alert>
        <Button className="wide big" busy={sale.busy} disabled={!totals || remaining !== 0 || !paidOk} onClick={() => void completeSale()}>
          Complete sale {totals ? money(due) : ''} <kbd className="hide-sm">F9</kbd>
        </Button>
        <Button className="wide" variant="ghost" onClick={clearCart} disabled={sale.busy}>
          Clear bill
        </Button>
      </aside>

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
