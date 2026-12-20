import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx, type Tx } from '../db.js';
import { requireRole, resolveStore } from '../auth.js';
import { AppError, badRequest, notFound } from '../errors.js';
import { computePurchase } from '../gst.js';
import { changeStock } from '../stock.js';
import { stateName } from '../states.js';
import { day, page, pageSize, paise, parse, uuid } from '../validate.js';
import { insertVariant } from './products.js';

const idempotencyKey = z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid request key');
const gstRateBp = z.union([z.literal(0), z.literal(300), z.literal(500), z.literal(1200), z.literal(1800), z.literal(2800), z.literal(4000)], {
  message: 'Pick a GST rate',
});

const purchaseBillSchema = z.object({
  storeId: uuid.optional(),
  idempotencyKey,
  supplierId: uuid,
  supplierBillNo: z.string().trim().min(1, "Enter the supplier's bill number").max(40),
  supplierBillDate: day,
  // "Did you get a discount on this bill?" 0 when No.
  discountBp: z.number().int().min(0).max(10_000, 'Discount cannot be more than 100%').default(0),
  // Total printed on the supplier's bill; checked to within Rs 1.
  printedTotalPaise: paise.nullable().optional(),
  acceptMismatch: z.boolean().default(false),
  note: z.string().trim().max(300).default(''),
  lines: z
    .array(
      z.object({
        productId: uuid.nullable().optional(),
        name: z.string().trim().min(1, 'Enter the item name').max(160),
        variant: z.string().trim().max(40).default(''),
        unit: z.enum(['pc', 'm']),
        hsn: z.string().trim().regex(/^\d{4,8}$/, 'HSN code is required (4 to 8 digits)'),
        // Pieces, or centimetres for metre items (60 m = 6000).
        qty: z.number().int('Pieces must be whole numbers').min(1, 'Quantity must be more than zero').max(10_000_000),
        ratePaise: paise.refine((n) => n > 0, 'Rate must be more than zero'),
        gstRateBp,
      }),
    )
    .min(1, 'Add at least one item')
    .max(300),
});

const SIZE_RE = /^(XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL|FREE|\d{1,3}|\d{1,2}-\d{1,2}Y)$/i;
/** "M Navy" -> size M, colour Navy; "42 Charcoal" -> 42 / Charcoal; "Maroon" -> colour only. Keeps the size x colour grid right. */
export function splitVariant(text: string): { size: string; colour: string } {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return { size: '', colour: '' };
  const [first, ...rest] = t.split(' ');
  if (SIZE_RE.test(first!)) return { size: first!.toUpperCase() === 'FREE' ? 'Free' : first!.toUpperCase(), colour: rest.join(' ') };
  return { size: '', colour: t };
}

async function nextPurchaseNo(tx: Tx, orgId: string): Promise<number> {
  const { rows } = await tx.query<{ last_no: number }>(
    `INSERT INTO purchase_counters(org_id, last_no) VALUES ($1, 1)
     ON CONFLICT (org_id) DO UPDATE SET last_no = purchase_counters.last_no + 1 RETURNING last_no`,
    [orgId],
  );
  return rows[0]!.last_no;
}

const supplierCols = `s.id, s.name, s.phone, s.gstin, s.gst_rate_bp AS "gstRateBp", s.state_code AS "stateCode", s.credit_days AS "creditDays",
  s.transporter, s.active`;

/** Bought - paid, oldest bills paid first. Next due = date of the oldest bill not fully paid + credit days. */
async function supplierBalance(db: { query: Tx['query'] }, supplierId: string, creditDays: number) {
  const [bills, paid] = await Promise.all([
    db.query<{ total: number; d: string }>(
      `SELECT total_cost_paise AS total, COALESCE(supplier_bill_date, (created_at AT TIME ZONE 'Asia/Kolkata')::date)::text AS d
         FROM purchases WHERE supplier_id = $1 ORDER BY 2, created_at`,
      [supplierId],
    ),
    db.query<{ sum: number }>('SELECT COALESCE(sum(amount_paise), 0) AS sum FROM supplier_payments WHERE supplier_id = $1', [supplierId]),
  ]);
  const bought = bills.rows.reduce((a, b) => a + Number(b.total), 0);
  const paidTotal = Number(paid.rows[0]!.sum);
  let left = paidTotal;
  let nextDue: string | null = null;
  for (const b of bills.rows) {
    if (left >= Number(b.total)) {
      left -= Number(b.total);
      continue;
    }
    const d = new Date(`${b.d}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + creditDays);
    nextDue = d.toISOString().slice(0, 10);
    break;
  }
  return { boughtPaise: bought, paidPaise: paidTotal, owePaise: bought - paidTotal, nextDue };
}

export async function purchaseBillRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Saves a supplier's bill exactly as printed and adds everything to stock, in one transaction.
   * Each line restocks the same item (same name, unit, supplier and size/design) or creates a new one
   * with its own auto barcode. Returns the lines with their barcodes for the pricing and label steps.
   */
  app.post('/purchase-bills', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const body = parse(purchaseBillSchema, req.body);
    const storeId = await resolveStore(app.db, user, body.storeId);

    const existing = await app.db.query('SELECT id FROM purchases WHERE org_id = $1 AND idempotency_key = $2', [user.orgId, body.idempotencyKey]);
    if (existing.rows[0]) return reply.status(200).send({ purchase: await getPurchaseBill(app, user.orgId, existing.rows[0].id), duplicate: true });

    let purchaseId: string;
    try {
      purchaseId = await withTx(app.db, async (tx) => {
        const sup = await tx.query('SELECT id, name, state_code, active FROM suppliers WHERE id = $1 AND org_id = $2', [body.supplierId, user.orgId]);
        if (!sup.rows[0]) throw notFound('Supplier');
        const store = (await tx.query('SELECT COALESCE(left(gstin, 2), state_code) AS state FROM stores WHERE id = $1', [storeId])).rows[0]!;
        const interState = !!sup.rows[0].state_code && !!store.state && sup.rows[0].state_code !== store.state;

        let totals;
        try {
          totals = computePurchase(
            body.lines.map((l) => ({ qty: l.qty, unit: l.unit, ratePaise: l.ratePaise, gstRateBp: l.gstRateBp })),
            body.discountBp,
            interState,
          );
        } catch (err) {
          throw badRequest((err as Error).message);
        }
        if (body.printedTotalPaise != null && Math.abs(body.printedTotalPaise - totals.total) > 100 && !body.acceptMismatch) {
          throw new AppError(409, 'total_mismatch', `This works out to ₹${(totals.total / 100).toFixed(2)}, but the supplier's bill says ₹${(body.printedTotalPaise / 100).toFixed(2)}.`, {
            totalPaise: totals.total,
            printedTotalPaise: body.printedTotalPaise,
          });
        }

        const no = await nextPurchaseNo(tx, user.orgId);
        const p = await tx.query<{ id: string }>(
          `INSERT INTO purchases(org_id, store_id, supplier_id, supplier_invoice_no, total_cost_paise, note, created_by, purchase_no, supplier_bill_date,
                                 discount_bp, gross_paise, discount_paise, net_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
                                 printed_total_paise, inter_state, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING id`,
          [
            user.orgId, storeId, body.supplierId, body.supplierBillNo, totals.total, body.note, user.id, no, body.supplierBillDate,
            body.discountBp, totals.gross, totals.discount, totals.net, totals.cgst, totals.sgst, totals.igst, totals.roundOff,
            body.printedTotalPaise ?? null, interState, body.idempotencyKey,
          ],
        );
        const id = p.rows[0]!.id;

        // Resolve every line to an item first (find or create), then move stock in a fixed order.
        const resolved: { variantId: string; qty: number }[] = [];
        for (let i = 0; i < body.lines.length; i++) {
          const l = body.lines[i]!;
          const t = totals.lines[i]!;
          let productId: string | null = null;
          if (l.productId) {
            const pr = await tx.query('SELECT id, unit, name FROM products WHERE id = $1 AND org_id = $2', [l.productId, user.orgId]);
            if (!pr.rows[0]) throw notFound(`Item "${l.name}"`);
            if (pr.rows[0].unit !== l.unit) {
              throw badRequest(`"${pr.rows[0].name}" is sold by the ${pr.rows[0].unit === 'm' ? 'metre' : 'piece'}. Pieces and metres are never mixed.`);
            }
            productId = pr.rows[0].id;
          } else {
            const pr = await tx.query(
              `SELECT id FROM products WHERE org_id = $1 AND lower(name) = lower($2) AND unit = $3 AND supplier_id = $4 ORDER BY created_at LIMIT 1`,
              [user.orgId, l.name, l.unit, body.supplierId],
            );
            productId = pr.rows[0]?.id ?? null;
          }
          if (productId) {
            // HSN and GST % from this bill are saved on the item for every future bill.
            await tx.query('UPDATE products SET hsn = $2, gst_rate_bp = $3, active = true, updated_at = now() WHERE id = $1', [productId, l.hsn, l.gstRateBp]);
          } else {
            const np = await tx.query<{ id: string }>(
              `INSERT INTO products(org_id, name, hsn, gst_rate_bp, unit, supplier_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [user.orgId, l.name, l.hsn, l.gstRateBp, l.unit, body.supplierId],
            );
            productId = np.rows[0]!.id;
          }
          const vr = await tx.query(
            `SELECT id FROM variants WHERE product_id = $1 AND lower(trim(concat_ws(' ', NULLIF(size, ''), NULLIF(colour, '')))) = lower($2)
              ORDER BY created_at LIMIT 1`,
            [productId, l.variant.replace(/\s+/g, ' ')],
          );
          let variantId: string = vr.rows[0]?.id;
          if (variantId) {
            await tx.query('UPDATE variants SET cost_paise = $2, active = true WHERE id = $1', [variantId, t.costPaise]);
          } else {
            const v = await insertVariant(tx, user.orgId, productId, {
              ...splitVariant(l.variant), mrpPaise: 0, pricePaise: 0, costPaise: t.costPaise, reorderLevel: 0, maxDiscountBp: 0,
            });
            variantId = v.id;
          }
          await tx.query(
            `INSERT INTO purchase_lines(purchase_id, variant_id, qty, cost_paise, line_no, unit, hsn, rate_paise, gst_rate_bp, gross_paise, net_paise, gst_paise)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [id, variantId, l.qty, t.costPaise, i + 1, l.unit, l.hsn, l.ratePaise, l.gstRateBp, t.gross, t.net, t.gst],
          );
          resolved.push({ variantId, qty: l.qty });
        }
        const perVariant = new Map<string, number>();
        for (const r of resolved) perVariant.set(r.variantId, (perVariant.get(r.variantId) ?? 0) + r.qty);
        for (const [variantId, q] of [...perVariant.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          await changeStock(tx, { orgId: user.orgId, storeId, variantId, delta: q, kind: 'purchase', refId: id, userId: user.id, note: body.supplierBillNo }, true);
        }
        return id;
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505' && String((err as { constraint?: string }).constraint).includes('idem')) {
        const again = await app.db.query('SELECT id FROM purchases WHERE org_id = $1 AND idempotency_key = $2', [user.orgId, body.idempotencyKey]);
        if (again.rows[0]) return reply.status(200).send({ purchase: await getPurchaseBill(app, user.orgId, again.rows[0].id), duplicate: true });
      }
      throw err;
    }
    return reply.status(201).send({ purchase: await getPurchaseBill(app, user.orgId, purchaseId) });
  });

  app.get('/purchase-bills/:id', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    return { purchase: await getPurchaseBill(app, user.orgId, id) };
  });

  // Step after "Add to stock": selling price and max discount for each item.
  app.post('/variants/pricing', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const body = parse(
      z.object({
        items: z
          .array(
            z.object({
              variantId: uuid,
              pricePaise: paise.refine((n) => n > 0, 'Selling price must be more than zero'),
              maxDiscountBp: z.number().int().min(0).max(10_000, 'Max discount cannot be more than 100%'),
            }),
          )
          .min(1)
          .max(500),
      }),
      req.body,
    );
    const updated = await withTx(app.db, async (tx) => {
      let n = 0;
      for (const it of [...body.items].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
        const r = await tx.query(
          `UPDATE variants SET price_paise = $3, mrp_paise = GREATEST(mrp_paise, $3), max_discount_bp = $4 WHERE id = $1 AND org_id = $2`,
          [it.variantId, user.orgId, it.pricePaise, it.maxDiscountBp],
        );
        if (!r.rowCount) throw notFound('One of the items');
        n++;
      }
      return n;
    });
    return { updated };
  });

  // Supplier ledger: what you owe, next due date, bills and payments with a running balance.
  app.get('/suppliers/:id/ledger', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const s = await app.db.query(`SELECT ${supplierCols} FROM suppliers s WHERE s.id = $1 AND s.org_id = $2`, [id, user.orgId]);
    if (!s.rows[0]) throw notFound('Supplier');
    const { rows } = await app.db.query(
      `SELECT * FROM (
         SELECT 'purchase' AS kind, p.id, COALESCE(p.supplier_bill_date, (p.created_at AT TIME ZONE 'Asia/Kolkata')::date)::text AS d,
                p.created_at AS at, p.total_cost_paise AS amount, p.supplier_invoice_no AS ref, p.purchase_no AS no, NULL AS method
           FROM purchases p WHERE p.supplier_id = $1
         UNION ALL
         SELECT 'payment', sp.id, sp.paid_on::text, sp.created_at, sp.amount_paise, sp.note, NULL, sp.method
           FROM supplier_payments sp WHERE sp.supplier_id = $1) x
       ORDER BY d, at`,
      [id],
    );
    let bal = 0;
    const entries = rows.map((r) => {
      bal += r.kind === 'purchase' ? Number(r.amount) : -Number(r.amount);
      return { kind: r.kind, id: r.id, date: r.d, amountPaise: Number(r.amount), ref: r.ref, purchaseNo: r.no, method: r.method, balancePaise: bal };
    });
    const supplier = s.rows[0];
    return { supplier: { ...supplier, stateName: stateName(supplier.stateCode) }, ...(await supplierBalance(app.db, id, supplier.creditDays)), entries: entries.reverse() };
  });

  app.post('/suppliers/:id/payments', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        idempotencyKey,
        amountPaise: paise.refine((n) => n > 0, 'Amount must be more than zero'),
        method: z.enum(['cash', 'upi', 'card', 'bank', 'cheque']),
        paidOn: day,
        note: z.string().trim().max(200).default(''),
      }),
      req.body,
    );
    const s = await app.db.query('SELECT 1 FROM suppliers WHERE id = $1 AND org_id = $2', [id, user.orgId]);
    if (!s.rowCount) throw notFound('Supplier');
    try {
      await app.db.query(
        `INSERT INTO supplier_payments(org_id, supplier_id, amount_paise, method, paid_on, note, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [user.orgId, id, body.amountPaise, body.method, body.paidOn, body.note, body.idempotencyKey, user.id],
      );
    } catch (err) {
      if ((err as { code?: string }).code !== '23505') throw err; // same payment sent twice: keep the first
      return reply.status(200).send({ duplicate: true });
    }
    return reply.status(201).send({ ok: true });
  });

  // Suppliers list with what you owe each one.
  app.get('/suppliers/summary', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { rows } = await app.db.query(
      `SELECT ${supplierCols},
              COALESCE((SELECT sum(total_cost_paise) FROM purchases p WHERE p.supplier_id = s.id), 0)
              - COALESCE((SELECT sum(amount_paise) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0) AS "owePaise",
              (SELECT max(created_at) FROM purchases p WHERE p.supplier_id = s.id) AS "lastPurchaseAt"
         FROM suppliers s WHERE s.org_id = $1 ORDER BY s.active DESC, lower(s.name)`,
      [user.orgId],
    );
    return { suppliers: rows.map((r) => ({ ...r, stateName: stateName(r.stateCode) })) };
  });

  // Item names to suggest while typing a purchase line.
  app.get('/purchase-bills/item-suggestions', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const q = parse(z.object({ q: z.string().trim().min(1).max(100), supplierId: uuid.optional(), page, pageSize }), req.query);
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const { rows } = await app.db.query(
      `SELECT p.id, p.name, p.unit, p.hsn, p.gst_rate_bp AS "gstRateBp", p.supplier_id AS "supplierId"
         FROM products p WHERE p.org_id = $1 AND p.name ILIKE $2
        ORDER BY (p.supplier_id = $3) DESC NULLS LAST, lower(p.name) LIMIT 12`,
      [user.orgId, like, q.supplierId ?? null],
    );
    return { items: rows };
  });
}

export async function getPurchaseBill(app: FastifyInstance, orgId: string, id: string) {
  const { rows } = await app.db.query(
    `SELECT p.id, p.purchase_no AS "purchaseNo", p.store_id AS "storeId", p.supplier_id AS "supplierId", s.name AS "supplierName",
            s.gstin AS "supplierGstin", p.supplier_invoice_no AS "supplierBillNo", p.supplier_bill_date::text AS "supplierBillDate",
            p.discount_bp AS "discountBp", p.gross_paise AS "grossPaise", p.discount_paise AS "discountPaise", p.net_paise AS "netPaise",
            p.cgst_paise AS "cgstPaise", p.sgst_paise AS "sgstPaise", p.igst_paise AS "igstPaise", p.round_off_paise AS "roundOffPaise",
            p.total_cost_paise AS "totalPaise", p.printed_total_paise AS "printedTotalPaise", p.inter_state AS "interState", p.created_at AS "createdAt"
       FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1 AND p.org_id = $2`,
    [id, orgId],
  );
  if (!rows[0]) throw notFound('Purchase');
  const lines = await app.db.query(
    `SELECT pl.line_no AS "lineNo", pl.variant_id AS "variantId", pr.id AS "productId", pr.name, concat_ws(' ', NULLIF(v.size, ''), NULLIF(v.colour, '')) AS variant,
            coalesce(pl.unit, pr.unit) AS unit, pl.hsn, pl.qty, pl.rate_paise AS "ratePaise", pl.gst_rate_bp AS "gstRateBp", pl.gross_paise AS "grossPaise", pl.net_paise AS "netPaise",
            pl.gst_paise AS "gstPaise", pl.cost_paise AS "costPaise", v.barcode, v.price_paise AS "pricePaise", v.mrp_paise AS "mrpPaise",
            v.max_discount_bp AS "maxDiscountBp"
       FROM purchase_lines pl JOIN variants v ON v.id = pl.variant_id JOIN products pr ON pr.id = v.product_id
      WHERE pl.purchase_id = $1 ORDER BY pl.line_no NULLS LAST, pr.name`,
    [id],
  );
  return { ...rows[0], lines: lines.rows };
}

