import { describe, expect, it } from 'vitest';
import { allocate, amountInWords, computeBill, gstRateFor, roundToRupee, splitInclusive } from '../src/gst.js';
import { financialYear, istDate, istRange } from '../src/dates.js';

describe('apparel GST slab', () => {
  it('is 5% up to Rs 2,625 inclusive per piece (Rs 2,500 taxable) and 18% above', () => {
    expect(gstRateFor('apparel', null, 262_500, 1, true)).toBe(500);
    expect(gstRateFor('apparel', null, 262_501, 1, true)).toBe(1800);
    expect(gstRateFor('apparel', null, 99_900, 1, true)).toBe(500);
  });
  it('looks at the price per piece, not the line total', () => {
    expect(gstRateFor('apparel', null, 3 * 200_000, 3, true)).toBe(500);
    expect(gstRateFor('apparel', null, 3 * 300_000, 3, true)).toBe(1800);
  });
  it('uses the fixed rate for non-apparel and zero when the store is not GST registered', () => {
    expect(gstRateFor('fixed', 1200, 500_000, 1, true)).toBe(1200);
    expect(gstRateFor('apparel', null, 500_000, 1, false)).toBe(0);
  });
});

describe('splitInclusive', () => {
  it('always adds back up to the inclusive amount', () => {
    for (let net = 0; net < 50_000; net += 37) {
      for (const rate of [0, 500, 1200, 1800]) {
        const s = splitInclusive(net, rate);
        expect(s.taxable + s.cgst + s.sgst).toBe(net);
        expect(Math.abs(s.cgst - s.sgst)).toBeLessThanOrEqual(1);
      }
    }
  });
  it('matches hand calculation', () => {
    expect(splitInclusive(105_000, 500)).toEqual({ taxable: 100_000, cgst: 2_500, sgst: 2_500, igst: 0 });
    expect(splitInclusive(118_000, 1800)).toEqual({ taxable: 100_000, cgst: 9_000, sgst: 9_000, igst: 0 });
  });
  it('rejects bad amounts', () => {
    expect(() => splitInclusive(-1, 500)).toThrow();
    expect(() => splitInclusive(1.5, 500)).toThrow();
  });
});

describe('allocate', () => {
  it('splits exactly with no lost paise', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
    for (let amt = 1; amt < 2000; amt += 97) {
      const parts = allocate(amt, [333, 1, 7777, 50]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(amt);
    }
  });
});

describe('roundToRupee', () => {
  it('rounds to nearest rupee', () => {
    expect(roundToRupee(99_949)).toEqual({ total: 99_900, roundOff: -49 });
    expect(roundToRupee(99_950)).toEqual({ total: 100_000, roundOff: 50 });
    expect(roundToRupee(100_000)).toEqual({ total: 100_000, roundOff: 0 });
  });
});

describe('computeBill', () => {
  const line = (unit: number, qty = 1, disc = 0) => ({ qty, unitPricePaise: unit, lineDiscountPaise: disc, gstMode: 'apparel' as const, fixedRateBp: null });

  it('totals reconcile: taxable + taxes + round-off = total', () => {
    const b = computeBill([line(149_900, 2), line(349_900), line(59_950, 3, 1_000)], 12_345, true);
    expect(b.taxable + b.cgst + b.sgst + b.roundOff).toBe(b.total);
    expect(b.total % 100).toBe(0);
    expect(b.discount).toBe(1_000 + 12_345);
    for (const l of b.lines) expect(l.taxable + l.cgst + l.sgst).toBe(l.net);
  });

  it('a discount can move a piece from the 18% slab into the 5% slab', () => {
    const before = computeBill([line(300_000)], 0, true);
    expect(before.lines[0]!.rateBp).toBe(1800);
    const after = computeBill([line(300_000)], 50_000, true);
    expect(after.lines[0]!.rateBp).toBe(500);
    expect(after.total).toBe(250_000);
  });

  it('inter-state B2B bills put all tax in IGST, and still reconcile', () => {
    const b = computeBill([line(149_900, 2), line(349_900), line(59_950, 3, 1_000)], 12_345, true, true);
    expect(b.cgst).toBe(0);
    expect(b.sgst).toBe(0);
    expect(b.igst).toBeGreaterThan(0);
    expect(b.taxable + b.igst + b.roundOff).toBe(b.total);
    const intra = computeBill([line(149_900, 2), line(349_900), line(59_950, 3, 1_000)], 12_345, true, false);
    expect(intra.cgst + intra.sgst).toBe(b.igst);
    expect(intra.total).toBe(b.total);
  });

  it('matches the worked example in the textile POS spec (saree, shirts, blazer)', () => {
    // Saree is HSN 5007 (silk fabric): flat 5% whatever the price. Shirts and blazer follow the apparel slab.
    const saree = { qty: 1, unitPricePaise: 630_000, lineDiscountPaise: 0, gstMode: 'fixed' as const, fixedRateBp: 500 };
    const b = computeBill([saree, line(129_900, 2), line(590_000)], 0, true);
    expect(b.lines.map((l) => l.rateBp)).toEqual([500, 500, 1800]);
    expect(b.lines.map((l) => l.taxable)).toEqual([600_000, 247_429, 500_000]);
    expect(b.total).toBe(1_479_800);
  });

  it('refuses discounts larger than the amount', () => {
    expect(() => computeBill([line(1_000, 1, 2_000)], 0, true)).toThrow(/line discount/);
    expect(() => computeBill([line(1_000)], 2_000, true)).toThrow(/bill discount/);
    expect(() => computeBill([], 0, true)).toThrow();
  });
});

describe('amountInWords', () => {
  it('writes rupees in the Indian system', () => {
    expect(amountInWords(1_529_300)).toBe('Rupees fifteen thousand two hundred ninety-three only');
    expect(amountInWords(0)).toBe('Rupees zero only');
    expect(amountInWords(100)).toBe('Rupees one only');
    expect(amountInWords(12_345_678_90)).toBe('Rupees one crore twenty-three lakh forty-five thousand six hundred seventy-eight and ninety paise only');
    expect(amountInWords(5_050)).toBe('Rupees fifty and fifty paise only');
  });
});

describe('IST dates and financial year', () => {
  it('switches financial year at midnight IST on 1 April', () => {
    expect(financialYear(new Date('2027-03-31T18:29:59Z'))).toBe('2627'); // 23:59:59 IST, 31 Mar
    expect(financialYear(new Date('2027-03-31T18:30:00Z'))).toBe('2728'); // 00:00 IST, 1 Apr
    expect(financialYear(new Date('2099-12-01T00:00:00Z'))).toBe('9900');
  });
  it('gives the IST calendar day', () => {
    expect(istDate(new Date('2026-12-20T19:00:00Z'))).toBe('2026-12-21');
    expect(istDate(new Date('2026-12-20T18:29:00Z'))).toBe('2026-12-20');
  });
  it('builds day ranges and rejects bad dates', () => {
    const r = istRange('2026-12-01', '2026-12-01');
    expect(r.start.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-01T18:30:00.000Z');
    expect(() => istRange('2026-12-05', '2026-12-01')).toThrow();
    expect(() => istRange('2026-13-45', '2026-12-01')).toThrow();
  });
});
