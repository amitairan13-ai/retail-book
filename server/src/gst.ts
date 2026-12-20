// Pure money and GST maths. No database, so it is easy to test exhaustively.
// All amounts are whole paise. Selling prices are GST-inclusive, as on Indian MRP tags.

/** Apparel slab (GST 2.0, from 22 Sep 2025): 5% when the value per piece is up to Rs 2,500, else 18%. */
export const APPAREL_THRESHOLD_TAXABLE_PAISE = 250_000;
export const APPAREL_LOW_RATE_BP = 500;
export const APPAREL_HIGH_RATE_BP = 1800;

export type GstMode = 'apparel' | 'fixed';

/**
 * Rate for one line in basis points (500 = 5%).
 * For apparel the slab depends on the taxable value of one piece after discount.
 * We test the 5% slab: if the price excluding 5% GST is <= Rs 2,500 the piece is in
 * the 5% slab (i.e. GST-inclusive price per piece <= Rs 2,625). Otherwise 18%.
 */
export function gstRateFor(mode: GstMode, fixedRateBp: number | null, netPaise: number, qty: number, registered: boolean): number {
  if (!registered) return 0;
  if (mode === 'fixed') return fixedRateBp ?? 0;
  if (qty <= 0) throw new Error('qty must be positive');
  const perPiece = netPaise / qty;
  const taxableAtLow = (perPiece * 10_000) / (10_000 + APPAREL_LOW_RATE_BP);
  return taxableAtLow <= APPAREL_THRESHOLD_TAXABLE_PAISE ? APPAREL_LOW_RATE_BP : APPAREL_HIGH_RATE_BP;
}

export interface TaxSplit {
  taxable: number;
  cgst: number;
  sgst: number;
}

/** Splits a GST-inclusive amount into taxable value + CGST + SGST that add up exactly. */
export function splitInclusive(netPaise: number, rateBp: number): TaxSplit {
  assertPaise(netPaise);
  if (rateBp === 0) return { taxable: netPaise, cgst: 0, sgst: 0 };
  const taxable = Math.round((netPaise * 10_000) / (10_000 + rateBp));
  const tax = netPaise - taxable;
  const cgst = Math.floor(tax / 2);
  return { taxable, cgst, sgst: tax - cgst };
}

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
  qty: number;
  unitPricePaise: number;
  lineDiscountPaise: number;
  gstMode: GstMode;
  fixedRateBp: number | null;
}

export interface LineResult extends TaxSplit {
  gross: number;
  discount: number;
  net: number;
  rateBp: number;
}

export interface BillTotals {
  lines: LineResult[];
  gross: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  roundOff: number;
  total: number;
}

/** Full bill maths: line discounts, bill discount spread across lines, GST per line, round-off. */
export function computeBill(lines: LineInput[], billDiscountPaise: number, registered: boolean): BillTotals {
  if (lines.length === 0) throw new Error('bill has no lines');
  assertPaise(billDiscountPaise);
  const afterLineDiscount = lines.map((l) => {
    if (!Number.isInteger(l.qty) || l.qty <= 0) throw new Error('qty must be a positive whole number');
    assertPaise(l.unitPricePaise);
    assertPaise(l.lineDiscountPaise);
    const gross = l.unitPricePaise * l.qty;
    if (l.lineDiscountPaise > gross) throw new Error('line discount is more than the line amount');
    return { gross, net: gross - l.lineDiscountPaise };
  });
  const subtotal = afterLineDiscount.reduce((a, l) => a + l.net, 0);
  if (billDiscountPaise > subtotal) throw new Error('bill discount is more than the bill amount');
  const shares = billDiscountPaise > 0 ? allocate(billDiscountPaise, afterLineDiscount.map((l) => l.net)) : lines.map(() => 0);

  const out: LineResult[] = lines.map((l, i) => {
    const base = afterLineDiscount[i]!;
    const discount = l.lineDiscountPaise + shares[i]!;
    const net = base.gross - discount;
    const rateBp = gstRateFor(l.gstMode, l.fixedRateBp, net, l.qty, registered);
    return { gross: base.gross, discount, net, rateBp, ...splitInclusive(net, rateBp) };
  });
  const sum = (k: keyof LineResult) => out.reduce((a, l) => a + l[k], 0);
  const netTotal = sum('net');
  const { total, roundOff } = roundToRupee(netTotal);
  return {
    lines: out,
    gross: sum('gross'),
    discount: sum('discount'),
    taxable: sum('taxable'),
    cgst: sum('cgst'),
    sgst: sum('sgst'),
    roundOff,
    total,
  };
}
