import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx } from '../db.js';
import { assertStoreInOrg, hashPassword, requireRole } from '../auth.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { mobile, name, parse, password, uuid } from '../validate.js';

const userCols = `id, name, mobile, role, store_id AS "storeId", active, created_at AS "createdAt"`;

export async function userRoutes(app: FastifyInstance): Promise<void> {
  app.get('/users', async (req) => {
    const user = requireRole(req, 'owner');
    const { rows } = await app.db.query(`SELECT ${userCols} FROM users WHERE org_id = $1 ORDER BY created_at`, [user.orgId]);
    return { users: rows };
  });

  app.post('/users', async (req, reply) => {
    const owner = requireRole(req, 'owner');
    const body = parse(
      z.object({ name, mobile, password, role: z.enum(['owner', 'manager', 'cashier']), storeId: uuid.optional() }),
      req.body,
    );
    if (body.role !== 'owner' && !body.storeId) throw badRequest('storeId: Pick the store this person works at');
    if (body.storeId) await assertStoreInOrg(app.db, owner.orgId, body.storeId);
    const exists = await app.db.query('SELECT 1 FROM users WHERE mobile = $1', [body.mobile]);
    if (exists.rowCount) throw conflict('This mobile number already has an account.');
    const hash = await hashPassword(body.password);
    const { rows } = await app.db.query(
      `INSERT INTO users(org_id, name, mobile, password_hash, role, store_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${userCols}`,
      [owner.orgId, body.name, body.mobile, hash, body.role, body.role === 'owner' ? null : body.storeId],
    );
    return reply.status(201).send({ user: rows[0] });
  });

  app.patch('/users/:id', async (req) => {
    const owner = requireRole(req, 'owner');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        name: name.optional(),
        role: z.enum(['owner', 'manager', 'cashier']).optional(),
        storeId: uuid.nullable().optional(),
        active: z.boolean().optional(),
        password: password.optional(),
      }),
      req.body,
    );
    if (id === owner.id && (body.active === false || (body.role && body.role !== 'owner'))) {
      throw badRequest('You cannot switch off or demote your own account.');
    }
    if (body.storeId) await assertStoreInOrg(app.db, owner.orgId, body.storeId);
    const hash = body.password ? await hashPassword(body.password) : null;
    return withTx(app.db, async (tx) => {
      const cur = await tx.query('SELECT role, store_id FROM users WHERE id = $1 AND org_id = $2 FOR UPDATE', [id, owner.orgId]);
      if (!cur.rows[0]) throw notFound('User');
      const role = body.role ?? cur.rows[0].role;
      const storeId = role === 'owner' ? null : body.storeId !== undefined ? body.storeId : cur.rows[0].store_id;
      if (role !== 'owner' && !storeId) throw badRequest('storeId: Pick the store this person works at');
      const { rows } = await tx.query(
        `UPDATE users SET name = COALESCE($3, name), role = $4, store_id = $5, active = COALESCE($6, active),
           password_hash = COALESCE($7, password_hash)
         WHERE id = $1 AND org_id = $2 RETURNING ${userCols}`,
        [id, owner.orgId, body.name ?? null, role, storeId, body.active ?? null, hash],
      );
      // Any change to access logs the person out everywhere, so it applies at once.
      if (body.active === false || body.role || body.storeId !== undefined || hash) {
        await tx.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      }
      return { user: rows[0] };
    });
  });
}
