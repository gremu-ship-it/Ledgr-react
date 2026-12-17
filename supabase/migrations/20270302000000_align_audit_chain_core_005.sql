-- ============================================================================
-- 20270302000000_align_audit_chain_core_005.sql
-- CORE-005 / CORE-007: Align audit_log writers and verify_audit_chain onto
-- one canonical business-wide chain contract with versioned historical support.
--
-- Design note: docs/architecture/CORE-005-audit-chain-alignment.md
--
-- What this migration establishes:
--   1. Records the cutover watermark (legacy_max_id) in
--      ledgr_private.audit_chain_cutovers without modifying any historical row.
--   2. Updates public.log_table_change() from the legacy per-resource SHA-256
--      scheme to the canonical public.audit_chain_hash() business-wide scheme
--      with per-business advisory locking, PII redaction, caller email, and
--      request IP resolution, writing native uuid into audit_log.resource_id
--      (compatible with both uuid production and text repository shapes).
--   3. Updates public._ledgr_create_business_with_owner_core() to link
--      'business_created' to the business's preceding audit entry instead of
--      hardcoding prev_hash = NULL.
--   4. Fixes public.void_invoice() so audit_chain_hash() receives the exact
--      new_values and notes inserted into audit_log, under the per-business
--      audit lock.
--   5. Adds per-business pg_advisory_xact_lock serialization to
--      public._ledgr_audit_append() and public.log_healthcare_audit_event()
--      so concurrent writers cannot fork prev_hash.
--   6. Updates public.verify_audit_chain(uuid, text) to:
--        - cast r.resource_id::text for audit_chain_hash and output (42883 fix);
--        - scan in append order (ORDER BY al.id ASC), walking the full business
--          stream before filtering by p_resource_type;
--        - enforce strict Scheme 1 (audit_chain_hash + business-wide prev_hash)
--          for every row with id > legacy_max_id (100% of rows on fresh DBs
--          and all post-cutover rows on existing DBs);
--        - deterministically verify pre-cutover rows (id <= legacy_max_id)
--          against either Scheme 1 or legacy Scheme 2 without masking tampering.
--
-- public.log_employee_audit_event() is deliberately left untouched so its
-- pinned md5(prosrc) (20270220000000) stays intact; it already writes
-- canonical audit_chain_hash rows linked via ORDER BY id DESC LIMIT 1.
-- ============================================================================

BEGIN;

-- ── 1. Versioned cutover ledger (isolated from public API & DB types) ──────
CREATE SCHEMA IF NOT EXISTS ledgr_private;
REVOKE ALL ON SCHEMA ledgr_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS ledgr_private.audit_chain_cutovers (
  cutover_version text PRIMARY KEY,
  legacy_max_id   bigint NOT NULL,
  applied_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ledgr_private.audit_chain_cutovers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE ledgr_private.audit_chain_cutovers
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO ledgr_private.audit_chain_cutovers (cutover_version, legacy_max_id)
VALUES (
  '20270302000000',
  COALESCE((SELECT MAX(id) FROM public.audit_log), 0)
)
ON CONFLICT (cutover_version) DO NOTHING;

-- ── 2. Serialize _ledgr_audit_append per business ───────────────────────────
CREATE OR REPLACE FUNCTION public._ledgr_audit_append(
  p_business_id   uuid,
  p_user_id       uuid,
  p_user_email    text,
  p_event_type    text,
  p_resource_type text,
  p_resource_id   uuid,
  p_resource_ref  text,
  p_old_values    jsonb,
  p_new_values    jsonb,
  p_notes         text,
  p_ip            inet,
  p_occurred_at   timestamptz
) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev text;
  v_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit_log'), hashtext(p_business_id::text));

  SELECT entry_hash INTO v_prev
    FROM public.audit_log
   WHERE business_id = p_business_id
   ORDER BY id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, p_business_id, p_user_id, p_occurred_at, p_event_type, p_resource_type,
    p_resource_id::text, p_resource_ref, p_old_values, p_new_values, p_notes
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    p_business_id, p_user_id, p_user_email, p_event_type, p_resource_type,
    p_resource_id, p_resource_ref, p_old_values, p_new_values, p_notes,
    p_occurred_at, p_ip, v_prev, v_hash
  );

  RETURN v_hash;
END;
$$;

REVOKE ALL ON FUNCTION public._ledgr_audit_append(
  uuid, uuid, text, text, text, uuid, text, jsonb, jsonb, text, inet, timestamptz
) FROM PUBLIC, anon, authenticated;

-- ── 3. Align log_table_change() onto canonical business-wide audit_chain_hash
CREATE OR REPLACE FUNCTION public.log_table_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_old          jsonb       := NULL;
  v_new          jsonb       := NULL;
  v_resource_id  uuid        := NULL;
  v_business_id  uuid        := NULL;
  v_resource_ref text        := NULL;
  v_changed      text[]      := NULL;
  v_prev_hash    text        := NULL;
  v_entry_hash   text;
  v_now          timestamptz := now();
  v_user_id      uuid        := auth.uid();
  v_user_email   text        := NULL;
  v_ip_text      text;
  v_ip           inet;
  v_session_id   text;
  v_user_agent   text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new         := to_jsonb(NEW);
    v_resource_id := (NEW).id;
  ELSIF TG_OP = 'UPDATE' THEN
    v_old         := to_jsonb(OLD);
    v_new         := to_jsonb(NEW);
    v_resource_id := (NEW).id;

    SELECT array_agg(key)
      INTO v_changed
      FROM (
        SELECT key
          FROM jsonb_each(v_new)
         WHERE v_new -> key IS DISTINCT FROM v_old -> key
      ) t;
  ELSIF TG_OP = 'DELETE' THEN
    v_old         := to_jsonb(OLD);
    v_resource_id := (OLD).id;
  END IF;

  IF TG_TABLE_NAME = 'businesses' THEN
    v_business_id := COALESCE((NEW).id, (OLD).id);
  ELSE
    v_business_id := COALESCE((NEW).business_id, (OLD).business_id);
  END IF;

  v_resource_ref := COALESCE(
    v_new ->> 'invoice_number',
    v_new ->> 'entry_number',
    v_new ->> 'expense_number',
    v_new ->> 'run_number',
    v_new ->> 'transfer_number',
    v_new ->> 'asset_number',
    v_new ->> 'name',
    v_old ->> 'invoice_number',
    v_old ->> 'entry_number',
    v_old ->> 'expense_number',
    v_old ->> 'run_number',
    v_old ->> 'transfer_number',
    v_old ->> 'asset_number',
    v_old ->> 'name'
  );

  v_old := public._redact_audit_pii(v_old);
  v_new := public._redact_audit_pii(v_new);

  IF v_user_id IS NOT NULL THEN
    SELECT u.email INTO v_user_email FROM auth.users u WHERE u.id = v_user_id;
  END IF;

  v_ip_text := NULLIF(current_setting('app.client_ip', true), '');
  IF v_ip_text IS NOT NULL THEN
    BEGIN
      v_ip := v_ip_text::inet;
    EXCEPTION WHEN invalid_text_representation THEN
      v_ip := public._audit_request_ip();
    END;
  ELSE
    v_ip := public._audit_request_ip();
  END IF;

  v_session_id := NULLIF(current_setting('app.session_id', true), '');
  v_user_agent := NULLIF(current_setting('app.user_agent', true), '');

  IF v_business_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('audit_log'), hashtext(v_business_id::text));
  END IF;

  SELECT al.entry_hash INTO v_prev_hash
    FROM public.audit_log al
   WHERE al.business_id = v_business_id
   ORDER BY al.id DESC
   LIMIT 1;

  v_entry_hash := public.audit_chain_hash(
    v_prev_hash,
    v_business_id,
    v_user_id,
    v_now,
    TG_OP,
    TG_TABLE_NAME,
    v_resource_id::text,
    v_resource_ref,
    v_old,
    v_new,
    NULL
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type,
    resource_id, resource_ref, old_values, new_values,
    changed_fields, occurred_at, entry_hash, prev_hash,
    ip_address, session_id, user_agent
  ) VALUES (
    v_business_id,
    v_user_id,
    v_user_email,
    TG_OP,
    TG_TABLE_NAME,
    v_resource_id,
    v_resource_ref,
    v_old,
    v_new,
    v_changed,
    v_now,
    v_entry_hash,
    v_prev_hash,
    v_ip,
    v_session_id,
    v_user_agent
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.log_table_change() FROM PUBLIC, anon, authenticated;

-- ── 4. Serialize log_healthcare_audit_event() per business ──────────────────
CREATE OR REPLACE FUNCTION public.log_healthcare_audit_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row_json jsonb;
  v_business_id uuid;
  v_user_id uuid := auth.uid();
  v_email text;
  v_now timestamptz := now();
  v_prev text;
  v_hash text;
  v_old_values jsonb;
  v_new_values jsonb;
  v_event_type text;
  v_resource_id uuid;
  v_resource_ref text;
  v_ip inet := public._audit_request_ip();
BEGIN
  v_row_json := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_business_id := NULLIF(v_row_json ->> 'business_id', '')::uuid;
  v_resource_id := NULLIF(v_row_json ->> 'id', '')::uuid;

  IF v_business_id IS NULL OR v_resource_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_resource_ref := COALESCE(
    NULLIF(v_row_json ->> 'mrn', ''),
    NULLIF(v_row_json ->> 'visit_number', ''),
    NULLIF(v_row_json ->> 'claim_number', ''),
    NULLIF(v_row_json ->> 'admission_number', ''),
    NULLIF(v_row_json ->> 'order_number', '')
  );

  IF TG_OP = 'INSERT' THEN
    v_old_values := NULL;
    v_new_values := public._redact_healthcare_audit_phi(to_jsonb(NEW));
    v_event_type := TG_TABLE_NAME || '_created';
  ELSIF TG_OP = 'UPDATE' THEN
    v_old_values := public._redact_healthcare_audit_phi(to_jsonb(OLD));
    v_new_values := public._redact_healthcare_audit_phi(to_jsonb(NEW));
    v_event_type := TG_TABLE_NAME || '_updated';
  ELSE
    v_old_values := public._redact_healthcare_audit_phi(to_jsonb(OLD));
    v_new_values := NULL;
    v_event_type := TG_TABLE_NAME || '_deleted';
  END IF;

  IF v_user_id IS NOT NULL THEN
    SELECT email INTO v_email FROM auth.users WHERE id = v_user_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('audit_log'), hashtext(v_business_id::text));

  SELECT entry_hash INTO v_prev
    FROM public.audit_log
   WHERE business_id = v_business_id
   ORDER BY id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, v_business_id, v_user_id, v_now, v_event_type, TG_TABLE_NAME,
    v_resource_id::text, v_resource_ref, v_old_values, v_new_values, NULL
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    v_business_id, v_user_id, v_email, v_event_type, TG_TABLE_NAME, v_resource_id,
    v_resource_ref, v_old_values, v_new_values, NULL, v_now, v_ip,
    v_prev, v_hash
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.log_healthcare_audit_event() FROM PUBLIC, anon, authenticated;

-- ── 5. Chain business_created onto preceding trigger entries ────────────────
CREATE OR REPLACE FUNCTION public._ledgr_create_business_with_owner_core(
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
  p_payroll_prefix text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id  uuid := auth.uid();
  v_biz_id   uuid := gen_random_uuid();
  v_fullname text;
  v_email    text;
  v_now      timestamptz := now();
  v_prev     text;
  v_hash     text;
  v_ip       inet := public._audit_request_ip();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to create a business.'
      USING ERRCODE = '42501';
  END IF;

  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RAISE EXCEPTION 'Business name is required.' USING ERRCODE = '22023';
  END IF;
  IF p_base_currency IS NULL OR NOT EXISTS (SELECT 1 FROM public.currencies c WHERE c.code = p_base_currency) THEN
    RAISE EXCEPTION 'Invalid base currency %', p_base_currency USING ERRCODE = '22023';
  END IF;
  IF p_financial_year_start IS NULL OR p_financial_year_start !~ '^[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'financial_year_start must be MM-DD (e.g. 07-01).' USING ERRCODE = '22023';
  END IF;
  IF p_vat_registered IS NULL THEN
    RAISE EXCEPTION 'vat_registered is required.' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(
    u.raw_user_meta_data ->> 'full_name',
    u.raw_user_meta_data ->> 'name',
    split_part(u.email, '@', 1)
  ), u.email
    INTO v_fullname, v_email
    FROM auth.users u WHERE u.id = v_user_id;

  INSERT INTO public.user_profiles (id, full_name)
  VALUES (v_user_id, coalesce(v_fullname, 'User'))
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.businesses (
    id, name, trading_name, registration_number, tpin, vat_number,
    vat_registered, base_currency, financial_year_start, timezone,
    address_line1, city, country, phone, email, brand_color,
    invoice_prefix, expense_prefix, payroll_prefix,
    coa_template, is_active, plan_tier,
    invoice_next_number, expense_next_number, payroll_next_number
  ) VALUES (
    v_biz_id, btrim(p_name), nullif(btrim(p_trading_name), ''),
    nullif(btrim(p_registration_number), ''), nullif(btrim(p_tpin), ''),
    nullif(btrim(p_vat_number), ''), p_vat_registered, p_base_currency,
    p_financial_year_start, coalesce(nullif(btrim(p_timezone), ''), 'Africa/Blantyre'),
    nullif(btrim(p_address_line1), ''), nullif(btrim(p_city), ''),
    nullif(btrim(p_country), ''), nullif(btrim(p_phone), ''),
    nullif(btrim(p_email), ''), nullif(btrim(p_brand_color), ''),
    coalesce(nullif(btrim(p_invoice_prefix), ''), 'INV'),
    coalesce(nullif(btrim(p_expense_prefix), ''), 'EXP'),
    coalesce(nullif(btrim(p_payroll_prefix), ''), 'PAY'),
    'gaap', true, 'free', 1, 1, 1
  );

  INSERT INTO public.business_users (
    business_id, user_id, role, is_active, accepted_at, created_at, updated_at
  ) VALUES (
    v_biz_id, v_user_id, 'owner', true, now(), now(), now()
  )
  ON CONFLICT (business_id, user_id) DO UPDATE
    SET role = 'owner', is_active = true,
        accepted_at = coalesce(business_users.accepted_at, now()),
        updated_at = now();

  PERFORM public.seed_new_business(jsonb_build_object(
    'business_id', v_biz_id::text,
    'coa_template', 'gaap',
    'base_currency', p_base_currency,
    'financial_year_start', p_financial_year_start
  ));

  PERFORM pg_advisory_xact_lock(hashtext('audit_log'), hashtext(v_biz_id::text));

  SELECT al.entry_hash INTO v_prev
    FROM public.audit_log al
   WHERE al.business_id = v_biz_id
   ORDER BY al.id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, v_biz_id, v_user_id, v_now, 'business_created', 'businesses',
    v_biz_id::text, btrim(p_name), NULL, NULL, 'Business created with owner'
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    v_biz_id, v_user_id, v_email,
    'business_created', 'businesses', v_biz_id, btrim(p_name), NULL, NULL,
    'Business created with owner', v_now, v_ip, v_prev, v_hash
  );

  RETURN v_biz_id;
END;
$$;

REVOKE ALL ON FUNCTION public._ledgr_create_business_with_owner_core(
  text, text, text, text, text, boolean, text, text, text,
  text, text, text, text, text, text, text, text, text
) FROM PUBLIC, anon, authenticated, service_role;

-- ── 6. Fix void_invoice() hash payload parity + per-business audit lock ─────
CREATE OR REPLACE FUNCTION public.void_invoice(
  p_invoice_id uuid,
  p_client_key text,
  p_reason_category text,
  p_reason_text text,
  p_command_date date DEFAULT NULL
)
RETURNS TABLE (
  invoice_id uuid,
  already_processed boolean,
  sale_mirror_entry_id uuid,
  receipt_mirror_entry_id uuid,
  cogs_mirror_entry_id uuid,
  stock_returned numeric,
  audit_log_id bigint
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_elig record;
  v_existing public.invoice_void_commands%ROWTYPE;
  v_invoice public.invoices%ROWTYPE;
  v_date date;
  v_sale_mirror uuid;
  v_receipt_mirror uuid;
  v_cogs_mirror uuid;
  v_stock numeric := 0;
  v_audit_id bigint;
  v_move record;
  v_lines jsonb;
  v_prev text;
  v_hash text;
  v_shape text;
  v_old_values jsonb;
  v_new_values jsonb;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_invoice_id IS NULL OR nullif(btrim(coalesce(p_client_key, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_invoice:bad_request' USING ERRCODE = '22023',
      HINT = 'An invoice id and a non-blank client key are required.';
  END IF;

  IF p_reason_category IS NULL
     OR p_reason_category NOT IN ('entered_in_error', 'cancelled_and_refunded', 'other') THEN
    RAISE EXCEPTION 'void_invoice:bad_request' USING ERRCODE = '22023',
      HINT = 'Reason category must be entered_in_error, cancelled_and_refunded or other.';
  END IF;

  IF nullif(btrim(coalesce(p_reason_text, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_invoice:bad_request' USING ERRCODE = '22023',
      HINT = 'A reason is required.';
  END IF;

  SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'void_invoice:not_found' USING ERRCODE = 'P0002',
      HINT = 'That invoice was not found.';
  END IF;

  SELECT * INTO v_existing
    FROM public.invoice_void_commands c
   WHERE c.business_id = v_invoice.business_id
     AND c.client_key = p_client_key;
  IF FOUND THEN
    RETURN QUERY SELECT v_existing.invoice_id, true,
      v_existing.sale_mirror_entry_id, v_existing.receipt_mirror_entry_id,
      v_existing.cogs_mirror_entry_id, v_existing.stock_returned,
      v_existing.audit_log_id;
    RETURN;
  END IF;

  SELECT * INTO v_elig FROM public.invoice_void_eligibility(p_invoice_id);
  IF v_elig.eligible IS NOT TRUE THEN
    RAISE EXCEPTION '%', coalesce(v_elig.refusal_code, 'void_invoice:refused')
      USING ERRCODE = CASE v_elig.refusal_code
                        WHEN 'void_invoice:authority' THEN '42501'
                        WHEN 'void_invoice:not_found' THEN 'P0002'
                        WHEN 'void_invoice:period_closed' THEN '22023'
                        WHEN 'void_invoice:missing_sale' THEN '22023'
                        WHEN 'void_invoice:missing_receipt' THEN '22023'
                        WHEN 'void_invoice:ambiguous_sale' THEN '22023'
                        WHEN 'void_invoice:ambiguous_receipt' THEN '22023'
                        ELSE 'P0001'
                      END,
            HINT = coalesce(v_elig.refusal_message, '');
  END IF;

  v_date := coalesce(p_command_date, v_elig.command_date);
  v_shape := v_elig.shape;

  IF v_date IS DISTINCT FROM v_elig.command_date
     AND NOT public._ledgr_period_is_open(v_invoice.business_id, v_date) THEN
    RAISE EXCEPTION 'void_invoice:period_closed' USING ERRCODE = '22023',
      HINT = 'The requested command date is in a closed period.';
  END IF;

  IF v_shape = 'header_only' THEN
    NULL;
  ELSE
    v_lines := (
      SELECT jsonb_agg(jsonb_build_object(
               'account_id', jl.account_id,
               'is_debit', NOT jl.is_debit,
               'amount', jl.amount,
               'amount_base', jl.amount_base,
               'tax_code', coalesce(jl.tax_code::text, 'none'),
               'tax_amount', -coalesce(jl.tax_amount, 0),
               'description', 'Void of ' || coalesce(jl.description, 'invoice ' || v_invoice.invoice_number))
             ORDER BY jl.line_number)
        FROM public.journal_lines jl
       WHERE jl.journal_entry_id = v_elig.sale_entry_id
    );

    IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
      RAISE EXCEPTION 'void_invoice:reconciliation' USING ERRCODE = 'P0001',
        HINT = 'The sale journal has no lines to mirror. Contact support.';
    END IF;

    v_sale_mirror := public._ledgr_post_entry_keyed(
      v_invoice.business_id,
      'void-invoice:sale:' || v_invoice.id::text,
      v_date,
      'Void of invoice ' || v_invoice.invoice_number,
      'invoice_void',
      v_invoice.id::text,
      v_invoice.currency, coalesce(v_invoice.exchange_rate, 1),
      v_invoice.branch_id, v_invoice.department_id,
      v_lines
    );

    IF v_elig.receipt_entry_id IS NOT NULL THEN
      v_lines := (
        SELECT jsonb_agg(jsonb_build_object(
                 'account_id', jl.account_id,
                 'is_debit', NOT jl.is_debit,
                 'amount', jl.amount,
                 'amount_base', jl.amount_base,
                 'tax_code', coalesce(jl.tax_code::text, 'none'),
                 'tax_amount', -coalesce(jl.tax_amount, 0),
                 'description', 'Void of ' || coalesce(jl.description, 'receipt for ' || v_invoice.invoice_number))
               ORDER BY jl.line_number)
          FROM public.journal_lines jl
         WHERE jl.journal_entry_id = v_elig.receipt_entry_id
      );

      IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
        RAISE EXCEPTION 'void_invoice:reconciliation' USING ERRCODE = 'P0001',
          HINT = 'The receipt journal has no lines to mirror. Contact support.';
      END IF;

      v_receipt_mirror := public._ledgr_post_entry_keyed(
        v_invoice.business_id,
        'void-invoice:receipt:' || v_invoice.id::text,
        v_date,
        'Void of receipt for invoice ' || v_invoice.invoice_number,
        'invoice_void_receipt',
        v_invoice.id::text,
        v_invoice.currency, coalesce(v_invoice.exchange_rate, 1),
        v_invoice.branch_id, v_invoice.department_id,
        v_lines
      );
    END IF;

    IF v_elig.cogs_entry_id IS NOT NULL THEN
      v_lines := (
        SELECT jsonb_agg(jsonb_build_object(
                 'account_id', jl.account_id,
                 'is_debit', NOT jl.is_debit,
                 'amount', jl.amount,
                 'amount_base', jl.amount_base,
                 'tax_code', coalesce(jl.tax_code::text, 'none'),
                 'tax_amount', -coalesce(jl.tax_amount, 0),
                 'description', 'Void of ' || coalesce(jl.description, 'cost of sales'))
               ORDER BY jl.line_number)
          FROM public.journal_lines jl
         WHERE jl.journal_entry_id = v_elig.cogs_entry_id
      );

      IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
        RAISE EXCEPTION 'void_invoice:reconciliation' USING ERRCODE = 'P0001',
          HINT = 'The cost-of-sales journal has no lines to mirror. Contact support.';
      END IF;

      v_cogs_mirror := public._ledgr_post_entry_keyed(
        v_invoice.business_id,
        'void-invoice:cogs:' || v_invoice.id::text,
        v_date,
        'Void of cost of goods — Invoice ' || v_invoice.invoice_number,
        'invoice_void_cogs',
        v_invoice.id::text,
        v_invoice.currency, coalesce(v_invoice.exchange_rate, 1),
        v_invoice.branch_id, v_invoice.department_id,
        v_lines
      );

      FOR v_move IN
        SELECT m.location_id, m.product_id, abs(m.quantity) AS qty,
               coalesce(m.unit_cost, 0) AS unit_cost
          FROM public.stock_movements m
          JOIN public.products p ON p.id = m.product_id
         WHERE m.business_id = v_invoice.business_id
           AND m.source_type = 'invoice'
           AND m.source_id::text = v_invoice.id::text
           AND p.track_inventory
           AND m.quantity < 0
         ORDER BY m.created_at, m.id
      LOOP
        INSERT INTO public.stock_movements (
          business_id, product_id, location_id, movement_type, movement_date,
          quantity, unit_cost, source_type, source_id, reference, notes, created_by
        ) VALUES (
          v_invoice.business_id, v_move.product_id, v_move.location_id, 'return_in',
          v_date, v_move.qty, v_move.unit_cost, 'invoice_void',
          v_invoice.id,
          'Void of invoice ' || v_invoice.invoice_number,
          'Stock returned to its original location at original cost by void_invoice.',
          v_uid
        );
        v_stock := v_stock + v_move.qty;
      END LOOP;
    END IF;
  END IF;

  UPDATE public.invoices
     SET status = 'void',
         amount_paid = 0
   WHERE id = v_invoice.id;

  PERFORM pg_advisory_xact_lock(hashtext('audit_log'), hashtext(v_invoice.business_id::text));

  SELECT al.entry_hash INTO v_prev
    FROM public.audit_log al
   WHERE al.business_id = v_invoice.business_id
   ORDER BY al.id DESC
   LIMIT 1;

  v_old_values := jsonb_build_object(
    'status', v_invoice.status::text,
    'amount_paid', v_invoice.amount_paid
  );
  v_new_values := jsonb_build_object(
    'status', 'void',
    'amount_paid', 0,
    'reason_category', p_reason_category,
    'shape', v_shape,
    'sale_mirror_entry_id', v_sale_mirror,
    'receipt_mirror_entry_id', v_receipt_mirror,
    'cogs_mirror_entry_id', v_cogs_mirror,
    'stock_returned', v_stock
  );

  v_hash := public.audit_chain_hash(
    v_prev, v_invoice.business_id, v_uid, v_now,
    'invoice.voided', 'invoices', v_invoice.id::text, v_invoice.invoice_number,
    v_old_values, v_new_values, p_reason_text
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    v_invoice.business_id, v_uid,
    (SELECT u.email FROM auth.users u WHERE u.id = v_uid),
    'invoice.voided', 'invoices', v_invoice.id, v_invoice.invoice_number,
    v_old_values, v_new_values, p_reason_text,
    v_now, public._audit_request_ip(),
    v_prev, v_hash
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.invoice_void_commands (
    business_id, client_key, invoice_id, reason_category, reason_text,
    command_date, payload_hash, sale_mirror_entry_id, receipt_mirror_entry_id,
    cogs_mirror_entry_id, stock_returned, audit_log_id, created_by
  ) VALUES (
    v_invoice.business_id, btrim(p_client_key), v_invoice.id, p_reason_category,
    p_reason_text, v_date,
    md5(v_invoice.id::text || '|' || v_date::text || '|' || p_reason_category || '|' || btrim(p_reason_text)),
    v_sale_mirror, v_receipt_mirror, v_cogs_mirror, v_stock, v_audit_id, v_uid
  );

  RETURN QUERY SELECT v_invoice.id, false, v_sale_mirror, v_receipt_mirror,
    v_cogs_mirror, v_stock, v_audit_id;
END;
$$;

REVOKE ALL ON FUNCTION public.void_invoice(uuid, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_invoice(uuid, text, text, text, date)
  TO authenticated, service_role;

-- ── 7. Versioned verify_audit_chain(uuid, text) with ::text cast ────────────
CREATE OR REPLACE FUNCTION public.verify_audit_chain(
  p_business_id uuid,
  p_resource_type text DEFAULT NULL
)
RETURNS TABLE (
  id bigint,
  occurred_at timestamptz,
  resource_type text,
  resource_id text,
  event_type text,
  entry_hash text,
  prev_hash text,
  chain_valid boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  v_legacy_max_id bigint;
  v_expected text;
  v_expected_legacy text;
  v_prev_biz_entry text := NULL;
  v_prev_res_map jsonb := '{}'::jsonb;
  v_prev_res_entry text;
  v_row_valid boolean;
BEGIN
  IF NOT public.can_read_audit(p_business_id) THEN
    RAISE EXCEPTION 'You do not have permission to read the audit log.'
      USING errcode = '42501';
  END IF;

  SELECT COALESCE(
    (SELECT c.legacy_max_id
       FROM ledgr_private.audit_chain_cutovers c
      WHERE c.cutover_version = '20270302000000'),
    0
  ) INTO v_legacy_max_id;

  FOR r IN
    SELECT al.id, al.occurred_at, al.resource_type, al.resource_id, al.event_type,
           al.entry_hash, al.prev_hash, al.user_id, al.resource_ref,
           al.old_values, al.new_values, al.notes
      FROM public.audit_log al
     WHERE al.business_id = p_business_id
     ORDER BY al.id ASC
  LOOP
    v_expected := public.audit_chain_hash(
      r.prev_hash, p_business_id, r.user_id, r.occurred_at,
      r.event_type, r.resource_type, r.resource_id::text, r.resource_ref,
      r.old_values, r.new_values, r.notes
    );

    IF r.id > v_legacy_max_id THEN
      v_row_valid := (r.entry_hash = v_expected)
                     AND (r.prev_hash IS NOT DISTINCT FROM v_prev_biz_entry);
    ELSE
      v_expected_legacy := encode(
        extensions.digest(
          COALESCE(r.prev_hash, 'GENESIS') || '|' ||
          COALESCE(CAST(r.resource_id AS text), '') || '|' ||
          r.event_type || '|' ||
          COALESCE(CAST(r.new_values AS text), '') || '|' ||
          (r.occurred_at AT TIME ZONE 'UTC')::text || '+00',
          'sha256'
        ),
        'hex'
      );
      v_prev_res_entry := v_prev_res_map ->> r.resource_type;
      v_row_valid := (
        (r.entry_hash = v_expected)
        AND (r.prev_hash IS NOT DISTINCT FROM v_prev_biz_entry)
      ) OR (
        (r.entry_hash = v_expected_legacy)
        AND (r.prev_hash IS NOT DISTINCT FROM v_prev_res_entry)
      );
      v_prev_res_map := v_prev_res_map || jsonb_build_object(r.resource_type, r.entry_hash);
    END IF;

    IF p_resource_type IS NULL OR r.resource_type = p_resource_type THEN
      id := r.id;
      occurred_at := r.occurred_at;
      resource_type := r.resource_type;
      resource_id := r.resource_id::text;
      event_type := r.event_type;
      entry_hash := r.entry_hash;
      prev_hash := r.prev_hash;
      chain_valid := v_row_valid;
      RETURN NEXT;
    END IF;

    v_prev_biz_entry := r.entry_hash;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_audit_chain(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_audit_chain(uuid, text) TO authenticated, service_role;

-- ── 8. Transactional post-checks ────────────────────────────────────────────
DO $$
DECLARE
  v_cutover_count integer;
  v_fn text;
BEGIN
  SELECT count(*) INTO v_cutover_count
    FROM ledgr_private.audit_chain_cutovers
   WHERE cutover_version = '20270302000000';
  IF v_cutover_count <> 1 THEN
    RAISE EXCEPTION 'CORE-005 post-check FAILED: audit_chain_cutovers row missing';
  END IF;

  IF has_table_privilege('anon', 'ledgr_private.audit_chain_cutovers', 'SELECT')
     OR has_table_privilege('authenticated', 'ledgr_private.audit_chain_cutovers', 'SELECT') THEN
    RAISE EXCEPTION 'CORE-005 post-check FAILED: client role can access audit_chain_cutovers';
  END IF;

  SELECT pg_get_functiondef('public.verify_audit_chain(uuid,text)'::regprocedure) INTO v_fn;
  IF v_fn NOT LIKE '%r.resource_id::text%' THEN
    RAISE EXCEPTION 'CORE-005 post-check FAILED: verify_audit_chain missing resource_id::text cast';
  END IF;

  SELECT pg_get_functiondef('public.log_table_change()'::regprocedure) INTO v_fn;
  IF v_fn NOT LIKE '%audit_chain_hash%'
     OR v_fn NOT LIKE '%pg_advisory_xact_lock%'
     OR v_fn NOT LIKE '%_redact_audit_pii%' THEN
    RAISE EXCEPTION 'CORE-005 post-check FAILED: log_table_change missing canonical chain or lock or redaction';
  END IF;

  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.log_table_change()'::regprocedure)
     OR has_function_privilege('anon', 'public.log_table_change()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.log_table_change()', 'EXECUTE') THEN
    RAISE EXCEPTION 'CORE-005 post-check FAILED: log_table_change security/grant shape invalid';
  END IF;
END $$;

COMMIT;
