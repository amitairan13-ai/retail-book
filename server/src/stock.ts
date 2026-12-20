import type { Tx } from './db.js';
import { AppError } from './errors.js';

export type MovementKind = 'purchase' | 'sale' | 'return' | 'transfer_out' | 'transfer_in' | 'transfer_cancel' | 'adjustment';

export interface StockChange {
  orgId: string;
  storeId: string;
  variantId: string;
  delta: number;
  kind: MovementKind;
  refId?: string | null;
  userId: string;
  note?: string;
}

/**
 * Changes stock and writes the ledger row, inside the caller's transaction.
 * A decrease fails cleanly (nothing written) if it would take stock below zero,
 * unless the business has switched on "allow negative stock".
 * Callers that touch several items must process them in a fixed order (sorted by
 * variant id) so two bills at once can never deadlock each other.
 */
export async function changeStock(tx: Tx, c: StockChange, allowNegative: boolean): Promise<number> {
  if (!Number.isInteger(c.delta) || c.delta === 0) throw new Error('stock delta must be a non-zero integer');
  let qty: number;
  if (c.delta > 0 || allowNegative) {
    const { rows } = await tx.query<{ qty: number }>(
      `INSERT INTO stock_levels(org_id, store_id, variant_id, qty) VALUES ($1, $2, $3, $4)
       ON CONFLICT (store_id, variant_id) DO UPDATE SET qty = stock_levels.qty + EXCLUDED.qty
       RETURNING qty`,
      [c.orgId, c.storeId, c.variantId, c.delta],
    );
    qty = rows[0]!.qty;
  } else {
    const { rows } = await tx.query<{ qty: number }>(
      `UPDATE stock_levels SET qty = qty + $3 WHERE store_id = $1 AND variant_id = $2 AND qty + $3 >= 0 RETURNING qty`,
      [c.storeId, c.variantId, c.delta],
    );
    if (!rows[0]) {
      const cur = await tx.query<{ qty: number }>('SELECT qty FROM stock_levels WHERE store_id = $1 AND variant_id = $2', [c.storeId, c.variantId]);
      const available = cur.rows[0]?.qty ?? 0;
      throw new AppError(409, 'insufficient_stock', `Not enough stock: only ${Math.max(available, 0)} left.`, {
        variantId: c.variantId,
        available,
        requested: -c.delta,
      });
    }
    qty = rows[0].qty;
  }
  await tx.query(
    `INSERT INTO stock_movements(org_id, store_id, variant_id, qty_change, kind, ref_id, note, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [c.orgId, c.storeId, c.variantId, c.delta, c.kind, c.refId ?? null, c.note ?? '', c.userId],
  );
  return qty;
}

export async function orgAllowsNegative(tx: Tx, orgId: string): Promise<boolean> {
  const { rows } = await tx.query<{ allow: boolean }>('SELECT allow_negative_stock AS allow FROM orgs WHERE id = $1', [orgId]);
  return rows[0]?.allow ?? false;
}

/** Checks every variant id belongs to the org; returns them de-duplicated. */
export async function assertVariantsInOrg(tx: Tx, orgId: string, variantIds: string[]): Promise<void> {
  const unique = [...new Set(variantIds)];
  const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM variants WHERE org_id = $1 AND id = ANY($2)', [orgId, unique]);
  if (rows[0]!.n !== unique.length) throw new AppError(404, 'not_found', 'One or more items were not found.');
}
