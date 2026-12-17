-- ============================================================================
-- 20270304000000_atomic_fixed_asset_import.sql
-- Phase B (PR B): Unified, strictly atomic fixed-asset CSV import contract.
--
-- What this migration establishes:
--   1. Reconciles fixed_assets.asset_number non-blankness and trimmed,
--      case-insensitive uniqueness per business at the PostgreSQL boundary
--      (matching 20270301000000 on public.employees). Production already holds
--      case-sensitive UNIQUE (business_id, asset_number); repository and
--      staging schemas carried no uniqueness constraint. Preflighted read-only
--      on production (9 rows, 0 blank, 0 case-insensitive duplicate groups)
--      and staging (0 rows) before authoring. Fails closed (23514 / 23505) if
--      any database holds blank or conflicting asset numbers.
--   2. Adds public.import_fixed_assets_batch(p_business_id uuid, p_rows jsonb)
--      as the single authoritative, strictly atomic write command for all
--      fixed-asset CSV imports (/assets and /import, /data-import,
--      /onboarding/import):
--        - Fails closed (42501) when unauthenticated, outside the 15-role
--          can_write_business_data(p_business_id) writer tier, or holding a
--          DEC-03 assigned-scope role with no assigned branch.
--        - Serializes concurrent fixed-asset imports per business via
--          pg_advisory_xact_lock (distinct namespace from audit_log lock;
--          always acquired before any fixed_assets write).
--        - Resolves categories (active, same business, required active GL
--          links belonging to the same business) and branches (active,
--          non-deleted, same business, authorized via can_access_branch)
--          strictly server-side. Never invents categories, guesses dates,
--          generates asset numbers, truncates comma-formatted amounts, or
--          defaults unknown branches. Uses identical refusal wording for
--          missing, inactive, cross-tenant, and unauthorized branches to
--          avoid an existence oracle.
--        - Keeps Land and any non-depreciable category non-depreciable
--          (is_depreciable = false, useful_life_years = NULL,
--          accumulated_dep_account_id = NULL, dep_expense_account_id = NULL,
--          depreciation_method = 'straight_line' enum sentinel, matching
--          20260811000003 and AssetModal).
--        - Validates every row before inserting any row, collecting all exact
--          source-file row-number errors and returning status='rejected' with
--          inserted_count=0 when any row is invalid.
--        - Writes exact production column types (uuid for created_by, date for
--          acquisition_date / depreciation_start_date, integer for
--          useful_life_years) and never assigns GENERATED ALWAYS columns
--          (net_book_value, depreciable_amount). Compatible with both
--          production shape and repository/staging shape.
--        - If any database constraint or trigger rejects a row during insert,
--          the entire transaction rolls back (zero rows committed, zero
--          audit_log entries committed) and returns a safe sanitized message
--          preserving SQLSTATE.
--   3. Revokes EXECUTE from PUBLIC, anon, authenticated, service_role and
--      grants EXECUTE to authenticated only (caller identity is always
--      required via auth.uid()).
--
-- Does NOT modify PR #461 (20270302000000), PR #462 (20270303000000), or
-- seed_new_business. Forward-only and idempotent.
-- ============================================================================

-- ── 1. Preflight & enforce normalized asset_number invariants ───────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.fixed_assets
    WHERE asset_number IS NULL
       OR btrim(asset_number, E' \t\r\n\f\v') = ''
  ) THEN
    RAISE EXCEPTION 'Cannot enforce non-blank asset numbers: blank fixed_assets.asset_number rows exist.'
      USING ERRCODE = '23514',
            HINT = 'Populate blank fixed_assets.asset_number values and retry the migration.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.fixed_assets
    GROUP BY business_id, lower(btrim(asset_number, E' \t\r\n\f\v'))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce case-insensitive asset-number uniqueness: duplicate asset numbers exist within a business.'
      USING ERRCODE = '23505',
            HINT = 'Reconcile duplicate lower(btrim(fixed_assets.asset_number)) values and retry the migration.';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.fixed_assets'::regclass
      AND conname = 'fixed_assets_asset_number_nonblank_chk'
  ) THEN
    ALTER TABLE public.fixed_assets
      ADD CONSTRAINT fixed_assets_asset_number_nonblank_chk
      CHECK (btrim(asset_number, E' \t\r\n\f\v') <> '');
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS fixed_assets_business_asset_number_norm_uidx
  ON public.fixed_assets (business_id, lower(btrim(asset_number, E' \t\r\n\f\v')));

-- ── 2. Atomic batch import command ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.import_fixed_assets_batch(
  p_business_id uuid,
  p_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_membership record;
  v_is_org_wide boolean := false;
  v_is_branch_bound boolean := false;
  v_locked_branch_id uuid := null;
  v_row_count integer;
  v_idx integer;
  v_row jsonb;
  v_row_number integer;
  v_ws constant text := E' \t\r\n\f\v';
  v_max_amount constant numeric := 999999999999999.99;

  -- Raw trimmed inputs
  v_asset_number text;
  v_asset_number_norm text;
  v_asset_number_label text;
  v_name text;
  v_category_raw text;
  v_category_norm text;
  v_category_label text;
  v_branch_raw text;
  v_branch_norm text;
  v_branch_label text;
  v_date_raw text;
  v_cost_raw text;
  v_residual_raw text;
  v_accum_raw text;
  v_life_raw text;
  v_method_raw text;
  v_method_norm text;
  v_location text;
  v_serial_number text;

  -- Parsed/resolved values
  v_clean_num text;
  v_acq_date date;
  v_acq_cost numeric;
  v_residual numeric;
  v_accum_dep numeric;
  v_useful_life integer;
  v_dep_rate numeric;
  v_dep_method public.depreciation_method;
  v_dep_method_text text;
  v_is_depreciable boolean;
  v_cat record;
  v_cat_match_count integer;
  v_branch record;
  v_branch_match_count integer;
  v_branch_id uuid;
  v_asset_account_id uuid;
  v_accum_account_id uuid;
  v_expense_account_id uuid;
  v_missing_accounts text[];
  v_first_seen_row integer;
  v_seen_numbers jsonb := '{}'::jsonb;
  v_errors jsonb := '[]'::jsonb;
  v_prepared jsonb := '[]'::jsonb;
  v_row_has_error boolean;
  v_row_ok_cost boolean;
  v_row_ok_residual boolean;
  v_row_ok_accum boolean;
  v_row_ok_cat boolean;
  v_row_ok_method boolean;

  -- Insert loop
  v_item jsonb;
  v_ins_id uuid;
  v_ins_cat_id uuid;
  v_ins_branch_id uuid;
  v_ins_is_dep boolean;
  v_ins_acq_date date;
  v_ins_cost numeric;
  v_ins_residual numeric;
  v_ins_accum numeric;
  v_ins_life integer;
  v_ins_rate numeric;
  v_ins_method public.depreciation_method;
  v_ins_asset_acct uuid;
  v_ins_accum_acct uuid;
  v_ins_exp_acct uuid;
  v_inserted_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  -- ── Authority gate (checked before reading any business data) ─────────────
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;

  IF p_business_id IS NULL OR NOT public.can_write_business_data(p_business_id) THEN
    RAISE EXCEPTION 'You do not have permission to import fixed assets for this business.'
      USING ERRCODE = '42501';
  END IF;

  -- Determine DEC-03 branch scope matching public.can_access_branch and
  -- src/lib/branch/branchScope.ts.
  SELECT bu.role::text AS role_text, bu.branch_id
  INTO v_membership
  FROM public.business_users bu
  WHERE bu.business_id = p_business_id
    AND bu.user_id = v_user_id
    AND bu.is_active IS TRUE
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'You do not have permission to import fixed assets for this business.'
      USING ERRCODE = '42501';
  END IF;

  IF v_membership.role_text IN ('owner', 'admin', 'manager', 'accountant', 'auditor') THEN
    v_is_org_wide := true;
  ELSIF v_membership.role_text IN (
    'cashier', 'stock_clerk', 'branch_manager', 'sales_clerk', 'sales_manager',
    'purchasing_officer', 'warehouse_worker', 'customer_service_rep'
  ) THEN
    IF v_membership.branch_id IS NULL THEN
      RAISE EXCEPTION 'Your account requires a branch assignment before importing fixed assets.'
        USING ERRCODE = '42501';
    END IF;
    v_is_branch_bound := true;
    v_locked_branch_id := v_membership.branch_id;
  ELSE
    -- Legacy role scope: NULL assignment = org-wide; otherwise bound to branch_id.
    IF v_membership.branch_id IS NULL THEN
      v_is_org_wide := true;
    ELSE
      v_is_branch_bound := true;
      v_locked_branch_id := v_membership.branch_id;
    END IF;
  END IF;

  -- ── Payload envelope check ────────────────────────────────────────────────
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Import payload must be a JSON array of asset rows.'
      USING ERRCODE = '22023';
  END IF;

  v_row_count := jsonb_array_length(p_rows);
  IF v_row_count < 1 THEN
    RAISE EXCEPTION 'Import payload must contain at least one fixed asset row.'
      USING ERRCODE = '22023';
  END IF;

  IF v_row_count > 1000 THEN
    RAISE EXCEPTION 'A single import may contain at most 1,000 fixed assets.'
      USING ERRCODE = '22023';
  END IF;

  -- ── Serialize concurrent fixed-asset imports for this business ────────────
  PERFORM pg_advisory_xact_lock(
    hashtextextended('fixed_assets_import:' || p_business_id::text, 0)
  );

  -- ── If branch-bound, confirm the locked branch is still active ────────────
  IF v_is_branch_bound THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.branches b
      WHERE b.id = v_locked_branch_id
        AND b.business_id = p_business_id
        AND b.is_active IS TRUE
        AND b.deleted_at IS NULL
    ) THEN
      RETURN jsonb_build_object(
        'status', 'rejected',
        'inserted_count', 0,
        'errors', jsonb_build_array(
          jsonb_build_object(
            'row', 0,
            'code', 'BRANCH_UNAVAILABLE',
            'message', 'Your assigned branch is inactive or unavailable. Ask an administrator to update your branch assignment.'
          )
        )
      );
    END IF;
  END IF;

  -- ── Pass 1: Validate every row before touching public.fixed_assets ────────
  FOR v_idx IN 0..(v_row_count - 1) LOOP
    v_row := p_rows -> v_idx;
    v_row_has_error := false;
    v_row_ok_cost := false;
    v_row_ok_residual := false;
    v_row_ok_accum := false;
    v_row_ok_cat := false;
    v_row_ok_method := false;
    v_acq_date := null;
    v_acq_cost := null;
    v_residual := 0;
    v_accum_dep := 0;
    v_useful_life := null;
    v_dep_rate := null;
    v_dep_method := null;
    v_dep_method_text := null;
    v_is_depreciable := true;
    v_branch_id := null;
    v_asset_account_id := null;
    v_accum_account_id := null;
    v_expense_account_id := null;

    IF v_row IS NULL OR jsonb_typeof(v_row) <> 'object' THEN
      v_errors := v_errors || jsonb_build_array(
        jsonb_build_object(
          'row', v_idx + 2,
          'code', 'INVALID_ROW',
          'message', 'Row data is malformed.'
        )
      );
      CONTINUE;
    END IF;

    v_row_number := CASE
      WHEN COALESCE(v_row ->> 'row_number', '') ~ '^[1-9][0-9]{0,7}$'
        THEN (v_row ->> 'row_number')::integer
      ELSE v_idx + 2
    END;

    -- Extract and trim text fields
    v_asset_number := btrim(COALESCE(v_row ->> 'asset_number', ''), v_ws);
    v_name := btrim(COALESCE(v_row ->> 'name', ''), v_ws);
    v_category_raw := btrim(COALESCE(v_row ->> 'category', ''), v_ws);
    v_branch_raw := btrim(COALESCE(v_row ->> 'branch', ''), v_ws);
    v_date_raw := btrim(COALESCE(v_row ->> 'acquisition_date', ''), v_ws);
    v_cost_raw := btrim(COALESCE(v_row ->> 'acquisition_cost', ''), v_ws);
    v_residual_raw := btrim(COALESCE(v_row ->> 'residual_value', ''), v_ws);
    v_accum_raw := btrim(COALESCE(v_row ->> 'accumulated_depreciation', ''), v_ws);
    v_life_raw := btrim(COALESCE(v_row ->> 'useful_life_years', ''), v_ws);
    v_method_raw := btrim(COALESCE(v_row ->> 'depreciation_method', ''), v_ws);
    v_location := NULLIF(btrim(COALESCE(v_row ->> 'location', ''), v_ws), '');
    v_serial_number := NULLIF(btrim(COALESCE(v_row ->> 'serial_number', ''), v_ws), '');

    -- Safe truncated labels for messages (strip ASCII control chars)
    v_asset_number_label := left(regexp_replace(v_asset_number, '[[:cntrl:]]', '', 'g'), 60);
    v_category_label := left(regexp_replace(v_category_raw, '[[:cntrl:]]', '', 'g'), 60);
    v_branch_label := left(regexp_replace(v_branch_raw, '[[:cntrl:]]', '', 'g'), 60);

    -- 1. asset_number
    IF v_asset_number = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'ASSET_NUMBER_REQUIRED',
        'message', 'Asset number is required.'
      ));
    ELSE
      v_asset_number_norm := lower(v_asset_number);
      IF v_seen_numbers ? v_asset_number_norm THEN
        v_first_seen_row := (v_seen_numbers ->> v_asset_number_norm)::integer;
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'DUPLICATE_ASSET_NUMBER_IN_FILE',
          'message', format('Duplicate asset number "%s" (first appears on row %s).', v_asset_number_label, v_first_seen_row)
        ));
      ELSE
        v_seen_numbers := jsonb_set(v_seen_numbers, ARRAY[v_asset_number_norm], to_jsonb(v_row_number), true);
        IF EXISTS (
          SELECT 1
          FROM public.fixed_assets fa
          WHERE fa.business_id = p_business_id
            AND lower(btrim(fa.asset_number, v_ws)) = v_asset_number_norm
        ) THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'DUPLICATE_ASSET_NUMBER',
            'message', format('Asset number "%s" already exists in this business.', v_asset_number_label)
          ));
        END IF;
      END IF;
    END IF;

    -- 2. name
    IF v_name = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'NAME_REQUIRED',
        'message', 'Asset name is required.'
      ));
    END IF;

    -- 3. category (active, same business, non-ambiguous, valid active GL links)
    IF v_category_raw = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'CATEGORY_REQUIRED',
        'message', 'Category is required.'
      ));
    ELSE
      v_category_norm := lower(v_category_raw);
      SELECT COUNT(*) INTO v_cat_match_count
      FROM public.asset_categories ac
      WHERE ac.business_id = p_business_id
        AND ac.is_active IS TRUE
        AND lower(btrim(ac.name, v_ws)) = v_category_norm;

      IF v_cat_match_count = 0 THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'CATEGORY_UNAVAILABLE',
          'message', format('Category "%s" was not found or is inactive.', v_category_label)
        ));
      ELSIF v_cat_match_count > 1 THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'CATEGORY_AMBIGUOUS',
          'message', format('Category "%s" matches multiple active categories. Resolve duplicate category names before importing.', v_category_label)
        ));
      ELSE
        SELECT ac.*
        INTO v_cat
        FROM public.asset_categories ac
        WHERE ac.business_id = p_business_id
          AND ac.is_active IS TRUE
          AND lower(btrim(ac.name, v_ws)) = v_category_norm
        LIMIT 1;

        -- Land is never depreciable under IAS 16 (mirrors src/lib/fixedAssetAccounts.ts)
        v_is_depreciable := NOT (lower(btrim(v_cat.name, v_ws)) = 'land' OR v_cat.is_depreciable IS FALSE);
        v_missing_accounts := ARRAY[]::text[];

        IF v_cat.asset_account_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.accounts a
          WHERE a.id = v_cat.asset_account_id
            AND a.business_id = p_business_id
            AND a.is_active IS TRUE
            AND a.deleted_at IS NULL
        ) THEN
          v_missing_accounts := array_append(v_missing_accounts, 'asset account');
        END IF;

        IF v_is_depreciable THEN
          IF v_cat.accumulated_dep_account_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.accounts a
            WHERE a.id = v_cat.accumulated_dep_account_id
              AND a.business_id = p_business_id
              AND a.is_active IS TRUE
              AND a.deleted_at IS NULL
          ) THEN
            v_missing_accounts := array_append(v_missing_accounts, 'accumulated depreciation account');
          END IF;

          IF v_cat.dep_expense_account_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.accounts a
            WHERE a.id = v_cat.dep_expense_account_id
              AND a.business_id = p_business_id
              AND a.is_active IS TRUE
              AND a.deleted_at IS NULL
          ) THEN
            v_missing_accounts := array_append(v_missing_accounts, 'depreciation expense account');
          END IF;
        END IF;

        IF array_length(v_missing_accounts, 1) IS NOT NULL THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'CATEGORY_GL_LINKS_MISSING',
            'message', format(
              'Category "%s" is missing active required GL account(s): %s. Configure them in the Categories tab before importing.',
              left(regexp_replace(v_cat.name, '[[:cntrl:]]', '', 'g'), 60),
              array_to_string(v_missing_accounts, ', ')
            )
          ));
        ELSE
          v_row_ok_cat := true;
          v_asset_account_id := v_cat.asset_account_id;
          v_accum_account_id := CASE WHEN v_is_depreciable THEN v_cat.accumulated_dep_account_id ELSE NULL END;
          v_expense_account_id := CASE WHEN v_is_depreciable THEN v_cat.dep_expense_account_id ELSE NULL END;
        END IF;
      END IF;
    END IF;

    -- 4. branch (active, non-deleted, same business, DEC-03 authorized, no oracle)
    IF v_is_branch_bound THEN
      IF v_branch_raw = '' THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'BRANCH_REQUIRED',
          'message', 'Branch is required for your account.'
        ));
      ELSE
        v_branch_norm := lower(v_branch_raw);
        IF EXISTS (
          SELECT 1
          FROM public.branches b
          WHERE b.id = v_locked_branch_id
            AND b.business_id = p_business_id
            AND b.is_active IS TRUE
            AND b.deleted_at IS NULL
            AND (
              lower(btrim(b.name, v_ws)) = v_branch_norm
              OR (b.code IS NOT NULL AND lower(btrim(b.code, v_ws)) = v_branch_norm)
            )
        ) AND public.can_access_branch(p_business_id, v_locked_branch_id) THEN
          v_branch_id := v_locked_branch_id;
        ELSE
          -- Same wording for unknown, inactive, cross-tenant, and unauthorized branches.
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'BRANCH_UNAVAILABLE',
            'message', format('Branch "%s" was not found or you do not have access to it.', v_branch_label)
          ));
        END IF;
      END IF;
    ELSE
      -- Org-wide scope: blank = NULL (organisation-wide); non-blank must match uniquely.
      IF v_branch_raw = '' THEN
        v_branch_id := NULL;
        IF NOT public.can_access_branch(p_business_id, NULL) THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'BRANCH_REQUIRED',
            'message', 'Branch is required for your account.'
          ));
        END IF;
      ELSE
        v_branch_norm := lower(v_branch_raw);
        SELECT COUNT(*) INTO v_branch_match_count
        FROM public.branches b
        WHERE b.business_id = p_business_id
          AND b.is_active IS TRUE
          AND b.deleted_at IS NULL
          AND (
            lower(btrim(b.name, v_ws)) = v_branch_norm
            OR (b.code IS NOT NULL AND lower(btrim(b.code, v_ws)) = v_branch_norm)
          );

        IF v_branch_match_count = 0 THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'BRANCH_UNAVAILABLE',
            'message', format('Branch "%s" was not found or you do not have access to it.', v_branch_label)
          ));
        ELSIF v_branch_match_count > 1 THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'BRANCH_AMBIGUOUS',
            'message', format('Branch "%s" is ambiguous. Use a distinct branch code or name.', v_branch_label)
          ));
        ELSE
          SELECT b.id INTO v_branch
          FROM public.branches b
          WHERE b.business_id = p_business_id
            AND b.is_active IS TRUE
            AND b.deleted_at IS NULL
            AND (
              lower(btrim(b.name, v_ws)) = v_branch_norm
              OR (b.code IS NOT NULL AND lower(btrim(b.code, v_ws)) = v_branch_norm)
            )
          LIMIT 1;

          IF public.can_access_branch(p_business_id, v_branch.id) THEN
            v_branch_id := v_branch.id;
          ELSE
            v_row_has_error := true;
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
              'row', v_row_number,
              'code', 'BRANCH_UNAVAILABLE',
              'message', format('Branch "%s" was not found or you do not have access to it.', v_branch_label)
            ));
          END IF;
        END IF;
      END IF;
    END IF;

    -- 5. acquisition_date (strict YYYY-MM-DD, valid calendar date, never defaults to today)
    IF v_date_raw = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'ACQUISITION_DATE_REQUIRED',
        'message', 'Acquisition date is required (use YYYY-MM-DD).'
      ));
    ELSIF v_date_raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'ACQUISITION_DATE_INVALID',
        'message', 'Invalid acquisition date. Use YYYY-MM-DD format (e.g. 2025-06-01).'
      ));
    ELSE
      BEGIN
        v_acq_date := v_date_raw::date;
        IF to_char(v_acq_date, 'YYYY-MM-DD') <> v_date_raw
           OR EXTRACT(YEAR FROM v_acq_date) < 1900
           OR EXTRACT(YEAR FROM v_acq_date) > 2100 THEN
          v_acq_date := null;
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'ACQUISITION_DATE_INVALID',
            'message', 'Invalid acquisition date. Enter a valid calendar date between 1900-01-01 and 2100-12-31.'
          ));
        END IF;
      EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
        v_acq_date := null;
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'ACQUISITION_DATE_INVALID',
          'message', 'Invalid acquisition date. Enter a valid calendar date in YYYY-MM-DD format.'
        ));
      END;
    END IF;

    -- 6. acquisition_cost (strict MWK / comma-grouped decimal, > 0)
    IF v_cost_raw = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'ACQUISITION_COST_REQUIRED',
        'message', 'Acquisition cost is required.'
      ));
    ELSE
      v_clean_num := regexp_replace(v_cost_raw, '^(?:MWK|MK)[[:space:]]*', '', 'i');
      IF v_clean_num ~ '^([0-9]{1,3}(,[0-9]{3})+|[0-9]+)(\.[0-9]{1,6})?$' THEN
        v_acq_cost := replace(v_clean_num, ',', '')::numeric;
        IF v_acq_cost <= 0 THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'ACQUISITION_COST_INVALID',
            'message', 'Acquisition cost must be greater than 0.'
          ));
        ELSIF v_acq_cost > v_max_amount THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'ACQUISITION_COST_INVALID',
            'message', 'Acquisition cost exceeds the maximum supported amount.'
          ));
        ELSE
          v_row_ok_cost := true;
        END IF;
      ELSE
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'ACQUISITION_COST_INVALID',
          'message', 'Invalid acquisition cost. Enter a positive MWK amount (e.g. 1,250,000.00).'
        ));
      END IF;
    END IF;

    -- 7. residual_value (optional, defaults to 0, >= 0, <= acquisition_cost)
    IF v_residual_raw = '' THEN
      v_residual := 0;
      v_row_ok_residual := true;
    ELSE
      v_clean_num := regexp_replace(v_residual_raw, '^(?:MWK|MK)[[:space:]]*', '', 'i');
      IF v_clean_num ~ '^([0-9]{1,3}(,[0-9]{3})+|[0-9]+)(\.[0-9]{1,6})?$' THEN
        v_residual := replace(v_clean_num, ',', '')::numeric;
        IF v_residual > v_max_amount THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'RESIDUAL_VALUE_INVALID',
            'message', 'Residual value exceeds the maximum supported amount.'
          ));
        ELSE
          v_row_ok_residual := true;
        END IF;
      ELSE
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'RESIDUAL_VALUE_INVALID',
          'message', 'Invalid residual value. Enter a non-negative MWK amount.'
        ));
      END IF;
    END IF;

    -- 8. accumulated_depreciation (optional, defaults to 0, >= 0)
    IF v_accum_raw = '' THEN
      v_accum_dep := 0;
      v_row_ok_accum := true;
    ELSE
      v_clean_num := regexp_replace(v_accum_raw, '^(?:MWK|MK)[[:space:]]*', '', 'i');
      IF v_clean_num ~ '^([0-9]{1,3}(,[0-9]{3})+|[0-9]+)(\.[0-9]{1,6})?$' THEN
        v_accum_dep := replace(v_clean_num, ',', '')::numeric;
        IF v_accum_dep > v_max_amount THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'ACCUMULATED_DEPRECIATION_INVALID',
            'message', 'Accumulated depreciation exceeds the maximum supported amount.'
          ));
        ELSE
          v_row_ok_accum := true;
        END IF;
      ELSE
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'ACCUMULATED_DEPRECIATION_INVALID',
          'message', 'Invalid accumulated depreciation. Enter a non-negative MWK amount.'
        ));
      END IF;
    END IF;

    -- Cross-field numeric checks
    IF v_row_ok_cost AND v_row_ok_residual AND v_residual > v_acq_cost THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'RESIDUAL_EXCEEDS_COST',
        'message', 'Residual value cannot exceed acquisition cost.'
      ));
    END IF;

    IF v_row_ok_cat AND v_row_ok_accum THEN
      IF NOT v_is_depreciable AND v_accum_dep > 0 THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'NON_DEPRECIABLE_ACCUMULATED_DEP',
          'message', format(
            'Accumulated depreciation must be 0 for non-depreciable category "%s".',
            left(regexp_replace(v_cat.name, '[[:cntrl:]]', '', 'g'), 60)
          )
        ));
      ELSIF v_is_depreciable AND v_row_ok_cost AND v_row_ok_residual AND v_residual <= v_acq_cost
            AND v_accum_dep > (v_acq_cost - v_residual) THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'ACCUMULATED_DEP_EXCEEDS_DEPRECIABLE',
          'message', 'Accumulated depreciation cannot exceed depreciable amount (acquisition cost minus residual value).'
        ));
      END IF;
    END IF;

    -- 9. depreciation_method & useful_life_years (depends on matched category)
    IF v_row_ok_cat THEN
      IF NOT v_is_depreciable THEN
        v_method_norm := regexp_replace(lower(v_method_raw), '[[:space:]-]+', '_', 'g');
        IF v_method_norm IN ('', 'none', 'non_depreciable', 'not_depreciable', 'not_depreciated', 'straight_line') THEN
          -- Keep existing depreciation_method enum sentinel; is_depreciable = false is authoritative.
          v_dep_method := 'straight_line'::public.depreciation_method;
          v_row_ok_method := true;
        ELSE
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'NON_DEPRECIABLE_METHOD',
            'message', format(
              'Non-depreciable category "%s" cannot use a depreciation method. Leave depreciation_method blank.',
              left(regexp_replace(v_cat.name, '[[:cntrl:]]', '', 'g'), 60)
            )
          ));
        END IF;

        IF v_life_raw = '' OR v_life_raw = '0' THEN
          v_useful_life := NULL;
        ELSE
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'NON_DEPRECIABLE_USEFUL_LIFE',
            'message', format(
              'Useful life must be blank for non-depreciable category "%s".',
              left(regexp_replace(v_cat.name, '[[:cntrl:]]', '', 'g'), 60)
            )
          ));
        END IF;
        v_dep_rate := NULL;
      ELSE
        -- Depreciable category
        IF v_method_raw = '' THEN
          v_dep_method_text := v_cat.depreciation_method::text;
        ELSE
          v_dep_method_text := regexp_replace(lower(v_method_raw), '[[:space:]-]+', '_', 'g');
        END IF;

        IF v_dep_method_text IN ('straight_line', 'reducing_balance', 'units_of_production', 'sum_of_years_digits') THEN
          v_dep_method := v_dep_method_text::public.depreciation_method;
          v_row_ok_method := true;
        ELSE
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'DEPRECIATION_METHOD_INVALID',
            'message', 'Invalid depreciation method. Use straight_line, reducing_balance, units_of_production, or sum_of_years_digits.'
          ));
        END IF;

        IF v_life_raw <> '' THEN
          IF v_life_raw ~ '^[1-9][0-9]{0,2}$' AND v_life_raw::integer <= 200 THEN
            v_useful_life := v_life_raw::integer;
          ELSE
            v_row_has_error := true;
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
              'row', v_row_number,
              'code', 'USEFUL_LIFE_INVALID',
              'message', 'Useful life (years) must be a whole number between 1 and 200.'
            ));
          END IF;
        ELSIF v_cat.useful_life_years IS NOT NULL THEN
          IF v_cat.useful_life_years = trunc(v_cat.useful_life_years)
             AND v_cat.useful_life_years >= 1
             AND v_cat.useful_life_years <= 200 THEN
            v_useful_life := v_cat.useful_life_years::integer;
          ELSE
            v_row_has_error := true;
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
              'row', v_row_number,
              'code', 'USEFUL_LIFE_INVALID',
              'message', 'Useful life (years) must be a whole number between 1 and 200.'
            ));
          END IF;
        ELSIF v_row_ok_method AND v_dep_method = 'reducing_balance'::public.depreciation_method
              AND COALESCE(v_cat.mra_depreciation_rate, 0) > 0 THEN
          v_useful_life := NULL;
        ELSIF v_row_ok_method THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'USEFUL_LIFE_REQUIRED',
            'message', format(
              'Useful life (years) is required for %s depreciation.',
              replace(v_dep_method::text, '_', ' ')
            )
          ));
        END IF;

        IF v_row_ok_method AND v_dep_method = 'reducing_balance'::public.depreciation_method
           AND COALESCE(v_cat.mra_depreciation_rate, 0) > 0 THEN
          v_dep_rate := v_cat.mra_depreciation_rate;
        ELSE
          v_dep_rate := NULL;
        END IF;
      END IF;
    END IF;

    IF NOT v_row_has_error THEN
      v_prepared := v_prepared || jsonb_build_array(jsonb_build_object(
        'asset_number', v_asset_number,
        'name', v_name,
        'category_id', v_cat.id,
        'branch_id', v_branch_id,
        'is_depreciable', v_is_depreciable,
        'acquisition_date', to_char(v_acq_date, 'YYYY-MM-DD'),
        'acquisition_cost', v_acq_cost,
        'residual_value', v_residual,
        'accumulated_depreciation', v_accum_dep,
        'depreciation_method', v_dep_method::text,
        'useful_life_years', v_useful_life,
        'depreciation_rate', v_dep_rate,
        'asset_account_id', v_asset_account_id,
        'accumulated_dep_account_id', v_accum_account_id,
        'dep_expense_account_id', v_expense_account_id,
        'location', v_location,
        'serial_number', v_serial_number
      ));
    END IF;
  END LOOP;

  -- Strictly atomic: refuse the entire batch if ANY row failed validation.
  IF jsonb_array_length(v_errors) > 0 THEN
    RETURN jsonb_build_object(
      'status', 'rejected',
      'inserted_count', 0,
      'errors', v_errors
    );
  END IF;

  -- ── Pass 2: Atomic insert of all validated rows ───────────────────────────
  -- Never assigns net_book_value or depreciable_amount (GENERATED ALWAYS on
  -- production). All values are bound as exact production column types so the
  -- statement works on both production and repository/staging shapes.
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_prepared) LOOP
    v_ins_cat_id := (v_item ->> 'category_id')::uuid;
    v_ins_branch_id := NULLIF(v_item ->> 'branch_id', '')::uuid;
    v_ins_is_dep := (v_item ->> 'is_depreciable')::boolean;
    v_ins_acq_date := (v_item ->> 'acquisition_date')::date;
    v_ins_cost := (v_item ->> 'acquisition_cost')::numeric;
    v_ins_residual := (v_item ->> 'residual_value')::numeric;
    v_ins_accum := (v_item ->> 'accumulated_depreciation')::numeric;
    v_ins_life := NULLIF(v_item ->> 'useful_life_years', '')::integer;
    v_ins_rate := NULLIF(v_item ->> 'depreciation_rate', '')::numeric;
    v_ins_method := (v_item ->> 'depreciation_method')::public.depreciation_method;
    v_ins_asset_acct := (v_item ->> 'asset_account_id')::uuid;
    v_ins_accum_acct := NULLIF(v_item ->> 'accumulated_dep_account_id', '')::uuid;
    v_ins_exp_acct := NULLIF(v_item ->> 'dep_expense_account_id', '')::uuid;

    -- Defense-in-depth DEC-03 branch check right before inserting.
    IF NOT public.can_access_branch(p_business_id, v_ins_branch_id) THEN
      RAISE EXCEPTION 'You do not have permission to import fixed assets into the selected branch.'
        USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.fixed_assets (
      business_id,
      asset_number,
      name,
      category_id,
      branch_id,
      is_depreciable,
      status,
      acquisition_date,
      acquisition_cost,
      residual_value,
      depreciation_method,
      useful_life_years,
      depreciation_rate,
      depreciation_start_date,
      accumulated_depreciation,
      asset_account_id,
      accumulated_dep_account_id,
      dep_expense_account_id,
      location,
      serial_number,
      is_active,
      created_by
    ) VALUES (
      p_business_id,
      v_item ->> 'asset_number',
      v_item ->> 'name',
      v_ins_cat_id,
      v_ins_branch_id,
      v_ins_is_dep,
      'active'::public.asset_status,
      v_ins_acq_date,
      v_ins_cost,
      v_ins_residual,
      v_ins_method,
      v_ins_life,
      v_ins_rate,
      v_ins_acq_date,
      v_ins_accum,
      v_ins_asset_acct,
      v_ins_accum_acct,
      v_ins_exp_acct,
      v_item ->> 'location',
      v_item ->> 'serial_number',
      true,
      v_user_id
    )
    RETURNING id INTO v_ins_id;

    v_inserted_ids := array_append(v_inserted_ids, v_ins_id);
  END LOOP;

  RETURN jsonb_build_object(
    'status', 'imported',
    'inserted_count', COALESCE(array_length(v_inserted_ids, 1), 0),
    'inserted_ids', to_jsonb(v_inserted_ids),
    'errors', '[]'::jsonb
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Import rejected: one or more asset numbers already exist in this business. Refresh and try again.'
      USING ERRCODE = '23505';
  WHEN check_violation THEN
    RAISE EXCEPTION 'Import rejected: one or more asset values failed a database constraint. No assets were imported.'
      USING ERRCODE = '23514';
  WHEN foreign_key_violation THEN
    RAISE EXCEPTION 'Import rejected: a referenced category, branch, or GL account is no longer available. Refresh and try again.'
      USING ERRCODE = '23503';
  WHEN not_null_violation THEN
    RAISE EXCEPTION 'Import rejected: a required asset field was missing. No assets were imported.'
      USING ERRCODE = '23502';
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'You do not have permission to import fixed assets for this business or branch.'
      USING ERRCODE = '42501';
END;
$$;

COMMENT ON FUNCTION public.import_fixed_assets_batch(uuid, jsonb) IS
  'Authoritative, strictly atomic batch fixed-asset CSV import command (Phase B / PR B). Enforces auth.uid(), can_write_business_data, DEC-03 can_access_branch, server-side category/branch/GL resolution, Land non-depreciability, and all-or-nothing inserts with per-business serialization.';

REVOKE ALL ON FUNCTION public.import_fixed_assets_batch(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_fixed_assets_batch(uuid, jsonb)
  TO authenticated;

-- ── 3. Migration post-check ─────────────────────────────────────────────────
DO $$
DECLARE
  v_oid oid := to_regprocedure('public.import_fixed_assets_batch(uuid,jsonb)');
  v_prosecdef boolean;
  v_public_exec boolean;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION '20270304000000 post-check FAILED: import_fixed_assets_batch(uuid, jsonb) missing';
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
    RAISE EXCEPTION '20270304000000 post-check FAILED: import_fixed_assets_batch must be SECURITY DEFINER';
  END IF;

  IF v_public_exec OR has_function_privilege('anon', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION '20270304000000 post-check FAILED: PUBLIC or anon may execute import_fixed_assets_batch';
  END IF;

  IF NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION '20270304000000 post-check FAILED: authenticated cannot execute import_fixed_assets_batch';
  END IF;

  IF has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION '20270304000000 post-check FAILED: service_role should not have direct EXECUTE on import_fixed_assets_batch';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'fixed_assets'
      AND indexname = 'fixed_assets_business_asset_number_norm_uidx'
  ) THEN
    RAISE EXCEPTION '20270304000000 post-check FAILED: fixed_assets_business_asset_number_norm_uidx missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.fixed_assets'::regclass
      AND conname = 'fixed_assets_asset_number_nonblank_chk'
  ) THEN
    RAISE EXCEPTION '20270304000000 post-check FAILED: fixed_assets_asset_number_nonblank_chk missing';
  END IF;
END
$$;
