import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx, type Queryable, type Tx } from '../db.js';
import { requireRole, requireUser, resolveStore, resolveStoreFilter, type SessionUser } from '../auth.js';
import { AppError, badRequest, conflict, notFound } from '../errors.js';
import { GST_RATES_BP, computeBill, roundToRupee, splitInclusive, stateOfGstin, type TaxMode, type Unit } from '../gst.js';
import { financialYear, istDate, istDayStart, istRange } from '../dates.js';
import { changeStock, orgAllowsNegative } from '../stock.js';
import { day, gstin, mobile, page, pageSize, parse, paise, qty, uuid } from '../validate.js';
import { changeKhata } from './khata.js';

const idempotencyKey = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid request key');

const createBillSchema = z.object({
  storeId: uuid.optional(),
  idempotencyKey,
  customerId: uuid.nullable().optional(),
  // Or the customer's mobile + name: found or added in the same transaction (works for bills made offline).
  customer: z.object({ mobile, name: z.string().trim().max(120).default('') }).nullable().optional(),
  // A bill made while the till was offline. The customer already paid the price shown on the
  // device, so the server records that rate and GST, and never refuses it for stock.
  offline: z
    .object({
      soldAt: z.iso.datetime({ offset: true }),
      deviceRef: z.string().trim().regex(/^[A-Za-z0-9-]{1,40}$/, 'Invalid offline bill number'),
    })
    .nullable()
    .optional(),
  // B2B: the buyer's GSTIN and registered name go on the invoice (needed for their input credit).
  buyer: z.object({ gstin, name: z.string().trim().min(1, 'Enter the buyer business name').max(160) }).nullable().optional(),
  lines: z
    // qty: pieces, or centimetres for items sold by the metre (2.75 m = 275). discountBp: 500 = 5%.
    .array(
      z.object({
        variantId: uuid,
        qty,
        discountBp: z.number().int().min(0).max(10_000, 'Discount cannot be more than 100%').default(0),
        // Only used for offline bills: the rate and GST the device charged.
        ratePaise: paise.optional(),
        gstRateBp: z.number().int().optional(),
      }),
    )
    .min(1, 'Add at least one item')
    .max(300, 'A bill can have at most 300 lines'),
  billDiscountPaise: z.literal(0, { message: 'Give the discount as a % on each item.' }).default(0),
  // Bill no. typed at the counter (the number part, e.g. 42 for MG/2627/42). Must not be used yet.
  billNo: z.number().int().min(1, 'Bill no. must be 1 or more').max(9_999_999, 'Bill no. is too large').nullable().optional(),
  // Bill date picked at the counter: today or an earlier day, never a future day.
  billDate: day.nullable().optional(),
  payments: z
    .array(
      z.object({
        method: z.enum(['cash', 'upi', 'card', 'store_credit', 'udhaar']),
        amountPaise: paise.refine((n) => n > 0, 'Payment must be more than zero'),
        reference: z.string().trim().max(60).default(''),
      }),
    )
    .max(10),
});

const returnSchema = z.object({
  idempotencyKey,
  lines: z.array(z.object({ billLineId: uuid, qty })).min(1, 'Pick at least one item to return').max(300),
  refundMethod: z.enum(['cash', 'upi', 'card', 'store_credit', 'khata']),
  reason: z.string().trim().max(200).default(''),
});

/** The instant a bill dated an earlier IST day is filed at: that day, same time of day as now. */
export function billDateInstant(day: string, now: Date): Date {
  let start: Date;
  try {
    start = istDayStart(day);
  } catch {
    throw badRequest('Pick a valid bill date.');
  }
  const today = istDayStart(istDate(now));
  if (start.getTime() > today.getTime()) throw badRequest('Bill date cannot be in the future.');
  if (today.getTime() - start.getTime() > 366 * 24 * 3600 * 1000) throw badRequest('Bill date can be at most one year back.');
  return new Date(start.getTime() + (now.getTime() - today.getTime()));
}

async function nextDocNumber(tx: Tx, storeId: string, docType: 'invoice' | 'credit_note', fy: string): Promise<number> {
  // Row lock on the counter makes numbers gapless and unique even with many tills billing at once.
  // If the bill later fails, the transaction rolls back and the number is reused.
  const { rows } = await tx.query<{ last_no: number }>(
    `INSERT INTO doc_counters(store_id, doc_type, fy, last_no) VALUES ($1, $2, $3, 1)
     ON CONFLICT (store_id, doc_type, fy) DO UPDATE SET last_no = doc_counters.last_no + 1
     RETURNING last_no`,
    [storeId, docType, fy],
  );
  return rows[0]!.last_no;
}

function storeScope(user: SessionUser): string | null {
  return user.role === 'owner' ? null : user.storeId;
}

export async function getBill(db: Queryable, user: SessionUser, id: string) {
  const { rows } = await db.query(
    `SELECT b.id, b.invoice_no AS "invoiceNo", b.store_id AS "storeId", b.created_at AS "createdAt",
            b.gross_paise AS "grossPaise", b.discount_paise AS "discountPaise", b.taxable_paise AS "taxablePaise",
            b.cgst_paise AS "cgstPaise", b.sgst_paise AS "sgstPaise", b.igst_paise AS "igstPaise", b.round_off_paise AS "roundOffPaise",
            b.total_paise AS "totalPaise", b.is_tax_invoice AS "isTaxInvoice", b.sold_offline AS "soldOffline", b.device_ref AS "deviceRef",
            b.buyer_gstin AS "buyerGstin", b.buyer_name AS "buyerName", b.place_of_supply AS "placeOfSupply", b.tax_mode AS "taxMode",
            json_build_object('name', s.name, 'code', s.code, 'address', s.address, 'phone', s.phone, 'gstin', s.gstin,
                              'stateCode', COALESCE(left(s.gstin, 2), s.state_code)) AS store,
            o.name AS "businessName", o.bill_terms AS "terms", o.bill_header AS "billHeader", o.pan, o.bank_details AS "bankDetails",
            CASE WHEN c.id IS NULL THEN NULL ELSE json_build_object('id', c.id, 'mobile', c.mobile, 'name', c.name,
                 'khataBalancePaise', c.khata_balance_paise) END AS customer,
            u.name AS "cashierName"
       FROM bills b JOIN stores s ON s.id = b.store_id JOIN orgs o ON o.id = b.org_id
       LEFT JOIN customers c ON c.id = b.customer_id JOIN users u ON u.id = b.cashier_id
      WHERE b.id = $1 AND b.org_id = $2 AND ($3::uuid IS NULL OR b.store_id = $3)`,
    [id, user.orgId, storeScope(user)],
  );
  if (!rows[0]) throw notFound('Bill');
  const [lines, payments, creditNotes] = await Promise.all([
    db.query(
      `SELECT id, line_no AS "lineNo", variant_id AS "variantId", product_name AS "productName", variant_label AS "variantLabel", hsn,
              qty, unit_price_paise AS "unitPricePaise", gross_paise AS "grossPaise", discount_paise AS "discountPaise",
              net_paise AS "netPaise", gst_rate_bp AS "gstRateBp", taxable_paise AS "taxablePaise",
              cgst_paise AS "cgstPaise", sgst_paise AS "sgstPaise", igst_paise AS "igstPaise", returned_qty AS "returnedQty",
              unit, discount_bp AS "discountBp"
         FROM bill_lines WHERE bill_id = $1 ORDER BY line_no`,
      [id],
    ),
    db.query(
      `SELECT bp.method, bp.amount_paise AS "amountPaise", bp.reference FROM bill_payments bp WHERE bp.bill_id = $1 ORDER BY bp.method`,
      [id],
    ),
    db.query(
      `SELECT id, note_no AS "noteNo", total_paise AS "totalPaise", refund_method AS "refundMethod", balance_paise AS "balancePaise",
              reason, created_at AS "createdAt"
         FROM credit_notes WHERE bill_id = $1 ORDER BY created_at`,
      [id],
    ),
  ]);
  return { ...rows[0], lines: lines.rows, payments: payments.rows, creditNotes: creditNotes.rows };
}

export async function billRoutes(app: FastifyInstance): Promise<void> {
  app.post('/bills', async (req, reply) => {
    const user = requireUser(req);
    const body = parse(createBillSchema, req.body);
    const storeId = await resolveStore(app.db, user, body.storeId);
    const offline = body.offline ?? null;
    if (offline) {
      for (const l of body.lines) {
        if (!l.ratePaise || l.ratePaise <= 0) throw badRequest('Offline bill line is missing its rate.');
        if (l.gstRateBp === undefined || !(GST_RATES_BP as readonly number[]).includes(l.gstRateBp)) throw badRequest('Offline bill line has an unknown GST rate.');
      }
      if (body.payments.some((p) => p.method === 'store_credit')) throw badRequest('Credit notes cannot be used on an offline bill.');
    }

    // Same request sent twice (double tap, network retry): return the first bill, never bill twice.
    const existing = await app.db.query('SELECT id FROM bills WHERE org_id = $1 AND idempotency_key = $2', [user.orgId, body.idempotencyKey]);
    if (existing.rows[0]) return reply.status(200).send({ bill: await getBill(app.db, user, existing.rows[0].id), duplicate: true });

    let billId: string;
    try {
      billId = await withTx(app.db, async (tx) => {
        const store = (await tx.query('SELECT s.code, s.gstin, s.state_code, o.tax_mode FROM stores s JOIN orgs o ON o.id = s.org_id WHERE s.id = $1', [storeId])).rows[0]!;
        const taxMode = store.tax_mode as TaxMode;
        const registered = !!store.gstin;
        const storeState: string | null = store.gstin ? stateOfGstin(store.gstin) : store.state_code;
        // Over the counter, the place of supply is the shop. For a B2B buyer it is the buyer's state:
        // a different state means IGST instead of CGST + SGST.
        const placeOfSupply = body.buyer ? stateOfGstin(body.buyer.gstin) : storeState;
        const interState = registered && !!body.buyer && !!storeState && placeOfSupply !== storeState;
        if (body.buyer && store.gstin && body.buyer.gstin === store.gstin) throw badRequest('The buyer GSTIN is your own store GSTIN.');

        const variantIds = [...new Set(body.lines.map((l) => l.variantId))];
        const vres = await tx.query(
          `SELECT v.id, v.size, v.colour, v.price_paise, v.cost_paise, v.active AS v_active, p.name, p.hsn, p.gst_rate_bp, p.unit, p.active AS p_active
             FROM variants v JOIN products p ON p.id = v.product_id
            WHERE v.org_id = $1 AND v.id = ANY($2)`,
          [user.orgId, variantIds],
        );
        const byId = new Map(vres.rows.map((r) => [r.id as string, r]));
        for (const id of variantIds) {
          const v = byId.get(id);
          if (!v) throw notFound('One of the items');
          // An offline sale already happened at the counter, so an item switched off since then is still recorded.
          if (!offline && (!v.v_active || !v.p_active)) throw badRequest(`"${v.name}" is switched off and cannot be sold.`);
          if (!offline && v.price_paise <= 0) throw badRequest(`Set a selling price for "${v.name}" first.`);
        }
        for (const l of body.lines) {
          const v = byId.get(l.variantId)!;
          if (v.unit === 'm' && l.qty < 1) throw badRequest(`Enter the metres of "${v.name}".`);
        }

        let customerId: string | null = body.customerId ?? null;
        if (customerId) {
          const c = await tx.query('SELECT 1 FROM customers WHERE id = $1 AND org_id = $2', [customerId, user.orgId]);
          if (!c.rowCount) throw notFound('Customer');
        } else if (body.customer) {
          const c = await tx.query<{ id: string }>(
            `INSERT INTO customers(org_id, mobile, name) VALUES ($1, $2, $3)
             ON CONFLICT (org_id, mobile) DO UPDATE SET name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE customers.name END
             RETURNING id`,
            [user.orgId, body.customer.mobile, body.customer.name],
          );
          customerId = c.rows[0]!.id;
        }
        const udhaar = body.payments.filter((p) => p.method === 'udhaar').reduce((a, p) => a + p.amountPaise, 0);
        if (udhaar > 0 && !customerId) throw badRequest('Udhaar needs the customer mobile number, so it can go on their khata.');

        let totals;
        try {
          totals = computeBill(
            body.lines.map((l) => {
              const v = byId.get(l.variantId)!;
              return offline
                ? { qty: l.qty, unit: v.unit as Unit, ratePaise: l.ratePaise!, discountBp: l.discountBp, gstRateBp: l.gstRateBp! }
                : { qty: l.qty, unit: v.unit as Unit, ratePaise: v.price_paise, discountBp: l.discountBp, gstRateBp: v.gst_rate_bp };
            }),
            { registered, interState, taxMode },
          );
        } catch (err) {
          throw badRequest((err as Error).message);
        }

        const paid = body.payments.reduce((a, p) => a + p.amountPaise, 0);
        if (paid !== totals.total) {
          throw new AppError(400, 'payment_mismatch', `Payments add up to ₹${(paid / 100).toFixed(2)} but the bill is ₹${(totals.total / 100).toFixed(2)}.`, {
            totalPaise: totals.total,
            paidPaise: paid,
          });
        }

        // Store credit: lock each credit note and take the amount from its balance.
        const used = new Map<string, number>();
        const paymentRows: { method: string; amount: number; reference: string; creditNoteId: string | null }[] = [];
        for (const p of body.payments) {
          if (p.method === 'udhaar') continue; // one combined row below
          if (p.method !== 'store_credit') {
            paymentRows.push({ method: p.method, amount: p.amountPaise, reference: p.reference, creditNoteId: null });
            continue;
          }
          const ref = p.reference.toUpperCase();
          const cn = await tx.query('SELECT id, balance_paise FROM credit_notes WHERE org_id = $1 AND note_no = $2 FOR UPDATE', [user.orgId, ref]);
          const note = cn.rows[0];
          if (!note) throw badRequest(`Credit note ${ref || '(blank)'} not found.`);
          const left = note.balance_paise - (used.get(note.id) ?? 0);
          if (left < p.amountPaise) throw badRequest(`Credit note ${ref} has only ₹${(left / 100).toFixed(2)} left.`);
          used.set(note.id, (used.get(note.id) ?? 0) + p.amountPaise);
          paymentRows.push({ method: p.method, amount: p.amountPaise, reference: ref, creditNoteId: note.id });
        }
        if (udhaar > 0) paymentRows.push({ method: 'udhaar', amount: udhaar, reference: '', creditNoteId: null });

        // An offline bill is dated when it was sold (never in the future), and numbered when it arrives.
        const syncedAt = new Date();
        let soldAt = offline ? new Date(offline.soldAt) : syncedAt;
        // A bill dated an earlier day (entered next morning, say) is filed under that day.
        if (body.billDate && body.billDate !== istDate(soldAt)) soldAt = billDateInstant(body.billDate, syncedAt);
        const now = soldAt.getTime() > syncedAt.getTime() ? syncedAt : soldAt;
        const fy = financialYear(now);
        let seq: number;
        if (body.billNo && !offline) {
          // Typed bill no.: refuse one already used, and move the counter past it so the next
          // automatic number never collides with it.
          const taken = await tx.query('SELECT 1 FROM bills WHERE store_id = $1 AND invoice_no = $2', [storeId, `${store.code}/${fy}/${body.billNo}`]);
          if (taken.rowCount) throw conflict(`Bill no. ${body.billNo} is already used. Pick another number.`);
          await tx.query(
            `INSERT INTO doc_counters(store_id, doc_type, fy, last_no) VALUES ($1, 'invoice', $2, $3)
             ON CONFLICT (store_id, doc_type, fy) DO UPDATE SET last_no = GREATEST(doc_counters.last_no, $3)`,
            [storeId, fy, body.billNo],
          );
          seq = body.billNo;
        } else {
          seq = await nextDocNumber(tx, storeId, 'invoice', fy);
        }
        const invoiceNo = `${store.code}/${fy}/${seq}`;

        const b = await tx.query<{ id: string }>(
          `INSERT INTO bills(org_id, store_id, invoice_no, customer_id, cashier_id, gross_paise, discount_paise, taxable_paise,
                             cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise, is_tax_invoice, idempotency_key, created_at,
                             buyer_gstin, buyer_name, place_of_supply, tax_mode, sold_offline, device_ref, synced_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23) RETURNING id`,
          [
            user.orgId, storeId, invoiceNo, customerId, user.id, totals.gross, totals.discount, totals.taxable,
            totals.cgst, totals.sgst, totals.igst, totals.roundOff, totals.total, registered, body.idempotencyKey, now,
            body.buyer?.gstin ?? null, body.buyer?.name ?? '', placeOfSupply, taxMode, !!offline, offline?.deviceRef ?? '', offline ? syncedAt : null,
          ],
        );
        const id = b.rows[0]!.id;

        for (let i = 0; i < body.lines.length; i++) {
          const l = body.lines[i]!;
          const v = byId.get(l.variantId)!;
          const t = totals.lines[i]!;
          const label = [v.size, v.colour].filter(Boolean).join(' / ');
          await tx.query(
            `INSERT INTO bill_lines(bill_id, line_no, variant_id, product_name, variant_label, hsn, qty, unit_price_paise, gross_paise,
                                    discount_paise, net_paise, gst_rate_bp, taxable_paise, cgst_paise, sgst_paise, igst_paise, unit, discount_bp, tax_mode, cost_paise)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
            [
              id, i + 1, l.variantId, v.name, label, v.hsn, l.qty, offline ? l.ratePaise! : v.price_paise, t.gross, t.discount, t.net, t.rateBp, t.taxable, t.cgst, t.sgst, t.igst,
              v.unit, l.discountBp, taxMode, v.cost_paise ?? 0,
            ],
          );
        }

        for (const p of paymentRows) {
          await tx.query('INSERT INTO bill_payments(bill_id, method, amount_paise, reference, credit_note_id) VALUES ($1, $2, $3, $4, $5)', [
            id, p.method, p.amount, p.reference, p.creditNoteId,
          ]);
        }
        for (const [noteId, amount] of used) {
          await tx.query('UPDATE credit_notes SET balance_paise = balance_paise - $2 WHERE id = $1', [noteId, amount]);
        }
        if (udhaar > 0) {
          await changeKhata(tx, { orgId: user.orgId, customerId: customerId!, storeId, kind: 'sale', amountPaise: udhaar, billId: id, userId: user.id, note: invoiceNo });
        }
        // Remember a B2B buyer's GSTIN on their customer record for next time.
        if (body.buyer && customerId) {
          await tx.query('UPDATE customers SET gstin = $2, business_name = $3 WHERE id = $1', [customerId, body.buyer.gstin, body.buyer.name]);
        }

        // Take stock out, one row per item, in a fixed order (no deadlocks between tills).
        // The goods of an offline bill have already left the shop, so stock may go below zero.
        const allowNegative = offline ? true : await orgAllowsNegative(tx, user.orgId);
        const perVariant = new Map<string, number>();
        for (const l of body.lines) perVariant.set(l.variantId, (perVariant.get(l.variantId) ?? 0) + l.qty);
        for (const [variantId, q] of [...perVariant.entries()].sort(([a], [b2]) => a.localeCompare(b2))) {
          try {
            await changeStock(tx, { orgId: user.orgId, storeId, variantId, delta: -q, kind: 'sale', refId: id, userId: user.id }, allowNegative);
          } catch (err) {
            if (err instanceof AppError && err.code === 'insufficient_stock') {
              const v = byId.get(variantId)!;
              const label = [v.name, v.size, v.colour].filter(Boolean).join(' ');
              throw new AppError(409, 'insufficient_stock', `Not enough stock of ${label}: only ${Math.max(0, (err.details as { available: number }).available)} left.`, err.details);
            }
            throw err;
          }
        }
        return id;
      });
    } catch (err) {
      // Two identical requests raced: the loser returns the winner's bill.
      if ((err as { code?: string; constraint?: string }).code === '23505' && String((err as { constraint?: string }).constraint).includes('idempotency')) {
        const again = await app.db.query('SELECT id FROM bills WHERE org_id = $1 AND idempotency_key = $2', [user.orgId, body.idempotencyKey]);
        if (again.rows[0]) return reply.status(200).send({ bill: await getBill(app.db, user, again.rows[0].id), duplicate: true });
      }
      // Two tills typed the same bill no. at the same moment.
      if ((err as { code?: string; constraint?: string }).code === '23505' && String((err as { constraint?: string }).constraint).includes('invoice_no')) {
        throw conflict(body.billNo ? `Bill no. ${body.billNo} was just used on another counter. Pick another number.` : 'Two bills got the same number. Please save again.');
      }
      throw err;
    }
    return reply.status(201).send({ bill: await getBill(app.db, user, billId) });
  });

  // The number the next bill will get (shown, and editable, on the billing screen).
  app.get('/bills/next-no', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ storeId: uuid.optional() }), req.query);
    const storeId = await resolveStore(app.db, user, q.storeId);
    const fy = financialYear(new Date());
    const { rows } = await app.db.query<{ code: string; last_no: number | null }>(
      `SELECT s.code, (SELECT last_no FROM doc_counters d WHERE d.store_id = s.id AND d.doc_type = 'invoice' AND d.fy = $2) AS last_no
         FROM stores s WHERE s.id = $1`,
      [storeId, fy],
    );
    const r = rows[0]!;
    return { prefix: `${r.code}/${fy}/`, next: (r.last_no ?? 0) + 1 };
  });

  // Owner sets where bill numbers continue from (e.g. carrying on from an old billing book).
  app.patch('/bills/next-no', async (req) => {
    const user = requireRole(req, 'owner');
    const body = parse(z.object({ storeId: uuid.optional(), next: z.number().int().min(1, 'Next bill no. must be 1 or more').max(9_999_999) }), req.body);
    const storeId = await resolveStore(app.db, user, body.storeId);
    const fy = financialYear(new Date());
    const used = await app.db.query<{ n: number | null }>(
      `SELECT max(NULLIF(split_part(invoice_no, '/', 3), '')::bigint)::int AS n FROM bills WHERE store_id = $1 AND invoice_no LIKE '%/' || $2 || '/%'
          AND split_part(invoice_no, '/', 3) ~ '^[0-9]+$'`,
      [storeId, fy],
    );
    const highest = used.rows[0]?.n ?? 0;
    if (body.next <= highest) throw badRequest(`Bill no. ${highest} is already used this year. The next number must be ${highest + 1} or more.`);
    await app.db.query(
      `INSERT INTO doc_counters(store_id, doc_type, fy, last_no) VALUES ($1, 'invoice', $2, $3)
       ON CONFLICT (store_id, doc_type, fy) DO UPDATE SET last_no = $3`,
      [storeId, fy, body.next - 1],
    );
    return { next: body.next };
  });

  app.get('/bills', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ storeId: uuid.optional(), from: day.optional(), to: day.optional(), q: z.string().trim().max(60).default(''), page, pageSize }), req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    let range: { start: Date; end: Date } | null = null;
    if (q.from || q.to) {
      try {
        range = istRange(q.from ?? q.to!, q.to ?? q.from!);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
    }
    const search = q.q.toUpperCase();
    const nameLike = `%${q.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    // Sales register: one row per bill with qty, net, GST and how it was paid; totals for the whole filter.
    const where = `b.org_id = $1 AND ($2::uuid IS NULL OR b.store_id = $2)
          AND ($3::timestamptz IS NULL OR b.created_at >= $3) AND ($4::timestamptz IS NULL OR b.created_at < $4)
          AND ($5 = '' OR b.invoice_no LIKE '%' || $5 || '%' OR c.mobile LIKE '%' || $5 || '%' OR c.name ILIKE $6)`;
    const args = [user.orgId, storeId, range?.start ?? null, range?.end ?? null, search, nameLike];
    const [list, sums] = await Promise.all([
      app.db.query(
        `SELECT b.id, b.invoice_no AS "invoiceNo", b.store_id AS "storeId", s.code AS "storeCode", b.total_paise AS "totalPaise", b.sold_offline AS "soldOffline",
                b.created_at AS "createdAt", c.mobile AS "customerMobile", c.name AS "customerName", u.name AS "cashierName",
                b.taxable_paise AS "taxablePaise", (b.cgst_paise + b.sgst_paise + b.igst_paise) AS "gstPaise",
                (b.taxable_paise + b.cgst_paise + b.sgst_paise + b.igst_paise) AS "netPaise",
                COALESCE((SELECT sum(qty) FROM bill_lines bl WHERE bl.bill_id = b.id AND bl.unit = 'pc'), 0)::int AS "qtyPcs",
                COALESCE((SELECT sum(qty) FROM bill_lines bl WHERE bl.bill_id = b.id AND bl.unit = 'm'), 0)::int AS "qtyCm",
                COALESCE((SELECT array_agg(DISTINCT bp.method ORDER BY bp.method) FROM bill_payments bp WHERE bp.bill_id = b.id), '{}') AS "payModes",
                EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.bill_id = b.id) AS "hasReturns",
                count(*) OVER() AS total
           FROM bills b JOIN stores s ON s.id = b.store_id LEFT JOIN customers c ON c.id = b.customer_id JOIN users u ON u.id = b.cashier_id
          WHERE ${where}
          ORDER BY b.created_at DESC LIMIT $7 OFFSET $8`,
        [...args, q.pageSize, (q.page - 1) * q.pageSize],
      ),
      app.db.query(
        `SELECT COALESCE(sum(b.total_paise), 0) AS "totalPaise", COALESCE(sum(b.cgst_paise + b.sgst_paise + b.igst_paise), 0) AS "gstPaise",
                COALESCE(sum(b.taxable_paise + b.cgst_paise + b.sgst_paise + b.igst_paise), 0) AS "netPaise",
                COALESCE((SELECT sum(bl.qty) FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id LEFT JOIN customers c ON c.id = b.customer_id WHERE ${where} AND bl.unit = 'pc'), 0)::int AS "qtyPcs",
                COALESCE((SELECT sum(bl.qty) FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id LEFT JOIN customers c ON c.id = b.customer_id WHERE ${where} AND bl.unit = 'm'), 0)::int AS "qtyCm"
           FROM bills b LEFT JOIN customers c ON c.id = b.customer_id WHERE ${where}`,
        args,
      ),
    ]);
    const s = sums.rows[0]!;
    return {
      total: list.rows[0]?.total ?? 0,
      totals: { totalPaise: Number(s.totalPaise), gstPaise: Number(s.gstPaise), netPaise: Number(s.netPaise), qtyPcs: s.qtyPcs, qtyCm: s.qtyCm },
      bills: list.rows.map(({ total: _t, ...r }) => r),
    };
  });

  app.get('/bills/:id', async (req) => {
    const user = requireUser(req);
    const { id } = parse(z.object({ id: uuid }), req.params);
    return { bill: await getBill(app.db, user, id) };
  });

  // Return items from a bill: issues a GST credit note, puts stock back, refunds or gives store credit.
  app.post('/bills/:id/returns', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(returnSchema, req.body);

    const dup = await app.db.query('SELECT id FROM credit_notes WHERE org_id = $1 AND idempotency_key = $2', [user.orgId, body.idempotencyKey]);
    if (dup.rows[0]) return reply.status(200).send({ bill: await getBill(app.db, user, id), duplicate: true });

    try {
      await withTx(app.db, async (tx) => {
        const bres = await tx.query(
          `SELECT b.id, b.store_id, b.customer_id, b.igst_paise, b.buyer_gstin, b.place_of_supply, s.code, COALESCE(left(s.gstin, 2), s.state_code) AS store_state
             FROM bills b JOIN stores s ON s.id = b.store_id
            WHERE b.id = $1 AND b.org_id = $2 AND ($3::uuid IS NULL OR b.store_id = $3) FOR UPDATE OF b`,
          [id, user.orgId, storeScope(user)],
        );
        const bill = bres.rows[0];
        if (!bill) throw notFound('Bill');

        const requested = new Map<string, number>();
        for (const l of body.lines) requested.set(l.billLineId, (requested.get(l.billLineId) ?? 0) + l.qty);

        const lres = await tx.query(
          `SELECT id, variant_id, qty, returned_qty, net_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, gst_rate_bp, product_name
             FROM bill_lines WHERE bill_id = $1 AND id = ANY($2) ORDER BY id FOR UPDATE`,
          [id, [...requested.keys()]],
        );
        if (lres.rows.length !== requested.size) throw notFound('One of the bill items');

        // Credit notes follow the original bill: IGST if it was an inter-state sale.
        const interState = !!bill.buyer_gstin && !!bill.store_state && bill.place_of_supply !== bill.store_state;
        const out: { line: (typeof lres.rows)[number]; q: number; net: number; taxable: number; cgst: number; sgst: number; igst: number }[] = [];
        for (const line of lres.rows) {
          const q = requested.get(line.id)!;
          const remaining = line.qty - line.returned_qty;
          if (q > remaining) throw conflict(`Only ${remaining} of "${line.product_name}" can still be returned.`);
          if (q === remaining) {
            // Last pieces of this line: refund exactly what is left, so totals always reconcile to the paisa.
            const prev = await tx.query(
              `SELECT COALESCE(sum(net_paise),0) AS net, COALESCE(sum(taxable_paise),0) AS taxable,
                      COALESCE(sum(cgst_paise),0) AS cgst, COALESCE(sum(sgst_paise),0) AS sgst, COALESCE(sum(igst_paise),0) AS igst
                 FROM credit_note_lines WHERE bill_line_id = $1`,
              [line.id],
            );
            const p = prev.rows[0]!;
            out.push({
              line, q, net: line.net_paise - p.net, taxable: line.taxable_paise - p.taxable,
              cgst: line.cgst_paise - p.cgst, sgst: line.sgst_paise - p.sgst, igst: line.igst_paise - p.igst,
            });
          } else {
            const net = Math.round((line.net_paise * q) / line.qty);
            out.push({ line, q, net, ...splitInclusive(net, line.gst_rate_bp, interState) });
          }
        }

        const netTotal = out.reduce((a, o) => a + o.net, 0);
        const { total, roundOff } = roundToRupee(netTotal);
        const fy = financialYear(new Date());
        const seq = await nextDocNumber(tx, bill.store_id, 'credit_note', fy);
        const noteNo = `${bill.code}/CN${fy}/${seq}`;
        if (body.refundMethod === 'khata' && !bill.customer_id) throw badRequest('This bill has no customer, so the return cannot go against a khata.');
        const cn = await tx.query<{ id: string }>(
          `INSERT INTO credit_notes(org_id, store_id, note_no, bill_id, customer_id, taxable_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
                                    total_paise, refund_method, balance_paise, reason, idempotency_key, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
          [
            user.orgId, bill.store_id, noteNo, id, bill.customer_id,
            out.reduce((a, o) => a + o.taxable, 0), out.reduce((a, o) => a + o.cgst, 0), out.reduce((a, o) => a + o.sgst, 0),
            out.reduce((a, o) => a + o.igst, 0), roundOff, total, body.refundMethod, body.refundMethod === 'store_credit' ? total : 0,
            body.reason, body.idempotencyKey, user.id,
          ],
        );
        const cnId = cn.rows[0]!.id;
        if (body.refundMethod === 'khata' && total > 0) {
          await changeKhata(tx, { orgId: user.orgId, customerId: bill.customer_id, storeId: bill.store_id, kind: 'return', amountPaise: -total, creditNoteId: cnId, userId: user.id, note: noteNo });
        }
        for (const o of out) {
          await tx.query(
            `INSERT INTO credit_note_lines(credit_note_id, bill_line_id, variant_id, qty, gst_rate_bp, net_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [cnId, o.line.id, o.line.variant_id, o.q, o.line.gst_rate_bp, o.net, o.taxable, o.cgst, o.sgst, o.igst],
          );
          await tx.query('UPDATE bill_lines SET returned_qty = returned_qty + $2 WHERE id = $1', [o.line.id, o.q]);
        }
        const perVariant = new Map<string, number>();
        for (const o of out) perVariant.set(o.line.variant_id, (perVariant.get(o.line.variant_id) ?? 0) + o.q);
        for (const [variantId, q] of [...perVariant.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          await changeStock(tx, { orgId: user.orgId, storeId: bill.store_id, variantId, delta: q, kind: 'return', refId: cnId, userId: user.id }, true);
        }
      });
    } catch (err) {
      if ((err as { code?: string; constraint?: string }).code === '23505' && String((err as { constraint?: string }).constraint).includes('idempotency')) {
        return reply.status(200).send({ bill: await getBill(app.db, user, id), duplicate: true });
      }
      throw err;
    }
    return reply.status(201).send({ bill: await getBill(app.db, user, id) });
  });

  app.get('/credit-notes', async (req) => {
    const user = requireUser(req);
    const q = parse(z.object({ noteNo: z.string().trim().min(3).max(30) }), req.query);
    const { rows } = await app.db.query(
      `SELECT cn.id, cn.note_no AS "noteNo", cn.total_paise AS "totalPaise", cn.balance_paise AS "balancePaise",
              cn.refund_method AS "refundMethod", cn.created_at AS "createdAt", b.invoice_no AS "invoiceNo"
         FROM credit_notes cn JOIN bills b ON b.id = cn.bill_id WHERE cn.org_id = $1 AND cn.note_no = $2`,
      [user.orgId, q.noteNo.toUpperCase()],
    );
    if (!rows[0]) throw notFound('Credit note');
    return { creditNote: rows[0] };
  });
}
