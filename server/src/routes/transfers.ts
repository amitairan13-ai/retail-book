import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { assertStoreInOrg, requireRole, type SessionUser } from '../auth.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { assertVariantsInOrg, changeStock, orgAllowsNegative } from '../stock.js';
import { optionalText, page, pageSize, parse, qty, uuid } from '../validate.js';

// Stock moves between stores in two steps: sent (leaves the source at once, "in transit")
// then received at the destination. A transfer still in transit can be cancelled.

function canSend(user: SessionUser, fromStoreId: string) {
  return user.role === 'owner' || user.storeId === fromStoreId;
}

export async function transferRoutes(app: FastifyInstance): Promise<void> {
  app.post('/transfers', async (req, reply) => {
    const user = requireRole(req, 'owner', 'manager');
    const body = parse(
      z.object({
        fromStoreId: uuid.optional(),
        toStoreId: uuid,
        note: optionalText(300),
        lines: z.array(z.object({ variantId: uuid, qty })).min(1, 'Add at least one item').max(500),
      }),
      req.body,
    );
    const fromStoreId = body.fromStoreId ?? user.storeId;
    if (!fromStoreId) throw badRequest('fromStoreId: Pick the store sending the stock');
    if (!canSend(user, fromStoreId)) throw forbidden('You can only send stock from your own store.');
    if (fromStoreId === body.toStoreId) throw badRequest('Pick a different store to send to.');
    await assertStoreInOrg(app.db, user.orgId, fromStoreId);
    await assertStoreInOrg(app.db, user.orgId, body.toStoreId);
    // Merge duplicate lines for the same item.
    const merged = new Map<string, number>();
    for (const l of body.lines) merged.set(l.variantId, (merged.get(l.variantId) ?? 0) + l.qty);
    const lines = [...merged.entries()].sort(([a], [b]) => a.localeCompare(b));

    const transfer = await withTx(app.db, async (tx) => {
      await assertVariantsInOrg(tx, user.orgId, [...merged.keys()]);
      const allowNegative = await orgAllowsNegative(tx, user.orgId);
      const { rows } = await tx.query(
        `INSERT INTO transfers(org_id, from_store_id, to_store_id, note, created_by) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, status, created_at AS "createdAt"`,
        [user.orgId, fromStoreId, body.toStoreId, body.note, user.id],
      );
      const t = rows[0]!;
      for (const [variantId, q] of lines) {
        await tx.query('INSERT INTO transfer_lines(transfer_id, variant_id, qty) VALUES ($1, $2, $3)', [t.id, variantId, q]);
        await changeStock(tx, { orgId: user.orgId, storeId: fromStoreId, variantId, delta: -q, kind: 'transfer_out', refId: t.id, userId: user.id }, allowNegative);
      }
      return t;
    });
    return reply.status(201).send({ transfer });
  });

  async function closeTransfer(user: SessionUser, id: string, action: 'receive' | 'cancel') {
    return withTx(app.db, async (tx) => {
      const { rows } = await tx.query(
        `SELECT id, from_store_id, to_store_id, status FROM transfers WHERE id = $1 AND org_id = $2 FOR UPDATE`,
        [id, user.orgId],
      );
      const t = rows[0];
      if (!t) throw notFound('Transfer');
      if (t.status !== 'in_transit') throw conflict(`This transfer is already ${t.status}.`);
      const storeId = action === 'receive' ? t.to_store_id : t.from_store_id;
      if (user.role !== 'owner' && user.storeId !== storeId) {
        throw forbidden(action === 'receive' ? 'Only the receiving store can receive this.' : 'Only the sending store can cancel this.');
      }
      const lines = await tx.query<{ variant_id: string; qty: number }>(
        'SELECT variant_id, qty FROM transfer_lines WHERE transfer_id = $1 ORDER BY variant_id',
        [id],
      );
      for (const l of lines.rows) {
        await changeStock(
          tx,
          { orgId: user.orgId, storeId, variantId: l.variant_id, delta: l.qty, kind: action === 'receive' ? 'transfer_in' : 'transfer_cancel', refId: id, userId: user.id },
          true,
        );
      }
      await tx.query(`UPDATE transfers SET status = $2, closed_by = $3, closed_at = now() WHERE id = $1`, [
        id,
        action === 'receive' ? 'received' : 'cancelled',
        user.id,
      ]);
      return { id, status: action === 'receive' ? 'received' : 'cancelled' };
    });
  }

  app.post('/transfers/:id/receive', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    return { transfer: await closeTransfer(user, id, 'receive') };
  });

  app.post('/transfers/:id/cancel', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    return { transfer: await closeTransfer(user, id, 'cancel') };
  });

  app.get('/transfers', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const q = parse(z.object({ status: z.enum(['in_transit', 'received', 'cancelled']).optional(), page, pageSize }), req.query);
    const mine = user.role === 'owner' ? null : user.storeId;
    const { rows } = await app.db.query(
      `SELECT t.id, t.status, t.note, t.created_at AS "createdAt", t.closed_at AS "closedAt",
              t.from_store_id AS "fromStoreId", fs.code AS "fromStoreCode", fs.name AS "fromStoreName",
              t.to_store_id AS "toStoreId", ts.code AS "toStoreCode", ts.name AS "toStoreName",
              u.name AS "createdBy",
              (SELECT sum(qty)::int FROM transfer_lines tl WHERE tl.transfer_id = t.id) AS "totalQty",
              count(*) OVER() AS total
         FROM transfers t JOIN stores fs ON fs.id = t.from_store_id JOIN stores ts ON ts.id = t.to_store_id JOIN users u ON u.id = t.created_by
        WHERE t.org_id = $1 AND ($2::uuid IS NULL OR t.from_store_id = $2 OR t.to_store_id = $2) AND ($3::text IS NULL OR t.status = $3)
        ORDER BY t.created_at DESC LIMIT $4 OFFSET $5`,
      [user.orgId, mine, q.status ?? null, q.pageSize, (q.page - 1) * q.pageSize],
    );
    return { total: rows[0]?.total ?? 0, transfers: rows.map(({ total: _t, ...r }) => r) };
  });

  app.get('/transfers/:id', async (req) => {
    const user = requireRole(req, 'owner', 'manager');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const mine = user.role === 'owner' ? null : user.storeId;
    const { rows } = await app.db.query(
      `SELECT t.id, t.status, t.note, t.from_store_id AS "fromStoreId", t.to_store_id AS "toStoreId", t.created_at AS "createdAt"
         FROM transfers t WHERE t.id = $1 AND t.org_id = $2 AND ($3::uuid IS NULL OR t.from_store_id = $3 OR t.to_store_id = $3)`,
      [id, user.orgId, mine],
    );
    if (!rows[0]) throw notFound('Transfer');
    const lines = await app.db.query(
      `SELECT tl.variant_id AS "variantId", p.name AS "productName", v.size, v.colour, v.sku, tl.qty
         FROM transfer_lines tl JOIN variants v ON v.id = tl.variant_id JOIN products p ON p.id = v.product_id
        WHERE tl.transfer_id = $1 ORDER BY p.name`,
      [id],
    );
    return { transfer: { ...rows[0], lines: lines.rows } };
  });
}
