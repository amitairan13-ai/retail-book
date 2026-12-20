-- Stage 2 of the textile POS spec (owner's locked decisions):
--  * GST rate comes from the supplier and is carried on the item. No automatic switch by price.
--  * Shop chooses once whether tag prices include GST ('incl') or GST is added on top ('excl').
--  * Discounts are a % per line, defaulting to the item's max discount.
--  * Items are sold by the piece or by the metre (metre quantities are stored in centimetres).

ALTER TABLE orgs ADD COLUMN tax_mode text NOT NULL DEFAULT 'incl' CHECK (tax_mode IN ('incl', 'excl'));

-- Suppliers become a ledger master: GST rate, state, credit days, transporter.
ALTER TABLE suppliers
  ADD COLUMN gst_rate_bp integer NOT NULL DEFAULT 500 CHECK (gst_rate_bp IN (0, 300, 500, 1200, 1800, 2800, 4000)),
  ADD COLUMN state_code text CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  ADD COLUMN credit_days integer NOT NULL DEFAULT 0 CHECK (credit_days BETWEEN 0 AND 365),
  ADD COLUMN transporter text NOT NULL DEFAULT '' CHECK (length(transporter) <= 120),
  ADD COLUMN active boolean NOT NULL DEFAULT true;
UPDATE suppliers SET state_code = left(gstin, 2) WHERE gstin IS NOT NULL;

-- Items: every product now carries one GST rate. Items that used the old automatic 5%/18% rule move to 5%;
-- the owner can change any item afterwards.
UPDATE products SET gst_mode = 'fixed', gst_rate_bp = 500 WHERE gst_mode = 'apparel';
UPDATE products SET gst_rate_bp = 500 WHERE gst_rate_bp IS NULL;
ALTER TABLE products ALTER COLUMN gst_mode SET DEFAULT 'fixed';
ALTER TABLE products ALTER COLUMN gst_rate_bp SET DEFAULT 500;
ALTER TABLE products ALTER COLUMN gst_rate_bp SET NOT NULL;
ALTER TABLE products ADD CONSTRAINT products_fixed_gst CHECK (gst_mode = 'fixed');
ALTER TABLE products
  ADD COLUMN unit text NOT NULL DEFAULT 'pc' CHECK (unit IN ('pc', 'm')),
  ADD COLUMN supplier_id uuid,
  ADD CONSTRAINT products_supplier_fk FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers(org_id, id);

ALTER TABLE variants ADD COLUMN max_discount_bp integer NOT NULL DEFAULT 0 CHECK (max_discount_bp BETWEEN 0 AND 10000);

-- Bills remember which way GST was shown, so reprints always match the original.
ALTER TABLE bills ADD COLUMN tax_mode text NOT NULL DEFAULT 'incl' CHECK (tax_mode IN ('incl', 'excl'));

ALTER TABLE bill_lines
  ADD COLUMN unit text NOT NULL DEFAULT 'pc' CHECK (unit IN ('pc', 'm')),
  ADD COLUMN discount_bp integer NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000),
  ADD COLUMN tax_mode text NOT NULL DEFAULT 'incl' CHECK (tax_mode IN ('incl', 'excl'));
-- 'incl': the line amount already includes GST. 'excl': GST is added on top of the amount.
ALTER TABLE bill_lines DROP CONSTRAINT bill_lines_check1;
ALTER TABLE bill_lines ADD CONSTRAINT bill_lines_amount_adds_up CHECK (
  CASE WHEN tax_mode = 'incl' THEN net_paise = gross_paise - discount_paise
       ELSE net_paise = gross_paise - discount_paise + cgst_paise + sgst_paise + igst_paise END
);
