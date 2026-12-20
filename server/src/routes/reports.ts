import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireRole, resolveStoreFilter } from '../auth.js';
import { badRequest } from '../errors.js';
import { istDate, istRange } from '../dates.js';
import { day, parse, uuid } from '../validate.js';

const rangeQuery = z.object({ from: day.optional(), to: day.optional(), storeId: uuid.optional() });

/** Defaults to today in IST. Caps ranges at 400 days to keep reports fast. */
function parseRange(q: { from?: string; to?: string }) {
  const today = istDate(new Date());
  const from = q.from ?? q.to ?? today;
  const to = q.to ?? q.from ?? today;
  let r;
  try {
    r = istRange(from, to);
  } catch (err) {
    throw badRequest((err as Error).message);
  }
  if (r.end.getTime() - r.start.getTime() > 400 * 24 * 3600 * 1000) throw badRequest('Pick a date range of up to 400 days.');
  return { from, to, ...r };
}

export async function reportRoutes(app: FastifyInstance): Promise<void> {
  async function scope(req: FastifyRequest) {
    const user = requireRole(req, 'owner', 'manager');
    const q = parse(rangeQuery, req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    return { user, storeId, range: parseRange(q) };
  }

  app.get('/reports/summary', async (req) => {
    const { user, storeId, range } = await scope(req);
    const args = [user.orgId, storeId, range.start, range.end];
    const [sales, returns, payments, daily, refunds, khata] = await Promise.all([
      app.db.query(
        `SELECT count(*)::int AS bills, COALESCE(sum(total_paise),0) AS total, COALESCE(sum(discount_paise),0) AS discount,
                COALESCE((SELECT sum(bl.qty) FROM bill_lines bl JOIN bills b2 ON b2.id = bl.bill_id
                   WHERE b2.org_id = $1 AND ($2::uuid IS NULL OR b2.store_id = $2) AND b2.created_at >= $3 AND b2.created_at < $4), 0)::int AS items
           FROM bills b WHERE b.org_id = $1 AND ($2::uuid IS NULL OR b.store_id = $2) AND b.created_at >= $3 AND b.created_at < $4`,
        args,
      ),
      app.db.query(
        `SELECT count(*)::int AS notes, COALESCE(sum(total_paise),0) AS total
           FROM credit_notes WHERE org_id = $1 AND ($2::uuid IS NULL OR store_id = $2) AND created_at >= $3 AND created_at < $4`,
        args,
      ),
      app.db.query(
        `SELECT bp.method, sum(bp.amount_paise) AS amount
           FROM bill_payments bp JOIN bills b ON b.id = bp.bill_id
          WHERE b.org_id = $1 AND ($2::uuid IS NULL OR b.store_id = $2) AND b.created_at >= $3 AND b.created_at < $4
          GROUP BY bp.method ORDER BY bp.method`,
        args,
      ),
      app.db.query(
        `SELECT d.day, COALESCE(s.total,0) AS sales, COALESCE(s.bills,0)::int AS bills, COALESCE(r.total,0) AS returns
           FROM (SELECT to_char(g, 'YYYY-MM-DD') AS day FROM generate_series($5::date, $6::date, interval '1 day') g) d
           LEFT JOIN (SELECT to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, sum(total_paise) AS total, count(*) AS bills
                        FROM bills WHERE org_id = $1 AND ($2::uuid IS NULL OR store_id = $2) AND created_at >= $3 AND created_at < $4 GROUP BY 1) s ON s.day = d.day
           LEFT JOIN (SELECT to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, sum(total_paise) AS total
                        FROM credit_notes WHERE org_id = $1 AND ($2::uuid IS NULL OR store_id = $2) AND created_at >= $3 AND created_at < $4 GROUP BY 1) r ON r.day = d.day
          ORDER BY d.day`,
        [...args, range.from, range.to],
      ),
      app.db.query(
        `SELECT refund_method AS method, sum(total_paise) AS amount
           FROM credit_notes WHERE org_id = $1 AND ($2::uuid IS NULL OR store_id = $2) AND created_at >= $3 AND created_at < $4
          GROUP BY 1 ORDER BY 1`,
        args,
      ),
      // Udhaar collected in this period (money in hand, by how it was paid) and total still owed today.
      app.db.query(
        `SELECT
           COALESCE((SELECT json_agg(x ORDER BY x.method) FROM (
              SELECT method, -sum(amount_paise) AS "amountPaise" FROM khata_entries
               WHERE org_id = $1 AND kind = 'payment' AND ($2::uuid IS NULL OR store_id = $2) AND created_at >= $3 AND created_at < $4
               GROUP BY method) x), '[]'::json) AS collected,
           (SELECT COALESCE(sum(khata_balance_paise), 0) FROM customers WHERE org_id = $1) AS outstanding`,
        args,
      ),
    ]);
    const s = sales.rows[0]!;
    const r = returns.rows[0]!;
    return {
      from: range.from,
      to: range.to,
      bills: s.bills,
      itemsSold: s.items,
      salesPaise: s.total,
      discountPaise: s.discount,
      returnsPaise: r.total,
      creditNotes: r.notes,
      netSalesPaise: s.total - r.total,
      averageBillPaise: s.bills ? Math.round(s.total / s.bills) : 0,
      payments: payments.rows.map((p) => ({ method: p.method, amountPaise: p.amount })),
      refunds: refunds.rows.map((p) => ({ method: p.method, amountPaise: p.amount })),
      khataCollected: (khata.rows[0]!.collected as { method: string; amountPaise: number }[]).map((k) => ({ method: k.method, amountPaise: Number(k.amountPaise) })),
      khataOutstandingPaise: khata.rows[0]!.outstanding,
      daily: daily.rows.map((d) => ({ day: d.day, salesPaise: d.sales, bills: d.bills, returnsPaise: d.returns, netPaise: d.sales - d.returns })),
    };
  });

  app.get('/reports/by-store', async (req) => {
    const user = requireRole(req, 'owner');
    const q = parse(rangeQuery, req.query);
    const range = parseRange(q);
    const { rows } = await app.db.query(
      `SELECT s.id AS "storeId", s.code, s.name,
              COALESCE(b.bills,0)::int AS bills, COALESCE(b.total,0) AS "salesPaise", COALESCE(r.total,0) AS "returnsPaise",
              COALESCE(b.total,0) - COALESCE(r.total,0) AS "netSalesPaise"
         FROM stores s
         LEFT JOIN (SELECT store_id, count(*) AS bills, sum(total_paise) AS total FROM bills
                     WHERE org_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY store_id) b ON b.store_id = s.id
         LEFT JOIN (SELECT store_id, sum(total_paise) AS total FROM credit_notes
                     WHERE org_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY store_id) r ON r.store_id = s.id
        WHERE s.org_id = $1
        ORDER BY "netSalesPaise" DESC, s.code`,
      [user.orgId, range.start, range.end],
    );
    return { from: range.from, to: range.to, stores: rows };
  });

  // GST summary for filing: outward supplies by rate and by HSN, with credit notes subtracted.
  app.get('/reports/gst', async (req) => {
    const { user, storeId, range } = await scope(req);
    const args = [user.orgId, storeId, range.start, range.end];
    const [byRate, byHsn, docs, b2b] = await Promise.all([
      app.db.query(
        `WITH x AS (
           SELECT bl.gst_rate_bp AS rate, bl.taxable_paise AS taxable, bl.cgst_paise AS cgst, bl.sgst_paise AS sgst, bl.igst_paise AS igst, 1 AS sign
             FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
            WHERE b.org_id = $1 AND ($2::uuid IS NULL OR b.store_id = $2) AND b.created_at >= $3 AND b.created_at < $4
           UNION ALL
           SELECT cl.gst_rate_bp, cl.taxable_paise, cl.cgst_paise, cl.sgst_paise, cl.igst_paise, -1
             FROM credit_note_lines cl JOIN credit_notes cn ON cn.id = cl.credit_note_id
            WHERE cn.org_id = $1 AND ($2::uuid IS NULL OR cn.store_id = $2) AND cn.created_at >= $3 AND cn.created_at < $4)
         SELECT rate AS "rateBp",
                sum(taxable) FILTER (WHERE sign = 1) AS "salesTaxablePaise",
                COALESCE(sum(taxable) FILTER (WHERE sign = -1), 0) AS "returnsTaxablePaise",
                sum(taxable * sign) AS "netTaxablePaise", sum(cgst * sign) AS "cgstPaise", sum(sgst * sign) AS "sgstPaise",
                sum(igst * sign) AS "igstPaise"
           FROM x GROUP BY rate ORDER BY rate`,
        args,
      ),
      app.db.query(
        `WITH x AS (
           SELECT bl.hsn, bl.gst_rate_bp AS rate, bl.qty, bl.net_paise AS net, bl.taxable_paise AS taxable, bl.cgst_paise AS cgst, bl.sgst_paise AS sgst,
                  bl.igst_paise AS igst
             FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
            WHERE b.org_id = $1 AND ($2::uuid IS NULL OR b.store_id = $2) AND b.created_at >= $3 AND b.created_at < $4
           UNION ALL
           SELECT bl.hsn, cl.gst_rate_bp, -cl.qty, -cl.net_paise, -cl.taxable_paise, -cl.cgst_paise, -cl.sgst_paise, -cl.igst_paise
             FROM credit_note_lines cl JOIN credit_notes cn ON cn.id = cl.credit_note_id JOIN bill_lines bl ON bl.id = cl.bill_line_id
            WHERE cn.org_id = $1 AND ($2::uuid IS NULL OR cn.store_id = $2) AND cn.created_at >= $3 AND cn.created_at < $4)
         SELECT hsn, rate AS "rateBp", sum(qty)::int AS qty, sum(net) AS "totalValuePaise", sum(taxable) AS "taxablePaise",
                sum(cgst) AS "cgstPaise", sum(sgst) AS "sgstPaise", sum(igst) AS "igstPaise"
           FROM x GROUP BY hsn, rate ORDER BY hsn, rate`,
        args,
      ),
      app.db.query(
        `SELECT 'invoice' AS kind, min(invoice_no) AS first, max(invoice_no) AS last, count(*)::int AS count
           FROM bills WHERE org_id = $1 AND ($2::uuid IS NULL OR store_id = $2) AND created_at >= $3 AND created_at < $4
         UNION ALL
         SELECT 'credit_note', min(note_no), max(note_no), count(*)::int
           FROM credit_notes WHERE org_id = $1 AND ($2::uuid IS NULL OR store_id = $2) AND created_at >= $3 AND created_at < $4`,
        args,
      ),
      // GSTR-1 B2B section: one row per invoice to a registered buyer, split by rate.
      app.db.query(
        `SELECT b.invoice_no AS "invoiceNo", b.created_at AS "createdAt", b.buyer_gstin AS "buyerGstin", b.buyer_name AS "buyerName",
                b.place_of_supply AS "placeOfSupply", b.total_paise AS "invoiceValuePaise", bl.gst_rate_bp AS "rateBp",
                sum(bl.taxable_paise) AS "taxablePaise", sum(bl.cgst_paise) AS "cgstPaise", sum(bl.sgst_paise) AS "sgstPaise", sum(bl.igst_paise) AS "igstPaise"
           FROM bills b JOIN bill_lines bl ON bl.bill_id = b.id
          WHERE b.org_id = $1 AND ($2::uuid IS NULL OR b.store_id = $2) AND b.created_at >= $3 AND b.created_at < $4 AND b.buyer_gstin IS NOT NULL
          GROUP BY b.id, bl.gst_rate_bp ORDER BY b.created_at, b.invoice_no, bl.gst_rate_bp`,
        args,
      ),
    ]);
    const totals = byRate.rows.reduce(
      (a, r) => ({
        taxablePaise: a.taxablePaise + r.netTaxablePaise,
        cgstPaise: a.cgstPaise + r.cgstPaise,
        sgstPaise: a.sgstPaise + r.sgstPaise,
        igstPaise: a.igstPaise + r.igstPaise,
      }),
      { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 },
    );
    return { from: range.from, to: range.to, byRate: byRate.rows, byHsn: byHsn.rows, documents: docs.rows, b2b: b2b.rows, totals };
  });

  app.get('/reports/top-products', async (req) => {
    const { user, storeId, range } = await scope(req);
    const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }), { limit: (req.query as { limit?: string }).limit });
    const { rows } = await app.db.query(
      `SELECT v.id AS "variantId", p.name AS "productName", v.size, v.colour, v.sku,
              sum(bl.qty - bl.returned_qty)::int AS "qtySold",
              sum(bl.net_paise - CASE WHEN bl.returned_qty = 0 THEN 0 ELSE
                   COALESCE((SELECT sum(cl.net_paise) FROM credit_note_lines cl WHERE cl.bill_line_id = bl.id), 0) END) AS "revenuePaise"
         FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id JOIN variants v ON v.id = bl.variant_id JOIN products p ON p.id = v.product_id
        WHERE b.org_id = $1 AND ($2::uuid IS NULL OR b.store_id = $2) AND b.created_at >= $3 AND b.created_at < $4
        GROUP BY v.id, p.name, v.size, v.colour, v.sku
        HAVING sum(bl.qty - bl.returned_qty) > 0
        ORDER BY "qtySold" DESC, "revenuePaise" DESC LIMIT $5`,
      [user.orgId, storeId, range.start, range.end, limit],
    );
    return { from: range.from, to: range.to, products: rows };
  });

  // Items sitting in stock that have not sold for N days: candidates for discount or transfer.
  app.get('/reports/slow-stock', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const q = parse(z.object({ storeId: uuid.optional(), days: z.coerce.number().int().min(7).max(365).default(60) }), req.query);
    const storeId = await resolveStoreFilter(app.db, user, q.storeId);
    const { rows } = await app.db.query(
      `SELECT v.id AS "variantId", p.name AS "productName", v.size, v.colour, v.sku, sum(sl.qty)::int AS qty,
              (sum(sl.qty) * v.cost_paise) AS "stockValueAtCostPaise",
              (SELECT max(b.created_at) FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
                WHERE bl.variant_id = v.id AND ($2::uuid IS NULL OR b.store_id = $2)) AS "lastSoldAt"
         FROM stock_levels sl JOIN variants v ON v.id = sl.variant_id JOIN products p ON p.id = v.product_id
        WHERE sl.org_id = $1 AND ($2::uuid IS NULL OR sl.store_id = $2) AND sl.qty > 0 AND v.active
        GROUP BY v.id, p.name
       HAVING (SELECT min(m.created_at) FROM stock_movements m
                WHERE m.variant_id = v.id AND ($2::uuid IS NULL OR m.store_id = $2) AND m.qty_change > 0) < now() - make_interval(days => $3)
          AND NOT EXISTS (SELECT 1 FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
                           WHERE bl.variant_id = v.id AND ($2::uuid IS NULL OR b.store_id = $2)
                             AND b.created_at >= now() - make_interval(days => $3))
        ORDER BY "stockValueAtCostPaise" DESC, qty DESC LIMIT 200`,
      [user.orgId, storeId, q.days],
    );
    return { days: q.days, items: rows };
  });
}
