import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, Client, key, makeProduct, setup, signupOwner, teardown, type TestCtx } from './helpers.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

async function customer(owner: Client, mobile: string, name = 'Ramesh') {
  return (await owner.post('/api/customers', { mobile, name })).json().customer as { id: string };
}

/** The cached balance must always equal the ledger: the core khata invariant. */
async function ledgerMatches(customerId: string) {
  const { rows } = await ctx.pool.query(
    `SELECT c.khata_balance_paise AS cached, COALESCE((SELECT sum(amount_paise) FROM khata_entries k WHERE k.customer_id = c.id), 0)::bigint AS ledger
       FROM customers c WHERE c.id = $1`,
    [customerId],
  );
  expect(rows[0].cached).toBe(rows[0].ledger);
  return rows[0].cached as number;
}

describe('udhaar / khata', () => {
  it('part paid, part on khata; collected later; never more than owed', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 10);
    const c = await customer(owner, '9876500001');

    const res = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(), customerId: c.id,
      lines: [{ variantId: v!.id, qty: 2 }],
      payments: [{ method: 'cash', amountPaise: 50_000 }, { method: 'udhaar', amountPaise: 150_000 }],
    });
    expect(res.statusCode).toBe(201);
    const bill = res.json().bill;
    expect(bill.payments.find((p: { method: string }) => p.method === 'udhaar').amountPaise).toBe(150_000);
    expect(bill.customer.khataBalancePaise).toBe(150_000);
    expect(await ledgerMatches(c.id)).toBe(150_000);

    const list = (await owner.get('/api/khata')).json();
    expect(list.outstandingPaise).toBe(150_000);
    expect(list.customers[0].id).toBe(c.id);

    // A cashier can collect at the counter. Retrying the same payment does not count twice.
    const cashier = (await addUser(owner, ctx.app, 'cashier', storeId)).client;
    const k = key();
    const p1 = await cashier.post(`/api/customers/${c.id}/khata/payments`, { idempotencyKey: k, amountPaise: 100_000, method: 'upi' });
    expect(p1.statusCode).toBe(201);
    expect(p1.json().balancePaise).toBe(50_000);
    const p1again = await cashier.post(`/api/customers/${c.id}/khata/payments`, { idempotencyKey: k, amountPaise: 100_000, method: 'upi' });
    expect(p1again.statusCode).toBe(200);
    expect(p1again.json().balancePaise).toBe(50_000);

    const over = await cashier.post(`/api/customers/${c.id}/khata/payments`, { idempotencyKey: key(), amountPaise: 60_000, method: 'cash' });
    expect(over.statusCode).toBe(409);
    expect(over.json().error.message).toMatch(/owes only ₹500\.00/);

    const entries = (await owner.get(`/api/customers/${c.id}/khata`)).json().entries;
    expect(entries.map((e: { kind: string }) => e.kind)).toEqual(['payment', 'sale']);
    expect(await ledgerMatches(c.id)).toBe(50_000);

    const summary = (await owner.get('/api/reports/summary')).json();
    expect(summary.khataCollected).toEqual([{ method: 'upi', amountPaise: 100_000 }]);
    expect(summary.khataOutstandingPaise).toBe(50_000);
  });

  it('udhaar needs a customer', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 10);
    const res = await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'udhaar', amountPaise: 100_000 }] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/customer name/);
  });

  it('a return can be settled against the khata, but not beyond what is owed', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 10);
    const c = await customer(owner, '9876500002');
    const bill = (await owner.post('/api/bills', {
      storeId, idempotencyKey: key(), customerId: c.id, lines: [{ variantId: v!.id, qty: 3 }],
      payments: [{ method: 'cash', amountPaise: 200_000 }, { method: 'udhaar', amountPaise: 100_000 }],
    })).json().bill;

    const r1 = await owner.post(`/api/bills/${bill.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: bill.lines[0].id, qty: 1 }], refundMethod: 'khata' });
    expect(r1.statusCode).toBe(201);
    expect(await ledgerMatches(c.id)).toBe(0);
    // Nothing left owing: a second khata refund is refused and nothing is written.
    const r2 = await owner.post(`/api/bills/${bill.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: bill.lines[0].id, qty: 1 }], refundMethod: 'khata' });
    expect(r2.statusCode).toBe(409);
    expect((await owner.get(`/api/bills/${bill.id}`)).json().bill.lines[0].returnedQty).toBe(1);
  });

  it('many tills collecting at once cannot take more than is owed', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 10);
    const c = await customer(owner, '9876500003');
    await owner.post('/api/bills', { storeId, idempotencyKey: key(), customerId: c.id, lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'udhaar', amountPaise: 100_000 }] });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => owner.post(`/api/customers/${c.id}/khata/payments`, { storeId, idempotencyKey: key(), amountPaise: 30_000, method: 'cash' })),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(3);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(5);
    expect(await ledgerMatches(c.id)).toBe(10_000);
  });

  it('another business cannot see or collect a khata', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 10);
    const c = await customer(owner, '9876500004');
    await owner.post('/api/bills', { storeId, idempotencyKey: key(), customerId: c.id, lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'udhaar', amountPaise: 100_000 }] });
    const { client: other } = await signupOwner(ctx.app);
    expect((await other.get(`/api/customers/${c.id}/khata`)).statusCode).toBe(404);
    expect((await other.post(`/api/customers/${c.id}/khata/payments`, { idempotencyKey: key(), amountPaise: 1_000, method: 'cash' })).statusCode).toBe(404);
    expect((await other.get('/api/khata')).json().outstandingPaise).toBe(0);
  });
});

describe('B2B bills and IGST', () => {
  it('same-state buyer: CGST + SGST with buyer GSTIN on the invoice', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app); // store GSTIN 29... (Karnataka)
    const [v] = await makeProduct(owner, storeId, [105_000], 10);
    const c = await customer(owner, '9876500010', 'Buyer');
    const res = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(), customerId: c.id, buyer: { gstin: '29AAACB1234C1Z5', name: 'Bangalore Traders' },
      lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'upi', amountPaise: 105_000 }],
    });
    expect(res.statusCode).toBe(201);
    const b = res.json().bill;
    expect([b.buyerGstin, b.buyerName, b.placeOfSupply]).toEqual(['29AAACB1234C1Z5', 'Bangalore Traders', '29']);
    expect([b.cgstPaise, b.sgstPaise, b.igstPaise]).toEqual([2_500, 2_500, 0]);
    // The GSTIN is remembered on the customer.
    expect((await owner.get('/api/customers/by-mobile/9876500010')).json().customer.gstin).toBe('29AAACB1234C1Z5');
  });

  it('other-state buyer: IGST only, totals reconcile, returns are IGST too, GST report has B2B rows', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [105_000, 354_000], 10);
    const res = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(), buyer: { gstin: '24AAACS1234C1Z5', name: 'Surat Fabrics' },
      lines: [{ variantId: v!.id, qty: 3 }], payments: [{ method: 'card', amountPaise: 315_000 }],
    });
    expect(res.statusCode).toBe(201);
    const b = res.json().bill;
    expect(b.placeOfSupply).toBe('24');
    expect([b.cgstPaise, b.sgstPaise, b.igstPaise]).toEqual([0, 0, 15_000]);
    expect(b.taxablePaise + b.igstPaise + b.roundOffPaise).toBe(b.totalPaise);

    const ret = await owner.post(`/api/bills/${b.id}/returns`, { idempotencyKey: key(), lines: [{ billLineId: b.lines[0].id, qty: 1 }], refundMethod: 'cash' });
    expect(ret.statusCode).toBe(201);
    const cn = (await ctx.pool.query('SELECT cgst_paise, sgst_paise, igst_paise FROM credit_notes WHERE bill_id = $1', [b.id])).rows[0];
    expect([cn.cgst_paise, cn.sgst_paise, cn.igst_paise]).toEqual([0, 0, 5_000]);

    const gst = (await owner.get('/api/reports/gst')).json();
    expect(gst.totals.igstPaise).toBe(10_000);
    expect(gst.totals.cgstPaise).toBe(0);
    expect(gst.b2b).toHaveLength(1);
    expect(gst.b2b[0]).toMatchObject({ buyerGstin: '24AAACS1234C1Z5', placeOfSupply: '24', taxablePaise: 300_000, igstPaise: 15_000 });
  });

  it('rejects a bad buyer GSTIN or your own GSTIN', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [105_000], 10);
    const base = { storeId, lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 105_000 }] };
    expect((await owner.post('/api/bills', { ...base, idempotencyKey: key(), buyer: { gstin: 'NOTAGSTIN', name: 'X' } })).statusCode).toBe(400);
    expect((await owner.post('/api/bills', { ...base, idempotencyKey: key(), buyer: { gstin: '29ABCDE1234F1Z5', name: 'Me' } })).statusCode).toBe(400);
  });

  it('bill terms are saved by the owner and printed on bills', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [105_000], 10);
    expect((await owner.patch('/api/org', { billTerms: 'Exchange within 7 days. No exchange on cut fabric.' })).statusCode).toBe(200);
    const b = (await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 105_000 }] })).json().bill;
    expect(b.terms).toMatch(/7 days/);
    expect((await owner.get('/api/auth/me')).json().org.billTerms).toMatch(/7 days/);
  });
});
