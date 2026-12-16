-- B-15 — Role gates for the six payroll and leave commands.
--
-- 20270228000000 moved payroll reads and writes onto branch predicates, but
-- the command RPCs stayed on public.can_write_business_data(business_id): a
-- 15-role tier that deliberately excludes payroll_manager (r04-roles pins
-- that exclusion) and admits roles that have no business posting payroll
-- (supervisor, data_entry, warehouse_worker and so on). That left two gaps:
--
--   * a payroll_manager — branch-bound or not — could not calculate a run,
--     accrue leave, or submit/approve a leave request, because the generic
--     writer tier does not include the role; and
--   * every other role in the 15 could still post and reverse pay runs even
--     though the role matrix limits those two commands to owner, admin and
--     accountant.
--
-- THE MATRIX THIS INSTALLS (nothing is added to can_write_business_data)
--
--   calculate_pay_run        owner, admin, accountant, unbranched payroll_manager
--   accrue_leave            owner, admin, accountant, unbranched payroll_manager
--   post_pay_run            owner, admin, accountant
--   reverse_pay_run         owner, admin, accountant
--   submit_leave_request    owner, admin, accountant, payroll_manager within branch scope
--   approve_leave_request   owner, admin, accountant, payroll_manager within branch scope
--
-- "Unbranched payroll_manager" is business_users.branch_id IS NULL, the role
-- DEC-03 treats as organisation-wide (can_access_branch(business, NULL) is
-- true for it). A payroll_manager bound to a branch is refused on the two
-- whole-organisation commands and allowed on the two leave commands only for
-- employees inside their branch, evaluated through can_access_branch. Owner,
-- admin and accountant stay organisation-wide even when their membership row
-- carries a branch_id.
--
-- REFUSAL ORDER — NO P0002-VERSUS-42501 ORACLE
--
-- The three id-only commands (post_pay_run, reverse_pay_run,
-- approve_leave_request) resolve authority through the target row's business
-- BEFORE the row is read or locked: the gate is a membership join that yields
-- SQLSTATE 42501 for a missing row and a forbidden row alike. A caller without
-- authority therefore cannot tell an existing pay run or leave request from an
-- unknown id. The P0002 "not found" branches remain in the bodies for an
-- authorised caller only if the row disappears between the gate and the lock.
-- Each refusal raises 42501 before any INSERT, UPDATE or DELETE, so a refused
-- command mutates nothing.
--
-- Bodies are otherwise byte-identical to the effective definitions installed
-- by 20261206000000, 20261207000000, 20270218000000 and 20261224000004;
-- only the gate block differs. No new function is created (r07-corrections
-- enumerates every correction-shaped public name), no table, column or policy
-- is touched, and the anon/PUBLIC revocation is restated for each command.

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
  -- B-15 role matrix: owner, admin, accountant, or an unbranched
  -- payroll_manager. A branch-bound payroll_manager may not calculate a
  -- whole-organisation pay run. Checked before any pay-run row is read.
  IF NOT EXISTS (
    SELECT 1
      FROM public.business_users bu
     WHERE bu.business_id = p_business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active
       AND (
         bu.role::text IN ('owner', 'admin', 'accountant')
         OR (bu.role::text = 'payroll_manager' AND bu.branch_id IS NULL)
       )
  ) THEN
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
  -- B-15 gate: owner, admin or accountant only, resolved through the run's
  -- business before the row is read or locked. A caller without authority
  -- receives the same 42501 whether or not the run exists (no P0002-versus-
  -- 42501 oracle); payroll_manager and every other role are refused here.
  IF NOT EXISTS (
    SELECT 1
      FROM public.pay_runs r
      JOIN public.business_users bu
        ON bu.business_id = r.business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active
     WHERE r.id = p_pay_run_id
       AND bu.role::text IN ('owner', 'admin', 'accountant')
  ) THEN
    RAISE EXCEPTION 'You do not have permission to post payroll for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_run FROM public.pay_runs WHERE id = p_pay_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pay run % was not found.', p_pay_run_id USING ERRCODE = 'P0002'; END IF;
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
  -- B-15 gate: owner, admin or accountant only, resolved through the run's
  -- business before the row is read or locked, so a caller without authority
  -- gets the same 42501 whether or not the run exists (no P0002-versus-42501
  -- oracle).
  IF NOT EXISTS (
    SELECT 1
      FROM public.pay_runs r
      JOIN public.business_users bu
        ON bu.business_id = r.business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active
     WHERE r.id = p_pay_run_id
       AND bu.role::text IN ('owner', 'admin', 'accountant')
  ) THEN
    RAISE EXCEPTION 'You do not have permission to reverse payroll for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_run
  FROM public.pay_runs
  WHERE id = p_pay_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pay run % was not found.', p_pay_run_id USING ERRCODE = 'P0002';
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

CREATE OR REPLACE FUNCTION public.submit_leave_request(
  p_business_id uuid,
  p_employee_id uuid,
  p_leave_type_id uuid,
  p_start_date date,
  p_end_date date,
  p_total_days numeric,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request_id uuid;
  v_balance record;
  v_available numeric;
BEGIN
  -- B-15 role matrix: owner, admin, accountant, or a payroll_manager within
  -- their branch scope. The employee's branch is resolved without reading or
  -- locking a leave row; a bound payroll_manager may only submit for employees
  -- in their branch, and an unassigned or unknown employee is refused for them.
  IF NOT EXISTS (
    SELECT 1
      FROM public.business_users bu
     WHERE bu.business_id = p_business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active
       AND (
         bu.role::text IN ('owner', 'admin', 'accountant')
         OR (
           bu.role::text = 'payroll_manager'
           AND public.can_access_branch(
             p_business_id,
             (SELECT e.branch_id FROM public.employees e
               WHERE e.id = p_employee_id
                 AND e.business_id = p_business_id)
           )
         )
       )
  ) THEN
    RAISE EXCEPTION 'Permission denied.' USING ERRCODE = '42501';
  END IF;
  IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
    RAISE EXCEPTION 'End date must be on or after start date.' USING ERRCODE = '22023';
  END IF;
  IF p_total_days IS NULL OR p_total_days <= 0 THEN
    RAISE EXCEPTION 'Total days must be positive.' USING ERRCODE = '22023';
  END IF;

  -- Serialize checks against existing balances. A missing balance leaves the
  -- request pending; approval will re-check the available balance atomically.
  SELECT lb.entitled_days, lb.used_days, lb.carried_forward
  INTO v_balance
  FROM public.leave_balances lb
  WHERE lb.business_id = p_business_id
    AND lb.employee_id = p_employee_id
    AND lb.leave_type_id = p_leave_type_id
    AND lb.year = EXTRACT(YEAR FROM p_start_date)::int
  FOR UPDATE;

  IF FOUND THEN
    v_available := v_balance.entitled_days + v_balance.carried_forward - v_balance.used_days;
    IF p_total_days > v_available THEN
      RAISE EXCEPTION 'Insufficient leave balance. Available: % days, requested: % days.',
        v_available, p_total_days USING ERRCODE = '23514';
    END IF;
  END IF;

  INSERT INTO public.leave_requests (
    business_id, employee_id, leave_type_id, start_date, end_date, total_days, reason, status
  ) VALUES (
    p_business_id, p_employee_id, p_leave_type_id, p_start_date, p_end_date,
    p_total_days, p_reason, 'pending'
  ) RETURNING id INTO v_request_id;

  RETURN jsonb_build_object('requestId', v_request_id, 'status', 'pending');
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_leave_request(
  p_request_id uuid,
  p_approved boolean
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.leave_requests%ROWTYPE;
  v_balance public.leave_balances%ROWTYPE;
  v_available numeric;
BEGIN
  -- B-15 gate: authority is resolved through the request's business before the
  -- row is read or locked, so a caller without authority receives the same
  -- 42501 whether or not the request exists (no P0002-versus-42501 oracle).
  -- owner, admin and accountant are organisation-wide; a payroll_manager is
  -- limited to requests whose employee is in their branch.
  IF NOT EXISTS (
    SELECT 1
      FROM public.leave_requests lr
      JOIN public.employees e
        ON e.id = lr.employee_id
       AND e.business_id = lr.business_id
      JOIN public.business_users bu
        ON bu.business_id = lr.business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active
     WHERE lr.id = p_request_id
       AND (
         bu.role::text IN ('owner', 'admin', 'accountant')
         OR (
           bu.role::text = 'payroll_manager'
           AND public.can_access_branch(lr.business_id, e.branch_id)
         )
       )
  ) THEN
    RAISE EXCEPTION 'Permission denied.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_request
  FROM public.leave_requests
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Leave request not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending leave requests can be approved or rejected.' USING ERRCODE = '55000';
  END IF;
  IF p_approved IS NULL THEN
    RAISE EXCEPTION 'An approval decision is required.' USING ERRCODE = '22023';
  END IF;

  IF p_approved THEN
    SELECT * INTO v_balance
    FROM public.leave_balances
    WHERE business_id = v_request.business_id
      AND employee_id = v_request.employee_id
      AND leave_type_id = v_request.leave_type_id
      AND year = EXTRACT(YEAR FROM v_request.start_date)::int
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Insufficient leave balance. Available: 0 days, requested: % days.',
        v_request.total_days USING ERRCODE = '23514';
    END IF;
    v_available := v_balance.entitled_days + v_balance.carried_forward - v_balance.used_days;
    IF v_request.total_days > v_available THEN
      RAISE EXCEPTION 'Insufficient leave balance. Available: % days, requested: % days.',
        v_available, v_request.total_days USING ERRCODE = '23514';
    END IF;

    UPDATE public.leave_balances
    SET used_days = used_days + v_request.total_days
    WHERE id = v_balance.id;
    UPDATE public.leave_requests
    SET status = 'approved', approved_by = auth.uid(), approved_at = now(), updated_at = now()
    WHERE id = p_request_id;
  ELSE
    UPDATE public.leave_requests
    SET status = 'rejected', approved_by = auth.uid(), approved_at = now(), updated_at = now()
    WHERE id = p_request_id;
  END IF;

  RETURN jsonb_build_object(
    'requestId', p_request_id,
    'status', CASE WHEN p_approved THEN 'approved' ELSE 'rejected' END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accrue_leave(p_business_id uuid, p_year int, p_month int)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_month date;
  v_employee_count integer := 0;
  v_type_count integer := 0;
BEGIN
  -- B-15 role matrix: owner, admin, accountant, or an unbranched
  -- payroll_manager. Accrual covers the whole organisation, so a branch-bound
  -- payroll_manager is refused here before any leave row is read.
  IF NOT EXISTS (
    SELECT 1
      FROM public.business_users bu
     WHERE bu.business_id = p_business_id
       AND bu.user_id = auth.uid()
       AND bu.is_active
       AND (
         bu.role::text IN ('owner', 'admin', 'accountant')
         OR (bu.role::text = 'payroll_manager' AND bu.branch_id IS NULL)
       )
  ) THEN
    RAISE EXCEPTION 'You do not have permission to accrue leave for this business.' USING ERRCODE = '42501';
  END IF;
  IF p_year < 1900 OR p_month < 1 OR p_month > 12 THEN
    RAISE EXCEPTION 'A valid leave accrual year and month are required.' USING ERRCODE = '22023';
  END IF;
  v_month := make_date(p_year, p_month, 1);

  WITH active_employees AS (
    SELECT e.id FROM public.employees e
    WHERE e.business_id = p_business_id AND e.is_active IS TRUE
      AND e.status = 'active' AND e.deleted_at IS NULL
  ), active_types AS (
    SELECT lt.id, lt.annual_entitlement_days FROM public.leave_types lt
    WHERE lt.business_id = p_business_id AND lt.is_active IS TRUE
  ), accruals AS (
    SELECT e.id AS employee_id, lt.id AS leave_type_id, lt.annual_entitlement_days / 12 AS monthly_days
    FROM active_employees e CROSS JOIN active_types lt
  )
  INSERT INTO public.leave_balances (business_id, employee_id, leave_type_id, year, entitled_days, last_accrued_month)
  SELECT p_business_id, a.employee_id, a.leave_type_id, p_year, a.monthly_days, v_month
  FROM accruals a
  ON CONFLICT (business_id, employee_id, leave_type_id, year) DO UPDATE
  SET entitled_days = leave_balances.entitled_days + EXCLUDED.entitled_days,
      last_accrued_month = EXCLUDED.last_accrued_month
  WHERE leave_balances.last_accrued_month IS NULL OR leave_balances.last_accrued_month < EXCLUDED.last_accrued_month;

  SELECT COUNT(*) INTO v_employee_count FROM public.employees e
  WHERE e.business_id = p_business_id AND e.is_active IS TRUE AND e.status = 'active' AND e.deleted_at IS NULL;
  SELECT COUNT(*) INTO v_type_count FROM public.leave_types lt
  WHERE lt.business_id = p_business_id AND lt.is_active IS TRUE;
  RETURN jsonb_build_object('employeesProcessed', v_employee_count, 'leaveTypesProcessed', v_type_count);
END;
$$;

-- ── Privileges: unchanged — authenticated + service_role, never anon/PUBLIC ──
REVOKE ALL ON FUNCTION public.calculate_pay_run(uuid, date, date, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.calculate_pay_run(uuid, date, date, date) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.post_pay_run(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.post_pay_run(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.reverse_pay_run(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reverse_pay_run(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_leave_request(uuid, uuid, uuid, date, date, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.submit_leave_request(uuid, uuid, uuid, date, date, numeric, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.approve_leave_request(uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.approve_leave_request(uuid, boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.accrue_leave(uuid, int, int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accrue_leave(uuid, int, int) TO authenticated, service_role;
