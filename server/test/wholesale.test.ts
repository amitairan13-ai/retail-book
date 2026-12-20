import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { key, makeProduct, setup, signupOwner, teardown, type TestCtx } from './helpers.js';
import { addDays, cleanTransport } from '../src/routes/bills.js';
import { istDate } from '../src/dates.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

describe('spec 6.2a: buyer details, place of supply, transport', () => {
  it('bill 2541: Gujarat shop to a Bihar buyer, GST added after net -> IGST 5% only, ₹42,634', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app, { gstin: '24AAACS1234C1Z5' });
    expect((await owner.patch('/api/org', { taxMode: 'excl' })).statusCode).toBe(200);
    // 61 pieces worth ₹40,604 before GST.
    const [a, b] = await makeProduct(owner, storeId, [66_000, 100_400], 100, { gstRateBp: 500 });
    const res = await owner.post('/api/bills', {
      storeId,
      idempotencyKey: key(),
      billNo: 2541,
      customer: { name: 'Dev Vastralya' },
      buyer: { gstin: '10GBGPS4587D2ZJ', name: 'Dev Vastralya', address: 'Main Road, Madhepura', pan: 'GBGPS4587D' },
      transport: { agent: 'Ramesh Agency', transport: 'VRL Logistics', lrNo: 'LR-7781', caseNo: '', station: 'Madhepura', ewayBillNo: '', orderNo: '', agentPhone: '' },
      lines: [
        { variantId: a!.id, qty: 60 },
        { variantId: b!.id, qty: 1 },
      ],
      payments: [{ method: 'udhaar', amountPaise: 4_263_400 }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const bill = res.json().bill;
    expect(bill.invoiceNo).toMatch(/\/2541$/);
    expect(bill.lines.reduce((s: number, l: { grossPaise: number; discountPaise: number }) => s + l.grossPaise - l.discountPaise, 0)).toBe(4_060_400);
    expect(bill.taxablePaise).toBe(4_060_400);
    expect(bill.lines.reduce((s: number, l: { qty: number }) => s + l.qty, 0)).toBe(61);
    expect(bill.igstPaise).toBe(203_020);
    expect(bill.cgstPaise + bill.sgstPaise).toBe(0);
    expect(bill.roundOffPaise).toBe(-20);
    expect(bill.totalPaise).toBe(4_263_400);
    expect(bill.placeOfSupply).toBe('10');
    expect(bill.buyerAddress).toBe('Main Road, Madhepura');
    expect(bill.buyerPan).toBe('GBGPS4587D');
    // Only filled transport fields are kept.
    expect(bill.transport).toEqual({ agent: 'Ramesh Agency', transport: 'VRL Logistics', lrNo: 'LR-7781', station: 'Madhepura' });
    // Udhaar with no mobile: the name alone is enough. No credit days set: due the same day.
    expect(bill.customer).toMatchObject({ name: 'Dev Vastralya', mobile: null, khataBalancePaise: 4_263_400 });
    expect(bill.previousBalancePaise).toBe(0);
    expect(bill.dueDate).toBe(istDate(new Date()));
  });

  it('picks IGST from the buyer state even without a GSTIN, and CGST+SGST for the same state', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app, { gstin: '24AAACS1234C1Z5' });
    const [v] = await makeProduct(owner, storeId, [105_000], 10, { gstRateBp: 500 });
    const post = (buyer: unknown) =>
      owner.post('/api/bills', { storeId, idempotencyKey: key(), buyer, lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 105_000 }] });
    const other = await post({ name: 'Patna Buyer', stateCode: '10' });
    expect(other.statusCode, other.body).toBe(201);
    expect(other.json().bill).toMatchObject({ placeOfSupply: '10', cgstPaise: 0, sgstPaise: 0, igstPaise: 5000 });
    const same = await post({ name: 'Surat Buyer', stateCode: '24' });
    expect(same.json().bill).toMatchObject({ placeOfSupply: '24', igstPaise: 0, cgstPaise: 2500, sgstPaise: 2500 });
    // GSTIN wins over a different state picked by mistake.
    const g = await post({ gstin: '24AAGFD5678K1Z9', name: 'Local Firm', stateCode: '10' });
    expect(g.json().bill).toMatchObject({ placeOfSupply: '24', igstPaise: 0 });
    // Bad input is refused, not saved.
    expect((await post({ name: 'X', stateCode: '99' })).statusCode).toBe(400);
    expect((await post({ name: 'X', pan: 'BAD' })).statusCode).toBe(400);
    expect((await post({ gstin: '10GBGPS4587D2ZJ', name: '' })).statusCode).toBe(400);
    const badEway = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(), transport: { ewayBillNo: '12345' }, lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 105_000 }],
    });
    expect(badEway.statusCode).toBe(400);
  });

  it('matches the customer by mobile, else GSTIN, else exact name; known name fills details; due date and previous balance', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    expect((await owner.patch('/api/org', { creditDays: 30 })).statusCode).toBe(200);
    const [v] = await makeProduct(owner, storeId, [100_000], 50);
    const sale = (extra: Record<string, unknown>, pay = 'udhaar') =>
      owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: pay, amountPaise: 100_000 }], ...extra });

    const first = await sale({ customer: { name: 'Gupta Cloth House' }, buyer: { name: 'Gupta Cloth House', address: 'Station Road', stateCode: '29' } });
    expect(first.statusCode, first.body).toBe(201);
    const c1 = first.json().bill.customer;
    expect(first.json().bill.dueDate).toBe(addDays(istDate(new Date()), 30)); // shop default credit days

    // Same name, different spacing and case: same customer. Previous balance printed.
    const second = await sale({ customer: { name: '  gupta  cloth house ' }, dueDays: 15 });
    expect(second.json().bill.customer.id).toBe(c1.id);
    expect(second.json().bill.previousBalancePaise).toBe(100_000);
    expect(second.json().bill.dueDate).toBe(addDays(istDate(new Date()), 15));

    // Known name fills the other fields at the counter.
    const m = await owner.get('/api/customers/match?name=GUPTA%20CLOTH%20HOUSE');
    expect(m.statusCode).toBe(200);
    expect(m.json().customer).toMatchObject({ id: c1.id, address: 'Station Road', stateCode: '29', creditDays: 15, khataBalancePaise: 200_000 });
    expect((await owner.get('/api/customers/match?name=Nobody')).statusCode).toBe(404);

    // GSTIN match beats name.
    const g1 = await sale({ customer: { name: 'Sharma Textiles' }, buyer: { gstin: '29AAACB1234C1Z5', name: 'Sharma Textiles' } }, 'cash');
    const g2 = await sale({ customer: { name: 'Sharma Tex (new name)' }, buyer: { gstin: '29AAACB1234C1Z5', name: 'Sharma Tex' } }, 'cash');
    expect(g2.json().bill.customer.id).toBe(g1.json().bill.customer.id);

    // Mobile match beats everything.
    const mob1 = await sale({ customer: { mobile: '9876512345', name: 'Anil' } }, 'cash');
    const mob2 = await sale({ customer: { mobile: '9876512345', name: '' } }, 'cash');
    expect(mob2.json().bill.customer.id).toBe(mob1.json().bill.customer.id);

    // Walk-in, nothing typed: no customer, and udhaar is refused.
    const walk = await sale({}, 'cash');
    expect(walk.json().bill.customer).toBeNull();
    expect((await sale({})).statusCode).toBe(400);

    // Khata list shows the due date of the oldest unpaid sale; a payment clears oldest first.
    const k = (await owner.get('/api/khata')).json().customers.find((x: { id: string }) => x.id === c1.id);
    expect(k.dueDate).toBe(addDays(istDate(new Date()), 15));
    expect(k.mobile).toBeNull();
    const pay = await owner.post(`/api/customers/${c1.id}/khata/payments`, { storeId, idempotencyKey: key(), amountPaise: 100_000, method: 'cash' });
    expect(pay.statusCode, pay.body).toBe(201);
    const k2 = (await owner.get(`/api/customers/${c1.id}/khata`)).json();
    expect(k2.customer.dueDate).toBe(addDays(istDate(new Date()), 15));
    expect(k2.entries.find((e: { kind: string }) => e.kind === 'sale').dueDate).toBeTruthy();

    // A name-only customer cannot lose its name.
    expect((await owner.patch(`/api/customers/${c1.id}`, { name: '' })).statusCode).toBe(400);
  });

  it('settings: credit days, jurisdiction, bank, brand column are saved and printed on the bill', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const set = await owner.patch('/api/org', {
      creditDays: 45, jurisdiction: 'Surat', bankName: 'HDFC Bank', bankAccount: '50200012345678', bankIfsc: 'hdfc0000251', showBrandColumn: true,
    });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json().org).toMatchObject({ creditDays: 45, jurisdiction: 'Surat', bankIfsc: 'HDFC0000251', showBrandColumn: true });
    expect((await owner.patch('/api/org', { bankIfsc: 'HDFC251' })).statusCode).toBe(400);
    expect((await owner.patch('/api/org', { creditDays: 400 })).statusCode).toBe(400);
    const me = (await owner.get('/api/auth/me')).json();
    expect(me.org).toMatchObject({ creditDays: 45, jurisdiction: 'Surat', bankName: 'HDFC Bank' });
    const [v] = await makeProduct(owner, storeId, [50_000]);
    const bill = (await owner.post('/api/bills', { storeId, idempotencyKey: key(), lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 50_000 }] })).json().bill;
    expect(bill).toMatchObject({ jurisdiction: 'Surat', bankName: 'HDFC Bank', bankAccount: '50200012345678', showBrandColumn: true, dueDate: null });
    expect(bill.lines[0].brand).toBe('Desi');
  });

  it('helpers', () => {
    expect(addDays('2026-12-20', 30)).toBe('2027-01-19');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(cleanTransport(null)).toEqual({});
    expect(cleanTransport({ agent: '', agentPhone: '', transport: 'VRL', lrNo: '', caseNo: '', station: '', ewayBillNo: '', orderNo: '' })).toEqual({ transport: 'VRL' });
  });
});
