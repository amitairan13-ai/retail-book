-- Cost of each item at the moment it was sold (after the supplier's bill discount, before GST),
-- so the dashboard can show profit even after later purchases change the item's cost.
-- Per piece, or per metre for metre items.
ALTER TABLE bill_lines ADD COLUMN IF NOT EXISTS cost_paise bigint NOT NULL DEFAULT 0 CHECK (cost_paise >= 0);

-- Older bills: best guess is the item's cost today.
UPDATE bill_lines bl SET cost_paise = v.cost_paise FROM variants v WHERE v.id = bl.variant_id AND bl.cost_paise = 0;

CREATE INDEX IF NOT EXISTS bills_customer_name_idx ON customers(org_id, lower(name));
