// Pure money and GST maths. No database, so it is easy to test exhaustively.
// All amounts are whole paise. Selling prices are GST-inclusive, as on Indian MRP tags.

export type Unit = 'pc' | 'm';
/** Quantities are whole numbers: pieces for 'pc', centimetres for 'm' (2.75 m = 275). Never floats. */
export const UNIT_DIVISOR: Record<Unit, number> = { pc: 1, m: 100 };
/** 'incl': the tag price includes GST. 'excl': GST is added on top of the net amount, at the bottom of the bill. */
export type TaxMode = 'incl' | 'excl';
export const GST_RATES_BP = [0, 300, 500, 1200, 1800, 2800, 4000] as const;

/** round(a * b / c) for non-negative integers, exact even when a * b is far beyond 2^53 (half rounds up). */
export function mulDivRound(a: number, b: number, c: number): number {
  if (c <= 0) throw new Error('divide by zero');
  const n = BigInt(a) * BigInt(b);
  const d = BigInt(c);
  const q = (n * 2n + d) / (d * 2n);
  const out = Number(q);
  if (!Number.isSafeInteger(out)) throw new Error('amount too large');
  return out;
}

export interface TaxSplit {
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}

/**
 * Splits a GST-inclusive amount into taxable value + tax that add up exactly.
 * Same state: CGST + SGST (half each). Other state (B2B buyer elsewhere): all of it is IGST.
 */
export function splitInclusive(netPaise: number, rateBp: number, interState = false): TaxSplit {
  assertPaise(netPaise);
  if (rateBp === 0) return { taxable: netPaise, cgst: 0, sgst: 0, igst: 0 };
  const taxable = Math.round((netPaise * 10_000) / (10_000 + rateBp));
  const tax = netPaise - taxable;
  if (interState) return { taxable, cgst: 0, sgst: 0, igst: tax };
  const cgst = Math.floor(tax / 2);
  return { taxable, cgst, sgst: tax - cgst, igst: 0 };
}

/** 2-digit GST state code of a GSTIN ("29ABCDE1234F1Z5" -> "29"). */
export const stateOfGstin = (gstin: string) => gstin.slice(0, 2);

/**
 * Shares `amount` across `weights` in proportion, in whole paise, so the parts add up
 * to exactly `amount` (largest-remainder method). Used to spread a bill discount.
 */
export function allocate(amount: number, weights: number[]): number[] {
  assertPaise(amount);
  const total = weights.reduce((a, b) => a + b, 0);
  if (amount === 0 || weights.length === 0) return weights.map(() => 0);
  if (total <= 0) throw new Error('cannot allocate across zero weights');
  const raw = weights.map((w) => (amount * w) / total);
  const parts = raw.map((r) => Math.floor(r));
  let left = amount - parts.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) parts[order[k]!.i]! += 1;
  return parts;
}

/** Rounds a bill to the nearest rupee, as Indian shops do. Returns the round-off in paise (-50..+50). */
export function roundToRupee(paise: number): { total: number; roundOff: number } {
  assertPaise(paise);
  const total = Math.round(paise / 100) * 100;
  return { total, roundOff: total - paise };
}

export function assertPaise(n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`invalid paise amount: ${n}`);
}

export interface LineInput {
  /** Pieces, or centimetres for metre items. */
  qty: number;
  unit: Unit;
  /** Per piece, or per metre. Includes GST in 'incl' mode, excludes it in 'excl' mode. */
  ratePaise: number;
  /** Line discount in basis points: 500 = 5%. */
  discountBp: number;
  gstRateBp: number;
}

export interface LineResult extends TaxSplit {
  /** qty x rate, before discount. */
  gross: number;
  discount: number;
  /** After discount. 'incl': includes GST. 'excl': before GST. */
  amount: number;
  /** What the customer pays for this line: amount, plus GST in 'excl' mode. */
  net: number;
  rateBp: number;
}

export interface BillOptions {
  /** Store has a GSTIN. Unregistered stores issue bills of supply with no GST. */
  registered: boolean;
  /** B2B buyer in another state: IGST instead of CGST + SGST. */
  interState?: boolean;
  taxMode?: TaxMode;
}

export interface BillTotals {
  lines: LineResult[];
  gross: number;
  discount: number;
  /** Sum of line amounts after discount (what the billing screen calls Net in 'excl' mode). */
  amount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** Total GST. Added on top only in 'excl' mode; included in the prices in 'incl' mode. */
  gst: number;
  roundOff: number;
  total: number;
  taxMode: TaxMode;
}

/** One line, per the shop's rules: amount = qty x rate x (1 - discount%), rounded once. */
export function computeLine(l: LineInput, opts: BillOptions): LineResult {
  if (!Number.isSafeInteger(l.qty) || l.qty <= 0) throw new Error('quantity must be more than zero');
  if (l.unit !== 'pc' && l.unit !== 'm') throw new Error('unknown unit');
  assertPaise(l.ratePaise);
  if (!Number.isInteger(l.discountBp) || l.discountBp < 0 || l.discountBp > 10_000) throw new Error('discount must be between 0% and 100%');
  if (!Number.isInteger(l.gstRateBp) || l.gstRateBp < 0 || l.gstRateBp > 10_000) throw new Error('invalid GST rate');
  const div = UNIT_DIVISOR[l.unit];
  const gross = mulDivRound(l.qty, l.ratePaise, div);
  const amount = mulDivRound(l.qty * (10_000 - l.discountBp), l.ratePaise, div * 10_000);
  const rateBp = opts.registered ? l.gstRateBp : 0;
  const mode = opts.taxMode ?? 'incl';
  let split: TaxSplit;
  let net: number;
  if (mode === 'incl') {
    split = splitInclusive(amount, rateBp, opts.interState);
    net = amount;
  } else {
    const tax = mulDivRound(amount, rateBp, 10_000);
    split = splitTax(amount, tax, opts.interState);
    net = amount + tax;
  }
  return { gross, discount: gross - amount, amount, net, rateBp, ...split };
}

function splitTax(taxable: number, tax: number, interState = false): TaxSplit {
  if (interState) return { taxable, cgst: 0, sgst: 0, igst: tax };
  const cgst = Math.floor(tax / 2);
  return { taxable, cgst, sgst: tax - cgst, igst: 0 };
}

/**
 * The printed GST summary splits each rate's tax as CGST = floor(tax / 2), SGST = the rest.
 * Lines are split one by one, so a rate group can be a paisa short on CGST: move that paisa from
 * SGST to CGST on odd-tax lines. Each line's total tax never changes, so every line still adds up.
 */
function balanceCgstByRate(lines: LineResult[]): void {
  const byRate = new Map<number, LineResult[]>();
  for (const l of lines) if (l.igst === 0) byRate.set(l.rateBp, [...(byRate.get(l.rateBp) ?? []), l]);
  for (const group of byRate.values()) {
    const tax = group.reduce((a, l) => a + l.cgst + l.sgst, 0);
    let short = Math.floor(tax / 2) - group.reduce((a, l) => a + l.cgst, 0);
    for (const l of group) {
      if (short <= 0) break;
      if (l.sgst > l.cgst) {
        l.cgst += 1;
        l.sgst -= 1;
        short -= 1;
      }
    }
  }
}

/** Full bill: each line, then the total rounded to the nearest rupee. */
export function computeBill(lines: LineInput[], opts: BillOptions): BillTotals {
  if (lines.length === 0) throw new Error('bill has no lines');
  const out = lines.map((l) => computeLine(l, opts));
  balanceCgstByRate(out);
  const sum = (k: 'gross' | 'discount' | 'amount' | 'net' | 'taxable' | 'cgst' | 'sgst' | 'igst') => out.reduce((a, l) => a + l[k], 0);
  const { total, roundOff } = roundToRupee(sum('net'));
  return {
    lines: out,
    gross: sum('gross'),
    discount: sum('discount'),
    amount: sum('amount'),
    taxable: sum('taxable'),
    cgst: sum('cgst'),
    sgst: sum('sgst'),
    igst: sum('igst'),
    gst: sum('cgst') + sum('sgst') + sum('igst'),
    roundOff,
    total,
    taxMode: opts.taxMode ?? 'incl',
  };
}

export interface PurchaseLineInput {
  /** Pieces, or centimetres for metre items. */
  qty: number;
  unit: Unit;
  /** Supplier's rate per piece / per metre, before GST. */
  ratePaise: number;
  gstRateBp: number;
}

export interface PurchaseTotals {
  lines: { gross: number; net: number; gst: number; costPaise: number }[];
  gross: number;
  discount: number;
  net: number;
  cgst: number;
  sgst: number;
  igst: number;
  gst: number;
  roundOff: number;
  total: number;
}

/**
 * A supplier's bill, as the spec defines it: gross per line, bill discount % off each line, GST on the net,
 * total rounded to the rupee. Supplier in another state: IGST. Cost of one piece / metre = rate x (1 - discount%).
 */
export function computePurchase(lines: PurchaseLineInput[], discountBp: number, interState: boolean): PurchaseTotals {
  if (lines.length === 0) throw new Error('purchase has no lines');
  if (!Number.isInteger(discountBp) || discountBp < 0 || discountBp > 10_000) throw new Error('discount must be between 0% and 100%');
  const out = lines.map((l) => {
    if (!Number.isSafeInteger(l.qty) || l.qty <= 0) throw new Error('quantity must be more than zero');
    if (l.unit === 'pc' && l.qty > 1_000_000) throw new Error('quantity too large');
    assertPaise(l.ratePaise);
    if (!Number.isInteger(l.gstRateBp) || l.gstRateBp < 0 || l.gstRateBp > 10_000) throw new Error('invalid GST rate');
    const div = UNIT_DIVISOR[l.unit];
    const gross = mulDivRound(l.qty, l.ratePaise, div);
    const net = mulDivRound(gross, 10_000 - discountBp, 10_000);
    const gst = mulDivRound(net, l.gstRateBp, 10_000);
    return { gross, net, gst, costPaise: mulDivRound(l.ratePaise, 10_000 - discountBp, 10_000) };
  });
  const gross = out.reduce((a, l) => a + l.gross, 0);
  const net = out.reduce((a, l) => a + l.net, 0);
  const gst = out.reduce((a, l) => a + l.gst, 0);
  const { total, roundOff } = roundToRupee(net + gst);
  const cgst = interState ? 0 : Math.floor(gst / 2);
  return { lines: out, gross, discount: gross - net, net, cgst, sgst: interState ? 0 : gst - cgst, igst: interState ? gst : 0, gst, roundOff, total };
}

/** What the owner earns on one piece sold at the max discount: selling price after discount, without GST, minus cost. */
export function earningPerUnit(pricePaise: number, maxDiscountBp: number, gstRateBp: number, costPaise: number, taxMode: TaxMode): { sellsAt: number; beforeGst: number; earn: number } {
  const sellsAt = mulDivRound(pricePaise, 10_000 - maxDiscountBp, 10_000);
  const beforeGst = taxMode === 'incl' ? mulDivRound(sellsAt, 10_000, 10_000 + gstRateBp) : sellsAt;
  return { sellsAt, beforeGst, earn: beforeGst - costPaise };
}

/** "Same markup on cost for all": cost + markup%, plus GST when tag prices include it, rounded up to the next Rs 10. */
export function priceFromMarkup(costPaise: number, markupBp: number, gstRateBp: number, taxMode: TaxMode): number {
  let p = mulDivRound(costPaise, 10_000 + markupBp, 10_000);
  if (taxMode === 'incl') p = mulDivRound(p, 10_000 + gstRateBp, 10_000);
  return Math.ceil(p / 1000) * 1000;
}

/** "5.5" or "5" (percent as typed) -> basis points. null if invalid or outside 0..100. */
export function pctToBp(input: string): number | null {
  const s = input.replace(/[%\s]/g, '');
  if (s === '') return 0;
  if (!/^\d{1,3}(\.\d{0,2})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const bp = Number(w) * 100 + Number((f + '00').slice(0, 2));
  return bp <= 10_000 ? bp : null;
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function below100(n: number): string {
  if (n < 20) return ONES[n]!;
  const t = TENS[Math.floor(n / 10)]!;
  return n % 10 ? `${t}-${ONES[n % 10]}` : t;
}

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} hundred` : '', r ? below100(r) : ''].filter(Boolean).join(' ');
}

/** Whole number in words, Indian system (thousand, lakh, crore). */
export function numberInWords(n: number): string {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`invalid number: ${n}`);
  if (n === 0) return 'zero';
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  return [
    crore ? `${numberInWords(crore)} crore` : '',
    lakh ? `${below100(lakh)} lakh` : '',
    thousand ? `${below100(thousand)} thousand` : '',
    rest ? below1000(rest) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** "Rupees fifteen thousand two hundred ninety-three only", as printed on Indian invoices. */
export function amountInWords(paise: number): string {
  assertPaise(paise);
  const rupees = Math.floor(paise / 100);
  const p = paise % 100;
  return `Rupees ${numberInWords(rupees)}${p ? ` and ${below100(p)} paise` : ''} only`;
}
