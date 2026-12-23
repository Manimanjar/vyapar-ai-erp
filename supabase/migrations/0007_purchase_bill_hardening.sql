-- VyaparAI ERP: Purchase Bill RPC Hardening & Row Discount Validation
-- Author: Mani PP

-- Harden commit_purchase_bill:
--   * validate quantities, free quantity, rates, GST, discount and totals
--   * apply row-level discount_percent to the server-computed bill total
--   * reject client/server bill total mismatches (prevents ledger tampering)
--   * validate new-product fields and batch metadata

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
  v_product_name TEXT;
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
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin', 'staff']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller lacks purchase permission'
      USING ERRCODE = '42501';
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
    -- Catch malformed numeric/date casts as clean INVALID_INPUT errors.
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

    v_tax_mode := LOWER(TRIM(COALESCE(NULLIF(v_item->>'tax_mode', ''), 'exclusive')));
    IF v_tax_mode NOT IN ('inclusive', 'exclusive') THEN
      RAISE EXCEPTION 'INVALID_INPUT: Invalid tax mode %', v_tax_mode
        USING ERRCODE = 'P0002';
    END IF;

    IF v_qty_packs < 1 OR v_qty_packs > 1000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Quantity in packs must be between 1 and 1000000'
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

    IF v_product_id IS NULL THEN
      v_product_name := TRIM(COALESCE(v_item->>'name', ''));
      IF LENGTH(v_product_name) = 0 OR LENGTH(v_product_name) > 150 THEN
        RAISE EXCEPTION 'INVALID_INPUT: Product name is required for new products'
          USING ERRCODE = 'P0002';
      END IF;

      INSERT INTO products (
        shop_id, name, sku, barcode, hsn_code, category, salt_composition,
        tax_mode, gst_rate, pack_unit, loose_unit, conversion_factor,
        preferred_supplier_id
      )
      VALUES (
        p_shop_id,
        v_product_name,
        NULLIF(v_item->>'sku', ''),
        NULLIF(v_item->>'barcode', ''),
        NULLIF(v_item->>'hsn_code', ''),
        NULLIF(v_item->>'category', ''),
        NULLIF(v_item->>'salt_composition', ''),
        v_tax_mode::tax_mode,
        v_gst_rate,
        COALESCE(NULLIF(LEFT(TRIM(v_item->>'pack_unit'), 20), ''), 'PACK'),
        COALESCE(NULLIF(LEFT(TRIM(v_item->>'loose_unit'), 20), ''), 'UNIT'),
        v_conv_factor,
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

      -- Existing product's real conversion factor overrides any client hint.
      v_add_base := (v_qty_packs::BIGINT * v_conv_factor::BIGINT) + v_free_base::BIGINT;
      IF v_add_base > 100000000 THEN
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

  RETURN jsonb_build_object(
    'bill_no', TRIM(p_bill_no),
    'bill_total', v_computed_grand,
    'items_processed', v_processed_count
  );
END;
$$;

-- ============================================================================
-- Harden submit_b2b_order: strict input validation, duplicate guard and
-- stock-quantity check against valid (non-expired) batches.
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
  v_available_qty BIGINT;
  v_sale_rate NUMERIC(12,2);
  v_estimated_total NUMERIC(12,2) := 0.00;
  v_validated_items JSONB := '[]'::jsonb;
  v_seen_products JSONB := '{}'::jsonb;
  v_order_id UUID;
  v_customer_name TEXT;
  v_customer_phone TEXT;
BEGIN
  SELECT id INTO v_shop_id
  FROM shops
  WHERE slug = p_shop_slug;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop slug % not found', p_shop_slug
      USING ERRCODE = 'P0002';
  END IF;

  v_customer_name := TRIM(COALESCE(p_customer_name, ''));
  IF LENGTH(v_customer_name) < 2 OR LENGTH(v_customer_name) > 150 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Customer name must be 2 to 150 characters'
      USING ERRCODE = 'P0002';
  END IF;

  v_customer_phone := TRIM(COALESCE(p_customer_phone, ''));
  IF v_customer_phone !~ '^[6-9][0-9]{9}$' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Valid 10-digit mobile number required'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_gps_lat IS NOT NULL AND (p_gps_lat < -90 OR p_gps_lat > 90) THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invalid GPS latitude'
      USING ERRCODE = 'P0002';
  END IF;
  IF p_gps_lng IS NOT NULL AND (p_gps_lng < -180 OR p_gps_lng > 180) THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invalid GPS longitude'
      USING ERRCODE = 'P0002';
  END IF;

  -- Anti-spam guard: max 5 orders per customer_phone per shop within 15 minutes
  SELECT COUNT(*) INTO v_recent_count
  FROM sales_orders
  WHERE shop_id = v_shop_id
    AND customer_phone = v_customer_phone
    AND created_at >= NOW() - INTERVAL '15 minutes';

  IF v_recent_count >= 5 THEN
    RAISE EXCEPTION 'RATE_LIMIT_EXCEEDED: Too many orders from this phone number. Please try again after 15 minutes.'
      USING ERRCODE = 'P0005';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Order must contain 1 to 100 items'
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

    IF v_seen_products ? (v_product_id::TEXT) THEN
      RAISE EXCEPTION 'INVALID_INPUT: Duplicate product in order'
        USING ERRCODE = 'P0002';
    END IF;
    v_seen_products := v_seen_products || jsonb_build_object(v_product_id::TEXT, TRUE);

    IF (v_item->>'qty_base') IS NULL
       OR (v_item->>'qty_base') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'INVALID_INPUT: Quantity must be a positive integer'
        USING ERRCODE = 'P0002';
    END IF;
    BEGIN
      v_qty := (v_item->>'qty_base')::NUMERIC::INTEGER;
    EXCEPTION
      WHEN numeric_value_out_of_range THEN
        RAISE EXCEPTION 'INVALID_INPUT: Quantity must be a positive integer'
          USING ERRCODE = 'P0002';
    END;

    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 1000000 THEN
      RAISE EXCEPTION 'INVALID_INPUT: Quantity must be between 1 and 1000000'
        USING ERRCODE = 'P0002';
    END IF;

    -- Only active, non-expired batches may price/fulfil a public-catalog order.
    SELECT COALESCE(SUM(b.qty_available_base), 0), MAX(b.sale_rate)
    INTO v_available_qty, v_sale_rate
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

    IF v_available_qty < v_qty THEN
      RAISE EXCEPTION 'INVALID_INPUT: Insufficient stock for product % (available %, requested %)',
        v_product_id, v_available_qty, v_qty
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
    v_shop_id, 'b2b_catalog', NULL, v_customer_name, v_customer_phone,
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

-- ============================================================================
-- Expose available stock in public catalog so storefront can cap cart qty
-- (submit_b2b_order still enforces stock server-side).
-- ============================================================================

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
        'in_stock', COALESCE(b.total_qty, 0) > 0,
        'available_qty_base', COALESCE(b.total_qty, 0)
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

GRANT EXECUTE ON FUNCTION get_public_catalog(TEXT) TO anon, authenticated;
