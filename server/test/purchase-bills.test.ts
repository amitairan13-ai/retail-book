import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, key, setup, signupOwner, teardown, type TestCtx } from './helpers.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

const specLines = [
  { name: 'Cotton formal shirt', variant: 'M Navy', unit: 'pc', hsn: '6205', qty: 40, ratePaise: 50_000, gstRateBp: 500 },
  { name: 'Rayon printed kurti', variant: '', unit: 'pc', hsn: '6104', qty: 30, ratePaise: 42_000, gstRateBp: 500 },
  { name: 'Cambric cotton fabric', variant: 'Roll R-114', unit: 'm', hsn: '5208', qty: 6_000, ratePaise: 9_500, gstRateBp: 500 },
];

async function stockOf(variantId: string) {
  const { rows } = await ctx.pool.query('SELECT COALESCE(sum(qty), 0)::int AS q FROM stock_levels WHERE variant_id = $1', [variantId]);
  return rows[0].q as number;
}

describe('purchase flow', () => {
  it('spec purchase: other-state supplier, 2% discount -> total 39,411, stock added, items and costs created', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app); // Karnataka store
    const sup = (await owner.post('/api/suppliers', { name: 'Surat Mills', gstin: '24AAACS1234C1Z5', gstRateBp: 500, creditDays: 30 })).json().supplier;
    const res = await owner.post('/api/purchase-bills', {
      storeId, idempotencyKey: key(), supplierId: sup.id, supplierBillNo: 'ST/1187', supplierBillDate: '2026-12-18',
      discountBp: 200, printedTotalPaise: 3_941_100, lines: specLines,
    });
    expect(res.statusCode).toBe(201);
    const p = res.json().purchase;
    expect(p).toMatchObject({ grossPaise: 3_830_000, discountPaise: 76_600, netPaise: 3_753_400, igstPaise: 187_670, cgstPaise: 0, roundOffPaise: 30, totalPaise: 3_941_100, interState: true, purchaseNo: 1 });
    expect(p.lines.map((l: { costPaise: number }) => l.costPaise)).toEqual([49_000, 41_160, 9_310]);
    expect(new Set(p.lines.map((l: { barcode: string }) => l.barcode)).size).toBe(3);
    expect(p.lines[0].pricePaise).toBe(0); // price is set in the next step
    expect(await stockOf(p.lines[0].variantId)).toBe(40);
    expect(await stockOf(p.lines[2].variantId)).toBe(6_000);
    const prod = (await owner.get(`/api/products/${p.lines[2].productId}`)).json().product;
    expect(prod).toMatchObject({ unit: 'm', hsn: '5208', gstRateBp: 500, supplierId: sup.id });

    // Pricing step, then the item can be billed.
    const priced = await owner.post('/api/variants/pricing', { items: [{ variantId: p.lines[0].variantId, pricePaise: 120_000, maxDiscountBp: 500 }] });
    expect(priced.statusCode).toBe(200);
    const v = (await owner.get(`/api/variants/lookup?code=${p.lines[0].barcode}&storeId=${storeId}`)).json().variant;
    expect(v).toMatchObject({ pricePaise: 120_000, maxDiscountBp: 500 });

    // Ledger: owes the bill total, due 30 days after the bill date.
    const led = (await owner.get(`/api/suppliers/${sup.id}/ledger`)).json();
    expect(led).toMatchObject({ owePaise: 3_941_100, nextDue: '2027-01-17' });
    expect(led.supplier.stateName).toBe('Gujarat');
    expect((await owner.post(`/api/suppliers/${sup.id}/payments`, { idempotencyKey: key(), amountPaise: 1_000_000, method: 'bank', paidOn: '2026-12-20' })).statusCode).toBe(201);
    expect((await owner.get(`/api/suppliers/${sup.id}/ledger`)).json().owePaise).toBe(2_941_100);
    expect((await owner.get('/api/suppliers/summary')).json().suppliers[0].owePaise).toBe(2_941_100);
  });

  it('buying the same item again restocks the same barcode and updates its cost', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const sup = (await owner.post('/api/suppliers', { name: 'Local Weaver', gstin: '29AAACL1234C1Z5', gstRateBp: 500 })).json().supplier;
    const lines = [
      { name: 'Kasturi saree', variant: '', unit: 'pc', hsn: '5407', qty: 5, ratePaise: 10_000, gstRateBp: 500 },
      { name: 'Rudra saree', variant: '', unit: 'pc', hsn: '5407', qty: 5, ratePaise: 50_000, gstRateBp: 500 },
    ];
    const first = (await owner.post('/api/purchase-bills', { storeId, idempotencyKey: key(), supplierId: sup.id, supplierBillNo: 'A1', supplierBillDate: '2026-12-01', discountBp: 200, lines })).json().purchase;
    expect(first.totalPaise).toBe(308_700);
    expect(first.interState).toBe(false);
    expect(first.cgstPaise + first.sgstPaise).toBe(14_700);
    const second = (await owner.post('/api/purchase-bills', {
      storeId, idempotencyKey: key(), supplierId: sup.id, supplierBillNo: 'A2', supplierBillDate: '2026-12-10', discountBp: 0,
      lines: [{ ...lines[0], name: 'KASTURI SAREE', qty: 3, ratePaise: 12_000 }],
    })).json().purchase;
    expect(second.lines[0].barcode).toBe(first.lines[0].barcode);
    expect(second.lines[0].costPaise).toBe(12_000);
    expect(await stockOf(first.lines[0].variantId)).toBe(8);
    expect(second.purchaseNo).toBe(2);
  });

  it('checks the supplier total within Rs 1 and saves anyway only when told to', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const sup = (await owner.post('/api/suppliers', { name: 'X', gstRateBp: 500, stateCode: '29' })).json().supplier;
    const base = { storeId, supplierId: sup.id, supplierBillNo: 'B1', supplierBillDate: '2026-12-01', lines: [{ name: 'Shirt', unit: 'pc', hsn: '6205', qty: 2, ratePaise: 50_000, gstRateBp: 500 }] };
    // 1,000 + 5% = 1,050. Within Rs 1 is fine.
    expect((await owner.post('/api/purchase-bills', { ...base, idempotencyKey: key(), printedTotalPaise: 105_100 })).statusCode).toBe(201);
    const bad = await owner.post('/api/purchase-bills', { ...base, idempotencyKey: key(), printedTotalPaise: 110_000 });
    expect(bad.statusCode).toBe(409);
    expect(bad.json().error.code).toBe('total_mismatch');
    expect((await owner.post('/api/purchase-bills', { ...base, idempotencyKey: key(), printedTotalPaise: 110_000, acceptMismatch: true })).statusCode).toBe(201);
  });

  it('never saves twice, never mixes units, and refuses bad lines', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const sup = (await owner.post('/api/suppliers', { name: 'Y', gstRateBp: 500 })).json().supplier;
    const body = { storeId, idempotencyKey: key(), supplierId: sup.id, supplierBillNo: 'C1', supplierBillDate: '2026-12-01', lines: [{ name: 'Lehenga', unit: 'pc', hsn: '6204', qty: 1, ratePaise: 300_000, gstRateBp: 1200 }] };
    const [a, b] = await Promise.all([owner.post('/api/purchase-bills', body), owner.post('/api/purchase-bills', body)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM purchases WHERE supplier_id = $1', [sup.id]);
    expect(rows[0].n).toBe(1);
    const productId = a.json().purchase.lines[0].productId;
    const mixed = await owner.post('/api/purchase-bills', { ...body, idempotencyKey: key(), lines: [{ ...body.lines[0], productId, unit: 'm', qty: 100 }] });
    expect(mixed.statusCode).toBe(400);
    expect(mixed.json().error.message).toMatch(/never mixed/);
    expect((await owner.post('/api/purchase-bills', { ...body, idempotencyKey: key(), lines: [{ ...body.lines[0], hsn: '' }] })).statusCode).toBe(400);
    expect((await owner.post('/api/purchase-bills', { ...body, idempotencyKey: key(), lines: [{ ...body.lines[0], ratePaise: 0 }] })).statusCode).toBe(400);
    expect((await owner.post('/api/purchase-bills', { ...body, idempotencyKey: key(), lines: [{ ...body.lines[0], qty: 1.5 }] })).statusCode).toBe(400);
    expect((await owner.post('/api/purchase-bills', { ...body, idempotencyKey: key(), supplierId: undefined })).statusCode).toBe(400);
  });

  it('cashiers cannot enter purchases or see suppliers; other shops cannot touch them', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const sup = (await owner.post('/api/suppliers', { name: 'Z', gstRateBp: 500 })).json().supplier;
    const cashier = (await addUser(owner, ctx.app, 'cashier', storeId)).client;
    expect((await cashier.get('/api/suppliers/summary')).statusCode).toBe(403);
    expect((await cashier.post('/api/variants/pricing', { items: [] })).statusCode).toBe(403);
    const { client: other } = await signupOwner(ctx.app);
    expect((await other.get(`/api/suppliers/${sup.id}/ledger`)).statusCode).toBe(404);
    expect((await other.post(`/api/suppliers/${sup.id}/payments`, { idempotencyKey: key(), amountPaise: 100, method: 'cash', paidOn: '2026-12-01' })).statusCode).toBe(404);
  });
});
