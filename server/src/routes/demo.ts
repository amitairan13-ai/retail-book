import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole, resolveStore } from '../auth.js';
import { AppError, conflict } from '../errors.js';
import { priceFromMarkup, type TaxMode } from '../gst.js';
import { parse, uuid } from '../validate.js';

// "Load demo items": fills a shop with a realistic textile range (sarees, shirts in sizes and
// colours, kurtis, fabric by the metre, dupattas, kids wear, home textiles, a blazer at 18%)
// through the same purchase and pricing steps a real shop uses, so every rule is respected:
// GST from the supplier, HSN on every line, stock movements, costs, barcodes.

const DEMO_GSTINS = ['24AADCS1234F1Z2', '07AAGFD5678K1Z9', '27AACCM9012P1Z4'];

interface DemoLine { name: string; variant: string; unit: 'pc' | 'm'; hsn: string; qty: number; rate: number; category: string; maxDisc: number }
interface DemoBill { supplier: { name: string; gstin: string; gstRateBp: number; creditDays: number; transporter: string }; billNo: string; discountBp: number; lines: DemoLine[] }

const shirts: DemoLine[] = ['S', 'M', 'L', 'XL', 'XXL'].flatMap((size, i) =>
  ['Navy', 'White', 'Sky blue', 'Black'].map((colour, j) => ({
    name: 'Cotton formal shirt', variant: `${size} ${colour}`, unit: 'pc' as const, hsn: '6205', qty: [4, 7, 8, 3, 2][i]! + (j % 2), rate: 500, category: 'Men', maxDisc: 500,
  })),
);

const BILLS: DemoBill[] = [
  {
    supplier: { name: 'Shree Ganesh Textiles, Surat', gstin: DEMO_GSTINS[0]!, gstRateBp: 500, creditDays: 30, transporter: 'VRL Logistics' },
    billNo: 'SGT/1187',
    discountBp: 200,
    lines: [
      { name: 'Banarasi silk saree', variant: 'Maroon', unit: 'pc', hsn: '5007', qty: 6, rate: 4200, category: 'Sarees', maxDisc: 500 },
      { name: 'Banarasi silk saree', variant: 'Royal blue', unit: 'pc', hsn: '5007', qty: 4, rate: 4200, category: 'Sarees', maxDisc: 500 },
      { name: 'Kanjivaram silk saree', variant: 'Gold', unit: 'pc', hsn: '5007', qty: 3, rate: 7800, category: 'Sarees', maxDisc: 300 },
      { name: 'Cotton printed saree', variant: 'Yellow', unit: 'pc', hsn: '5208', qty: 12, rate: 650, category: 'Sarees', maxDisc: 1000 },
      { name: 'Rayon printed kurti', variant: 'M Blue', unit: 'pc', hsn: '6104', qty: 10, rate: 420, category: 'Women', maxDisc: 1000 },
      { name: 'Rayon printed kurti', variant: 'L Blue', unit: 'pc', hsn: '6104', qty: 10, rate: 420, category: 'Women', maxDisc: 1000 },
      { name: 'Rayon printed kurti', variant: 'XL Blue', unit: 'pc', hsn: '6104', qty: 8, rate: 420, category: 'Women', maxDisc: 1000 },
      { name: 'Cambric cotton fabric', variant: 'White', unit: 'm', hsn: '5208', qty: 6000, rate: 95, category: 'Fabric by metre', maxDisc: 500 },
      { name: 'Rubia voile fabric', variant: 'Pink', unit: 'm', hsn: '5208', qty: 4500, rate: 70, category: 'Fabric by metre', maxDisc: 500 },
      { name: 'Chiffon dupatta', variant: 'Peach', unit: 'pc', hsn: '6214', qty: 15, rate: 180, category: 'Dupatta & stoles', maxDisc: 1000 },
      { name: 'Chiffon dupatta', variant: 'Green', unit: 'pc', hsn: '6214', qty: 15, rate: 180, category: 'Dupatta & stoles', maxDisc: 1000 },
    ],
  },
  {
    supplier: { name: 'Delhi Menswear Co.', gstin: DEMO_GSTINS[1]!, gstRateBp: 500, creditDays: 45, transporter: 'Gati' },
    billNo: 'DMC/2291',
    discountBp: 0,
    lines: [
      ...shirts,
      { name: "Men's denim jeans", variant: '30 Blue', unit: 'pc', hsn: '6203', qty: 6, rate: 580, category: 'Men', maxDisc: 1000 },
      { name: "Men's denim jeans", variant: '32 Blue', unit: 'pc', hsn: '6203', qty: 8, rate: 580, category: 'Men', maxDisc: 1000 },
      { name: "Men's denim jeans", variant: '34 Blue', unit: 'pc', hsn: '6203', qty: 6, rate: 580, category: 'Men', maxDisc: 1000 },
      { name: 'Kids cotton t-shirt', variant: '4-5Y Red', unit: 'pc', hsn: '6109', qty: 10, rate: 160, category: 'Kids', maxDisc: 1000 },
      { name: 'Kids cotton t-shirt', variant: '6-7Y Red', unit: 'pc', hsn: '6109', qty: 10, rate: 160, category: 'Kids', maxDisc: 1000 },
      { name: 'Cotton double bedsheet', variant: 'Floral', unit: 'pc', hsn: '6302', qty: 12, rate: 450, category: 'Home textiles', maxDisc: 1000 },
    ],
  },
  {
    supplier: { name: 'Mumbai Suits & Blazers', gstin: DEMO_GSTINS[2]!, gstRateBp: 1800, creditDays: 30, transporter: 'Safexpress' },
    billNo: 'MSB/0457',
    discountBp: 0,
    lines: [
      { name: "Men's blazer", variant: '38 Charcoal', unit: 'pc', hsn: '6203', qty: 2, rate: 3900, category: 'Men', maxDisc: 500 },
      { name: "Men's blazer", variant: '40 Charcoal', unit: 'pc', hsn: '6203', qty: 3, rate: 3900, category: 'Men', maxDisc: 500 },
      { name: "Men's blazer", variant: '42 Charcoal', unit: 'pc', hsn: '6203', qty: 2, rate: 3900, category: 'Men', maxDisc: 500 },
    ],
  },
];

export async function demoRoutes(app: FastifyInstance): Promise<void> {
  app.post('/demo/load-items', async (req, reply) => {
    const user = requireRole(req, 'owner');
    const body = parse(z.object({ storeId: uuid.optional() }), req.body ?? {});
    const storeId = await resolveStore(app.db, user, body.storeId);
    const already = await app.db.query('SELECT 1 FROM suppliers WHERE org_id = $1 AND gstin = ANY($2) LIMIT 1', [user.orgId, DEMO_GSTINS]);
    if (already.rowCount) throw conflict('Demo items are already in your shop.');
    const org = (await app.db.query<{ tax_mode: TaxMode }>('SELECT tax_mode FROM orgs WHERE id = $1', [user.orgId])).rows[0]!;

    // Each step goes through the real API as this owner, so it is checked exactly like a manual entry.
    const call = async (method: 'POST', url: string, payload: unknown) => {
      const res = await app.inject({ method, url: `/api${url}`, payload: payload as object, headers: { cookie: req.headers.cookie ?? '', 'content-type': 'application/json' } });
      if (res.statusCode >= 300) {
        let msg = res.body;
        try {
          msg = JSON.parse(res.body).error?.message ?? msg;
        } catch {
          /* keep raw */
        }
        throw new AppError(500, 'demo_failed', `Could not add demo items: ${msg}`);
      }
      return res.json();
    };

    let items = 0;
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    for (const [i, bill] of BILLS.entries()) {
      const s = await call('POST', '/suppliers', { ...bill.supplier, stateCode: bill.supplier.gstin.slice(0, 2), phone: '' });
      const res = await call('POST', '/purchase-bills', {
        storeId,
        idempotencyKey: `demo-${user.orgId.replace(/-/g, '').slice(0, 20)}-${i}`,
        supplierId: s.supplier.id,
        supplierBillNo: bill.billNo,
        supplierBillDate: today,
        discountBp: bill.discountBp,
        printedTotalPaise: null,
        acceptMismatch: true,
        note: 'Demo items',
        lines: bill.lines.map((l) => ({ name: l.name, variant: l.variant, unit: l.unit, hsn: l.hsn, qty: l.qty, ratePaise: l.rate * 100, gstRateBp: bill.supplier.gstRateBp })),
      });
      const lines: { variantId: string; productId: string; name: string; costPaise: number; gstRateBp: number }[] = res.purchase.lines;
      // Selling price: 60% over cost, rounded up to the next Rs 10, as the pricing step does.
      const seen = new Set<string>();
      const pricing = lines
        .filter((l) => !seen.has(l.variantId) && seen.add(l.variantId))
        .map((l) => ({
          variantId: l.variantId,
          pricePaise: priceFromMarkup(l.costPaise, 6000, l.gstRateBp, org.tax_mode),
          maxDiscountBp: bill.lines.find((d) => d.name === l.name)?.maxDisc ?? 0,
        }));
      await call('POST', '/variants/pricing', { items: pricing });
      for (const cat of new Set(bill.lines.map((l) => l.category))) {
        const names = [...new Set(bill.lines.filter((l) => l.category === cat).map((l) => l.name))];
        await app.db.query(`UPDATE products SET category = $3 WHERE org_id = $1 AND name = ANY($2) AND category = ''`, [user.orgId, names, cat]);
      }
      items += pricing.length;
    }
    return reply.status(201).send({ items });
  });
}
