-- Updated textile spec (6.2a, 6.3, 6.9, 6.11): wholesale bills.
--  * Buyer block on the bill: GSTIN, state, PAN, address, due days. Place of supply = buyer state.
--  * Transport / agent / e-way details, printed only when filled.
--  * Udhaar needs only a name: a customer may have no mobile.
--  * Khata entries carry a due date; the bill keeps the balance owed before it.
--  * Settings: default credit days, jurisdiction city, bank name / account / IFSC, brand column.
-- Every new column has a default, so existing rows keep working.

-- Customers: mobile becomes optional (UNIQUE (org_id, mobile) still holds for those who have one).
ALTER TABLE customers ALTER COLUMN mobile DROP NOT NULL;
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT '' CHECK (length(address) <= 300),
  ADD COLUMN IF NOT EXISTS pan text NOT NULL DEFAULT '' CHECK (pan = '' OR pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  ADD COLUMN IF NOT EXISTS state_code text CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  ADD COLUMN IF NOT EXISTS credit_days int CHECK (credit_days IS NULL OR credit_days BETWEEN 0 AND 365);
-- A customer must be findable: by mobile, or at least by a name.
ALTER TABLE customers ADD CONSTRAINT customers_mobile_or_name CHECK (mobile IS NOT NULL OR length(trim(name)) > 0);
CREATE INDEX IF NOT EXISTS customers_org_gstin ON customers (org_id, gstin) WHERE gstin IS NOT NULL;
CREATE INDEX IF NOT EXISTS customers_org_lower_name ON customers (org_id, lower(trim(name)));

-- Bills: buyer snapshot (as printed), transport block, credit terms and previous balance.
ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS buyer_address text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS buyer_pan text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS buyer_mobile text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS transport jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS due_days int CHECK (due_days IS NULL OR due_days BETWEEN 0 AND 365),
  ADD COLUMN IF NOT EXISTS due_date date,
  ADD COLUMN IF NOT EXISTS previous_balance_paise bigint NOT NULL DEFAULT 0 CHECK (previous_balance_paise >= 0);

-- Khata: when an udhaar sale is due. Payments and returns have none.
ALTER TABLE khata_entries ADD COLUMN IF NOT EXISTS due_date date;

-- Settings.
ALTER TABLE orgs
  ADD COLUMN IF NOT EXISTS credit_days int NOT NULL DEFAULT 0 CHECK (credit_days BETWEEN 0 AND 365),
  ADD COLUMN IF NOT EXISTS jurisdiction text NOT NULL DEFAULT '' CHECK (length(jurisdiction) <= 60),
  ADD COLUMN IF NOT EXISTS bank_name text NOT NULL DEFAULT '' CHECK (length(bank_name) <= 80),
  ADD COLUMN IF NOT EXISTS bank_account text NOT NULL DEFAULT '' CHECK (length(bank_account) <= 30),
  ADD COLUMN IF NOT EXISTS bank_ifsc text NOT NULL DEFAULT '' CHECK (bank_ifsc = '' OR bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  ADD COLUMN IF NOT EXISTS show_brand_column boolean NOT NULL DEFAULT false;
