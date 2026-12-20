import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole, requireUser } from '../auth.js';
import { notFound } from '../errors.js';
import { gstin, name, optionalText, parse, storeCode, uuid } from '../validate.js';

const storeBody = z.object({
  code: storeCode,
  name,
  address: optionalText(300),
  phone: optionalText(20),
  gstin: gstin.nullable().optional().or(z.literal('').transform(() => null)),
});

const storeCols = `id, code, name, address, phone, gstin, state_code AS "stateCode", active`;

export async function storeRoutes(app: FastifyInstance): Promise<void> {
  app.get('/stores', async (req) => {
    const user = requireUser(req);
    const { rows } = await app.db.query(`SELECT ${storeCols} FROM stores WHERE org_id = $1 ORDER BY created_at`, [user.orgId]);
    return { stores: rows };
  });

  app.post('/stores', async (req, reply) => {
    const user = requireRole(req, 'owner');
    const body = parse(storeBody, req.body);
    const { rows } = await app.db.query(
      `INSERT INTO stores(org_id, code, name, address, phone, gstin, state_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${storeCols}`,
      [user.orgId, body.code, body.name, body.address, body.phone, body.gstin ?? null, body.gstin ? body.gstin.slice(0, 2) : null],
    );
    return reply.status(201).send({ store: rows[0] });
  });

  app.patch('/stores/:id', async (req) => {
    const user = requireRole(req, 'owner');
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(storeBody.omit({ code: true }).partial().extend({ active: z.boolean().optional() }), req.body);
    const { rows } = await app.db.query(
      `UPDATE stores SET
         name = COALESCE($3, name), address = COALESCE($4, address), phone = COALESCE($5, phone),
         gstin = CASE WHEN $6::boolean THEN $7 ELSE gstin END,
         state_code = CASE WHEN $6::boolean THEN left($7, 2) ELSE state_code END,
         active = COALESCE($8, active)
       WHERE id = $1 AND org_id = $2 RETURNING ${storeCols}`,
      [id, user.orgId, body.name ?? null, body.address ?? null, body.phone ?? null, body.gstin !== undefined, body.gstin ?? null, body.active ?? null],
    );
    if (!rows[0]) throw notFound('Store');
    return { store: rows[0] };
  });

  app.patch('/org', async (req) => {
    const user = requireRole(req, 'owner');
    const body = parse(
      z.object({ name: name.optional(), allowNegativeStock: z.boolean().optional(), billTerms: z.string().trim().max(600, 'Keep the terms under 600 characters').optional(),
        taxMode: z.enum(['incl', 'excl']).optional(),
        billHeader: z.string().trim().max(80, 'Keep the top line under 80 characters').optional(),
        pan: z
          .string()
          .trim()
          .toUpperCase()
          .refine((v) => v === '' || /^[A-Z]{5}\d{4}[A-Z]$/.test(v), 'PAN must be 10 characters, like ABCDE1234F')
          .optional(),
        bankDetails: z.string().trim().max(200, 'Keep bank details under 200 characters').optional(),
      }),
      req.body,
    );
    const { rows } = await app.db.query(
      `UPDATE orgs SET name = COALESCE($2, name), allow_negative_stock = COALESCE($3, allow_negative_stock), bill_terms = COALESCE($4, bill_terms),
              tax_mode = COALESCE($5, tax_mode), bill_header = COALESCE($6, bill_header), pan = COALESCE($7, pan), bank_details = COALESCE($8, bank_details)
       WHERE id = $1 RETURNING id, name, allow_negative_stock AS "allowNegativeStock", bill_terms AS "billTerms", tax_mode AS "taxMode",
                 bill_header AS "billHeader", pan, bank_details AS "bankDetails"`,
      [user.orgId, body.name ?? null, body.allowNegativeStock ?? null, body.billTerms ?? null, body.taxMode ?? null, body.billHeader ?? null, body.pan ?? null, body.bankDetails ?? null],
    );
    return { org: rows[0] };
  });
}
