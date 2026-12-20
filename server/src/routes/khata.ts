import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx, type Tx } from '../db.js';
import { requireUser, resolveStore } from '../auth.js';
import { AppError, notFound } from '../errors.js';
import { page, pageSize, paise, parse, uuid } from '../validate.js';

export interface KhataChange {
  orgId: string;
  customerId: string;
  storeId: string;
  kind: 'sale' | 'payment' | 'return';
  /** > 0: customer owes more. < 0: customer owes less. */
  amountPaise: number;
  method?: 'cash' | 'upi' | 'card' | null;
  billId?: string | null;
  creditNoteId?: string | null;
  note?: string;
  idempotencyKey?: string | null;
  userId: string;
  /** When an udhaar sale is due ('YYYY-MM-DD'). */
  dueDate?: string | null;
}

/**
 * Moves a customer's khata balance and writes the ledger row, inside the caller's transaction.
 * The balance can never go below zero: you cannot collect more than the customer owes.
 * The UPDATE locks the customer row, so two tills collecting at once cannot both succeed past zero.
 */
export async function changeKhata(tx: Tx, c: KhataChange): Promise<number> {
  if (!Number.isSafeInteger(c.amountPaise) || c.amountPaise === 0) throw new Error('khata amount must be a non-zero whole number of paise');
  const { rows } = await tx.query<{ balance: string | number }>(
    `UPDATE customers SET khata_balance_paise = khata_balance_paise + $3
      WHERE id = $1 AND org_id = $2 AND khata_balance_paise + $3 >= 0
      RETURNING khata_balance_paise AS balance`,
    [c.customerId, c.orgId, c.amountPaise],
  );
  if (!rows[0]) {
    const cur = await tx.query<{ balance: number }>('SELECT khata_balance_paise AS balance FROM customers WHERE id = $1 AND org_id = $2', [c.customerId, c.orgId]);
    if (!cur.rows[0]) throw notFound('Customer');
    const owed = Number(cur.rows[0].balance);
    throw new AppError(409, 'more_than_owed', `This customer owes only ₹${(owed / 100).toFixed(2)} on khata.`, { balancePaise: owed });
  }
  await tx.query(
    `INSERT INTO khata_entries(org_id, customer_id, store_id, kind, amount_paise, method, bill_id, credit_note_id, note, idempotency_key, created_by, due_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      c.orgId, c.customerId, c.storeId, c.kind, c.amountPaise, c.method ?? null, c.billId ?? null, c.creditNoteId ?? null, c.note ?? '',
      c.idempotencyKey ?? null, c.userId, c.dueDate ?? null,
    ],
  );
  return Number(rows[0].balance);
}

const entryCols = `k.id, k.kind, k.amount_paise AS "amountPaise", k.method, k.note, k.created_at AS "createdAt",
  k.bill_id AS "billId", b.invoice_no AS "invoiceNo", s.code AS "storeCode", u.name AS "createdBy", to_char(k.due_date, 'YYYY-MM-DD') AS "dueDate"`;

/**
 * Earliest due date among the udhaar sales not yet paid off. Payments clear the oldest sales first,
 * so the unpaid sales are the newest ones that together make up the balance.
 */
const dueDateSql = (c: string) => `(SELECT to_char(min(x.due_date), 'YYYY-MM-DD') FROM (
    SELECT k.due_date, sum(k.amount_paise) OVER (ORDER BY k.created_at DESC, k.id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS newer
      FROM khata_entries k WHERE k.customer_id = ${c}.id AND k.kind = 'sale') x
   WHERE COALESCE(x.newer, 0) < ${c}.khata_balance_paise)`;

export async function khataRoutes(app: FastifyInstance): Promise<void> {
  // Everyone who owes money, biggest first, with the shop's total outstanding.
  app.get('/khata', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ q: z.string().trim().max(100).default(''), page, pageSize }), req.query);
    const like = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    const [list, sum] = await Promise.all([
      app.db.query(
        `SELECT c.id, c.mobile, c.name, c.business_name AS "businessName", c.khata_balance_paise AS "balancePaise",
                (SELECT max(created_at) FROM khata_entries k WHERE k.customer_id = c.id AND k.kind = 'payment') AS "lastPaymentAt",
                (SELECT max(created_at) FROM khata_entries k WHERE k.customer_id = c.id AND k.kind = 'sale') AS "lastUdhaarAt",
                ${dueDateSql('c')} AS "dueDate",
                count(*) OVER() AS total
           FROM customers c
          WHERE c.org_id = $1 AND c.khata_balance_paise > 0 AND ($2 = '%%' OR c.mobile LIKE $2 OR c.name ILIKE $2 OR c.business_name ILIKE $2)
          ORDER BY c.khata_balance_paise DESC, c.name LIMIT $3 OFFSET $4`,
        [user.orgId, like, q.pageSize, (q.page - 1) * q.pageSize],
      ),
      app.db.query(
        `SELECT COALESCE(sum(khata_balance_paise), 0) AS outstanding, count(*)::int AS customers
           FROM customers WHERE org_id = $1 AND khata_balance_paise > 0`,
        [user.orgId],
      ),
    ]);
    return {
      total: list.rows[0]?.total ?? 0,
      outstandingPaise: sum.rows[0]!.outstanding,
      customersOwing: sum.rows[0]!.customers,
      customers: list.rows.map(({ total: _t, ...r }) => r),
    };
  });

  app.get('/customers/:id/khata', async (req) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const q = parse(z.object({ page, pageSize }), req.query);
    const c = await app.db.query(
      `SELECT c.id, c.mobile, c.name, c.business_name AS "businessName", c.khata_balance_paise AS "balancePaise", ${dueDateSql('c')} AS "dueDate"
         FROM customers c WHERE c.id = $1 AND c.org_id = $2`,
      [id, user.orgId],
    );
    if (!c.rows[0]) throw notFound('Customer');
    const { rows } = await app.db.query(
      `SELECT ${entryCols}, count(*) OVER() AS total
         FROM khata_entries k LEFT JOIN bills b ON b.id = k.bill_id JOIN stores s ON s.id = k.store_id JOIN users u ON u.id = k.created_by
        WHERE k.customer_id = $1 AND k.org_id = $2
        ORDER BY k.created_at DESC, k.id LIMIT $3 OFFSET $4`,
      [id, user.orgId, q.pageSize, (q.page - 1) * q.pageSize],
    );
    return { customer: c.rows[0], total: rows[0]?.total ?? 0, entries: rows.map(({ total: _t, ...r }) => r) };
  });

  // Money received against the khata. Any staff member can take it at the counter.
  app.post('/customers/:id/khata/payments', async (req, reply) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        storeId: uuid.optional(),
        idempotencyKey: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid request key'),
        amountPaise: paise.refine((n) => n > 0, 'Amount must be more than zero'),
        method: z.enum(['cash', 'upi', 'card']),
        note: z.string().trim().max(200).default(''),
      }),
      req.body,
    );
    const storeId = await resolveStore(app.db, user, body.storeId);
    const dup = await app.db.query('SELECT 1 FROM khata_entries WHERE org_id = $1 AND idempotency_key = $2', [user.orgId, body.idempotencyKey]);
    let balance: number;
    if (dup.rowCount) {
      const c = await app.db.query('SELECT khata_balance_paise AS b FROM customers WHERE id = $1 AND org_id = $2', [id, user.orgId]);
      return reply.status(200).send({ balancePaise: Number(c.rows[0]?.b ?? 0), duplicate: true });
    }
    try {
      balance = await withTx(app.db, (tx) =>
        changeKhata(tx, { orgId: user.orgId, customerId: id, storeId, kind: 'payment', amountPaise: -body.amountPaise, method: body.method, note: body.note, idempotencyKey: body.idempotencyKey, userId: user.id }),
      );
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        const c = await app.db.query('SELECT khata_balance_paise AS b FROM customers WHERE id = $1 AND org_id = $2', [id, user.orgId]);
        return reply.status(200).send({ balancePaise: Number(c.rows[0]?.b ?? 0), duplicate: true });
      }
      throw err;
    }
    return reply.status(201).send({ balancePaise: balance });
  });
}
