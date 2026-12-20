import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { requireRole, resolveStore, resolveStoreFilter } from '../auth.js';
import { notFound } from '../errors.js';
import { assertVariantsInOrg, changeStock } from '../stock.js';
import { mulDivRound, UNIT_DIVISOR, type Unit } from '../gst.js';
import { gstin, name, optionalText, page, pageSize, parse, paise, qty, uuid } from '../validate.js';

const supplierCols = `id, name, phone, gstin, gst_rate_bp AS "gstRateBp", state_code AS "stateCode", credit_days AS "creditDays", transporter, active`;

const supplierBody = z.object({
  name,
  phone: optionalText(20),
  gstin: gstin.nullable().optional().or(z.literal('').transform(() => null)),
  // GST rate set once on the supplier; every item bought from them carries it.
  gstRateBp: z.union([z.literal(0), z.literal(300), z.literal(500), z.literal(1200), z.literal(1800), z.literal(2800), z.literal(4000)], { message: 'Pick a GST rate' }).default(500),
  stateCode: z.string().regex(/^\d{2}$/, 'Pick the supplier state').nullable().optional(),
  creditDays: z.number().int().min(0).max(365).default(0),
  transporter: optionalText(120),
});

/** State comes from the GSTIN's first two digits when there is one. */
const supplierState = (b: { gstin?: string | null; stateCode?: string | null }) => (b.gstin ? b.gstin.slice(0, 2) : (b.stateCode ?? null));

export async function purchaseRoutes(app: FastifyInstance): Promise<void> {
  app.get('/suppliers', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { rows } = await app.db.query(`SELECT ${supplierCols} FROM suppliers WHERE org_id = $1 ORDER BY active DESC, lower(name)`, [user.orgId]);
    return { suppliers: rows };
  });

  app.post('/suppliers', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const body = parse(supplierBody, req.body);
    const { rows } = await app.db.query(
      `INSERT INTO suppliers(org_id, name, phone, gstin, gst_rate_bp, state_code, credit_days, transporter)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${supplierCols}`,
      [user.orgId, body.name, body.phone, body.gstin ?? null, body.gstRateBp, supplierState(body), body.creditDays, body.transporter],
    );
    return reply.status(201).send({ supplier: rows[0] });
  });

  app.patch('/suppliers/:id', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(supplierBody.partial().extend({ active: z.boolean().optional() }), req.body);
    const gstinGiven = body.gstin !== undefined;
    const { rows } = await app.db.query(
      `UPDATE suppliers SET name = COALESCE($3, name), phone = COALESCE($4, phone),
          gstin = CASE WHEN $5::boolean THEN $6 ELSE gstin END,
          gst_rate_bp = COALESCE($7, gst_rate_bp),
          state_code = COALESCE($8, state_code),
          credit_days = COALESCE($9, credit_days), transporter = COALESCE($10, transporter), active = COALESCE($11, active)
        WHERE id = $1 AND org_id = $2 RETURNING ${supplierCols}`,
      [
        id, user.orgId, body.name ?? null, body.phone ?? null, gstinGiven, body.gstin ?? null, body.gstRateBp ?? null,
        body.gstin ? body.gstin.slice(0, 2) : (body.stateCode ?? null), body.creditDays ?? null, body.transporter ?? null, body.active ?? null,
      ],
    );
    if (!rows[0]) throw notFound('Supplier');
    return { supplier: rows[0] };
  });

  // Goods received from a supplier: adds stock to the store and updates cost price.
  app.post('/purchases', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const body = parse(
      z.object({
        storeId: uuid.optional(),
        supplierId: uuid.nullable().optional(),
        supplierInvoiceNo: optionalText(40),
        note: optionalText(300),
        lines: z.array(z.object({ variantId: uuid, qty, costPaise: paise })).min(1, 'Add at least one item').max(500),
      }),
      req.body,
    );
    const storeId = await resolveStore(app.db, user, body.storeId);
    const purchase = await withTx(app.db, async (tx) => {
      await assertVariantsInOrg(tx, user.orgId, body.lines.map((l) => l.variantId));
      if (body.supplierId) {
        const s = await tx.query('SELECT 1 FROM suppliers WHERE id = $1 AND org_id = $2', [body.supplierId, user.orgId]);
        if (!s.rowCount) throw notFound('Supplier');
      }
      // Metre items: qty is centimetres and cost is per metre.
      const units = await tx.query<{ id: string; unit: Unit }>('SELECT v.id, p.unit FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1)', [
        body.lines.map((l) => l.variantId),
      ]);
      const unitOf = new Map(units.rows.map((r) => [r.id, r.unit]));
      const total = body.lines.reduce((a, l) => a + mulDivRound(l.qty, l.costPaise, UNIT_DIVISOR[unitOf.get(l.variantId) ?? 'pc']), 0);
      const { rows } = await tx.query(
        `INSERT INTO purchases(org_id, store_id, supplier_id, supplier_invoice_no, total_cost_paise, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at AS "createdAt"`,
        [user.orgId, storeId, body.supplierId ?? null, body.supplierInvoiceNo, total, body.note, user.id],
      );
      const p = rows[0]!;
      const sorted = [...body.lines].sort((a, b) => a.variantId.localeCompare(b.variantId));
      for (const l of sorted) {
        await tx.query('INSERT INTO purchase_lines(purchase_id, variant_id, qty, cost_paise) VALUES ($1, $2, $3, $4)', [p.id, l.variantId, l.qty, l.costPaise]);
        await changeStock(tx, { orgId: user.orgId, storeId, variantId: l.variantId, delta: l.qty, kind: 'purchase', refId: p.id, userId: user.id }, true);
        // Latest purchase cost becomes the item's cost price (used for margin reports).
        if (l.costPaise > 0) await tx.query('UPDATE variants SET cost_paise = $2 WHERE id = $1', [l.variantId, l.costPaise]);
      }
      return { id: p.id, createdAt: p.createdAt, totalCostPaise: total };
    });
    return reply.status(201).send({ purchase });
  });

  app.get('/purchases', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const q = parse(z.object({ storeId: uuid.optional(), page, pageSize }), req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const { rows } = await app.db.query(
      `SELECT p.id, p.store_id AS "storeId", st.code AS "storeCode", s.name AS "supplierName", p.supplier_invoice_no AS "supplierInvoiceNo",
              p.total_cost_paise AS "totalCostPaise", p.note, u.name AS "createdBy", p.created_at AS "createdAt",
              p.purchase_no AS "purchaseNo",
              (SELECT coalesce(sum(pl.qty), 0)::int FROM purchase_lines pl JOIN variants v ON v.id = pl.variant_id JOIN products pr ON pr.id = v.product_id
                WHERE pl.purchase_id = p.id AND coalesce(pl.unit, pr.unit) = 'pc') AS "totalPcs",
              (SELECT coalesce(sum(pl.qty), 0)::int FROM purchase_lines pl JOIN variants v ON v.id = pl.variant_id JOIN products pr ON pr.id = v.product_id
                WHERE pl.purchase_id = p.id AND coalesce(pl.unit, pr.unit) = 'm') AS "totalCm",
              (SELECT sum(qty)::int FROM purchase_lines pl WHERE pl.purchase_id = p.id) AS "totalQty",
              p.net_paise AS "taxablePaise", (p.cgst_paise + p.sgst_paise + p.igst_paise) AS "gstPaise", p.supplier_bill_date AS "supplierBillDate",
              count(*) OVER() AS total
         FROM purchases p JOIN stores st ON st.id = p.store_id LEFT JOIN suppliers s ON s.id = p.supplier_id JOIN users u ON u.id = p.created_by
        WHERE p.org_id = $1 AND ($2::uuid IS NULL OR p.store_id = $2)
        ORDER BY p.created_at DESC LIMIT $3 OFFSET $4`,
      [user.orgId, storeId, q.pageSize, (q.page - 1) * q.pageSize],
    );
    // Purchase register totals (all purchases in the filter, not just this page).
    const sums = await app.db.query(
      `SELECT COALESCE(sum(p.net_paise), 0) AS taxable, COALESCE(sum(p.cgst_paise + p.sgst_paise + p.igst_paise), 0) AS gst, COALESCE(sum(p.total_cost_paise), 0) AS total
         FROM purchases p WHERE p.org_id = $1 AND ($2::uuid IS NULL OR p.store_id = $2)`,
      [user.orgId, storeId],
    );
    const t = sums.rows[0]!;
    return {
      total: rows[0]?.total ?? 0,
      totals: { taxablePaise: Number(t.taxable), gstPaise: Number(t.gst), totalPaise: Number(t.total) },
      purchases: rows.map(({ total: _t, ...r }) => r),
    };
  });

  app.get('/purchases/:id', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const storeFilter = await resolveStoreFilter(app.db, user, undefined);
    const { rows } = await app.db.query(
      `SELECT p.id, p.store_id AS "storeId", s.name AS "supplierName", p.supplier_invoice_no AS "supplierInvoiceNo",
              p.total_cost_paise AS "totalCostPaise", p.note, p.created_at AS "createdAt"
         FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id
        WHERE p.id = $1 AND p.org_id = $2 AND ($3::uuid IS NULL OR p.store_id = $3)`,
      [id, user.orgId, storeFilter],
    );
    if (!rows[0]) throw notFound('Purchase');
    const lines = await app.db.query(
      `SELECT pl.variant_id AS "variantId", pr.name AS "productName", v.size, v.colour, v.sku, pl.qty, pl.cost_paise AS "costPaise"
         FROM purchase_lines pl JOIN variants v ON v.id = pl.variant_id JOIN products pr ON pr.id = v.product_id
        WHERE pl.purchase_id = $1 ORDER BY pr.name`,
      [id],
    );
    return { purchase: { ...rows[0], lines: lines.rows } };
  });
}
