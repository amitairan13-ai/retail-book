import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, key, makeProduct, setup, signupOwner, teardown, type TestCtx } from './helpers.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

describe('offline billing', () => {
  it('catalog has every sellable item with this store stock, without cost', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    await makeProduct(owner, storeId, [100_000, 120_000], 4);
    const cashier = (await addUser(owner, ctx.app, 'cashier', storeId)).client;
    const res = await cashier.get(`/api/variants/catalog?storeId=${storeId}`);
    expect(res.statusCode).toBe(200);
    const c = res.json();
    expect(c.storeId).toBe(storeId);
    expect(c.variants).toHaveLength(2);
    expect(c.variants[0]).toMatchObject({ productName: 'Cotton Kurta', stock: 4, unit: 'pc' });
    expect(c.variants[0].costPaise).toBeUndefined();
    expect(typeof c.variants[0].gstRateBp).toBe('number');
  });

  it('records the offline price and date, allows stock below zero, numbers it on arrival, and never twice', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 1);
    // Price changed after the till went offline: the customer still paid the old ₹1,000.
    const pr = await owner.patch(`/api/variants/${v!.id}`, { pricePaise: 150_000, mrpPaise: 150_000 });
    expect(pr.statusCode).toBe(200);
    const soldAt = new Date(Date.now() - 3 * 3600_000).toISOString();
    const k = key();
    const body = {
      storeId, idempotencyKey: k,
      customer: { mobile: '9876512345', name: 'Sita' },
      offline: { soldAt, deviceRef: 'OFF-AB12-3' },
      lines: [{ variantId: v!.id, qty: 2, discountBp: 0, ratePaise: 100_000, gstRateBp: 500 }],
      payments: [{ method: 'cash', amountPaise: 100_000 }, { method: 'udhaar', amountPaise: 100_000 }],
    };
    const res = await owner.post('/api/bills', body);
    expect(res.statusCode).toBe(201);
    const bill = res.json().bill;
    expect(bill.totalPaise).toBe(200_000);
    expect(bill.soldOffline).toBe(true);
    expect(bill.deviceRef).toBe('OFF-AB12-3');
    expect(new Date(bill.createdAt).toISOString()).toBe(soldAt);
    expect(bill.lines[0].unitPricePaise).toBe(100_000);
    expect(bill.lines[0].gstRateBp).toBe(500);
    expect(bill.customer.mobile).toBe('9876512345');
    expect(bill.customer.khataBalancePaise).toBe(100_000);
    expect(bill.invoiceNo).toMatch(/\/1$/);

    const stock = await ctx.pool.query('SELECT qty FROM stock_levels WHERE variant_id = $1 AND store_id = $2', [v!.id, storeId]);
    expect(stock.rows[0].qty).toBe(-1);

    // The till retries after a lost reply: same bill back, nothing doubled.
    const again = await owner.post('/api/bills', body);
    expect(again.statusCode).toBe(200);
    expect(again.json().duplicate).toBe(true);
    const n = await ctx.pool.query('SELECT count(*)::int AS n FROM bills WHERE store_id = $1', [storeId]);
    expect(n.rows[0].n).toBe(1);
  });

  it('a sale date in the future is clamped to now; online bills still refuse missing stock', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 0);
    const res = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(),
      offline: { soldAt: new Date(Date.now() + 86_400_000).toISOString(), deviceRef: 'OFF-X-1' },
      lines: [{ variantId: v!.id, qty: 1, ratePaise: 100_000, gstRateBp: 1800 }],
      payments: [{ method: 'upi', amountPaise: 100_000 }],
    });
    expect(res.statusCode).toBe(201);
    expect(new Date(res.json().bill.createdAt).getTime()).toBeLessThanOrEqual(Date.now());

    const online = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 100_000 }],
    });
    expect(online.statusCode).toBe(409);
  });

  it('rejects offline lines without a rate or with an unknown GST, and credit notes', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 5);
    const base = { storeId, offline: { soldAt: new Date().toISOString(), deviceRef: 'OFF-X-2' }, payments: [{ method: 'cash', amountPaise: 100_000 }] };
    const noRate = await owner.post('/api/bills', { ...base, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1, gstRateBp: 500 }] });
    expect(noRate.statusCode).toBe(400);
    const badGst = await owner.post('/api/bills', { ...base, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1, ratePaise: 100_000, gstRateBp: 700 }] });
    expect(badGst.statusCode).toBe(400);
    const credit = await owner.post('/api/bills', {
      ...base, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1, ratePaise: 100_000, gstRateBp: 500 }],
      payments: [{ method: 'store_credit', amountPaise: 100_000, reference: 'CN1' }],
    });
    expect(credit.statusCode).toBe(400);
    expect(credit.json().error.message).toMatch(/Credit notes/);
  });
});
