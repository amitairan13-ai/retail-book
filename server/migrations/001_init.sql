-- retail-book schema v1.
-- Money is stored as whole paise (BIGINT). Never floats: 0.1 + 0.2 must not lose a paisa.
-- Every business table carries org_id so one shop can never see another shop's data.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  allow_negative_stock boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9]{2,4}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  address text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  gstin text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  state_code text CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, code),
  UNIQUE (org_id, id)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  mobile text NOT NULL UNIQUE CHECK (mobile ~ '^[6-9][0-9]{9}$'),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
  store_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, store_id) REFERENCES stores(org_id, id),
  -- Managers and cashiers always belong to one store.
  CHECK (role = 'owner' OR store_id IS NOT NULL)
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  category text NOT NULL DEFAULT '',
  brand text NOT NULL DEFAULT '',
  hsn text NOT NULL DEFAULT '' CHECK (hsn = '' OR hsn ~ '^[0-9]{4,8}$'),
  -- 'apparel': 5% up to Rs 2,500 per piece, 18% above. 'fixed': gst_rate_bp always.
  gst_mode text NOT NULL DEFAULT 'apparel' CHECK (gst_mode IN ('apparel', 'fixed')),
  gst_rate_bp integer CHECK (gst_rate_bp IS NULL OR gst_rate_bp IN (0, 300, 500, 1200, 1800, 2800, 4000)),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (gst_mode = 'apparel' OR gst_rate_bp IS NOT NULL),
  UNIQUE (org_id, id)
);
CREATE INDEX products_org_name_idx ON products(org_id, lower(name));

CREATE TABLE variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  product_id uuid NOT NULL,
  size text NOT NULL DEFAULT '',
  colour text NOT NULL DEFAULT '',
  sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 40),
  barcode text NOT NULL CHECK (barcode ~ '^[A-Za-z0-9\-]{4,32}$'),
  mrp_paise bigint NOT NULL CHECK (mrp_paise >= 0),
  price_paise bigint NOT NULL CHECK (price_paise >= 0),
  cost_paise bigint NOT NULL DEFAULT 0 CHECK (cost_paise >= 0),
  reorder_level integer NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  active boolean NOT NULL DEFAULT true,
  -- clock_timestamp (not now()) so sizes added together keep the order they were entered in.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id),
  CHECK (price_paise <= mrp_paise),
  UNIQUE (org_id, barcode),
  UNIQUE (org_id, sku),
  UNIQUE (org_id, id)
);
CREATE INDEX variants_product_idx ON variants(product_id);

CREATE TABLE stock_levels (
  org_id uuid NOT NULL,
  store_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  qty integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, variant_id),
  FOREIGN KEY (org_id, store_id) REFERENCES stores(org_id, id),
  FOREIGN KEY (org_id, variant_id) REFERENCES variants(org_id, id)
);
CREATE INDEX stock_levels_variant_idx ON stock_levels(variant_id);

-- Append-only ledger: every change to stock is explained by one row here.
CREATE TABLE stock_movements (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id),
  store_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  qty_change integer NOT NULL CHECK (qty_change <> 0),
  kind text NOT NULL CHECK (kind IN ('purchase', 'sale', 'return', 'transfer_out', 'transfer_in', 'transfer_cancel', 'adjustment')),
  ref_id uuid,
  note text NOT NULL DEFAULT '',
  user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_lookup_idx ON stock_movements(store_id, variant_id, created_at DESC);

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  phone text NOT NULL DEFAULT '',
  gstin text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

CREATE TABLE purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  store_id uuid NOT NULL,
  supplier_id uuid,
  supplier_invoice_no text NOT NULL DEFAULT '',
  total_cost_paise bigint NOT NULL CHECK (total_cost_paise >= 0),
  note text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, store_id) REFERENCES stores(org_id, id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers(org_id, id)
);
CREATE INDEX purchases_org_created_idx ON purchases(org_id, created_at DESC);

CREATE TABLE purchase_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id uuid NOT NULL REFERENCES purchases(id),
  variant_id uuid NOT NULL REFERENCES variants(id),
  qty integer NOT NULL CHECK (qty > 0),
  cost_paise bigint NOT NULL CHECK (cost_paise >= 0)
);
CREATE INDEX purchase_lines_purchase_idx ON purchase_lines(purchase_id);

CREATE TABLE transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  from_store_id uuid NOT NULL,
  to_store_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'in_transit' CHECK (status IN ('in_transit', 'received', 'cancelled')),
  note text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid REFERENCES users(id),
  closed_at timestamptz,
  FOREIGN KEY (org_id, from_store_id) REFERENCES stores(org_id, id),
  FOREIGN KEY (org_id, to_store_id) REFERENCES stores(org_id, id),
  CHECK (from_store_id <> to_store_id)
);
CREATE INDEX transfers_org_created_idx ON transfers(org_id, created_at DESC);

CREATE TABLE transfer_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers(id),
  variant_id uuid NOT NULL REFERENCES variants(id),
  qty integer NOT NULL CHECK (qty > 0)
);
CREATE INDEX transfer_lines_transfer_idx ON transfer_lines(transfer_id);

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id),
  mobile text NOT NULL CHECK (mobile ~ '^[6-9][0-9]{9}$'),
  name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, mobile),
  UNIQUE (org_id, id)
);

-- Gapless invoice numbers per store per financial year (a GST requirement).
CREATE TABLE doc_counters (
  store_id uuid NOT NULL REFERENCES stores(id),
  doc_type text NOT NULL CHECK (doc_type IN ('invoice', 'credit_note')),
  fy text NOT NULL CHECK (fy ~ '^[0-9]{4}$'),
  last_no integer NOT NULL,
  PRIMARY KEY (store_id, doc_type, fy)
);

CREATE TABLE bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  store_id uuid NOT NULL,
  invoice_no text NOT NULL,
  customer_id uuid,
  cashier_id uuid NOT NULL REFERENCES users(id),
  gross_paise bigint NOT NULL,
  discount_paise bigint NOT NULL,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  round_off_paise bigint NOT NULL,
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  is_tax_invoice boolean NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, store_id) REFERENCES stores(org_id, id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, id),
  UNIQUE (store_id, invoice_no),
  UNIQUE (org_id, idempotency_key),
  UNIQUE (org_id, id),
  CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + round_off_paise)
);
CREATE INDEX bills_org_created_idx ON bills(org_id, created_at DESC);
CREATE INDEX bills_store_created_idx ON bills(store_id, created_at DESC);
CREATE INDEX bills_customer_idx ON bills(customer_id);

CREATE TABLE bill_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES bills(id),
  line_no integer NOT NULL,
  variant_id uuid NOT NULL REFERENCES variants(id),
  product_name text NOT NULL,
  variant_label text NOT NULL,
  hsn text NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise >= 0),
  gross_paise bigint NOT NULL,
  discount_paise bigint NOT NULL CHECK (discount_paise >= 0),
  net_paise bigint NOT NULL CHECK (net_paise >= 0),
  gst_rate_bp integer NOT NULL,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  returned_qty integer NOT NULL DEFAULT 0 CHECK (returned_qty >= 0 AND returned_qty <= qty),
  UNIQUE (bill_id, line_no),
  CHECK (net_paise = gross_paise - discount_paise),
  CHECK (net_paise = taxable_paise + cgst_paise + sgst_paise)
);
CREATE INDEX bill_lines_bill_idx ON bill_lines(bill_id);
CREATE INDEX bill_lines_variant_idx ON bill_lines(variant_id);

CREATE TABLE credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  store_id uuid NOT NULL,
  note_no text NOT NULL,
  bill_id uuid NOT NULL,
  customer_id uuid,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  round_off_paise bigint NOT NULL,
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  refund_method text NOT NULL CHECK (refund_method IN ('cash', 'upi', 'card', 'store_credit')),
  balance_paise bigint NOT NULL DEFAULT 0 CHECK (balance_paise >= 0 AND balance_paise <= total_paise),
  reason text NOT NULL DEFAULT '',
  idempotency_key text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, store_id) REFERENCES stores(org_id, id),
  FOREIGN KEY (org_id, bill_id) REFERENCES bills(org_id, id),
  UNIQUE (store_id, note_no),
  UNIQUE (org_id, idempotency_key),
  CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + round_off_paise),
  CHECK (refund_method = 'store_credit' OR balance_paise = 0)
);
CREATE INDEX credit_notes_org_created_idx ON credit_notes(org_id, created_at DESC);
CREATE INDEX credit_notes_bill_idx ON credit_notes(bill_id);

CREATE TABLE credit_note_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id uuid NOT NULL REFERENCES credit_notes(id),
  bill_line_id uuid NOT NULL REFERENCES bill_lines(id),
  variant_id uuid NOT NULL REFERENCES variants(id),
  qty integer NOT NULL CHECK (qty > 0),
  gst_rate_bp integer NOT NULL,
  net_paise bigint NOT NULL,
  taxable_paise bigint NOT NULL,
  cgst_paise bigint NOT NULL,
  sgst_paise bigint NOT NULL,
  CHECK (net_paise = taxable_paise + cgst_paise + sgst_paise)
);
CREATE INDEX credit_note_lines_note_idx ON credit_note_lines(credit_note_id);
CREATE INDEX credit_note_lines_bill_line_idx ON credit_note_lines(bill_line_id);

CREATE TABLE bill_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES bills(id),
  method text NOT NULL CHECK (method IN ('cash', 'upi', 'card', 'store_credit')),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  reference text NOT NULL DEFAULT '',
  credit_note_id uuid REFERENCES credit_notes(id),
  CHECK (method <> 'store_credit' OR credit_note_id IS NOT NULL)
);
CREATE INDEX bill_payments_bill_idx ON bill_payments(bill_id);

-- Auto-generated barcodes: 12 digits, unique across the whole system.
CREATE SEQUENCE barcode_seq START 200000000001 MINVALUE 200000000001 MAXVALUE 999999999999;
