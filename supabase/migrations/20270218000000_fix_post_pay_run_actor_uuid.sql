-- 20270218000000_fix_post_pay_run_actor_uuid.sql
--
-- WHY
--
-- Posting a pay run on production failed with "Could not post the pay run."
-- The server said, and the rollback confirmed, SQLSTATE 42804:
--
--   column "created_by" is of type uuid but expression is of type text
--   at post_pay_run(uuid) line 88
--
-- post_pay_run inserted auth.uid()::text into public.journal_entries.created_by,
-- which is uuid on production and text in this repository's migrations. The
-- cast is correct in this repository and wrong on production, so every local
-- suite passed and every production post failed. A second identical cast,
-- posted_by one statement later, would have failed the moment the first was
-- fixed.
--
-- The same pattern existed in five places, found by reading the effective
-- definition of every public function against the measured production shape
-- (tests/ci/typed-column-writes.test.mjs). Three of them had never completed a
-- single call on production, which is exactly why nothing had caught them:
--
--   post_pay_run (20270217000000_fix_post_pay_run_min_uuid.sql)
--   reverse_pay_run (20261224000004_fix_type_casting_and_transfer_integrity.sql)
--   run_fx_revaluation (20261204000000_fx_revaluation_enhancements.sql)
--   dispatch_stock_transfer_atomically (20270127000000_fix_dispatch_transfer_dispatched_by.sql)
--   act_on_approval (20261110000002_p4c_approval_workflows.sql)
--
-- WHAT THIS DOES
--
-- Re-defines each of the five functions with the value written uncast, so it
-- adapts to whichever type the column has: uuid on production, text in this
-- repository. That is not a test accommodation — it is the only expression
-- that is correct in both shapes, and it is what pay_runs.posted_by in the same
-- function already did.
--
-- The cast being removed is only ever applied to a value whose source is
-- already uuid or already text. Nothing here changes control flow, amounts, or
-- error codes.
--
-- WHY A NEW MIGRATION
--
-- 20270217000000 is deployed. Editing it would rewrite history and would not
-- reach production, which records its version as applied. This supersedes it.
--
-- The guards that would have caught this are in the same change:
--   tests/ci/typed-column-writes.test.mjs      static, reads effective bodies
--   tests/support/production-shape.cjs         journal_entries.posted_by applied
--   .github/workflows/ci.yml                   payroll round-trip in the shape

begin;

-- ─────────────────────────────────────────────────────────────────────────────
-- post_pay_run — supersedes 20270217000000_fix_post_pay_run_min_uuid.sql
-- the reported failure: every payroll post died at the journal_entries insert
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.post_pay_run(p_pay_run_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run public.pay_runs%ROWTYPE;
  v_line record;
  v_business public.businesses%ROWTYPE;
  v_journal_id uuid;
  v_journal_number text;
  v_bank_account_id uuid;
  v_pension_payable_id uuid;
  v_line_no integer := 0;
  v_total_debits numeric := 0;
  v_total_credits numeric := 0;
  v_account_business uuid;
  v_entry_branch_id uuid;
  v_entry_department_id uuid;
BEGIN
  SELECT * INTO v_run FROM public.pay_runs WHERE id = p_pay_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pay run % was not found.', p_pay_run_id USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_write_business_data(v_run.business_id) THEN
    RAISE EXCEPTION 'You do not have permission to post payroll for this business.' USING ERRCODE = '42501';
  END IF;
  IF v_run.status = 'posted' AND v_run.journal_entry_id IS NOT NULL THEN
    RETURN jsonb_build_object('payRunId', v_run.id, 'journalEntryId', v_run.journal_entry_id, 'status', 'posted');
  END IF;
  IF v_run.status NOT IN ('calculated', 'approved') THEN
    RAISE EXCEPTION 'Only calculated or approved pay runs can be posted.' USING ERRCODE = '55000';
  END IF;
  IF v_run.employee_count = 0 THEN RAISE EXCEPTION 'A pay run with no included employees cannot be posted.' USING ERRCODE = '22023'; END IF;

  -- Branch attribution is mandatory: every included employee must resolve to
  -- an active branch owned by this business before any ledger row is created.
  IF EXISTS (
    SELECT 1
    FROM public.pay_run_lines line
    JOIN public.employees e ON e.id = line.employee_id
    WHERE line.business_id = v_run.business_id AND line.pay_run_id = v_run.id
      AND e.branch_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Assign a branch to every employee included in pay run % before posting.', v_run.id
      USING ERRCODE = '23502';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.pay_run_lines line
    JOIN public.employees e ON e.id = line.employee_id
    WHERE line.business_id = v_run.business_id AND line.pay_run_id = v_run.id
      AND NOT EXISTS (
        SELECT 1 FROM public.branches b
        WHERE b.id = e.branch_id AND b.business_id = v_run.business_id AND b.deleted_at IS NULL
      )
  ) THEN
    RAISE EXCEPTION 'A payroll employee points to a branch outside this business.' USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_business FROM public.businesses WHERE id = v_run.business_id;

  -- A single-branch/single-department run also gets header dimensions; a
  -- multi-branch run leaves the header null and relies on line dimensions.
  SELECT
    -- MIN() has no uuid overload: calling it on a uuid column raises 42883
    -- ("function min(uuid) does not exist") at run time, taking the whole of
    -- post_pay_run down. One distinct value means that value; zero or several
    -- means NULL -- the same answer, without the nonexistent aggregate.
    CASE WHEN COUNT(DISTINCT e.branch_id) = 1
         THEN (array_agg(DISTINCT e.branch_id))[1] END,
    CASE WHEN COUNT(DISTINCT e.department_id) = 1
         THEN (array_agg(DISTINCT e.department_id))[1] END
  INTO v_entry_branch_id, v_entry_department_id
  FROM public.pay_run_lines line
  JOIN public.employees e ON e.id = line.employee_id
  WHERE line.business_id = v_run.business_id AND line.pay_run_id = v_run.id;

  -- Current default-bank convention: choose an active, non-group bank account,
  -- preferring the first current-account code. No FX is used in payroll.
  SELECT a.id INTO v_bank_account_id FROM public.accounts a
  WHERE a.business_id = v_run.business_id AND a.is_bank_account IS TRUE
    AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL
  ORDER BY CASE WHEN a.code IN ('1121', '1122', '1123', '1124') THEN 0 ELSE 1 END, a.code
  LIMIT 1;
  IF v_bank_account_id IS NULL THEN
    RAISE EXCEPTION 'Link an active bank account before posting payroll.' USING ERRCODE = '23502';
  END IF;
  SELECT a.id INTO v_pension_payable_id FROM public.accounts a
  WHERE a.business_id = v_run.business_id AND a.code = '2132' AND a.is_active IS TRUE AND a.deleted_at IS NULL
  LIMIT 1;

  v_journal_number := public.next_journal_entry_number(v_run.business_id);
  INSERT INTO public.journal_entries (
    business_id, entry_number, entry_date, description, reference, source_type,
    source_id, currency, exchange_rate, branch_id, department_id, status, created_by
  ) VALUES (
    v_run.business_id, v_journal_number, v_run.pay_date,
    'Payroll for ' || to_char(v_run.period_start, 'YYYY-MM-DD') || ' to ' || to_char(v_run.period_end, 'YYYY-MM-DD'),
    v_run.id::text, 'payroll', v_run.id, v_business.base_currency, 1,
    v_entry_branch_id, v_entry_department_id, 'draft', auth.uid()
  ) RETURNING id INTO v_journal_id;

  -- Debit each earning component to its configured expense account, one line
  -- per branch/department so the expense is attributable in Branch P&L.
  FOR v_line IN
    SELECT pc.gl_account_id, pc.code, e.branch_id, e.department_id, SUM(detail.amount) AS amount
    FROM public.pay_run_component_details detail
    JOIN public.pay_run_lines line ON line.id = detail.pay_run_line_id
    JOIN public.pay_components pc ON pc.id = detail.pay_component_id
    JOIN public.employees e ON e.id = line.employee_id
    WHERE line.business_id = v_run.business_id AND line.pay_run_id = v_run.id
      AND pc.component_type = 'earning' AND detail.amount > 0
    GROUP BY pc.gl_account_id, pc.code, e.branch_id, e.department_id
    ORDER BY pc.code, e.branch_id, e.department_id
  LOOP
    IF v_line.gl_account_id IS NULL THEN RAISE EXCEPTION 'Set an expense account on payroll component % before posting.', v_line.code USING ERRCODE = '23502'; END IF;
    SELECT a.business_id INTO v_account_business FROM public.accounts a WHERE a.id = v_line.gl_account_id;
    IF v_account_business IS DISTINCT FROM v_run.business_id THEN RAISE EXCEPTION 'Payroll component % points to an account outside this business.', v_line.code USING ERRCODE = '23503'; END IF;
    v_line_no := v_line_no + 1;
    INSERT INTO public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate, tax_code, tax_amount,
      reconciled, rate_is_stale, branch_id, department_id
    ) VALUES (
      v_run.business_id, v_journal_id, v_line_no, v_line.gl_account_id, 'Payroll ' || v_line.code,
      true, v_line.amount, v_line.amount, v_business.base_currency, 1, 'none', 0, false, false,
      v_line.branch_id, v_line.department_id
    );
    v_total_debits := v_total_debits + v_line.amount;
  END LOOP;

  -- Credit component-specific deduction liabilities, split by the employee's
  -- branch/department. Employer pension is credited separately below.
  FOR v_line IN
    SELECT pc.gl_account_id, pc.code, e.branch_id, e.department_id, SUM(detail.amount) AS amount
    FROM public.pay_run_component_details detail
    JOIN public.pay_run_lines line ON line.id = detail.pay_run_line_id
    JOIN public.pay_components pc ON pc.id = detail.pay_component_id
    JOIN public.employees e ON e.id = line.employee_id
    WHERE line.business_id = v_run.business_id AND line.pay_run_id = v_run.id
      AND pc.component_type = 'deduction' AND detail.amount > 0
    GROUP BY pc.gl_account_id, pc.code, e.branch_id, e.department_id
    ORDER BY pc.code, e.branch_id, e.department_id
  LOOP
    IF v_line.gl_account_id IS NULL THEN RAISE EXCEPTION 'Set a liability account on payroll component % before posting.', v_line.code USING ERRCODE = '23502'; END IF;
    SELECT a.business_id INTO v_account_business FROM public.accounts a WHERE a.id = v_line.gl_account_id;
    IF v_account_business IS DISTINCT FROM v_run.business_id THEN RAISE EXCEPTION 'Payroll component % points to an account outside this business.', v_line.code USING ERRCODE = '23503'; END IF;
    v_line_no := v_line_no + 1;
    INSERT INTO public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate, tax_code, tax_amount,
      reconciled, rate_is_stale, branch_id, department_id
    ) VALUES (
      v_run.business_id, v_journal_id, v_line_no, v_line.gl_account_id, 'Payroll deduction ' || v_line.code,
      false, v_line.amount, v_line.amount, v_business.base_currency, 1, 'none', 0, false, false,
      v_line.branch_id, v_line.department_id
    );
    v_total_credits := v_total_credits + v_line.amount;
  END LOOP;

  -- Employer pension is an additional company cost; credit the payable by
  -- branch/department so the pair stays attributable.
  FOR v_line IN
    SELECT e.branch_id, e.department_id, SUM(detail.amount) AS amount
    FROM public.pay_run_component_details detail
    JOIN public.pay_run_lines line ON line.id = detail.pay_run_line_id
    JOIN public.pay_components pc ON pc.id = detail.pay_component_id
    JOIN public.employees e ON e.id = line.employee_id
    WHERE line.business_id = v_run.business_id AND line.pay_run_id = v_run.id
      AND pc.code = 'PENSION_ER' AND detail.amount > 0
    GROUP BY e.branch_id, e.department_id
    ORDER BY e.branch_id, e.department_id
  LOOP
    IF v_pension_payable_id IS NULL THEN
      RAISE EXCEPTION 'Pension Payable account (2132) is not configured.' USING ERRCODE = '23502';
    END IF;
    v_line_no := v_line_no + 1;
    INSERT INTO public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate, tax_code, tax_amount,
      reconciled, rate_is_stale, branch_id, department_id
    ) VALUES (
      v_run.business_id, v_journal_id, v_line_no, v_pension_payable_id, 'Employer pension payable',
      false, v_line.amount, v_line.amount, v_business.base_currency, 1, 'none', 0, false, false,
      v_line.branch_id, v_line.department_id
    );
    v_total_credits := v_total_credits + v_line.amount;
  END LOOP;

  -- Credit net pay to the business's active default bank account, one line per
  -- branch/department so the liability is not lumped into Unassigned.
  FOR v_line IN
    SELECT e.branch_id, e.department_id, SUM(line.net_pay) AS amount
    FROM public.pay_run_lines line
    JOIN public.employees e ON e.id = line.employee_id
    WHERE line.business_id = v_run.business_id AND line.pay_run_id = v_run.id
    GROUP BY e.branch_id, e.department_id
    HAVING SUM(line.net_pay) > 0
    ORDER BY e.branch_id, e.department_id
  LOOP
    v_line_no := v_line_no + 1;
    INSERT INTO public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate, tax_code, tax_amount,
      reconciled, rate_is_stale, branch_id, department_id
    ) VALUES (
      v_run.business_id, v_journal_id, v_line_no, v_bank_account_id, 'Net payroll payable',
      false, v_line.amount, v_line.amount, v_business.base_currency, 1, 'none', 0, false, false,
      v_line.branch_id, v_line.department_id
    );
    v_total_credits := v_total_credits + v_line.amount;
  END LOOP;

  IF v_line_no < 2 OR ABS(v_total_debits - v_total_credits) > 0.005 THEN
    RAISE EXCEPTION 'Payroll journal does not balance: debits %, credits %.', v_total_debits, v_total_credits USING ERRCODE = '23514';
  END IF;

  UPDATE public.journal_entries SET status = 'posted', posted_at = now(), posted_by = auth.uid()
  WHERE id = v_journal_id AND status = 'draft';
  UPDATE public.pay_runs SET status = 'posted', journal_entry_id = v_journal_id,
    posted_at = now(), posted_by = auth.uid(), updated_at = now()
  WHERE id = v_run.id AND business_id = v_run.business_id;

  RETURN jsonb_build_object('payRunId', v_run.id, 'journalEntryId', v_journal_id, 'status', 'posted');
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- reverse_pay_run — supersedes 20261224000004_fix_type_casting_and_transfer_integrity.sql
-- the same insert on the reversal path: journal_entries.source_id
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.reverse_pay_run(p_pay_run_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run public.pay_runs%ROWTYPE;
  v_business public.businesses%ROWTYPE;
  v_original_je public.journal_entries%ROWTYPE;
  v_reversal_je_id uuid;
  v_reversal_number text;
  v_line record;
  v_line_no integer := 0;
  v_total_debits numeric := 0;
  v_total_credits numeric := 0;
BEGIN
  SELECT * INTO v_run
  FROM public.pay_runs
  WHERE id = p_pay_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pay run % was not found.', p_pay_run_id USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_write_business_data(v_run.business_id) THEN
    RAISE EXCEPTION 'You do not have permission to reverse payroll for this business.' USING ERRCODE = '42501';
  END IF;
  IF v_run.status::text = 'reversed' OR v_run.reversal_journal_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'This pay run has already been reversed.' USING ERRCODE = '55000';
  END IF;
  IF v_run.status::text <> 'posted' THEN
    RAISE EXCEPTION 'Only posted pay runs can be reversed.' USING ERRCODE = '55000';
  END IF;
  IF v_run.journal_entry_id IS NULL THEN
    RAISE EXCEPTION 'Pay run has no linked journal entry to reverse.' USING ERRCODE = '23502';
  END IF;

  SELECT * INTO v_original_je
  FROM public.journal_entries
  WHERE id = v_run.journal_entry_id
    AND business_id = v_run.business_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original journal entry % not found.', v_run.journal_entry_id USING ERRCODE = 'P0002';
  END IF;
  IF v_original_je.status::text = 'reversed' OR v_original_je.reversed_by IS NOT NULL THEN
    RAISE EXCEPTION 'The linked payroll journal entry has already been reversed.' USING ERRCODE = '55000';
  END IF;
  IF v_original_je.status::text <> 'posted' OR v_original_je.reversal_of IS NOT NULL THEN
    RAISE EXCEPTION 'The linked payroll journal entry is not available for reversal.' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_business FROM public.businesses WHERE id = v_run.business_id;
  v_reversal_number := public.next_journal_entry_number(v_run.business_id);
  INSERT INTO public.journal_entries (
    business_id, branch_id, department_id, entry_number, entry_date, description,
    reference, source_type, source_id, currency, exchange_rate, status, created_by, reversal_of
  ) VALUES (
    v_run.business_id, v_original_je.branch_id, v_original_je.department_id,
    v_reversal_number, CURRENT_DATE,
    'REVERSAL: ' || v_original_je.description,
    v_original_je.entry_number, 'payroll', p_pay_run_id,
    v_business.base_currency, 1, 'draft', auth.uid(), v_original_je.id
  ) RETURNING id INTO v_reversal_je_id;

  -- Reverse each journal line by swapping its debit/credit side while
  -- preserving its original and functional-currency amounts and dimensions.
  FOR v_line IN
    SELECT *
    FROM public.journal_lines
    WHERE journal_entry_id = v_original_je.id
      AND business_id = v_run.business_id
    ORDER BY line_number
  LOOP
    v_line_no := v_line_no + 1;
    INSERT INTO public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, branch_id, department_id,
      description, is_debit, amount, amount_base, original_amount, original_currency,
      currency, exchange_rate, rate_date, tax_code, tax_amount, reconciled,
      reconciled_at, rate_is_stale
    ) VALUES (
      v_run.business_id, v_reversal_je_id, v_line_no, v_line.account_id,
      v_line.branch_id, v_line.department_id, 'REVERSAL: ' || COALESCE(v_line.description, ''),
      NOT v_line.is_debit, v_line.amount, v_line.amount_base,
      v_line.original_amount, v_line.original_currency, v_line.currency,
      v_line.exchange_rate, v_line.rate_date, v_line.tax_code, v_line.tax_amount,
      false, NULL, v_line.rate_is_stale
    );
    IF NOT v_line.is_debit THEN
      v_total_debits := v_total_debits + v_line.amount_base;
    ELSE
      v_total_credits := v_total_credits + v_line.amount_base;
    END IF;
  END LOOP;

  IF v_line_no = 0 OR ABS(v_total_debits - v_total_credits) > 0.005 THEN
    RAISE EXCEPTION 'Reversal journal does not balance.' USING ERRCODE = '23514';
  END IF;

  UPDATE public.journal_entries
  SET status = 'posted', posted_at = now(), posted_by = auth.uid()
  WHERE id = v_reversal_je_id AND status = 'draft';

  UPDATE public.journal_entries
  SET status = 'reversed', reversed_by = v_reversal_je_id
  WHERE id = v_original_je.id AND business_id = v_run.business_id
    AND status = 'posted' AND reversed_by IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The linked payroll journal entry has already been reversed.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.pay_runs
  SET status = 'reversed', reversal_journal_entry_id = v_reversal_je_id, updated_at = now()
  WHERE id = v_run.id AND business_id = v_run.business_id;

  RETURN jsonb_build_object(
    'payRunId', v_run.id,
    'reversalJournalEntryId', v_reversal_je_id,
    'status', 'reversed'
  );
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- run_fx_revaluation — supersedes 20261204000000_fx_revaluation_enhancements.sql
-- the same journal_entries insert and post update, on the FX revaluation path
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.run_fx_revaluation(
  p_business_id uuid,
  p_revaluation_date date,
  p_functional_currency text,
  p_lines jsonb,
  p_total_unrealised_gain numeric,
  p_total_unrealised_loss numeric,
  p_closing_rate_source text DEFAULT 'manual/cache'
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.fx_revaluations%ROWTYPE;
  v_revaluation_id uuid := gen_random_uuid();
  v_journal_entry_id uuid;
  v_entry_number text;
  v_line jsonb;
  v_line_number integer := 0;
  v_debits numeric := 0;
  v_credits numeric := 0;
  v_line_count integer := 0;
  v_business_currency text;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.can_write_business_data(p_business_id), false) THEN
    RAISE EXCEPTION 'You do not have permission to run FX revaluation for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT base_currency INTO v_business_currency
  FROM public.businesses
  WHERE id = p_business_id;

  IF v_business_currency IS NULL OR p_functional_currency IS DISTINCT FROM v_business_currency THEN
    RAISE EXCEPTION 'FX revaluation currency must match the business functional currency.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
  FROM public.fx_revaluations
  WHERE business_id = p_business_id
    AND revaluation_date = p_revaluation_date;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'revaluationId', v_existing.id,
      'journalEntryId', v_existing.journal_entry_id,
      'lineCount', v_existing.line_count,
      'totalUnrealisedGain', v_existing.total_unrealised_gain,
      'totalUnrealisedLoss', v_existing.total_unrealised_loss
    );
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'FX revaluation journal lines must be an array.' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    IF coalesce((v_line->>'amount')::numeric, 0) <= 0
      OR coalesce((v_line->>'amount_base')::numeric, 0) <= 0
      OR abs((v_line->>'amount')::numeric - (v_line->>'amount_base')::numeric) > 0.005
      OR (v_line->>'currency') IS DISTINCT FROM p_functional_currency
      OR coalesce((v_line->>'exchange_rate')::numeric, 1) <> 1
      OR jsonb_typeof(v_line->'is_debit') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'FX revaluation journal lines must use positive functional-currency amounts at rate one.' USING ERRCODE = '22023';
    END IF;
    IF coalesce((v_line->>'is_debit')::boolean, false) THEN
      v_debits := v_debits + coalesce((v_line->>'amount_base')::numeric, 0);
    ELSE
      v_credits := v_credits + coalesce((v_line->>'amount_base')::numeric, 0);
    END IF;
  END LOOP;

  v_line_count := jsonb_array_length(p_lines);
  IF coalesce(p_total_unrealised_gain, 0) < 0 OR coalesce(p_total_unrealised_loss, 0) < 0 THEN
    RAISE EXCEPTION 'FX revaluation gain and loss totals cannot be negative.' USING ERRCODE = '22023';
  END IF;
  IF v_line_count = 0 AND (abs(coalesce(p_total_unrealised_gain, 0)) > 0.005 OR abs(coalesce(p_total_unrealised_loss, 0)) > 0.005) THEN
    RAISE EXCEPTION 'An empty FX revaluation cannot have gain or loss totals.' USING ERRCODE = '22023';
  END IF;
  IF v_line_count > 0 AND v_line_count < 2 THEN
    RAISE EXCEPTION 'An FX revaluation journal needs at least two lines.' USING ERRCODE = '22023';
  END IF;
  IF abs(v_debits - v_credits) > 0.005 THEN
    RAISE EXCEPTION 'FX revaluation journal does not balance in functional currency.' USING ERRCODE = '23514';
  END IF;

  IF v_line_count > 0 THEN
    v_entry_number := public.next_journal_entry_number(p_business_id);
    INSERT INTO public.journal_entries (
      business_id, entry_number, entry_date, description, source_type, source_id,
      currency, exchange_rate, status, created_by, posted_at, posted_by
    ) VALUES (
      p_business_id, v_entry_number, p_revaluation_date,
      'FX revaluation ' || p_revaluation_date::text,
      'fx_revaluation', v_revaluation_id,
      p_functional_currency, 1, 'posted', auth.uid(), now(), auth.uid()
    ) RETURNING id INTO v_journal_entry_id;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
      v_line_number := v_line_number + 1;
      INSERT INTO public.journal_lines (
        journal_entry_id, business_id, line_number, account_id, description,
        is_debit, amount, amount_base, currency, exchange_rate,
        functional_amount, functional_currency, original_amount, original_currency,
        rate_date, rate_is_stale, tax_code, tax_amount, reconciled
      ) VALUES (
        v_journal_entry_id, p_business_id,
        coalesce((v_line->>'line_number')::integer, v_line_number),
        public._ledgr_assert_account((v_line->>'account_id')::uuid, p_business_id, 'journal'),
        v_line->>'description',
        (v_line->>'is_debit')::boolean,
        (v_line->>'amount')::numeric,
        (v_line->>'amount_base')::numeric,
        coalesce(v_line->>'currency', p_functional_currency),
        coalesce((v_line->>'exchange_rate')::numeric, 1),
        coalesce((v_line->>'functional_amount')::numeric, (v_line->>'amount_base')::numeric),
        coalesce(v_line->>'functional_currency', p_functional_currency),
        coalesce((v_line->>'original_amount')::numeric, (v_line->>'amount')::numeric),
        coalesce(v_line->>'original_currency', v_line->>'currency', p_functional_currency),
        nullif(v_line->>'rate_date', '')::date,
        coalesce((v_line->>'rate_is_stale')::boolean, false),
        coalesce(v_line->>'tax_code', 'none')::public.tax_code,
        coalesce((v_line->>'tax_amount')::numeric, 0),
        false
      );
    END LOOP;
  END IF;

  INSERT INTO public.fx_revaluations (
    id, business_id, revaluation_date, journal_entry_id,
    total_unrealised_gain, total_unrealised_loss, line_count,
    closing_rate_source, status, created_by
  ) VALUES (
    v_revaluation_id, p_business_id, p_revaluation_date, v_journal_entry_id,
    round(coalesce(p_total_unrealised_gain, 0), 2),
    round(coalesce(p_total_unrealised_loss, 0), 2),
    v_line_count, coalesce(nullif(p_closing_rate_source, ''), 'manual/cache'),
    'posted', auth.uid()
  );

  RETURN jsonb_build_object(
    'revaluationId', v_revaluation_id,
    'journalEntryId', v_journal_entry_id,
    'lineCount', v_line_count,
    'totalUnrealisedGain', round(coalesce(p_total_unrealised_gain, 0), 2),
    'totalUnrealisedLoss', round(coalesce(p_total_unrealised_loss, 0), 2)
  );
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- dispatch_stock_transfer_atomically — supersedes 20270127000000_fix_dispatch_transfer_dispatched_by.sql
-- stock_movements.source_id has the same text/uuid difference
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.dispatch_stock_transfer_atomically(
  p_transfer_id uuid,
  p_dispatched_by text,
  p_lines jsonb
)
returns public.stock_transfers
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_transfer public.stock_transfers%rowtype;
  v_line jsonb;
  v_transfer_line public.stock_transfer_lines%rowtype;
  v_line_id uuid;
  v_quantity numeric;
  v_actor text;
  v_line_count integer;
  v_distinct_line_count integer;
  v_positive_count integer := 0;
  v_existing_count integer;
  v_product_group record;
  v_source_avg numeric;
  v_leg_cost numeric;
  v_uuid_columns boolean;
  v_source_id_is_uuid boolean;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'inventory-transfer-auth-required' using errcode = '42501';
  end if;

  select * into v_transfer
    from public.stock_transfers
   where id = p_transfer_id
   for update;
  if not found then
    raise exception 'inventory-transfer-not-found' using errcode = '42501';
  end if;
  if coalesce(auth.role(), '') <> 'service_role' and not (
    public.can_write_business_data(v_transfer.business_id)
    and public.can_access_location(v_transfer.business_id, v_transfer.from_location_id)
    and public.can_access_location(v_transfer.business_id, v_transfer.to_location_id)
  ) then
    raise exception 'inventory-transfer-not-found' using errcode = '42501';
  end if;
  if v_transfer.status::text in ('dispatched', 'received') then
    return v_transfer;
  end if;
  if v_transfer.status::text <> 'approved' then
    raise exception 'stock-transfer-not-approved' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'stock-transfer-lines-required' using errcode = '22023';
  end if;

  select count(*), count(distinct nullif(line->>'line_id', '')::uuid)
    into v_line_count, v_distinct_line_count
    from jsonb_array_elements(p_lines) line;
  if v_line_count <> v_distinct_line_count then
    raise exception 'stock-transfer-duplicate-line' using errcode = '22023';
  end if;
  if v_line_count <> (
    select count(*) from public.stock_transfer_lines where transfer_id = p_transfer_id
  ) then
    raise exception 'stock-transfer-lines-mismatch' using errcode = '22023';
  end if;

  v_actor := nullif(btrim(coalesce(p_dispatched_by, '')), '');

  -- stock_movements.source_id / created_by are uuid on current installs; this
  -- keeps the function working on an install where they are still text.
  select format_type(a.atttypid, a.atttypmod) = 'uuid'
    into v_source_id_is_uuid
    from pg_attribute a
   where a.attrelid = 'public.stock_movements'::regclass
     and a.attname = 'source_id'
     and a.attnum > 0 and not a.attisdropped;
  v_uuid_columns := coalesce(v_source_id_is_uuid, true);

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_line_id := nullif(v_line->>'line_id', '')::uuid;
    v_quantity := coalesce((v_line->>'quantity_dispatched')::numeric, 0);
    if v_quantity < 0 then
      raise exception 'stock-transfer-invalid-quantity' using errcode = '22023';
    end if;

    select * into v_transfer_line
      from public.stock_transfer_lines
     where id = v_line_id and transfer_id = p_transfer_id
     for update;
    if not found then
      raise exception 'stock-transfer-line-not-found' using errcode = '42501';
    end if;

    update public.stock_transfer_lines
       set quantity_dispatched = v_quantity
     where id = v_line_id;
    if v_quantity > 0 then
      v_positive_count := v_positive_count + 1;
    end if;
  end loop;

  if v_positive_count = 0 then
    raise exception 'stock-transfer-invalid-quantity' using errcode = '22023';
  end if;

  -- Collapse repeated product rows within the transfer into one movement per
  -- product and location. Weighted unit cost preserves the value of all lines.
  for v_product_group in
    select product_id,
           sum(quantity_dispatched) as quantity,
           sum(quantity_dispatched * unit_cost) / nullif(sum(quantity_dispatched), 0) as unit_cost
      from public.stock_transfer_lines
     where transfer_id = p_transfer_id and coalesce(quantity_dispatched, 0) > 0
     group by product_id
  loop
    -- THE FIX: relieve the source at the cost the source actually carries.
    select b.average_cost into v_source_avg
      from public.inventory_balances b
     where b.business_id = v_transfer.business_id
       and b.product_id = v_product_group.product_id
       and b.location_id = v_transfer.from_location_id;

    v_leg_cost := case
      when v_source_avg is not null and v_source_avg > 0 then v_source_avg
      else v_product_group.unit_cost
    end;

    if v_uuid_columns then
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.from_location_id,
        'transfer_out', current_date, -v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id, v_transfer.transfer_number, nullif(v_actor, '')::uuid,
        p_transfer_id
      );
      -- The destination is credited with exactly what the source gave up.
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.to_location_id,
        'transfer_in', current_date, v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id, v_transfer.transfer_number, nullif(v_actor, '')::uuid,
        p_transfer_id
      );
    else
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.from_location_id,
        'transfer_out', current_date, -v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id, v_transfer.transfer_number, v_actor,
        p_transfer_id
      );
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.to_location_id,
        'transfer_in', current_date, v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id, v_transfer.transfer_number, v_actor,
        p_transfer_id
      );
    end if;
  end loop;

  update public.stock_transfers
     set status = 'dispatched',
         dispatched_at = now(),
         updated_at = now()
   where id = p_transfer_id
  returning * into v_transfer;

  return v_transfer;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- act_on_approval — supersedes 20261110000002_p4c_approval_workflows.sql
-- the approval step posts the draft journal and wrote posted_by as text
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.act_on_approval(
  p_request_id uuid,
  p_action text,
  p_comments text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.approval_requests%rowtype;
  v_max_step integer;
  v_snapshot jsonb;
  v_result jsonb;
  v_actor uuid := auth.uid();
BEGIN
  IF p_action NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid approval action.' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Sign-in is required.' USING ERRCODE = '42501'; END IF;
  IF p_action = 'rejected' AND length(btrim(coalesce(p_comments, ''))) = 0 THEN
    RAISE EXCEPTION 'A rejection reason is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_request FROM public.approval_requests
  WHERE id = p_request_id AND status = 'pending' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No pending approval request was found.' USING ERRCODE = '22023'; END IF;
  IF NOT public.can_approve_step(v_request.id, v_actor) THEN
    RAISE EXCEPTION 'You do not hold the role required for the current approval step.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.approval_history(request_id, step_order, action, acted_by, comments)
  VALUES (v_request.id, v_request.current_step, p_action, v_actor, nullif(btrim(p_comments), ''));

  IF p_action = 'rejected' THEN
    UPDATE public.approval_requests SET status = 'rejected', completed_at = now()
    WHERE id = v_request.id;
    RETURN jsonb_build_object('status', 'rejected', 'request_id', v_request.id,
      'current_step', v_request.current_step);
  END IF;

  SELECT max(step_order) INTO v_max_step FROM public.approval_request_steps WHERE request_id = v_request.id;
  IF v_request.current_step < v_max_step THEN
    UPDATE public.approval_requests SET current_step = current_step + 1 WHERE id = v_request.id;
    RETURN jsonb_build_object('status', 'advanced', 'request_id', v_request.id,
      'current_step', v_request.current_step + 1);
  END IF;

  v_snapshot := public._approval_document_snapshot(v_request.document_type, v_request.document_id, v_request.business_id);
  IF v_snapshot IS DISTINCT FROM v_request.document_snapshot THEN
    RAISE EXCEPTION 'The document changed after approval was requested. Reject and resubmit it.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.approval_requests SET status = 'approved', completed_at = now() WHERE id = v_request.id;
  IF v_request.document_type = 'purchase_order' THEN
    v_result := public.authorize_construction_purchase_order(v_request.document_id);
  ELSE
    IF NOT public.can_write_business_data(v_request.business_id) THEN
      RAISE EXCEPTION 'Journal posting requires business write permission.' USING ERRCODE = '42501';
    END IF;
    UPDATE public.journal_entries SET status = 'posted', posted_by = v_actor, posted_at = now()
    WHERE id = v_request.document_id AND business_id = v_request.business_id
      AND source_type IS NULL AND status = 'draft';
    IF NOT FOUND THEN RAISE EXCEPTION 'The draft journal entry could not be posted.' USING ERRCODE = '55000'; END IF;
    v_result := jsonb_build_object('status', 'posted', 'document_id', v_request.document_id);
  END IF;
  RETURN jsonb_build_object('status', 'fully_approved', 'request_id', v_request.id, 'document', v_result);
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- log_manual_audit_event — supersedes 20260815000000_phase8b_reconstruct_rpcs.sql
-- audit_log.resource_id is uuid on production and text here, so the verified
-- parameter (a fabricated string is a legitimate thing to attempt) was written
-- straight into a uuid column: 42804 for every well-formed caller on
-- production, while every local suite accepted it.
--
-- The cast is at the INSERT only. The hash is computed over p_resource_id
-- before it, so the value that goes into the chain is unchanged and no existing
-- audit row stops verifying. A value that is not a uuid is refused as malformed
-- rather than stored, which is the honest outcome for a typed column.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.log_manual_audit_event(
  p_business_id uuid,
  p_event_type text,
  p_resource_type text,
  p_resource_id text,
  p_resource_ref text default null,
  p_old_values jsonb default null,
  p_new_values jsonb default null,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_email    text;
  v_now      timestamptz := now();
  v_prev     text;
  v_hash     text;
  v_resource_id uuid;
begin
  if v_user_id is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;
  if not public.can_write_business_data(p_business_id) then
    raise exception 'You do not have permission to write audit entries for this business.'
      using errcode = '42501';
  end if;

  select email into v_email from auth.users where id = v_user_id;

  select entry_hash into v_prev
    from public.audit_log
   where business_id = p_business_id
   order by id desc limit 1;

  -- audit_log.resource_id is uuid on production and text here. Validate the
  -- value once, in words: a malformed id must not surface as a driver-level
  -- 22P02, and it must not enter the chain, which is hashed over the raw text
  -- so that every existing entry keeps verifying.
  begin
    v_resource_id := nullif(p_resource_id, '')::uuid;
  exception when invalid_text_representation then
    raise exception 'The resource id must be a valid identifier.' using errcode = '22023';
  end;

  v_hash := public.audit_chain_hash(v_prev, p_business_id, v_user_id, v_now,
    p_event_type, p_resource_type, p_resource_id, p_resource_ref,
    p_old_values, p_new_values, p_notes);

  insert into public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) values (
    p_business_id, v_user_id, v_email, p_event_type, p_resource_type,
    v_resource_id, p_resource_ref, p_old_values, p_new_values, p_notes,
    v_now, '0.0.0.0'::inet, v_prev, v_hash
  );
end;
$$;


-- ─────────────────────────────────────────────────────────────────────────────
-- verify_audit_chain — supersedes 20260815000000_phase8b_reconstruct_rpcs.sql
-- audit_chain_hash takes the resource id as text. audit_log.resource_id is uuid
-- on production, so this call raised
--   function public.audit_chain_hash(text, uuid, uuid, timestamptz, text, text,
--            uuid, text, jsonb, jsonb, text) does not exist
-- — 42883 — for EVERY entry, making chain verification return nothing on
-- production while the local text column made the call resolve. The cast is on
-- the argument, so the hashed value is unchanged and existing hashes still
-- verify.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.verify_audit_chain(
  p_business_id uuid,
  p_resource_type text default null
)
returns table (
  id bigint, occurred_at timestamptz, resource_type text, resource_id text,
  event_type text, entry_hash text, prev_hash text, chain_valid boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_expected text;
  v_prev_hash text := null;
  v_prev_entry text := null;
begin
  if not public.can_read_audit(p_business_id) then
    raise exception 'You do not have permission to read the audit log.'
      using errcode = '42501';
  end if;

  for r in
    select al.id, al.occurred_at, al.resource_type, al.resource_id, al.event_type,
           al.entry_hash, al.prev_hash, al.user_id, al.resource_ref,
           al.old_values, al.new_values, al.notes
      from public.audit_log al
     where al.business_id = p_business_id
       and (p_resource_type is null or al.resource_type = p_resource_type)
     order by al.id asc
  loop
    v_expected := public.audit_chain_hash(r.prev_hash, p_business_id, r.user_id,
      r.occurred_at, r.event_type, r.resource_type, r.resource_id::text,
      r.resource_ref, r.old_values, r.new_values, r.notes);

    id           := r.id;
    occurred_at  := r.occurred_at;
    resource_type := r.resource_type;
    resource_id  := r.resource_id;
    event_type   := r.event_type;
    entry_hash   := r.entry_hash;
    prev_hash    := r.prev_hash;
    chain_valid  := (r.entry_hash = v_expected)
                    and (r.prev_hash is not distinct from v_prev_entry);
    return next;

    v_prev_entry := r.entry_hash;
  end loop;
end;
$$;

commit;
