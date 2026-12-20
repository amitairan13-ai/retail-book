-- Printed bill details, as on a supplier's bill book: a line at the very top
-- (e.g. "!! Shree Ganeshaya Namah !!"), the shop's PAN, and bank details for payment.
ALTER TABLE orgs
  ADD COLUMN IF NOT EXISTS bill_header text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS pan text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS bank_details text NOT NULL DEFAULT '';
