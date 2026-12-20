import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, get, newKey, post, qs } from '../api';
import { useSession, useStore } from '../session';
import { Alert, Button, Modal, errorText, useAction, useDebounced } from '../components/ui';
import { bpToPct, itemsText, methodName, metresToCm, money, paiseToInput, qtyNumber, qtyText, rate, todayIst, toPaise, variantLabel, type Unit } from '../format';
import { computeBill, pctToBp, type BillTotals } from '../../../server/src/gst';
import { GST_STATES, stateName } from '../../../server/src/states';
import { Icon } from '../components/Icon';
import { CameraScanner, cameraScanSupported } from '../components/CameraScanner';
import { findOffline, isNetworkError, itemsInCategory, listCategories, markOffline, markOnline, nextDeviceRef, queueBill, refreshCatalog, searchOffline } from '../offline';

interface CartItem {
  variantId: string;
  productName: string;
  size: string;
  colour: string;
  sku: string;
  barcode?: string;
  pricePaise: number;
  stock: number;
  hsn: string;
  unit: Unit;
  gstRateBp: number;
  maxDiscountBp: number;
  /** Pieces, or centimetres for metre items. */
  qty: number;
  /** Discount % as typed; starts at the item's max discount. */
  discount: string;
}

interface Cart {
  key: string;
  items: CartItem[];
  billDiscount: string;
  mobile: string;
  customerName: string;
  /** "Buyer details" open: GSTIN, state, PAN, address, due days go on the bill. */
  b2b: boolean;
  buyerGstin: string;
  buyerName: string;
  /** Buyer state code when there is no GSTIN ('' = the shop's state). */
  buyerState: string;
  buyerPan: string;
  buyerAddress: string;
  /** Days to pay an udhaar bill ('' = the customer's usual, else the shop default). */
  dueDays: string;
  showTransport: boolean;
  transport: Transport;
  heldAt?: string;
  /** Bill no. typed at the counter ('' = the next number). */
  billNo: string;
  /** Bill date picked at the counter ('' = today). */
  billDate: string;
  pay: { cash: string; upi: string; card: string; credit: string; creditNo: string; upiRef: string; cardRef: string; udhaar: string };
}

interface Transport {
  agent: string;
  agentPhone: string;
  transport: string;
  lrNo: string;
  caseNo: string;
  station: string;
  ewayBillNo: string;
  orderNo: string;
}
const emptyTransport = (): Transport => ({ agent: '', agentPhone: '', transport: '', lrNo: '', caseNo: '', station: '', ewayBillNo: '', orderNo: '' });
const TRANSPORT_FIELDS: [keyof Transport, string, string][] = [
  ['agent', 'Agent', ''],
  ['agentPhone', 'Agent phone', 'numeric'],
  ['transport', 'Transport', ''],
  ['lrNo', 'L.R. no.', ''],
  ['caseNo', 'Case no.', ''],
  ['station', 'Station', ''],
  ['ewayBillNo', 'E-way bill no.', 'numeric'],
  ['orderNo', 'Order no.', ''],
];
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;

const emptyPay = { cash: '', upi: '', card: '', credit: '', creditNo: '', upiRef: '', cardRef: '', udhaar: '' };
const emptyCart = (): Cart => ({
  key: newKey(), items: [], billDiscount: '', mobile: '', customerName: '', b2b: false, buyerGstin: '', buyerName: '', buyerState: '', buyerPan: '',
  buyerAddress: '', dueDays: '', showTransport: false, transport: emptyTransport(), billNo: '', billDate: '', pay: { ...emptyPay },
});
const GSTIN_RE = /^\d{2}[A-Z0-9]{13}$/;
const MAX_HELD = 10;

/** A known customer's saved details fill only the buyer fields still blank. */
function buyerFill(c: Cart, k: any): Partial<Cart> {
  const has = !!(k?.gstin || k?.address || k?.pan || k?.stateCode || k?.creditDays != null);
  return {
    b2b: c.b2b || has,
    buyerGstin: c.buyerGstin || k?.gstin || '',
    buyerName: c.buyerName || k?.businessName || '',
    buyerState: c.buyerState || (k?.gstin ? '' : k?.stateCode || ''),
    buyerPan: c.buyerPan || k?.pan || '',
    buyerAddress: c.buyerAddress || k?.address || '',
    dueDays: c.dueDays || (k?.creditDays != null ? String(k.creditDays) : ''),
  };
}

function trimTransport(t: Transport): Transport {
  const out = emptyTransport();
  for (const [k] of TRANSPORT_FIELDS) out[k] = t[k].trim();
  return out;
}

/** Saved carts come from older app versions too: fill in anything missing so nothing crashes. */
function normaliseCart(raw: any): Cart {
  const base = emptyCart();
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return base;
  // Carts saved by the older app (rupee discounts, no unit) are dropped rather than billed wrongly.
  const items = raw.items.filter((i: any) => i && typeof i.qty === 'number' && (i.unit === 'pc' || i.unit === 'm') && typeof i.gstRateBp === 'number');
  return {
    ...base,
    ...raw,
    items,
    billDiscount: '',
    billNo: typeof raw.billNo === 'string' ? raw.billNo : '',
    billDate: typeof raw.billDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.billDate) ? raw.billDate : '',
    pay: { ...emptyPay, ...(raw.pay ?? {}) },
    transport: { ...emptyTransport(), ...(raw.transport && typeof raw.transport === 'object' ? raw.transport : {}) },
    buyerState: typeof raw.buyerState === 'string' ? raw.buyerState : '',
    buyerPan: typeof raw.buyerPan === 'string' ? raw.buyerPan : '',
    buyerAddress: typeof raw.buyerAddress === 'string' ? raw.buyerAddress : '',
    dueDays: typeof raw.dueDays === 'string' ? raw.dueDays : '',
    showTransport: !!raw.showTransport,
  };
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
  const { storeId, me } = useSession();
  const store = useStore();
  const navigate = useNavigate();
  const [cart, setCart] = useSavedCart(storeId);
  const [scan, setScan] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [chip, setChip] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [results, setResults] = useState<any[]>([]);
  const [customer, setCustomer] = useState<{ id: string; name: string; khataBalancePaise: number } | null | 'new'>(null);
  const [held, setHeld] = useHeldCarts(storeId);
  const [metreFor, setMetreFor] = useState<any | null>(null);
  const [metres, setMetres] = useState('');
  const [cashGiven, setCashGiven] = useState('');
  const [showHeld, setShowHeld] = useState(false);
  const [split, setSplit] = useState(false);
  const [nextNo, setNextNo] = useState<{ prefix: string; next: number } | null>(null);
  const [hi, setHi] = useState(0);
  const printAfterRef = useRef(false);
  const [camera, setCamera] = useState(false);
  const mobileRef = useRef<HTMLInputElement>(null);
  const payRef = useRef<HTMLHeadingElement>(null);
  const completeRef = useRef<() => void>(() => {});
  const payAllRef = useRef<(m: 'cash' | 'upi' | 'card') => void>(() => {});
  const scanRef = useRef<HTMLInputElement>(null);
  const sale = useAction();
  const searchText = /^\d*$/.test(scan.trim()) ? '' : scan.trim();
  const debounced = useDebounced(searchText, 250);

  // Keep this store's item list on the device, so the counter can bill without internet.
  useEffect(() => {
    if (!storeId) return;
    void refreshCatalog(storeId, 0).then(async () => setCategories(await listCategories(storeId).catch(() => []))); // fresh list each time billing opens
    const t = setInterval(() => void refreshCatalog(storeId), 10 * 60_000);
    return () => clearInterval(t);
  }, [storeId]);

  // The next bill number, shown (and editable) at the top. Refreshed after every sale.
  const loadNextNo = () => {
    if (!storeId) return;
    get(`/bills/next-no${qs({ storeId })}`)
      .then((r) => setNextNo(r))
      .catch(() => setNextNo(null)); // offline: the bill gets its number when it uploads
  };
  useEffect(loadNextNo, [storeId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setHi(0), [results]);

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
      if (!chip) setResults([]);
      return;
    }
    setChip(null);
    get(`/variants/search${qs({ q: debounced.trim(), storeId })}`)
      .then((r) => live && setResults(r.variants))
      .catch(async (err) => {
        // No internet: search the item list kept on this device instead.
        const local = isNetworkError(err) && storeId ? await searchOffline(storeId, debounced.trim()).catch(() => []) : [];
        if (live) setResults(local);
      });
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
          ...buyerFill(c, r.customer),
        }));
      })
      .catch((e) => live && setCustomer(e instanceof ApiError && e.status === 404 ? 'new' : null)); // offline: unknown, bill still works
    return () => {
      live = false;
    };
  }, [cart.mobile, setCart]);

  // No mobile: a known buyer is found by GSTIN, else by exact name, and fills the other fields.
  const nameTyped = useDebounced(cart.customerName.trim(), 400);
  const gstinTyped = GSTIN_RE.test(cart.buyerGstin) ? cart.buyerGstin : '';
  useEffect(() => {
    let live = true;
    if (cart.mobile !== '' || (!nameTyped && !gstinTyped)) {
      if (cart.mobile === '') setCustomer(null);
      return;
    }
    get(`/customers/match${qs({ name: nameTyped || undefined, gstin: gstinTyped || undefined })}`)
      .then((r) => {
        if (!live) return;
        setCustomer({ id: r.customer.id, name: r.customer.name, khataBalancePaise: r.customer.khataBalancePaise ?? 0 });
        setCart((c) => ({ ...c, customerName: c.customerName || r.customer.name || '', ...buyerFill(c, r.customer) }));
      })
      .catch((e) => live && setCustomer(e instanceof ApiError && e.status === 404 && nameTyped ? 'new' : null));
    return () => {
      live = false;
    };
  }, [cart.mobile, nameTyped, gstinTyped, setCart]);

  /** Adds pieces (+1 each scan) or, for fabric, the metres typed in the popup (in centimetres). */
  const addVariant = (v: any, qtyToAdd = 1) => {
    if (!(v.pricePaise > 0)) {
      setScanError(`${v.productName}: set a selling price first (Products page).`);
      return;
    }
    if (v.unit === 'm' && qtyToAdd === 1) {
      // Fabric is never billed by the piece: ask how many metres.
      setMetreFor(v);
      return;
    }
    setCart((c) => {
      const existing = c.items.find((i) => i.variantId === v.id);
      if (existing) return { ...c, items: c.items.map((i) => (i.variantId === v.id ? { ...i, qty: Math.min(i.qty + qtyToAdd, 100_000) } : i)) };
      const item: CartItem = {
        variantId: v.id,
        productName: v.productName,
        size: v.size,
        colour: v.colour,
        sku: v.sku,
        barcode: v.barcode ?? '',
        hsn: v.hsn ?? '',
        pricePaise: v.pricePaise,
        stock: Number(v.stock),
        unit: v.unit === 'm' ? 'm' : 'pc',
        gstRateBp: v.gstRateBp,
        maxDiscountBp: v.maxDiscountBp ?? 0,
        qty: qtyToAdd,
        discount: v.maxDiscountBp ? bpToPct(v.maxDiscountBp) : '',
      };
      return { ...c, items: [...c.items, item] };
    });
  };

  const addByCode = async (code: string) => {
    setScanError(null);
    try {
      const r = await get(`/variants/lookup${qs({ code, storeId })}`);
      markOnline();
      addVariant(r.variant);
    } catch (err) {
      if (isNetworkError(err) && storeId) {
        markOffline();
        const local = await findOffline(storeId, code).catch(() => null);
        if (local) return addVariant(local);
        setScanError(`${code}: not in the item list saved on this device. Check the barcode, or wait for the internet.`);
        return;
      }
      setScanError(`${code}: ${errorText(err)}`);
    }
  };

  const onScan = async (e: FormEvent) => {
    e.preventDefault();
    const code = scan.trim();
    if (!code) return;
    // Typed a name and the list shows matches: Enter adds the first one.
    if (!/^\d+$/.test(code) && results.length > 0 && !chip) {
      setScan('');
      setResults([]);
      addVariant(results[Math.min(hi, results.length - 1)]);
      scanRef.current?.focus();
      return;
    }
    setScan('');
    setResults([]);
    await addByCode(code);
    // Return to the scan box for the next item, but never steal focus if the cashier has
    // already moved on (e.g. started typing the cash amount while the lookup was running).
    const active = document.activeElement;
    if (!active || active === document.body || active === scanRef.current) scanRef.current?.focus();
  };

  // Group chips (Sarees, Fabric by metre…): list that group's items from the list kept on the device.
  const pickCategory = async (c: string) => {
    if (chip === c) {
      setChip(null);
      setResults([]);
      return;
    }
    setChip(c);
    setResults(storeId ? await itemsInCategory(storeId, c).catch(() => []) : []);
  };

  const updateItem = (id: string, patch: Partial<CartItem>) => setCart((c) => ({ ...c, items: c.items.map((i) => (i.variantId === id ? { ...i, ...patch } : i)) }));
  const removeItem = (id: string) => setCart((c) => ({ ...c, items: c.items.filter((i) => i.variantId !== id) }));

  const storeState = store?.gstin ? store.gstin.slice(0, 2) : null;
  const buyerGstin = cart.buyerGstin.trim().toUpperCase();
  const gstinOk = buyerGstin === '' || GSTIN_RE.test(buyerGstin);
  const buyerBizName = (cart.buyerName.trim() || cart.customerName.trim());
  const buyerPan = cart.buyerPan.trim().toUpperCase();
  const dueDaysNum = cart.dueDays === '' ? null : Number(cart.dueDays);
  const dueDaysOk = dueDaysNum === null || (Number.isInteger(dueDaysNum) && dueDaysNum >= 0 && dueDaysNum <= 365);
  const ewayOk = cart.transport.ewayBillNo === '' || /^\d{12}$/.test(cart.transport.ewayBillNo);
  const buyerOk =
    (!cart.b2b || (gstinOk && (buyerGstin === '' || buyerBizName.length > 0) && (buyerPan === '' || PAN_RE.test(buyerPan)) && dueDaysOk)) && ewayOk;
  // Place of supply = the buyer's state (from GSTIN, else the state picked), else the shop's.
  const placeOfSupply: string | null = cart.b2b ? (GSTIN_RE.test(buyerGstin) ? buyerGstin.slice(0, 2) : cart.buyerState || storeState) : storeState;
  const interState = !!store?.gstin && !!storeState && !!placeOfSupply && placeOfSupply !== storeState;

  const taxMode = me?.org.taxMode === 'excl' ? 'excl' : 'incl';

  // Live totals with exactly the same maths the server uses.
  const calc = useMemo((): { totals: BillTotals | null; error: string | null } => {
    if (cart.items.length === 0) return { totals: null, error: null };
    const lineDisc = cart.items.map((i) => pctToBp(i.discount));
    if (lineDisc.some((d) => d === null)) return { totals: null, error: 'Discount must be a % between 0 and 100.' };
    try {
      return {
        totals: computeBill(
          cart.items.map((i, k) => ({ qty: i.qty, unit: i.unit, ratePaise: i.pricePaise, discountBp: lineDisc[k]!, gstRateBp: i.gstRateBp })),
          { registered: !!store?.gstin, interState, taxMode },
        ),
        error: null,
      };
    } catch (e) {
      return { totals: null, error: errorText(e) };
    }
  }, [cart.items, store?.gstin, interState, taxMode]);

  const totals = calc.totals;
  // GST added at the bottom (excl mode), one line per rate.
  const gstLines = useMemo(() => {
    const m = new Map<number, number>();
    totals?.lines.forEach((l) => m.set(l.rateBp, (m.get(l.rateBp) ?? 0) + l.cgst + l.sgst + l.igst));
    return [...m.entries()].filter(([, g]) => g > 0).sort((a, b) => a[0] - b[0]).map(([rateBp, gst]) => ({ rateBp, gst }));
  }, [totals]);
  const paid = ['cash', 'upi', 'card', 'credit', 'udhaar'].map((k) => toPaise(cart.pay[k as 'cash'])) as (number | null)[];
  const validMobile = /^[6-9]\d{9}$/.test(cart.mobile);
  // Udhaar needs only a name; the mobile is optional (reminders need it).
  const canKhata = cart.customerName.trim().length > 0 && (cart.mobile === '' || validMobile);
  const udhaarPaise = toPaise(cart.pay.udhaar) ?? 0;
  const paidOk = paid.every((p) => p !== null);
  const paidSum = paid.reduce<number>((a, b) => a + (b ?? 0), 0);
  const due = totals?.total ?? 0;
  const remaining = due - paidSum;

  // Which single mode pays the whole bill right now (null: split, or nothing entered yet).
  const usedModes = (['cash', 'upi', 'card', 'credit', 'udhaar'] as const).filter((k) => (toPaise(cart.pay[k]) ?? 0) > 0);
  // Two modes, credit note or udhaar always show the full split view (also for a resumed held bill).
  const splitView = split || usedModes.length > 1 || usedModes.some((k) => k === 'credit' || k === 'udhaar');
  const payMode = (['cash', 'upi', 'card'] as const).find((m) => due > 0 && toPaise(cart.pay[m]) === due && paidSum === due) ?? null;
  const payAll = (method: 'cash' | 'upi' | 'card') => setCart((c) => ({ ...c, pay: { ...emptyPay, upiRef: c.pay.upiRef, cardRef: c.pay.cardRef, [method]: paiseToInput(due) } }));

  const today = todayIst();
  const billNoText = cart.billNo.trim();
  const typedNo = billNoText === '' ? null : /^\d{1,7}$/.test(billNoText) && Number(billNoText) >= 1 ? Number(billNoText) : NaN;
  const billNoError = typedNo !== null && Number.isNaN(typedNo) ? 'Bill no. must be a number like 42.' : null;
  const typedBillNo = typedNo !== null && !Number.isNaN(typedNo) && typedNo !== nextNo?.next ? typedNo : null;

  const completeSale = () =>
    sale.run(async () => {
      if (!totals) throw new Error(calc.error ?? 'Add items first.');
      if (!paidOk) throw new Error('Check the payment amounts.');
      if (remaining !== 0) throw new Error(remaining > 0 ? `${money(remaining)} still to collect.` : `Payments are ${money(-remaining)} more than the bill.`);
      const credit = toPaise(cart.pay.credit) ?? 0;
      if (credit > 0 && !cart.pay.creditNo.trim()) throw new Error('Enter the credit note number.');
      if (cart.mobile && !validMobile) throw new Error('Customer mobile must be 10 digits, or leave it blank.');
      if (udhaarPaise > 0 && !cart.customerName.trim()) throw new Error('Enter the customer name for the khata.');
      if (cart.b2b && !gstinOk) throw new Error('Buyer GSTIN must be 15 characters, or leave it blank.');
      if (cart.b2b && buyerGstin && !buyerBizName) throw new Error('Enter the buyer business name for the GST bill.');
      if (cart.b2b && buyerPan && !PAN_RE.test(buyerPan)) throw new Error('PAN must look like ABCDE1234F, or leave it blank.');
      if (cart.b2b && !dueDaysOk) throw new Error('Due days must be a whole number from 0 to 365.');
      if (!ewayOk) throw new Error('E-way bill no. is 12 digits, or leave it blank.');
      if (billNoError) throw new Error(billNoError);
      if (cart.billDate && cart.billDate > today) throw new Error('Bill date cannot be in the future.');

      const payments = [
        { method: 'cash', amountPaise: toPaise(cart.pay.cash) ?? 0, reference: '' },
        { method: 'upi', amountPaise: toPaise(cart.pay.upi) ?? 0, reference: cart.pay.upiRef.trim() },
        { method: 'card', amountPaise: toPaise(cart.pay.card) ?? 0, reference: cart.pay.cardRef.trim() },
        { method: 'store_credit', amountPaise: credit, reference: cart.pay.creditNo.trim() },
        { method: 'udhaar', amountPaise: udhaarPaise, reference: '' },
      ].filter((p) => p.amountPaise > 0);
      // The same key is re-sent on retry, so a network hiccup can never create two bills.
      const body = {
        storeId,
        idempotencyKey: cart.key,
        // The customer is found or added with the bill itself (one request, also works offline).
        customer: cart.mobile || cart.customerName.trim() ? { mobile: cart.mobile || null, name: cart.customerName.trim() } : null,
        buyer: cart.b2b
          ? {
              gstin: buyerGstin || null,
              name: buyerBizName,
              stateCode: GSTIN_RE.test(buyerGstin) ? null : cart.buyerState || null,
              pan: buyerPan,
              address: cart.buyerAddress.trim(),
            }
          : null,
        dueDays: cart.b2b ? dueDaysNum : null,
        transport: Object.values(cart.transport).some((v) => v.trim()) ? trimTransport(cart.transport) : null,
        lines: cart.items.map((i) => ({ variantId: i.variantId, qty: i.qty, discountBp: pctToBp(i.discount) ?? 0 })),
        payments,
        // Only a number the cashier changed is sent; otherwise the server gives the next one.
        billNo: typedBillNo,
        billDate: cart.billDate && cart.billDate !== today ? cart.billDate : null,
      };
      const finish = (path: string) => {
        setCart(emptyCart());
        loadNextNo();
        setCashGiven('');
        setSplit(false);
        const print = printAfterRef.current;
        printAfterRef.current = false;
        navigate(`${path}?new=1${print ? '&print=1' : ''}`);
      };
      try {
        const res = await post('/bills', body);
        markOnline();
        finish(`/bills/${res.bill.id}`);
      } catch (err) {
        if (!isNetworkError(err)) throw err;
        markOffline();
        // No internet: keep the sale on this device and upload it later. Same request key, so if
        // the server did get it, the upload just returns that bill.
        if (credit > 0) throw new Error('No internet: credit notes cannot be used offline. Take another payment mode.');
        if (!me || !storeId || !store) throw err;
        const deviceRef = nextDeviceRef();
        const soldAt = new Date().toISOString();
        const t = totals;
        const offlineBody = {
          ...body,
          offline: { soldAt, deviceRef },
          lines: cart.items.map((i) => ({ variantId: i.variantId, qty: i.qty, discountBp: pctToBp(i.discount) ?? 0, ratePaise: i.pricePaise, gstRateBp: i.gstRateBp })),
        };
        const receipt = {
          id: cart.key, invoiceNo: deviceRef, createdAt: soldAt, soldOffline: true, deviceRef,
          businessName: me.org.name, terms: me.org.billTerms ?? '', taxMode,
          store: { name: store.name, code: store.code, address: store.address, phone: store.phone, gstin: store.gstin, stateCode: storeState ?? store.stateCode ?? null },
          isTaxInvoice: !!store.gstin, grossPaise: t.gross, discountPaise: t.discount, taxablePaise: t.taxable, cgstPaise: t.cgst, sgstPaise: t.sgst, igstPaise: t.igst,
          roundOffPaise: t.roundOff, totalPaise: t.total,
          buyerGstin: cart.b2b && buyerGstin ? buyerGstin : null, buyerName: cart.b2b ? buyerBizName : '', placeOfSupply,
          buyerAddress: cart.b2b ? cart.buyerAddress.trim() : '', buyerPan: cart.b2b ? buyerPan : '',
          transport: body.transport ?? {}, dueDays: body.dueDays, dueDate: null, previousBalancePaise: 0,
          jurisdiction: me.org.jurisdiction ?? '', bankName: me.org.bankName ?? '', bankAccount: me.org.bankAccount ?? '', bankIfsc: me.org.bankIfsc ?? '',
          bankDetails: me.org.bankDetails ?? '', billHeader: me.org.billHeader ?? '', pan: me.org.pan ?? '', showBrandColumn: false,
          customer: body.customer ? { mobile: body.customer.mobile, name: body.customer.name } : null,
          cashierName: me.user.name,
          lines: cart.items.map((i, k) => {
            const l = t.lines[k]!;
            return {
              id: `${cart.key}-${k}`, lineNo: k + 1, variantId: i.variantId, productName: i.productName, variantLabel: variantLabel(i), hsn: i.hsn, qty: i.qty, unit: i.unit,
              unitPricePaise: i.pricePaise, grossPaise: l.gross, discountPaise: l.discount, discountBp: pctToBp(i.discount) ?? 0, netPaise: l.net, gstRateBp: l.rateBp,
              taxablePaise: l.taxable, cgstPaise: l.cgst, sgstPaise: l.sgst, igstPaise: l.igst, returnedQty: 0,
            };
          }),
          payments: payments.map((p) => ({ method: p.method, amountPaise: p.amountPaise, reference: p.reference })),
          creditNotes: [],
        };
        await queueBill(
          { key: cart.key, orgId: me.org.id, userId: me.user.id, storeId, deviceRef, createdAt: soldAt, body: offlineBody, receipt },
          cart.items.map((i) => ({ variantId: i.variantId, qty: i.qty })),
        );
        finish(`/bills/offline/${encodeURIComponent(cart.key)}`);
      }
    });

  completeRef.current = () => {
    if (totals && remaining === 0 && paidOk && buyerOk) void completeSale();
    else printAfterRef.current = false;
  };
  payAllRef.current = (m) => {
    if (!totals) return;
    setSplit(false);
    payAll(m);
  };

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
        <div className="bill-head card">
          <div className="field">
            <label htmlFor="cust-name">Customer name</label>
            <input id="cust-name" value={cart.customerName} maxLength={120} onChange={(e) => setCart({ ...cart, customerName: e.target.value })} placeholder={customer === 'new' ? 'New customer' : 'Walk-in'} />
          </div>
          <div className="field">
            <label htmlFor="cust-mobile">Mobile</label>
            <input id="cust-mobile" aria-label="Mobile" ref={mobileRef} inputMode="numeric" maxLength={10} placeholder="10 digits" value={cart.mobile} onChange={(e) => setCart({ ...cart, mobile: e.target.value.replace(/\D/g, '') })} aria-invalid={cart.mobile !== '' && !validMobile ? true : undefined} />
          </div>
          <div className="field">
            <label htmlFor="bill-no">Bill no.</label>
            <div className="bill-no">
              {nextNo ? <span className="muted small">{nextNo.prefix}</span> : null}
              <input
                id="bill-no"
                inputMode="numeric"
                maxLength={7}
                value={cart.billNo}
                placeholder={nextNo ? String(nextNo.next) : 'auto'}
                aria-invalid={billNoError ? true : undefined}
                onChange={(e) => setCart({ ...cart, billNo: e.target.value.replace(/\D/g, '') })}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="bill-date">Bill date</label>
            <input id="bill-date" type="date" max={today} value={cart.billDate || today} onChange={(e) => setCart({ ...cart, billDate: e.target.value && e.target.value <= today ? e.target.value : '' })} />
          </div>
          <div className="bill-head-note">
            {cart.mobile && !validMobile ? (
              <span className="field-error">Mobile must be 10 digits.</span>
            ) : customer === 'new' ? (
              <span className="muted small">New customer, saved with this bill.</span>
            ) : customer && typeof customer === 'object' ? (
              customer.khataBalancePaise > 0 ? (
                <span className="warn-text">Already owes {money(customer.khataBalancePaise)} in khata</span>
              ) : (
                <span className="muted small">Returning customer.</span>
              )
            ) : null}
            {cart.billDate && cart.billDate !== today ? <span className="chip chip-warn">Dated {cart.billDate.split('-').reverse().join('/')}</span> : null}
            {billNoError ? <span className="field-error">{billNoError}</span> : null}
          </div>
        </div>
        <form onSubmit={onScan} className="scan-row">
          <div className="scan-box">
            <svg aria-hidden="true" width="24" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14" />
            </svg>
            <label className="sr-only" htmlFor="scan">
              Scan barcode or search items
            </label>
            <input
              id="scan"
              ref={scanRef}
              className="scan-input"
              placeholder="Scan barcode, or type item name / SKU…"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setResults([]);
                // Arrow keys move through the matches; Enter adds the highlighted one.
                else if (e.key === 'ArrowDown' && results.length) {
                  e.preventDefault();
                  setHi((h) => Math.min(results.length - 1, h + 1));
                } else if (e.key === 'ArrowUp' && results.length) {
                  e.preventDefault();
                  setHi((h) => Math.max(0, h - 1));
                } else if (e.key === 'Enter' && results.length && chip) {
                  e.preventDefault();
                  const v = results[Math.min(hi, results.length - 1)];
                  setScan('');
                  setResults([]);
                  setChip(null);
                  addVariant(v);
                }
              }}
              aria-activedescendant={results.length ? `res-${hi}` : undefined}
              autoComplete="off"
            />
            <kbd className="hide-sm">F2</kbd>
            {cameraScanSupported() ? (
              <button type="button" className="icon-btn" onClick={() => setCamera(true)} aria-label="Scan with camera" title="Scan with camera">
                <Icon name="camera" />
              </button>
            ) : null}
          </div>
          {results.length > 0 ? (
            <ul className="search-results" role="listbox" aria-label="Matching items">
              {results.map((v, k) => (
                <li key={v.id} id={`res-${k}`} role="option" aria-selected={k === hi} className={k === hi ? 'hi' : ''} onMouseEnter={() => setHi(k)}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      addVariant(v);
                      setScan('');
                      setResults([]);
                      scanRef.current?.focus();
                    }}
                  >
                    <span>
                      <strong>{v.productName}</strong> {variantLabel(v)} <span className="muted small">{[v.barcode, v.hsn ? `HSN ${v.hsn}` : ''].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span>
                      {money(v.pricePaise)}
                      {v.unit === 'm' ? ' /m' : ''} <span className={v.stock > 0 ? 'muted' : 'warn-text'}>· {qtyText(Math.max(0, Number(v.stock) || 0), v.unit === 'm' ? 'm' : 'pc')} left</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </form>
        {camera ? <CameraScanner onCode={addByCode} onClose={() => { setCamera(false); scanRef.current?.focus(); }} /> : null}
        <Alert>{scanError}</Alert>
        {categories.length > 0 ? (
          <div className="chips" role="group" aria-label="Item groups">
            {categories.map((c) => (
              <button key={c} type="button" className={`chip-btn ${chip === c ? 'on' : ''}`} aria-pressed={chip === c} onClick={() => void pickCategory(c)}>
                {c}
              </button>
            ))}
          </div>
        ) : null}

        {cart.items.length === 0 ? (
          <div className="empty empty-big">
            <Icon name="scan" size={40} />
            <strong>Scan an item to start a bill</strong>
            <span className="muted">Use a barcode scanner, {cameraScanSupported() ? 'the camera button, ' : ''}or search by name.</span>
            <span className="muted hide-sm small">Shortcuts: F2 scan · F4 customer · F8 all cash · F9 complete sale · F10 save &amp; print</span>
          </div>
        ) : null}
        {cart.items.length === 0 ? (
          <div className="tips hide-sm">
            <div className="tip">
              <strong>GST comes from the supplier.</strong> Each item carries the rate set for its supplier in the ledger, 5% or 18%. Scan and bill; nothing to choose at the counter.
            </div>
            <div className="tip">
              <strong>Fabric by length.</strong> Scan the roll, type 2.75 and press Enter. Stock comes off that roll in metres, down to the last cut piece.
            </div>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="cart cart-cards">
              <thead>
                <tr>
                  <th className="hide-sm c-sno">#</th>
                  <th>Item</th>
                  <th className="hide-sm">HSN</th>
                  <th className="num">Qty</th>
                  <th className="num">Rate{taxMode === 'incl' ? ' (incl.)' : ''}</th>
                  <th className="num hide-sm">Amount</th>
                  <th className="num">Disc %</th>
                  <th className="num">Net amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {cart.items.map((i, k) => {
                  const line = totals?.lines[k];
                  return (
                    <tr key={i.variantId}>
                      <td className="hide-sm c-sno muted">{k + 1}</td>
                      <td className="cell-item">
                        <div className="item-name">{i.productName}</div>
                        <div className="muted small">
                          {[variantLabel(i), i.barcode || i.sku, `GST ${rate(i.gstRateBp)}`].filter(Boolean).join(' · ')}
                          {i.qty > i.stock ? <span className="warn-text"> · only {qtyText(Math.max(0, i.stock), i.unit)} in stock</span> : null}
                        </div>
                      </td>
                      <td className="hide-sm small" data-label="HSN">{i.hsn}</td>
                      <td className="num cell-qty" data-label="Qty">
                        {i.unit === 'm' ? (
                          <MetreInput item={i} onChange={(cm) => updateItem(i.variantId, { qty: cm })} />
                        ) : (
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
                        )}
                      </td>
                      <td className="num" data-label="Rate">
                        {money(i.pricePaise)}
                        {i.unit === 'm' ? ' /m' : ''}
                      </td>
                      <td className="num hide-sm" data-label="Amount">{line ? money(line.gross) : '–'}</td>
                      <td className="num" data-label="Disc %">
                        <input
                          className="money-input pct-input"
                          aria-label={`Discount % on ${i.productName}`}
                          inputMode="decimal"
                          value={i.discount}
                          placeholder="0"
                          onChange={(e) => updateItem(i.variantId, { discount: e.target.value })}
                          onBlur={() => {
                            const bp = pctToBp(i.discount);
                            // Going above the item's max discount needs a deliberate yes.
                            if (bp !== null && bp > i.maxDiscountBp && !window.confirm(`Max discount on ${i.productName} is ${bpToPct(i.maxDiscountBp)}%. Give ${bpToPct(bp)}% anyway?`)) {
                              updateItem(i.variantId, { discount: i.maxDiscountBp ? bpToPct(i.maxDiscountBp) : '' });
                            }
                          }}
                        />
                        <div className="muted small">max {bpToPct(i.maxDiscountBp)}%</div>
                      </td>
                      <td className="num cell-amount" data-label="Net amount">{line ? money(line.amount) : '–'}</td>
                      <td className="cell-remove">
                        <button type="button" className="icon-btn" aria-label={`Remove ${i.productName}`} onClick={() => removeItem(i.variantId)}>
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {totals ? (
                <tfoot className="hide-sm">
                  <tr>
                    <th />
                    <th colSpan={2}>Total</th>
                    <th className="num">{itemsText(cart.items)}</th>
                    <th />
                    <th className="num">{money(totals.gross)}</th>
                    <th className="num">{totals.discount ? `−${money(totals.discount)}` : ''}</th>
                    <th className="num">{money(totals.gross - totals.discount)}</th>
                    <th />
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        )}
      </section>

      <aside className="billing-side">
        <div className="card side-card">
          <div className="side-head">
            <h2>Buyer</h2>
            <div className="seg" role="group" aria-label="Bill type">
              <button type="button" className={!cart.b2b ? 'on' : ''} aria-pressed={!cart.b2b} onClick={() => setCart({ ...cart, b2b: false })}>
                Walk-in
              </button>
              <button type="button" className={cart.b2b ? 'on' : ''} aria-pressed={cart.b2b} onClick={() => setCart({ ...cart, b2b: true })}>
                Buyer details
              </button>
            </div>
          </div>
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
                    aria-invalid={!gstinOk ? true : undefined}
                    onChange={(e) => setCart({ ...cart, buyerGstin: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                    placeholder="Optional, 15 characters"
                  />
                </div>
                <div className="field">
                  <label htmlFor="buyer-name">Business name</label>
                  <input id="buyer-name" maxLength={160} value={cart.buyerName} placeholder={cart.customerName || ''} onChange={(e) => setCart({ ...cart, buyerName: e.target.value })} />
                </div>
              </div>
              {!gstinOk ? <div className="field-error">GSTIN must be 15 characters, starting with the 2-digit state code.</div> : null}
              <div className="row2">
                <div className="field">
                  <label htmlFor="buyer-state">State</label>
                  {GSTIN_RE.test(buyerGstin) ? (
                    <input id="buyer-state" readOnly value={`${buyerGstin.slice(0, 2)}-${stateName(buyerGstin) || 'Unknown state'}`} />
                  ) : (
                    <select id="buyer-state" value={cart.buyerState || storeState || ''} onChange={(e) => setCart({ ...cart, buyerState: e.target.value === storeState ? '' : e.target.value })}>
                      {!storeState ? <option value="">Same as shop</option> : null}
                      {Object.entries(GST_STATES).map(([code, n]) => (
                        <option key={code} value={code}>
                          {code}-{n}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="field">
                  <label htmlFor="buyer-pan">PAN</label>
                  <input
                    id="buyer-pan"
                    maxLength={10}
                    autoComplete="off"
                    value={cart.buyerPan}
                    placeholder="Optional"
                    aria-invalid={buyerPan && !PAN_RE.test(buyerPan) ? true : undefined}
                    onChange={(e) => setCart({ ...cart, buyerPan: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="buyer-address">Address</label>
                <input id="buyer-address" maxLength={300} value={cart.buyerAddress} placeholder="Optional" onChange={(e) => setCart({ ...cart, buyerAddress: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="buyer-due">Due days (udhaar)</label>
                <input
                  id="buyer-due"
                  inputMode="numeric"
                  maxLength={3}
                  value={cart.dueDays}
                  placeholder={me?.org.creditDays ? String(me.org.creditDays) : '0'}
                  aria-invalid={!dueDaysOk ? true : undefined}
                  onChange={(e) => setCart({ ...cart, dueDays: e.target.value.replace(/\D/g, '') })}
                />
              </div>
              {buyerPan && !PAN_RE.test(buyerPan) ? <div className="field-error">PAN must look like ABCDE1234F.</div> : null}
              {!dueDaysOk ? <div className="field-error">Due days can be 0 to 365.</div> : null}
            </div>
          ) : null}
          <div className="sub-line" data-testid="place-of-supply">
            {!store?.gstin ? (
              'No GSTIN on this store: bill of supply, no GST.'
            ) : (
              <>
                Place of supply:{' '}
                <strong>
                  {placeOfSupply}-{stateName(placeOfSupply) || 'Unknown'} · {interState ? 'IGST' : 'CGST + SGST'}
                </strong>
              </>
            )}
          </div>
          <button type="button" className="link-btn small" aria-expanded={cart.showTransport} onClick={() => setCart({ ...cart, showTransport: !cart.showTransport })}>
            {cart.showTransport ? 'Hide' : 'Add'} transport / agent / e-way bill
            {!cart.showTransport && Object.values(cart.transport).some((v) => v.trim()) ? ' (filled)' : ''}
          </button>
          {cart.showTransport ? (
            <div className="b2b-box transport-box">
              <div className="row2">
                {TRANSPORT_FIELDS.map(([k, label, mode]) => (
                  <div className="field" key={k}>
                    <label htmlFor={`tr-${k}`}>{label}</label>
                    <input
                      id={`tr-${k}`}
                      inputMode={mode === 'numeric' ? 'numeric' : undefined}
                      maxLength={k === 'ewayBillNo' ? 12 : k === 'agentPhone' ? 15 : 80}
                      value={cart.transport[k]}
                      aria-invalid={k === 'ewayBillNo' && !ewayOk ? true : undefined}
                      onChange={(e) =>
                        setCart({ ...cart, transport: { ...cart.transport, [k]: mode === 'numeric' ? e.target.value.replace(/[^0-9]/g, '') : e.target.value } })
                      }
                    />
                  </div>
                ))}
              </div>
              {!ewayOk ? <div className="field-error">E-way bill no. is 12 digits.</div> : null}
              <div className="muted small">Only filled fields print on the bill.</div>
            </div>
          ) : null}
        </div>

        <div className="card side-card">
          <Alert>{calc.error}</Alert>
          <dl className="totals">
            <dt>Items</dt>
            <dd>
              {cart.items.length} lines{cart.items.length ? ` · ${itemsText(cart.items)}` : ''}
            </dd>
            {totals ? (
              <>
                <dt>Total amount</dt>
                <dd>{money(totals.gross)}</dd>
                <dt>Less discount</dt>
                <dd>{totals.discount ? `−${money(totals.discount)}` : money(0)}</dd>
                <dt>Net amount</dt>
                <dd>{money(totals.gross - totals.discount)}</dd>
                {taxMode === 'excl' ? (
                  gstLines.map((g) => (
                    <GstAddedRow key={g.rateBp} label={`GST ${rate(g.rateBp)} added`} value={`+${money(g.gst)}`} />
                  ))
                ) : (
                  <>
                    <dt className="muted">GST</dt>
                    <dd className="muted small">included in price</dd>
                  </>
                )}
              </>
            ) : null}
            <dt>Round off</dt>
            <dd>{totals ? money(totals.roundOff) : '–'}</dd>
          </dl>
          <div className="to-pay">
            <span>To pay</span>
            <strong className="grand">{money(due)}</strong>
          </div>
        </div>

        <div className="card side-card">
          <h2 id="payment" ref={payRef}>
            Payment
          </h2>
          <div className="pay-modes" role="group" aria-label="Payment mode">
            {(['cash', 'upi', 'card'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={!splitView && payMode === m ? 'on' : ''}
                aria-pressed={!splitView && payMode === m}
                disabled={!totals}
                onClick={() => {
                  setSplit(false);
                  payAll(m);
                }}
              >
                {methodName[m]}
              </button>
            ))}
            <button type="button" className={splitView ? 'on' : ''} aria-pressed={splitView} disabled={!totals} onClick={() => setSplit(true)}>
              Split
            </button>
          </div>
          {splitView ? (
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
              <input id="pay-udhaar" inputMode="decimal" disabled={!canKhata && !cart.pay.udhaar} value={cart.pay.udhaar} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, udhaar: e.target.value } })} />
              {canKhata ? (
                <button type="button" className="link-btn small" disabled={!totals || remaining + udhaarPaise <= 0} onClick={() => setCart({ ...cart, pay: { ...cart.pay, udhaar: paiseToInput(Math.max(0, remaining + udhaarPaise)) } })}>
                  Rest on khata
                </button>
              ) : (
                <span className="muted small">needs customer name</span>
              )}
            </div>
          ) : (
            <>
              {payMode === 'upi' ? (
                <input className="pay-ref" aria-label="UPI reference" placeholder="UPI ref (optional)" value={cart.pay.upiRef} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, upiRef: e.target.value } })} />
              ) : payMode === 'card' ? (
                <input className="pay-ref" aria-label="Card reference" placeholder="Card last 4 / ref (optional)" value={cart.pay.cardRef} onChange={(e) => setCart({ ...cart, pay: { ...cart.pay, cardRef: e.target.value } })} />
              ) : null}
              <button
                type="button"
                className="udhaar-row"
                disabled={!totals || !canKhata}
                onClick={() => {
                  setSplit(true);
                  setCart({ ...cart, pay: { ...emptyPay, upiRef: cart.pay.upiRef, cardRef: cart.pay.cardRef, udhaar: paiseToInput(due) } });
                }}
              >
                <strong>Udhaar · add to khata</strong>
                <span className="muted small">{canKhata ? 'whole bill' : 'needs customer name'}</span>
              </button>
            </>
          )}
          {totals && (toPaise(cart.pay.cash) ?? 0) > 0 ? (
            <div className="field cash-given">
              <label htmlFor="cash-given">Cash received from customer ₹</label>
              <input id="cash-given" inputMode="decimal" value={cashGiven} onChange={(e) => setCashGiven(e.target.value)} placeholder={cart.pay.cash} />
              {(() => {
                const given = toPaise(cashGiven);
                const cash = toPaise(cart.pay.cash) ?? 0;
                if (!cashGiven || given === null) return null;
                return given >= cash ? <div className="field-hint"><strong>Return {money(given - cash)}</strong></div> : <div className="field-error">Short by {money(cash - given)}</div>;
              })()}
            </div>
          ) : null}
          {totals ? (
            <div className={`remaining ${remaining === 0 ? 'ok' : 'due'}`} role="status">
              {!paidOk ? 'Check the payment amounts.' : remaining === 0 ? 'Payment matches the bill.' : remaining > 0 ? `${money(remaining)} still to collect` : `${money(-remaining)} too much`}
            </div>
          ) : null}
          <Alert>{sale.error}</Alert>
          <Button
            className="wide big"
            busy={sale.busy && printAfterRef.current}
            disabled={!totals || remaining !== 0 || !paidOk || !buyerOk || sale.busy}
            onClick={() => {
              printAfterRef.current = true;
              void completeSale();
            }}
          >
            Save &amp; print bill <kbd className="hide-sm">F10</kbd>
          </Button>
          <div className="row2 hold-row">
            <Button variant="secondary" busy={sale.busy && !printAfterRef.current} disabled={!totals || remaining !== 0 || !paidOk || !buyerOk || sale.busy} onClick={() => void completeSale()}>
              Complete sale
            </Button>
            <Button variant="secondary" onClick={holdCart} disabled={sale.busy || cart.items.length === 0}>
              Hold bill
            </Button>
          </div>
          <div className="row2 hold-row">
            {held.length > 0 ? (
              <Button variant="ghost" onClick={() => setShowHeld(true)}>
                Bills on hold ({held.length})
              </Button>
            ) : (
              <span />
            )}
            <Button variant="ghost" onClick={clearCart} disabled={sale.busy || cart.items.length === 0}>
              Clear bill
            </Button>
          </div>
        </div>
      </aside>

      {metreFor ? (
        <Modal
          title={`How many metres? · ${metreFor.productName}`}
          onClose={() => {
            setMetreFor(null);
            setMetres('');
            scanRef.current?.focus();
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const cm = metresToCm(metres);
              if (!cm) return;
              addVariant(metreFor, cm);
              setMetreFor(null);
              setMetres('');
              scanRef.current?.focus();
            }}
          >
            <p className="muted">
              {money(metreFor.pricePaise)} per metre · {qtyText(Math.max(0, Number(metreFor.stock)), 'm')} left
            </p>
            <div className="field">
              <label htmlFor="metres">Metres</label>
              <input id="metres" autoFocus inputMode="decimal" value={metres} onChange={(e) => setMetres(e.target.value)} placeholder="e.g. 2.75" aria-invalid={metres !== '' && !metresToCm(metres) ? true : undefined} />
            </div>
            {metresToCm(metres) ? <p>Amount before discount: {money(Math.round((metresToCm(metres)! * metreFor.pricePaise) / 100))}</p> : null}
            <div className="modal-actions">
              <Button type="submit" disabled={!metresToCm(metres)}>
                Add to bill
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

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
            <div className="small muted">{itemsText(cart.items)} · to pay</div>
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

function GstAddedRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

/** Metres typed as "2.75"; the cart keeps centimetres. Shows what was typed until it is a valid amount. */
function MetreInput({ item, onChange }: { item: { qty: number; productName: string }; onChange: (cm: number) => void }) {
  const [text, setText] = useState(qtyNumber(item.qty, 'm'));
  useEffect(() => {
    if (metresToCm(text) !== item.qty) setText(qtyNumber(item.qty, 'm'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.qty]);
  return (
    <span className="metre-input">
      <input
        aria-label={`Metres of ${item.productName}`}
        inputMode="decimal"
        value={text}
        aria-invalid={metresToCm(text) ? undefined : true}
        onChange={(e) => {
          setText(e.target.value);
          const cm = metresToCm(e.target.value);
          if (cm && cm <= 100_000) onChange(cm);
        }}
        onBlur={() => setText(qtyNumber(item.qty, 'm'))}
      />{' '}
      m
    </span>
  );
}
