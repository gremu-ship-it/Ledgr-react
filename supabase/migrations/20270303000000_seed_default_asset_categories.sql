-- Seed the 7 standard fixed-asset categories for new businesses and
-- idempotently backfill active, non-deleted businesses that currently have
-- zero rows in public.asset_categories.
--
-- Root cause:
--   20260815000000_phase8b_reconstruct_rpcs.sql switched
--   create_business_with_owner to call seed_new_business(jsonb), which inserts
--   the 166-account chart of accounts and optional PAYE bands without calling
--   the legacy asset-category seeding block from seed_new_business(uuid).
--   Every business provisioned on or after that change started with zero
--   asset_categories rows.
--
-- Version reservation:
--   20270301000000 is the deployed production/staging head and main head.
--   20270302000000 is reserved by open PR #461 (CORE-005).
--   20270303000000 is forward-only and unreserved.
--
-- Verified read-only against the 8 zero-category production businesses
-- (152/152 leaf accounts) and 2 zero-category staging businesses (38/38 leaf
-- accounts): all 19 referenced codes are unique, active, non-group,
-- non-deleted leaf accounts with matching account_type and normal_balance.
-- 1517 (Office Equipment) has no matching accumulated-depreciation or expense
-- account and is intentionally left unmapped. Software links to 1532/1533/6806
-- (the intangibles amortisation pair).
--
-- Idempotency & schema-shape note:
--   Live production has asset_categories_business_id_name_key
--   UNIQUE (business_id, name), whereas 20250101000000_base_schema.sql omits
--   it. The helper serialises per business via pg_advisory_xact_lock and uses
--   IF EXISTS + WHERE NOT EXISTS rather than bare ON CONFLICT (business_id,
--   name), so it is safe and idempotent on both repository and production
--   shapes. Any business with at least one existing asset_categories row
--   (active, customised, or inactive) is left completely untouched.

CREATE OR REPLACE FUNCTION public._ledgr_seed_default_asset_categories(p_business_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted integer := 0;
BEGIN
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION '_ledgr_seed_default_asset_categories: p_business_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.businesses b
    WHERE b.id = p_business_id
  ) THEN
    RAISE EXCEPTION '_ledgr_seed_default_asset_categories: business % does not exist', p_business_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Serialise concurrent provisioning for the same business.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ledgr:seed_default_asset_categories:' || p_business_id::text, 0)
  );

  -- Preserve every business that already has any category row (active,
  -- customised, or deactivated).
  IF EXISTS (
    SELECT 1
    FROM public.asset_categories ac
    WHERE ac.business_id = p_business_id
  ) THEN
    RETURN 0;
  END IF;

  WITH defaults(
    name,
    is_depreciable,
    depreciation_method,
    useful_life_years,
    residual_percent,
    mra_depreciation_rate,
    asset_code,
    accum_dep_code,
    dep_expense_code
  ) AS (
    VALUES
      ('Buildings',          true,  'straight_line'::public.depreciation_method,    40,   10::numeric,    2.5::numeric,   '1512', '1521', '6801'),
      ('Plant & Machinery',  true,  'reducing_balance'::public.depreciation_method, NULL,  0::numeric,   25::numeric,     '1514', '1523', '6803'),
      ('Motor Vehicles',     true,  'reducing_balance'::public.depreciation_method, NULL,  0::numeric,   25::numeric,     '1513', '1522', '6802'),
      ('Office Furniture',   true,  'straight_line'::public.depreciation_method,    10,   10::numeric,   10::numeric,     '1515', '1524', '6804'),
      ('Computer Equipment', true,  'straight_line'::public.depreciation_method,     3,    0::numeric,   33.33::numeric,  '1516', '1525', '6805'),
      ('Software',           true,  'straight_line'::public.depreciation_method,     3,    0::numeric,   33.33::numeric,  '1532', '1533', '6806'),
      ('Land',               false, 'straight_line'::public.depreciation_method,    NULL,  0::numeric,    0::numeric,     '1511', NULL,   NULL)
  ),
  resolved AS (
    SELECT
      d.name,
      d.is_depreciable,
      d.depreciation_method,
      d.useful_life_years,
      d.residual_percent,
      d.mra_depreciation_rate,
      (
        SELECT CASE WHEN COUNT(*) = 1 THEN MIN(a.id::text)::uuid ELSE NULL END
        FROM public.accounts a
        WHERE a.business_id = p_business_id
          AND a.code = d.asset_code
          AND a.account_type = 'asset'
          AND a.normal_balance = 'debit'
          AND a.is_group = false
          AND a.is_active = true
          AND a.deleted_at IS NULL
      ) AS asset_account_id,
      CASE
        WHEN d.accum_dep_code IS NULL THEN NULL::uuid
        ELSE (
          SELECT CASE WHEN COUNT(*) = 1 THEN MIN(a.id::text)::uuid ELSE NULL END
          FROM public.accounts a
          WHERE a.business_id = p_business_id
            AND a.code = d.accum_dep_code
            AND a.account_type = 'asset'
            AND a.normal_balance = 'credit'
            AND a.is_group = false
            AND a.is_active = true
            AND a.deleted_at IS NULL
        )
      END AS accumulated_dep_account_id,
      CASE
        WHEN d.dep_expense_code IS NULL THEN NULL::uuid
        ELSE (
          SELECT CASE WHEN COUNT(*) = 1 THEN MIN(a.id::text)::uuid ELSE NULL END
          FROM public.accounts a
          WHERE a.business_id = p_business_id
            AND a.code = d.dep_expense_code
            AND a.account_type = 'expense'
            AND a.normal_balance = 'debit'
            AND a.is_group = false
            AND a.is_active = true
            AND a.deleted_at IS NULL
        )
      END AS dep_expense_account_id
    FROM defaults d
  )
  INSERT INTO public.asset_categories (
    business_id,
    name,
    is_depreciable,
    depreciation_method,
    useful_life_years,
    residual_percent,
    mra_depreciation_rate,
    asset_account_id,
    accumulated_dep_account_id,
    dep_expense_account_id,
    is_active
  )
  SELECT
    p_business_id,
    r.name,
    r.is_depreciable,
    r.depreciation_method,
    r.useful_life_years,
    r.residual_percent,
    r.mra_depreciation_rate,
    r.asset_account_id,
    r.accumulated_dep_account_id,
    r.dep_expense_account_id,
    true
  FROM resolved r
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.asset_categories existing
    WHERE existing.business_id = p_business_id
      AND existing.name = r.name
  );

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public._ledgr_seed_default_asset_categories(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public._ledgr_seed_default_asset_categories(uuid) IS
  'Internal helper called by seed_new_business(jsonb) and migration 20270303000000 backfill. '
  'Inserts the 7 standard asset categories for a business only when it has zero existing '
  'asset_categories rows, linking uniquely matched active non-group leaf COA accounts.';

-- Wrap public.seed_new_business(jsonb) using the repository rename-wrapper
-- pattern (see 20261019000001_business_profile_capabilities.sql) so the
-- 166-account COA core stays unchanged and this migration can be re-applied
-- safely without stacking wrappers.
--
-- Grant-preservation note:
--   On fresh replay after 20260815000000, only service_role holds EXECUTE on
--   seed_new_business(jsonb). On hosted Supabase (and in the
--   anon_execute_sweep.test.js production-default-ACL harness), platform
--   default privileges left `authenticated` with a direct EXECUTE grant because
--   20260815000000 only revoked PUBLIC, and 20270206000000 intentionally
--   preserved all non-anon grants. Preserve `authenticated` ONLY when it
--   already held EXECUTE before this migration runs (never widen on fresh DBs,
--   never grant PUBLIC or anon, and keep both `_ledgr_*` internals revoked from
--   every client role). Tightening the pre-existing `authenticated` grant on
--   seed_new_business is tracked separately from this provisioning fix.
DO $$
DECLARE
  v_had_auth boolean := false;
BEGIN
  IF to_regprocedure('public._ledgr_seed_new_business_core(jsonb)') IS NULL THEN
    v_had_auth := has_function_privilege('authenticated', 'public.seed_new_business(jsonb)', 'EXECUTE');
    ALTER FUNCTION public.seed_new_business(jsonb)
      RENAME TO _ledgr_seed_new_business_core;
  ELSIF to_regprocedure('public.seed_new_business(jsonb)') IS NOT NULL THEN
    v_had_auth := has_function_privilege('authenticated', 'public.seed_new_business(jsonb)', 'EXECUTE');
  END IF;

  PERFORM set_config(
    'ledgr.m20270303_seed_new_business_had_auth',
    CASE WHEN v_had_auth THEN 'true' ELSE 'false' END,
    false
  );
END
$$;

REVOKE ALL ON FUNCTION public._ledgr_seed_new_business_core(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.seed_new_business(p_biz jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_business_id uuid;
BEGIN
  PERFORM public._ledgr_seed_new_business_core(p_biz);

  v_business_id := NULLIF(p_biz ->> 'business_id', '')::uuid;
  IF v_business_id IS NOT NULL THEN
    PERFORM public._ledgr_seed_default_asset_categories(v_business_id);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_new_business(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_new_business(jsonb)
  TO service_role;

DO $$
BEGIN
  IF current_setting('ledgr.m20270303_seed_new_business_had_auth', true) = 'true' THEN
    GRANT EXECUTE ON FUNCTION public.seed_new_business(jsonb) TO authenticated;
  END IF;
  PERFORM set_config('ledgr.m20270303_seed_new_business_had_auth', '', false);
END
$$;

COMMENT ON FUNCTION public.seed_new_business(jsonb) IS
  'Seeds default chart of accounts (and optional PAYE bands) via '
  '_ledgr_seed_new_business_core, then seeds the 7 standard asset categories '
  'when the business has zero existing asset_categories rows.';

-- Idempotent backfill: active, non-deleted businesses with zero
-- asset_categories rows only. Soft-deleted, inactive, and already-configured
-- businesses (including those whose only categories are inactive) are skipped.
DO $$
DECLARE
  v_biz record;
BEGIN
  FOR v_biz IN
    SELECT b.id
    FROM public.businesses b
    WHERE b.is_active = true
      AND b.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM public.asset_categories ac
        WHERE ac.business_id = b.id
      )
    ORDER BY b.created_at NULLS LAST, b.id
  LOOP
    PERFORM public._ledgr_seed_default_asset_categories(v_biz.id);
  END LOOP;
END
$$;
