-- Payroll branch attribution: prevent payroll expenses from landing in
-- 'Unassigned transactions' in Branch Performance.
--
-- Observed production incident (Eagle Nova Horizon Holdings Ltd., 2026-11):
-- post_pay_run() aggregated all earning components into one debit per account
-- and inserted no branch_id on any journal line. calculate_pay_run() accepted
-- employees with a null branch. post_financial_journal() (the legacy payroll
-- path) also dropped per-line branch_id/department_id before inserting.
--
-- This migration:
--   1. blocks payroll calculation for an included employee with no branch;
--   2. posts every full-cycle payroll debit and credit with the employee's
--      branch/department, grouping by dimension instead of across the company;
--   3. lets post_financial_journal carry optional per-line branch/department
--      dimensions, tenant-validated, so the legacy payroll path preserves the
--      dimensions its caller already supplies.
--
-- No table, constraint or historical row is changed. CREATE OR REPLACE only.

-- ── 1. calculate_pay_run: branch is a payroll prerequisite ──────────────────
CREATE OR REPLACE FUNCTION public.calculate_pay_run(
  p_business_id uuid,
  p_period_start date,
  p_period_end date,
  p_pay_date date
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run public.pay_runs%ROWTYPE;
  v_employee record;
  v_contract record;
  v_component record;
  v_band record;
  v_override record;
  v_run_id uuid;
  v_line_id uuid;
  v_paye_component_id uuid;
  v_total_days integer;
  v_days_worked integer;
  v_salary numeric;
  v_basic_gross numeric;
  v_component_amount numeric;
  v_gross numeric;
  v_taxable numeric;
  v_other_deductions numeric;
  v_paye numeric;
  v_pension_employer numeric;
  v_net numeric;
  v_total_gross numeric := 0;
  v_total_deductions numeric := 0;
  v_total_net numeric := 0;
  v_total_employer_cost numeric := 0;
  v_employee_count integer := 0;
  v_fiscal_year integer;
  v_band_count integer;
  v_details jsonb;
  v_lines jsonb;
  v_contract_found boolean;
BEGIN
  IF NOT public.can_write_business_data(p_business_id) THEN
    RAISE EXCEPTION 'You do not have permission to calculate payroll for this business.' USING ERRCODE = '42501';
  END IF;
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_pay_date IS NULL OR p_period_end < p_period_start THEN
    RAISE EXCEPTION 'A valid payroll period and pay date are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_run
  FROM public.pay_runs
  WHERE business_id = p_business_id AND period_start = p_period_start AND period_end = p_period_end
  FOR UPDATE;
  IF FOUND THEN
    IF v_run.status NOT IN ('draft', 'calculated') THEN
      RAISE EXCEPTION 'Only a draft or calculated pay run can be recalculated.' USING ERRCODE = '55000';
    END IF;
    v_run_id := v_run.id;
    DELETE FROM public.pay_run_lines WHERE business_id = p_business_id AND pay_run_id = v_run_id;
    UPDATE public.pay_runs SET pay_date = p_pay_date, status = 'draft', total_gross = 0,
      total_deductions = 0, total_net = 0, total_employer_cost = 0, employee_count = 0,
      calculated_by = auth.uid(), calculated_at = NULL, updated_at = now()
    WHERE id = v_run_id;
  ELSE
    INSERT INTO public.pay_runs (business_id, period_start, period_end, pay_date, status)
    VALUES (p_business_id, p_period_start, p_period_end, p_pay_date, 'draft')
    RETURNING id INTO v_run_id;
  END IF;

  v_total_days := p_period_end - p_period_start + 1;
  v_fiscal_year := CASE
    WHEN EXTRACT(MONTH FROM p_pay_date) >= 7 THEN EXTRACT(YEAR FROM p_pay_date)::integer
    ELSE EXTRACT(YEAR FROM p_pay_date)::integer - 1
  END;

  FOR v_employee IN
    SELECT e.*
    FROM public.employees e
    WHERE e.business_id = p_business_id
      AND e.status IN ('active', 'terminated')
      AND (e.is_active IS TRUE OR (e.status = 'terminated'
        AND COALESCE(LEAST(e.termination_date, e.end_date), e.termination_date, e.end_date) >= p_period_start))
      AND COALESCE(LEAST(e.termination_date, e.end_date), e.termination_date, e.end_date, p_period_end) >= p_period_start
      AND e.deleted_at IS NULL
    ORDER BY e.last_name, e.first_name
  LOOP
    -- Branch attribution is a hard payroll prerequisite: without it the
    -- resulting expense sits in 'Unassigned transactions' in Branch P&L.
    IF v_employee.branch_id IS NULL THEN
      RAISE EXCEPTION 'Employee % (% %) has no branch assigned. Assign a branch before calculating payroll.',
        v_employee.employee_number, v_employee.first_name, v_employee.last_name
        USING ERRCODE = '23502';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.branches b
      WHERE b.id = v_employee.branch_id
        AND b.business_id = p_business_id
        AND b.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Employee % points to a branch outside this business.',
        v_employee.employee_number USING ERRCODE = '23503';
    END IF;

    SELECT ec.gross_salary, ec.currency, ec.pay_frequency
    INTO v_contract
    FROM public.employee_contracts ec
    WHERE ec.business_id = p_business_id AND ec.employee_id = v_employee.id
      AND ec.effective_from <= p_period_end
      AND (ec.effective_to IS NULL OR ec.effective_to >= p_period_start)
    ORDER BY ec.effective_from DESC
    LIMIT 1;
    v_contract_found := FOUND;
    -- Legacy PayrollPage writes employees directly. Keep those records usable
    -- until all writers have moved to employee_contracts.
    IF v_contract_found THEN
      v_salary := v_contract.gross_salary;
    ELSE
      v_salary := v_employee.gross_salary;
    END IF;

    v_days_worked := GREATEST(0,
      LEAST(p_period_end, COALESCE(LEAST(v_employee.termination_date, v_employee.end_date), v_employee.termination_date, v_employee.end_date, p_period_end))
      - GREATEST(p_period_start, v_employee.hire_date, v_employee.start_date) + 1
    );
    IF v_days_worked = 0 OR v_salary <= 0 THEN CONTINUE; END IF;

    v_gross := round(v_salary * v_days_worked::numeric / v_total_days, 2);
    v_basic_gross := v_gross;
    v_taxable := 0;
    v_other_deductions := 0;
    v_pension_employer := 0;
    v_details := '[]'::jsonb;

    -- Basic salary is the effective-dated contract amount; all other active
    -- components are applied using an effective employee override or default.
    FOR v_component IN
      SELECT pc.*
      FROM public.pay_components pc
      WHERE pc.business_id = p_business_id AND pc.is_active IS TRUE
      ORDER BY pc.sort_order, pc.code
    LOOP
      IF v_component.code = 'PAYE' THEN CONTINUE; END IF;
      SELECT epc.override_amount, epc.override_rate
      INTO v_override
      FROM public.employee_pay_components epc
      WHERE epc.business_id = p_business_id AND epc.employee_id = v_employee.id
        AND epc.pay_component_id = v_component.id
        AND epc.effective_from <= p_period_end
        AND (epc.effective_to IS NULL OR epc.effective_to >= p_period_start)
      ORDER BY epc.effective_from DESC
      LIMIT 1;

      IF v_component.code = 'BASIC' THEN
        v_component_amount := v_basic_gross;
      ELSIF v_component.calculation_basis = 'fixed' THEN
        v_component_amount := COALESCE(v_override.override_amount, v_component.default_amount, 0)
          * v_days_worked::numeric / v_total_days;
      ELSIF v_component.calculation_basis = 'percentage_of_gross' THEN
        v_component_amount := v_basic_gross * COALESCE(v_override.override_rate, v_component.default_rate, 0) / 100;
      ELSIF v_component.calculation_basis = 'overtime_multiplier' THEN
        v_component_amount := COALESCE(v_override.override_amount, v_component.default_amount, 0);
      ELSE
        v_component_amount := 0;
      END IF;
      v_component_amount := round(GREATEST(v_component_amount, 0), 2);

      IF v_component.code = 'BASIC' THEN
        IF v_component.is_taxable THEN v_taxable := v_taxable + v_component_amount; END IF;
      ELSIF v_component.code = 'PENSION_ER' THEN
        v_pension_employer := v_pension_employer + v_component_amount;
      ELSIF v_component.component_type = 'earning' THEN
        v_gross := v_gross + v_component_amount;
        IF v_component.is_taxable THEN v_taxable := v_taxable + v_component_amount; END IF;
      ELSE
        v_other_deductions := v_other_deductions + v_component_amount;
      END IF;
      v_details := v_details || jsonb_build_array(jsonb_build_object(
        'component_id', v_component.id,
        'amount', v_component_amount,
        'is_earning', v_component.component_type = 'earning'
      ));
    END LOOP;

    SELECT COUNT(*) INTO v_band_count FROM public.tax_bands tb
    WHERE tb.business_id = p_business_id AND tb.fiscal_year = v_fiscal_year;
    IF v_band_count = 0 THEN
      RAISE EXCEPTION 'No PAYE tax bands are configured for fiscal year %.', v_fiscal_year USING ERRCODE = 'P0001';
    END IF;
    v_paye := 0;
    IF v_employee.tax_exempt IS NOT TRUE THEN
      FOR v_band IN
        SELECT tb.lower_bound, tb.upper_bound, tb.rate
        FROM public.tax_bands tb
        WHERE tb.business_id = p_business_id AND tb.fiscal_year = v_fiscal_year
        ORDER BY tb.band_number
      LOOP
        v_paye := COALESCE(v_paye, 0)
          + GREATEST(0, LEAST(v_taxable, COALESCE(v_band.upper_bound, v_taxable)) - v_band.lower_bound) * v_band.rate;
      END LOOP;
    ELSE
      v_paye := 0;
    END IF;
    v_paye := round(COALESCE(v_paye, 0), 2);
    SELECT pc.id INTO v_paye_component_id FROM public.pay_components pc
    WHERE pc.business_id = p_business_id AND pc.code = 'PAYE' AND pc.is_active IS TRUE;
    IF v_paye_component_id IS NOT NULL THEN
      v_details := v_details || jsonb_build_array(jsonb_build_object(
        'component_id', v_paye_component_id, 'amount', v_paye, 'is_earning', false
      ));
    END IF;

    IF v_other_deductions + v_paye > v_gross THEN
      RAISE EXCEPTION 'Deductions exceed gross pay for employee %.', v_employee.employee_number USING ERRCODE = '23514';
    END IF;
    v_net := round(v_gross - v_other_deductions - v_paye, 2);
    v_other_deductions := round(v_other_deductions + v_paye, 2);
    v_total_gross := v_total_gross + v_gross;
    v_total_deductions := v_total_deductions + v_other_deductions;
    v_total_net := v_total_net + v_net;
    v_total_employer_cost := v_total_employer_cost + v_gross + v_pension_employer;
    v_employee_count := v_employee_count + 1;

    INSERT INTO public.pay_run_lines (
      business_id, pay_run_id, employee_id, gross_pay, taxable_pay,
      total_deductions, net_pay, paye_amount, days_worked, status
    ) VALUES (
      p_business_id, v_run_id, v_employee.id, round(v_gross, 2), round(v_taxable, 2),
      round(v_other_deductions, 2), v_net, v_paye, v_days_worked, 'included'
    ) RETURNING id INTO v_line_id;

    INSERT INTO public.pay_run_component_details (business_id, pay_run_line_id, pay_component_id, amount, is_earning)
    SELECT p_business_id, v_line_id, (detail.value->>'component_id')::uuid,
           (detail.value->>'amount')::numeric, (detail.value->>'is_earning')::boolean
    FROM jsonb_array_elements(v_details) AS detail(value)
    WHERE (detail.value->>'amount')::numeric > 0
    ON CONFLICT (pay_run_line_id, pay_component_id) DO UPDATE
      SET amount = EXCLUDED.amount, is_earning = EXCLUDED.is_earning;

    v_paye := 0;
  END LOOP;

  UPDATE public.pay_runs
  SET status = 'calculated', total_gross = round(v_total_gross, 2),
      total_deductions = round(v_total_deductions, 2), total_net = round(v_total_net, 2),
      total_employer_cost = round(v_total_employer_cost, 2), employee_count = v_employee_count,
      calculated_by = auth.uid(), calculated_at = now(), updated_at = now()
  WHERE id = v_run_id AND business_id = p_business_id
  RETURNING * INTO v_run;

  SELECT COALESCE(jsonb_agg(
    to_jsonb(line) || jsonb_build_object('components', COALESCE((
      SELECT jsonb_agg(to_jsonb(detail) ORDER BY detail.id)
      FROM public.pay_run_component_details detail WHERE detail.pay_run_line_id = line.id
    ), '[]'::jsonb)) ORDER BY employee.last_name, employee.first_name
  ), '[]'::jsonb) INTO v_lines
  FROM public.pay_run_lines line
  JOIN public.employees employee ON employee.id = line.employee_id
  WHERE line.business_id = p_business_id AND line.pay_run_id = v_run_id;

  RETURN jsonb_build_object(
    'payRunId', v_run_id, 'employeeCount', v_employee_count,
    'totalGross', round(v_total_gross, 2), 'totalDeductions', round(v_total_deductions, 2),
    'totalNet', round(v_total_net, 2), 'lines', v_lines
  );
END;
$$;



-- ── 2. post_pay_run: one line per branch/department ─────────────────────────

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
    CASE WHEN COUNT(DISTINCT e.branch_id) = 1 THEN MIN(e.branch_id) END,
    CASE WHEN COUNT(DISTINCT e.department_id) = 1 THEN MIN(e.department_id) END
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

COMMENT ON FUNCTION public.post_pay_run(uuid) IS
  'Posts balanced functional-currency payroll with per-branch/department journal lines; requires a branch on every included employee; source_id is the native pay_run UUID and repeated calls return the existing posted entry.';


-- ── 3. post_financial_journal: preserve per-line dimensions ────────────────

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



COMMENT ON FUNCTION public.post_financial_journal(
  uuid, date, text, text, text, text, jsonb, text, numeric, uuid, uuid, text, text, text
) IS
  'SEC-01 command: the only client-reachable way to write a balanced journal entry. Enforces can_write_financial_data, >=2 lines, a balanced functional-currency total, tenant-owned accounts/currency/branch/department/dimensions and the period lock; idempotent on posting_key. Optional per-line branch_id/department_id are preserved for payroll and other dimensioned journals. Typed for BOTH journal_entries.source_id shapes (text in the repository schema, uuid in production).';

REVOKE ALL ON FUNCTION public.post_financial_journal(
  uuid, date, text, text, text, text, jsonb, text, numeric, uuid, uuid, text, text, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_financial_journal(
  uuid, date, text, text, text, text, jsonb, text, numeric, uuid, uuid, text, text, text
) TO authenticated, service_role;
