import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, key, makeProduct, setup, signupOwner, teardown, type TestCtx } from './helpers.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

describe('owner backup', () => {
  it('has every record of this business, no passwords, nothing of other businesses', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const [v] = await makeProduct(owner, storeId, [100_000], 3);
    const bill = await owner.post('/api/bills', {
      storeId, idempotencyKey: key(), customer: { mobile: '9876500123', name: 'Asha' },
      lines: [{ variantId: v!.id, qty: 1 }], payments: [{ method: 'cash', amountPaise: 100_000 }],
    });
    expect(bill.statusCode).toBe(201);
    const other = await signupOwner(ctx.app);
    await makeProduct(other.client, other.storeId, [50_000], 1);

    const res = await owner.get('/api/org/backup');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="retail-book-backup-/);
    expect(res.body).not.toMatch(/password_hash|\$argon2|\$2[aby]\$/);
    const b = JSON.parse(res.body);
    expect(b.format).toBe('retail-book-backup');
    expect(b.org.id).toBe(b.orgId);
    expect(b.stores).toHaveLength(1);
    expect(b.users[0].password_hash).toBeUndefined();
    expect(b.variants).toHaveLength(1);
    expect(b.bills).toHaveLength(1);
    expect(b.bill_lines).toHaveLength(1);
    expect(b.bill_payments).toHaveLength(1);
    expect(b.customers[0].mobile).toBe('9876500123');
    expect(b.stock_levels[0].qty).toBe(2);
    expect(b.purchase_lines).toHaveLength(1);
    expect(b.stock_movements.length).toBeGreaterThanOrEqual(2);
    for (const t of ['stores', 'products', 'variants', 'bills', 'customers']) for (const r of b[t]) expect(r.org_id).toBe(b.orgId);
  });

  it('only the owner can download it', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const manager = (await addUser(owner, ctx.app, 'manager', storeId)).client;
    expect((await manager.get('/api/org/backup')).statusCode).toBe(403);
  });
});
