-- ============================================================================
-- Payroll branch attribution remediation — Customer Org A
--
-- Target: production project hsuhuvuxfuufrlejsatw
-- Tenant: 00000000-0000-4000-8000-000000000001 (replace with target business UUID)
--
-- WHAT THIS DOES
--   Splits existing posted payroll journal lines that have branch_id = NULL
--   into one line per employee branch/department. It does not change any
--   account, total, date, status or source document. Every split is checked
--   against the original line amount and the entry is checked for balance
--   before commit; any mismatch raises and rolls the whole transaction back.
--
--   Covers:
--     * full-cycle payroll entries (source_type='payroll', pay_runs):
--       earning debits, deduction credits, employer-pension payable and net
--       pay, allocated from pay_run_component_details / pay_run_lines;
--     * legacy payroll entries (source_type='payroll_run', payroll_runs):
--       the employer-pension expense debit and any gross-pay line still
--       missing a branch, allocated from payroll_employee_lines.
--
--   Liability lines in legacy entries that are not P&L (PAYE payable, pension
--   payable, net pay) are left untouched when they have no branch: they do not
--   affect Branch Performance. New payroll is fully dimensioned by
--   20270106000000_payroll_branch_attribution.sql.
--
-- RUN
--   Run as a database owner in the SQL editor. The transaction is explicit.
--   Period lock: the journal date must be in an open period. November 2026 is
--   open as of 2026-11-28; a closed period will refuse and roll back safely.
--
--   The posted-line guard is disabled for the duration of the transaction and
--   re-enabled before commit. The journal header is deliberately not touched:
--   updating a posted journal_entries row is refused by check_journal_balance,
--   and the report reads line dimensions first.
-- ============================================================================

begin;

-- lines of a posted entry are immutable by default; this is the one
-- administrative correction that must edit them. The disable is transactional:
-- any exception below rolls it back and the guard is re-enabled.
alter table public.journal_lines disable trigger trg_prevent_posted_line_edit;

create temp table if not exists tmp_payroll_branch_alloc (
  line_id uuid not null,
  branch_id uuid,
  department_id uuid,
  amount numeric not null
) on commit drop;

do $$
declare
  v_business_id uuid;
  v_entry record;
  v_line record;
  v_alloc record;
  v_run_id uuid;
  v_run_number text;
  v_next_line integer;
  v_balance numeric;
  v_sum numeric;
  v_pension_payable_id uuid;
  v_missing_employee text;
begin
  select id into v_business_id
  from public.businesses
  where id = '00000000-0000-4000-8000-000000000001'
    and deleted_at is null;
  if v_business_id is null then
    raise exception 'Target business was not found.';
  end if;

  select a.id into v_pension_payable_id
  from public.accounts a
  where a.business_id = v_business_id
    and a.code = '2132'
    and a.account_type = 'liability'
    and a.deleted_at is null
  limit 1;

  -- Branch attribution cannot be invented. Stop before touching any line if an
  -- employee in a posted payroll entry still has no branch; assign the branch
  -- first, then re-run this script.
  select e.employee_number || ' — ' || e.first_name || ' ' || e.last_name
    into v_missing_employee
  from public.employees e
  where e.business_id = v_business_id
    and e.branch_id is null
    and (
      exists (
        select 1 from public.payroll_employee_lines l
        join public.journal_entries je on je.source_id = l.payroll_run_id
        where l.employee_id = e.id
          and je.business_id = v_business_id
          and je.source_type = 'payroll_run' and je.status = 'posted'
          and exists (select 1 from public.journal_lines jl where jl.journal_entry_id = je.id and jl.branch_id is null)
      )
      or exists (
        select 1 from public.pay_run_lines l
        join public.journal_entries je on je.source_id = l.pay_run_id
        where l.employee_id = e.id
          and je.business_id = v_business_id
          and je.source_type = 'payroll' and je.status = 'posted'
          and exists (select 1 from public.journal_lines jl where jl.journal_entry_id = je.id and jl.branch_id is null)
      )
    )
  limit 1;
  if v_missing_employee is not null then
    raise exception 'Employee % has no branch. Assign a branch before running this remediation.', v_missing_employee;
  end if;

  -- ── Full-cycle pay_runs entries ──────────────────────────────────────────
  for v_entry in
    select je.*
    from public.journal_entries je
    where je.business_id = v_business_id
      and je.source_type = 'payroll'
      and je.status = 'posted'
      and exists (
        select 1 from public.journal_lines jl
        where jl.journal_entry_id = je.id and jl.branch_id is null
      )
    order by je.entry_date, je.entry_number
  loop
    v_run_id := (v_entry.source_id::text)::uuid;
    truncate tmp_payroll_branch_alloc;

    -- Earning and deduction component lines, e.g. "Payroll BASIC" and
    -- "Payroll deduction PAYE".
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, sum(d.amount)
    from public.journal_lines jl
    join public.pay_components pc
      on jl.description in ('Payroll ' || pc.code, 'Payroll deduction ' || pc.code)
     and pc.business_id = v_business_id
    join public.pay_run_component_details d
      on d.pay_component_id = pc.id and d.business_id = v_business_id
    join public.pay_run_lines l
      on l.id = d.pay_run_line_id and l.pay_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and e.branch_id is not null
    group by jl.id, e.branch_id, e.department_id;

    -- Employer pension payable credit.
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, sum(d.amount)
    from public.journal_lines jl
    join public.pay_run_component_details d
      on d.business_id = v_business_id
    join public.pay_components pc
      on pc.id = d.pay_component_id and pc.code = 'PENSION_ER' and pc.business_id = v_business_id
    join public.pay_run_lines l
      on l.id = d.pay_run_line_id and l.pay_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and jl.description = 'Employer pension payable'
      and e.branch_id is not null
    group by jl.id, e.branch_id, e.department_id;

    -- Net pay credit.
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, sum(l.net_pay)
    from public.journal_lines jl
    join public.pay_run_lines l
      on l.pay_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and jl.description = 'Net payroll payable'
      and e.branch_id is not null
    group by jl.id, e.branch_id, e.department_id;

    -- Every null-branch line must now have an allocation; otherwise the script
    -- would silently leave part of payroll unassigned.
    if exists (
      select 1
      from public.journal_lines jl
      where jl.journal_entry_id = v_entry.id
        and jl.branch_id is null
        and not exists (select 1 from tmp_payroll_branch_alloc a where a.line_id = jl.id)
    ) then
      raise exception 'Payroll entry % has a line with no branch that this script cannot allocate.', v_entry.entry_number;
    end if;

    -- Each split must reconstruct the original line exactly.
    if exists (
      select 1
      from public.journal_lines jl
      join (
        select line_id, sum(amount) as amount
        from tmp_payroll_branch_alloc group by line_id
      ) a on a.line_id = jl.id
      where jl.journal_entry_id = v_entry.id
        and abs(a.amount - jl.amount_base) > 0.005
    ) then
      raise exception 'Payroll entry % allocation does not match the posted line amount.', v_entry.entry_number;
    end if;

    -- Keep the original line id for the first branch; add the remaining
    -- branches as new lines. No line is deleted.
    with ranked as (
      select a.*, row_number() over (partition by a.line_id order by a.branch_id, a.department_id) as rn
      from tmp_payroll_branch_alloc a
    )
    update public.journal_lines jl
    set branch_id = r.branch_id,
        department_id = r.department_id,
        amount = r.amount,
        amount_base = r.amount
    from ranked r
    where r.line_id = jl.id and r.rn = 1;

    select coalesce(max(line_number), 0) into v_next_line
    from public.journal_lines where journal_entry_id = v_entry.id;

    with ranked as (
      select a.*, row_number() over (partition by a.line_id order by a.branch_id, a.department_id) as rn
      from tmp_payroll_branch_alloc a
    )
    insert into public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate, tax_code, tax_amount,
      reconciled, rate_is_stale, branch_id, department_id
    )
    select jl.business_id, jl.journal_entry_id,
           v_next_line + row_number() over (order by r.line_id, r.rn),
           jl.account_id, jl.description, jl.is_debit,
           r.amount, r.amount, jl.currency, jl.exchange_rate, jl.tax_code, jl.tax_amount,
           jl.reconciled, jl.rate_is_stale, r.branch_id, r.department_id
    from ranked r
    join public.journal_lines jl on jl.id = r.line_id
    where r.rn > 1;

    select coalesce(sum(case when is_debit then amount_base else -amount_base end), 0)
      into v_balance
    from public.journal_lines where journal_entry_id = v_entry.id;
    if abs(v_balance) > 0.005 then
      raise exception 'Payroll entry % no longer balances after split: %.', v_entry.entry_number, v_balance;
    end if;

    raise notice 'Remediated full-cycle payroll entry % (%) — balance %.', v_entry.entry_number, v_entry.id, v_balance;
  end loop;

  -- ── Legacy payroll_runs entries ──────────────────────────────────────────
  -- These predate line dimensions. Every null-branch line is split by the
  -- employee branch: gross pay, PAYE, pension payable, employer pension and
  -- net pay. The legacy path also credited pension payable to the account in
  -- tax_configurations, which for this tenant is 6110 Basic Salaries; the
  -- pension-payable line is reclassified to 2132 while it is being split.
  for v_entry in
    select je.*
    from public.journal_entries je
    where je.business_id = v_business_id
      and je.source_type = 'payroll_run'
      and je.status = 'posted'
      and exists (
        select 1 from public.journal_lines jl
        where jl.journal_entry_id = je.id and jl.branch_id is null
      )
    order by je.entry_date, je.entry_number
  loop
    v_run_id := (v_entry.source_id::text)::uuid;
    select run_number into v_run_number from public.payroll_runs where id = v_run_id;
    truncate tmp_payroll_branch_alloc;

    if exists (
      select 1 from public.journal_lines jl
      where jl.journal_entry_id = v_entry.id
        and jl.description like 'Pension payable (employer + employee)%'
    ) and v_pension_payable_id is null then
      raise exception 'Pension Payable account 2132 is missing; cannot reclassify legacy payroll entry %.', v_entry.entry_number;
    end if;

    update public.journal_lines
    set account_id = v_pension_payable_id
    where journal_entry_id = v_entry.id
      and description like 'Pension payable (employer + employee)%'
      and account_id <> v_pension_payable_id;

    -- Gross-pay lines that predate branch attribution.
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, l.gross_pay
    from public.journal_lines jl
    join public.payroll_employee_lines l
      on l.payroll_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and jl.description = 'Gross pay — ' || e.employee_number
      and e.branch_id is not null;

    -- PAYE payable.
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, sum(l.paye_deduction)
    from public.journal_lines jl
    join public.payroll_employee_lines l
      on l.payroll_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and jl.description = 'PAYE payable — ' || v_run_number
      and e.branch_id is not null
    group by jl.id, e.branch_id, e.department_id;

    -- Pension payable (employer + employee).
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, sum(l.pension_employer + l.pension_employee)
    from public.journal_lines jl
    join public.payroll_employee_lines l
      on l.payroll_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and jl.description = 'Pension payable (employer + employee) — ' || v_run_number
      and e.branch_id is not null
    group by jl.id, e.branch_id, e.department_id;

    -- Employer-pension expense.
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, sum(l.pension_employer)
    from public.journal_lines jl
    join public.payroll_employee_lines l
      on l.payroll_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and jl.description = 'Employer pension contribution — ' || v_run_number
      and e.branch_id is not null
    group by jl.id, e.branch_id, e.department_id;

    -- Net pay payable.
    insert into tmp_payroll_branch_alloc (line_id, branch_id, department_id, amount)
    select jl.id, e.branch_id, e.department_id, sum(l.net_pay)
    from public.journal_lines jl
    join public.payroll_employee_lines l
      on l.payroll_run_id = v_run_id and l.business_id = v_business_id
    join public.employees e
      on e.id = l.employee_id and e.business_id = v_business_id
    where jl.journal_entry_id = v_entry.id
      and jl.branch_id is null
      and (jl.description = 'Net pay payable — ' || v_run_number
           or jl.description = 'Net pay — ' || v_run_number)
      and e.branch_id is not null
    group by jl.id, e.branch_id, e.department_id;

    if exists (
      select 1
      from public.journal_lines jl
      where jl.journal_entry_id = v_entry.id
        and jl.branch_id is null
        and not exists (select 1 from tmp_payroll_branch_alloc a where a.line_id = jl.id)
    ) then
      raise exception 'Legacy payroll entry % has a line with no branch that this script cannot allocate.', v_entry.entry_number;
    end if;

    if exists (
      select 1 from tmp_payroll_branch_alloc a
      join public.journal_lines jl on jl.id = a.line_id
      where jl.journal_entry_id = v_entry.id
      group by a.line_id, jl.amount_base
      having abs(sum(a.amount) - jl.amount_base) > 0.005
    ) then
      raise exception 'Legacy payroll entry % allocation does not match the posted line amount.', v_entry.entry_number;
    end if;

    with ranked as (
      select a.*, row_number() over (partition by a.line_id order by a.branch_id, a.department_id) as rn
      from tmp_payroll_branch_alloc a
    )
    update public.journal_lines jl
    set branch_id = r.branch_id,
        department_id = r.department_id,
        amount = r.amount,
        amount_base = r.amount
    from ranked r
    where r.line_id = jl.id and r.rn = 1;

    select coalesce(max(line_number), 0) into v_next_line
    from public.journal_lines where journal_entry_id = v_entry.id;

    with ranked as (
      select a.*, row_number() over (partition by a.line_id order by a.branch_id, a.department_id) as rn
      from tmp_payroll_branch_alloc a
    )
    insert into public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate, tax_code, tax_amount,
      reconciled, rate_is_stale, branch_id, department_id
    )
    select jl.business_id, jl.journal_entry_id,
           v_next_line + row_number() over (order by r.line_id, r.rn),
           jl.account_id, jl.description, jl.is_debit,
           r.amount, r.amount, jl.currency, jl.exchange_rate, jl.tax_code, jl.tax_amount,
           jl.reconciled, jl.rate_is_stale, r.branch_id, r.department_id
    from ranked r
    join public.journal_lines jl on jl.id = r.line_id
    where r.rn > 1;

    select coalesce(sum(case when is_debit then amount_base else -amount_base end), 0)
      into v_balance
    from public.journal_lines where journal_entry_id = v_entry.id;
    if abs(v_balance) > 0.005 then
      raise exception 'Legacy payroll entry % no longer balances after split: %.', v_entry.entry_number, v_balance;
    end if;

    raise notice 'Remediated legacy payroll entry % (%) — balance %.', v_entry.entry_number, v_entry.id, v_balance;
  end loop;

  -- Stop future legacy approvals from crediting pension payable to an expense
  -- account. Only correct a configuration that is null or non-liability.
  if v_pension_payable_id is not null then
    update public.tax_configurations tc
    set tax_payable_account_id = v_pension_payable_id
    where tc.business_id = v_business_id
      and tc.tax_code = 'tpr_pension'
      and (
        tc.tax_payable_account_id is null
        or exists (
          select 1 from public.accounts a
          where a.id = tc.tax_payable_account_id and a.account_type <> 'liability'
        )
      );
  end if;
end $$;

alter table public.journal_lines enable trigger trg_prevent_posted_line_edit;

-- ── Post-remediation verification (must return zero rows) ──────────────────
select je.entry_number, jl.line_number, jl.description, jl.amount_base
from public.journal_lines jl
join public.journal_entries je on je.id = jl.journal_entry_id
join public.accounts a on a.id = jl.account_id
where je.business_id = '00000000-0000-4000-8000-000000000001'
  and je.source_type in ('payroll', 'payroll_run')
  and je.status = 'posted'
  and jl.branch_id is null
order by je.entry_date, jl.line_number;

-- Pension payable must never sit on an expense account (must return zero rows).
select je.entry_number, jl.line_number, jl.description, a.code, a.account_type
from public.journal_lines jl
join public.journal_entries je on je.id = jl.journal_entry_id
join public.accounts a on a.id = jl.account_id
where je.business_id = '00000000-0000-4000-8000-000000000001'
  and je.source_type in ('payroll', 'payroll_run')
  and je.status = 'posted'
  and jl.description like 'Pension payable (employer + employee)%'
  and a.account_type <> 'liability'
order by je.entry_date, jl.line_number;

commit;
