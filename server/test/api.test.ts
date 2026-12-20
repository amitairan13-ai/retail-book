import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, Client, key, makeProduct, setup, signupOwner, teardown, type TestCtx } from './helpers.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

const pay = (amountPaise: number, method = 'cash', reference = '') => [{ method, amountPaise, reference }];

async function stockOf(owner: Client, storeId: string, variantId: string): Promise<number> {
  const res = await owner.get(`/api/products/${(await ctx.pool.query('SELECT product_id FROM variants WHERE id = $1', [variantId])).rows[0].product_id}`);
  const v = res.json().product.variants.find((x: { id: string }) => x.id === variantId);
  return v.stock.find((s: { storeId: string }) => s.storeId === storeId)?.qty ?? 0;
}

describe('accounts and login', () => {
  it('signs up, logs in, rejects a wrong password, logs out', async () => {
    const { client, mobile } = await signupOwner(ctx.app);
    expect((await client.get('/api/auth/me')).json().user.role).toBe('owner');

    const c = new Client(ctx.app);
    expect((await c.post('/api/auth/login', { mobile, password: 'wrong-password' })).statusCode).toBe(401);
    expect((await c.post('/api/auth/login', { mobile: '9999999999', password: 'whatever1' })).statusCode).toBe(401);
    expect((await c.post('/api/auth/login', { mobile, password: 'password123' })).statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).statusCode).toBe(200);
    await c.post('/api/auth/logout');
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('refuses a duplicate mobile and explains bad input in plain words', async () => {
    const { mobile } = await signupOwner(ctx.app);
    const c = new Client(ctx.app);
    const dup = await c.post('/api/auth/signup', { businessName: 'X', ownerName: 'Y', mobile, password: 'password123', storeName: 'S', storeCode: 'AB' });
    expect(dup.statusCode).toBe(409);
    const bad = await c.post('/api/auth/signup', { businessName: 'X', ownerName: 'Y', mobile: '12345', password: 'short', storeName: 'S', storeCode: 'AB' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/mobile/i);
  });

  it('a switched-off user is logged out at once', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const cashier = await addUser(owner, ctx.app, 'cashier', storeId);
    expect((await cashier.client.get('/api/auth/me')).statusCode).toBe(200);
    expect((await owner.patch(`/api/users/${cashier.id}`, { active: false })).statusCode).toBe(200);
    expect((await cashier.client.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('blocks state-changing calls from another website (CSRF)', async () => {
    const { client } = await signupOwner(ctx.app);
    const res = await client.req('POST', '/api/stores', { code: 'EV', name: 'Evil' }, { origin: 'https://evil.example' });
    expect(res.statusCode).toBe(403);
  });

  it('answers malformed JSON with 400, not a crash', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: '{bad json', headers: { 'content-type': 'application/json' } });
    expect(res.statusCode).toBe(400);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/nope' })).statusCode).toBe(404);
  });
});

describe('roles and data separation', () => {
  it('cashiers cannot manage products, see cost prices or reports', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [99_900]);
    const cashier = (await addUser(owner, ctx.app, 'cashier', storeId)).client;
    expect((await cashier.post('/api/products', { product: { name: 'X' }, variants: [{ mrpPaise: 100, pricePaise: 100 }] })).statusCode).toBe(403);
    const lookup = await cashier.get(`/api/variants/lookup?code=${v!.barcode}`);
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json().variant.costPaise).toBeUndefined();
    expect((await cashier.get('/api/reports/summary')).statusCode).toBe(403);
    expect((await cashier.post(`/api/bills/00000000-0000-4000-8000-000000000000/returns`, {})).statusCode).toBe(403);
  });

  it('managers and cashiers are pinned to their own store', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const other = (await owner.post('/api/stores', { code: 'B2', name: 'Branch 2' })).json().store.id;
    const manager = (await addUser(owner, ctx.app, 'manager', storeId)).client;
    expect((await manager.get(`/api/reports/summary?storeId=${other}`)).statusCode).toBe(403);
    const [v] = await makeProduct(owner, other, [50_000]);
    expect((await manager.post('/api/purchases', { storeId: other, lines: [{ variantId: v!.id, qty: 1, costPaise: 1 }] })).statusCode).toBe(403);
    expect((await manager.post('/api/stock/adjust', { storeId: other, variantId: v!.id, countedQty: 0, reason: 'x' })).statusCode).toBe(403);
    const res = await manager.post('/api/bills', { storeId: other, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(50_000) });
    expect(res.statusCode).toBe(403);
  });

  it('one business can never see or touch another business data', async () => {
    const a = await signupOwner(ctx.app);
    const b = await signupOwner(ctx.app);
    const [va] = await makeProduct(a.client, a.storeId, [10_000]);
    const bill = await a.client.post('/api/bills', { storeId: a.storeId, idempotencyKey: key(), lines: [{ variantId: va!.id, qty: 1 }], payments: pay(10_000) });
    const billId = bill.json().bill.id;
    const productId = (await ctx.pool.query('SELECT product_id FROM variants WHERE id = $1', [va!.id])).rows[0].product_id;

    expect((await b.client.get(`/api/bills/${billId}`)).statusCode).toBe(404);
    expect((await b.client.get(`/api/products/${productId}`)).statusCode).toBe(404);
    expect((await b.client.get(`/api/variants/lookup?code=${va!.barcode}`)).statusCode).toBe(404);
    expect((await b.client.get('/api/products')).json().total).toBe(0);
    expect((await b.client.get(`/api/stock?storeId=${a.storeId}`)).statusCode).toBe(404);
    // Selling A's item from B's store must fail.
    const steal = await b.client.post('/api/bills', { storeId: b.storeId, idempotencyKey: key(), lines: [{ variantId: va!.id, qty: 1 }], payments: pay(10_000) });
    expect(steal.statusCode).toBe(404);
    expect((await b.client.patch(`/api/variants/${va!.id}`, { pricePaise: 1 })).statusCode).toBe(404);
  });
});

describe('billing', () => {
  it('creates a GST bill with correct maths, invoice number and stock change', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app, { storeCode: 'MG' });
    const [cheap] = await makeProduct(owner, storeId, [99_900], 10);
    const [dear] = await makeProduct(owner, storeId, [349_900], 10, { gstRateBp: 1800 });
    const res = await owner.post('/api/bills', {
      storeId,
      idempotencyKey: key(),
      lines: [
        { variantId: cheap!.id, qty: 2 },
        { variantId: dear!.id, qty: 1, discountBp: 1000 },
      ],
      payments: [
        { method: 'cash', amountPaise: 100_000 },
        { method: 'upi', amountPaise: 414_700, reference: 'UPI123' },
      ],
    });
    expect(res.statusCode).toBe(201);
    const bill = res.json().bill;
    expect(bill.invoiceNo).toMatch(/^MG\/\d{4}\/1$/);
    expect(bill.lines[0].gstRateBp).toBe(500);
    expect(bill.lines[1].gstRateBp).toBe(1800);
    expect(bill.lines[1].netPaise).toBe(314_910);
    expect(bill.roundOffPaise).toBe(-10);
    expect(bill.totalPaise).toBe(514_700);
    expect(bill.taxablePaise + bill.cgstPaise + bill.sgstPaise + bill.roundOffPaise).toBe(bill.totalPaise);
    expect(await stockOf(owner, storeId, cheap!.id)).toBe(8);
    expect(await stockOf(owner, storeId, dear!.id)).toBe(9);

    const second = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: cheap!.id, qty: 1 }], payments: pay(99_900) });
    expect(second.json().bill.invoiceNo).toMatch(/\/2$/);
  });

  it('an unregistered shop issues a bill of supply with no GST', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app, { gstin: null });
    const [v] = await makeProduct(owner, storeId, [50_000]);
    const bill = (await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(50_000) })).json().bill;
    expect(bill.isTaxInvoice).toBe(false);
    expect(bill.cgstPaise + bill.sgstPaise).toBe(0);
  });

  it('rejects wrong payment totals and over-selling without using up an invoice number', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [10_000], 2);
    const wrongPay = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(9_900) });
    expect(wrongPay.statusCode).toBe(400);
    expect(wrongPay.json().error.code).toBe('payment_mismatch');
    const tooMany = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 3 }], payments: pay(30_000) });
    expect(tooMany.statusCode).toBe(409);
    expect(tooMany.json().error.message).toMatch(/only 2 left/);
    const ok = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 2 }], payments: pay(20_000) });
    expect(ok.json().bill.invoiceNo).toMatch(/\/1$/);
    expect(await stockOf(owner, storeId, v!.id)).toBe(0);
  });

  it('never bills twice for the same request (double tap, retry)', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [10_000], 10);
    const body = { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(10_000) };
    const results = await Promise.all([owner.post('/api/bills', body), owner.post('/api/bills', body), owner.post('/api/bills', body)]);
    const ids = new Set(results.map((r) => r.json().bill.id));
    expect(ids.size).toBe(1);
    expect(await stockOf(owner, storeId, v!.id)).toBe(9);
  });

  it('many tills at once: gapless invoice numbers and no overselling', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [10_000], 5);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(10_000) })),
    );
    const ok = results.filter((r) => r.statusCode === 201);
    expect(ok.length).toBe(5);
    expect(results.filter((r) => r.statusCode === 409).length).toBe(7);
    const numbers = ok.map((r) => Number(r.json().bill.invoiceNo.split('/').pop())).sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3, 4, 5]);
    expect(await stockOf(owner, storeId, v!.id)).toBe(0);
  });

  it('allows negative stock only when the owner switches it on', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [10_000], 0);
    const body = () => ({ storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(10_000) });
    expect((await owner.post('/api/bills', body())).statusCode).toBe(409);
    await owner.patch('/api/org', { allowNegativeStock: true });
    expect((await owner.post('/api/bills', body())).statusCode).toBe(201);
    expect(await stockOf(owner, storeId, v!.id)).toBe(-1);
  });

  it('links a customer and shows their history', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [10_000]);
    const c1 = await owner.post('/api/customers', { mobile: '9123456780', name: 'Priya' });
    expect(c1.statusCode).toBe(201);
    const c2 = await owner.post('/api/customers', { mobile: '9123456780' });
    expect(c2.statusCode).toBe(200);
    expect(c2.json().customer.name).toBe('Priya');
    const customerId = c1.json().customer.id;
    await owner.post('/api/bills', { storeId, idempotencyKey: key(), customerId, lines: [{ variantId: v!.id, qty: 1 }], payments: pay(10_000) });
    const detail = (await owner.get(`/api/customers/${customerId}`)).json().customer;
    expect(detail.bills).toHaveLength(1);
  });
});

describe('returns and store credit', () => {
  it('partial then full return reconciles to the paisa and restocks', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [33_333], 10);
    const bill = (await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 3 }], payments: pay(100_000) })).json().bill;
    const lineId = bill.lines[0].id;

    const r1 = await owner.post(`/api/bills/${bill.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: lineId, qty: 1 }], refundMethod: 'cash' });
    expect(r1.statusCode).toBe(201);
    const tooMany = await owner.post(`/api/bills/${bill.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: lineId, qty: 3 }], refundMethod: 'cash' });
    expect(tooMany.statusCode).toBe(409);
    const r2 = await owner.post(`/api/bills/${bill.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: lineId, qty: 2 }], refundMethod: 'cash' });
    expect(r2.statusCode).toBe(201);

    const lines = (await ctx.pool.query('SELECT sum(net_paise)::bigint AS net, sum(taxable_paise)::bigint AS tx, sum(cgst_paise)::bigint AS c, sum(sgst_paise)::bigint AS s FROM credit_note_lines WHERE bill_line_id = $1', [lineId])).rows[0];
    const bl = bill.lines[0];
    expect([lines.net, lines.tx, lines.c, lines.s]).toEqual([bl.netPaise, bl.taxablePaise, bl.cgstPaise, bl.sgstPaise]);
    expect(await stockOf(owner, storeId, v!.id)).toBe(10);
    expect(r2.json().bill.lines[0].returnedQty).toBe(3);
  });

  it('store credit can pay for the next bill, once', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [50_000], 10);
    const bill = (await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(50_000) })).json().bill;
    const ret = (await owner.post(`/api/bills/${bill.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: bill.lines[0].id, qty: 1 }], refundMethod: 'store_credit' })).json().bill;
    const note = ret.creditNotes[0];
    expect(note.balancePaise).toBe(50_000);

    const next = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 2 }], payments: [
      { method: 'store_credit', amountPaise: 50_000, reference: note.noteNo.toLowerCase() },
      { method: 'cash', amountPaise: 50_000 },
    ] });
    expect(next.statusCode).toBe(201);
    expect((await owner.get(`/api/credit-notes?noteNo=${encodeURIComponent(note.noteNo)}`)).json().creditNote.balancePaise).toBe(0);
    const again = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: pay(50_000, 'store_credit', note.noteNo) });
    expect(again.statusCode).toBe(400);
  });
});

describe('stock movement', () => {
  it('transfers: send, receive, cancel, and no double receive', async () => {
    const { client: owner, storeId: a } = await signupOwner(ctx.app);
    const b = (await owner.post('/api/stores', { code: 'BR', name: 'Branch' })).json().store.id;
    const [v] = await makeProduct(owner, a, [10_000], 10);

    const t = (await owner.post('/api/transfers', { fromStoreId: a, toStoreId: b, lines: [{ variantId: v!.id, qty: 4 }] })).json().transfer;
    expect(await stockOf(owner, a, v!.id)).toBe(6);
    expect(await stockOf(owner, b, v!.id)).toBe(0);

    const managerB = (await addUser(owner, ctx.app, 'manager', b)).client;
    expect((await managerB.post(`/api/transfers/${t.id}/cancel`)).statusCode).toBe(403);
    expect((await managerB.post(`/api/transfers/${t.id}/receive`)).statusCode).toBe(200);
    expect((await managerB.post(`/api/transfers/${t.id}/receive`)).statusCode).toBe(409);
    expect(await stockOf(owner, b, v!.id)).toBe(4);

    const t2 = (await owner.post('/api/transfers', { fromStoreId: a, toStoreId: b, lines: [{ variantId: v!.id, qty: 6 }] })).json().transfer;
    expect((await owner.post(`/api/transfers/${t2.id}/cancel`)).statusCode).toBe(200);
    expect(await stockOf(owner, a, v!.id)).toBe(6);

    const over = await owner.post('/api/transfers', { fromStoreId: a, toStoreId: b, lines: [{ variantId: v!.id, qty: 7 }] });
    expect(over.statusCode).toBe(409);
  });

  it('stock-take sets the counted quantity and logs why', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [10_000], 10);
    const res = await owner.post('/api/stock/adjust', { storeId, variantId: v!.id, countedQty: 7, reason: 'Damaged pieces' });
    expect(res.json()).toEqual({ qty: 7, change: -3 });
    const moves = (await owner.get(`/api/stock/movements?variantId=${v!.id}`)).json().movements;
    expect(moves[0].kind).toBe('adjustment');
    expect(moves[0].note).toBe('Damaged pieces');
    const low = (await owner.get(`/api/stock?storeId=${storeId}&lowOnly=true`)).json();
    expect(low.total).toBe(0);
    await owner.patch(`/api/variants/${v!.id}`, { reorderLevel: 8 });
    expect((await owner.get(`/api/stock?storeId=${storeId}&lowOnly=true`)).json().total).toBe(1);
  });
});

describe('reports', () => {
  it('sales, returns and GST summary agree with the bills', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [cheap] = await makeProduct(owner, storeId, [99_900], 10);
    const [dear] = await makeProduct(owner, storeId, [349_900], 10, { gstRateBp: 1800 });
    const b1 = (await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: cheap!.id, qty: 2 }, { variantId: dear!.id, qty: 1 }], payments: pay(549_700, 'upi') })).json().bill;
    await owner.post(`/api/bills/${b1.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: b1.lines[0].id, qty: 1 }], refundMethod: 'cash' });

    const s = (await owner.get(`/api/reports/summary?storeId=${storeId}`)).json();
    expect(s.bills).toBe(1);
    expect(s.salesPaise).toBe(549_700);
    expect(s.returnsPaise).toBe(99_900);
    expect(s.netSalesPaise).toBe(449_800);
    expect(s.payments).toEqual([{ method: 'upi', amountPaise: 549_700 }]);

    const g = (await owner.get(`/api/reports/gst?storeId=${storeId}`)).json();
    const five = g.byRate.find((r: { rateBp: number }) => r.rateBp === 500);
    const eighteen = g.byRate.find((r: { rateBp: number }) => r.rateBp === 1800);
    expect(five.netTaxablePaise + five.cgstPaise + five.sgstPaise).toBe(99_900);
    expect(eighteen.netTaxablePaise + eighteen.cgstPaise + eighteen.sgstPaise).toBe(349_900);
    expect(g.byHsn[0].hsn).toBe('6211');

    const top = (await owner.get(`/api/reports/top-products?storeId=${storeId}`)).json().products;
    expect(top.map((p: { qtySold: number }) => p.qtySold).sort()).toEqual([1, 1]);
    expect((await owner.get('/api/reports/by-store')).statusCode).toBe(200);
    const slow = await owner.get('/api/reports/slow-stock?days=30');
    expect(slow.statusCode).toBe(200);
    expect(slow.json().items).toHaveLength(0); // stock that only just arrived is not "slow"
    await ctx.pool.query(`UPDATE stock_movements SET created_at = now() - interval '90 days' WHERE variant_id = $1 AND kind = 'purchase'`, [dear!.id]);
    await ctx.pool.query(`UPDATE bills SET created_at = now() - interval '45 days' WHERE id = $1`, [b1.id]);
    const slow2 = (await owner.get('/api/reports/slow-stock?days=30')).json().items;
    expect(slow2.map((i: { variantId: string }) => i.variantId)).toEqual([dear!.id]);
    expect((await owner.get('/api/reports/summary?from=2026-12-05&to=2026-12-01')).statusCode).toBe(400);
  });
});
