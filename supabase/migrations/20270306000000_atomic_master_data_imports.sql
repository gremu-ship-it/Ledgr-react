-- ============================================================================
-- Migration: Strictly atomic master-data batch CSV import RPCs for
--            products, contacts, and chart of accounts (Phase C).
--
-- BACKGROUND
--   Mirrors PR #463 (20270304000000_atomic_fixed_asset_import.sql) for the
--   three remaining master-data CSV import flows:
--     1. public.import_products_batch(uuid, jsonb)
--     2. public.import_contacts_batch(uuid, jsonb)
--     3. public.import_accounts_batch(uuid, jsonb)
--
--   Each RPC:
--     * Is SECURITY DEFINER with SET search_path = public, pg_temp.
--     * Revokes EXECUTE from PUBLIC, anon, authenticated, service_role, then
--       grants EXECUTE strictly to authenticated.
--     * Enforces auth.uid() IS NOT NULL, can_write_business_data(p_business_id),
--       active business_users membership, and an active non-deleted business
--       (matching products/contacts/accounts RLS writer policies).
--     * Validates the payload envelope (JSON array, 1..1,000 rows).
--     * Serialises concurrent imports per (entity, business_id) using
--       pg_advisory_xact_lock.
--     * Runs a complete Pass 1 validation across ALL rows before writing any
--       row; if ANY error exists, returns
--         {"status":"rejected","inserted_count":0,"errors":[...]}
--       and inserts zero rows.
--     * Runs Pass 2 inside the single transaction, returning
--         {"status":"imported","inserted_count":N,"inserted_ids":[...],"errors":[]}
--       and translates constraint exceptions to clean user-safe messages with
--       full transaction rollback.
--
-- SAFETY
--   * Forward-only and idempotent.
--   * Pre-checks normalized SKU/code uniqueness before creating unique indexes
--     (both production and staging verified at 0 duplicates prior to authoring).
--   * Does not alter any existing rows or call seed_new_business.
-- ============================================================================

-- ── 1. Normalized uniqueness & non-blank SKU invariant ──────────────────────
-- Production already has case-sensitive UNIQUE (business_id, sku) on products
-- and UNIQUE (business_id, code) on accounts across all rows (including
-- soft-deleted); staging does not. Adding normalized unique indexes guarantees
-- parity across environments and prevents race-condition duplicates.
DO $$
DECLARE
  v_blank_skus integer;
  v_dup_skus integer;
  v_dup_codes integer;
BEGIN
  SELECT COUNT(*)::integer INTO v_blank_skus
  FROM public.products
  WHERE sku IS NOT NULL AND btrim(sku, E' \t\r\n\f\v') = '';

  IF v_blank_skus > 0 THEN
    RAISE EXCEPTION
      '20270306000000 pre-check FAILED: % product row(s) have a whitespace-only SKU. Clear or replace them before applying.',
      v_blank_skus
      USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*)::integer INTO v_dup_skus
  FROM (
    SELECT 1
    FROM public.products
    WHERE sku IS NOT NULL AND btrim(sku, E' \t\r\n\f\v') <> ''
    GROUP BY business_id, lower(btrim(sku, E' \t\r\n\f\v'))
    HAVING COUNT(*) > 1
  ) s;

  IF v_dup_skus > 0 THEN
    RAISE EXCEPTION
      '20270306000000 pre-check FAILED: % duplicate normalized (business_id, sku) group(s) exist in public.products.',
      v_dup_skus
      USING ERRCODE = '23505';
  END IF;

  SELECT COUNT(*)::integer INTO v_dup_codes
  FROM (
    SELECT 1
    FROM public.accounts
    GROUP BY business_id, lower(btrim(code, E' \t\r\n\f\v'))
    HAVING COUNT(*) > 1
  ) s;

  IF v_dup_codes > 0 THEN
    RAISE EXCEPTION
      '20270306000000 pre-check FAILED: % duplicate normalized (business_id, code) group(s) exist in public.accounts.',
      v_dup_codes
      USING ERRCODE = '23505';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.products'::regclass
      AND conname = 'products_sku_nonblank_chk'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_sku_nonblank_chk
      CHECK (sku IS NULL OR btrim(sku, E' \t\r\n\f\v') <> '');
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS products_business_sku_norm_uidx
  ON public.products (business_id, lower(btrim(sku, E' \t\r\n\f\v')))
  WHERE sku IS NOT NULL AND btrim(sku, E' \t\r\n\f\v') <> '';

CREATE UNIQUE INDEX IF NOT EXISTS accounts_business_code_norm_uidx
  ON public.accounts (business_id, lower(btrim(code, E' \t\r\n\f\v')));

-- ── 2. public.import_products_batch(uuid, jsonb) ────────────────────────────
CREATE OR REPLACE FUNCTION public.import_products_batch(
  p_business_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_ws constant text := E' \t\r\n\f\v';
  v_amount_re constant text := '^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?$';
  v_max_amount constant numeric := 999999999999999.99;
  v_valid_types constant text[] := ARRAY[
    'raw_material', 'wip', 'finished_good', 'trading_good',
    'product', 'service', 'goods', 'inventory'
  ];
  v_valid_tax_codes constant text[] := ARRAY[
    'vat_standard', 'vat_zero', 'vat_exempt', 'paye',
    'wht_15', 'wht_20', 'wht_10', 'cit', 'fbt', 'none', 'tpr_pension'
  ];
  v_valid_currencies constant text[] := ARRAY[
    'MWK', 'USD', 'EUR', 'GBP', 'ZAR', 'ZMW', 'TZS', 'KES', 'UGX'
  ];

  v_base_currency text;
  v_currency public.currency_code := 'MWK'::public.currency_code;
  v_row_count integer;
  v_idx integer;
  v_row jsonb;
  v_row_number integer;
  v_row_has_error boolean;

  v_name text;
  v_sku text;
  v_sku_norm text;
  v_sku_label text;
  v_description text;
  v_type_raw text;
  v_type_norm text;
  v_uom text;
  v_sale_raw text;
  v_purchase_raw text;
  v_sale_clean text;
  v_purchase_clean text;
  v_sale_price numeric;
  v_purchase_price numeric;
  v_track_raw text;
  v_track_inventory boolean;
  v_cat_raw text;
  v_cat_label text;
  v_cat_id uuid;
  v_cat_matches integer;
  v_sales_tax_raw text;
  v_purchase_tax_raw text;
  v_sales_tax public.tax_code;
  v_purchase_tax public.tax_code;
  v_opening_qty_raw text;
  v_opening_cost_raw text;

  v_seen_skus jsonb := '{}'::jsonb;
  v_first_seen integer;
  v_existing_deleted boolean;
  v_errors jsonb := '[]'::jsonb;
  v_prepared jsonb := '[]'::jsonb;
  v_item jsonb;
  v_ins_id uuid;
  v_inserted_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to import products.'
      USING ERRCODE = '42501';
  END IF;

  IF p_business_id IS NULL OR NOT public.can_write_business_data(p_business_id) THEN
    RAISE EXCEPTION 'You do not have permission to import products for this business.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.business_users bu
    WHERE bu.business_id = p_business_id
      AND bu.user_id = v_user_id
      AND bu.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'You do not have permission to import products for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT upper(btrim(COALESCE(b.base_currency::text, 'MWK'), v_ws))
  INTO v_base_currency
  FROM public.businesses b
  WHERE b.id = p_business_id
    AND b.is_active IS TRUE
    AND b.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found or inactive.'
      USING ERRCODE = '42501';
  END IF;

  IF v_base_currency = ANY (v_valid_currencies) THEN
    v_currency := v_base_currency::public.currency_code;
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Import payload must be a JSON array of product rows.'
      USING ERRCODE = '22023';
  END IF;

  v_row_count := jsonb_array_length(p_rows);
  IF v_row_count < 1 THEN
    RAISE EXCEPTION 'Import payload must contain at least one product row.'
      USING ERRCODE = '22023';
  END IF;
  IF v_row_count > 1000 THEN
    RAISE EXCEPTION 'A single import may contain at most 1,000 products.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('products_import:' || p_business_id::text, 0)
  );

  -- Pass 1: validate every row before inserting any row.
  FOR v_idx IN 0..(v_row_count - 1) LOOP
    v_row := p_rows -> v_idx;
    v_row_has_error := false;
    v_cat_id := NULL;
    v_sale_price := 0;
    v_purchase_price := 0;
    v_track_inventory := false;
    v_sales_tax := 'none'::public.tax_code;
    v_purchase_tax := 'none'::public.tax_code;

    IF v_row IS NULL OR jsonb_typeof(v_row) <> 'object' THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_idx + 2,
        'code', 'INVALID_ROW',
        'message', 'Row data is malformed.'
      ));
      CONTINUE;
    END IF;

    v_row_number := CASE
      WHEN COALESCE(v_row ->> 'row_number', '') ~ '^[1-9][0-9]{0,7}$'
        THEN (v_row ->> 'row_number')::integer
      ELSE v_idx + 2
    END;

    v_name := btrim(COALESCE(v_row ->> 'name', ''), v_ws);
    v_sku := NULLIF(btrim(COALESCE(v_row ->> 'sku', ''), v_ws), '');
    v_description := NULLIF(btrim(COALESCE(v_row ->> 'description', ''), v_ws), '');
    v_type_raw := btrim(COALESCE(v_row ->> 'product_type', ''), v_ws);
    v_uom := COALESCE(NULLIF(btrim(COALESCE(v_row ->> 'unit_of_measure', ''), v_ws), ''), 'each');
    v_sale_raw := btrim(COALESCE(v_row ->> 'sale_price', ''), v_ws);
    v_purchase_raw := btrim(COALESCE(v_row ->> 'purchase_price', ''), v_ws);
    v_track_raw := btrim(COALESCE(v_row ->> 'track_inventory', ''), v_ws);
    v_cat_raw := btrim(COALESCE(v_row ->> 'category', ''), v_ws);
    v_sales_tax_raw := lower(btrim(COALESCE(v_row ->> 'sales_tax_code', ''), v_ws));
    v_purchase_tax_raw := lower(btrim(COALESCE(v_row ->> 'purchase_tax_code', ''), v_ws));
    v_opening_qty_raw := btrim(COALESCE(v_row ->> 'opening_quantity', ''), v_ws);
    v_opening_cost_raw := btrim(COALESCE(v_row ->> 'opening_cost', ''), v_ws);

    -- Reject opening stock fields rather than silently dropping them.
    IF v_opening_qty_raw <> '' OR v_opening_cost_raw <> '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'OPENING_STOCK_NOT_SUPPORTED',
        'message', 'Opening stock cannot be imported via the Products CSV. Remove opening_quantity/opening_cost and record opening stock separately with a warehouse location and journal.'
      ));
    END IF;

    -- name
    IF v_name = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'NAME_REQUIRED',
        'message', 'Product name is required.'
      ));
    ELSIF char_length(v_name) > 255 THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'NAME_TOO_LONG',
        'message', 'Product name must be 255 characters or fewer.'
      ));
    END IF;

    -- description / unit_of_measure lengths
    IF v_description IS NOT NULL AND char_length(v_description) > 2000 THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'DESCRIPTION_TOO_LONG',
        'message', 'Description must be 2,000 characters or fewer.'
      ));
    END IF;
    IF char_length(v_uom) > 50 THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'UOM_TOO_LONG',
        'message', 'Unit of measure must be 50 characters or fewer.'
      ));
    END IF;

    -- sku (optional; when supplied, unique case-insensitively in file & business)
    IF v_sku IS NOT NULL THEN
      v_sku_label := left(regexp_replace(v_sku, '[[:cntrl:]]', '', 'g'), 60);
      IF char_length(v_sku) > 100 THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'SKU_TOO_LONG',
          'message', 'SKU must be 100 characters or fewer.'
        ));
      ELSE
        v_sku_norm := lower(v_sku);
        IF v_seen_skus ? v_sku_norm THEN
          v_first_seen := (v_seen_skus ->> v_sku_norm)::integer;
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'DUPLICATE_SKU_IN_FILE',
            'message', format('Duplicate SKU "%s" in file (first appears on row %s).', v_sku_label, v_first_seen)
          ));
        ELSE
          v_seen_skus := v_seen_skus || jsonb_build_object(v_sku_norm, v_row_number);
          SELECT (p.deleted_at IS NOT NULL)
          INTO v_existing_deleted
          FROM public.products p
          WHERE p.business_id = p_business_id
            AND p.sku IS NOT NULL
            AND lower(btrim(p.sku, v_ws)) = v_sku_norm
          LIMIT 1;
          IF FOUND THEN
            v_row_has_error := true;
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
              'row', v_row_number,
              'code', 'DUPLICATE_SKU',
              'message', CASE
                WHEN v_existing_deleted
                  THEN format('SKU "%s" is already used by an archived product in this business.', v_sku_label)
                ELSE format('SKU "%s" already exists in this business.', v_sku_label)
              END
            ));
          END IF;
        END IF;
      END IF;
    END IF;

    -- product_type
    IF v_type_raw = '' THEN
      v_type_norm := 'trading_good';
    ELSE
      v_type_norm := regexp_replace(lower(v_type_raw), '[[:space:]-]+', '_', 'g');
      IF NOT (v_type_norm = ANY (v_valid_types)) THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_PRODUCT_TYPE',
          'message', 'product_type must be one of: trading_good, service, product, goods, inventory, raw_material, wip, finished_good.'
        ));
      END IF;
    END IF;

    -- sale_price (default 0, non-negative)
    IF v_sale_raw <> '' THEN
      v_sale_clean := regexp_replace(v_sale_raw, '^(?:MWK|MK)[ \t\r\n\f\v]*', '', 'i');
      IF v_sale_clean !~ v_amount_re THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_SALE_PRICE',
          'message', 'sale_price must be a non-negative number (up to 6 decimal places).'
        ));
      ELSE
        v_sale_price := replace(v_sale_clean, ',', '')::numeric;
        IF v_sale_price > v_max_amount THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'SALE_PRICE_OUT_OF_RANGE',
            'message', 'sale_price exceeds the maximum supported amount.'
          ));
        END IF;
      END IF;
    END IF;

    -- purchase_price (default 0, never NULL — column is NOT NULL)
    IF v_purchase_raw <> '' THEN
      v_purchase_clean := regexp_replace(v_purchase_raw, '^(?:MWK|MK)[ \t\r\n\f\v]*', '', 'i');
      IF v_purchase_clean !~ v_amount_re THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_PURCHASE_PRICE',
          'message', 'purchase_price must be a non-negative number (up to 6 decimal places).'
        ));
      ELSE
        v_purchase_price := replace(v_purchase_clean, ',', '')::numeric;
        IF v_purchase_price > v_max_amount THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'PURCHASE_PRICE_OUT_OF_RANGE',
            'message', 'purchase_price exceeds the maximum supported amount.'
          ));
        END IF;
      END IF;
    END IF;

    -- track_inventory (default false)
    IF v_track_raw <> '' THEN
      CASE lower(v_track_raw)
        WHEN 'true', 'yes', '1' THEN v_track_inventory := true;
        WHEN 'false', 'no', '0' THEN v_track_inventory := false;
        ELSE
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'INVALID_TRACK_INVENTORY',
            'message', 'track_inventory must be true or false (yes/no/1/0 also accepted).'
          ));
      END CASE;
    END IF;

    -- category (optional; when supplied must match a unique product_categories row)
    IF v_cat_raw <> '' THEN
      v_cat_label := left(regexp_replace(v_cat_raw, '[[:cntrl:]]', '', 'g'), 60);
      SELECT COUNT(*)::integer, (array_agg(pc.id ORDER BY pc.id))[1]
      INTO v_cat_matches, v_cat_id
      FROM public.product_categories pc
      WHERE pc.business_id = p_business_id
        AND lower(btrim(pc.name, v_ws)) = lower(v_cat_raw);
      IF v_cat_matches = 0 THEN
        v_cat_id := NULL;
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'CATEGORY_NOT_FOUND',
          'message', format('Product category "%s" does not exist in this business. Create it first or leave category blank.', v_cat_label)
        ));
      ELSIF v_cat_matches > 1 THEN
        v_cat_id := NULL;
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'CATEGORY_AMBIGUOUS',
          'message', format('Product category "%s" matches more than one category in this business.', v_cat_label)
        ));
      END IF;
    END IF;

    -- sales_tax_code / purchase_tax_code
    IF v_sales_tax_raw <> '' THEN
      IF NOT (v_sales_tax_raw = ANY (v_valid_tax_codes)) THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_SALES_TAX_CODE',
          'message', 'sales_tax_code is not a recognised Ledgr tax code (e.g. none, vat_standard, vat_zero, vat_exempt).'
        ));
      ELSE
        v_sales_tax := v_sales_tax_raw::public.tax_code;
      END IF;
    END IF;

    IF v_purchase_tax_raw <> '' THEN
      IF NOT (v_purchase_tax_raw = ANY (v_valid_tax_codes)) THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_PURCHASE_TAX_CODE',
          'message', 'purchase_tax_code is not a recognised Ledgr tax code (e.g. none, vat_standard, vat_zero, vat_exempt).'
        ));
      ELSE
        v_purchase_tax := v_purchase_tax_raw::public.tax_code;
      END IF;
    END IF;

    IF NOT v_row_has_error THEN
      v_prepared := v_prepared || jsonb_build_array(jsonb_build_object(
        'name', v_name,
        'sku', v_sku,
        'description', v_description,
        'product_type', v_type_norm,
        'unit_of_measure', v_uom,
        'sale_price', v_sale_price::text,
        'purchase_price', v_purchase_price::text,
        'track_inventory', v_track_inventory,
        'category_id', v_cat_id::text,
        'sales_tax_code', v_sales_tax::text,
        'purchase_tax_code', v_purchase_tax::text
      ));
    END IF;
  END LOOP;

  IF jsonb_array_length(v_errors) > 0 THEN
    RETURN jsonb_build_object(
      'status', 'rejected',
      'inserted_count', 0,
      'errors', v_errors
    );
  END IF;

  -- Pass 2: insert all validated rows atomically.
  FOR v_idx IN 0..(jsonb_array_length(v_prepared) - 1) LOOP
    v_item := v_prepared -> v_idx;
    v_sale_price := (v_item ->> 'sale_price')::numeric;
    v_purchase_price := (v_item ->> 'purchase_price')::numeric;
    v_cat_id := NULLIF(v_item ->> 'category_id', '')::uuid;

    INSERT INTO public.products (
      business_id,
      category_id,
      sku,
      name,
      description,
      product_type,
      unit_of_measure,
      sale_price,
      purchase_price,
      cost_price,
      unit_price,
      currency,
      sales_tax_code,
      purchase_tax_code,
      track_inventory,
      is_active
    )
    VALUES (
      p_business_id,
      v_cat_id,
      v_item ->> 'sku',
      v_item ->> 'name',
      v_item ->> 'description',
      v_item ->> 'product_type',
      v_item ->> 'unit_of_measure',
      v_sale_price,
      v_purchase_price,
      v_purchase_price,
      v_sale_price,
      v_currency,
      (v_item ->> 'sales_tax_code')::public.tax_code,
      (v_item ->> 'purchase_tax_code')::public.tax_code,
      (v_item ->> 'track_inventory')::boolean,
      true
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
    RAISE EXCEPTION 'Import rejected: one or more product SKUs already exist in this business. No products were imported.'
      USING ERRCODE = '23505';
  WHEN check_violation THEN
    RAISE EXCEPTION 'Import rejected: one or more product values failed a database constraint. No products were imported.'
      USING ERRCODE = '23514';
  WHEN foreign_key_violation THEN
    RAISE EXCEPTION 'Import rejected: a referenced product category is no longer available. Refresh and try again.'
      USING ERRCODE = '23503';
  WHEN not_null_violation THEN
    RAISE EXCEPTION 'Import rejected: a required product field was missing. No products were imported.'
      USING ERRCODE = '23502';
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'You do not have permission to import products for this business.'
      USING ERRCODE = '42501';
END;
$$;

COMMENT ON FUNCTION public.import_products_batch(uuid, jsonb) IS
  'Authoritative, strictly atomic batch product CSV import command (Phase C). '
  'Enforces auth.uid(), can_write_business_data, strict header/value validation, '
  'case-insensitive SKU uniqueness, category resolution, NOT NULL purchase_price '
  '(defaulting blank to 0), rejection of unsupported opening_quantity/opening_cost '
  'columns, and all-or-nothing inserts with per-business serialization.';

REVOKE ALL ON FUNCTION public.import_products_batch(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_products_batch(uuid, jsonb)
  TO authenticated;

-- ── 3. public.import_contacts_batch(uuid, jsonb) ────────────────────────────
CREATE OR REPLACE FUNCTION public.import_contacts_batch(
  p_business_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_ws constant text := E' \t\r\n\f\v';
  v_amount_re constant text := '^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?$';
  v_max_amount constant numeric := 999999999999999.99;
  v_email_re constant text := '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$';
  v_valid_currencies constant text[] := ARRAY[
    'MWK', 'USD', 'EUR', 'GBP', 'ZAR', 'ZMW', 'TZS', 'KES', 'UGX'
  ];

  v_default_currency public.currency_code := 'MWK'::public.currency_code;
  v_base_currency text;
  v_row_count integer;
  v_idx integer;
  v_row jsonb;
  v_row_number integer;
  v_row_has_error boolean;

  v_name text;
  v_contact_type text;
  v_trading_name text;
  v_email text;
  v_phone text;
  v_address_line1 text;
  v_city text;
  v_country text;
  v_tpin text;
  v_vat_number text;
  v_currency_raw text;
  v_currency public.currency_code;
  v_credit_limit_raw text;
  v_credit_limit_clean text;
  v_credit_limit numeric;
  v_terms_raw text;
  v_terms_days integer;

  v_errors jsonb := '[]'::jsonb;
  v_prepared jsonb := '[]'::jsonb;
  v_item jsonb;
  v_ins_id uuid;
  v_inserted_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to import contacts.'
      USING ERRCODE = '42501';
  END IF;

  IF p_business_id IS NULL OR NOT public.can_write_business_data(p_business_id) THEN
    RAISE EXCEPTION 'You do not have permission to import contacts for this business.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.business_users bu
    WHERE bu.business_id = p_business_id
      AND bu.user_id = v_user_id
      AND bu.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'You do not have permission to import contacts for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT upper(btrim(COALESCE(b.base_currency::text, 'MWK'), v_ws))
  INTO v_base_currency
  FROM public.businesses b
  WHERE b.id = p_business_id
    AND b.is_active IS TRUE
    AND b.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found or inactive.'
      USING ERRCODE = '42501';
  END IF;

  IF v_base_currency = ANY (v_valid_currencies) THEN
    v_default_currency := v_base_currency::public.currency_code;
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Import payload must be a JSON array of contact rows.'
      USING ERRCODE = '22023';
  END IF;

  v_row_count := jsonb_array_length(p_rows);
  IF v_row_count < 1 THEN
    RAISE EXCEPTION 'Import payload must contain at least one contact row.'
      USING ERRCODE = '22023';
  END IF;
  IF v_row_count > 1000 THEN
    RAISE EXCEPTION 'A single import may contain at most 1,000 contacts.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('contacts_import:' || p_business_id::text, 0)
  );

  -- Pass 1: validate every row before inserting any row.
  FOR v_idx IN 0..(v_row_count - 1) LOOP
    v_row := p_rows -> v_idx;
    v_row_has_error := false;
    v_currency := v_default_currency;
    v_credit_limit := 0;
    v_terms_days := 30;

    IF v_row IS NULL OR jsonb_typeof(v_row) <> 'object' THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_idx + 2,
        'code', 'INVALID_ROW',
        'message', 'Row data is malformed.'
      ));
      CONTINUE;
    END IF;

    v_row_number := CASE
      WHEN COALESCE(v_row ->> 'row_number', '') ~ '^[1-9][0-9]{0,7}$'
        THEN (v_row ->> 'row_number')::integer
      ELSE v_idx + 2
    END;

    v_name := btrim(COALESCE(v_row ->> 'name', ''), v_ws);
    v_contact_type := lower(btrim(COALESCE(v_row ->> 'contact_type', ''), v_ws));
    v_trading_name := NULLIF(btrim(COALESCE(v_row ->> 'trading_name', ''), v_ws), '');
    v_email := NULLIF(btrim(COALESCE(v_row ->> 'email', ''), v_ws), '');
    v_phone := NULLIF(btrim(COALESCE(v_row ->> 'phone', ''), v_ws), '');
    v_address_line1 := NULLIF(btrim(COALESCE(v_row ->> 'address_line1', ''), v_ws), '');
    v_city := NULLIF(btrim(COALESCE(v_row ->> 'city', ''), v_ws), '');
    v_country := COALESCE(NULLIF(btrim(COALESCE(v_row ->> 'country', ''), v_ws), ''), 'Malawi');
    v_tpin := NULLIF(btrim(COALESCE(v_row ->> 'tpin', ''), v_ws), '');
    v_vat_number := NULLIF(btrim(COALESCE(v_row ->> 'vat_number', ''), v_ws), '');
    v_currency_raw := upper(btrim(COALESCE(v_row ->> 'currency', ''), v_ws));
    v_credit_limit_raw := btrim(COALESCE(v_row ->> 'credit_limit', ''), v_ws);
    v_terms_raw := btrim(COALESCE(v_row ->> 'credit_terms_days', ''), v_ws);

    IF v_name = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'NAME_REQUIRED',
        'message', 'Contact name is required.'
      ));
    ELSIF char_length(v_name) > 255 THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'NAME_TOO_LONG',
        'message', 'Contact name must be 255 characters or fewer.'
      ));
    END IF;

    IF v_contact_type = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'CONTACT_TYPE_REQUIRED',
        'message', 'contact_type is required (customer, supplier, or both).'
      ));
    ELSIF v_contact_type = 'employee' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'INVALID_CONTACT_TYPE',
        'message', 'contact_type cannot be "employee". Use customer, supplier, or both (import staff via Payroll -> Employees).'
      ));
    ELSIF v_contact_type NOT IN ('customer', 'supplier', 'both') THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'INVALID_CONTACT_TYPE',
        'message', 'contact_type must be customer, supplier, or both.'
      ));
    END IF;

    IF v_email IS NOT NULL THEN
      IF char_length(v_email) > 255 OR v_email !~ v_email_re THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_EMAIL',
          'message', 'email must be a valid email address.'
        ));
      END IF;
    END IF;

    IF v_currency_raw <> '' THEN
      IF NOT (v_currency_raw = ANY (v_valid_currencies)) THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_CURRENCY',
          'message', 'currency must be one of: MWK, USD, EUR, GBP, ZAR, ZMW, TZS, KES, UGX.'
        ));
      ELSE
        v_currency := v_currency_raw::public.currency_code;
      END IF;
    END IF;

    IF v_credit_limit_raw <> '' THEN
      v_credit_limit_clean := regexp_replace(v_credit_limit_raw, '^(?:MWK|MK)[ \t\r\n\f\v]*', '', 'i');
      IF v_credit_limit_clean !~ v_amount_re THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_CREDIT_LIMIT',
          'message', 'credit_limit must be a non-negative number (up to 6 decimal places).'
        ));
      ELSE
        v_credit_limit := replace(v_credit_limit_clean, ',', '')::numeric;
        IF v_credit_limit > v_max_amount THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'CREDIT_LIMIT_OUT_OF_RANGE',
            'message', 'credit_limit exceeds the maximum supported amount.'
          ));
        END IF;
      END IF;
    END IF;

    IF v_terms_raw <> '' THEN
      IF v_terms_raw !~ '^[0-9]{1,4}$' OR v_terms_raw::integer > 3650 THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_CREDIT_TERMS_DAYS',
          'message', 'credit_terms_days must be a whole number between 0 and 3650.'
        ));
      ELSE
        v_terms_days := v_terms_raw::integer;
      END IF;
    END IF;

    IF (v_trading_name IS NOT NULL AND char_length(v_trading_name) > 255)
       OR (v_phone IS NOT NULL AND char_length(v_phone) > 100)
       OR (v_address_line1 IS NOT NULL AND char_length(v_address_line1) > 500)
       OR (v_city IS NOT NULL AND char_length(v_city) > 120)
       OR char_length(v_country) > 120
       OR (v_tpin IS NOT NULL AND char_length(v_tpin) > 100)
       OR (v_vat_number IS NOT NULL AND char_length(v_vat_number) > 100) THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'FIELD_TOO_LONG',
        'message', 'One or more optional text fields exceed their maximum length.'
      ));
    END IF;

    IF NOT v_row_has_error THEN
      v_prepared := v_prepared || jsonb_build_array(jsonb_build_object(
        'name', v_name,
        'contact_type', v_contact_type,
        'trading_name', v_trading_name,
        'email', v_email,
        'phone', v_phone,
        'address_line1', v_address_line1,
        'city', v_city,
        'country', v_country,
        'tpin', v_tpin,
        'vat_number', v_vat_number,
        'currency', v_currency::text,
        'credit_limit', v_credit_limit::text,
        'credit_terms_days', v_terms_days
      ));
    END IF;
  END LOOP;

  IF jsonb_array_length(v_errors) > 0 THEN
    RETURN jsonb_build_object(
      'status', 'rejected',
      'inserted_count', 0,
      'errors', v_errors
    );
  END IF;

  -- Pass 2: insert all validated rows atomically.
  FOR v_idx IN 0..(jsonb_array_length(v_prepared) - 1) LOOP
    v_item := v_prepared -> v_idx;
    INSERT INTO public.contacts (
      business_id,
      name,
      contact_type,
      trading_name,
      email,
      phone,
      address_line1,
      city,
      country,
      tpin,
      vat_number,
      currency,
      credit_limit,
      credit_terms_days,
      wht_exempt,
      is_active
    )
    VALUES (
      p_business_id,
      v_item ->> 'name',
      v_item ->> 'contact_type',
      v_item ->> 'trading_name',
      v_item ->> 'email',
      v_item ->> 'phone',
      v_item ->> 'address_line1',
      v_item ->> 'city',
      v_item ->> 'country',
      v_item ->> 'tpin',
      v_item ->> 'vat_number',
      (v_item ->> 'currency')::public.currency_code,
      (v_item ->> 'credit_limit')::numeric,
      (v_item ->> 'credit_terms_days')::integer,
      false,
      true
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
    RAISE EXCEPTION 'Import rejected: a duplicate contact conflicted with an existing record. No contacts were imported.'
      USING ERRCODE = '23505';
  WHEN check_violation THEN
    RAISE EXCEPTION 'Import rejected: one or more contact values failed a database constraint. No contacts were imported.'
      USING ERRCODE = '23514';
  WHEN foreign_key_violation THEN
    RAISE EXCEPTION 'Import rejected: a referenced record is no longer available. Refresh and try again.'
      USING ERRCODE = '23503';
  WHEN not_null_violation THEN
    RAISE EXCEPTION 'Import rejected: a required contact field was missing. No contacts were imported.'
      USING ERRCODE = '23502';
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'You do not have permission to import contacts for this business.'
      USING ERRCODE = '42501';
END;
$$;

COMMENT ON FUNCTION public.import_contacts_batch(uuid, jsonb) IS
  'Authoritative, strictly atomic batch contact CSV import command (Phase C). '
  'Enforces auth.uid(), can_write_business_data, contact_type IN (customer, '
  'supplier, both), distinct tpin/vat_number and address_line1 persistence, '
  'currency_code enum validation, strict numeric credit_limit/credit_terms_days, '
  'and all-or-nothing inserts with per-business serialization.';

REVOKE ALL ON FUNCTION public.import_contacts_batch(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_contacts_batch(uuid, jsonb)
  TO authenticated;

-- ── 4. public.import_accounts_batch(uuid, jsonb) ────────────────────────────
CREATE OR REPLACE FUNCTION public.import_accounts_batch(
  p_business_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_ws constant text := E' \t\r\n\f\v';
  v_signed_amount_re constant text := '^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?$';
  v_max_amount constant numeric := 999999999999999.99;
  v_code_re constant text := '^[A-Za-z0-9._-]{1,50}$';
  v_valid_types constant text[] := ARRAY[
    'asset', 'liability', 'equity', 'income', 'expense'
  ];
  v_valid_subtypes constant text[] := ARRAY[
    'current_asset', 'non_current_asset', 'fixed_asset',
    'current_liability', 'non_current_liability',
    'share_capital', 'retained_earnings', 'reserves',
    'revenue', 'other_income',
    'cost_of_sales', 'operating_expense', 'finance_cost',
    'tax_expense', 'depreciation_amortisation', 'contra_ar'
  ];
  v_valid_currencies constant text[] := ARRAY[
    'MWK', 'USD', 'EUR', 'GBP', 'ZAR', 'ZMW', 'TZS', 'KES', 'UGX'
  ];

  v_default_currency text := 'MWK';
  v_base_currency text;
  v_row_count integer;
  v_idx integer;
  v_row jsonb;
  v_row_number integer;
  v_row_has_error boolean;

  v_code text;
  v_code_norm text;
  v_code_label text;
  v_name text;
  v_description text;
  v_type_raw text;
  v_subtype_raw text;
  v_normal_raw text;
  v_normal_balance text;
  v_parent_code text;
  v_parent_norm text;
  v_parent_label text;
  v_opening_raw text;
  v_opening_clean text;
  v_opening_balance numeric;
  v_currency_raw text;
  v_currency text;

  v_seen_codes jsonb := '{}'::jsonb;
  v_batch_parent jsonb := '{}'::jsonb;
  v_code_to_id jsonb := '{}'::jsonb;
  v_existing_deleted boolean;
  v_existing_id uuid;
  v_first_seen integer;
  v_errors jsonb := '[]'::jsonb;
  v_prepared jsonb := '[]'::jsonb;
  v_item jsonb;

  v_cursor text;
  v_visited text[];
  v_inserted_flags boolean[];
  v_remaining integer;
  v_progressed boolean;
  v_parent_id uuid;
  v_ins_id uuid;
  v_inserted_ids uuid[] := ARRAY[]::uuid[];
  v_rec record;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to import accounts.'
      USING ERRCODE = '42501';
  END IF;

  IF p_business_id IS NULL OR NOT public.can_write_business_data(p_business_id) THEN
    RAISE EXCEPTION 'You do not have permission to import accounts for this business.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.business_users bu
    WHERE bu.business_id = p_business_id
      AND bu.user_id = v_user_id
      AND bu.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'You do not have permission to import accounts for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT upper(btrim(COALESCE(b.base_currency::text, 'MWK'), v_ws))
  INTO v_base_currency
  FROM public.businesses b
  WHERE b.id = p_business_id
    AND b.is_active IS TRUE
    AND b.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found or inactive.'
      USING ERRCODE = '42501';
  END IF;

  IF v_base_currency = ANY (v_valid_currencies) THEN
    v_default_currency := v_base_currency;
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Import payload must be a JSON array of account rows.'
      USING ERRCODE = '22023';
  END IF;

  v_row_count := jsonb_array_length(p_rows);
  IF v_row_count < 1 THEN
    RAISE EXCEPTION 'Import payload must contain at least one account row.'
      USING ERRCODE = '22023';
  END IF;
  IF v_row_count > 1000 THEN
    RAISE EXCEPTION 'A single import may contain at most 1,000 accounts.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('accounts_import:' || p_business_id::text, 0)
  );

  -- Preload existing active account codes -> id for parent resolution.
  FOR v_rec IN
    SELECT lower(btrim(a.code, v_ws)) AS code_norm, a.id
    FROM public.accounts a
    WHERE a.business_id = p_business_id
      AND a.deleted_at IS NULL
  LOOP
    v_code_to_id := v_code_to_id || jsonb_build_object(v_rec.code_norm, v_rec.id::text);
  END LOOP;

  -- Pass 1a: validate every row's own fields and code uniqueness.
  FOR v_idx IN 0..(v_row_count - 1) LOOP
    v_row := p_rows -> v_idx;
    v_row_has_error := false;
    v_opening_balance := 0;
    v_currency := v_default_currency;
    v_normal_balance := NULL;

    IF v_row IS NULL OR jsonb_typeof(v_row) <> 'object' THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_idx + 2,
        'code', 'INVALID_ROW',
        'message', 'Row data is malformed.'
      ));
      CONTINUE;
    END IF;

    v_row_number := CASE
      WHEN COALESCE(v_row ->> 'row_number', '') ~ '^[1-9][0-9]{0,7}$'
        THEN (v_row ->> 'row_number')::integer
      ELSE v_idx + 2
    END;

    v_code := btrim(COALESCE(v_row ->> 'code', ''), v_ws);
    v_name := btrim(COALESCE(v_row ->> 'name', ''), v_ws);
    v_description := NULLIF(btrim(COALESCE(v_row ->> 'description', ''), v_ws), '');
    v_type_raw := lower(btrim(COALESCE(v_row ->> 'account_type', ''), v_ws));
    v_subtype_raw := lower(btrim(COALESCE(v_row ->> 'account_subtype', ''), v_ws));
    v_normal_raw := lower(btrim(COALESCE(v_row ->> 'normal_balance', ''), v_ws));
    v_parent_code := NULLIF(btrim(COALESCE(v_row ->> 'parent_code', ''), v_ws), '');
    v_opening_raw := btrim(COALESCE(v_row ->> 'opening_balance', ''), v_ws);
    v_currency_raw := upper(btrim(COALESCE(v_row ->> 'currency', ''), v_ws));

    v_code_norm := NULL;
    IF v_code = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'CODE_REQUIRED',
        'message', 'Account code is required.'
      ));
    ELSIF v_code !~ v_code_re THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'INVALID_CODE',
        'message', 'Account code must be 1–50 characters using letters, numbers, dots, dashes, or underscores.'
      ));
    ELSE
      v_code_norm := lower(v_code);
      v_code_label := left(regexp_replace(v_code, '[[:cntrl:]]', '', 'g'), 60);
      IF v_seen_codes ? v_code_norm THEN
        v_first_seen := (v_seen_codes ->> v_code_norm)::integer;
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'DUPLICATE_CODE_IN_FILE',
          'message', format('Duplicate account code "%s" in file (first appears on row %s).', v_code_label, v_first_seen)
        ));
      ELSE
        v_seen_codes := v_seen_codes || jsonb_build_object(v_code_norm, v_row_number);
        SELECT a.id, (a.deleted_at IS NOT NULL)
        INTO v_existing_id, v_existing_deleted
        FROM public.accounts a
        WHERE a.business_id = p_business_id
          AND lower(btrim(a.code, v_ws)) = v_code_norm
        LIMIT 1;
        IF FOUND THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'DUPLICATE_CODE',
            'message', CASE
              WHEN v_existing_deleted
                THEN format('Account code "%s" is already used by an archived account in this business.', v_code_label)
              ELSE format('Account code "%s" already exists in this business.', v_code_label)
            END
          ));
        END IF;
      END IF;
    END IF;

    IF v_name = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'NAME_REQUIRED',
        'message', 'Account name is required.'
      ));
    ELSIF char_length(v_name) > 255 THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'NAME_TOO_LONG',
        'message', 'Account name must be 255 characters or fewer.'
      ));
    END IF;

    IF v_description IS NOT NULL AND char_length(v_description) > 2000 THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'DESCRIPTION_TOO_LONG',
        'message', 'Description must be 2,000 characters or fewer.'
      ));
    END IF;

    IF v_type_raw = '' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'ACCOUNT_TYPE_REQUIRED',
        'message', 'account_type is required (asset, liability, equity, income, or expense).'
      ));
    ELSIF v_type_raw = 'revenue' THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'INVALID_ACCOUNT_TYPE',
        'message', 'account_type must be "income" instead of "revenue" (set account_subtype to "revenue" if needed).'
      ));
    ELSIF NOT (v_type_raw = ANY (v_valid_types)) THEN
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'INVALID_ACCOUNT_TYPE',
        'message', 'account_type must be asset, liability, equity, income, or expense.'
      ));
    END IF;

    IF v_subtype_raw <> '' THEN
      IF NOT (v_subtype_raw = ANY (v_valid_subtypes)) THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_ACCOUNT_SUBTYPE',
          'message', 'account_subtype is not a recognised Ledgr account subtype.'
        ));
      END IF;
    END IF;

    IF v_normal_raw = '' THEN
      IF v_type_raw = ANY (v_valid_types) THEN
        v_normal_balance := CASE
          WHEN v_type_raw IN ('asset', 'expense') THEN 'debit'
          ELSE 'credit'
        END;
      END IF;
    ELSIF v_normal_raw IN ('debit', 'credit') THEN
      v_normal_balance := v_normal_raw;
    ELSE
      v_row_has_error := true;
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'INVALID_NORMAL_BALANCE',
        'message', 'normal_balance must be debit or credit.'
      ));
    END IF;

    IF v_opening_raw <> '' THEN
      v_opening_clean := regexp_replace(v_opening_raw, '^(?:MWK|MK)[ \t\r\n\f\v]*', '', 'i');
      IF v_opening_clean !~ v_signed_amount_re THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_OPENING_BALANCE',
          'message', 'opening_balance must be a valid number (up to 6 decimal places).'
        ));
      ELSE
        v_opening_balance := replace(v_opening_clean, ',', '')::numeric;
        IF abs(v_opening_balance) > v_max_amount THEN
          v_row_has_error := true;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'OPENING_BALANCE_OUT_OF_RANGE',
            'message', 'opening_balance exceeds the maximum supported amount.'
          ));
        END IF;
      END IF;
    END IF;

    IF v_currency_raw <> '' THEN
      IF NOT (v_currency_raw = ANY (v_valid_currencies)) THEN
        v_row_has_error := true;
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'INVALID_CURRENCY',
          'message', 'currency must be one of: MWK, USD, EUR, GBP, ZAR, ZMW, TZS, KES, UGX.'
        ));
      ELSE
        v_currency := v_currency_raw;
      END IF;
    END IF;

    v_parent_norm := CASE WHEN v_parent_code IS NOT NULL THEN lower(v_parent_code) ELSE NULL END;
    IF v_code_norm IS NOT NULL AND v_parent_norm IS NOT NULL AND NOT (v_batch_parent ? v_code_norm) THEN
      v_batch_parent := v_batch_parent || jsonb_build_object(v_code_norm, v_parent_norm);
    END IF;

    IF NOT v_row_has_error THEN
      v_prepared := v_prepared || jsonb_build_array(jsonb_build_object(
        'row_number', v_row_number,
        'code', v_code,
        'code_norm', v_code_norm,
        'name', v_name,
        'description', v_description,
        'account_type', v_type_raw,
        'account_subtype', NULLIF(v_subtype_raw, ''),
        'normal_balance', v_normal_balance,
        'parent_code', v_parent_code,
        'parent_norm', v_parent_norm,
        'opening_balance', v_opening_balance::text,
        'currency', v_currency
      ));
    END IF;
  END LOOP;

  -- Pass 1b: validate parent_code references (existing active or in-batch) and cycles.
  FOR v_idx IN 0..(v_row_count - 1) LOOP
    v_row := p_rows -> v_idx;
    IF v_row IS NULL OR jsonb_typeof(v_row) <> 'object' THEN
      CONTINUE;
    END IF;
    v_row_number := CASE
      WHEN COALESCE(v_row ->> 'row_number', '') ~ '^[1-9][0-9]{0,7}$'
        THEN (v_row ->> 'row_number')::integer
      ELSE v_idx + 2
    END;
    v_code := btrim(COALESCE(v_row ->> 'code', ''), v_ws);
    v_code_norm := lower(v_code);
    v_parent_code := NULLIF(btrim(COALESCE(v_row ->> 'parent_code', ''), v_ws), '');
    IF v_parent_code IS NULL THEN
      CONTINUE;
    END IF;
    v_parent_norm := lower(v_parent_code);
    v_parent_label := left(regexp_replace(v_parent_code, '[[:cntrl:]]', '', 'g'), 60);

    IF v_code_norm <> '' AND v_parent_norm = v_code_norm THEN
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'row', v_row_number,
        'code', 'PARENT_CYCLE',
        'message', format('Account "%s" cannot reference itself as parent_code.', v_parent_label)
      ));
      CONTINUE;
    END IF;

    IF NOT (v_code_to_id ? v_parent_norm) AND NOT (v_seen_codes ? v_parent_norm) THEN
      IF EXISTS (
        SELECT 1
        FROM public.accounts a
        WHERE a.business_id = p_business_id
          AND lower(btrim(a.code, v_ws)) = v_parent_norm
          AND a.deleted_at IS NOT NULL
      ) THEN
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'PARENT_ARCHIVED',
          'message', format('parent_code "%s" refers to an archived account.', v_parent_label)
        ));
      ELSE
        v_errors := v_errors || jsonb_build_array(jsonb_build_object(
          'row', v_row_number,
          'code', 'PARENT_NOT_FOUND',
          'message', format('parent_code "%s" does not exist in this business or in this import file.', v_parent_label)
        ));
      END IF;
      CONTINUE;
    END IF;

    -- Walk in-batch parent chain to catch cycles (e.g. A -> B -> A).
    IF v_code_norm <> '' AND v_seen_codes ? v_parent_norm THEN
      v_visited := ARRAY[v_code_norm];
      v_cursor := v_parent_norm;
      WHILE v_cursor IS NOT NULL AND v_seen_codes ? v_cursor LOOP
        IF v_cursor = ANY (v_visited) THEN
          v_errors := v_errors || jsonb_build_array(jsonb_build_object(
            'row', v_row_number,
            'code', 'PARENT_CYCLE',
            'message', format('parent_code "%s" creates a circular parent hierarchy.', v_parent_label)
          ));
          EXIT;
        END IF;
        v_visited := array_append(v_visited, v_cursor);
        v_cursor := v_batch_parent ->> v_cursor;
      END LOOP;
    END IF;
  END LOOP;

  IF jsonb_array_length(v_errors) > 0 THEN
    RETURN jsonb_build_object(
      'status', 'rejected',
      'inserted_count', 0,
      'errors', v_errors
    );
  END IF;

  -- Pass 2: insert parents before children regardless of CSV row order.
  v_remaining := jsonb_array_length(v_prepared);
  v_inserted_flags := array_fill(false, ARRAY[v_remaining]);

  WHILE v_remaining > 0 LOOP
    v_progressed := false;
    FOR v_idx IN 0..(jsonb_array_length(v_prepared) - 1) LOOP
      IF v_inserted_flags[v_idx + 1] THEN
        CONTINUE;
      END IF;
      v_item := v_prepared -> v_idx;
      v_parent_norm := v_item ->> 'parent_norm';
      IF v_parent_norm IS NOT NULL AND NOT (v_code_to_id ? v_parent_norm) THEN
        CONTINUE;
      END IF;

      v_parent_id := CASE
        WHEN v_parent_norm IS NOT NULL THEN (v_code_to_id ->> v_parent_norm)::uuid
        ELSE NULL
      END;

      INSERT INTO public.accounts (
        business_id,
        parent_id,
        code,
        name,
        description,
        account_type,
        account_subtype,
        normal_balance,
        is_group,
        is_system,
        is_bank_account,
        currency,
        tax_code,
        opening_balance,
        is_active
      )
      VALUES (
        p_business_id,
        v_parent_id,
        v_item ->> 'code',
        v_item ->> 'name',
        v_item ->> 'description',
        (v_item ->> 'account_type')::public.account_type,
        NULLIF(v_item ->> 'account_subtype', '')::public.account_subtype,
        v_item ->> 'normal_balance',
        false,
        false,
        false,
        v_item ->> 'currency',
        'none'::public.tax_code,
        (v_item ->> 'opening_balance')::numeric,
        true
      )
      RETURNING id INTO v_ins_id;

      v_code_to_id := v_code_to_id || jsonb_build_object(v_item ->> 'code_norm', v_ins_id::text);
      v_inserted_ids := array_append(v_inserted_ids, v_ins_id);
      v_inserted_flags[v_idx + 1] := true;
      v_remaining := v_remaining - 1;
      v_progressed := true;
    END LOOP;

    IF NOT v_progressed THEN
      RAISE EXCEPTION 'Import rejected: could not resolve parent account ordering. No accounts were imported.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'status', 'imported',
    'inserted_count', COALESCE(array_length(v_inserted_ids, 1), 0),
    'inserted_ids', to_jsonb(v_inserted_ids),
    'errors', '[]'::jsonb
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Import rejected: one or more account codes already exist in this business. No accounts were imported.'
      USING ERRCODE = '23505';
  WHEN check_violation THEN
    RAISE EXCEPTION 'Import rejected: one or more account values failed a database constraint. No accounts were imported.'
      USING ERRCODE = '23514';
  WHEN foreign_key_violation THEN
    RAISE EXCEPTION 'Import rejected: a referenced parent account is no longer available. Refresh and try again.'
      USING ERRCODE = '23503';
  WHEN not_null_violation THEN
    RAISE EXCEPTION 'Import rejected: a required account field was missing. No accounts were imported.'
      USING ERRCODE = '23502';
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'You do not have permission to import accounts for this business.'
      USING ERRCODE = '42501';
END;
$$;

COMMENT ON FUNCTION public.import_accounts_batch(uuid, jsonb) IS
  'Authoritative, strictly atomic batch chart-of-accounts CSV import command (Phase C). '
  'Enforces auth.uid(), can_write_business_data, case-insensitive code uniqueness, '
  'canonical account_type/account_subtype enums (income, not revenue), parent_code '
  'resolution across existing and in-batch accounts (including child-before-parent '
  'ordering and cycle rejection), and all-or-nothing inserts with per-business serialization.';

REVOKE ALL ON FUNCTION public.import_accounts_batch(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_accounts_batch(uuid, jsonb)
  TO authenticated;

-- ── 5. Migration post-check ─────────────────────────────────────────────────
DO $$
DECLARE
  v_fn text;
  v_oid oid;
  v_prosecdef boolean;
  v_public_exec boolean;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.import_products_batch(uuid,jsonb)',
    'public.import_contacts_batch(uuid,jsonb)',
    'public.import_accounts_batch(uuid,jsonb)'
  ] LOOP
    v_oid := to_regprocedure(v_fn);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION '20270306000000 post-check FAILED: % missing', v_fn;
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
      RAISE EXCEPTION '20270306000000 post-check FAILED: % must be SECURITY DEFINER', v_fn;
    END IF;
    IF v_public_exec OR has_function_privilege('anon', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '20270306000000 post-check FAILED: PUBLIC or anon may execute %', v_fn;
    END IF;
    IF NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '20270306000000 post-check FAILED: authenticated cannot execute %', v_fn;
    END IF;
    IF has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '20270306000000 post-check FAILED: service_role should not have direct EXECUTE on %', v_fn;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'products'
      AND indexname = 'products_business_sku_norm_uidx'
  ) THEN
    RAISE EXCEPTION '20270306000000 post-check FAILED: products_business_sku_norm_uidx missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'accounts'
      AND indexname = 'accounts_business_code_norm_uidx'
  ) THEN
    RAISE EXCEPTION '20270306000000 post-check FAILED: accounts_business_code_norm_uidx missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.products'::regclass
      AND conname = 'products_sku_nonblank_chk'
  ) THEN
    RAISE EXCEPTION '20270306000000 post-check FAILED: products_sku_nonblank_chk missing';
  END IF;
END
$$;
