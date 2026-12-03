-- VyaparAI ERP Row-Level Security Policies & Atomic RPCs
-- Author: Mani PP

-- ============================================================================
-- Enable Row-Level Security on All Tables
-- ============================================================================

ALTER TABLE shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE users_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_scan_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- Role Helper Function
-- ============================================================================

CREATE OR REPLACE FUNCTION user_has_shop_role(
  p_shop_id UUID,
  p_roles user_role[]
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM users_roles ur
    WHERE ur.shop_id = p_shop_id
      AND ur.user_id = auth.uid()
      AND ur.is_active = TRUE
      AND ur.role = ANY(p_roles)
  );
$$;

-- ============================================================================
-- RLS Policies
-- ============================================================================

-- shops
CREATE POLICY shops_select_member ON shops
  FOR SELECT USING (
    user_has_shop_role(id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman', 'delivery']::user_role[])
  );

CREATE POLICY shops_update_admin ON shops
  FOR UPDATE USING (
    user_has_shop_role(id, ARRAY['owner', 'admin']::user_role[])
  );

-- shop_sequences
CREATE POLICY shop_sequences_select_member ON shop_sequences
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[])
  );

-- users_roles
CREATE POLICY users_roles_select_member ON users_roles
  FOR SELECT USING (
    user_id = auth.uid()
    OR user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
  );

CREATE POLICY users_roles_manage_admin ON users_roles
  FOR ALL USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
  );

-- parties
CREATE POLICY parties_select_member ON parties
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman']::user_role[])
  );

CREATE POLICY parties_write_member ON parties
  FOR INSERT WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[])
  );

CREATE POLICY parties_update_member ON parties
  FOR UPDATE USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[])
  );

-- products
CREATE POLICY products_select_member ON products
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman']::user_role[])
  );

CREATE POLICY products_write_member ON products
  FOR INSERT WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
  );

CREATE POLICY products_update_member ON products
  FOR UPDATE USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
  );

-- batches
CREATE POLICY batches_select_member ON batches
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman']::user_role[])
  );

CREATE POLICY batches_write_member ON batches
  FOR INSERT WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
  );

CREATE POLICY batches_update_member ON batches
  FOR UPDATE USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
  );

-- invoices (DELETE explicitly blocked)
CREATE POLICY invoices_select_member ON invoices
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman', 'delivery']::user_role[])
  );

CREATE POLICY invoices_no_delete ON invoices
  FOR DELETE USING (FALSE);

-- invoice_items (DELETE explicitly blocked)
CREATE POLICY invoice_items_select_member ON invoice_items
  FOR SELECT USING (
    EXISTS (
      SELECT 1
      FROM invoices i
      WHERE i.id = invoice_items.invoice_id
        AND user_has_shop_role(i.shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman', 'delivery']::user_role[])
    )
  );

CREATE POLICY invoice_items_no_delete ON invoice_items
  FOR DELETE USING (FALSE);

-- credit_notes (DELETE explicitly blocked)
CREATE POLICY credit_notes_select_member ON credit_notes
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[])
  );

CREATE POLICY credit_notes_no_delete ON credit_notes
  FOR DELETE USING (FALSE);

-- ledger_entries (DELETE explicitly blocked)
CREATE POLICY ledger_entries_select_member ON ledger_entries
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier']::user_role[])
  );

CREATE POLICY ledger_entries_no_delete ON ledger_entries
  FOR DELETE USING (FALSE);

-- sales_orders
CREATE POLICY sales_orders_select_member ON sales_orders
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman']::user_role[])
  );

CREATE POLICY sales_orders_insert_member ON sales_orders
  FOR INSERT WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman']::user_role[])
  );

CREATE POLICY sales_orders_update_member ON sales_orders
  FOR UPDATE USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[])
  );

-- deliveries
CREATE POLICY deliveries_select_member ON deliveries
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'delivery']::user_role[])
  );

CREATE POLICY deliveries_update_delivery ON deliveries
  FOR UPDATE USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'delivery']::user_role[])
  );

-- ai_scan_logs
CREATE POLICY ai_scan_logs_select_member ON ai_scan_logs
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
  );

CREATE POLICY ai_scan_logs_insert_member ON ai_scan_logs
  FOR INSERT WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
  );

-- audit_logs (DELETE explicitly blocked)
CREATE POLICY audit_logs_select_admin ON audit_logs
  FOR SELECT USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
  );

CREATE POLICY audit_logs_no_delete ON audit_logs
  FOR DELETE USING (FALSE);

-- ============================================================================
-- Atomic PostgreSQL RPCs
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
  v_shop_state_code TEXT;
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

  -- Idempotency check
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

  SELECT state_code INTO v_shop_state_code
  FROM shops
  WHERE id = p_shop_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop % not found', p_shop_id
      USING ERRCODE = 'P0002';
  END IF;

  v_is_interstate := (
    p_party_state_code IS NOT NULL
    AND p_party_state_code <> ''
    AND p_party_state_code <> v_shop_state_code
  );

  -- Lock sequence row and issue gapless GST invoice number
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
    invoice_date, payment_mode, amount_paid, round_off, status, created_by
  )
  VALUES (
    p_shop_id, v_invoice_no, p_draft_client_id, p_idempotency_key,
    p_party_id, p_party_name, p_party_gstin, p_party_state_code,
    COALESCE(p_invoice_date, CURRENT_DATE), p_payment_mode,
    COALESCE(p_amount_paid, 0.00), COALESCE(p_round_off, 0.00),
    'posted', v_caller_id
  )
  RETURNING id INTO v_invoice_id;

  -- Process each line item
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

      -- Tax calculation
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
      -- FEFO allocation across active, non-expired batches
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

  -- Post party ledger & balance if party_id supplied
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

CREATE OR REPLACE FUNCTION void_invoice_and_credit_note(
  p_shop_id UUID,
  p_invoice_id UUID,
  p_reason TEXT,
  p_fy_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_invoice RECORD;
  v_item RECORD;
  v_seq RECORD;
  v_next_cn_no INTEGER;
  v_cn_no TEXT;
  v_cn_id UUID;
  v_party_balance NUMERIC(12,2);
  v_reversal_delta NUMERIC(12,2);
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Only owner or admin can void invoices'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invoice
  FROM invoices
  WHERE id = p_invoice_id AND shop_id = p_shop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Invoice % not found', p_invoice_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_invoice.status = 'voided' THEN
    RAISE EXCEPTION 'ALREADY_VOIDED: Invoice % is already voided', v_invoice.invoice_no
      USING ERRCODE = 'P0004';
  END IF;

  UPDATE invoices
  SET status = 'voided'
  WHERE id = p_invoice_id;

  -- Restore exact qty_base + free_qty_base to original batches
  FOR v_item IN
    SELECT batch_id, qty_base, free_qty_base
    FROM invoice_items
    WHERE invoice_id = p_invoice_id
  LOOP
    UPDATE batches
    SET qty_available_base = qty_available_base + v_item.qty_base + v_item.free_qty_base,
        updated_at = NOW()
    WHERE id = v_item.batch_id AND shop_id = p_shop_id;
  END LOOP;

  -- Issue sequential credit note number
  INSERT INTO shop_sequences (shop_id, fy_code)
  VALUES (p_shop_id, p_fy_code)
  ON CONFLICT (shop_id, fy_code) DO NOTHING;

  SELECT * INTO v_seq
  FROM shop_sequences
  WHERE shop_id = p_shop_id AND fy_code = p_fy_code
  FOR UPDATE;

  v_next_cn_no := v_seq.last_credit_note_no + 1;
  v_cn_no := 'CN-' || p_fy_code || '-' || LPAD(v_next_cn_no::TEXT, 5, '0');

  UPDATE shop_sequences
  SET last_credit_note_no = v_next_cn_no
  WHERE shop_id = p_shop_id AND fy_code = p_fy_code;

  INSERT INTO credit_notes (
    shop_id, credit_note_no, original_invoice_id, reason, total_amount, created_by
  )
  VALUES (
    p_shop_id, v_cn_no, p_invoice_id, p_reason, v_invoice.grand_total, v_caller_id
  )
  RETURNING id INTO v_cn_id;

  IF v_invoice.party_id IS NOT NULL THEN
    SELECT current_balance INTO v_party_balance
    FROM parties
    WHERE id = v_invoice.party_id AND shop_id = p_shop_id
    FOR UPDATE;

    v_reversal_delta := v_invoice.grand_total - v_invoice.amount_paid;
    v_party_balance := v_party_balance - v_reversal_delta;

    UPDATE parties
    SET current_balance = v_party_balance,
        updated_at = NOW()
    WHERE id = v_invoice.party_id;

    INSERT INTO ledger_entries (
      shop_id, party_id, ref_type, ref_id, debit, credit, running_balance, notes, created_by
    )
    VALUES (
      p_shop_id, v_invoice.party_id, 'credit_note', v_cn_id,
      v_invoice.amount_paid, v_invoice.grand_total, v_party_balance,
      'Void ' || v_invoice.invoice_no || ' (' || v_cn_no || '): ' || p_reason,
      v_caller_id
    );
  END IF;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'void_invoice_and_credit_note', 'credit_note', v_cn_id,
    jsonb_build_object(
      'original_invoice_id', p_invoice_id,
      'credit_note_no', v_cn_no,
      'reason', p_reason
    )
  );

  RETURN jsonb_build_object(
    'credit_note_id', v_cn_id,
    'credit_note_no', v_cn_no,
    'voided_invoice_id', p_invoice_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION commit_purchase_bill(
  p_shop_id UUID,
  p_supplier_id UUID,
  p_bill_no TEXT,
  p_bill_total NUMERIC(12,2),
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_item JSONB;
  v_product_id UUID;
  v_conv_factor INTEGER;
  v_qty_packs INTEGER;
  v_free_base INTEGER;
  v_add_base INTEGER;
  v_batch_id UUID;
  v_party_balance NUMERIC(12,2);
  v_processed_count INTEGER := 0;
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin', 'staff']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller lacks purchase permission'
      USING ERRCODE = '42501';
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Purchase bill must contain at least one item'
      USING ERRCODE = 'P0002';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := NULLIF(v_item->>'product_id', '')::UUID;

    IF v_product_id IS NULL THEN
      INSERT INTO products (
        shop_id, name, sku, barcode, hsn_code, category, salt_composition,
        tax_mode, gst_rate, pack_unit, loose_unit, conversion_factor,
        preferred_supplier_id
      )
      VALUES (
        p_shop_id,
        v_item->>'name',
        NULLIF(v_item->>'sku', ''),
        NULLIF(v_item->>'barcode', ''),
        NULLIF(v_item->>'hsn_code', ''),
        NULLIF(v_item->>'category', ''),
        NULLIF(v_item->>'salt_composition', ''),
        COALESCE((v_item->>'tax_mode')::tax_mode, 'exclusive'),
        COALESCE((v_item->>'gst_rate')::NUMERIC(5,2), 0.00),
        COALESCE(NULLIF(v_item->>'pack_unit', ''), 'PACK'),
        COALESCE(NULLIF(v_item->>'loose_unit', ''), 'UNIT'),
        GREATEST(COALESCE((v_item->>'conversion_factor')::INTEGER, 1), 1),
        p_supplier_id
      )
      RETURNING id, conversion_factor INTO v_product_id, v_conv_factor;
    ELSE
      SELECT conversion_factor INTO v_conv_factor
      FROM products
      WHERE id = v_product_id AND shop_id = p_shop_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Product % not found', v_product_id
          USING ERRCODE = 'P0002';
      END IF;
    END IF;

    v_qty_packs := COALESCE((v_item->>'qty_packs')::INTEGER, 0);
    v_free_base := COALESCE((v_item->>'free_qty_base')::INTEGER, 0);
    v_add_base := (v_qty_packs * v_conv_factor) + v_free_base;

    IF v_add_base <= 0 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Added quantity must be positive'
        USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO batches (
      shop_id, product_id, batch_no, expiry_date,
      mrp, purchase_rate, sale_rate, qty_available_base
    )
    VALUES (
      p_shop_id,
      v_product_id,
      v_item->>'batch_no',
      NULLIF(v_item->>'expiry_date', '')::DATE,
      COALESCE((v_item->>'mrp')::NUMERIC(12,2), 0.00),
      COALESCE((v_item->>'purchase_rate')::NUMERIC(12,2), 0.00),
      COALESCE((v_item->>'sale_rate')::NUMERIC(12,2), 0.00),
      v_add_base
    )
    ON CONFLICT (shop_id, product_id, batch_no)
    DO UPDATE SET
      expiry_date = COALESCE(EXCLUDED.expiry_date, batches.expiry_date),
      mrp = EXCLUDED.mrp,
      purchase_rate = EXCLUDED.purchase_rate,
      sale_rate = EXCLUDED.sale_rate,
      qty_available_base = batches.qty_available_base + EXCLUDED.qty_available_base,
      is_active = TRUE,
      updated_at = NOW()
    RETURNING id INTO v_batch_id;

    v_processed_count := v_processed_count + 1;
  END LOOP;

  IF p_supplier_id IS NOT NULL THEN
    SELECT current_balance INTO v_party_balance
    FROM parties
    WHERE id = p_supplier_id AND shop_id = p_shop_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Supplier % not found', p_supplier_id
        USING ERRCODE = 'P0002';
    END IF;

    v_party_balance := v_party_balance - COALESCE(p_bill_total, 0.00);

    UPDATE parties
    SET current_balance = v_party_balance,
        updated_at = NOW()
    WHERE id = p_supplier_id;

    INSERT INTO ledger_entries (
      shop_id, party_id, ref_type, ref_id, debit, credit, running_balance, notes, created_by
    )
    VALUES (
      p_shop_id, p_supplier_id, 'purchase_bill', NULL,
      0.00, COALESCE(p_bill_total, 0.00), v_party_balance,
      'Purchase Bill ' || p_bill_no, v_caller_id
    );
  END IF;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'commit_purchase_bill', 'purchase_bill', p_supplier_id,
    jsonb_build_object('bill_no', p_bill_no, 'bill_total', p_bill_total, 'items_count', v_processed_count)
  );

  RETURN jsonb_build_object(
    'bill_no', p_bill_no,
    'items_processed', v_processed_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION record_party_payment(
  p_shop_id UUID,
  p_party_id UUID,
  p_amount NUMERIC(12,2),
  p_is_receipt BOOLEAN,
  p_payment_mode payment_mode,
  p_notes TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_party_balance NUMERIC(12,2);
  v_ledger_id UUID;
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin', 'cashier']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller lacks payment permission'
      USING ERRCODE = '42501';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Payment amount must be positive'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT current_balance INTO v_party_balance
  FROM parties
  WHERE id = p_party_id AND shop_id = p_shop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Party % not found', p_party_id
      USING ERRCODE = 'P0002';
  END IF;

  IF p_is_receipt THEN
    v_party_balance := v_party_balance - p_amount;
  ELSE
    v_party_balance := v_party_balance + p_amount;
  END IF;

  UPDATE parties
  SET current_balance = v_party_balance,
      updated_at = NOW()
  WHERE id = p_party_id;

  INSERT INTO ledger_entries (
    shop_id, party_id, ref_type, ref_id, debit, credit, running_balance, notes, created_by
  )
  VALUES (
    p_shop_id, p_party_id,
    CASE WHEN p_is_receipt THEN 'payment_receipt' ELSE 'payment_payout' END,
    NULL,
    CASE WHEN p_is_receipt THEN 0.00 ELSE p_amount END,
    CASE WHEN p_is_receipt THEN p_amount ELSE 0.00 END,
    v_party_balance,
    COALESCE(p_notes, p_payment_mode::TEXT),
    v_caller_id
  )
  RETURNING id INTO v_ledger_id;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'record_party_payment', 'ledger_entry', v_ledger_id,
    jsonb_build_object(
      'party_id', p_party_id,
      'amount', p_amount,
      'is_receipt', p_is_receipt,
      'payment_mode', p_payment_mode
    )
  );

  RETURN jsonb_build_object(
    'ledger_entry_id', v_ledger_id,
    'running_balance', v_party_balance
  );
END;
$$;

CREATE OR REPLACE FUNCTION get_public_catalog(
  p_shop_slug TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_shop RECORD;
  v_products JSONB;
BEGIN
  SELECT id, name, phone
  INTO v_shop
  FROM shops
  WHERE slug = p_shop_slug;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop slug % not found', p_shop_slug
      USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'pack_unit', p.pack_unit,
        'gst_rate', p.gst_rate,
        'sale_rate', COALESCE(b.sale_rate, 0.00),
        'mrp', COALESCE(b.mrp, 0.00),
        'in_stock', COALESCE(b.total_qty, 0) > 0
      )
      ORDER BY p.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_products
  FROM products p
  LEFT JOIN LATERAL (
    SELECT
      MAX(bt.sale_rate) AS sale_rate,
      MAX(bt.mrp) AS mrp,
      SUM(bt.qty_available_base) AS total_qty
    FROM batches bt
    WHERE bt.product_id = p.id
      AND bt.shop_id = v_shop.id
      AND bt.is_active = TRUE
      AND (bt.expiry_date IS NULL OR bt.expiry_date >= CURRENT_DATE)
  ) b ON TRUE
  WHERE p.shop_id = v_shop.id
    AND p.is_public_catalog = TRUE;

  RETURN jsonb_build_object(
    'shop', jsonb_build_object(
      'name', v_shop.name,
      'phone', v_shop.phone
    ),
    'products', v_products
  );
END;
$$;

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

GRANT EXECUTE ON FUNCTION get_public_catalog(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION submit_b2b_order(TEXT, TEXT, TEXT, JSONB, DOUBLE PRECISION, DOUBLE PRECISION) TO anon, authenticated;
