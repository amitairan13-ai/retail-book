import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, setup, signupOwner, teardown, type TestCtx } from './helpers.js';
import { splitVariant } from '../src/routes/purchase-bills.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await teardown(ctx);
});

describe('demo items', () => {
  it('fills a new shop with priced, stocked textile items, once', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const res = await owner.post('/api/demo/load-items', { storeId });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().items).toBeGreaterThan(30);

    const stock = await ctx.pool.query(
      `SELECT p.name, p.category, p.unit, p.gst_rate_bp, v.size, v.colour, v.price_paise, v.cost_paise, s.qty
         FROM variants v JOIN products p ON p.id = v.product_id JOIN stock_levels s ON s.variant_id = v.id
        WHERE s.store_id = $1`,
      [storeId],
    );
    expect(stock.rows.every((r) => r.price_paise > 0 && r.qty > 0 && r.category !== '')).toBe(true);
    const fabric = stock.rows.find((r) => r.name === 'Cambric cotton fabric')!;
    expect(fabric).toMatchObject({ unit: 'm', qty: 5750, colour: 'White', size: '' });
    expect(fabric.cost_paise).toBe(9310); // 95 less the 2% bill discount (60 m bought, 2.5 m sold in a test bill)
    const shirt = stock.rows.find((r) => r.name === 'Cotton formal shirt' && r.size === 'M' && r.colour === 'Navy')!;
    expect(shirt.gst_rate_bp).toBe(500);
    expect(stock.rows.find((r) => r.name === "Men's blazer")!.gst_rate_bp).toBe(1800);

    // It can be billed straight away.
    const lookup = await owner.get(`/api/variants/search?q=formal&storeId=${storeId}`);
    expect(lookup.json().variants.length).toBeGreaterThan(0);

    // Five test sales went through, with stock taken off and one on khata.
    expect(res.json().bills).toBe(5);
    const bills = await ctx.pool.query(`SELECT count(*)::int AS n FROM bills WHERE store_id = $1`, [storeId]);
    expect(bills.rows[0].n).toBe(5);
    const shirtLeft = await ctx.pool.query(
      `SELECT s.qty FROM stock_levels s JOIN variants v ON v.id = s.variant_id JOIN products p ON p.id = v.product_id
        WHERE p.name = 'Cotton formal shirt' AND v.size = 'M' AND v.colour = 'Navy' AND s.store_id = $1`,
      [storeId],
    );
    expect(shirtLeft.rows[0].qty).toBe(5); // 7 bought (M, Navy), 2 sold
    // Only basic demo products: nothing from a real supplier's bill.
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM products WHERE hsn = '540752'`)).rows[0].n).toBe(0);
    const pooja = await ctx.pool.query(`SELECT khata_balance_paise FROM customers WHERE mobile = '9000000103' AND org_id = (SELECT org_id FROM stores WHERE id = $1)`, [storeId]);
    expect(pooja.rows[0].khata_balance_paise).toBeGreaterThan(0);

    const again = await owner.post('/api/demo/load-items', { storeId });
    expect(again.statusCode).toBe(409);
  });

  it('only the owner can load them', async () => {
    const { client: owner, storeId } = await signupOwner(ctx.app);
    const manager = (await addUser(owner, ctx.app, 'manager', storeId)).client;
    expect((await manager.post('/api/demo/load-items', { storeId })).statusCode).toBe(403);
  });

  it('splits size and colour from the purchase line', () => {
    expect(splitVariant('M Navy')).toEqual({ size: 'M', colour: 'Navy' });
    expect(splitVariant('xl  sky blue')).toEqual({ size: 'XL', colour: 'sky blue' });
    expect(splitVariant('42 Charcoal')).toEqual({ size: '42', colour: 'Charcoal' });
    expect(splitVariant('4-5Y Red')).toEqual({ size: '4-5Y', colour: 'Red' });
    expect(splitVariant('Maroon')).toEqual({ size: '', colour: 'Maroon' });
    expect(splitVariant('')).toEqual({ size: '', colour: '' });
  });
});
