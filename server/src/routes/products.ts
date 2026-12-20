import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx, type Queryable } from '../db.js';
import { requireRole, requireUser, resolveStore, resolveStoreFilter, type SessionUser } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import { optionalText, page, pageSize, parse, paise, uuid } from '../validate.js';

const variantBody = z
  .object({
    size: optionalText(20),
    colour: optionalText(30),
    sku: z.string().trim().max(40).optional(),
    barcode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{4,32}$/, 'Barcode must be 4 to 32 letters, digits or dashes')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    mrpPaise: paise,
    pricePaise: paise,
    costPaise: paise.default(0),
    reorderLevel: z.number().int().min(0).max(100_000).default(0),
    maxDiscountBp: z.number().int().min(0).max(10_000, 'Max discount cannot be more than 100%').default(0),
  })
  .refine((v) => v.pricePaise <= v.mrpPaise, { message: 'Selling price cannot be more than MRP', path: ['pricePaise'] });

const productBody = z
  .object({
    name: z.string().trim().min(1, 'Required').max(160),
    category: optionalText(60),
    brand: optionalText(60),
    hsn: z
      .string()
      .trim()
      .regex(/^(\d{4,8})?$/, 'HSN code must be 4 to 8 digits')
      .default(''),
    // GST comes from the supplier ledger; the owner can override it per item. No automatic switch by price.
    gstRateBp: z.union([z.literal(0), z.literal(300), z.literal(500), z.literal(1200), z.literal(1800), z.literal(2800), z.literal(4000)], { message: 'Pick a GST rate' }).optional(),
    unit: z.enum(['pc', 'm']).default('pc'),
    supplierId: uuid.nullable().optional(),
  });

const productCreate = z.object({
  product: productBody,
  variants: z.array(variantBody).min(1, 'Add at least one size or colour').max(200),
});

export const canSeeCost = (u: SessionUser) => u.role !== 'cashier';

function variantCols(withCost: boolean, alias = 'v') {
  return `${alias}.id, ${alias}.product_id AS "productId", ${alias}.size, ${alias}.colour, ${alias}.sku, ${alias}.barcode,
    ${alias}.mrp_paise AS "mrpPaise", ${alias}.price_paise AS "pricePaise",
    ${withCost ? `${alias}.cost_paise AS "costPaise",` : ''} ${alias}.reorder_level AS "reorderLevel", ${alias}.max_discount_bp AS "maxDiscountBp", ${alias}.active`;
}
const productCols = `p.id, p.name, p.category, p.brand, p.hsn, p.gst_rate_bp AS "gstRateBp", p.unit, p.supplier_id AS "supplierId",
  (SELECT name FROM suppliers su WHERE su.id = p.supplier_id) AS "supplierName", p.active`;
const productReturning = `id, name, category, brand, hsn, gst_rate_bp AS "gstRateBp", unit, supplier_id AS "supplierId", active`;
const itemCols = `p.name AS "productName", p.brand, p.category, p.hsn, p.gst_rate_bp AS "gstRateBp", p.unit`;

/** Item GST: given on the item, else the supplier's ledger rate, else 5%. */
async function supplierRate(tx: Queryable, orgId: string, supplierId: string | null | undefined): Promise<number | null> {
  if (!supplierId) return null;
  const { rows } = await tx.query<{ r: number }>('SELECT gst_rate_bp AS r FROM suppliers WHERE id = $1 AND org_id = $2', [supplierId, orgId]);
  if (!rows[0]) throw notFound('Supplier');
  return rows[0].r;
}

export async function insertVariant(tx: Queryable, orgId: string, productId: string, v: z.infer<typeof variantBody>) {
  let barcode = v.barcode;
  if (!barcode) {
    const seq = await tx.query<{ n: number }>(`SELECT nextval('barcode_seq') AS n`);
    barcode = String(seq.rows[0]!.n);
  }
  const sku = v.sku || barcode;
  const { rows } = await tx.query(
    `INSERT INTO variants(org_id, product_id, size, colour, sku, barcode, mrp_paise, price_paise, cost_paise, reorder_level, max_discount_bp)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${variantCols(true, 'variants')}`,
    [orgId, productId, v.size, v.colour, sku, barcode, v.mrpPaise, v.pricePaise, v.costPaise, v.reorderLevel, v.maxDiscountBp],
  );
  return rows[0];
}

export async function productRoutes(app: FastifyInstance): Promise<void> {
  app.get('/products', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ q: z.string().trim().max(100).default(''), page, pageSize, storeId: uuid.optional(), includeInactive: z.coerce.boolean().default(false) }), req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const { rows } = await app.db.query(
      `SELECT ${productCols}, count(*) OVER() AS total
         FROM products p
        WHERE p.org_id = $1 AND ($2::boolean OR p.active)
          AND ($3 = '%%' OR p.name ILIKE $3 OR p.brand ILIKE $3 OR p.category ILIKE $3
               OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND (v.sku ILIKE $3 OR v.barcode ILIKE $3)))
        ORDER BY lower(p.name), p.id
        LIMIT $4 OFFSET $5`,
      [user.orgId, q.includeInactive, like, q.pageSize, (q.page - 1) * q.pageSize],
    );
    const total = rows[0]?.total ?? 0;
    const ids = rows.map((r) => r.id);
    const variants = ids.length
      ? (
          await app.db.query(
            `SELECT ${variantCols(canSeeCost(user))},
                    COALESCE((SELECT sum(qty) FROM stock_levels s WHERE s.variant_id = v.id AND ($2::uuid IS NULL OR s.store_id = $2)), 0) AS stock
               FROM variants v WHERE v.product_id = ANY($1) ORDER BY v.created_at, v.id`,
            [ids, storeId],
          )
        ).rows
      : [];
    return {
      total,
      products: rows.map(({ total: _t, ...p }) => ({ ...p, variants: variants.filter((v) => v.productId === p.id) })),
    };
  });

  app.get('/products/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const p = await app.db.query(`SELECT ${productCols} FROM products p WHERE p.id = $1 AND p.org_id = $2`, [id, user.orgId]);
    if (!p.rows[0]) throw notFound('Product');
    const v = await app.db.query(
      `SELECT ${variantCols(canSeeCost(user))},
              COALESCE((SELECT json_agg(json_build_object('storeId', s.store_id, 'qty', s.qty)) FROM stock_levels s WHERE s.variant_id = v.id), '[]') AS stock
         FROM variants v WHERE v.product_id = $1 ORDER BY v.created_at, v.id`,
      [id],
    );
    return { product: { ...p.rows[0], variants: v.rows } };
  });

  app.post('/products', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const body = parse(productCreate, req.body);
    const result = await withTx(app.db, async (tx) => {
      const p = body.product;
      const rateBp = p.gstRateBp ?? (await supplierRate(tx, user.orgId, p.supplierId)) ?? 500;
      const { rows } = await tx.query(
        `INSERT INTO products(org_id, name, category, brand, hsn, gst_rate_bp, unit, supplier_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${productReturning}`,
        [user.orgId, p.name, p.category, p.brand, p.hsn, rateBp, p.unit, p.supplierId ?? null],
      );
      const product = rows[0]!;
      const variants = [];
      for (const v of body.variants) variants.push(await insertVariant(tx, user.orgId, product.id, v));
      return { ...product, variants };
    });
    return reply.status(201).send({ product: result });
  });

  app.patch('/products/:id', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const body = parse(productBody.partial().extend({ active: z.boolean().optional() }), req.body);
    const product = await withTx(app.db, async (tx) => {
      const cur = await tx.query('SELECT unit FROM products WHERE id = $1 AND org_id = $2 FOR UPDATE', [id, user.orgId]);
      if (!cur.rows[0]) throw notFound('Product');
      // Unit is locked once the item has moved: pieces stay pieces, metres stay metres.
      const unitChange = raw.unit !== undefined && body.unit !== cur.rows[0].unit;
      if (unitChange) {
        const moved = await tx.query('SELECT 1 FROM stock_movements m JOIN variants v ON v.id = m.variant_id WHERE v.product_id = $1 LIMIT 1', [id]);
        if (moved.rowCount) throw badRequest('This item already has stock or sales, so it cannot switch between pieces and metres.');
      }
      if (body.supplierId) await supplierRate(tx, user.orgId, body.supplierId);
      const { rows } = await tx.query(
        `UPDATE products SET name = COALESCE($3, name), category = COALESCE($4, category), brand = COALESCE($5, brand),
            hsn = COALESCE($6, hsn), gst_rate_bp = COALESCE($7, gst_rate_bp), active = COALESCE($8, active),
            unit = CASE WHEN $9::boolean THEN $10 ELSE unit END,
            supplier_id = CASE WHEN $11::boolean THEN $12::uuid ELSE supplier_id END, updated_at = now()
          WHERE id = $1 AND org_id = $2
          RETURNING ${productReturning}`,
        [
          id, user.orgId, body.name ?? null, body.category ?? null, body.brand ?? null, body.hsn ?? null, body.gstRateBp ?? null, body.active ?? null,
          unitChange, body.unit ?? 'pc', raw.supplierId !== undefined, body.supplierId ?? null,
        ],
      );
      return rows[0];
    });
    return { product };
  });

  app.post('/products/:id/variants', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(variantBody, req.body);
    const variant = await withTx(app.db, async (tx) => {
      const p = await tx.query('SELECT 1 FROM products WHERE id = $1 AND org_id = $2', [id, user.orgId]);
      if (!p.rowCount) throw notFound('Product');
      return insertVariant(tx, user.orgId, id, body);
    });
    return reply.status(201).send({ variant });
  });

  app.patch('/variants/:id', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        size: z.string().trim().max(20).optional(),
        colour: z.string().trim().max(30).optional(),
        mrpPaise: paise.optional(),
        pricePaise: paise.optional(),
        costPaise: paise.optional(),
        reorderLevel: z.number().int().min(0).max(100_000).optional(),
        maxDiscountBp: z.number().int().min(0).max(10_000).optional(),
        active: z.boolean().optional(),
      }),
      req.body,
    );
    const { rows } = await app.db.query(
      `UPDATE variants v SET size = COALESCE($3, size), colour = COALESCE($4, colour), mrp_paise = COALESCE($5, mrp_paise),
          price_paise = COALESCE($6, price_paise), cost_paise = COALESCE($7, cost_paise),
          reorder_level = COALESCE($8, reorder_level), active = COALESCE($9, active), max_discount_bp = COALESCE($10, max_discount_bp)
        WHERE id = $1 AND org_id = $2 RETURNING ${variantCols(true)}`,
      [
        id, user.orgId, body.size ?? null, body.colour ?? null, body.mrpPaise ?? null, body.pricePaise ?? null, body.costPaise ?? null,
        body.reorderLevel ?? null, body.active ?? null, body.maxDiscountBp ?? null,
      ],
    );
    if (!rows[0]) throw notFound('Item');
    return { variant: rows[0] };
  });

  // Billing counter: exact match on a scanned barcode or typed SKU.
  app.get('/variants/lookup', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ code: z.string().trim().min(1).max(40), storeId: uuid.optional() }), req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const { rows } = await app.db.query(
      `SELECT ${variantCols(canSeeCost(user))}, ${itemCols},
              COALESCE((SELECT sum(qty) FROM stock_levels s WHERE s.variant_id = v.id AND ($3::uuid IS NULL OR s.store_id = $3)), 0) AS stock
         FROM variants v JOIN products p ON p.id = v.product_id
        WHERE v.org_id = $1 AND (v.barcode = $2 OR upper(v.sku) = upper($2)) AND v.active AND p.active
        LIMIT 1`,
      [user.orgId, q.code, storeId],
    );
    if (!rows[0]) throw notFound('No item with this barcode');
    return { variant: rows[0] };
  });

  // Offline billing: every sellable item with this store's stock, kept on the till so it can bill
  // without internet. No cost prices (cashiers see this). Capped so a phone never chokes.
  app.get('/variants/catalog', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ storeId: uuid.optional() }), req.query);
    const storeId = await resolveStore(app.db, user, q.storeId);
    const { rows } = await app.db.query(
      `SELECT ${variantCols(false)}, ${itemCols},
              COALESCE((SELECT qty FROM stock_levels s WHERE s.variant_id = v.id AND s.store_id = $2), 0) AS stock
         FROM variants v JOIN products p ON p.id = v.product_id
        WHERE v.org_id = $1 AND v.active AND p.active
        ORDER BY p.name, v.size, v.colour
        LIMIT 50001`,
      [user.orgId, storeId],
    );
    const capped = rows.length > 50_000;
    return { storeId, fetchedAt: new Date().toISOString(), capped, variants: capped ? rows.slice(0, 50_000) : rows };
  });

  app.get('/variants/search', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ q: z.string().trim().min(1).max(100), storeId: uuid.optional() }), req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const { rows } = await app.db.query(
      `SELECT ${variantCols(canSeeCost(user))}, ${itemCols},
              COALESCE((SELECT sum(qty) FROM stock_levels s WHERE s.variant_id = v.id AND ($3::uuid IS NULL OR s.store_id = $3)), 0) AS stock
         FROM variants v JOIN products p ON p.id = v.product_id
        WHERE v.org_id = $1 AND v.active AND p.active
          AND (p.name ILIKE $2 OR p.brand ILIKE $2 OR v.sku ILIKE $2 OR v.barcode ILIKE $2 OR concat_ws(' ', v.size, v.colour) ILIKE $2 OR p.hsn ILIKE $2)
        ORDER BY lower(p.name), v.size, v.colour LIMIT 30`,
      [user.orgId, like, storeId],
    );
    return { variants: rows };
  });
}
