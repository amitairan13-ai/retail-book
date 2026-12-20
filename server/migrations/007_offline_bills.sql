-- Offline billing: a till that lost internet keeps selling; the bill is uploaded later.
-- sold_offline marks those bills, device_ref is the provisional number printed on the
-- customer's receipt, synced_at is when it reached the server (created_at = time of sale).
ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS sold_offline boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS device_ref text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS synced_at timestamptz;

CREATE INDEX IF NOT EXISTS bills_offline_idx ON bills(org_id, store_id) WHERE sold_offline;
