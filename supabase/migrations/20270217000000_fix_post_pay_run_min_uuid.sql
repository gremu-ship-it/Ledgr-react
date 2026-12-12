-- CORE-010 follow-up: post_pay_run could not post at all.
--
-- 20270106000000 introduced per-branch payroll posting and derived the journal
-- header's dimensions with MIN(e.branch_id) / MIN(e.department_id). PostgreSQL
-- ships no min(uuid) aggregate, so every call to post_pay_run died with
-- 42883 "function min(uuid) does not exist" -- on any run, for any business,
-- branch-bound employee or not. The migration's own verification never posts a
-- run, so it applied cleanly and the fault only surfaced on the first real
-- posting attempt.
--
-- The original migration is already applied and must not be edited; this
-- migration re-creates the function unchanged apart from that expression. No
-- data is touched, no posted run is altered, no employee is backfilled.
--
-- Verified against production (hsuhuvuxfuufrlejsatw): pg_proc lists no
-- min(uuid) in any schema, and the deployed body contains MIN(e.branch_id).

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
    v_entry_branch_id, v_entry_department_id, 'draft', auth.uid()::text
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

  UPDATE public.journal_entries SET status = 'posted', posted_at = now(), posted_by = auth.uid()::text
  WHERE id = v_journal_id AND status = 'draft';
  UPDATE public.pay_runs SET status = 'posted', journal_entry_id = v_journal_id,
    posted_at = now(), posted_by = auth.uid(), updated_at = now()
  WHERE id = v_run.id AND business_id = v_run.business_id;

  RETURN jsonb_build_object('payRunId', v_run.id, 'journalEntryId', v_journal_id, 'status', 'posted');
END;
$$;
