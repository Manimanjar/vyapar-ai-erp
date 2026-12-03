-- VyaparAI ERP Security Hardening, Immutability Triggers & Settings
-- Author: Mani PP

-- ============================================================================
-- 1. Shop Snapshot on Invoices & Printer Settings on Shops
-- ============================================================================

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS shop_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS printer_paper_width INTEGER NOT NULL DEFAULT 80
    CHECK (printer_paper_width IN (58, 80)),
  ADD COLUMN IF NOT EXISTS auto_print_pos BOOLEAN NOT NULL DEFAULT FALSE;

-- ============================================================================
-- 2. Encrypted BYOK AI Settings Vault (Service-Role Only)
-- ============================================================================

CREATE TABLE IF NOT EXISTS shop_ai_settings (
  shop_id UUID PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('gemini', 'openrouter', 'groq', 'custom')),
  base_url TEXT,
  model TEXT NOT NULL,
  encrypted_api_key TEXT,
  iv TEXT,
  key_last4 TEXT,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE shop_ai_settings ENABLE ROW LEVEL SECURITY;

-- Zero direct client SELECT/INSERT/UPDATE/DELETE policies on shop_ai_settings.
-- Only service_role Edge Functions may read or mutate encrypted_api_key.

-- ============================================================================
-- 3. Immutability & Anti-Tamper Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION prevent_immutable_modification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_RECORD: % on % is strictly prohibited', TG_OP, TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION prevent_immutable_modification();

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_immutable_modification();

DROP TRIGGER IF EXISTS trg_credit_notes_immutable ON credit_notes;
CREATE TRIGGER trg_credit_notes_immutable
  BEFORE UPDATE OR DELETE ON credit_notes
  FOR EACH ROW
  EXECUTE FUNCTION prevent_immutable_modification();

DROP TRIGGER IF EXISTS trg_invoice_items_immutable ON invoice_items;
CREATE TRIGGER trg_invoice_items_immutable
  BEFORE UPDATE OR DELETE ON invoice_items
  FOR EACH ROW
  EXECUTE FUNCTION prevent_immutable_modification();

CREATE OR REPLACE FUNCTION guard_invoice_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: Deleting invoices is strictly prohibited'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Allow ONLY posted -> voided transition, or internal total population right after insert?
    -- Note: create_sale_invoice updates totals inside the same transaction when grand_total = 0.00
    -- Forbid any post-creation tamper once status is voided or totals are already set.
    IF OLD.status = 'voided' THEN
      RAISE EXCEPTION 'IMMUTABLE_RECORD: Voided invoice % cannot be modified', OLD.invoice_no
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status = 'voided' AND OLD.status = 'posted' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
        OR NEW.invoice_no IS DISTINCT FROM OLD.invoice_no
        OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
        OR NEW.party_id IS DISTINCT FROM OLD.party_id
        OR NEW.party_name_snapshot IS DISTINCT FROM OLD.party_name_snapshot
        OR NEW.party_gstin_snapshot IS DISTINCT FROM OLD.party_gstin_snapshot
        OR NEW.party_state_code IS DISTINCT FROM OLD.party_state_code
        OR NEW.shop_snapshot IS DISTINCT FROM OLD.shop_snapshot
        OR NEW.invoice_date IS DISTINCT FROM OLD.invoice_date
        OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
        OR NEW.discount_total IS DISTINCT FROM OLD.discount_total
        OR NEW.cgst_total IS DISTINCT FROM OLD.cgst_total
        OR NEW.sgst_total IS DISTINCT FROM OLD.sgst_total
        OR NEW.igst_total IS DISTINCT FROM OLD.igst_total
        OR NEW.round_off IS DISTINCT FROM OLD.round_off
        OR NEW.grand_total IS DISTINCT FROM OLD.grand_total
        OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
        OR NEW.amount_paid IS DISTINCT FROM OLD.amount_paid
        OR NEW.created_by IS DISTINCT FROM OLD.created_by
        OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'IMMUTABLE_RECORD: Only status may change from posted to voided on invoice %', OLD.invoice_no
          USING ERRCODE = '42501';
      END IF;
      RETURN NEW;
    END IF;

    -- Allow initial total finalization only when OLD.grand_total = 0.00 and OLD.subtotal = 0.00
    IF OLD.subtotal = 0.00 AND OLD.grand_total = 0.00 AND NEW.status = 'posted' THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'IMMUTABLE_RECORD: Invoice % cannot be edited after posting', OLD.invoice_no
      USING ERRCODE = '42501';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoices_guard ON invoices;
CREATE TRIGGER trg_invoices_guard
  BEFORE UPDATE OR DELETE ON invoices
  FOR EACH ROW
  EXECUTE FUNCTION guard_invoice_mutation();

-- ============================================================================
-- 4. Anti-Privilege Escalation Trigger on users_roles
-- ============================================================================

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
  -- Allow service-level migrations/SQL console when auth.uid() is NULL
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

DROP TRIGGER IF EXISTS trg_users_roles_escalation ON users_roles;
CREATE TRIGGER trg_users_roles_escalation
  BEFORE INSERT OR UPDATE OR DELETE ON users_roles
  FOR EACH ROW
  EXECUTE FUNCTION guard_users_roles_escalation();

-- ============================================================================
-- 5. Update create_sale_invoice to Freeze shop_snapshot
-- ============================================================================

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
  p_items JSONB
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
  v_existing RECORD;
  v_seq RECORD;
  v_next_no INTEGER;
  v_invoice_no TEXT;
  v_invoice_id UUID;
  v_item JSONB;
  v_product RECORD;
  v_batch RECORD;
  v_qty_base INTEGER;
  v_free_qty_base INTEGER;
  v_needed INTEGER;
  v_remaining INTEGER;
  v_take INTEGER;
  v_take_paid INTEGER;
  v_take_free INTEGER;
  v_unit_rate NUMERIC(12,4);
  v_discount_pct NUMERIC(5,2);
  v_gross NUMERIC(12,2);
  v_discount_amt NUMERIC(12,2);
  v_taxable NUMERIC(12,2);
  v_tax_amt NUMERIC(12,2);
  v_cgst NUMERIC(12,2);
  v_sgst NUMERIC(12,2);
  v_igst NUMERIC(12,2);
  v_line_total NUMERIC(12,2);
  v_is_interstate BOOLEAN;
  v_subtotal NUMERIC(12,2) := 0.00;
  v_discount_total NUMERIC(12,2) := 0.00;
  v_cgst_total NUMERIC(12,2) := 0.00;
  v_sgst_total NUMERIC(12,2) := 0.00;
  v_igst_total NUMERIC(12,2) := 0.00;
  v_grand_total NUMERIC(12,2) := 0.00;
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

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invoice must contain at least one item'
      USING ERRCODE = 'P0002';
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

  v_is_interstate := (
    p_party_state_code IS NOT NULL
    AND p_party_state_code <> ''
    AND p_party_state_code <> v_shop.state_code
  );

  INSERT INTO shop_sequences (shop_id, fy_code)
  VALUES (p_shop_id, p_fy_code)
  ON CONFLICT (shop_id, fy_code) DO NOTHING;

  SELECT * INTO v_seq
  FROM shop_sequences
  WHERE shop_id = p_shop_id AND fy_code = p_fy_code
  FOR UPDATE;

  v_next_no := v_seq.last_invoice_no + 1;
  v_invoice_no := v_seq.invoice_prefix || '-' || p_fy_code || '-' || LPAD(v_next_no::TEXT, 5, '0');

  UPDATE shop_sequences
  SET last_invoice_no = v_next_no
  WHERE shop_id = p_shop_id AND fy_code = p_fy_code;

  INSERT INTO invoices (
    shop_id, invoice_no, draft_client_id, idempotency_key,
    party_id, party_name_snapshot, party_gstin_snapshot, party_state_code,
    shop_snapshot, invoice_date, payment_mode, amount_paid, round_off, status, created_by
  )
  VALUES (
    p_shop_id, v_invoice_no, p_draft_client_id, p_idempotency_key,
    p_party_id, p_party_name, p_party_gstin, p_party_state_code,
    v_shop_snapshot, COALESCE(p_invoice_date, CURRENT_DATE), p_payment_mode,
    COALESCE(p_amount_paid, 0.00), COALESCE(p_round_off, 0.00),
    'posted', v_caller_id
  )
  RETURNING id INTO v_invoice_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_product
    FROM products
    WHERE id = (v_item->>'product_id')::UUID
      AND shop_id = p_shop_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Product % not found in shop', v_item->>'product_id'
        USING ERRCODE = 'P0002';
    END IF;

    v_qty_base := (v_item->>'qty_base')::INTEGER;
    v_free_qty_base := COALESCE((v_item->>'free_qty_base')::INTEGER, 0);
    v_unit_rate := (v_item->>'unit_rate_base')::NUMERIC(12,4);
    v_discount_pct := COALESCE((v_item->>'discount_percent')::NUMERIC(5,2), 0.00);
    v_needed := v_qty_base + v_free_qty_base;

    IF v_qty_base <= 0 OR v_free_qty_base < 0 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Invalid quantities for product %', v_product.name
        USING ERRCODE = 'P0002';
    END IF;

    IF (v_item->>'batch_id') IS NOT NULL AND (v_item->>'batch_id') <> '' THEN
      SELECT * INTO v_batch
      FROM batches
      WHERE id = (v_item->>'batch_id')::UUID
        AND shop_id = p_shop_id
        AND product_id = v_product.id
        AND is_active = TRUE
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Batch % not found', v_item->>'batch_id'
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

      v_gross := ROUND(v_qty_base * v_unit_rate, 2);
      v_discount_amt := ROUND(v_gross * (v_discount_pct / 100.0), 2);
      IF v_product.tax_mode = 'inclusive' THEN
        v_taxable := ROUND((v_gross - v_discount_amt) / (1.0 + (v_product.gst_rate / 100.0)), 2);
        v_tax_amt := (v_gross - v_discount_amt) - v_taxable;
      ELSE
        v_taxable := v_gross - v_discount_amt;
        v_tax_amt := ROUND(v_taxable * (v_product.gst_rate / 100.0), 2);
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

      INSERT INTO invoice_items (
        invoice_id, product_id, batch_id, product_name_snapshot, hsn_snapshot,
        qty_base, free_qty_base, unit_rate_base, discount_percent, gst_rate,
        taxable_value, cgst, sgst, igst, line_total
      )
      VALUES (
        v_invoice_id, v_product.id, v_batch.id, v_product.name, v_product.hsn_code,
        v_qty_base, v_free_qty_base, v_unit_rate, v_discount_pct, v_product.gst_rate,
        v_taxable, v_cgst, v_sgst, v_igst, v_line_total
      );

      v_subtotal := v_subtotal + v_taxable;
      v_discount_total := v_discount_total + v_discount_amt;
      v_cgst_total := v_cgst_total + v_cgst;
      v_sgst_total := v_sgst_total + v_sgst;
      v_igst_total := v_igst_total + v_igst;
    ELSE
      v_remaining := v_needed;

      FOR v_batch IN
        SELECT *
        FROM batches
        WHERE shop_id = p_shop_id
          AND product_id = v_product.id
          AND is_active = TRUE
          AND qty_available_base > 0
          AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
        ORDER BY expiry_date ASC NULLS LAST, created_at ASC
        FOR UPDATE
      LOOP
        EXIT WHEN v_remaining <= 0;

        v_take := LEAST(v_batch.qty_available_base, v_remaining);
        v_take_paid := LEAST(v_qty_base, v_take);
        v_take_free := v_take - v_take_paid;
        v_qty_base := v_qty_base - v_take_paid;
        v_remaining := v_remaining - v_take;

        UPDATE batches
        SET qty_available_base = qty_available_base - v_take,
            updated_at = NOW()
        WHERE id = v_batch.id;

        IF v_take_paid > 0 OR v_take_free > 0 THEN
          v_gross := ROUND(v_take_paid * v_unit_rate, 2);
          v_discount_amt := ROUND(v_gross * (v_discount_pct / 100.0), 2);
          IF v_product.tax_mode = 'inclusive' THEN
            v_taxable := ROUND((v_gross - v_discount_amt) / (1.0 + (v_product.gst_rate / 100.0)), 2);
            v_tax_amt := (v_gross - v_discount_amt) - v_taxable;
          ELSE
            v_taxable := v_gross - v_discount_amt;
            v_tax_amt := ROUND(v_taxable * (v_product.gst_rate / 100.0), 2);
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

          INSERT INTO invoice_items (
            invoice_id, product_id, batch_id, product_name_snapshot, hsn_snapshot,
            qty_base, free_qty_base, unit_rate_base, discount_percent, gst_rate,
            taxable_value, cgst, sgst, igst, line_total
          )
          VALUES (
            v_invoice_id, v_product.id, v_batch.id, v_product.name, v_product.hsn_code,
            GREATEST(v_take_paid, 1), v_take_free, v_unit_rate, v_discount_pct, v_product.gst_rate,
            v_taxable, v_cgst, v_sgst, v_igst, v_line_total
          );

          v_subtotal := v_subtotal + v_taxable;
          v_discount_total := v_discount_total + v_discount_amt;
          v_cgst_total := v_cgst_total + v_cgst;
          v_sgst_total := v_sgst_total + v_sgst;
          v_igst_total := v_igst_total + v_igst;
        END IF;
      END LOOP;

      IF v_remaining > 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Product % short by % base units',
          v_product.name, v_remaining
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END LOOP;

  v_grand_total := v_subtotal + v_cgst_total + v_sgst_total + v_igst_total + COALESCE(p_round_off, 0.00);

  UPDATE invoices
  SET subtotal = v_subtotal,
      discount_total = v_discount_total,
      cgst_total = v_cgst_total,
      sgst_total = v_sgst_total,
      igst_total = v_igst_total,
      grand_total = v_grand_total
  WHERE id = v_invoice_id;

  IF p_party_id IS NOT NULL THEN
    SELECT current_balance INTO v_party_balance
    FROM parties
    WHERE id = p_party_id AND shop_id = p_shop_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Party % not found in shop', p_party_id
        USING ERRCODE = 'P0002';
    END IF;

    v_balance_delta := v_grand_total - COALESCE(p_amount_paid, 0.00);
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
      v_grand_total, COALESCE(p_amount_paid, 0.00), v_party_balance,
      'Sale Invoice ' || v_invoice_no, v_caller_id
    );
  END IF;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'create_sale_invoice', 'invoice', v_invoice_id,
    jsonb_build_object('invoice_no', v_invoice_no, 'grand_total', v_grand_total)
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
-- 6. Update submit_b2b_order with 15-Minute Anti-Spam Rate Limit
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

  -- Anti-spam guard: max 5 orders per customer_phone per shop within 15 minutes
  SELECT COUNT(*) INTO v_recent_count
  FROM sales_orders
  WHERE shop_id = v_shop_id
    AND customer_phone = p_customer_phone
    AND created_at >= NOW() - INTERVAL '15 minutes';

  IF v_recent_count >= 5 THEN
    RAISE EXCEPTION 'RATE_LIMIT_EXCEEDED: Too many orders from this phone number. Please try again after 15 minutes.'
      USING ERRCODE = 'P0005';
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Order must contain at least one item'
      USING ERRCODE = 'P0002';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := (v_item->>'product_id')::UUID;
    v_qty := (v_item->>'qty_base')::INTEGER;

    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Quantity must be positive'
        USING ERRCODE = 'P0002';
    END IF;

    SELECT COALESCE(MAX(b.sale_rate), 0.00)
    INTO v_sale_rate
    FROM products p
    LEFT JOIN batches b
      ON b.product_id = p.id
      AND b.shop_id = v_shop_id
      AND b.is_active = TRUE
    WHERE p.id = v_product_id
      AND p.shop_id = v_shop_id
      AND p.is_public_catalog = TRUE
    GROUP BY p.id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Product % is not available in public catalog', v_product_id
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
    v_shop_id, 'b2b_catalog', NULL, p_customer_name, p_customer_phone,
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
