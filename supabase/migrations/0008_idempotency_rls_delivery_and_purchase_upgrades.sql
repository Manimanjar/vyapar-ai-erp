-- VyaparAI ERP: Idempotency for all write RPCs, delivery completion ledger
-- posting, purchase import product reuse, AI scan quota reservation and RLS
-- ownership hardening.
-- Author: Mani PP

-- ============================================================================
-- 1. Schema additions
-- ============================================================================

CREATE TABLE IF NOT EXISTS rpc_idempotency (
  id BIGSERIAL PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (LENGTH(TRIM(scope)) > 0),
  idempotency_key TEXT NOT NULL CHECK (LENGTH(TRIM(idempotency_key)) > 0),
  response JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, scope, idempotency_key)
);

ALTER TABLE rpc_idempotency ENABLE ROW LEVEL SECURITY;
-- No client policies: only SECURITY DEFINER RPCs and service_role touch this.

ALTER TABLE sales_orders
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_orders_shop_idempotency_unique
  ON sales_orders (shop_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS source_order_id UUID REFERENCES sales_orders(id) ON DELETE SET NULL;

-- One active delivery per invoice. Wrapped so legacy duplicate rows do not
-- abort migration; the application also guards against duplicates.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS idx_deliveries_one_active_per_invoice
    ON deliveries (invoice_id)
    WHERE status IN ('assigned', 'out_for_delivery', 'delivered');
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped idx_deliveries_one_active_per_invoice: duplicate active deliveries exist';
END;
$$;

-- ============================================================================
-- 2. Immutability + ownership triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION guard_shop_id_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
    RAISE EXCEPTION 'PRIVILEGE_ESCALATION: shop_id cannot be changed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_parties_shop_immutable ON parties;
CREATE TRIGGER trg_parties_shop_immutable BEFORE UPDATE ON parties
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();
DROP TRIGGER IF EXISTS trg_products_shop_immutable ON products;
CREATE TRIGGER trg_products_shop_immutable BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();
DROP TRIGGER IF EXISTS trg_batches_shop_immutable ON batches;
CREATE TRIGGER trg_batches_shop_immutable BEFORE UPDATE ON batches
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();
DROP TRIGGER IF EXISTS trg_sales_orders_shop_immutable ON sales_orders;
CREATE TRIGGER trg_sales_orders_shop_immutable BEFORE UPDATE ON sales_orders
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();
DROP TRIGGER IF EXISTS trg_deliveries_shop_immutable ON deliveries;
CREATE TRIGGER trg_deliveries_shop_immutable BEFORE UPDATE ON deliveries
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();
DROP TRIGGER IF EXISTS trg_deliveries_assignment_immutable ON deliveries;
DROP TRIGGER IF EXISTS trg_credit_notes_shop_immutable ON credit_notes;
CREATE TRIGGER trg_credit_notes_shop_immutable BEFORE UPDATE ON credit_notes
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();
DROP TRIGGER IF EXISTS trg_ledger_entries_shop_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_shop_immutable BEFORE UPDATE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();
DROP TRIGGER IF EXISTS trg_invoices_shop_immutable ON invoices;
CREATE TRIGGER trg_invoices_shop_immutable BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION guard_shop_id_immutable();

CREATE OR REPLACE FUNCTION guard_delivery_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.invoice_id IS DISTINCT FROM OLD.invoice_id THEN
    RAISE EXCEPTION 'PRIVILEGE_ESCALATION: Delivery invoice cannot be changed'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('delivered', 'failed')
     AND COALESCE(current_setting('app.delivery_completion', TRUE), '') <> 'on'
     AND auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_STATE: Use complete_delivery RPC to finish a delivery'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_delivery_update ON deliveries;
CREATE TRIGGER trg_guard_delivery_update
  BEFORE UPDATE ON deliveries
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_update();

-- The posted-invoice immutability guard must still permit two narrowly
-- scoped internal updates: linking a freshly created invoice to its source
-- sales order, and recording delivery collections on amount_paid.
CREATE OR REPLACE FUNCTION guard_invoice_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_delivery_completion BOOLEAN :=
    COALESCE(current_setting('app.delivery_completion', TRUE), '') = 'on';
  v_source_link BOOLEAN :=
    COALESCE(current_setting('app.invoice_source_order', TRUE), '') = 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: Deleting invoices is strictly prohibited'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'voided' THEN
      RAISE EXCEPTION 'IMMUTABLE_RECORD: Voided invoice % cannot be modified', OLD.invoice_no
        USING ERRCODE = '42501';
    END IF;

    -- Link an invoice to its source order once, while leaving every other
    -- immutable snapshot field untouched.
    IF OLD.status = 'posted' AND NEW.status = 'posted'
       AND v_source_link
       AND OLD.source_order_id IS NULL AND NEW.source_order_id IS NOT NULL
       AND NEW.id IS NOT DISTINCT FROM OLD.id
       AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id
       AND NEW.invoice_no IS NOT DISTINCT FROM OLD.invoice_no
       AND NEW.draft_client_id IS NOT DISTINCT FROM OLD.draft_client_id
       AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
       AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id
       AND NEW.party_name_snapshot IS NOT DISTINCT FROM OLD.party_name_snapshot
       AND NEW.party_gstin_snapshot IS NOT DISTINCT FROM OLD.party_gstin_snapshot
       AND NEW.party_state_code IS NOT DISTINCT FROM OLD.party_state_code
       AND NEW.shop_snapshot IS NOT DISTINCT FROM OLD.shop_snapshot
       AND NEW.invoice_date IS NOT DISTINCT FROM OLD.invoice_date
       AND NEW.subtotal IS NOT DISTINCT FROM OLD.subtotal
       AND NEW.discount_total IS NOT DISTINCT FROM OLD.discount_total
       AND NEW.cgst_total IS NOT DISTINCT FROM OLD.cgst_total
       AND NEW.sgst_total IS NOT DISTINCT FROM OLD.sgst_total
       AND NEW.igst_total IS NOT DISTINCT FROM OLD.igst_total
       AND NEW.round_off IS NOT DISTINCT FROM OLD.round_off
       AND NEW.grand_total IS NOT DISTINCT FROM OLD.grand_total
       AND NEW.payment_mode IS NOT DISTINCT FROM OLD.payment_mode
       AND NEW.amount_paid IS NOT DISTINCT FROM OLD.amount_paid
       AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
       AND EXISTS (
         SELECT 1 FROM sales_orders so
         WHERE so.id = NEW.source_order_id
           AND so.shop_id = NEW.shop_id
       ) THEN
      RETURN NEW;
    END IF;

    -- Delivery collection: amount_paid may only increase, capped at the
    -- posted grand total, with no other field changed.
    IF OLD.status = 'posted' AND NEW.status = 'posted'
       AND v_delivery_completion
       AND NEW.amount_paid >= OLD.amount_paid
       AND NEW.amount_paid <= NEW.grand_total
       AND NEW.id IS NOT DISTINCT FROM OLD.id
       AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id
       AND NEW.invoice_no IS NOT DISTINCT FROM OLD.invoice_no
       AND NEW.draft_client_id IS NOT DISTINCT FROM OLD.draft_client_id
       AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
       AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id
       AND NEW.party_name_snapshot IS NOT DISTINCT FROM OLD.party_name_snapshot
       AND NEW.party_gstin_snapshot IS NOT DISTINCT FROM OLD.party_gstin_snapshot
       AND NEW.party_state_code IS NOT DISTINCT FROM OLD.party_state_code
       AND NEW.shop_snapshot IS NOT DISTINCT FROM OLD.shop_snapshot
       AND NEW.invoice_date IS NOT DISTINCT FROM OLD.invoice_date
       AND NEW.subtotal IS NOT DISTINCT FROM OLD.subtotal
       AND NEW.discount_total IS NOT DISTINCT FROM OLD.discount_total
       AND NEW.cgst_total IS NOT DISTINCT FROM OLD.cgst_total
       AND NEW.sgst_total IS NOT DISTINCT FROM OLD.sgst_total
       AND NEW.igst_total IS NOT DISTINCT FROM OLD.igst_total
       AND NEW.round_off IS NOT DISTINCT FROM OLD.round_off
       AND NEW.grand_total IS NOT DISTINCT FROM OLD.grand_total
       AND NEW.payment_mode IS NOT DISTINCT FROM OLD.payment_mode
       AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
       AND NEW.source_order_id IS NOT DISTINCT FROM OLD.source_order_id THEN
      RETURN NEW;
    END IF;

    IF NEW.status = 'voided' AND OLD.status = 'posted' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
        OR NEW.invoice_no IS DISTINCT FROM OLD.invoice_no
        OR NEW.draft_client_id IS DISTINCT FROM OLD.draft_client_id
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
        OR NEW.created_at IS DISTINCT FROM OLD.created_at
        OR NEW.source_order_id IS DISTINCT FROM OLD.source_order_id THEN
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

CREATE INDEX IF NOT EXISTS idx_ai_scan_logs_shop_created
  ON ai_scan_logs (shop_id, created_at);

-- ============================================================================
-- 3. RLS hardening (explicit WITH CHECK + shop ownership of references)
-- ============================================================================

DROP POLICY IF EXISTS parties_update_member ON parties;
CREATE POLICY parties_update_member ON parties
  FOR UPDATE TO authenticated
  USING (user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[]))
  WITH CHECK (user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[]));

DROP POLICY IF EXISTS products_write_member ON products;
CREATE POLICY products_write_member ON products
  FOR INSERT TO authenticated
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
    AND (
      preferred_supplier_id IS NULL
      OR EXISTS (
        SELECT 1 FROM parties p
        WHERE p.id = products.preferred_supplier_id
          AND p.shop_id = products.shop_id
      )
    )
  );

DROP POLICY IF EXISTS products_update_member ON products;
CREATE POLICY products_update_member ON products
  FOR UPDATE TO authenticated
  USING (user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[]))
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
    AND (
      preferred_supplier_id IS NULL
      OR EXISTS (
        SELECT 1 FROM parties p
        WHERE p.id = products.preferred_supplier_id
          AND p.shop_id = products.shop_id
      )
    )
  );

DROP POLICY IF EXISTS batches_write_member ON batches;
CREATE POLICY batches_write_member ON batches
  FOR INSERT TO authenticated
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
    AND EXISTS (
      SELECT 1 FROM products p
      WHERE p.id = batches.product_id AND p.shop_id = batches.shop_id
    )
  );

DROP POLICY IF EXISTS batches_update_member ON batches;
CREATE POLICY batches_update_member ON batches
  FOR UPDATE TO authenticated
  USING (user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[]))
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'staff']::user_role[])
    AND EXISTS (
      SELECT 1 FROM products p
      WHERE p.id = batches.product_id AND p.shop_id = batches.shop_id
    )
  );

DROP POLICY IF EXISTS sales_orders_insert_member ON sales_orders;
CREATE POLICY sales_orders_insert_member ON sales_orders
  FOR INSERT TO authenticated
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman']::user_role[])
    AND (
      party_id IS NULL
      OR EXISTS (
        SELECT 1 FROM parties p
        WHERE p.id = sales_orders.party_id AND p.shop_id = sales_orders.shop_id
      )
    )
    AND (created_by IS NULL OR created_by = auth.uid())
  );

DROP POLICY IF EXISTS sales_orders_update_member ON sales_orders;
CREATE POLICY sales_orders_update_member ON sales_orders
  FOR UPDATE TO authenticated
  USING (user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[]))
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin', 'cashier', 'staff']::user_role[])
    AND (
      party_id IS NULL
      OR EXISTS (
        SELECT 1 FROM parties p
        WHERE p.id = sales_orders.party_id AND p.shop_id = sales_orders.shop_id
      )
    )
  );

DROP POLICY IF EXISTS deliveries_update_delivery ON deliveries;
CREATE POLICY deliveries_update_delivery ON deliveries
  FOR UPDATE TO authenticated
  USING (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
    OR (
      delivery_user_id = auth.uid()
      AND user_has_shop_role(shop_id, ARRAY['delivery']::user_role[])
      AND status IN ('assigned', 'out_for_delivery')
    )
  )
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
    OR (
      delivery_user_id = auth.uid()
      AND user_has_shop_role(shop_id, ARRAY['delivery']::user_role[])
    )
  );

-- ============================================================================
-- 4. Atomic AI scan quota reservation
-- ============================================================================

CREATE OR REPLACE FUNCTION reserve_ai_scan(
  p_shop_id UUID,
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit INTEGER;
  v_count INTEGER;
  v_log_id UUID;
BEGIN
  IF p_shop_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: shop and user are required'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT daily_ai_scan_limit INTO v_limit
  FROM shops
  WHERE id = p_shop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM ai_scan_logs
  WHERE shop_id = p_shop_id
    AND created_at >= ((date_trunc('day', NOW() AT TIME ZONE 'UTC')) AT TIME ZONE 'UTC');

  IF v_count >= v_limit THEN
    RETURN jsonb_build_object('allowed', FALSE, 'used', v_count, 'limit', v_limit);
  END IF;

  INSERT INTO ai_scan_logs (shop_id, user_id)
  VALUES (p_shop_id, p_user_id)
  RETURNING id INTO v_log_id;

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'used', v_count + 1,
    'limit', v_limit,
    'log_id', v_log_id
  );
END;
$$;

REVOKE ALL ON FUNCTION reserve_ai_scan(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION reserve_ai_scan(UUID, UUID) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION reserve_ai_scan(UUID, UUID) TO service_role;

-- ============================================================================
-- 5. record_party_payment wrapper with idempotency key (legacy renamed)
-- ============================================================================

ALTER FUNCTION record_party_payment(UUID, UUID, NUMERIC, BOOLEAN, payment_mode, TEXT)
  RENAME TO record_party_payment_legacy;
REVOKE ALL ON FUNCTION record_party_payment_legacy(UUID, UUID, NUMERIC, BOOLEAN, payment_mode, TEXT)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION record_party_payment(
  p_shop_id UUID,
  p_party_id UUID,
  p_amount NUMERIC(12,2),
  p_is_receipt BOOLEAN,
  p_payment_mode payment_mode,
  p_notes TEXT,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing JSONB;
  v_result JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT user_has_shop_role(
    p_shop_id, ARRAY['owner', 'admin', 'cashier']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller lacks payment permission'
      USING ERRCODE = '42501';
  END IF;

  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(p_shop_id::TEXT || ':payment:' || v_key, 0)
    );
    SELECT response INTO v_existing
    FROM rpc_idempotency
    WHERE shop_id = p_shop_id
      AND scope = 'party_payment'
      AND idempotency_key = v_key;
    IF FOUND THEN
      RETURN v_existing || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  v_result := record_party_payment_legacy(
    p_shop_id, p_party_id, p_amount, p_is_receipt, p_payment_mode, p_notes
  );

  IF v_key IS NOT NULL THEN
    INSERT INTO rpc_idempotency (shop_id, scope, idempotency_key, response)
    VALUES (p_shop_id, 'party_payment', v_key, v_result)
    ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result || jsonb_build_object('idempotent_replay', FALSE);
END;
$$;

REVOKE ALL ON FUNCTION record_party_payment(UUID, UUID, NUMERIC, BOOLEAN, payment_mode, TEXT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION record_party_payment(UUID, UUID, NUMERIC, BOOLEAN, payment_mode, TEXT, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION record_party_payment(UUID, UUID, NUMERIC, BOOLEAN, payment_mode, TEXT, TEXT) TO service_role;


-- ============================================================================
-- 6. submit_b2b_order wrapper: idempotency key + serialized rate limit
-- ============================================================================

ALTER FUNCTION submit_b2b_order(TEXT, TEXT, TEXT, JSONB, DOUBLE PRECISION, DOUBLE PRECISION)
  RENAME TO submit_b2b_order_legacy;
REVOKE ALL ON FUNCTION submit_b2b_order_legacy(TEXT, TEXT, TEXT, JSONB, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION submit_b2b_order(
  p_shop_slug TEXT,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_items JSONB,
  p_gps_lat DOUBLE PRECISION DEFAULT NULL,
  p_gps_lng DOUBLE PRECISION DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_shop_id UUID;
  v_key TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing JSONB;
  v_result JSONB;
  v_phone TEXT := TRIM(COALESCE(p_customer_phone, ''));
BEGIN
  SELECT id INTO v_shop_id FROM shops WHERE slug = p_shop_slug;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop slug % not found', p_shop_slug
      USING ERRCODE = 'P0002';
  END IF;

  -- Serialize orders for the same customer phone within a shop so the
  -- 15-minute anti-spam count cannot be raced past the limit.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(v_shop_id::TEXT || ':b2b_phone:' || v_phone, 0)
  );

  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(v_shop_id::TEXT || ':b2b_order:' || v_key, 0)
    );
    SELECT response INTO v_existing
    FROM rpc_idempotency
    WHERE shop_id = v_shop_id
      AND scope = 'b2b_order'
      AND idempotency_key = v_key;
    IF FOUND THEN
      RETURN v_existing || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  v_result := submit_b2b_order_legacy(
    p_shop_slug, p_customer_name, p_customer_phone, p_items, p_gps_lat, p_gps_lng
  );

  IF v_key IS NOT NULL THEN
    INSERT INTO rpc_idempotency (shop_id, scope, idempotency_key, response)
    VALUES (v_shop_id, 'b2b_order', v_key, v_result)
    ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result || jsonb_build_object('idempotent_replay', FALSE);
END;
$$;

REVOKE ALL ON FUNCTION submit_b2b_order(TEXT, TEXT, TEXT, JSONB, DOUBLE PRECISION, DOUBLE PRECISION, TEXT)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_b2b_order(TEXT, TEXT, TEXT, JSONB, DOUBLE PRECISION, DOUBLE PRECISION, TEXT)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION submit_b2b_order(TEXT, TEXT, TEXT, JSONB, DOUBLE PRECISION, DOUBLE PRECISION, TEXT) TO service_role;


-- ============================================================================
-- 7. create_sale_invoice wrapper: locked idempotency re-check and source order
-- ============================================================================

ALTER FUNCTION create_sale_invoice(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, DATE, TEXT,
  payment_mode, NUMERIC, NUMERIC, JSONB, TEXT, NUMERIC
) RENAME TO create_sale_invoice_legacy;
REVOKE ALL ON FUNCTION create_sale_invoice_legacy(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, DATE, TEXT,
  payment_mode, NUMERIC, NUMERIC, JSONB, TEXT, NUMERIC
) FROM PUBLIC, anon, authenticated;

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
  p_bill_discount_value NUMERIC DEFAULT 0,
  p_source_order_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing RECORD;
  v_order RECORD;
  v_result JSONB;
  v_invoice_id UUID;
BEGIN
  IF auth.uid() IS NULL OR NOT user_has_shop_role(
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

  -- Serialize retries with the same key BEFORE the legacy function allocates
  -- an invoice sequence, preventing burned invoice numbers under concurrency.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_shop_id::TEXT || ':sale_invoice:' || p_idempotency_key, 0)
  );

  SELECT id, invoice_no, grand_total
  INTO v_existing
  FROM invoices
  WHERE shop_id = p_shop_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'invoice_id', v_existing.id,
      'invoice_no', v_existing.invoice_no,
      'grand_total', v_existing.grand_total,
      'idempotent_replay', TRUE
    );
  END IF;

  -- Walk-in customers have no ledger account, so they cannot buy on credit.
  IF p_party_id IS NULL AND p_payment_mode = 'credit' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Walk-in invoices cannot use credit payment mode'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_source_order_id IS NOT NULL THEN
    SELECT * INTO v_order
    FROM sales_orders
    WHERE id = p_source_order_id AND shop_id = p_shop_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Source sales order not found in shop'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_order.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'INVALID_STATE: Sales order cannot be invoiced from status %', v_order.status
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  v_result := create_sale_invoice_legacy(
    p_shop_id, p_idempotency_key, p_draft_client_id, p_party_id,
    p_party_name, p_party_gstin, p_party_state_code, p_invoice_date,
    p_fy_code, p_payment_mode, p_amount_paid, p_round_off, p_items,
    p_bill_discount_type, p_bill_discount_value
  );

  v_invoice_id := NULLIF(v_result->>'invoice_id', '')::UUID;

  -- A walk-in sale must be settled in full at billing time; partial credit
  -- has no customer ledger to record the outstanding balance against.
  IF p_party_id IS NULL
     AND ROUND(COALESCE(p_amount_paid, 0), 2)
         < COALESCE((v_result->>'grand_total')::NUMERIC, 0) THEN
    RAISE EXCEPTION 'INVALID_INPUT: Walk-in invoices must be paid in full'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_source_order_id IS NOT NULL AND v_invoice_id IS NOT NULL THEN
    PERFORM set_config('app.invoice_source_order', 'on', TRUE);
    UPDATE invoices
    SET source_order_id = p_source_order_id
    WHERE id = v_invoice_id AND shop_id = p_shop_id;
    PERFORM set_config('app.invoice_source_order', 'off', TRUE);

    UPDATE sales_orders
    SET status = 'invoiced'
    WHERE id = p_source_order_id
      AND shop_id = p_shop_id
      AND status IN ('pending', 'approved');
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION create_sale_invoice(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, DATE, TEXT,
  payment_mode, NUMERIC, NUMERIC, JSONB, TEXT, NUMERIC, UUID
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION create_sale_invoice(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, DATE, TEXT,
  payment_mode, NUMERIC, NUMERIC, JSONB, TEXT, NUMERIC, UUID
) TO authenticated;
GRANT EXECUTE ON FUNCTION create_sale_invoice(
  UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, DATE, TEXT,
  payment_mode, NUMERIC, NUMERIC, JSONB, TEXT, NUMERIC, UUID
) TO service_role;


-- ============================================================================
-- 8. commit_purchase_bill: idempotency, product reuse by barcode/sku/name,
--    allow free-only lines (qty_packs = 0 with free_qty_base > 0) and persist
--    reorder level / catalog flags on newly created products.
-- ============================================================================

ALTER FUNCTION commit_purchase_bill(UUID, UUID, TEXT, NUMERIC, JSONB)
  RENAME TO commit_purchase_bill_legacy;
REVOKE ALL ON FUNCTION commit_purchase_bill_legacy(UUID, UUID, TEXT, NUMERIC, JSONB)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION commit_purchase_bill(
  p_shop_id UUID,
  p_supplier_id UUID,
  p_bill_no TEXT,
  p_bill_total NUMERIC(12,2),
  p_items JSONB,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_key TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing JSONB;
  v_result JSONB;
  v_item JSONB;
  v_product_id UUID;
  v_match_id UUID;
  v_match_conv INTEGER;
  v_product_name TEXT;
  v_barcode TEXT;
  v_sku TEXT;
  v_conv_factor INTEGER;
  v_tax_mode TEXT;
  v_gst_rate NUMERIC(5,2);
  v_discount_pct NUMERIC(5,2);
  v_mrp NUMERIC(12,2);
  v_purchase_rate NUMERIC(12,2);
  v_sale_rate NUMERIC(12,2);
  v_qty_packs INTEGER;
  v_free_base INTEGER;
  v_add_base BIGINT;
  v_expiry_text TEXT;
  v_batch_no TEXT;
  v_batch_id UUID;
  v_party_balance NUMERIC(12,2);
  v_processed_count INTEGER := 0;
  v_gross NUMERIC(14,2);
  v_line_discount NUMERIC(14,2);
  v_line_net NUMERIC(14,2);
  v_taxable NUMERIC(14,2);
  v_line_tax NUMERIC(14,2);
  v_line_total NUMERIC(14,2);
  v_bill_computed NUMERIC(14,2) := 0;
  v_computed_grand NUMERIC(14,2);
  v_reorder_level INTEGER;
  v_public_catalog BOOLEAN;
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin', 'staff']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller lacks purchase permission'
      USING ERRCODE = '42501';
  END IF;

  IF v_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(p_shop_id::TEXT || ':purchase_bill:' || v_key, 0)
    );
    SELECT response INTO v_existing
    FROM rpc_idempotency
    WHERE shop_id = p_shop_id
      AND scope = 'purchase_bill'
      AND idempotency_key = v_key;
    IF FOUND THEN
      RETURN v_existing || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  IF p_bill_no IS NULL OR LENGTH(TRIM(p_bill_no)) = 0
     OR LENGTH(TRIM(p_bill_no)) > 100 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Purchase bill number is required'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_bill_total IS NULL OR p_bill_total < 0 OR p_bill_total > 9999999999 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Purchase bill total is invalid'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Purchase bill must contain 1 to 500 items'
      USING ERRCODE = 'P0002';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_qty_packs := COALESCE((v_item->>'qty_packs')::NUMERIC::INTEGER, 0);
      v_free_base := COALESCE((v_item->>'free_qty_base')::NUMERIC::INTEGER, 0);
      v_gst_rate := ROUND(COALESCE((v_item->>'gst_rate')::NUMERIC, 0.00), 2);
      v_discount_pct := ROUND(COALESCE((v_item->>'discount_percent')::NUMERIC, 0.00), 2);
      v_mrp := ROUND(COALESCE((v_item->>'mrp')::NUMERIC, 0.00), 2);
      v_purchase_rate := ROUND(COALESCE((v_item->>'purchase_rate')::NUMERIC, 0.00), 2);
      v_sale_rate := ROUND(COALESCE((v_item->>'sale_rate')::NUMERIC, 0.00), 2);
      v_conv_factor := GREATEST(
        COALESCE((v_item->>'conversion_factor')::NUMERIC::INTEGER, 1),
        1
      );
      v_reorder_level := GREATEST(
        COALESCE((v_item->>'reorder_level_base')::NUMERIC::INTEGER, 0),
        0
      );
      v_expiry_text := NULLIF(TRIM(COALESCE(v_item->>'expiry_date', '')), '');
      IF v_expiry_text IS NOT NULL THEN
        PERFORM CAST(v_expiry_text AS DATE);
      END IF;
      v_product_id := NULLIF(v_item->>'product_id', '')::UUID;
    EXCEPTION
      WHEN data_exception THEN
        RAISE EXCEPTION 'INVALID_INPUT: Malformed numeric or date value in purchase item'
          USING ERRCODE = 'P0002';
    END;

    v_public_catalog := COALESCE((v_item->>'is_public_catalog')::BOOLEAN, FALSE);
    v_tax_mode := LOWER(TRIM(COALESCE(NULLIF(v_item->>'tax_mode', ''), 'exclusive')));
    IF v_tax_mode NOT IN ('inclusive', 'exclusive') THEN
      RAISE EXCEPTION 'INVALID_INPUT: Invalid tax mode %', v_tax_mode
        USING ERRCODE = 'P0002';
    END IF;

    IF v_qty_packs < 0 OR v_qty_packs > 1000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Quantity in packs must be between 0 and 1000000'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_free_base < 0 OR v_free_base > 100000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Free quantity must be non-negative'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_conv_factor < 1 OR v_conv_factor > 10000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Conversion factor must be between 1 and 10000'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_gst_rate < 0 OR v_gst_rate > 100 THEN
      RAISE EXCEPTION 'INVALID_INPUT: GST rate must be between 0 and 100'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_discount_pct < 0 OR v_discount_pct > 100 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Discount percent must be between 0 and 100'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_mrp < 0 OR v_mrp > 99999999
       OR v_purchase_rate < 0 OR v_purchase_rate > 99999999
       OR v_sale_rate < 0 OR v_sale_rate > 99999999 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Purchase item rates are invalid'
        USING ERRCODE = 'P0002';
    END IF;
    IF v_reorder_level > 100000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Reorder level is too large'
        USING ERRCODE = 'P0002';
    END IF;

    v_add_base := (v_qty_packs::BIGINT * v_conv_factor::BIGINT) + v_free_base::BIGINT;
    IF v_add_base <= 0 OR v_add_base > 100000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Added quantity must be between 1 and 100000000'
        USING ERRCODE = 'P0002';
    END IF;

    v_batch_no := TRIM(COALESCE(v_item->>'batch_no', ''));
    IF LENGTH(v_batch_no) = 0 OR LENGTH(v_batch_no) > 64 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Batch number is required (max 64 characters)'
        USING ERRCODE = 'P0002';
    END IF;

    v_barcode := NULLIF(TRIM(COALESCE(v_item->>'barcode', '')), '');
    v_sku := NULLIF(TRIM(COALESCE(v_item->>'sku', '')), '');

    IF v_product_id IS NULL THEN
      v_product_name := TRIM(COALESCE(v_item->>'name', ''));
      IF LENGTH(v_product_name) = 0 OR LENGTH(v_product_name) > 150 THEN
        RAISE EXCEPTION 'INVALID_INPUT: Product name is required for new products'
          USING ERRCODE = 'P0002';
      END IF;

      -- Reuse an existing product before creating a duplicate: barcode first,
      -- then SKU, then case-insensitive product name.
      IF v_barcode IS NOT NULL THEN
        SELECT id, conversion_factor INTO v_match_id, v_match_conv
        FROM products
        WHERE shop_id = p_shop_id AND UPPER(TRIM(barcode)) = UPPER(v_barcode)
        LIMIT 1;
        IF v_match_id IS NOT NULL THEN
          v_product_id := v_match_id;
          v_conv_factor := v_match_conv;
        END IF;
      END IF;
      IF v_product_id IS NULL AND v_sku IS NOT NULL THEN
        SELECT id, conversion_factor INTO v_match_id, v_match_conv
        FROM products
        WHERE shop_id = p_shop_id AND UPPER(TRIM(sku)) = UPPER(v_sku)
        LIMIT 1;
        IF v_match_id IS NOT NULL THEN
          v_product_id := v_match_id;
          v_conv_factor := v_match_conv;
        END IF;
      END IF;
      IF v_product_id IS NULL THEN
        SELECT id, conversion_factor INTO v_match_id, v_match_conv
        FROM products
        WHERE shop_id = p_shop_id AND LOWER(TRIM(name)) = LOWER(v_product_name)
        ORDER BY created_at ASC
        LIMIT 1;
        IF v_match_id IS NOT NULL THEN
          v_product_id := v_match_id;
          v_conv_factor := v_match_conv;
        END IF;
      END IF;

      IF v_product_id IS NOT NULL THEN
        -- Existing product conversion factor wins over the client hint.
        v_add_base := (v_qty_packs::BIGINT * v_conv_factor::BIGINT) + v_free_base::BIGINT;
        IF v_add_base <= 0 OR v_add_base > 100000000 THEN
          RAISE EXCEPTION 'INVALID_INPUT: Added quantity exceeds allowed stock limit'
            USING ERRCODE = 'P0002';
        END IF;
        UPDATE products
        SET preferred_supplier_id = COALESCE(preferred_supplier_id, p_supplier_id),
            updated_at = NOW()
        WHERE id = v_product_id AND shop_id = p_shop_id;
      ELSE
        INSERT INTO products (
          shop_id, name, sku, barcode, hsn_code, category, salt_composition,
          tax_mode, gst_rate, pack_unit, loose_unit, conversion_factor,
          reorder_level_base, preferred_supplier_id, is_public_catalog
        )
        VALUES (
          p_shop_id,
          v_product_name,
          v_sku,
          v_barcode,
          NULLIF(v_item->>'hsn_code', ''),
          NULLIF(v_item->>'category', ''),
          NULLIF(v_item->>'salt_composition', ''),
          v_tax_mode::tax_mode,
          v_gst_rate,
          COALESCE(NULLIF(LEFT(TRIM(v_item->>'pack_unit'), 20), ''), 'PACK'),
          COALESCE(NULLIF(LEFT(TRIM(v_item->>'loose_unit'), 20), ''), 'UNIT'),
          v_conv_factor,
          v_reorder_level,
          p_supplier_id,
          v_public_catalog
        )
        RETURNING id, conversion_factor INTO v_product_id, v_conv_factor;
      END IF;
    ELSE
      SELECT conversion_factor INTO v_conv_factor
      FROM products
      WHERE id = v_product_id AND shop_id = p_shop_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Product % not found', v_product_id
          USING ERRCODE = 'P0002';
      END IF;

      v_add_base := (v_qty_packs::BIGINT * v_conv_factor::BIGINT) + v_free_base::BIGINT;
      IF v_add_base <= 0 OR v_add_base > 100000000 THEN
        RAISE EXCEPTION 'INVALID_INPUT: Added quantity exceeds allowed stock limit'
          USING ERRCODE = 'P0002';
      END IF;
    END IF;

    INSERT INTO batches (
      shop_id, product_id, batch_no, expiry_date,
      mrp, purchase_rate, sale_rate, qty_available_base
    )
    VALUES (
      p_shop_id,
      v_product_id,
      v_batch_no,
      CAST(v_expiry_text AS DATE),
      v_mrp,
      v_purchase_rate,
      v_sale_rate,
      v_add_base::INTEGER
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

    -- Server-side bill total (mirrors client GST engine for purchases).
    v_gross := ROUND(v_qty_packs::NUMERIC * v_purchase_rate, 2);
    v_line_discount := ROUND(v_gross * v_discount_pct / 100.0, 2);
    v_line_net := v_gross - v_line_discount;
    IF v_tax_mode = 'inclusive' THEN
      v_taxable := ROUND(v_line_net / (1 + (v_gst_rate / 100.0)), 2);
      v_line_tax := v_line_net - v_taxable;
    ELSE
      v_taxable := v_line_net;
      v_line_tax := ROUND(v_taxable * v_gst_rate / 100.0, 2);
    END IF;
    v_line_total := v_taxable + v_line_tax;
    v_bill_computed := v_bill_computed + v_line_total;

    v_processed_count := v_processed_count + 1;
  END LOOP;

  v_computed_grand := ROUND(v_bill_computed, 0);
  IF ABS(v_computed_grand - p_bill_total) > 0.01 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Bill total % does not match computed total %',
      p_bill_total, v_computed_grand
      USING ERRCODE = 'P0002';
  END IF;

  IF p_supplier_id IS NOT NULL THEN
    SELECT current_balance INTO v_party_balance
    FROM parties
    WHERE id = p_supplier_id AND shop_id = p_shop_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Supplier % not found', p_supplier_id
        USING ERRCODE = 'P0002';
    END IF;

    v_party_balance := v_party_balance - v_computed_grand;

    UPDATE parties
    SET current_balance = v_party_balance,
        updated_at = NOW()
    WHERE id = p_supplier_id AND shop_id = p_shop_id;

    INSERT INTO ledger_entries (
      shop_id, party_id, ref_type, ref_id, debit, credit, running_balance, notes, created_by
    )
    VALUES (
      p_shop_id, p_supplier_id, 'purchase_bill', NULL,
      0.00, v_computed_grand, v_party_balance,
      'Purchase Bill ' || TRIM(p_bill_no), v_caller_id
    );
  END IF;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'commit_purchase_bill', 'purchase_bill', p_supplier_id,
    jsonb_build_object(
      'bill_no', TRIM(p_bill_no),
      'bill_total', v_computed_grand,
      'items_count', v_processed_count
    )
  );

  v_result := jsonb_build_object(
    'bill_no', TRIM(p_bill_no),
    'bill_total', v_computed_grand,
    'items_processed', v_processed_count
  );

  IF v_key IS NOT NULL THEN
    INSERT INTO rpc_idempotency (shop_id, scope, idempotency_key, response)
    VALUES (p_shop_id, 'purchase_bill', v_key, v_result)
    ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result || jsonb_build_object('idempotent_replay', FALSE);
END;
$$;

REVOKE ALL ON FUNCTION commit_purchase_bill(UUID, UUID, TEXT, NUMERIC, JSONB, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION commit_purchase_bill(UUID, UUID, TEXT, NUMERIC, JSONB, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION commit_purchase_bill(UUID, UUID, TEXT, NUMERIC, JSONB, TEXT) TO service_role;


-- ============================================================================
-- 9. Delivery completion RPC: atomic POD + invoice amount_paid + ledger/party
-- ============================================================================

CREATE OR REPLACE FUNCTION complete_delivery(
  p_shop_id UUID,
  p_delivery_id UUID,
  p_status delivery_status,
  p_amount_collected NUMERIC(12,2) DEFAULT 0,
  p_collection_mode payment_mode DEFAULT NULL,
  p_pod_photo_url TEXT DEFAULT NULL,
  p_pod_signature_data TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_delivery RECORD;
  v_invoice RECORD;
  v_party_balance NUMERIC(12,2);
  v_collected NUMERIC(12,2) := 0.00;
  v_due NUMERIC(12,2);
  v_new_amount_paid NUMERIC(12,2);
  v_ledger_id UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('delivered', 'failed') THEN
    RAISE EXCEPTION 'INVALID_INPUT: Delivery can only be completed as delivered or failed'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_delivery
  FROM deliveries
  WHERE id = p_delivery_id AND shop_id = p_shop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Delivery not found in shop'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT (
    user_has_shop_role(p_shop_id, ARRAY['owner', 'admin']::user_role[])
    OR (
      v_delivery.delivery_user_id = v_caller_id
      AND user_has_shop_role(p_shop_id, ARRAY['delivery']::user_role[])
    )
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller cannot complete this delivery'
      USING ERRCODE = '42501';
  END IF;

  IF v_delivery.status NOT IN ('assigned', 'out_for_delivery') THEN
    RAISE EXCEPTION 'INVALID_STATE: Delivery is already %', v_delivery.status
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM set_config('app.delivery_completion', 'on', TRUE);

  IF p_status = 'failed' THEN
    UPDATE deliveries
    SET status = 'failed', updated_at = NOW()
    WHERE id = p_delivery_id AND shop_id = p_shop_id;

    INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
    VALUES (
      p_shop_id, v_caller_id, 'complete_delivery_failed', 'delivery', p_delivery_id,
      jsonb_build_object('invoice_id', v_delivery.invoice_id)
    );

    RETURN jsonb_build_object(
      'delivery_id', p_delivery_id,
      'status', 'failed',
      'amount_collected', 0.00
    );
  END IF;

  v_collected := ROUND(COALESCE(p_amount_collected, 0), 2);
  IF v_collected < 0 OR v_collected > 9999999999 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Collected amount is invalid'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_collected > 0
     AND (p_collection_mode IS NULL
          OR p_collection_mode NOT IN ('cash', 'upi', 'card')) THEN
    RAISE EXCEPTION 'INVALID_INPUT: Collection mode must be cash, UPI or card when an amount is collected'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_pod_photo_url IS NOT NULL THEN
    IF LENGTH(p_pod_photo_url) > 500
       OR (
         p_pod_photo_url !~* ('^' || p_shop_id::TEXT || '/[A-Za-z0-9._-]+$')
         AND p_pod_photo_url !~ '^https?://[^[:space:]]+$'
       ) THEN
      RAISE EXCEPTION 'INVALID_INPUT: POD photo path must belong to this shop'
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF p_pod_signature_data IS NOT NULL
     AND LENGTH(p_pod_signature_data) > 500000 THEN
    RAISE EXCEPTION 'INVALID_INPUT: POD signature is too large'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_invoice
  FROM invoices
  WHERE id = v_delivery.invoice_id AND shop_id = p_shop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Delivery invoice not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_invoice.status <> 'posted' THEN
    RAISE EXCEPTION 'INVALID_STATE: Cannot collect against a % invoice', v_invoice.status
      USING ERRCODE = 'P0002';
  END IF;

  v_due := v_invoice.grand_total - v_invoice.amount_paid;
  IF v_collected > v_due THEN
    RAISE EXCEPTION 'INVALID_INPUT: Collected amount % exceeds invoice balance due %',
      v_collected, v_due
      USING ERRCODE = 'P0002';
  END IF;

  v_new_amount_paid := v_invoice.amount_paid + v_collected;

  IF v_collected > 0 THEN
    UPDATE invoices
    SET amount_paid = v_new_amount_paid
    WHERE id = v_invoice.id AND shop_id = p_shop_id;
  END IF;

  IF v_collected > 0 AND v_invoice.party_id IS NOT NULL THEN
    SELECT current_balance INTO v_party_balance
    FROM parties
    WHERE id = v_invoice.party_id AND shop_id = p_shop_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Invoice party not found'
        USING ERRCODE = 'P0002';
    END IF;

    v_party_balance := v_party_balance - v_collected;

    UPDATE parties
    SET current_balance = v_party_balance,
        updated_at = NOW()
    WHERE id = v_invoice.party_id AND shop_id = p_shop_id;

    INSERT INTO ledger_entries (
      shop_id, party_id, ref_type, ref_id, debit, credit, running_balance, notes, created_by
    )
    VALUES (
      p_shop_id, v_invoice.party_id, 'delivery_collection', v_invoice.id,
      0.00, v_collected, v_party_balance,
      'Delivery Collection ' || v_invoice.invoice_no, v_caller_id
    )
    RETURNING id INTO v_ledger_id;
  END IF;

  UPDATE deliveries
  SET status = 'delivered',
      amount_collected = v_collected,
      collection_mode = CASE WHEN v_collected > 0 THEN p_collection_mode ELSE NULL END,
      pod_photo_url = p_pod_photo_url,
      pod_signature_data = p_pod_signature_data,
      updated_at = NOW()
  WHERE id = p_delivery_id AND shop_id = p_shop_id;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'complete_delivery', 'delivery', p_delivery_id,
    jsonb_build_object(
      'invoice_id', v_invoice.id,
      'amount_collected', v_collected,
      'collection_mode', p_collection_mode,
      'invoice_amount_paid', v_new_amount_paid,
      'ledger_entry_id', v_ledger_id
    )
  );

  RETURN jsonb_build_object(
    'delivery_id', p_delivery_id,
    'status', 'delivered',
    'amount_collected', v_collected,
    'invoice_id', v_invoice.id,
    'invoice_amount_paid', v_new_amount_paid
  );
END;
$$;

REVOKE ALL ON FUNCTION complete_delivery(UUID, UUID, delivery_status, NUMERIC, payment_mode, TEXT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION complete_delivery(UUID, UUID, delivery_status, NUMERIC, payment_mode, TEXT, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION complete_delivery(UUID, UUID, delivery_status, NUMERIC, payment_mode, TEXT, TEXT) TO service_role;


-- ============================================================================
-- 10. Salesman read access to Khata ledger + POD upload policy scoping
-- ============================================================================

DROP POLICY IF EXISTS ledger_entries_select_member ON ledger_entries;
CREATE POLICY ledger_entries_select_member ON ledger_entries
  FOR SELECT TO authenticated
  USING (
    user_has_shop_role(
      shop_id,
      ARRAY['owner', 'admin', 'cashier', 'salesman']::user_role[]
    )
  );

DROP POLICY IF EXISTS pod_photos_select_member ON storage.objects;
CREATE POLICY pod_photos_select_member ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'pod-photos'
    AND CASE
      WHEN (storage.foldername(name))[1] ~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND name !~ '(^|/)\.{1,2}(/|$)'
        AND POSITION(E'\\' IN name) = 0
      THEN user_has_shop_role(
        ((storage.foldername(name))[1])::UUID,
        ARRAY['owner', 'admin', 'cashier', 'staff', 'delivery']::user_role[]
      )
      ELSE FALSE
    END
  );

DROP POLICY IF EXISTS pod_photos_insert_member ON storage.objects;
CREATE POLICY pod_photos_insert_member ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'pod-photos'
    AND CASE
      WHEN (storage.foldername(name))[1] ~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND name !~ '(^|/)\.{1,2}(/|$)'
        AND POSITION(E'\\' IN name) = 0
      THEN user_has_shop_role(
        ((storage.foldername(name))[1])::UUID,
        ARRAY['owner', 'admin', 'delivery']::user_role[]
      )
      ELSE FALSE
    END
  );

DROP POLICY IF EXISTS pod_photos_update_member ON storage.objects;
CREATE POLICY pod_photos_update_member ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'pod-photos'
    AND CASE
      WHEN (storage.foldername(name))[1] ~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND name !~ '(^|/)\.{1,2}(/|$)'
        AND POSITION(E'\\' IN name) = 0
      THEN user_has_shop_role(
        ((storage.foldername(name))[1])::UUID,
        ARRAY['owner', 'admin', 'delivery']::user_role[]
      )
      ELSE FALSE
    END
  )
  WITH CHECK (
    bucket_id = 'pod-photos'
    AND CASE
      WHEN (storage.foldername(name))[1] ~*
        '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND name !~ '(^|/)\.{1,2}(/|$)'
        AND POSITION(E'\\' IN name) = 0
      THEN user_has_shop_role(
        ((storage.foldername(name))[1])::UUID,
        ARRAY['owner', 'admin', 'delivery']::user_role[]
      )
      ELSE FALSE
    END
  );
