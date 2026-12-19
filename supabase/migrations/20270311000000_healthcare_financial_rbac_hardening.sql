-- Full explicit definition from 20261225000002, with a healthcare-only branch
-- gate for active clinical memberships. Signature, defaults and execution
-- attributes are preserved. Existing grant/revoke statements are repeated.
CREATE OR REPLACE FUNCTION public.post_financial_journal(
  p_business_id uuid,
  p_entry_date date,
  p_description text,
  p_reference text DEFAULT NULL,
  p_source_type text DEFAULT 'manual',
  p_source_id text DEFAULT NULL,
  p_lines jsonb DEFAULT '[]'::jsonb,
  p_currency text DEFAULT NULL,
  p_exchange_rate numeric DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_department_id uuid DEFAULT NULL,
  p_status text DEFAULT 'posted',
  p_entry_number text DEFAULT NULL,
  p_posting_key text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_line jsonb;
  v_line_no integer := 0;
  v_norm jsonb := '[]'::jsonb;
  v_is_debit boolean;
  v_debit numeric;
  v_credit numeric;
  v_amount numeric;
  v_amount_base numeric;
  v_debits numeric := 0;
  v_credits numeric := 0;
  v_account_id uuid;
  v_currency text;
  v_rate numeric;
  v_status public.journal_status;
  v_entry_id uuid;
  v_existing uuid;
  -- journal_entries.source_id / created_by / posted_by are TEXT in this
  -- repository's base schema but UUID on the live database (see
  -- 20261014000001). The physical type is resolved at run time so a single
  -- body writes correctly on both shapes.
  v_source_id_type text;
  v_source_uuid uuid;
  v_source_text text;
BEGIN
  -- ── Identity and authority ────────────────────────────────────────────────
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Sign in to post a journal entry.' USING ERRCODE = '42501';
  END IF;

  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'A business is required to post a journal entry.' USING ERRCODE = '22023';
  END IF;

  IF NOT public.can_write_financial_data(p_business_id) THEN
    RAISE EXCEPTION 'Not authorised to post financial journals for this business.'
      USING ERRCODE = '42501';
  END IF;

  -- Additional healthcare branch restriction for all active non-privileged
  -- clinical memberships, including memberships whose branch_id is NULL.
  IF EXISTS (
    SELECT 1
      FROM public.businesses b
      JOIN public.business_users bu ON bu.business_id = b.id
     WHERE b.id = p_business_id
       AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[]))
       AND bu.user_id = v_user
       AND bu.is_active IS TRUE
       AND bu.clinical_role IS NOT NULL
       AND bu.role::text NOT IN ('owner', 'admin')
       AND bu.clinical_role <> 'medical_director'
       AND NOT EXISTS (
         SELECT 1 FROM public.user_profiles up
          WHERE up.id = v_user AND up.is_platform_admin IS TRUE
       )
  ) AND NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'Not authorised to post a healthcare journal outside your assigned branch.'
      USING ERRCODE = '42501';
  END IF;

  IF p_entry_date IS NULL THEN
    RAISE EXCEPTION 'A journal date is required.' USING ERRCODE = '22023';
  END IF;

  IF coalesce(btrim(p_description), '') = '' THEN
    RAISE EXCEPTION 'A journal description is required.' USING ERRCODE = '22023';
  END IF;

  -- ── source_id: text parameter, uuid-or-text column ───────────────────────
  -- PostgreSQL has no implicit text→uuid cast, so handing the parameter straight
  -- to the INSERT raises 42804 ("column \"source_id\" is of type uuid but
  -- expression is of type text") on the live shape — the failure users saw from
  -- Issue Shares, Loans, Expenses and Invoices. Resolve the column's physical
  -- type once, then give the INSERT an expression of the matching type.
  SELECT c.data_type INTO v_source_id_type
    FROM information_schema.columns c
   WHERE c.table_schema = 'public'
     AND c.table_name = 'journal_entries'
     AND c.column_name = 'source_id';

  IF btrim(coalesce(p_source_id, '')) <> '' THEN
    v_source_text := btrim(p_source_id);
    IF v_source_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_source_uuid := v_source_text::uuid;
    ELSIF coalesce(v_source_id_type, 'text') = 'uuid' THEN
      -- A non-uuid key (the composite keys inventory builds, for example)
      -- cannot be represented in a uuid column. The posting must not fail for
      -- it: the ledger is the source of truth, and the key is already carried
      -- by `posting_key`, which is what callers match on.
      RAISE WARNING 'post_financial_journal: source_id % is not a UUID and cannot be stored on a uuid-shaped journal_entries.source_id; the entry is posted without it.', v_source_text;
      v_source_text := NULL;
    END IF;
  END IF;

  -- ── Status: a command may create a draft or a posted entry, never a
  --    reversed one (reversal goes through reverse_journal_entry). ───────────
  BEGIN
    v_status := coalesce(nullif(btrim(p_status), ''), 'posted')::public.journal_status;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Unsupported journal status "%".', p_status USING ERRCODE = '22023';
  END;

  IF v_status NOT IN ('draft', 'posted') THEN
    RAISE EXCEPTION 'A journal command can only create a draft or a posted entry (got "%").', p_status
      USING ERRCODE = '22023';
  END IF;

  -- ── Idempotency: a keyed posting returns the entry that key already made. ─
  IF p_posting_key IS NOT NULL THEN
    SELECT id INTO v_existing
      FROM public.journal_entries
     WHERE business_id = p_business_id
       AND posting_key = p_posting_key
     LIMIT 1;

    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;

  -- ── Lines: at least one debit and one credit ──────────────────────────────
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN
    RAISE EXCEPTION 'A journal entry requires at least two lines (one debit and one credit).'
      USING ERRCODE = '22023';
  END IF;

  -- Normalise each line to the schema's shape. The canonical input is
  -- {account_id, is_debit, amount, amount_base, description, tax_code,
  --  tax_amount}; a {debit, credit} pair is also accepted so callers written
  -- against the debit/credit vocabulary do not have to convert.
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    IF coalesce(v_line->>'account_id', '') !~ '^[0-9a-fA-F-]{36}$' THEN
      RAISE EXCEPTION 'Every journal line needs a valid account id.' USING ERRCODE = '22023';
    END IF;
    v_account_id := (v_line->>'account_id')::uuid;

    v_debit := nullif(v_line->>'debit', '')::numeric;
    v_credit := nullif(v_line->>'credit', '')::numeric;

    IF v_line ? 'is_debit' THEN
      v_is_debit := (v_line->>'is_debit')::boolean;
    ELSIF v_debit IS NOT NULL OR v_credit IS NOT NULL THEN
      -- A {debit, credit} pair is accepted; the non-zero side decides.
      v_is_debit := coalesce(nullif(v_debit, 0), 0) > 0;
    ELSE
      RAISE EXCEPTION 'Journal line % must say whether it is a debit or a credit.', v_line_no + 1
        USING ERRCODE = '22023';
    END IF;

    v_amount := coalesce(
      nullif(v_line->>'amount', '')::numeric,
      nullif(v_line->>'amount_base', '')::numeric
    );

    -- Fall back to the debit/credit vocabulary when the canonical fields are
    -- absent: the side named by is_debit wins, the other side is a safety net.
    IF v_amount IS NULL THEN
      v_amount := CASE WHEN v_is_debit
                       THEN coalesce(nullif(v_debit, 0), nullif(v_credit, 0))
                       ELSE coalesce(nullif(v_credit, 0), nullif(v_debit, 0)) END;
    END IF;

    -- Functional-currency amount: what balancing is measured on.
    v_amount_base := coalesce(
      nullif(v_line->>'amount_base', '')::numeric,
      nullif(v_line->>'amount', '')::numeric,
      v_amount
    );

    -- A line must carry a functional-currency amount. Sign and zero are not
    -- restricted here: the balance check below plus the requirement that the
    -- entry move value are what make an entry meaningful, and posting code
    -- already models a credit as its own line rather than a negative debit.
    IF v_amount IS NULL OR v_amount_base IS NULL THEN
      RAISE EXCEPTION 'Journal line % must have an amount.', v_line_no + 1
        USING ERRCODE = '22023';
    END IF;

    v_line_no := v_line_no + 1;
    IF v_is_debit THEN
      v_debits := v_debits + v_amount_base;
    ELSE
      v_credits := v_credits + v_amount_base;
    END IF;

    v_norm := v_norm || jsonb_build_object(
      'account_id', v_account_id,
      'is_debit', v_is_debit,
      'amount', v_amount,
      'amount_base', v_amount_base,
      'description', coalesce(nullif(v_line->>'description', ''), p_description),
      'tax_code', coalesce(nullif(v_line->>'tax_code', ''), 'none'),
      'tax_amount', coalesce(nullif(v_line->>'tax_amount', '')::numeric, 0)
    );
  END LOOP;

  IF round(v_debits, 2) <> round(v_credits, 2) OR v_debits <= 0 THEN
    RAISE EXCEPTION 'Unbalanced journal entry: debits (%) must equal credits (%) and be greater than zero.',
      round(v_debits, 2), round(v_credits, 2)
      USING ERRCODE = '22023';
  END IF;

  -- ── Header defaults derived server-side ───────────────────────────────────
  SELECT coalesce(nullif(btrim(p_currency), ''), nullif(btrim(b.base_currency), ''), 'MWK')
    INTO v_currency
    FROM public.businesses b
   WHERE b.id = p_business_id;

  IF v_currency IS NULL THEN
    RAISE EXCEPTION 'Business % was not found.', p_business_id USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.currencies c WHERE c.code = v_currency) THEN
    RAISE EXCEPTION 'Currency "%" is not configured.', v_currency USING ERRCODE = '22023';
  END IF;

  v_rate := coalesce(p_exchange_rate, 1);
  IF v_rate <= 0 THEN
    RAISE EXCEPTION 'The exchange rate must be greater than zero.' USING ERRCODE = '22023';
  END IF;

  -- Scope guard: a branch or department of another tenant must not be attached
  -- to this business's ledger.
  IF p_branch_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.branches br WHERE br.id = p_branch_id AND br.business_id = p_business_id)
  THEN
    RAISE EXCEPTION 'Branch % does not belong to this business.', p_branch_id USING ERRCODE = '22023';
  END IF;

  IF p_department_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = p_department_id AND d.business_id = p_business_id)
  THEN
    RAISE EXCEPTION 'Department % does not belong to this business.', p_department_id USING ERRCODE = '22023';
  END IF;

  -- ── Insert the entry ──────────────────────────────────────────────────────
  -- trg_aa_period_lock fires here: a closed period refuses the whole command.
  IF coalesce(v_source_id_type, 'text') = 'uuid' THEN
    INSERT INTO public.journal_entries (
      business_id, entry_number, entry_date, description, reference,
      source_type, source_id, currency, exchange_rate, branch_id, department_id,
      status, posting_key, created_by, posted_at, posted_by
    ) VALUES (
      p_business_id,
      coalesce(nullif(btrim(p_entry_number), ''), public.next_journal_entry_number(p_business_id)),
      p_entry_date,
      p_description,
      p_reference,
      coalesce(nullif(btrim(p_source_type), ''), 'manual'),
      v_source_uuid,
      v_currency,
      v_rate,
      p_branch_id,
      p_department_id,
      v_status,
      p_posting_key,
      v_user,
      CASE WHEN v_status = 'posted' THEN now() ELSE NULL END,
      CASE WHEN v_status = 'posted' THEN v_user ELSE NULL END
    )
    RETURNING id INTO v_entry_id;
  ELSE
    INSERT INTO public.journal_entries (
      business_id, entry_number, entry_date, description, reference,
      source_type, source_id, currency, exchange_rate, branch_id, department_id,
      status, posting_key, created_by, posted_at, posted_by
    ) VALUES (
      p_business_id,
      coalesce(nullif(btrim(p_entry_number), ''), public.next_journal_entry_number(p_business_id)),
      p_entry_date,
      p_description,
      p_reference,
      coalesce(nullif(btrim(p_source_type), ''), 'manual'),
      v_source_text,
      v_currency,
      v_rate,
      p_branch_id,
      p_department_id,
      v_status,
      p_posting_key,
      v_user,
      CASE WHEN v_status = 'posted' THEN now() ELSE NULL END,
      CASE WHEN v_status = 'posted' THEN v_user ELSE NULL END
    )
    RETURNING id INTO v_entry_id;
  END IF;

  -- ── Insert the lines ──────────────────────────────────────────────────────
  v_line_no := 0;
  FOR v_line IN SELECT * FROM jsonb_array_elements(v_norm) LOOP
    v_line_no := v_line_no + 1;
    INSERT INTO public.journal_lines (
      journal_entry_id, business_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate,
      tax_code, tax_amount, reconciled
    ) VALUES (
      v_entry_id,
      p_business_id,
      v_line_no,
      public._ledgr_assert_account((v_line->>'account_id')::uuid, p_business_id, 'journal'),
      v_line->>'description',
      (v_line->>'is_debit')::boolean,
      (v_line->>'amount')::numeric,
      (v_line->>'amount_base')::numeric,
      v_currency,
      v_rate,
      (v_line->>'tax_code')::public.tax_code,
      (v_line->>'tax_amount')::numeric,
      false
    );
  END LOOP;

  RETURN v_entry_id;
END;
$$;

COMMENT ON FUNCTION public.post_financial_journal(
  uuid, date, text, text, text, text, jsonb, text, numeric, uuid, uuid, text, text, text
) IS
  'SEC-01 command: the only client-reachable way to write a balanced journal entry. Enforces can_write_financial_data, >=2 lines, a balanced functional-currency total, tenant-owned accounts/currency/branch/department and the period lock; idempotent on posting_key. Typed for BOTH journal_entries.source_id shapes (text in the repository schema, uuid in production).';

REVOKE ALL ON FUNCTION public.post_financial_journal(uuid,date,text,text,text,text,jsonb,text,numeric,uuid,uuid,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_financial_journal(uuid,date,text,text,text,text,jsonb,text,numeric,uuid,uuid,text,text,text) TO authenticated, service_role;

-- Atomic healthcare visit finalization/payment with visit lock, role/branch gate,
-- and strict invoice-to-visit binding. Body copied from 20270121000000.
CREATE OR REPLACE FUNCTION public.finalize_and_pay_visit_invoice(
  p_business_id uuid,
  p_visit_id uuid,
  p_invoice_id uuid,
  p_payment jsonb,
  p_client_key uuid,
  p_mark_visit_completed boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fin jsonb;
  v_inv_visit_id uuid;
  v_visit_branch_id uuid;
  v_pay_payload jsonb;
  v_pay_res jsonb;
  v_inv_json jsonb;
  v_status text;
  v_amount_paid numeric;
  v_amount_due numeric;
  v_should_complete boolean;
BEGIN
  IF p_visit_id IS NULL THEN
    RAISE EXCEPTION 'Visit ID is required.' USING ERRCODE = '22023';
  END IF;

  -- Lock and authorize the target visit before finalizing or recording payment.
  SELECT pv.branch_id
    INTO v_visit_branch_id
    FROM public.patient_visits pv
   WHERE pv.id = p_visit_id
     AND pv.business_id = p_business_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Patient visit not found for this business.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'billing_station_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_visit_branch_id) THEN
    RAISE EXCEPTION 'Not authorised to finalize and pay this visit invoice.' USING ERRCODE = '42501';
  END IF;

  -- Finalize invoice & post AR GL atomically (the invoice RPC locks/authenticates it).
  v_fin := public.finalize_visit_invoice(p_business_id, p_invoice_id);

  -- An invoice must be explicitly linked to exactly this visit.
  v_inv_visit_id := nullif(v_fin->'invoice'->>'visit_id', '')::uuid;
  IF v_inv_visit_id IS NULL OR v_inv_visit_id <> p_visit_id THEN
    RAISE EXCEPTION 'Invoice % does not belong to visit %.', p_invoice_id, p_visit_id
      USING ERRCODE = '22023';
  END IF;

  -- 2. Record payment & settlement journal inside the same transaction.
  v_pay_payload := jsonb_build_object(
      'currency', coalesce(nullif(btrim(v_fin->'invoice'->>'currency'), ''), 'MWK'),
      'exchange_rate', coalesce(nullif((v_fin->'invoice'->>'exchange_rate')::numeric, 0), 1),
      'original_currency', coalesce(
        nullif(btrim(v_fin->'invoice'->>'original_currency'), ''),
        nullif(btrim(v_fin->'invoice'->>'currency'), ''),
        'MWK'
      ),
      'original_amount', (p_payment->>'amount')::numeric,
      'functional_currency', coalesce(
        nullif(btrim(v_fin->'invoice'->>'functional_currency'), ''),
        nullif(btrim(v_fin->'invoice'->>'currency'), ''),
        'MWK'
      ),
      'functional_amount', (p_payment->>'amount')::numeric
        * coalesce(nullif((v_fin->'invoice'->>'exchange_rate')::numeric, 0), 1),
      'payment_date', current_date::text,
      'rate_date', current_date::text,
      'rate_is_stale', false
    )
    || (coalesce(p_payment, '{}'::jsonb) - 'business_id' - 'invoice_id')
    || jsonb_build_object('business_id', p_business_id, 'invoice_id', p_invoice_id);
  v_pay_res := public.record_invoice_payment(v_pay_payload, p_client_key);

  v_inv_json := v_pay_res->'invoice';
  v_status := coalesce(v_inv_json->>'status', 'paid');
  v_amount_paid := coalesce((v_inv_json->>'amount_paid')::numeric, 0);
  v_amount_due := coalesce(
    (v_inv_json->>'amount_due')::numeric,
    greatest(0, coalesce((v_inv_json->>'total_amount')::numeric, 0) - v_amount_paid)
  );
  v_should_complete := coalesce(p_mark_visit_completed, true)
    AND (v_status = 'paid' OR v_amount_due <= 0.01);

  -- 3. Advance visit stage when settled.
  IF v_should_complete THEN
    UPDATE public.patient_visits
       SET stage = 'completed',
           completed_at = coalesce(completed_at, now()),
           updated_at = now()
     WHERE id = p_visit_id
       AND business_id = p_business_id;
  END IF;

  RETURN jsonb_build_object(
    'invoice_id', p_invoice_id,
    'status', v_status,
    'amount_paid', v_amount_paid,
    'amount_due', v_amount_due,
    'visit_completed', v_should_complete,
    'ar_journal_entry_id', v_fin->>'journal_entry_id',
    'payment_journal_entry_id', v_pay_res->>'journal_entry_id',
    'payment', v_pay_res->'payment',
    'invoice', v_inv_json,
    'idempotent', coalesce((v_pay_res->>'idempotent')::boolean, false)
  );
END;
$$;
COMMENT ON FUNCTION public.finalize_and_pay_visit_invoice(uuid, uuid, uuid, jsonb, uuid, boolean) IS
  'Healthcare invoice finalization/payment; locks and authorizes the visit, requires an exact invoice-visit link, then posts payment atomically.';
REVOKE ALL ON FUNCTION public.finalize_and_pay_visit_invoice(uuid, uuid, uuid, jsonb, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_and_pay_visit_invoice(uuid, uuid, uuid, jsonb, uuid, boolean) TO authenticated;

-- Healthcare-specific authorization gates for finance commands. Rows with no
-- patient_visits link retain their existing shared-ERP policy and behavior.
CREATE OR REPLACE FUNCTION public._hc_invoice_branch_write_allowed(
  p_business_id uuid,
  p_visit_id uuid,
  p_branch_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit_branch uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b
                  WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[]))) THEN
    RETURN true;
  END IF;
  -- Non-visit hybrid/service invoices retain legacy access for non-clinical
  -- staff, but a healthcare clinical member still needs their assigned branch.
  IF p_visit_id IS NULL THEN
    RETURN NOT EXISTS (
      SELECT 1 FROM public.business_users bu
       WHERE bu.business_id = p_business_id
         AND bu.user_id = auth.uid()
         AND bu.is_active IS TRUE
         AND bu.clinical_role IS NOT NULL
         AND bu.role::text NOT IN ('owner', 'admin')
         AND bu.clinical_role <> 'medical_director'
    ) OR public.can_access_healthcare_branch(p_business_id, p_branch_id);
  END IF;
  SELECT pv.branch_id INTO v_visit_branch
    FROM public.patient_visits pv
   WHERE pv.id = p_visit_id AND pv.business_id = p_business_id;
  IF NOT FOUND OR p_branch_id IS DISTINCT FROM v_visit_branch THEN
    RETURN false;
  END IF;
  RETURN public.can_access_healthcare_station(p_business_id, 'billing_station_write')
     AND public.can_access_healthcare_branch(p_business_id, v_visit_branch);
END;
$function$;

CREATE OR REPLACE FUNCTION public._hc_invoice_branch_read_allowed(
  p_business_id uuid,
  p_visit_id uuid,
  p_branch_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit_branch uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.businesses b
                  WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[]))) THEN
    RETURN true;
  END IF;
  IF p_visit_id IS NULL THEN RETURN true; END IF;
  SELECT pv.branch_id INTO v_visit_branch
    FROM public.patient_visits pv
   WHERE pv.id = p_visit_id AND pv.business_id = p_business_id;
  RETURN FOUND AND p_branch_id IS NOT DISTINCT FROM v_visit_branch
    AND public.can_access_healthcare_branch(p_business_id, v_visit_branch);
END;
$function$;

CREATE OR REPLACE FUNCTION public._hc_invoice_id_read_allowed(p_invoice_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT public._hc_invoice_branch_read_allowed(i.business_id, i.visit_id, i.branch_id)
    FROM public.invoices i WHERE i.id = p_invoice_id
$function$;

CREATE OR REPLACE FUNCTION public._hc_invoice_id_write_allowed(p_invoice_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT public._hc_invoice_branch_write_allowed(i.business_id, i.visit_id, i.branch_id)
    FROM public.invoices i WHERE i.id = p_invoice_id
$function$;
REVOKE ALL ON FUNCTION public._hc_invoice_branch_write_allowed(uuid,uuid,uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._hc_invoice_branch_read_allowed(uuid,uuid,uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._hc_invoice_id_write_allowed(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._hc_invoice_id_read_allowed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._hc_invoice_branch_write_allowed(uuid,uuid,uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._hc_invoice_branch_read_allowed(uuid,uuid,uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._hc_invoice_id_write_allowed(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._hc_invoice_id_read_allowed(uuid) TO authenticated, service_role;

-- Explicit complete definitions replacing prior source-text rewrites.
CREATE OR REPLACE FUNCTION public.settle_insurance_claim(
  p_business_id uuid,
  p_claim_id uuid,
  p_settled_amount numeric,
  p_remittance_reference text,
  p_disallowance_reason text DEFAULT NULL,
  p_receivable_account_id uuid DEFAULT NULL,
  p_deposit_account_id uuid DEFAULT NULL,
  p_write_off_account_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_claim public.insurance_claims%rowtype;
  v_provider public.insurance_providers%rowtype;
  v_settled numeric;
  v_claim_amt numeric;
  v_disallowance numeric;
  v_receivable_id uuid;
  v_deposit_id uuid;
  v_write_off_id uuid;
  v_currency text;
  v_lines jsonb := '[]'::jsonb;
  v_journal_id uuid;
  v_invoice_id uuid;
  v_inv public.invoices%rowtype;
  v_inv_paid_delta numeric;
  v_new_paid numeric;
  v_new_due numeric;
  v_new_inv_status public.invoice_status;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Authentication required to settle an insurance claim.' USING ERRCODE = '42501';
  END IF;

  IF p_business_id IS NULL OR p_claim_id IS NULL THEN
    RAISE EXCEPTION 'Business and claim ids are required.' USING ERRCODE = '22023';
  END IF;

  IF NOT public.can_access_healthcare_station(p_business_id, 'billing_station_write') THEN
    RAISE EXCEPTION 'Not authorised to settle insurance claims for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_claim
    FROM public.insurance_claims
   WHERE id = p_claim_id
     AND business_id = p_business_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Claim not found.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_claim.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to settle a claim outside your healthcare branch.' USING ERRCODE = '42501';
  END IF;

  IF v_claim.status = 'settled' THEN
    RAISE EXCEPTION 'This claim has already been settled.' USING ERRCODE = '22023';
  END IF;

  v_claim_amt := round(COALESCE(v_claim.insurer_claim_amount, 0), 2);
  v_settled := round(COALESCE(p_settled_amount, 0), 2);

  IF v_settled < 0 THEN
    RAISE EXCEPTION 'A settlement cannot be negative.' USING ERRCODE = '22023';
  END IF;

  IF v_settled > v_claim_amt THEN
    RAISE EXCEPTION 'The settled amount cannot exceed the insurer claim.' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(p_remittance_reference, '')), '') IS NULL THEN
    RAISE EXCEPTION 'A remittance reference is required.' USING ERRCODE = '22023';
  END IF;

  v_disallowance := round(v_claim_amt - v_settled, 2);

  SELECT *
    INTO v_provider
    FROM public.insurance_providers
   WHERE id = v_claim.provider_id
     AND business_id = p_business_id;

  v_receivable_id := COALESCE(p_receivable_account_id, v_provider.receivable_account_id);
  v_deposit_id := COALESCE(p_deposit_account_id, v_provider.settlement_account_id);
  v_write_off_id := COALESCE(p_write_off_account_id, v_provider.write_off_account_id);

  IF v_receivable_id IS NOT NULL AND v_deposit_id IS NOT NULL THEN
    IF v_disallowance > 0 AND v_write_off_id IS NULL THEN
      RAISE EXCEPTION 'Select a write-off account for the disallowed amount.' USING ERRCODE = '22023';
    END IF;

    IF v_settled > 0 THEN
      v_lines := v_lines || jsonb_build_object(
        'account_id', v_deposit_id,
        'is_debit', true,
        'amount', v_settled,
        'amount_base', v_settled,
        'description', 'Insurance remittance ' || v_claim.claim_number
      );
    END IF;

    IF v_disallowance > 0 THEN
      v_lines := v_lines || jsonb_build_object(
        'account_id', v_write_off_id,
        'is_debit', true,
        'amount', v_disallowance,
        'amount_base', v_disallowance,
        'description', 'Claim disallowance ' || v_claim.claim_number
      );
    END IF;

    IF v_claim_amt > 0 THEN
      v_lines := v_lines || jsonb_build_object(
        'account_id', v_receivable_id,
        'is_debit', false,
        'amount', v_claim_amt,
        'amount_base', v_claim_amt,
        'description', 'Clear insurance receivable ' || v_claim.claim_number
      );
    END IF;

    IF jsonb_array_length(v_lines) >= 2 THEN
      SELECT COALESCE(NULLIF(b.base_currency, ''), 'MWK')
        INTO v_currency
        FROM public.businesses AS b
       WHERE b.id = p_business_id;

      v_journal_id := public._ledgr_post_entry_keyed(
        p_business_id,
        'insurance-claim-settlement:' || p_claim_id::text,
        current_date,
        'Insurance claim settlement ' || v_claim.claim_number,
        'insurance_claim',
        p_claim_id::text,
        COALESCE(v_currency, 'MWK'),
        1,
        NULL,
        NULL,
        v_lines
      );
    END IF;
  END IF;

  v_invoice_id := v_claim.invoice_id;
  IF v_invoice_id IS NULL AND v_claim.visit_id IS NOT NULL THEN
    SELECT pv.invoice_id
      INTO v_invoice_id
      FROM public.patient_visits AS pv
     WHERE pv.id = v_claim.visit_id
       AND pv.business_id = p_business_id;
  END IF;

  UPDATE public.insurance_claims
     SET invoice_id = COALESCE(invoice_id, v_invoice_id),
         settled_amount = v_settled,
         approved_amount = v_settled,
         disallowance_amount = GREATEST(0, v_disallowance),
         remittance_reference = btrim(p_remittance_reference),
         rejection_reason = CASE WHEN v_disallowance > 0 THEN p_disallowance_reason ELSE NULL END,
         status = 'settled',
         settlement_date = current_date,
         settlement_journal_entry_id = COALESCE(v_journal_id, settlement_journal_entry_id),
         updated_at = now()
   WHERE id = p_claim_id
     AND business_id = p_business_id;

  IF v_invoice_id IS NOT NULL THEN
    SELECT *
      INTO v_inv
      FROM public.invoices
     WHERE id = v_invoice_id
       AND business_id = p_business_id
       AND deleted_at IS NULL
     FOR UPDATE;

    IF FOUND AND v_inv.status::text NOT IN ('void', 'credit_note') THEN
      v_inv_paid_delta := round(v_settled + GREATEST(0, v_disallowance), 2);
      v_new_paid := LEAST(
        round(COALESCE(v_inv.total_amount, 0), 2),
        round(COALESCE(v_inv.amount_paid, 0) + v_inv_paid_delta, 2)
      );
      v_new_due := GREATEST(0, round(COALESCE(v_inv.total_amount, 0) - v_new_paid, 2));
      v_new_inv_status := CASE
        WHEN v_new_due <= 0 AND round(COALESCE(v_inv.total_amount, 0), 2) > 0 THEN 'paid'::public.invoice_status
        WHEN v_new_paid > 0 THEN 'partially_paid'::public.invoice_status
        ELSE v_inv.status
      END;

      UPDATE public.invoices
         SET amount_paid = v_new_paid,
             amount_due = v_new_due,
             status = v_new_inv_status,
             updated_at = now()
       WHERE id = v_invoice_id
         AND business_id = p_business_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'claim_id', p_claim_id,
    'invoice_id', v_invoice_id,
    'status', 'settled',
    'settled_amount', v_settled,
    'disallowance_amount', GREATEST(0, v_disallowance),
    'settlement_journal_entry_id', v_journal_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_visit_invoice(
  p_business_id uuid,
  p_invoice_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_inv public.invoices%ROWTYPE;
  v_posting_key text;
  v_entry_id uuid;
  v_debtors uuid;
  v_revenue uuid;
  v_discount_acc uuid;
  v_vat_payable uuid;
  v_rate numeric;
  v_currency text;
  v_doc_label text;
  v_is_credit_note boolean;
  v_total numeric;
  v_total_base numeric;
  v_subtotal numeric;
  v_subtotal_base numeric;
  v_discount numeric;
  v_discount_base numeric;
  v_gross_subtotal numeric;
  v_gross_base numeric;
  v_vat numeric;
  v_vat_base numeric;
  v_has_line_depts boolean := false;
  v_line_sum numeric := 0;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_line_no integer := 0;
  v_debits numeric := 0;
  v_credits numeric := 0;
  v_grp record;
  v_source_id_type text;
  v_source_uuid uuid;
  v_source_text text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required to finalize an invoice.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_invoice_id IS NULL THEN
    RAISE EXCEPTION 'Business and invoice IDs are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_inv
    FROM public.invoices
   WHERE id = p_invoice_id
     AND business_id = p_business_id
     AND deleted_at IS NULL
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or you lack permission to finalize it.' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    public.can_access_healthcare_station(v_inv.business_id, 'billing_write')
    AND public.can_write_sales_data(v_inv.business_id)
    AND public.can_access_branch(v_inv.business_id, v_inv.branch_id)
    AND public.can_write_business_data(v_inv.business_id)
    AND public._hc_invoice_branch_write_allowed(v_inv.business_id, v_inv.visit_id, v_inv.branch_id)
  ) THEN
    RAISE EXCEPTION 'Not authorised to finalize healthcare invoices for this business.'
      USING ERRCODE = '42501';
  END IF;

  IF v_inv.status::text IN ('void', 'credit_note') THEN
    RAISE EXCEPTION 'Cannot finalize a % invoice.', v_inv.status USING ERRCODE = '23514';
  END IF;

  v_posting_key := 'invoice:' || v_inv.id::text || ':sale';

  IF v_inv.status::text <> 'draft' THEN
    SELECT je.id INTO v_entry_id
      FROM public.journal_entries je
     WHERE je.business_id = v_inv.business_id
       AND je.posting_key = v_posting_key
     LIMIT 1;

    RETURN jsonb_build_object(
      'invoice', to_jsonb(v_inv),
      'journal_entry_id', coalesce(v_entry_id, v_inv.journal_entry_id),
      'idempotent', true
    );
  END IF;

  -- Check if an AR receivable entry was already posted under the deterministic key.
  SELECT je.id INTO v_entry_id
    FROM public.journal_entries je
   WHERE je.business_id = v_inv.business_id
     AND je.posting_key = v_posting_key
   LIMIT 1;

  IF v_entry_id IS NULL THEN
    v_debtors := public._ledgr_account_by_code(v_inv.business_id, '1131');
    IF v_inv.revenue_account_id IS NOT NULL THEN
      v_revenue := public._ledgr_assert_account(v_inv.revenue_account_id, v_inv.business_id, 'invoice revenue');
    ELSE
      v_revenue := public._ledgr_account_by_code(v_inv.business_id, '4112');
    END IF;

    v_is_credit_note := coalesce(v_inv.invoice_type, 'invoice') = 'credit_note';
    v_doc_label := CASE WHEN v_is_credit_note THEN 'Credit note ' ELSE 'Invoice ' END || v_inv.invoice_number;
    v_currency := coalesce(nullif(btrim(v_inv.original_currency), ''), nullif(btrim(v_inv.currency), ''), 'MWK');
    v_rate := coalesce(nullif(v_inv.exchange_rate, 0), 1);

    v_total := abs(coalesce(v_inv.total_amount, 0));
    v_total_base := abs(coalesce(v_inv.functional_amount, v_total * v_rate));
    v_subtotal := abs(coalesce(v_inv.subtotal, v_total));
    v_subtotal_base := round((v_subtotal * v_rate)::numeric, 2);
    v_discount := abs(coalesce(v_inv.discount_amount, 0));
    v_discount_base := round((v_discount * v_rate)::numeric, 2);
    v_gross_subtotal := v_subtotal + v_discount;
    v_gross_base := round((v_gross_subtotal * v_rate)::numeric, 2);
    v_vat := abs(coalesce(v_inv.vat_amount, 0));
    v_vat_base := round((v_vat * v_rate)::numeric, 2);

    -- Check for line-level department attribution when there is no header discount.
    IF v_discount <= 0.005 THEN
      SELECT
        exists (
          SELECT 1
            FROM public.invoice_lines il
           WHERE il.invoice_id = v_inv.id
             AND il.department_id IS NOT NULL
        ),
        coalesce(
          sum(abs(coalesce(il.line_subtotal, il.line_total - coalesce(il.tax_amount, 0)))),
          0
        )
        INTO v_has_line_depts, v_line_sum
        FROM public.invoice_lines il
       WHERE il.invoice_id = v_inv.id;
    END IF;

    v_lines := jsonb_build_array(
      jsonb_build_object(
        'account_id', v_debtors,
        'description', v_doc_label || ' — receivable',
        'is_debit', NOT v_is_credit_note,
        'amount', v_total,
        'amount_base', v_total_base,
        'tax_code', 'none',
        'tax_amount', 0,
        'branch_id', v_inv.branch_id,
        'department_id', v_inv.department_id
      )
    );

    IF v_has_line_depts AND abs(v_line_sum - v_subtotal) <= 0.02 THEN
      FOR v_grp IN
        SELECT
          coalesce(il.account_id, v_revenue) AS account_id,
          coalesce(il.department_id, v_inv.department_id) AS department_id,
          round(
            sum(abs(coalesce(il.line_subtotal, il.line_total - coalesce(il.tax_amount, 0))))::numeric,
            2
          ) AS amt,
          min(il.description) AS first_desc
          FROM public.invoice_lines il
         WHERE il.invoice_id = v_inv.id
         GROUP BY 1, 2
         ORDER BY 1, 2
      LOOP
        IF coalesce(v_grp.amt, 0) <= 0.005 THEN
          CONTINUE;
        END IF;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'account_id', public._ledgr_assert_account(v_grp.account_id, v_inv.business_id, 'invoice line revenue'),
            'description', v_doc_label || ' — ' || coalesce(nullif(btrim(v_grp.first_desc), ''), 'revenue'),
            'is_debit', v_is_credit_note,
            'amount', v_grp.amt,
            'amount_base', round((v_grp.amt * v_rate)::numeric, 2),
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_grp.department_id
          )
        );
      END LOOP;
    ELSIF v_discount > 0.005 THEN
      BEGIN
        v_discount_acc := public._ledgr_account_by_code(v_inv.business_id, '4130');
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'account_id', v_revenue,
            'description', v_doc_label || ' — revenue (gross)',
            'is_debit', v_is_credit_note,
            'amount', v_gross_subtotal,
            'amount_base', v_gross_base,
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_inv.department_id
          ),
          jsonb_build_object(
            'account_id', v_discount_acc,
            'description', v_doc_label || ' — discount allowed',
            'is_debit', NOT v_is_credit_note,
            'amount', v_discount,
            'amount_base', v_discount_base,
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_inv.department_id
          )
        );
      EXCEPTION WHEN OTHERS THEN
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'account_id', v_revenue,
            'description', v_doc_label || ' — revenue',
            'is_debit', v_is_credit_note,
            'amount', v_subtotal,
            'amount_base', v_subtotal_base,
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_inv.department_id
          )
        );
      END;
    ELSE
      v_lines := v_lines || jsonb_build_array(
        jsonb_build_object(
          'account_id', v_revenue,
          'description', v_doc_label || ' — revenue',
          'is_debit', v_is_credit_note,
          'amount', v_subtotal,
          'amount_base', v_subtotal_base,
          'tax_code', 'none',
          'tax_amount', 0,
          'branch_id', v_inv.branch_id,
          'department_id', v_inv.department_id
        )
      );
    END IF;

    IF v_vat > 0.005 THEN
      v_vat_payable := public._ledgr_account_by_code(v_inv.business_id, '2121');
      v_lines := v_lines || jsonb_build_array(
        jsonb_build_object(
          'account_id', v_vat_payable,
          'description', v_doc_label || ' — VAT',
          'is_debit', v_is_credit_note,
          'amount', v_vat,
          'amount_base', v_vat_base,
          'tax_code', 'vat_standard',
          'tax_amount', v_vat_base,
          'branch_id', v_inv.branch_id,
          'department_id', v_inv.department_id
        )
      );
    END IF;

    IF jsonb_array_length(v_lines) < 2 THEN
      RAISE EXCEPTION 'Invoice % has no balanced journal lines to post.', v_inv.invoice_number
        USING ERRCODE = '22023';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
      IF (v_line->>'is_debit')::boolean THEN
        v_debits := v_debits + (v_line->>'amount_base')::numeric;
      ELSE
        v_credits := v_credits + (v_line->>'amount_base')::numeric;
      END IF;
    END LOOP;

    IF abs(v_debits - v_credits) > 0.01 OR v_debits <= 0 THEN
      RAISE EXCEPTION 'Unbalanced AR journal entry for invoice %: debits % != credits %.',
        v_inv.invoice_number, round(v_debits, 2), round(v_credits, 2)
        USING ERRCODE = 'P0001';
    END IF;

    SELECT c.data_type INTO v_source_id_type
      FROM information_schema.columns c
     WHERE c.table_schema = 'public'
       AND c.table_name = 'journal_entries'
       AND c.column_name = 'source_id';

    v_source_uuid := v_inv.id;
    v_source_text := v_inv.id::text;

    -- trg_aa_period_lock fires here: a closed period refuses the whole command.
    IF coalesce(v_source_id_type, 'text') = 'uuid' THEN
      INSERT INTO public.journal_entries (
        business_id, entry_number, entry_date, description,
        source_type, source_id, currency, exchange_rate, branch_id, department_id,
        status, posting_key, created_by, posted_at, posted_by
      ) VALUES (
        v_inv.business_id,
        public.next_journal_entry_number(v_inv.business_id),
        coalesce(v_inv.issue_date, current_date),
        v_doc_label,
        'invoice',
        v_source_uuid,
        v_currency,
        v_rate,
        v_inv.branch_id,
        v_inv.department_id,
        'posted',
        v_posting_key,
        v_user,
        now(),
        v_user
      )
      RETURNING id INTO v_entry_id;
    ELSE
      INSERT INTO public.journal_entries (
        business_id, entry_number, entry_date, description,
        source_type, source_id, currency, exchange_rate, branch_id, department_id,
        status, posting_key, created_by, posted_at, posted_by
      ) VALUES (
        v_inv.business_id,
        public.next_journal_entry_number(v_inv.business_id),
        coalesce(v_inv.issue_date, current_date),
        v_doc_label,
        'invoice',
        v_source_text,
        v_currency,
        v_rate,
        v_inv.branch_id,
        v_inv.department_id,
        'posted',
        v_posting_key,
        v_user,
        now(),
        v_user
      )
      RETURNING id INTO v_entry_id;
    END IF;

    v_line_no := 0;
    FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
      v_line_no := v_line_no + 1;
      INSERT INTO public.journal_lines (
        journal_entry_id, business_id, line_number, account_id, description,
        is_debit, amount, amount_base, currency, exchange_rate,
        tax_code, tax_amount, reconciled, branch_id, department_id
      ) VALUES (
        v_entry_id,
        v_inv.business_id,
        v_line_no,
        public._ledgr_assert_account((v_line->>'account_id')::uuid, v_inv.business_id, 'journal'),
        v_line->>'description',
        (v_line->>'is_debit')::boolean,
        (v_line->>'amount')::numeric,
        (v_line->>'amount_base')::numeric,
        v_currency,
        v_rate,
        coalesce(nullif(v_line->>'tax_code', ''), 'none')::public.tax_code,
        coalesce((v_line->>'tax_amount')::numeric, 0),
        false,
        nullif(v_line->>'branch_id', '')::uuid,
        nullif(v_line->>'department_id', '')::uuid
      );
    END LOOP;
  END IF;

  UPDATE public.invoices
     SET status = 'sent',
         journal_entry_id = coalesce(journal_entry_id, v_entry_id),
         updated_at = now()
   WHERE id = v_inv.id
   RETURNING * INTO v_inv;

  RETURN jsonb_build_object(
    'invoice', to_jsonb(v_inv),
    'journal_entry_id', v_entry_id,
    'idempotent', false
  );
END;
$$;

create or replace function public.record_invoice_payment(p_payment jsonb, p_client_key uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_allowed constant text[] := array[
    'amount','bank_account_id','currency','exchange_rate','exchange_rate_used',
    'functional_amount','functional_currency','notes','original_amount',
    'original_currency','payment_date','payment_method','rate_date',
    'rate_is_stale','reference'];
  v_invoice_id uuid;
  v_inv public.invoices%rowtype;
  v_pay public.invoice_payments%rowtype;
  v_amount numeric;
  v_cols text;
  v_vals text;
  v_next public.invoices.status%type;
  v_paid numeric;
  v_currency text;
  v_original numeric;
  v_rate numeric;
  v_booked numeric;
  v_cash_base numeric;
  v_clear_base numeric;
  v_fx numeric;
  v_cash uuid;
  v_debtors uuid;
  v_lines jsonb;
  v_entry uuid;
  v_idempotent boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Authentication required to record a payment.' using errcode = '42501';
  end if;
  if p_payment is null or jsonb_typeof(p_payment) <> 'object' then
    raise exception 'Malformed payment payload.' using errcode = '22023';
  end if;
  if p_client_key is null then
    raise exception 'A client key is required so a retried payment cannot be recorded twice.' using errcode = '22023';
  end if;
  begin
    v_invoice_id := (p_payment->>'invoice_id')::uuid;
  exception when others then
    raise exception 'Malformed invoice id.' using errcode = '22023';
  end;

  -- 2. Lock the invoice (serialises concurrent payments on it).
  select * into v_inv from public.invoices where id = v_invoice_id and deleted_at is null for update;
  if not found then
    raise exception 'Invoice not found or you lack permission to record a payment on it.' using errcode = '42501';
  end if;

  -- 3. Authorisation — intersection of the old flow's RLS + RPC checks.
  if (p_payment ? 'business_id') and (p_payment->>'business_id') is distinct from v_inv.business_id::text then
    raise exception 'Invoice not found or you lack permission to record a payment on it.' using errcode = '42501';
  end if;
  if not (public.can_write_sales_data(v_inv.business_id)
          and public.can_access_branch(v_inv.business_id, v_inv.branch_id)
          and public.can_write_business_data(v_inv.business_id)
          and public._hc_invoice_branch_write_allowed(v_inv.business_id, v_inv.visit_id, v_inv.branch_id)) then
    raise exception 'Invoice not found or you lack permission to record a payment on it.' using errcode = '42501';
  end if;

  -- 4. Replay: return the committed payment unchanged.
  select * into v_pay from public.invoice_payments
   where business_id = v_inv.business_id and client_key = p_client_key;
  if found then
    if v_pay.invoice_id <> v_inv.id then
      raise exception 'clientKey payload mismatch: this client key was already used for a different invoice.' using errcode = '22023';
    end if;
    v_idempotent := true;
  else
    -- 5. Validate.
    begin
      v_amount := (p_payment->>'amount')::numeric;
    exception when others then
      v_amount := null;
    end;
    if v_amount is null or v_amount <= 0 then
      raise exception 'Enter a valid payment amount.' using errcode = '23514';
    end if;
    if v_inv.status::text in ('void', 'credit_note') then
      raise exception 'Cannot record a payment against a % invoice.', v_inv.status using errcode = '23514';
    end if;
    if v_amount > (coalesce(v_inv.total_amount, 0) - coalesce(v_inv.amount_paid, 0)) + 0.01 then
      raise exception 'Payment of % exceeds the outstanding balance of % on invoice %.',
        round(v_amount, 2), round(coalesce(v_inv.total_amount, 0) - coalesce(v_inv.amount_paid, 0), 2), v_inv.invoice_number
        using errcode = '23514';
    end if;

    -- 6. Insert — only known client-settable columns; the rest server-set.
    select coalesce(string_agg(format('%I', k), ',' order by k), ''),
           coalesce(string_agg(format('r.%I', k), ',' order by k), '')
      into v_cols, v_vals
      from jsonb_object_keys(p_payment) k
     where k = any (v_allowed);
    begin
      execute format(
        'insert into public.invoice_payments (business_id, invoice_id, client_key, created_by%s) '
        'select $1, $2, $3, $4%s from jsonb_populate_record(null::public.invoice_payments, $5) r returning *',
        case when v_cols = '' then '' else ',' || v_cols end,
        case when v_vals = '' then '' else ',' || v_vals end)
      into v_pay
      using v_inv.business_id, v_inv.id, p_client_key, auth.uid(), p_payment;
    exception when unique_violation then
      -- Concurrent first attempt with the same key committed first.
      select * into v_pay from public.invoice_payments
       where business_id = v_inv.business_id and client_key = p_client_key;
      if not found then raise; end if;
      if v_pay.invoice_id <> v_inv.id then
        raise exception 'clientKey payload mismatch: this client key was already used for a different invoice.' using errcode = '22023';
      end if;
      v_idempotent := true;
    end;
  end if;

  if not v_idempotent then
    -- 7. amount_paid + status (paymentStatusFromAmounts).
    v_paid := coalesce(v_inv.amount_paid, 0) + v_pay.amount;
    v_next := case
      when v_paid <= 0 then 'sent'
      when v_paid >= coalesce(v_inv.total_amount, 0) then 'paid'
      else 'partially_paid' end;
    update public.invoices
       set amount_paid = v_paid,
           status = case when status::text in ('void', 'credit_note') then status else v_next end
     where id = v_inv.id
     returning * into v_inv;

    -- 8. Settlement journal (same posting key as the client path).
    v_currency   := coalesce(v_pay.original_currency, v_pay.currency);
    v_original   := coalesce(v_pay.original_amount, v_pay.amount);
    v_rate       := coalesce(nullif(v_pay.exchange_rate, 0), 1);
    v_booked     := coalesce(nullif(v_inv.exchange_rate, 0), v_rate);
    v_cash_base  := coalesce(v_pay.functional_amount, v_pay.amount);
    v_clear_base := v_original * v_booked;
    v_fx         := v_cash_base - v_clear_base;   -- receivable: + gain, − loss
    v_cash       := public._ledgr_resolve_settlement_account(v_inv.business_id, to_jsonb(v_pay));
    v_debtors    := public._ledgr_account_by_code(v_inv.business_id, '1131');

    v_lines := jsonb_build_array(
      jsonb_build_object('account_id', v_cash, 'is_debit', true,
        'description', 'Cash received — Invoice ' || v_inv.invoice_number,
        'amount', v_original, 'amount_base', v_cash_base),
      jsonb_build_object('account_id', v_debtors, 'is_debit', false,
        'description', 'Settle debtor — Invoice ' || v_inv.invoice_number,
        'amount', v_original, 'amount_base', v_clear_base));
    if abs(v_fx) >= 0.005 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account_id', public._ledgr_account_by_code(v_inv.business_id, case when v_fx > 0 then '4230' else '7300' end),
        'is_debit', v_fx < 0,
        'description', 'Invoice ' || v_inv.invoice_number || ' — realised FX ' || case when v_fx > 0 then 'gain' else 'loss' end,
        'amount', abs(v_fx) / v_rate, 'amount_base', abs(v_fx)));
    end if;

    v_entry := public._ledgr_post_entry_keyed(
      v_inv.business_id,
      'invoice:' || v_inv.id::text || ':settlement:' || v_pay.id::text,
      coalesce(v_pay.payment_date, current_date),
      'Receipt for Invoice ' || v_inv.invoice_number,
      'invoice', v_inv.id::text, v_currency, v_rate,
      v_inv.branch_id, v_inv.department_id, v_lines);

    -- 9. Links.
    update public.invoice_payments set journal_entry_id = v_entry where id = v_pay.id returning * into v_pay;
    if v_inv.journal_entry_id is null then
      update public.invoices set journal_entry_id = v_entry where id = v_inv.id returning * into v_inv;
    end if;
  else
    select id into v_entry from public.journal_entries
     where business_id = v_inv.business_id
       and posting_key = 'invoice:' || v_inv.id::text || ':settlement:' || v_pay.id::text;
  end if;

  return jsonb_build_object(
    'payment', to_jsonb(v_pay),
    'invoice', to_jsonb(v_inv),
    'journal_entry_id', v_entry,
    'idempotent', v_idempotent);
end;
$$;

-- Existing function ACLs are preserved by CREATE OR REPLACE FUNCTION.

-- Add a branch-aware predicate to existing shared invoice write policies without
-- replacing their role grants. For all non-visit invoices the helper returns
-- TRUE, preserving non-healthcare ERP behavior.
DO $policies$
DECLARE
  r record;
  v_using text;
  v_check text;
  v_expr text;
  v_target text;
BEGIN
  FOR r IN
    SELECT c.relname AS table_name, p.polname, p.polcmd,
           pg_get_expr(p.polqual, p.polrelid) AS using_expr,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname IN ('invoices', 'invoice_lines', 'invoice_payments')
       AND p.polname IN (
         'invoices_financial_or_sales_insert','invoices_financial_or_sales_update',
         'invoice_lines_financial_or_sales_insert','invoice_lines_financial_or_sales_update',
         'invoice_payments_financial_or_sales_insert','invoice_payments_financial_or_sales_update',
         'invoices_financial_or_sales_read','invoice_lines_financial_or_sales_read',
         'invoice_payments_financial_or_sales_read'
       )
  LOOP
    IF right(r.polname, 5) = '_read' THEN
      IF r.table_name = 'invoices' THEN
        v_expr := 'public._hc_invoice_branch_read_allowed(business_id, visit_id, branch_id)';
      ELSE
        v_expr := 'public._hc_invoice_id_read_allowed(invoice_id)';
      END IF;
    ELSIF r.table_name = 'invoices' THEN
      v_expr := 'public._hc_invoice_branch_write_allowed(business_id, visit_id, branch_id)';
    ELSE
      v_expr := 'public._hc_invoice_id_write_allowed(invoice_id)';
    END IF;
    v_using := CASE WHEN r.using_expr IS NULL THEN NULL ELSE '(' || r.using_expr || ') AND ' || v_expr END;
    v_check := CASE WHEN r.check_expr IS NULL THEN NULL ELSE '(' || r.check_expr || ') AND ' || v_expr END;
    IF v_using IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', r.polname, r.table_name, v_using);
    END IF;
    IF v_check IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON public.%I WITH CHECK (%s)', r.polname, r.table_name, v_check);
    END IF;
  END LOOP;
END;
$policies$;

NOTIFY pgrst, 'reload schema';
