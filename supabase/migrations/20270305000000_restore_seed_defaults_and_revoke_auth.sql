-- ============================================================================
-- Migration: Restore default tax_configurations, paye_bands, and Main Warehouse
--            in seed_new_business(jsonb), backfill active zero-row businesses,
--            and revoke authenticated EXECUTE on seed_new_business overloads.
--
-- BACKGROUND (Phase C — platform-wide import & provisioning audit)
--   Migration 20260815000000_phase8b_reconstruct_rpcs.sql switched
--   create_business_with_owner to call seed_new_business(jsonb), which inserts
--   the 166-account chart of accounts and optional caller-supplied paye_bands,
--   but omitted three seeding blocks present in the legacy
--   seed_new_business(uuid) function:
--     1. public.tax_configurations (10 standard Malawi MRA tax codes)
--     2. public.paye_bands (default annual PAYE bands)
--     3. public.inventory_locations ('Main Warehouse', code 'MAIN', default)
--   (Asset categories were already restored and backfilled in PR #462 /
--   20270303000000_seed_default_asset_categories.sql; finance sign-off for
--   those 7 category mappings was approved verbally by the user on 2026-12-17.)
--
--   Note on public.tax_bands (monthly fractional payroll table):
--     Already seeded automatically for every business by
--     seed_payroll_defaults_for_business() (20261206000000_payroll_full_cycle.sql);
--     0 active zero-row businesses exist on production or staging. Untouched here.
--
--   Note on vertical-specific operating models (MANUFACTURING / CONSTRUCTION):
--     CreateBusinessPage calls provision_manufacturing_defaults (3 typed stores,
--     no 'warehouse' row) or provision_construction_defaults (Main Site / Main
--     Store) immediately after create_business_with_owner. When
--     create_business_with_owner is called with MANUFACTURING or CONSTRUCTION in
--     p_operating_models, it sets transaction-local
--     `ledgr.defer_default_warehouse = 'on'` around
--     _ledgr_create_business_with_owner_core so those dedicated bootstraps remain
--     the sole default-location creators. Direct calls to
--     seed_new_business(jsonb) and all other operating models seed 'Main Warehouse'.
--
--   Note on statutory values:
--     - vat_standard uses the owner-approved 17.5% rate effective 2026-01-01
--       with evidence reference matching src/lib/vat.ts and 20261022000000.
--     - tpr_pension matches 20260708000000_tax_compliance_module.sql
--       (employer 10%, employee 5%, effective 2011-01-01, Pension Act 2011).
--     - paye_bands uses the approved Phase 9.2 FY 2026/27 annual bands from
--       20260816000000_phase9_paye_reference_data.sql and src/lib/paye.ts
--       (effective 2025-12-30; NOT the obsolete legacy FY 2024/25 rates).
--     - tax_payable_account_id / tax_receivable_account_id remain NULL on
--       seeded rows, matching legacy seed_new_business(uuid); payroll/tax UI
--       and PayrollRepository handle account linking explicitly.
--
--   Note on schema parity:
--     Staging and fresh migration replays do not carry production's legacy
--     UNIQUE constraints on (business_id, tax_code, effective_from),
--     (business_id, fiscal_year, band_from), or (business_id, code) on
--     inventory_locations, and inventory_locations has no updated_at column.
--     Every helper therefore serialises per business with pg_advisory_xact_lock
--     and checks `IF EXISTS (...) RETURN 0` rather than relying on ON CONFLICT.
--
--   Note on EXECUTE revocation:
--     20270303000000 temporarily preserved pre-existing `authenticated` EXECUTE
--     on seed_new_business(jsonb) pending dedicated revocation. Both
--     seed_new_business(jsonb) and the legacy production-only
--     seed_new_business(uuid) overload are now revoked from PUBLIC, anon, and
--     authenticated (preserving service_role on seed_new_business(jsonb) and
--     leaving the prod-only overload's object definition intact).
--     create_business_with_owner runs via SECURITY DEFINER owned by postgres, so
--     authenticated user registration continues to succeed.
--
-- SAFETY
--   * Forward-only, idempotent, zero customer data.
--   * Zero-row guard per table: businesses that already hold ANY row (even
--     custom or inactive) in a table are never modified in that table.
--   * Backfill skips inactive (is_active IS NOT TRUE) and soft-deleted
--     (deleted_at IS NOT NULL) businesses, matching 20270303000000.
-- ============================================================================

-- ── 1. Internal helper: default MRA tax_configurations ──────────────────────
CREATE OR REPLACE FUNCTION public._ledgr_seed_default_tax_configurations(
  p_business_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted integer := 0;
BEGIN
  IF p_business_id IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('seed_default_tax_configurations:' || p_business_id::text, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.tax_configurations tc
    WHERE tc.business_id = p_business_id
  ) THEN
    RETURN 0;
  END IF;

  INSERT INTO public.tax_configurations (
    business_id,
    tax_code,
    name,
    rate,
    employer_rate,
    employee_rate,
    description,
    mra_reference,
    effective_from,
    effective_to,
    is_active
  )
  SELECT
    p_business_id,
    v.tax_code::public.tax_code,
    v.name,
    v.rate,
    v.employer_rate,
    v.employee_rate,
    v.description,
    v.mra_reference,
    v.effective_from,
    NULL::date,
    true
  FROM (
    VALUES
      (
        'vat_standard',
        'VAT — Standard Rate',
        17.5::numeric,
        NULL::numeric,
        NULL::numeric,
        'Standard-rated supplies under the Value Added Tax Act',
        'VAT Act Cap 42:02 as amended (2025) — standard rate 17.5% from 2026-01-01',
        DATE '2026-01-01'
      ),
      (
        'vat_zero',
        'VAT — Zero Rated',
        0::numeric,
        NULL::numeric,
        NULL::numeric,
        'Zero-rated supplies',
        'MRA VAT Act s.17',
        DATE '2024-07-01'
      ),
      (
        'vat_exempt',
        'VAT — Exempt',
        0::numeric,
        NULL::numeric,
        NULL::numeric,
        'Exempt supplies',
        'MRA VAT Act Sch.',
        DATE '2024-07-01'
      ),
      (
        'paye',
        'PAYE',
        0::numeric,
        NULL::numeric,
        NULL::numeric,
        'Pay As You Earn — progressive bands stored in paye_bands',
        'ITMA s.56',
        DATE '2024-07-01'
      ),
      (
        'tpr_pension',
        'TPR Pension',
        0::numeric,
        10::numeric,
        5::numeric,
        'Pension Act mandatory contribution — 10% employer, 5% employee',
        'Pension Act 2011',
        DATE '2011-01-01'
      ),
      (
        'wht_15',
        'Withholding Tax 15%',
        15::numeric,
        NULL::numeric,
        NULL::numeric,
        'Withholding tax at 15%',
        'ITMA s.68',
        DATE '2024-07-01'
      ),
      (
        'wht_20',
        'Withholding Tax 20%',
        20::numeric,
        NULL::numeric,
        NULL::numeric,
        'Withholding tax at 20%',
        'ITMA s.68',
        DATE '2024-07-01'
      ),
      (
        'wht_10',
        'Withholding Tax 10%',
        10::numeric,
        NULL::numeric,
        NULL::numeric,
        'Withholding tax at 10%',
        'ITMA s.68',
        DATE '2024-07-01'
      ),
      (
        'cit',
        'Corporate Income Tax',
        30::numeric,
        NULL::numeric,
        NULL::numeric,
        'Standard corporate income tax rate',
        'ITMA s.5',
        DATE '2024-07-01'
      ),
      (
        'fbt',
        'Fringe Benefits Tax',
        30::numeric,
        NULL::numeric,
        NULL::numeric,
        'Fringe benefits tax rate',
        'ITMA s.30',
        DATE '2024-07-01'
      )
  ) AS v(tax_code, name, rate, employer_rate, employee_rate, description, mra_reference, effective_from);

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public._ledgr_seed_default_tax_configurations(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public._ledgr_seed_default_tax_configurations(uuid) IS
  'Internal helper called by seed_new_business(jsonb) and migration 20270305000000 backfill. '
  'Inserts the 10 standard Malawi MRA tax_configurations rows only when the business has zero '
  'existing tax_configurations rows.';

-- ── 2. Internal helper: default approved FY 2026/27 annual paye_bands ───────
CREATE OR REPLACE FUNCTION public._ledgr_seed_default_paye_bands(
  p_business_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted integer := 0;
BEGIN
  IF p_business_id IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('seed_default_paye_bands:' || p_business_id::text, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.paye_bands pb
    WHERE pb.business_id = p_business_id
  ) THEN
    RETURN 0;
  END IF;

  INSERT INTO public.paye_bands (
    business_id,
    band_from,
    band_to,
    band_label,
    rate,
    fiscal_year,
    effective_from,
    effective_to
  )
  SELECT
    p_business_id,
    v.band_from,
    v.band_to,
    v.band_label,
    v.rate,
    '2026/27',
    DATE '2025-12-30',
    NULL::date
  FROM (
    VALUES
      (0::numeric,         2040000::numeric,   '0%',  0::numeric),
      (2040000::numeric,   18840000::numeric,  '30%', 30::numeric),
      (18840000::numeric,  120000000::numeric, '35%', 35::numeric),
      (120000000::numeric, NULL::numeric,      '40%', 40::numeric)
  ) AS v(band_from, band_to, band_label, rate);

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public._ledgr_seed_default_paye_bands(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public._ledgr_seed_default_paye_bands(uuid) IS
  'Internal helper called by seed_new_business(jsonb) and migration 20270305000000 backfill. '
  'Inserts the 4 approved Phase 9.2 FY 2026/27 annual PAYE bands (matching 20260816000000 '
  'and src/lib/paye.ts) only when the business has zero existing paye_bands rows.';

-- ── 3. Internal helper: default Main Warehouse in inventory_locations ───────
CREATE OR REPLACE FUNCTION public._ledgr_seed_default_inventory_location(
  p_business_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted integer := 0;
BEGIN
  IF p_business_id IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('seed_default_inventory_location:' || p_business_id::text, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.inventory_locations il
    WHERE il.business_id = p_business_id
  ) THEN
    RETURN 0;
  END IF;

  INSERT INTO public.inventory_locations (
    business_id,
    name,
    code,
    is_default,
    is_active
  )
  VALUES (
    p_business_id,
    'Main Warehouse',
    'MAIN',
    true,
    true
  );

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public._ledgr_seed_default_inventory_location(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public._ledgr_seed_default_inventory_location(uuid) IS
  'Internal helper called by seed_new_business(jsonb) and migration 20270305000000 backfill. '
  'Inserts the default Main Warehouse (code MAIN) only when the business has zero existing '
  'inventory_locations rows.';

-- ── 4. Update seed_new_business(jsonb) wrapper & revoke authenticated ACL ───
-- Guard in case this migration is somehow inspected before 20270303000000.
DO $$
BEGIN
  IF to_regprocedure('public._ledgr_seed_new_business_core(jsonb)') IS NULL THEN
    RAISE EXCEPTION '20270305000000 prerequisite missing: public._ledgr_seed_new_business_core(jsonb)';
  END IF;
END
$$;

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
    PERFORM public._ledgr_seed_default_tax_configurations(v_business_id);
    PERFORM public._ledgr_seed_default_paye_bands(v_business_id);

    IF current_setting('ledgr.defer_default_warehouse', true) IS DISTINCT FROM 'on' THEN
      PERFORM public._ledgr_seed_default_inventory_location(v_business_id);
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_new_business(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_new_business(jsonb)
  TO service_role;

REVOKE ALL ON FUNCTION public._ledgr_seed_new_business_core(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._ledgr_seed_default_asset_categories(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.seed_new_business(jsonb) IS
  'Seeds default chart of accounts (and optional caller-supplied PAYE bands) via '
  '_ledgr_seed_new_business_core, then seeds default asset categories (7), '
  'tax_configurations (10), FY 2026/27 paye_bands (4), and Main Warehouse (1, '
  'unless deferred for MANUFACTURING/CONSTRUCTION bootstrap) when the respective '
  'table has zero rows for the business. Restricted to service_role and internal '
  'SECURITY DEFINER callers (create_business_with_owner).';

-- Revoke PUBLIC, anon, and authenticated EXECUTE on the legacy production-only
-- seed_new_business(uuid) overload if present (absent on staging/fresh replays).
DO $$
DECLARE
  v_uuid_oid oid := to_regprocedure('public.seed_new_business(uuid)');
BEGIN
  IF v_uuid_oid IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.seed_new_business(uuid) FROM PUBLIC, anon, authenticated';
  END IF;
END
$$;

-- ── 5. Defer Main Warehouse during MANUFACTURING / CONSTRUCTION registration ─
-- Signature matches 20261229000000_healthcare_clinic_foundation.sql exactly so
-- CREATE OR REPLACE preserves existing ACLs. Sets transaction-local
-- ledgr.defer_default_warehouse explicitly (never trusting caller session state)
-- so dedicated vertical bootstraps provision Main Store or the 3 typed stores
-- as the business's sole default location, while all other businesses receive
-- Main Warehouse immediately.
CREATE OR REPLACE FUNCTION public.create_business_with_owner(
  p_name text,
  p_trading_name text,
  p_registration_number text,
  p_tpin text,
  p_vat_number text,
  p_vat_registered boolean,
  p_base_currency text,
  p_financial_year_start text,
  p_timezone text,
  p_address_line1 text,
  p_city text,
  p_country text,
  p_phone text,
  p_email text,
  p_brand_color text,
  p_invoice_prefix text,
  p_expense_prefix text,
  p_payroll_prefix text,
  p_organisation_type text DEFAULT 'FOR_PROFIT',
  p_operating_models text[] DEFAULT ARRAY[]::text[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_business_id uuid;
  v_operating_models text[] := COALESCE(p_operating_models, ARRAY[]::text[]);
  v_distinct_models integer;
  v_defer_warehouse boolean := false;
BEGIN
  IF p_organisation_type IS NULL OR p_organisation_type NOT IN (
    'FOR_PROFIT', 'NON_PROFIT', 'GOVERNMENT', 'OTHER'
  ) THEN
    RAISE EXCEPTION 'Invalid organisation_type %', p_organisation_type
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM unnest(v_operating_models) AS model(value)
     WHERE value IS NULL OR value NOT IN (
       'RETAIL', 'WHOLESALE', 'PRODUCT_SALES', 'SERVICE_SALES',
       'PROJECT_BASED', 'GRANT_FUNDED', 'CONSTRUCTION', 'MANUFACTURING',
       'HEALTHCARE'
     )
  ) THEN
    RAISE EXCEPTION 'Invalid operating_models value.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(DISTINCT value)::integer
    INTO v_distinct_models
    FROM unnest(v_operating_models) AS model(value);
  IF cardinality(v_operating_models) <> v_distinct_models THEN
    RAISE EXCEPTION 'operating_models must not contain duplicates.'
      USING ERRCODE = '22023';
  END IF;

  v_defer_warehouse :=
    'MANUFACTURING' = ANY (v_operating_models)
    OR 'CONSTRUCTION' = ANY (v_operating_models);

  PERFORM set_config(
    'ledgr.defer_default_warehouse',
    CASE WHEN v_defer_warehouse THEN 'on' ELSE 'off' END,
    true
  );

  BEGIN
    v_business_id := public._ledgr_create_business_with_owner_core(
      p_name,
      p_trading_name,
      p_registration_number,
      p_tpin,
      p_vat_number,
      p_vat_registered,
      p_base_currency,
      p_financial_year_start,
      p_timezone,
      p_address_line1,
      p_city,
      p_country,
      p_phone,
      p_email,
      p_brand_color,
      p_invoice_prefix,
      p_expense_prefix,
      p_payroll_prefix
    );
    PERFORM set_config('ledgr.defer_default_warehouse', 'off', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('ledgr.defer_default_warehouse', 'off', true);
      RAISE;
  END;

  UPDATE public.businesses
     SET organisation_type = p_organisation_type,
         operating_models = v_operating_models,
         capability_overrides = '{}'::jsonb
   WHERE id = v_business_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Created business % could not be updated with its profile.', v_business_id
      USING ERRCODE = 'P0002';
  END IF;

  RETURN v_business_id;
END;
$function$;

-- ── 6. Idempotent backfill for active, non-deleted zero-row businesses ──────
DO $$
DECLARE
  v_biz record;
BEGIN
  FOR v_biz IN
    SELECT b.id
    FROM public.businesses b
    WHERE b.is_active IS TRUE
      AND b.deleted_at IS NULL
    ORDER BY b.created_at NULLS LAST, b.id
  LOOP
    PERFORM public._ledgr_seed_default_tax_configurations(v_biz.id);
    PERFORM public._ledgr_seed_default_paye_bands(v_biz.id);
    PERFORM public._ledgr_seed_default_inventory_location(v_biz.id);
  END LOOP;
END
$$;

-- ── 7. Migration post-check ─────────────────────────────────────────────────
DO $$
DECLARE
  v_fn text;
  v_oid oid;
  v_prosecdef boolean;
  v_public_exec boolean;
  v_zero_tax integer;
  v_zero_paye integer;
  v_zero_loc integer;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public._ledgr_seed_default_tax_configurations(uuid)',
    'public._ledgr_seed_default_paye_bands(uuid)',
    'public._ledgr_seed_default_inventory_location(uuid)',
    'public._ledgr_seed_default_asset_categories(uuid)',
    'public._ledgr_seed_new_business_core(jsonb)'
  ] LOOP
    v_oid := to_regprocedure(v_fn);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION '20270305000000 post-check FAILED: % missing', v_fn;
    END IF;
    SELECT p.prosecdef,
           EXISTS (
             SELECT 1
             FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
             WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
           )
    INTO v_prosecdef, v_public_exec
    FROM pg_proc p
    WHERE p.oid = v_oid;

    IF NOT v_prosecdef THEN
      RAISE EXCEPTION '20270305000000 post-check FAILED: % must be SECURITY DEFINER', v_fn;
    END IF;
    IF v_public_exec
       OR has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '20270305000000 post-check FAILED: % must not be executable by client roles', v_fn;
    END IF;
  END LOOP;

  -- seed_new_business(jsonb): service_role only (plus owner postgres).
  v_oid := to_regprocedure('public.seed_new_business(jsonb)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION '20270305000000 post-check FAILED: seed_new_business(jsonb) missing';
  END IF;
  SELECT p.prosecdef,
         EXISTS (
           SELECT 1
           FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
           WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
         )
  INTO v_prosecdef, v_public_exec
  FROM pg_proc p
  WHERE p.oid = v_oid;
  IF NOT v_prosecdef THEN
    RAISE EXCEPTION '20270305000000 post-check FAILED: seed_new_business(jsonb) must be SECURITY DEFINER';
  END IF;
  IF v_public_exec
     OR has_function_privilege('anon', v_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION '20270305000000 post-check FAILED: PUBLIC, anon, or authenticated can still execute seed_new_business(jsonb)';
  END IF;
  IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION '20270305000000 post-check FAILED: service_role lost EXECUTE on seed_new_business(jsonb)';
  END IF;

  -- Legacy prod-only seed_new_business(uuid), if present.
  v_oid := to_regprocedure('public.seed_new_business(uuid)');
  IF v_oid IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    )
    INTO v_public_exec
    FROM pg_proc p
    WHERE p.oid = v_oid;
    IF v_public_exec
       OR has_function_privilege('anon', v_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '20270305000000 post-check FAILED: PUBLIC, anon, or authenticated can still execute seed_new_business(uuid)';
    END IF;
  END IF;

  -- Verify no active, non-deleted business remains at zero rows.
  SELECT COUNT(*)::integer INTO v_zero_tax
  FROM public.businesses b
  WHERE b.is_active IS TRUE AND b.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.tax_configurations tc WHERE tc.business_id = b.id);

  SELECT COUNT(*)::integer INTO v_zero_paye
  FROM public.businesses b
  WHERE b.is_active IS TRUE AND b.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.paye_bands pb WHERE pb.business_id = b.id);

  SELECT COUNT(*)::integer INTO v_zero_loc
  FROM public.businesses b
  WHERE b.is_active IS TRUE AND b.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.inventory_locations il WHERE il.business_id = b.id);

  IF v_zero_tax > 0 OR v_zero_paye > 0 OR v_zero_loc > 0 THEN
    RAISE EXCEPTION
      '20270305000000 post-check FAILED: active zero-row businesses remain (tax=%, paye=%, loc=%)',
      v_zero_tax, v_zero_paye, v_zero_loc;
  END IF;
END
$$;
