import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import { mobile, page, pageSize, parse, uuid } from '../validate.js';

const customerCols = `c.id, c.mobile, c.name, c.created_at AS "createdAt", c.gstin, c.business_name AS "businessName",
  c.khata_balance_paise AS "khataBalancePaise", c.address, c.pan, c.state_code AS "stateCode", c.credit_days AS "creditDays"`;

export async function customerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/customers', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ q: z.string().trim().max(100).default(''), page, pageSize }), req.query);
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const { rows } = await app.db.query(
      `SELECT ${customerCols},
              (SELECT count(*)::int FROM bills b WHERE b.customer_id = c.id) AS "billCount",
              (SELECT COALESCE(sum(total_paise), 0) FROM bills b WHERE b.customer_id = c.id) AS "totalSpentPaise",
              (SELECT max(created_at) FROM bills b WHERE b.customer_id = c.id) AS "lastVisit",
              count(*) OVER() AS total
         FROM customers c
        WHERE c.org_id = $1 AND ($2 = '%%' OR c.mobile LIKE $2 OR c.name ILIKE $2)
        ORDER BY c.created_at DESC LIMIT $3 OFFSET $4`,
      [user.orgId, like, q.pageSize, (q.page - 1) * q.pageSize],
    );
    return { total: rows[0]?.total ?? 0, customers: rows.map(({ total: _t, ...r }) => r) };
  });

  // Find-or-create by mobile: the billing counter's one-step customer capture.
  app.post('/customers', async (req, reply) => {
    const user = requireUser(req);
    const body = parse(z.object({ mobile, name: z.string().trim().max(120).default('') }), req.body);
    const { rows } = await app.db.query(
      `INSERT INTO customers(org_id, mobile, name) VALUES ($1, $2, $3)
       ON CONFLICT (org_id, mobile) DO UPDATE SET name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE customers.name END
       RETURNING id, mobile, name, created_at AS "createdAt", gstin, business_name AS "businessName",
                 khata_balance_paise AS "khataBalancePaise", address, pan, state_code AS "stateCode", credit_days AS "creditDays", (xmax = 0) AS created`,
      [user.orgId, body.mobile, body.name],
    );
    const { created, ...customer } = rows[0]!;
    return reply.status(created ? 201 : 200).send({ customer });
  });

  app.get('/customers/by-mobile/:mobile', async (req) => {
    const user = requireUser(req);
    const p = parse(z.object({ mobile }), req.params);
    const { rows } = await app.db.query(`SELECT ${customerCols} FROM customers c WHERE c.org_id = $1 AND c.mobile = $2`, [user.orgId, p.mobile]);
    if (!rows[0]) throw notFound('Customer');
    return { customer: rows[0] };
  });

  // Billing counter: a known buyer typed by GSTIN or exact name (no mobile) fills their details.
  app.get('/customers/match', async (req) => {
    const user = requireUser(req);
    const q = parse(
      z.object({ gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z0-9]{13}$/).optional(), name: z.string().trim().max(120).optional() }),
      req.query,
    );
    if (q.gstin) {
      const r = await app.db.query(`SELECT ${customerCols} FROM customers c WHERE c.org_id = $1 AND c.gstin = $2 ORDER BY c.created_at LIMIT 1`, [user.orgId, q.gstin]);
      if (r.rows[0]) return { customer: r.rows[0] };
    }
    const name = (q.name ?? '').replace(/\s+/g, ' ');
    if (name) {
      const r = await app.db.query(
        `SELECT ${customerCols} FROM customers c WHERE c.org_id = $1 AND lower(trim(c.name)) = lower($2) ORDER BY (c.mobile IS NULL), c.created_at LIMIT 1`,
        [user.orgId, name],
      );
      if (r.rows[0]) return { customer: r.rows[0] };
    }
    throw notFound('Customer');
  });

  app.get('/customers/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const { rows } = await app.db.query(`SELECT ${customerCols} FROM customers c WHERE c.id = $1 AND c.org_id = $2`, [id, user.orgId]);
    if (!rows[0]) throw notFound('Customer');
    const bills = await app.db.query(
      `SELECT b.id, b.invoice_no AS "invoiceNo", b.total_paise AS "totalPaise", b.created_at AS "createdAt", s.name AS "storeName",
              (SELECT sum(qty)::int FROM bill_lines bl WHERE bl.bill_id = b.id) AS "itemCount"
         FROM bills b JOIN stores s ON s.id = b.store_id WHERE b.customer_id = $1 ORDER BY b.created_at DESC LIMIT 200`,
      [id],
    );
    const credit = await app.db.query(
      `SELECT note_no AS "noteNo", balance_paise AS "balancePaise" FROM credit_notes WHERE customer_id = $1 AND balance_paise > 0 ORDER BY created_at`,
      [id],
    );
    return { customer: { ...rows[0], bills: bills.rows, openCredit: credit.rows } };
  });

  app.patch('/customers/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ name: z.string().trim().max(120) }), req.body);
    const cur = await app.db.query('SELECT mobile FROM customers WHERE id = $1 AND org_id = $2', [id, user.orgId]);
    if (!cur.rows[0]) throw notFound('Customer');
    if (!cur.rows[0].mobile && !body.name) throw badRequest('This customer has no mobile, so keep a name.');
    const { rows } = await app.db.query(`UPDATE customers c SET name = $3 WHERE c.id = $1 AND c.org_id = $2 RETURNING ${customerCols}`, [id, user.orgId, body.name]);
    if (!rows[0]) throw notFound('Customer');
    return { customer: rows[0] };
  });
}
