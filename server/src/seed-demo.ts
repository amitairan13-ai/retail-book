// Fills an EMPTY database with a demo shop so you can try the app.
// Usage: DATABASE_URL=... npm run seed:demo
// Owner login: 9800000001 / demo12345   Cashier: 9800000002 / demo12345
import { loadConfig } from './config.js';
import { createPool, withTx } from './db.js';
import { migrate } from './migrate.js';
import { hashPassword } from './auth.js';
import { changeStock } from './stock.js';

async function main() {
  const config = loadConfig();
  if (config.isProduction && process.env.ALLOW_DEMO_SEED !== 'true') throw new Error('Refusing to seed demo data in production.');
  const pool = createPool(config);
  try {
    await migrate(pool);
    const exists = await pool.query(`SELECT 1 FROM users WHERE mobile = '9800000001'`);
    if (exists.rowCount) {
      console.log('Demo data already present.');
      return;
    }
    const hash = await hashPassword('demo12345');
    await withTx(pool, async (tx) => {
      const org = (await tx.query(`INSERT INTO orgs(name) VALUES ('Demo Fashions') RETURNING id`)).rows[0].id;
      const s1 = (await tx.query(`INSERT INTO stores(org_id, code, name, address, phone, gstin, state_code) VALUES ($1, 'MG', 'MG Road', '12 MG Road, Bengaluru', '080-4000000', '29ABCDE1234F1Z5', '29') RETURNING id`, [org])).rows[0].id;
      const s2 = (await tx.query(`INSERT INTO stores(org_id, code, name, address, gstin, state_code) VALUES ($1, 'JN', 'Jayanagar', '4th Block, Jayanagar', '29ABCDE1234F1Z5', '29') RETURNING id`, [org])).rows[0].id;
      const owner = (await tx.query(`INSERT INTO users(org_id, name, mobile, password_hash, role) VALUES ($1, 'Demo Owner', '9800000001', $2, 'owner') RETURNING id`, [org, hash])).rows[0].id;
      await tx.query(`INSERT INTO users(org_id, name, mobile, password_hash, role, store_id) VALUES ($1, 'Demo Cashier', '9800000002', $2, 'cashier', $3)`, [org, hash, s1]);
      const catalogue: [string, string, string, string[], string[], number][] = [
        ['Cotton Kurta', 'Kurta', '6211', ['S', 'M', 'L', 'XL'], ['Indigo', 'White'], 129900],
        ['Silk Saree', 'Saree', '5007', ['Free'], ['Maroon', 'Green'], 549900],
        ['Slim Fit Jeans', 'Jeans', '6203', ['30', '32', '34', '36'], ['Blue'], 199900],
        ['Linen Shirt', 'Shirt', '6205', ['M', 'L', 'XL'], ['Beige', 'Sky'], 279900],
        ['Kids T-Shirt', 'Kidswear', '6109', ['2-3Y', '4-5Y', '6-7Y'], ['Yellow'], 49900],
      ];
      for (const [name, category, hsn, sizes, colours, price] of catalogue) {
        const p = (await tx.query(`INSERT INTO products(org_id, name, category, brand, hsn) VALUES ($1, $2, $3, 'Demo', $4) RETURNING id`, [org, name, category, hsn])).rows[0].id;
        for (const size of sizes)
          for (const colour of colours) {
            const n = (await tx.query(`SELECT nextval('barcode_seq') AS n`)).rows[0].n;
            const v = (await tx.query(
              `INSERT INTO variants(org_id, product_id, size, colour, sku, barcode, mrp_paise, price_paise, cost_paise, reorder_level) VALUES ($1,$2,$3,$4,$5,$5,$6,$6,$7,3) RETURNING id`,
              [org, p, size, colour, String(n), price, Math.round(price * 0.45)],
            )).rows[0].id;
            await changeStock(tx, { orgId: org, storeId: s1, variantId: v, delta: 12, kind: 'purchase', userId: owner, note: 'Demo opening stock' }, true);
            await changeStock(tx, { orgId: org, storeId: s2, variantId: v, delta: 5, kind: 'purchase', userId: owner, note: 'Demo opening stock' }, true);
          }
      }
    });
    console.log('Demo shop created. Owner 9800000001 / demo12345, cashier 9800000002 / demo12345');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
