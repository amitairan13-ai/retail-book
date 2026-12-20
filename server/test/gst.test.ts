import { describe, expect, it } from 'vitest';
import { allocate, amountInWords, computeBill, computePurchase, earningPerUnit, mulDivRound, priceFromMarkup, pctToBp, roundToRupee, splitInclusive, type LineInput } from '../src/gst.js';
import { financialYear, istDate, istRange } from '../src/dates.js';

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

// The owner's worked examples from the textile POS spec (section 5). These numbers are locked.
const pc = (rupees: number, qty = 1, discPct = 0, gst = 5): LineInput => ({ qty, unit: 'pc', ratePaise: rupees * 100, discountBp: discPct * 100, gstRateBp: gst * 100 });
const metre = (rupees: number, cm: number, discPct = 0, gst = 5): LineInput => ({ qty: cm, unit: 'm', ratePaise: rupees * 100, discountBp: discPct * 100, gstRateBp: gst * 100 });

describe('computeBill: spec test cases', () => {
  const R = { registered: true };

  it('incl: saree 6,300 at 5% off, 2 shirts 1,299 at 5% off, 2.75 m fabric at 180', () => {
    const b = computeBill([pc(6300, 1, 5), pc(1299, 2, 5), metre(180, 275)], { ...R, taxMode: 'incl' });
    expect(b.lines.map((l) => l.amount)).toEqual([598_500, 246_810, 49_500]);
    expect(b.gross).toBe(939_300);
    expect(b.discount).toBe(44_490);
    expect(b.roundOff).toBe(-10);
    expect(b.total).toBe(894_800);
    expect(b.taxable).toBe(852_200);
    expect(b.gst).toBe(42_610);
    expect(b.cgst).toBe(21_305);
    expect(b.sgst).toBe(21_305);
    expect(b.taxable + b.cgst + b.sgst + b.roundOff).toBe(b.total);
  });

  it('incl: adding a blazer 5,900 with no discount makes To pay 14,848', () => {
    const b = computeBill([pc(6300, 1, 5), pc(1299, 2, 5), metre(180, 275), pc(5900, 1, 0, 18)], { ...R, taxMode: 'incl' });
    expect(b.gross).toBe(1_529_300);
    expect(b.discount).toBe(44_490);
    expect(b.roundOff).toBe(-10);
    expect(b.total).toBe(1_484_800);
  });

  it('incl vs excl: 1,000 item, 5% off, 5% GST', () => {
    const incl = computeBill([pc(1000, 1, 5)], { ...R, taxMode: 'incl' });
    expect(incl.total).toBe(95_000);
    expect(incl.taxable + incl.gst).toBe(95_000);
    const excl = computeBill([pc(1000, 1, 5)], { ...R, taxMode: 'excl' });
    expect(excl.amount).toBe(95_000);
    expect(excl.gst).toBe(4_750);
    expect(excl.roundOff).toBe(50);
    expect(excl.total).toBe(99_800);
    expect(excl.taxable + excl.gst + excl.roundOff).toBe(excl.total);
  });

  it('GST rate is the item rate: no automatic switch by price', () => {
    const b = computeBill([pc(6300, 1, 0, 5), pc(900, 1, 0, 18)], R);
    expect(b.lines.map((l) => l.rateBp)).toEqual([500, 1800]);
  });

  it('a shop without GSTIN charges no GST in either mode', () => {
    for (const taxMode of ['incl', 'excl'] as const) {
      const b = computeBill([pc(1000, 1, 5)], { registered: false, taxMode });
      expect(b.gst).toBe(0);
      expect(b.total).toBe(95_000);
    }
  });

  it('inter-state B2B: IGST only, same total', () => {
    const lines = [pc(6300, 1, 5), pc(1299, 2, 5), metre(180, 275)];
    const intra = computeBill(lines, R);
    const inter = computeBill(lines, { ...R, interState: true });
    expect(inter.cgst + inter.sgst).toBe(0);
    expect(inter.igst).toBe(intra.cgst + intra.sgst);
    expect(inter.total).toBe(intra.total);
  });

  it('every line and total reconciles to the paisa for many random bills', () => {
    let seed = 42;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
    for (let i = 0; i < 300; i++) {
      const lines = Array.from({ length: 1 + rnd(6) }, () =>
        rnd(3) === 0 ? metre(1 + rnd(900), 25 + rnd(2000), rnd(30), [0, 5, 12, 18][rnd(4)]!) : pc(1 + rnd(20000), 1 + rnd(5), rnd(50), [0, 5, 12, 18][rnd(4)]!),
      );
      for (const taxMode of ['incl', 'excl'] as const) {
        const b = computeBill(lines, { registered: true, taxMode, interState: rnd(2) === 0 });
        for (const l of b.lines) {
          expect(l.taxable + l.cgst + l.sgst + l.igst).toBe(l.net);
          expect(l.gross - l.discount).toBe(l.amount);
        }
        expect(b.taxable + b.cgst + b.sgst + b.igst + b.roundOff).toBe(b.total);
        expect(b.total % 100).toBe(0);
      }
    }
  });

  it('refuses bad input', () => {
    expect(() => computeBill([], R)).toThrow();
    expect(() => computeBill([pc(100, 0)], R)).toThrow(/quantity/);
    expect(() => computeBill([{ ...pc(100), discountBp: 10_001 }], R)).toThrow(/discount/);
    expect(() => computeBill([{ ...pc(100), qty: 1.5 }], R)).toThrow();
  });
});

describe('computePurchase: spec test cases', () => {
  it('shirt 40 x 500, kurti 30 x 420, fabric 60 m x 95, 5%, 2% discount, other state', () => {
    const p = computePurchase(
      [
        { qty: 40, unit: 'pc', ratePaise: 50_000, gstRateBp: 500 },
        { qty: 30, unit: 'pc', ratePaise: 42_000, gstRateBp: 500 },
        { qty: 6_000, unit: 'm', ratePaise: 9_500, gstRateBp: 500 },
      ],
      200,
      true,
    );
    expect(p.gross).toBe(3_830_000);
    expect(p.discount).toBe(76_600);
    expect(p.net).toBe(3_753_400);
    expect(p.igst).toBe(187_670);
    expect(p.cgst + p.sgst).toBe(0);
    expect(p.roundOff).toBe(30);
    expect(p.total).toBe(3_941_100);
    expect(p.lines.map((l) => l.costPaise)).toEqual([49_000, 41_160, 9_310]);
  });

  it('two sarees from one supplier: 5 x 100 and 5 x 500, 5%, 2% discount -> 3,087', () => {
    const p = computePurchase(
      [
        { qty: 5, unit: 'pc', ratePaise: 10_000, gstRateBp: 500 },
        { qty: 5, unit: 'pc', ratePaise: 50_000, gstRateBp: 500 },
      ],
      200,
      false,
    );
    expect(p.total).toBe(308_700);
    expect(p.cgst + p.sgst).toBe(p.gst);
  });

  it('earning: cost 490, price 1,200 incl 5%, max disc 5% -> earns 595.71', () => {
    const e = earningPerUnit(120_000, 500, 500, 49_000, 'incl');
    expect(e.sellsAt).toBe(114_000);
    expect(e.beforeGst).toBe(108_571);
    expect(e.earn).toBe(59_571);
  });

  it('same markup rounds up to the next Rs 10', () => {
    expect(priceFromMarkup(49_000, 10_000, 500, 'incl')).toBe(103_000); // 490 x 2 = 980, +5% = 1,029 -> 1,030
    expect(priceFromMarkup(49_000, 10_000, 500, 'excl')).toBe(98_000);
  });
});

describe('helpers', () => {
  it('mulDivRound is exact for huge products', () => {
    expect(mulDivRound(100_000_000, 1_000_000_000, 10_000)).toBe(10_000_000_000_000);
    expect(() => mulDivRound(100_000, 1_000_000_000_00, 1)).toThrow(/too large/);
    expect(mulDivRound(1, 1, 2)).toBe(1);
    expect(mulDivRound(1, 1, 3)).toBe(0);
  });
  it('pctToBp reads what a person types', () => {
    expect(pctToBp('5')).toBe(500);
    expect(pctToBp('12.5%')).toBe(1250);
    expect(pctToBp('')).toBe(0);
    expect(pctToBp('101')).toBeNull();
    expect(pctToBp('abc')).toBeNull();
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

describe('GST states', () => {
  it('reads the state from a GSTIN', async () => {
    const { stateName } = await import('../src/states.js');
    expect(stateName('24AAACS1234C1Z5')).toBe('Gujarat');
    expect(stateName('29')).toBe('Karnataka');
    expect(stateName('99')).toBe('');
    expect(stateName(null)).toBe('');
  });
});
