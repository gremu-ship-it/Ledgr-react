-- Restore live financial-journal line dimensions while retaining Phase 1 healthcare branch guards.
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
  v_line_branch_id uuid;
  v_line_department_id uuid;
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

  -- Healthcare clinical memberships are confined to their assigned branch;
  -- a NULL membership branch fails closed. ERP and non-clinical callers retain
  -- the existing cross-branch financial permissions.
  IF EXISTS (
    SELECT 1 FROM public.businesses b
    JOIN public.business_users bu ON bu.business_id = b.id
    WHERE b.id = p_business_id
      AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[]))
      AND bu.user_id = v_user AND bu.is_active IS TRUE
      AND bu.clinical_role IS NOT NULL
      AND bu.role::text NOT IN ('owner', 'admin')
      AND bu.clinical_role <> 'medical_director'
      AND NOT EXISTS (SELECT 1 FROM public.user_profiles up WHERE up.id=v_user AND up.is_platform_admin IS TRUE)
  ) AND NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'Not authorised to post a healthcare journal outside your assigned branch.' USING ERRCODE='42501';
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
    v_line_branch_id := nullif(v_line->>'branch_id', '')::uuid;
    v_line_department_id := nullif(v_line->>'department_id', '')::uuid;

    IF v_line_branch_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.businesses b
      JOIN public.business_users bu ON bu.business_id=b.id
      WHERE b.id=p_business_id
        AND 'HEALTHCARE'=ANY(COALESCE(b.operating_models,ARRAY[]::text[]))
        AND bu.user_id=v_user AND bu.is_active IS TRUE
        AND bu.clinical_role IS NOT NULL
        AND bu.role::text NOT IN ('owner','admin')
        AND bu.clinical_role <> 'medical_director'
        AND NOT EXISTS (SELECT 1 FROM public.user_profiles up WHERE up.id=v_user AND up.is_platform_admin IS TRUE)
    ) AND NOT public.can_access_healthcare_branch(p_business_id, v_line_branch_id) THEN
      RAISE EXCEPTION 'Not authorised to post a healthcare journal line outside your assigned branch.' USING ERRCODE='42501';
    END IF;

    -- A line may carry its own branch/department (payroll earns one per
    -- employee). Never accept a dimension from another tenant.
    IF v_line_branch_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.branches br WHERE br.id = v_line_branch_id AND br.business_id = p_business_id)
    THEN
      RAISE EXCEPTION 'Journal line % names a branch outside this business.', v_line_no + 1
        USING ERRCODE = '22023';
    END IF;
    IF v_line_department_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = v_line_department_id AND d.business_id = p_business_id)
    THEN
      RAISE EXCEPTION 'Journal line % names a department outside this business.', v_line_no + 1
        USING ERRCODE = '22023';
    END IF;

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
      'tax_amount', coalesce(nullif(v_line->>'tax_amount', '')::numeric, 0),
      'branch_id', v_line_branch_id,
      'department_id', v_line_department_id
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
      tax_code, tax_amount, reconciled, branch_id, department_id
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
      false,
      (v_line->>'branch_id')::uuid,
      (v_line->>'department_id')::uuid
    );
  END LOOP;

  RETURN v_entry_id;
END;
$$;

REVOKE ALL ON FUNCTION public.post_financial_journal(
  uuid, date, text, text, text, text, jsonb, text, numeric, uuid, uuid, text, text, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_financial_journal(
  uuid, date, text, text, text, text, jsonb, text, numeric, uuid, uuid, text, text, text
) TO authenticated, service_role;
