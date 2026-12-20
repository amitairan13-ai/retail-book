import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { requireRole } from '../auth.js';

// Owner's full backup: every record of their business as one JSON file, downloaded to their own
// computer. Read-only: it never changes anything. Passwords and login sessions are never included.
// All tables are read from one consistent snapshot, streamed in batches so a big shop never runs
// the server out of memory.

const own = (t: string) => `SELECT to_jsonb(x) AS r FROM ${t} x WHERE x.org_id = $1`;
const TABLES: [string, string][] = [
  ['org', `SELECT jsonb_build_object('id', id, 'name', name, 'plan', plan, 'status', status, 'allowNegativeStock', allow_negative_stock,
                  'billTerms', bill_terms, 'taxMode', tax_mode, 'billHeader', bill_header, 'pan', pan, 'bankDetails', bank_details,
                  'creditDays', credit_days, 'jurisdiction', jurisdiction, 'bankName', bank_name, 'bankAccount', bank_account, 'bankIfsc', bank_ifsc,
                  'showBrandColumn', show_brand_column, 'createdAt', created_at) AS r FROM orgs WHERE id = $1`],
  ['stores', own('stores')],
  ['users', `SELECT to_jsonb(x) - 'password_hash' AS r FROM users x WHERE x.org_id = $1`],
  ['suppliers', own('suppliers')],
  ['products', own('products')],
  ['variants', own('variants')],
  ['stock_levels', own('stock_levels')],
  ['customers', own('customers')],
  ['purchases', own('purchases')],
  ['purchase_lines', `SELECT to_jsonb(l) AS r FROM purchase_lines l JOIN purchases p ON p.id = l.purchase_id WHERE p.org_id = $1`],
  ['supplier_payments', own('supplier_payments')],
  ['transfers', own('transfers')],
  ['transfer_lines', `SELECT to_jsonb(l) AS r FROM transfer_lines l JOIN transfers t ON t.id = l.transfer_id WHERE t.org_id = $1`],
  ['bills', own('bills')],
  ['bill_lines', `SELECT to_jsonb(l) AS r FROM bill_lines l JOIN bills b ON b.id = l.bill_id WHERE b.org_id = $1`],
  ['bill_payments', `SELECT to_jsonb(l) AS r FROM bill_payments l JOIN bills b ON b.id = l.bill_id WHERE b.org_id = $1`],
  ['credit_notes', own('credit_notes')],
  ['credit_note_lines', `SELECT to_jsonb(l) AS r FROM credit_note_lines l JOIN credit_notes c ON c.id = l.credit_note_id WHERE c.org_id = $1`],
  ['khata_entries', own('khata_entries')],
  ['stock_movements', own('stock_movements')],
  ['doc_counters', `SELECT to_jsonb(d) AS r FROM doc_counters d JOIN stores s ON s.id = d.store_id WHERE s.org_id = $1`],
  ['purchase_counters', own('purchase_counters')],
];
const BATCH = 2000;

export async function backupRoutes(app: FastifyInstance): Promise<void> {
  app.get('/org/backup', async (req, reply) => {
    const user = requireRole(req, 'owner');
    const client = await app.db.connect();
    let released = false;
    const release = (err?: Error) => {
      if (released) return;
      released = true;
      client.release(err);
    };
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    } catch (err) {
      release(err as Error);
      throw err;
    }

    let started = false;
    // Browser gave up before the download began: the generator never runs, so free the connection here.
    reply.raw.on('close', () => {
      if (!started) void client.query('ROLLBACK').catch(() => undefined).finally(() => release());
    });

    async function* body(): AsyncGenerator<string> {
      started = true;
      let ok = false;
      try {
        yield `{"format":"retail-book-backup","version":1,"exportedAt":${JSON.stringify(new Date().toISOString())},"orgId":${JSON.stringify(user.orgId)}`;
        for (const [name, sql] of TABLES) {
          if (name === 'org') {
            const { rows } = await client.query<{ r: unknown }>(sql, [user.orgId]);
            yield `,"org":${JSON.stringify(rows[0]?.r ?? null)}`;
            continue;
          }
          yield `,${JSON.stringify(name)}:[`;
          await client.query(`DECLARE c NO SCROLL CURSOR FOR ${sql}`, [user.orgId]);
          let first = true;
          for (;;) {
            const { rows } = await client.query<{ r: unknown }>(`FETCH ${BATCH} FROM c`);
            if (!rows.length) break;
            let chunk = '';
            for (const row of rows) {
              chunk += (first ? '' : ',') + JSON.stringify(row.r);
              first = false;
            }
            yield chunk;
          }
          await client.query('CLOSE c');
          yield ']';
        }
        yield '}\n';
        await client.query('COMMIT');
        ok = true;
      } finally {
        // Download cancelled or failed half-way: end the read-only transaction and free the connection.
        if (!ok) await client.query('ROLLBACK').catch(() => undefined);
        release();
      }
    }

    const day = new Date().toISOString().slice(0, 10);
    reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="retail-book-backup-${day}.json"`)
      .header('cache-control', 'no-store');
    return reply.send(Readable.from(body()));
  });
}
