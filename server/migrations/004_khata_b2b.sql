-- Stage 1 of the textile POS spec:
--  * Udhaar / khata: part or all of a bill can go on the customer's account, collected later.
--  * B2B bills: buyer GSTIN and name on the invoice; IGST when the buyer is in another state.
--  * Terms printed at the bottom of every bill.
-- Existing rows keep working: every new column defaults to zero or empty.

ALTER TABLE orgs ADD COLUMN bill_terms text NOT NULL DEFAULT '' CHECK (length(bill_terms) <= 600);

-- Customers: optional GSTIN for business buyers, and the running khata balance (what they owe us).
ALTER TABLE customers
  ADD COLUMN gstin text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  ADD COLUMN business_name text NOT NULL DEFAULT '' CHECK (length(business_name) <= 160),
  ADD COLUMN khata_balance_paise bigint NOT NULL DEFAULT 0 CHECK (khata_balance_paise >= 0);

-- Bills: IGST, buyer snapshot and place of supply (2-digit state code).
ALTER TABLE bills
  ADD COLUMN igst_paise bigint NOT NULL DEFAULT 0 CHECK (igst_paise >= 0),
  ADD COLUMN buyer_gstin text CHECK (buyer_gstin IS NULL OR buyer_gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  ADD COLUMN buyer_name text NOT NULL DEFAULT '',
  ADD COLUMN place_of_supply text CHECK (place_of_supply IS NULL OR place_of_supply ~ '^[0-9]{2}$');
ALTER TABLE bills DROP CONSTRAINT bills_check;
ALTER TABLE bills ADD CONSTRAINT bills_total_adds_up CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise + round_off_paise);
-- A bill is either intra-state (CGST+SGST) or inter-state (IGST), never both.
ALTER TABLE bills ADD CONSTRAINT bills_one_tax_kind CHECK (igst_paise = 0 OR (cgst_paise = 0 AND sgst_paise = 0));

ALTER TABLE bill_lines ADD COLUMN igst_paise bigint NOT NULL DEFAULT 0 CHECK (igst_paise >= 0);
ALTER TABLE bill_lines DROP CONSTRAINT bill_lines_check2;
ALTER TABLE bill_lines ADD CONSTRAINT bill_lines_net_adds_up CHECK (net_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise);

ALTER TABLE credit_notes ADD COLUMN igst_paise bigint NOT NULL DEFAULT 0 CHECK (igst_paise >= 0);
ALTER TABLE credit_notes DROP CONSTRAINT credit_notes_check1;
ALTER TABLE credit_notes ADD CONSTRAINT credit_notes_total_adds_up CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise + round_off_paise);
-- A return can also be settled against what the customer owes on khata.
ALTER TABLE credit_notes DROP CONSTRAINT credit_notes_refund_method_check;
ALTER TABLE credit_notes ADD CONSTRAINT credit_notes_refund_method_check CHECK (refund_method IN ('cash', 'upi', 'card', 'store_credit', 'khata'));

ALTER TABLE credit_note_lines ADD COLUMN igst_paise bigint NOT NULL DEFAULT 0 CHECK (igst_paise >= 0);
ALTER TABLE credit_note_lines DROP CONSTRAINT credit_note_lines_check;
ALTER TABLE credit_note_lines ADD CONSTRAINT credit_note_lines_net_adds_up CHECK (net_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise);

-- 'udhaar' = this part of the bill was not paid now; it went on the customer's khata.
ALTER TABLE bill_payments DROP CONSTRAINT bill_payments_method_check;
ALTER TABLE bill_payments ADD CONSTRAINT bill_payments_method_check CHECK (method IN ('cash', 'upi', 'card', 'store_credit', 'udhaar'));

-- Khata ledger, append-only. amount_paise > 0 means the customer owes more (a sale on udhaar),
-- < 0 means they owe less (a payment received, or goods returned against the khata).
-- customers.khata_balance_paise is always the sum of this ledger; both change in one transaction.
CREATE TABLE khata_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id),
  customer_id uuid NOT NULL,
  store_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sale', 'payment', 'return')),
  amount_paise bigint NOT NULL CHECK (amount_paise <> 0),
  method text CHECK (method IS NULL OR method IN ('cash', 'upi', 'card')),
  bill_id uuid,
  credit_note_id uuid REFERENCES credit_notes(id),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, id),
  FOREIGN KEY (org_id, store_id) REFERENCES stores(org_id, id),
  FOREIGN KEY (org_id, bill_id) REFERENCES bills(org_id, id),
  UNIQUE (org_id, idempotency_key),
  CHECK ((kind = 'sale') = (amount_paise > 0)),
  CHECK (kind <> 'sale' OR bill_id IS NOT NULL),
  CHECK (kind <> 'payment' OR method IS NOT NULL),
  CHECK (kind <> 'return' OR credit_note_id IS NOT NULL)
);
CREATE INDEX khata_entries_customer_idx ON khata_entries(customer_id, created_at DESC);
CREATE INDEX khata_entries_org_created_idx ON khata_entries(org_id, created_at DESC);
CREATE INDEX customers_khata_due_idx ON customers(org_id) WHERE khata_balance_paise > 0;
