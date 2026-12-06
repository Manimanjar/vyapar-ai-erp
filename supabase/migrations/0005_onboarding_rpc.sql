-- VyaparAI ERP Onboarding RLS & Initial Owner Bootstrap
-- Author: Mani PP

-- 1. Track shop creator so INSERT ... RETURNING id passes SELECT RLS during onboarding
ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS created_by UUID DEFAULT auth.uid();

DROP POLICY IF EXISTS shops_select_member ON shops;
CREATE POLICY shops_select_member ON shops
  FOR SELECT USING (
    created_by = auth.uid()
    OR user_has_shop_role(id, ARRAY['owner', 'admin', 'cashier', 'staff', 'salesman', 'delivery']::user_role[])
  );

-- 2. Allow initial owner bootstrap in guard_users_roles_escalation()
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

  -- Allow bootstrapping the very first owner of a brand-new shop
  IF TG_OP = 'INSERT'
     AND NEW.role = 'owner'
     AND NEW.user_id = v_caller
     AND NOT EXISTS (
       SELECT 1 FROM users_roles ur WHERE ur.shop_id = v_target_shop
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

-- 3. Safe INSERT policies for authenticated shop onboarding
DROP POLICY IF EXISTS shops_insert_authenticated ON shops;
CREATE POLICY shops_insert_authenticated ON shops
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS shop_sequences_insert_onboarding ON shop_sequences;
CREATE POLICY shop_sequences_insert_onboarding ON shop_sequences
  FOR INSERT TO authenticated
  WITH CHECK (
    user_has_shop_role(shop_id, ARRAY['owner', 'admin']::user_role[])
    OR NOT EXISTS (
      SELECT 1 FROM users_roles ur WHERE ur.shop_id = shop_sequences.shop_id
    )
  );

DROP POLICY IF EXISTS users_roles_insert_initial_owner ON users_roles;
CREATE POLICY users_roles_insert_initial_owner ON users_roles
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND role = 'owner'
    AND NOT EXISTS (
      SELECT 1 FROM users_roles ur WHERE ur.shop_id = users_roles.shop_id
    )
  );
