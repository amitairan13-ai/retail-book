import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { requireRole, requireUser, resolveStore, resolveStoreFilter } from '../auth.js';
import { changeStock, assertVariantsInOrg } from '../stock.js';
import { page, pageSize, parse, uuid } from '../validate.js';

export async function stockRoutes(app: FastifyInstance): Promise<void> {
  // Stock list for one store (or all stores, owners only), with low-stock filter.
  app.get('/stock', async (req) => {
    const user = requireUser(req);
    const q = parse(
      z.object({ storeId: uuid.optional(), q: z.string().trim().max(100).default(''), lowOnly: z.enum(['true', 'false']).default('false'), page, pageSize }),
      req.query,
    );
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const { rows } = await app.db.query(
      `WITH stock AS (
         SELECT v.id AS variant_id, COALESCE(sum(s.qty), 0)::int AS qty
           FROM variants v LEFT JOIN stock_levels s ON s.variant_id = v.id AND ($2::uuid IS NULL OR s.store_id = $2)
          WHERE v.org_id = $1 AND v.active GROUP BY v.id)
       SELECT v.id AS "variantId", p.name AS "productName", p.brand, v.size, v.colour, v.sku, v.barcode,
              v.price_paise AS "pricePaise", v.mrp_paise AS "mrpPaise", v.reorder_level AS "reorderLevel", st.qty, p.unit,
              count(*) OVER() AS total
         FROM stock st JOIN variants v ON v.id = st.variant_id JOIN products p ON p.id = v.product_id
        WHERE p.active AND ($3 = '%%' OR p.name ILIKE $3 OR v.sku ILIKE $3 OR v.barcode ILIKE $3 OR p.brand ILIKE $3)
          AND (NOT $4::boolean OR st.qty <= v.reorder_level)
        ORDER BY ${q.lowOnly === 'true' ? 'st.qty - v.reorder_level,' : ''} lower(p.name), v.size, v.colour
        LIMIT $5 OFFSET $6`,
      [user.orgId, storeId, like, q.lowOnly === 'true', q.pageSize, (q.page - 1) * q.pageSize],
    );
    return { total: rows[0]?.total ?? 0, items: rows.map(({ total: _t, ...r }) => r) };
  });

  // Stock screen (spec 6.7): every item line with barcode, HSN, GST, stock, purchase and selling rate,
  // margin and stock value at cost; filters All / Low stock / Price not set; totals for the filter.
  app.get('/stock/items', async (req) => {
    const user = requireUser(req);
    const q = parse(
      z.object({ storeId: uuid.optional(), q: z.string().trim().max(100).default(''), filter: z.enum(['all', 'low', 'noprice']).default('all'), page, pageSize }),
      req.query,
    );
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const cte = `WITH st AS (
         SELECT v.id AS variant_id, COALESCE(sum(s.qty), 0)::int AS qty
           FROM variants v LEFT JOIN stock_levels s ON s.variant_id = v.id AND ($2::uuid IS NULL OR s.store_id = $2)
          WHERE v.org_id = $1 AND v.active GROUP BY v.id),
       rows AS (
         SELECT v.id AS "variantId", p.id AS "productId", p.name AS "productName", v.size, v.colour, v.barcode, v.sku, p.unit, p.hsn,
                p.gst_rate_bp AS "gstRateBp", st.qty, v.cost_paise AS "costPaise", v.price_paise AS "pricePaise", v.max_discount_bp AS "maxDiscountBp",
                sup.name AS "supplierName",
                CASE WHEN p.unit = 'm' THEN round(v.cost_paise * GREATEST(st.qty, 0) / 100.0) ELSE v.cost_paise * GREATEST(st.qty, 0) END::bigint AS "valuePaise",
                CASE WHEN p.unit = 'm' THEN round(v.price_paise * GREATEST(st.qty, 0) / 100.0) ELSE v.price_paise * GREATEST(st.qty, 0) END::bigint AS "priceValuePaise",
                (st.qty <= CASE WHEN p.unit = 'm' THEN 500 ELSE 2 END) AS low
           FROM st JOIN variants v ON v.id = st.variant_id JOIN products p ON p.id = v.product_id
           LEFT JOIN suppliers sup ON sup.id = p.supplier_id
          WHERE p.active
            AND ($3 = '%%' OR p.name ILIKE $3 OR v.size ILIKE $3 OR v.colour ILIKE $3 OR v.barcode ILIKE $3 OR v.sku ILIKE $3 OR p.hsn ILIKE $3)
            AND ($4 = 'all' OR ($4 = 'low' AND st.qty <= CASE WHEN p.unit = 'm' THEN 500 ELSE 2 END) OR ($4 = 'noprice' AND v.price_paise <= 0)))`;
    const args = [user.orgId, storeId, like, q.filter];
    const [list, sums] = await Promise.all([
      app.db.query(`${cte} SELECT *, count(*) OVER() AS total FROM rows ORDER BY ${q.filter === 'low' ? 'qty,' : ''} lower("productName"), size, colour LIMIT $5 OFFSET $6`, [
        ...args, q.pageSize, (q.page - 1) * q.pageSize,
      ]),
      app.db.query(
        `${cte} SELECT COALESCE(sum(GREATEST(qty, 0)) FILTER (WHERE unit = 'pc'), 0)::int AS pcs, COALESCE(sum(GREATEST(qty, 0)) FILTER (WHERE unit = 'm'), 0)::int AS cm,
                COALESCE(sum("valuePaise"), 0) AS value, COALESCE(sum("priceValuePaise"), 0) AS "priceValue" FROM rows`,
        args,
      ),
    ]);
    const t = sums.rows[0]!;
    return {
      total: list.rows[0]?.total ?? 0,
      totals: { pcs: t.pcs, cm: t.cm, valuePaise: Number(t.value), priceValuePaise: Number(t.priceValue) },
      items: list.rows.map(({ total: _t, ...r }) => ({ ...r, valuePaise: Number(r.valuePaise), priceValuePaise: Number(r.priceValuePaise) })),
    };
  });

  // Stock-take: set the counted quantity. The difference is logged as an adjustment.
  app.post('/stock/adjust', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const body = parse(
      z.object({ storeId: uuid.optional(), variantId: uuid, countedQty: z.number().int().min(0).max(1_000_000), reason: z.string().trim().min(1, 'Say why the count changed').max(200) }),
      req.body,
    );
    const storeId = await resolveStore(app.db, user, body.storeId);
    return withTx(app.db, async (tx) => {
      await assertVariantsInOrg(tx, user.orgId, [body.variantId]);
      await tx.query(
        `INSERT INTO stock_levels(org_id, store_id, variant_id, qty) VALUES ($1, $2, $3, 0) ON CONFLICT DO NOTHING`,
        [user.orgId, storeId, body.variantId],
      );
      const cur = await tx.query<{ qty: number }>('SELECT qty FROM stock_levels WHERE store_id = $1 AND variant_id = $2 FOR UPDATE', [storeId, body.variantId]);
      const delta = body.countedQty - cur.rows[0]!.qty;
      if (delta !== 0) {
        await changeStock(tx, { orgId: user.orgId, storeId, variantId: body.variantId, delta, kind: 'adjustment', userId: user.id, note: body.reason }, true);
      }
      return { qty: body.countedQty, change: delta };
    });
  });

  app.get('/stock/movements', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const q = parse(z.object({ storeId: uuid.optional(), variantId: uuid, limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const { rows } = await app.db.query(
      `SELECT m.id, m.store_id AS "storeId", s.code AS "storeCode", m.qty_change AS "qtyChange", m.kind, m.ref_id AS "refId", m.note,
              u.name AS "userName", m.created_at AS "createdAt"
         FROM stock_movements m JOIN stores s ON s.id = m.store_id LEFT JOIN users u ON u.id = m.user_id
        WHERE m.org_id = $1 AND m.variant_id = $2 AND ($3::uuid IS NULL OR m.store_id = $3)
        ORDER BY m.created_at DESC, m.id DESC LIMIT $4`,
      [user.orgId, q.variantId, storeId, q.limit],
    );
    return { movements: rows };
  });
}
