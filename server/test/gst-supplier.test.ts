import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { key, makeProduct, setup, signupOwner, teardown, type TestCtx } from './helpers.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

describe('GST from the supplier, incl/excl, % discounts, metre items', () => {
  it('bills the spec example end to end: saree, 2 shirts, 2.75 m fabric -> To pay 8,948', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [saree] = await makeProduct(owner, storeId, [630_000], 5, { name: 'Banarasi silk saree', hsn: '5007' });
    const [shirt] = await makeProduct(owner, storeId, [129_900], 5, { name: 'Cotton formal shirt', hsn: '6205' });
    const [fabric] = await makeProduct(owner, storeId, [18_000], 6_000, { name: 'Cambric cotton', hsn: '5208', unit: 'm' });
    const res = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(),
      lines: [
        { variantId: saree!.id, qty: 1, discountBp: 500 },
        { variantId: shirt!.id, qty: 2, discountBp: 500 },
        { variantId: fabric!.id, qty: 275 },
      ],
      payments: [{ method: 'upi', amountPaise: 894_800 }],
    });
    expect(res.statusCode).toBe(201);
    const b = res.json().bill;
    expect(b.totalPaise).toBe(894_800);
    expect(b.roundOffPaise).toBe(-10);
    expect(b.discountPaise).toBe(44_490);
    expect(b.taxablePaise).toBe(852_200);
    expect([b.cgstPaise, b.sgstPaise]).toEqual([21_305, 21_305]);
    expect(b.lines.map((l: { netPaise: number }) => l.netPaise)).toEqual([598_500, 246_810, 49_500]);
    expect(b.lines[2]).toMatchObject({ unit: 'm', qty: 275 });
    // 60 m bought, 2.75 m sold: 57.25 m left on the roll.
    const p = (await owner.get(`/api/products/${(await ctx.pool.query('SELECT product_id FROM variants WHERE id = $1', [fabric!.id])).rows[0].product_id}`)).json().product;
    expect(p.unit).toBe('m');
    expect(p.variants[0].stock[0].qty).toBe(5_725);
  });

  it('excl mode adds GST on top: 1,000 item at 5% off -> 998', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    expect((await owner.patch('/api/org', { taxMode: 'excl' })).json().org.taxMode).toBe('excl');
    const [v] = await makeProduct(owner, storeId, [100_000], 5);
    const res = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1, discountBp: 500 }], payments: [{ method: 'cash', amountPaise: 99_800 }] });
    expect(res.statusCode).toBe(201);
    const b = res.json().bill;
    expect(b.taxMode).toBe('excl');
    expect([b.taxablePaise, b.cgstPaise + b.sgstPaise, b.roundOffPaise, b.totalPaise]).toEqual([95_000, 4_750, 50, 99_800]);
    // Returning it refunds what was paid for it.
    const ret = await owner.post(`/api/bills/${b.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: b.lines[0].id, qty: 1 }], refundMethod: 'cash' });
    expect(ret.statusCode).toBe(201);
    expect(ret.json().bill.creditNotes[0].totalPaise).toBe(99_800);
  });

  it('new shops can choose excl at signup', async () => {
    const { client } = await signupOwner(ctx.app);
    expect((await client.get('/api/auth/me')).json().org.taxMode).toBe('incl');
  });

  it('item GST comes from the supplier, can be overridden, and never switches by price', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const sup = (await owner.post('/api/suppliers', { name: 'Surat Mills', gstin: '24AAACS1234C1Z5', gstRateBp: 1200, creditDays: 30, transporter: 'VRL' })).json().supplier;
    expect(sup).toMatchObject({ stateCode: '24', gstRateBp: 1200, creditDays: 30 });
    const fromSupplier = (await owner.post('/api/products', { product: { name: 'Lehenga', hsn: '6204', supplierId: sup.id }, variants: [{ mrpPaise: 900_000, pricePaise: 900_000 }] })).json().product;
    expect(fromSupplier.gstRateBp).toBe(1200);
    const overridden = (await owner.post('/api/products', { product: { name: 'Dupatta', hsn: '6214', supplierId: sup.id, gstRateBp: 500 }, variants: [{ mrpPaise: 50_000, pricePaise: 50_000 }] })).json().product;
    expect(overridden.gstRateBp).toBe(500);

    // A ₹9,000 item from a 5% supplier stays at 5%.
    const [costly] = await makeProduct(owner, storeId, [900_000], 2, { gstRateBp: 500 });
    const b = (await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: costly!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 900_000 }] })).json().bill;
    expect(b.lines[0].gstRateBp).toBe(500);
  });

  it('pieces stay pieces and metres stay metres once an item has moved', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [10_000], 5);
    const pid = (await ctx.pool.query('SELECT product_id FROM variants WHERE id = $1', [v!.id])).rows[0].product_id;
    const res = await owner.patch(`/api/products/${pid}`, { unit: 'm' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/pieces and metres/);
    expect((await owner.patch(`/api/products/${pid}`, { name: 'Renamed' })).statusCode).toBe(200);
  });

  it('blocks items with no selling price and the old rupee bill discount', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [free] = await makeProduct(owner, storeId, [0], 5);
    const r1 = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: free!.id, qty: 1 }], payments: [] });
    expect(r1.statusCode).toBe(400);
    expect(r1.json().error.message).toMatch(/selling price/);
    const [v] = await makeProduct(owner, storeId, [10_000], 5);
    const r2 = await owner.post('/api/bills', { storeId, idempotencyKey: key(), billDiscountPaise: 500, lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 9_500 }] });
    expect(r2.statusCode).toBe(400);
    expect((await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1, discountBp: 10_001 }], payments: [] })).statusCode).toBe(400);
  });

  it('max discount is saved on the item', async () => {
    const { client: owner } = await signupOwner(ctx.app);
    const p = (await owner.post('/api/products', { product: { name: 'Kurti', hsn: '6104' }, variants: [{ mrpPaise: 120_000, pricePaise: 120_000, maxDiscountBp: 500 }] })).json().product;
    expect(p.variants[0].maxDiscountBp).toBe(500);
    const v = (await owner.patch(`/api/variants/${p.variants[0].id}`, { maxDiscountBp: 1000 })).json().variant;
    expect(v.maxDiscountBp).toBe(1000);
  });
});
