-- VyaparAI ERP Team Invite Codes, POD Storage Bucket & Stock Adjustment RPC
-- Author: Mani PP

-- ============================================================================
-- 1. Shop Invite Code
-- ============================================================================

ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS invite_code TEXT UNIQUE
  DEFAULT UPPER(SUBSTR(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 8));

UPDATE shops
SET invite_code = UPPER(SUBSTR(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 8))
WHERE invite_code IS NULL;

CREATE OR REPLACE FUNCTION regenerate_shop_invite_code(
  p_shop_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_new_code TEXT;
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Only owner or admin can regenerate invite code'
      USING ERRCODE = '42501';
  END IF;

  v_new_code := UPPER(SUBSTR(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 8));

  UPDATE shops
  SET invite_code = v_new_code,
      updated_at = NOW()
  WHERE id = p_shop_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shop % not found', p_shop_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'regenerate_shop_invite_code', 'shop', p_shop_id,
    jsonb_build_object('invite_code', v_new_code)
  );

  RETURN jsonb_build_object('invite_code', v_new_code);
END;
$$;

-- ============================================================================
-- 2. Join Shop by Invite Code RPC
-- ============================================================================

CREATE OR REPLACE FUNCTION join_shop_by_invite_code(
  p_invite_code TEXT,
  p_full_name TEXT,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_shop RECORD;
  v_existing_id UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Authentication required'
      USING ERRCODE = '42501';
  END IF;

  IF p_invite_code IS NULL OR TRIM(p_invite_code) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Invite code is required'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_full_name IS NULL OR TRIM(p_full_name) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Full name is required'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT id, name
  INTO v_shop
  FROM shops
  WHERE invite_code = UPPER(TRIM(p_invite_code));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Invalid shop invite code'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT id INTO v_existing_id
  FROM users_roles
  WHERE shop_id = v_shop.id
    AND user_id = v_caller_id;

  IF FOUND THEN
    RAISE EXCEPTION 'DUPLICATE_MEMBERSHIP: You are already a member of %', v_shop.name
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO users_roles (shop_id, user_id, role, full_name, phone, is_active)
  VALUES (
    v_shop.id,
    v_caller_id,
    'staff',
    TRIM(p_full_name),
    NULLIF(TRIM(COALESCE(p_phone, '')), ''),
    TRUE
  );

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    v_shop.id, v_caller_id, 'join_shop_by_invite_code', 'users_roles', v_caller_id,
    jsonb_build_object('role', 'staff', 'full_name', TRIM(p_full_name))
  );

  RETURN jsonb_build_object(
    'shop_id', v_shop.id,
    'shop_name', v_shop.name,
    'role', 'staff'
  );
END;
$$;

-- ============================================================================
-- 3. Atomic Batch Stock Adjustment RPC
-- ============================================================================

CREATE OR REPLACE FUNCTION adjust_batch_stock(
  p_shop_id UUID,
  p_batch_id UUID,
  p_delta_base INTEGER,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_batch RECORD;
  v_new_qty INTEGER;
BEGIN
  IF v_caller_id IS NULL OR NOT user_has_shop_role(
    p_shop_id,
    ARRAY['owner', 'admin', 'staff']::user_role[]
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Caller lacks stock adjustment permission'
      USING ERRCODE = '42501';
  END IF;

  IF p_delta_base IS NULL OR p_delta_base = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: Delta must be non-zero'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_reason IS NULL OR TRIM(p_reason) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: Adjustment reason is required'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_batch
  FROM batches
  WHERE id = p_batch_id AND shop_id = p_shop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Batch % not found in shop', p_batch_id
      USING ERRCODE = 'P0002';
  END IF;

  v_new_qty := v_batch.qty_available_base + p_delta_base;
  IF v_new_qty < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK: Resulting stock cannot be negative (available: %, delta: %)',
      v_batch.qty_available_base, p_delta_base
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE batches
  SET qty_available_base = v_new_qty,
      updated_at = NOW()
  WHERE id = p_batch_id;

  INSERT INTO audit_logs (shop_id, user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_shop_id, v_caller_id, 'adjust_batch_stock', 'batch', p_batch_id,
    jsonb_build_object(
      'previous_qty', v_batch.qty_available_base,
      'delta_base', p_delta_base,
      'new_qty', v_new_qty,
      'reason', TRIM(p_reason)
    )
  );

  RETURN jsonb_build_object(
    'batch_id', p_batch_id,
    'previous_qty', v_batch.qty_available_base,
    'new_qty', v_new_qty
  );
END;
$$;

-- ============================================================================
-- 4. Private POD Photos Storage Bucket & RLS
-- ============================================================================

INSERT INTO storage.buckets (id, name, public)
VALUES ('pod-photos', 'pod-photos', FALSE)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS pod_photos_select_member ON storage.objects;
CREATE POLICY pod_photos_select_member ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'pod-photos'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    AND user_has_shop_role(
      (storage.foldername(name))[1]::UUID,
      ARRAY['owner', 'admin', 'cashier', 'staff', 'delivery']::user_role[]
    )
  );

DROP POLICY IF EXISTS pod_photos_insert_member ON storage.objects;
CREATE POLICY pod_photos_insert_member ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'pod-photos'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f-]{36}$'
    AND user_has_shop_role(
      (storage.foldername(name))[1]::UUID,
      ARRAY['owner', 'admin', 'delivery']::user_role[]
    )
  );
