import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { key, makeProduct, setup, signupOwner, teardown, type TestCtx } from './helpers.js';
import { billDateInstant } from '../src/routes/bills.js';
import { istDate } from '../src/dates.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

const cash = (amountPaise: number) => [{ method: 'cash', amountPaise }];

describe('billing header: bill no. and bill date', () => {
  it('shows the next number, takes a typed number once, and moves the counter past it', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app, { storeCode: 'DV' });
    const [v] = await makeProduct(owner, storeId, [100_000]);
    const first = (await owner.get(`/api/bills/next-no?storeId=${storeId}`)).json();
    expect(first.next).toBe(1);
    expect(first.prefix).toMatch(/^DV\/\d{4}\/$/);

    const typed = await owner.post('/api/bills', { storeId, idempotencyKey: key(), billNo: 41, lines: [{ variantId: v!.id, qty: 1 }], payments: cash(100_000) });
    expect(typed.statusCode, typed.body).toBe(201);
    expect(typed.json().bill.invoiceNo).toBe(`${first.prefix}41`);

    const again = await owner.post('/api/bills', { storeId, idempotencyKey: key(), billNo: 41, lines: [{ variantId: v!.id, qty: 1 }], payments: cash(100_000) });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.message).toContain('already used');

    expect((await owner.get(`/api/bills/next-no?storeId=${storeId}`)).json().next).toBe(42);
    const auto = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: cash(100_000) });
    expect(auto.json().bill.invoiceNo).toBe(`${first.prefix}42`);

    // Owner continues numbering from an old bill book; cannot go back below a used number.
    expect((await owner.patch('/api/bills/next-no', { storeId, next: 30 })).statusCode).toBe(400);
    expect((await owner.patch('/api/bills/next-no', { storeId, next: 500 })).statusCode).toBe(200);
    expect((await owner.get(`/api/bills/next-no?storeId=${storeId}`)).json().next).toBe(500);
  });

  it('files a bill under an earlier date, never a future one', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [50_000]);
    const yesterday = istDate(new Date(Date.now() - 86_400_000));
    const res = await owner.post('/api/bills', { storeId, idempotencyKey: key(), billDate: yesterday, lines: [{ variantId: v!.id, qty: 1 }], payments: cash(50_000) });
    expect(res.statusCode, res.body).toBe(201);
    expect(istDate(new Date(res.json().bill.createdAt))).toBe(yesterday);

    const tomorrow = istDate(new Date(Date.now() + 2 * 86_400_000));
    const future = await owner.post('/api/bills', { storeId, idempotencyKey: key(), billDate: tomorrow, lines: [{ variantId: v!.id, qty: 1 }], payments: cash(50_000) });
    expect(future.statusCode).toBe(400);
    expect(future.json().error.message).toContain('future');
  });

  it('works out the instant for a back-dated bill', () => {
    const now = new Date('2026-12-21T06:00:00Z'); // 11:30 IST
    expect(billDateInstant('2026-12-20', now).toISOString()).toBe('2026-12-20T06:00:00.000Z');
    expect(() => billDateInstant('2026-12-22', now)).toThrow(/future/);
    expect(() => billDateInstant('2025-01-01', now)).toThrow(/one year/);
  });
});

describe('dashboard, stock screen and registers', () => {
  it('adds up sales, profit, GST, payments, stock and low stock', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [a, b] = await makeProduct(owner, storeId, [105_000, 52_500], 3);
    const costs = await ctx.pool.query('SELECT id, cost_paise FROM variants WHERE id = ANY($1)', [[a!.id, b!.id]]);
    const costOf = (id: string) => Number(costs.rows.find((r) => r.id === id).cost_paise);
    const bill1 = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: a!.id, qty: 2 }], payments: [{ method: 'upi', amountPaise: 210_000 }] });
    expect(bill1.statusCode, bill1.body).toBe(201);
    const bill2 = await owner.post('/api/bills', { storeId, idempotencyKey: key(), customer: { mobile: '9123400001', name: 'Test Khata' }, lines: [{ variantId: b!.id, qty: 1 }], payments: [{ method: 'udhaar', amountPaise: 52_500 }] });
    expect(bill2.statusCode, bill2.body).toBe(201);

    const today = istDate(new Date());
    const d = (await owner.get(`/api/reports/dashboard?storeId=${storeId}&from=${today}&to=${today}`)).json();
    expect(d.sales).toMatchObject({ bills: 2, totalPaise: 262_500, averagePaise: 131_250 });
    const taxable = bill1.json().bill.taxablePaise + bill2.json().bill.taxablePaise;
    expect(d.gstPaise).toBe(262_500 - taxable);
    expect(d.profit.paise).toBe(taxable - 2 * costOf(a!.id) - costOf(b!.id));
    expect(d.payments.find((p: any) => p.method === 'upi').amountPaise).toBe(210_000);
    expect(d.payments.find((p: any) => p.method === 'udhaar').amountPaise).toBe(52_500);
    expect(d.udhaar.paise).toBe(52_500);
    expect(d.series.by).toBe('day');
    expect(d.series.points.at(-1).totalPaise).toBe(262_500);
    expect(d.top[0].qty).toBe(2);
    // a: 3 bought, 2 sold -> 1 left (low); b: 3 bought, 1 sold -> 2 left (low, 2 pc or less).
    expect(d.stock.low).toBe(2);
    expect(d.stock.valuePaise).toBe(costOf(a!.id) + 2 * costOf(b!.id));
    expect(d.recent).toHaveLength(2);

    // A financial-year view groups by month.
    const fy = (await owner.get(`/api/reports/dashboard?storeId=${storeId}&from=2026-04-01&to=2027-03-31`)).json();
    expect(fy.series.by).toBe('month');
    expect(fy.series.points).toHaveLength(12);

    // Stock screen: filters and totals.
    const all = (await owner.get(`/api/stock/items?storeId=${storeId}`)).json();
    expect(all.items).toHaveLength(2);
    expect(all.totals).toMatchObject({ pcs: 3, cm: 0, valuePaise: costOf(a!.id) + 2 * costOf(b!.id), priceValuePaise: 105_000 + 2 * 52_500 });
    expect(all.items[0]).toHaveProperty('hsn');
    expect((await owner.get(`/api/stock/items?storeId=${storeId}&filter=low`)).json().items).toHaveLength(2);
    expect((await owner.get(`/api/stock/items?storeId=${storeId}&filter=noprice`)).json().items).toHaveLength(0);
    expect((await owner.get(`/api/stock/items?storeId=${storeId}&q=${a!.barcode}`)).json().items).toHaveLength(1);

    // Sales register: search by name, totals row, pay modes.
    const reg = (await owner.get(`/api/bills?storeId=${storeId}&q=khata`)).json();
    expect(reg.bills).toHaveLength(1);
    expect(reg.bills[0].payModes).toEqual(['udhaar']);
    const full = (await owner.get(`/api/bills?storeId=${storeId}`)).json();
    expect(full.totals).toMatchObject({ totalPaise: 262_500, qtyPcs: 3, gstPaise: 262_500 - taxable });
  });
});

describe('printed bill details', () => {
  it('saves the top line, PAN and bank details and prints them on the bill', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    expect((await owner.patch('/api/org', { pan: 'BAD' })).statusCode).toBe(400);
    const res = await owner.patch('/api/org', { billHeader: '!! Shree Ganeshaya Namah !!', pan: 'abcde1234f', bankDetails: 'A/c 123 · HDFC · HDFC0000251' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().org).toMatchObject({ pan: 'ABCDE1234F', billHeader: '!! Shree Ganeshaya Namah !!' });
    expect((await owner.get('/api/auth/me')).json().org.bankDetails).toBe('A/c 123 · HDFC · HDFC0000251');
    const [v] = await makeProduct(owner, storeId, [10_000]);
    const bill = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: cash(10_000) });
    expect(bill.json().bill).toMatchObject({ billHeader: '!! Shree Ganeshaya Namah !!', pan: 'ABCDE1234F', bankDetails: 'A/c 123 · HDFC · HDFC0000251' });
  });
});
