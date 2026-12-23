-- VyaparAI ERP: Billing hardening, bill-level discount, FEFO/free-qty fix,
-- onboarding & delivery RLS tightening.
-- Author: Mani PP

-- ============================================================================
-- 1. Schema fixes
-- ============================================================================

-- Bill-level discount allocated per invoice line (mirrors client GST engine).
ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS bill_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_items_bill_discount_amount_check'
      AND conrelid = 'invoice_items'::regclass
  ) THEN
    ALTER TABLE invoice_items
      ADD CONSTRAINT invoice_items_bill_discount_amount_check
      CHECK (bill_discount_amount >= 0.00);
  END IF;
END;
$$;

-- Free-only FEFO spill rows legitimately carry qty_base = 0 and free_qty_base > 0.
-- Billed rows must still have at least one unit across paid + free quantities.
ALTER TABLE invoice_items
  DROP CONSTRAINT IF EXISTS invoice_items_qty_base_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_items_qty_nonzero_check'
      AND conrelid = 'invoice_items'::regclass
  ) THEN
    ALTER TABLE invoice_items
      ADD CONSTRAINT invoice_items_qty_nonzero_check
      CHECK (qty_base >= 0 AND free_qty_base >= 0 AND (qty_base + free_qty_base) > 0);
  END IF;
END;
$$;

-- Idempotency is per-shop, not global across tenants.
ALTER TABLE invoices
  DROP CONSTRAINT IF EXISTS invoices_idempotency_key_key;

DROP INDEX IF EXISTS idx_invoices_shop_idempotency;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_shop_idempotency_unique
  ON invoices (shop_id, idempotency_key);

-- Per-shop unique non-empty product barcode (case-insensitive). Wrapped so a
-- pre-existing duplicate in a live database does not abort the migration.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_products_shop_barcode_unique
    ON products (shop_id, UPPER(barcode))
    WHERE barcode IS NOT NULL AND barcode <> '';
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped idx_products_shop_barcode_unique: duplicate barcodes exist';
END;
$$;

-- ============================================================================
-- 2. Onboarding / shop ownership hardening
-- ============================================================================

CREATE OR REPLACE FUNCTION can_bootstrap_shop(p_shop_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM shops s
    WHERE s.id = p_shop_id
      AND s.created_by = auth.uid()
  )
  AND NOT EXISTS (
    SELECT 1 FROM users_roles ur WHERE ur.shop_id = p_shop_id
  );
$$;

REVOKE ALL ON FUNCTION can_bootstrap_shop(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_bootstrap_shop(UUID) TO authenticated;

-- Shop creator is always stamped server-side by the default, and the insert
-- policy verifies it matches the caller.
DROP POLICY IF EXISTS shops_insert_authenticated ON shops;
CREATE POLICY shops_insert_authenticated ON shops
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL AND created_by = auth.uid());

DROP POLICY IF EXISTS shop_sequences_insert_onboarding ON shop_sequences;
CREATE POLICY shop_sequences_insert_onboarding ON shop_sequences
  FOR INSERT TO authenticated
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
    OR can_bootstrap_shop(shop_id)
  );

DROP POLICY IF EXISTS users_roles_insert_initial_owner ON users_roles;
CREATE POLICY users_roles_insert_initial_owner ON users_roles
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND role = 'owner'
    AND can_bootstrap_shop(shop_id)
  );

CREATE OR REPLACE FUNCTION guard_users_roles_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_target_shop UUID;
BEGIN
  IF v_caller IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
    RAISE EXCEPTION 'PRIVILEGE_ESCALATION: Changing shop_id on users_roles is prohibited'
      USING ERRCODE = '42501';
  END IF;

  v_target_shop := COALESCE(NEW.shop_id, OLD.shop_id);

  -- Bootstrap the first owner only for a shop this caller actually created.
  IF TG_OP = 'INSERT'
     AND NEW.role = 'owner'
     AND NEW.user_id = v_caller
     AND NOT EXISTS (
       SELECT 1 FROM users_roles ur WHERE ur.shop_id = v_target_shop
     )
     AND EXISTS (
       SELECT 1 FROM shops s
       WHERE s.id = v_target_shop AND s.created_by = v_caller
     ) THEN
    RETURN NEW;
  END IF;

  IF (TG_OP IN ('INSERT', 'UPDATE') AND NEW.role IN ('owner', 'admin'))
     OR (TG_OP IN ('UPDATE', 'DELETE') AND OLD.role IN ('owner', 'admin')) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM users_roles ur
      WHERE ur.shop_id = v_target_shop
        AND ur.user_id = v_caller
        AND ur.is_active = TRUE
        AND ur.role = 'owner'
    ) THEN
      RAISE EXCEPTION 'PRIVILEGE_ESCALATION: Only an active shop owner can assign or modify owner/admin roles'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Restrict which shop columns non-owner admins (or arbitrary updates) can touch.
CREATE OR REPLACE FUNCTION guard_shop_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller UUID := auth.uid();
  v_is_owner BOOLEAN;
BEGIN
  -- Service-role / migration/maintenance operations run without an auth
  -- context. The app itself always updates shops through an authenticated
  -- user, so RLS + the checks below still apply to every client request.
  IF v_caller IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'PRIVILEGE_ESCALATION: Shop id cannot be changed'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'PRIVILEGE_ESCALATION: Shop creator cannot be changed'
      USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM users_roles ur
    WHERE ur.shop_id = OLD.id
      AND ur.user_id = v_caller
      AND ur.is_active = TRUE
      AND ur.role = 'owner'
  ) INTO v_is_owner;

  IF NOT v_is_owner THEN
    IF NEW.daily_ai_scan_limit IS DISTINCT FROM OLD.daily_ai_scan_limit THEN
      RAISE EXCEPTION 'PRIVILEGE_ESCALATION: Only a shop owner can change scan limits'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
      RAISE EXCEPTION 'PRIVILEGE_ESCALATION: Only a shop owner can change the shop slug'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.invite_code IS NULL OR TRIM(NEW.invite_code) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invite code cannot be empty'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_shop_update ON shops;
CREATE TRIGGER trg_guard_shop_update
  BEFORE UPDATE ON shops
  FOR EACH ROW
  EXECUTE FUNCTION guard_shop_update();

-- ============================================================================
-- 3. Deliveries INSERT policy (admin assigns invoices to delivery staff)
-- ============================================================================

DROP POLICY IF EXISTS deliveries_insert_admin ON deliveries;
CREATE POLICY deliveries_insert_admin ON deliveries
  FOR INSERT TO authenticated
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
    AND EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.id = deliveries.invoice_id
        AND i.shop_id = deliveries.shop_id
        AND i.status = 'posted'
    )
    AND EXISTS (
      SELECT 1 FROM users_roles ur
      WHERE ur.shop_id = deliveries.shop_id
        AND ur.user_id = deliveries.delivery_user_id
        AND ur.role = 'delivery'
        AND ur.is_active = TRUE
    )
  );

-- ============================================================================
-- 4. create_sale_invoice: server-computed totals, validation, bill discount,
--    correct FEFO free-quantity stock ledger.
-- ============================================================================

DROP FUNCTION IF EXISTS create_sale_invoice(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, DATE, TEXT,
  payment_mode, NUMERIC, NUMERIC, JSONB
);

CREATE OR REPLACE FUNCTION create_sale_invoice(
  p_shop_id UUID,
  p_idempotency_key TEXT,
  p_draft_client_id TEXT,
  p_party_id UUID,
  p_party_name TEXT,
  p_party_gstin TEXT,
  p_party_state_code TEXT,
  p_invoice_date DATE,
  p_fy_code TEXT,
  p_payment_mode payment_mode,
  p_amount_paid NUMERIC(12,2),
  p_round_off NUMERIC(12,2),
  p_items JSONB,
  p_bill_discount_type TEXT DEFAULT NULL,
  p_bill_discount_value NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_shop RECORD;
  v_shop_snapshot JSONB;
  v_party RECORD;
  v_existing RECORD;
  v_seq RECORD;
  v_next_no INTEGER;
  v_invoice_no TEXT;
  v_invoice_id UUID;
  v_item JSONB;
  v_product RECORD;
  v_batch RECORD;

  -- Raw / validated line inputs
  v_qty_paid INTEGER;
  v_qty_free INTEGER;
  v_needed INTEGER;
  v_rate NUMERIC(12,4);
  v_discount_pct NUMERIC(5,2);
  v_qty_num NUMERIC;
  v_free_num NUMERIC;
  v_batch_text TEXT;
  v_gross NUMERIC(12,2);
  v_line_disc NUMERIC(12,2);
  v_net NUMERIC(12,2);

  -- Line financials
  v_taxable NUMERIC(12,2);
  v_tax_amt NUMERIC(12,2);
  v_cgst NUMERIC(12,2);
  v_sgst NUMERIC(12,2);
  v_igst NUMERIC(12,2);
  v_line_total NUMERIC(12,2);
  v_safe_bill_disc NUMERIC(12,2);
  v_net_after NUMERIC(12,2);

  -- Aggregates
  v_lines JSONB := '[]'::jsonb;
  v_allocations JSONB := '[]'::jsonb;
  v_total_net NUMERIC(12,2) := 0.00;
  v_bill_discount_type TEXT;
  v_bill_discount_value NUMERIC(12,4);
  v_bill_discount_total NUMERIC(12,2) := 0.00;
  v_actual_bill_discount NUMERIC(12,2) := 0.00;
  v_remaining_discount NUMERIC(12,2);
  v_remaining_net NUMERIC(12,2);
  v_share NUMERIC(12,2);

  v_subtotal NUMERIC(12,2) := 0.00;
  v_discount_total NUMERIC(12,2) := 0.00;
  v_cgst_total NUMERIC(12,2) := 0.00;
  v_sgst_total NUMERIC(12,2) := 0.00;
  v_igst_total NUMERIC(12,2) := 0.00;
  v_pre_round NUMERIC(12,2) := 0.00;
  v_grand_total NUMERIC(12,2) := 0.00;
  v_round_off NUMERIC(12,2) := 0.00;
  v_amount_paid NUMERIC(12,2) := 0.00;

  -- FEFO / per-line chunk financials
  v_remaining INTEGER;
  v_take INTEGER;
  v_take_paid INTEGER;
  v_take_free INTEGER;
  v_paid_left INTEGER;
  v_gross_left NUMERIC(12,2);
  v_ldisc_left NUMERIC(12,2);
  v_bdisc_left NUMERIC(12,2);
  v_taxable_left NUMERIC(12,2);
  v_cgst_left NUMERIC(12,2);
  v_sgst_left NUMERIC(12,2);
  v_igst_left NUMERIC(12,2);
  v_ltotal_left NUMERIC(12,2);
  v_c_gross NUMERIC(12,2);
  v_c_ldisc NUMERIC(12,2);
  v_c_bdisc NUMERIC(12,2);
  v_c_taxable NUMERIC(12,2);
  v_c_cgst NUMERIC(12,2);
  v_c_sgst NUMERIC(12,2);
  v_c_igst NUMERIC(12,2);
  v_c_ltotal NUMERIC(12,2);

  v_line_idx INTEGER;
  v_line JSONB;
  v_line_count INTEGER;
  v_is_interstate BOOLEAN;
  v_fy_code TEXT;
  v_party_name TEXT;
  v_party_gstin TEXT;
  v_party_state TEXT;
  v_party_balance NUMERIC(12,2);
  v_balance_delta NUMERIC(12,2);
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller lacks permission for shop %', p_shop_id
      USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NULL OR TRIM(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Idempotency key is required'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_payment_mode IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: Payment mode is required'
      USING ERRCODE = 'P0002';
  END IF;

  v_fy_code := NULLIF(TRIM(COALESCE(p_fy_code, '')), '');
  IF v_fy_code IS NULL OR v_fy_code !~ '^[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invalid financial year code'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invoice must contain at least one item'
      USING ERRCODE = 'P0002';
  END IF;

  IF jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invoice cannot contain more than 200 line items'
      USING ERRCODE = 'P0002';
  END IF;

  -- Fast-path idempotent replay
  SELECT id, invoice_no, grand_total
  INTO v_existing
  FROM invoices
  WHERE shop_id = p_shop_id
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'invoice_id', v_existing.id,
      'invoice_no', v_existing.invoice_no,
      'grand_total', v_existing.grand_total,
      'idempotent_replay', TRUE
    );
  END IF;

  SELECT id, name, gstin, state_code, address, phone, upi_id, show_brand_footer
  INTO v_shop
  FROM shops
  WHERE id = p_shop_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop % not found', p_shop_id
      USING ERRCODE = 'P0002';
  END IF;

  v_shop_snapshot := jsonb_build_object(
    'name', v_shop.name,
    'gstin', v_shop.gstin,
    'state_code', v_shop.state_code,
    'address', v_shop.address,
    'phone', v_shop.phone,
    'upi_id', v_shop.upi_id,
    'show_brand_footer', v_shop.show_brand_footer
  );

  -- Party snapshot is server-authoritative when a party_id is supplied.
  v_party_name := COALESCE(NULLIF(TRIM(COALESCE(p_party_name, '')), ''), 'Walk-in Cash');
  v_party_gstin := NULLIF(UPPER(TRIM(COALESCE(p_party_gstin, ''))), '');
  v_party_state := NULLIF(TRIM(COALESCE(p_party_state_code, '')), '');

  IF p_party_id IS NOT NULL THEN
    SELECT id, name, gstin, state_code
    INTO v_party
    FROM parties
    WHERE id = p_party_id AND shop_id = p_shop_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Party % not found in shop', p_party_id
        USING ERRCODE = 'P0002';
    END IF;

    v_party_name := v_party.name;
    v_party_gstin := NULLIF(UPPER(TRIM(COALESCE(v_party.gstin, ''))), '');
    v_party_state := COALESCE(NULLIF(TRIM(COALESCE(v_party.state_code, '')), ''), v_shop.state_code);
  ELSE
    v_party_state := COALESCE(v_party_state, v_shop.state_code);
  END IF;

  v_is_interstate := (v_party_state <> v_shop.state_code);

  -- Bill-level discount input validation
  v_bill_discount_type := NULLIF(LOWER(TRIM(COALESCE(p_bill_discount_type, ''))), '');
  v_bill_discount_value := COALESCE(p_bill_discount_value, 0);

  IF v_bill_discount_type IS NOT NULL
     AND v_bill_discount_type NOT IN ('percent', 'flat') THEN
    RAISE EXCEPTION 'INVALID_INPUT: Bill discount type must be percent or flat'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_bill_discount_type IS NOT NULL THEN
    IF v_bill_discount_value < 0 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Bill discount cannot be negative'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_bill_discount_type = 'percent' AND v_bill_discount_value > 100 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Bill discount percent cannot exceed 100'
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  -- Pass A: validate items/products and compute gross -> line-discount net.
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF v_item IS NULL OR jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'INVALID_INPUT: Each invoice item must be an object'
        USING ERRCODE = 'P0002';
    END IF;

    IF (v_item->>'product_id') IS NULL
       OR (v_item->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'INVALID_INPUT: Invalid product id'
        USING ERRCODE = 'P0002';
    END IF;

    SELECT * INTO v_product
    FROM products
    WHERE id = (v_item->>'product_id')::UUID
      AND shop_id = p_shop_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Product % not found in shop', v_item->>'product_id'
        USING ERRCODE = 'P0002';
    END IF;

    v_qty_num := (v_item->>'qty_base')::NUMERIC;
    IF v_qty_num IS NULL OR v_qty_num < 0 OR v_qty_num <> TRUNC(v_qty_num)
       OR v_qty_num > 1000000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Quantity must be a non-negative integer for product %', v_product.name
        USING ERRCODE = 'P0002';
    END IF;
    v_qty_paid := v_qty_num::INTEGER;

    v_free_num := COALESCE((v_item->>'free_qty_base')::NUMERIC, 0);
    IF v_free_num < 0 OR v_free_num <> TRUNC(v_free_num)
       OR v_free_num > 1000000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Free quantity must be a non-negative integer for product %', v_product.name
        USING ERRCODE = 'P0002';
    END IF;
    v_qty_free := v_free_num::INTEGER;

    IF v_qty_paid + v_qty_free <= 0 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Billed or free quantity must be positive for product %', v_product.name
        USING ERRCODE = 'P0002';
    END IF;

    v_rate := ROUND(COALESCE((v_item->>'unit_rate_base')::NUMERIC, 0), 4);
    IF v_rate < 0 OR v_rate > 99999999 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Unit rate must be non-negative for product %', v_product.name
        USING ERRCODE = 'P0002';
    END IF;

    v_discount_pct := ROUND(COALESCE((v_item->>'discount_percent')::NUMERIC, 0), 2);
    IF v_discount_pct < 0 OR v_discount_pct > 100 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Discount percent must be between 0 and 100 for product %', v_product.name
        USING ERRCODE = 'P0002';
    END IF;

    v_batch_text := NULLIF(TRIM(COALESCE(v_item->>'batch_id', '')), '');
    IF v_batch_text IS NOT NULL
       AND v_batch_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'INVALID_INPUT: Invalid batch id for product %', v_product.name
        USING ERRCODE = 'P0002';
    END IF;

    v_gross := ROUND(v_qty_paid * v_rate, 2);
    v_line_disc := ROUND(v_gross * (v_discount_pct / 100.0), 2);
    v_net := v_gross - v_line_disc;
    v_total_net := v_total_net + v_net;

    v_lines := v_lines || jsonb_build_object(
      'product_id', v_product.id,
      'batch_id', v_batch_text,
      'name', v_product.name,
      'hsn', v_product.hsn_code,
      'gst_rate', v_product.gst_rate,
      'tax_mode', v_product.tax_mode,
      'qty_paid', v_qty_paid,
      'qty_free', v_qty_free,
      'rate', v_rate,
      'discount_pct', v_discount_pct,
      'gross', v_gross,
      'line_discount', v_line_disc,
      'net', v_net
    );
  END LOOP;

  -- Pass B: bill-level discount + allocation + per-line tax.
  IF v_bill_discount_type = 'percent' THEN
    v_bill_discount_total := ROUND(v_total_net * (v_bill_discount_value / 100.0), 2);
  ELSIF v_bill_discount_type = 'flat' THEN
    v_bill_discount_total := LEAST(ROUND(v_bill_discount_value, 2), v_total_net);
  ELSE
    v_bill_discount_total := 0.00;
  END IF;

  v_remaining_discount := v_bill_discount_total;
  v_remaining_net := v_total_net;
  v_line_count := jsonb_array_length(v_lines);

  FOR v_line_idx IN 0 .. v_line_count - 1 LOOP
    v_line := v_lines -> v_line_idx;
    v_net := (v_line->>'net')::NUMERIC;
    v_share := 0.00;

    IF v_net > 0 AND v_remaining_discount > 0 THEN
      IF v_remaining_net - v_net <= 0 THEN
        v_share := LEAST(v_remaining_discount, v_net);
      ELSE
        v_share := LEAST(
          ROUND(v_remaining_discount * v_net / v_remaining_net, 2),
          v_net,
          v_remaining_discount
        );
      END IF;
      v_remaining_discount := v_remaining_discount - v_share;
    END IF;
    v_remaining_net := v_remaining_net - v_net;

    v_allocations := v_allocations || to_jsonb(v_share);
  END LOOP;

  FOR v_line_idx IN 0 .. v_line_count - 1 LOOP
    v_line := v_lines -> v_line_idx;
    v_net := (v_line->>'net')::NUMERIC;
    v_safe_bill_disc := LEAST(
      ROUND((v_allocations ->> v_line_idx)::NUMERIC, 2),
      v_net
    );
    v_actual_bill_discount := v_actual_bill_discount + v_safe_bill_disc;
    v_net_after := v_net - v_safe_bill_disc;

    IF (v_line->>'tax_mode') = 'inclusive' THEN
      v_taxable := ROUND(
        v_net_after / (1.0 + ((v_line->>'gst_rate')::NUMERIC / 100.0)),
        2
      );
      v_tax_amt := v_net_after - v_taxable;
    ELSE
      v_taxable := v_net_after;
      v_tax_amt := ROUND(v_taxable * ((v_line->>'gst_rate')::NUMERIC / 100.0), 2);
    END IF;

    IF v_is_interstate THEN
      v_cgst := 0.00;
      v_sgst := 0.00;
      v_igst := v_tax_amt;
    ELSE
      v_cgst := ROUND(v_tax_amt / 2.0, 2);
      v_sgst := v_tax_amt - v_cgst;
      v_igst := 0.00;
    END IF;
    v_line_total := v_taxable + v_cgst + v_sgst + v_igst;

    v_lines := jsonb_set(v_lines, ARRAY[v_line_idx::TEXT], v_line || jsonb_build_object(
      'bill_discount', v_safe_bill_disc,
      'taxable', v_taxable,
      'cgst', v_cgst,
      'sgst', v_sgst,
      'igst', v_igst,
      'line_total', v_line_total
    ));

    v_subtotal := v_subtotal + v_taxable;
    v_discount_total := v_discount_total + (v_line->>'line_discount')::NUMERIC + v_safe_bill_disc;
    v_cgst_total := v_cgst_total + v_cgst;
    v_sgst_total := v_sgst_total + v_sgst;
    v_igst_total := v_igst_total + v_igst;
  END LOOP;

  -- Server-authoritative round-off and amount-paid bounds.
  v_pre_round := v_subtotal + v_cgst_total + v_sgst_total + v_igst_total;
  v_grand_total := ROUND(v_pre_round, 0);
  v_round_off := v_grand_total - v_pre_round;

  v_amount_paid := ROUND(COALESCE(p_amount_paid, 0), 2);
  IF v_amount_paid < 0 OR v_amount_paid > v_grand_total THEN
    RAISE EXCEPTION 'INVALID_INPUT: Amount paid must be between 0 and grand total %', v_grand_total
      USING ERRCODE = 'P0002';
  END IF;

  -- Sequence allocation
  INSERT INTO shop_sequences (shop_id, fy_code)
  VALUES (p_shop_id, v_fy_code)
  ON CONFLICT (shop_id, fy_code) DO NOTHING;

  SELECT * INTO v_seq
  FROM shop_sequences
  WHERE shop_id = p_shop_id AND fy_code = v_fy_code
  FOR UPDATE;

  v_next_no := v_seq.last_invoice_no + 1;
  v_invoice_no := v_seq.invoice_prefix || '-' || v_fy_code || '-' || LPAD(v_next_no::TEXT, 5, '0');

  UPDATE shop_sequences
  SET last_invoice_no = v_next_no
  WHERE shop_id = p_shop_id AND fy_code = v_fy_code;

  INSERT INTO invoices (
    shop_id, invoice_no, draft_client_id, idempotency_key,
    party_id, party_name_snapshot, party_gstin_snapshot, party_state_code,
    shop_snapshot, invoice_date, payment_mode, amount_paid,
    subtotal, discount_total, cgst_total, sgst_total, igst_total,
    round_off, grand_total, status, created_by
  )
  VALUES (
    p_shop_id, v_invoice_no, p_draft_client_id, p_idempotency_key,
    p_party_id, v_party_name, v_party_gstin, v_party_state,
    v_shop_snapshot, COALESCE(p_invoice_date, CURRENT_DATE), p_payment_mode,
    v_amount_paid, v_subtotal, v_discount_total, v_cgst_total, v_sgst_total,
    v_igst_total, v_round_off, v_grand_total, 'posted', v_caller_id
  )
  ON CONFLICT (shop_id, idempotency_key) DO NOTHING
  RETURNING id INTO v_invoice_id;

  IF v_invoice_id IS NULL THEN
    SELECT id, invoice_no, grand_total
    INTO v_existing
    FROM invoices
    WHERE shop_id = p_shop_id AND idempotency_key = p_idempotency_key;

    RETURN jsonb_build_object(
      'invoice_id', v_existing.id,
      'invoice_no', v_existing.invoice_no,
      'grand_total', v_existing.grand_total,
      'idempotent_replay', TRUE
    );
  END IF;

  -- Pass C: stock deduction (explicit batch or FEFO) + invoice line rows.
  FOR v_line_idx IN 0 .. v_line_count - 1 LOOP
    v_line := v_lines -> v_line_idx;
    v_qty_paid := (v_line->>'qty_paid')::INTEGER;
    v_qty_free := (v_line->>'qty_free')::INTEGER;
    v_needed := v_qty_paid + v_qty_free;
    v_rate := (v_line->>'rate')::NUMERIC;
    v_discount_pct := (v_line->>'discount_pct')::NUMERIC;
    v_batch_text := v_line->>'batch_id';

    IF v_batch_text IS NOT NULL THEN
      SELECT * INTO v_batch
      FROM batches
      WHERE id = v_batch_text::UUID
        AND shop_id = p_shop_id
        AND product_id = (v_line->>'product_id')::UUID
        AND is_active = TRUE
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Batch % not found', v_batch_text
          USING ERRCODE = 'P0002';
      END IF;

      IF v_batch.expiry_date IS NOT NULL AND v_batch.expiry_date < CURRENT_DATE THEN
        RAISE EXCEPTION 'EXPIRED_BATCH: Batch % expired on %', v_batch.batch_no, v_batch.expiry_date
          USING ERRCODE = 'P0003';
      END IF;

      IF v_batch.qty_available_base < v_needed THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Batch % has %, needs %',
          v_batch.batch_no, v_batch.qty_available_base, v_needed
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE batches
      SET qty_available_base = qty_available_base - v_needed,
          updated_at = NOW()
      WHERE id = v_batch.id;

      INSERT INTO invoice_items (
        invoice_id, product_id, batch_id, product_name_snapshot, hsn_snapshot,
        qty_base, free_qty_base, unit_rate_base, discount_percent,
        bill_discount_amount, gst_rate,
        taxable_value, cgst, sgst, igst, line_total
      )
      VALUES (
        v_invoice_id, (v_line->>'product_id')::UUID, v_batch.id,
        v_line->>'name', v_line->>'hsn',
        v_qty_paid, v_qty_free, v_rate, v_discount_pct,
        (v_line->>'bill_discount')::NUMERIC, (v_line->>'gst_rate')::NUMERIC,
        (v_line->>'taxable')::NUMERIC, (v_line->>'cgst')::NUMERIC,
        (v_line->>'sgst')::NUMERIC, (v_line->>'igst')::NUMERIC,
        (v_line->>'line_total')::NUMERIC
      );
    ELSE
      v_remaining := v_needed;
      v_paid_left := v_qty_paid;
      v_gross_left := (v_line->>'gross')::NUMERIC;
      v_ldisc_left := (v_line->>'line_discount')::NUMERIC;
      v_bdisc_left := (v_line->>'bill_discount')::NUMERIC;
      v_taxable_left := (v_line->>'taxable')::NUMERIC;
      v_cgst_left := (v_line->>'cgst')::NUMERIC;
      v_sgst_left := (v_line->>'sgst')::NUMERIC;
      v_igst_left := (v_line->>'igst')::NUMERIC;
      v_ltotal_left := (v_line->>'line_total')::NUMERIC;

      FOR v_batch IN
        SELECT *
        FROM batches
        WHERE shop_id = p_shop_id
          AND product_id = (v_line->>'product_id')::UUID
          AND is_active = TRUE
          AND qty_available_base > 0
          AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
        ORDER BY expiry_date ASC NULLS LAST, created_at ASC
        FOR UPDATE
      LOOP
        EXIT WHEN v_remaining <= 0;

        v_take := LEAST(v_batch.qty_available_base, v_remaining);
        v_take_paid := LEAST(v_paid_left, v_take);
        v_take_free := v_take - v_take_paid;

        IF v_take_paid <= 0 THEN
          -- Free-only spill row: zero financials, stock still restored on void.
          v_c_gross := 0.00;
          v_c_ldisc := 0.00;
          v_c_bdisc := 0.00;
          v_c_taxable := 0.00;
          v_c_cgst := 0.00;
          v_c_sgst := 0.00;
          v_c_igst := 0.00;
          v_c_ltotal := 0.00;
        ELSIF v_take_paid >= v_paid_left THEN
          -- Final paid chunk absorbs all remaining rounded financial values.
          v_c_gross := v_gross_left;
          v_c_ldisc := v_ldisc_left;
          v_c_bdisc := v_bdisc_left;
          v_c_taxable := v_taxable_left;
          v_c_cgst := v_cgst_left;
          v_c_sgst := v_sgst_left;
          v_c_igst := v_igst_left;
          v_c_ltotal := v_ltotal_left;
        ELSE
          v_c_gross := ROUND(v_gross_left * v_take_paid / v_paid_left, 2);
          v_c_ldisc := ROUND(v_ldisc_left * v_take_paid / v_paid_left, 2);
          v_c_bdisc := ROUND(v_bdisc_left * v_take_paid / v_paid_left, 2);
          v_c_taxable := ROUND(v_taxable_left * v_take_paid / v_paid_left, 2);
          v_c_cgst := ROUND(v_cgst_left * v_take_paid / v_paid_left, 2);
          v_c_sgst := ROUND(v_sgst_left * v_take_paid / v_paid_left, 2);
          v_c_igst := ROUND(v_igst_left * v_take_paid / v_paid_left, 2);
          v_c_ltotal := ROUND(v_ltotal_left * v_take_paid / v_paid_left, 2);
        END IF;

        v_paid_left := v_paid_left - v_take_paid;
        v_gross_left := v_gross_left - v_c_gross;
        v_ldisc_left := v_ldisc_left - v_c_ldisc;
        v_bdisc_left := v_bdisc_left - v_c_bdisc;
        v_taxable_left := v_taxable_left - v_c_taxable;
        v_cgst_left := v_cgst_left - v_c_cgst;
        v_sgst_left := v_sgst_left - v_c_sgst;
        v_igst_left := v_igst_left - v_c_igst;
        v_ltotal_left := v_ltotal_left - v_c_ltotal;

        UPDATE batches
        SET qty_available_base = qty_available_base - v_take,
            updated_at = NOW()
        WHERE id = v_batch.id;

        INSERT INTO invoice_items (
          invoice_id, product_id, batch_id, product_name_snapshot, hsn_snapshot,
          qty_base, free_qty_base, unit_rate_base, discount_percent,
          bill_discount_amount, gst_rate,
          taxable_value, cgst, sgst, igst, line_total
        )
        VALUES (
          v_invoice_id, (v_line->>'product_id')::UUID, v_batch.id,
          v_line->>'name', v_line->>'hsn',
          v_take_paid, v_take_free, v_rate, v_discount_pct,
          v_c_bdisc, (v_line->>'gst_rate')::NUMERIC,
          v_c_taxable, v_c_cgst, v_c_sgst, v_c_igst, v_c_ltotal
        );

        v_remaining := v_remaining - v_take;
      END LOOP;

      IF v_remaining > 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Product % short by % base units',
          v_line->>'name', v_remaining
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END LOOP;

  IF p_party_id IS NOT NULL THEN
    SELECT current_balance INTO v_party_balance
    FROM parties
    WHERE id = p_party_id AND shop_id = p_shop_id
    FOR UPDATE;

    v_balance_delta := v_grand_total - v_amount_paid;
    v_party_balance := v_party_balance + v_balance_delta;

    UPDATE parties
    SET current_balance = v_party_balance,
        updated_at = NOW()
    WHERE id = p_party_id;

    INSERT INTO ledger_entries (
      shop_id, party_id, ref_type, ref_id, debit, credit, running_balance, notes, created_by
    )
    VALUES (
      p_shop_id, p_party_id, 'invoice', v_invoice_id,
      v_grand_total, v_amount_paid, v_party_balance,
      'Sale Invoice ' || v_invoice_no, v_caller_id
    );
  END IF;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'create_sale_invoice', 'invoice', v_invoice_id,
    jsonb_build_object(
      'invoice_no', v_invoice_no,
      'grand_total', v_grand_total,
      'bill_discount', v_actual_bill_discount
    )
  );

  RETURN jsonb_build_object(
    'invoice_id', v_invoice_id,
    'invoice_no', v_invoice_no,
    'grand_total', v_grand_total,
    'idempotent_replay', FALSE
  );
END;
$$;

-- ============================================================================
-- 5. submit_b2b_order: only valid (non-expired) batches influence pricing
-- ============================================================================

CREATE OR REPLACE FUNCTION submit_b2b_order(
  p_shop_slug TEXT,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_items JSONB,
  p_gps_lat DOUBLE PRECISION DEFAULT NULL,
  p_gps_lng DOUBLE PRECISION DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_shop_id UUID;
  v_recent_count INTEGER;
  v_item JSONB;
  v_product_id UUID;
  v_qty INTEGER;
  v_sale_rate NUMERIC(12,2);
  v_estimated_total NUMERIC(12,2) := 0.00;
  v_validated_items JSONB := '[]'::jsonb;
  v_order_id UUID;
BEGIN
  SELECT id INTO v_shop_id
  FROM shops
  WHERE slug = p_shop_slug;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop slug % not found', p_shop_slug
      USING ERRCODE = 'P0002';
  END IF;

  IF p_customer_name IS NULL OR LENGTH(TRIM(p_customer_name)) < 2 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Customer name is required'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_customer_phone IS NULL OR LENGTH(TRIM(p_customer_phone)) < 6 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Customer phone is required'
      USING ERRCODE = 'P0002';
  END IF;

  -- Anti-spam guard: max 5 orders per customer_phone per shop within 15 minutes
  SELECT COUNT(*) INTO v_recent_count
  FROM sales_orders
  WHERE shop_id = v_shop_id
    AND customer_phone = TRIM(p_customer_phone)
    AND created_at >= NOW() - INTERVAL '15 minutes';

  IF v_recent_count >= 5 THEN
    RAISE EXCEPTION 'RATE_LIMIT_EXCEEDED: Too many orders from this phone number. Please try again after 15 minutes.'
      USING ERRCODE = 'P0005';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Order must contain at least one item'
      USING ERRCODE = 'P0002';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF v_item IS NULL OR jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'INVALID_INPUT: Each order item must be an object'
        USING ERRCODE = 'P0002';
    END IF;

    IF (v_item->>'product_id') IS NULL
       OR (v_item->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'INVALID_INPUT: Invalid product id'
        USING ERRCODE = 'P0002';
    END IF;

    v_product_id := (v_item->>'product_id')::UUID;
    v_qty := (v_item->>'qty_base')::INTEGER;

    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 1000000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Quantity must be a positive integer'
        USING ERRCODE = 'P0002';
    END IF;

    -- Only active, non-expired batches may price a public-catalog order.
    SELECT MAX(b.sale_rate)
    INTO v_sale_rate
    FROM products p
    JOIN batches b
      ON b.product_id = p.id
      AND b.shop_id = v_shop_id
      AND b.is_active = TRUE
      AND b.qty_available_base > 0
      AND (b.expiry_date IS NULL OR b.expiry_date >= CURRENT_DATE)
    WHERE p.id = v_product_id
      AND p.shop_id = v_shop_id
      AND p.is_public_catalog = TRUE
    GROUP BY p.id;

    IF v_sale_rate IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Product % is unavailable or out of stock', v_product_id
        USING ERRCODE = 'P0002';
    END IF;

    v_estimated_total := v_estimated_total + ROUND(v_qty * v_sale_rate, 2);
    v_validated_items := v_validated_items || jsonb_build_object(
      'product_id', v_product_id,
      'qty_base', v_qty,
      'unit_rate', v_sale_rate
    );
  END LOOP;

  INSERT INTO sales_orders (
    shop_id, order_source, party_id, customer_name, customer_phone,
    items_json, estimated_total, status, gps_lat, gps_lng, created_by
  )
  VALUES (
    v_shop_id, 'b2b_catalog', NULL, TRIM(p_customer_name), TRIM(p_customer_phone),
    v_validated_items, v_estimated_total, 'pending', p_gps_lat, p_gps_lng, auth.uid()
  )
  RETURNING id INTO v_order_id;

  RETURN jsonb_build_object(
    'order_id', v_order_id,
    'estimated_total', v_estimated_total,
    'status', 'pending'
  );
END;
$$;
