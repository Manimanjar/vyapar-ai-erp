-- VyaparAI ERP Core Schema
-- Author: Mani PP

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- Custom Enums
-- ============================================================================

CREATE TYPE user_role AS ENUM (
  'owner',
  'admin',
  'cashier',
  'staff',
  'salesman',
  'delivery'
);

CREATE TYPE tax_mode AS ENUM (
  'inclusive',
  'exclusive'
);

CREATE TYPE party_type AS ENUM (
  'customer',
  'supplier',
  'both'
);

CREATE TYPE payment_mode AS ENUM (
  'cash',
  'upi',
  'card',
  'credit',
  'split'
);

CREATE TYPE invoice_status AS ENUM (
  'posted',
  'voided'
);

CREATE TYPE order_status AS ENUM (
  'pending',
  'approved',
  'invoiced',
  'cancelled'
);

CREATE TYPE delivery_status AS ENUM (
  'assigned',
  'out_for_delivery',
  'delivered',
  'failed'
);

-- ============================================================================
-- Core Tables
-- ============================================================================

CREATE TABLE shops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  gstin TEXT,
  state_code TEXT NOT NULL DEFAULT '27',
  address TEXT,
  phone TEXT,
  upi_id TEXT,
  show_brand_footer BOOLEAN NOT NULL DEFAULT TRUE,
  daily_ai_scan_limit INTEGER NOT NULL DEFAULT 50 CHECK (daily_ai_scan_limit >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE shop_sequences (
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  fy_code TEXT NOT NULL,
  invoice_prefix TEXT NOT NULL DEFAULT 'INV',
  last_invoice_no INTEGER NOT NULL DEFAULT 0 CHECK (last_invoice_no >= 0),
  last_credit_note_no INTEGER NOT NULL DEFAULT 0 CHECK (last_credit_note_no >= 0),
  PRIMARY KEY (shop_id, fy_code)
);

CREATE TABLE users_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  role user_role NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, user_id)
);

CREATE TABLE parties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  type party_type NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  gstin TEXT,
  state_code TEXT,
  address TEXT,
  credit_limit NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  opening_balance NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  current_balance NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sku TEXT,
  barcode TEXT,
  hsn_code TEXT,
  category TEXT,
  salt_composition TEXT,
  tax_mode tax_mode NOT NULL DEFAULT 'exclusive',
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (gst_rate >= 0 AND gst_rate <= 100),
  pack_unit TEXT NOT NULL DEFAULT 'PACK',
  loose_unit TEXT NOT NULL DEFAULT 'UNIT',
  conversion_factor INTEGER NOT NULL DEFAULT 1 CHECK (conversion_factor >= 1),
  reorder_level_base INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level_base >= 0),
  preferred_supplier_id UUID REFERENCES parties(id) ON DELETE SET NULL,
  is_public_catalog BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, sku)
);

CREATE TABLE batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  batch_no TEXT NOT NULL,
  expiry_date DATE,
  mrp NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (mrp >= 0),
  purchase_rate NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (purchase_rate >= 0),
  sale_rate NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (sale_rate >= 0),
  qty_available_base INTEGER NOT NULL DEFAULT 0 CHECK (qty_available_base >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, product_id, batch_no)
);

CREATE TABLE invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  invoice_no TEXT NOT NULL,
  draft_client_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  party_id UUID REFERENCES parties(id) ON DELETE RESTRICT,
  party_name_snapshot TEXT NOT NULL,
  party_gstin_snapshot TEXT,
  party_state_code TEXT,
  invoice_date DATE NOT NULL DEFAULT CURRENT_DATE,
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  discount_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  cgst_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  sgst_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  igst_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  round_off NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  grand_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  payment_mode payment_mode NOT NULL DEFAULT 'cash',
  amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  status invoice_status NOT NULL DEFAULT 'posted',
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, invoice_no)
);

CREATE TABLE invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL REFERENCES batches(id) ON DELETE RESTRICT,
  product_name_snapshot TEXT NOT NULL,
  hsn_snapshot TEXT,
  qty_base INTEGER NOT NULL CHECK (qty_base > 0),
  free_qty_base INTEGER NOT NULL DEFAULT 0 CHECK (free_qty_base >= 0),
  unit_rate_base NUMERIC(12,4) NOT NULL DEFAULT 0.0000,
  discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0.00,
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0.00,
  taxable_value NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  cgst NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  sgst NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  igst NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  line_total NUMERIC(12,2) NOT NULL DEFAULT 0.00
);

CREATE TABLE credit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  credit_note_no TEXT NOT NULL,
  original_invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (total_amount >= 0),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, credit_note_no)
);

CREATE TABLE ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
  ref_type TEXT NOT NULL,
  ref_id UUID,
  debit NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
  credit NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
  running_balance NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  notes TEXT,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sales_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  order_source TEXT NOT NULL CHECK (order_source IN ('field_salesman', 'b2b_catalog')),
  party_id UUID REFERENCES parties(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  estimated_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  status order_status NOT NULL DEFAULT 'pending',
  gps_lat DOUBLE PRECISION,
  gps_lng DOUBLE PRECISION,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  delivery_user_id UUID NOT NULL,
  status delivery_status NOT NULL DEFAULT 'assigned',
  amount_collected NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (amount_collected >= 0),
  collection_mode payment_mode,
  pod_photo_url TEXT,
  pod_signature_data TEXT,
  gps_lat DOUBLE PRECISION,
  gps_lng DOUBLE PRECISION,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE ai_scan_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- Performance & Lookup Indexes
-- ============================================================================

CREATE INDEX idx_batches_shop_product_expiry
  ON batches (shop_id, product_id, expiry_date);

CREATE INDEX idx_invoices_shop_idempotency
  ON invoices (shop_id, idempotency_key);

CREATE INDEX idx_invoices_shop_date
  ON invoices (shop_id, invoice_date);

CREATE INDEX idx_invoices_shop_party
  ON invoices (shop_id, party_id);

CREATE INDEX idx_ledger_entries_shop_party
  ON ledger_entries (shop_id, party_id);
