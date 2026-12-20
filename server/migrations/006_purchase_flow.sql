-- Stage 3 of the textile POS spec: the supplier's bill is entered as printed, with GST and bill discount,
-- checked against the supplier's total, and every line becomes (or restocks) an item with its own barcode.
-- Old purchases keep working: every new column has a default.

ALTER TABLE purchases
  ADD COLUMN purchase_no integer,
  ADD COLUMN supplier_bill_date date,
  ADD COLUMN discount_bp integer NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000),
  ADD COLUMN gross_paise bigint NOT NULL DEFAULT 0 CHECK (gross_paise >= 0),
  ADD COLUMN discount_paise bigint NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  ADD COLUMN net_paise bigint NOT NULL DEFAULT 0 CHECK (net_paise >= 0),
  ADD COLUMN cgst_paise bigint NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  ADD COLUMN sgst_paise bigint NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  ADD COLUMN igst_paise bigint NOT NULL DEFAULT 0 CHECK (igst_paise >= 0),
  ADD COLUMN round_off_paise bigint NOT NULL DEFAULT 0,
  ADD COLUMN printed_total_paise bigint CHECK (printed_total_paise IS NULL OR printed_total_paise >= 0),
  ADD COLUMN inter_state boolean NOT NULL DEFAULT false,
  ADD COLUMN idempotency_key text;
-- For purchases entered this way, the bill total is net + GST + round off. (Old purchases: total_cost_paise only.)
ALTER TABLE purchases ADD CONSTRAINT purchases_total_adds_up CHECK (
  gross_paise = 0 OR total_cost_paise = net_paise + cgst_paise + sgst_paise + igst_paise + round_off_paise
);
ALTER TABLE purchases ADD CONSTRAINT purchases_one_tax_kind CHECK (igst_paise = 0 OR (cgst_paise = 0 AND sgst_paise = 0));
CREATE UNIQUE INDEX purchases_idem_idx ON purchases(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX purchases_no_idx ON purchases(org_id, purchase_no) WHERE purchase_no IS NOT NULL;
CREATE INDEX purchases_supplier_idx ON purchases(supplier_id, created_at);

ALTER TABLE purchase_lines
  ADD COLUMN line_no integer,
  ADD COLUMN unit text NOT NULL DEFAULT 'pc' CHECK (unit IN ('pc', 'm')),
  ADD COLUMN hsn text NOT NULL DEFAULT '',
  ADD COLUMN rate_paise bigint CHECK (rate_paise IS NULL OR rate_paise >= 0),
  ADD COLUMN gst_rate_bp integer NOT NULL DEFAULT 0 CHECK (gst_rate_bp BETWEEN 0 AND 10000),
  ADD COLUMN gross_paise bigint NOT NULL DEFAULT 0,
  ADD COLUMN net_paise bigint NOT NULL DEFAULT 0,
  ADD COLUMN gst_paise bigint NOT NULL DEFAULT 0;

CREATE TABLE purchase_counters (
  org_id uuid PRIMARY KEY REFERENCES orgs(id),
  last_no integer NOT NULL
);

-- Money paid to suppliers. What the shop owes a supplier = their purchase totals - these payments.
CREATE TABLE supplier_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id),
  supplier_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  method text NOT NULL CHECK (method IN ('cash', 'upi', 'card', 'bank', 'cheque')),
  paid_on date NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers(org_id, id)
);
CREATE INDEX supplier_payments_supplier_idx ON supplier_payments(supplier_id, paid_on);
CREATE UNIQUE INDEX supplier_payments_idem_idx ON supplier_payments(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Finding "the same item" again when it is bought again: same name, unit and supplier, same size/design.
CREATE INDEX products_match_idx ON products(org_id, lower(name), unit);
