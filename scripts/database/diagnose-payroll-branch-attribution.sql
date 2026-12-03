-- ============================================================================
-- Payroll branch attribution diagnostics
--
-- Read-only. Run each query in the Supabase SQL editor (production project
-- hsuhuvuxfuufrlejsatw) or psql. Tenant is resolved by name; replace the
-- literal if the legal name differs.
--
-- Symptom: payroll expense is absent from every branch in Branch Performance
-- and appears in the "Unassigned transactions" row.
-- ============================================================================

-- ── a) Tenant id ────────────────────────────────────────────────────────────
select id, name, operating_models, plan_tier, base_currency
from public.businesses
where name ilike '%Eagle Nova Horizon%'
  and deleted_at is null;

-- ── b) Latest payroll runs in both payroll engines ─────────────────────────
-- Full-cycle engine (pay_runs / post_pay_run)
select 'pay_runs' as engine, id, period_start, period_end, pay_date,
       status::text, total_gross, total_net, journal_entry_id, created_at
from public.pay_runs
where business_id = '93851ac2-73ac-4241-b462-ec8d9d663f8b'
order by created_at desc
limit 5;

-- Legacy engine (payroll_runs / PayrollRepository.approve)
select 'payroll_runs' as engine, id, run_number, period_start, period_end,
       pay_date, status::text, total_gross, total_net, journal_entry_id, created_at
from public.payroll_runs
where business_id = '93851ac2-73ac-4241-b462-ec8d9d663f8b'
order by created_at desc
limit 5;

-- ── c) Payroll journals: line-level branch coverage ────────────────────────
select je.id as journal_entry_id, je.entry_number, je.source_type, je.source_id,
       je.entry_date, je.branch_id as header_branch,
       count(jl.id) as lines,
       count(*) filter (where jl.branch_id is null) as lines_without_branch,
       count(*) filter (where a.account_subtype = 'operating_expense') as expense_lines,
       count(*) filter (where a.account_subtype = 'operating_expense'
                          and jl.branch_id is null) as expense_lines_without_branch,
       round(sum(case when jl.is_debit then jl.amount_base else -jl.amount_base end), 2) as net_debit
from public.journal_entries je
join public.journal_lines jl on jl.journal_entry_id = je.id
join public.accounts a on a.id = jl.account_id
where je.business_id = '93851ac2-73ac-4241-b462-ec8d9d663f8b'
  and je.source_type in ('payroll', 'payroll_run')
group by je.id, je.entry_number, je.source_type, je.source_id, je.entry_date, je.branch_id
order by je.entry_date desc;

-- ── d) The latest full-cycle payroll journal in detail ─────────────────────
select jl.line_number, jl.description, a.code, a.name, a.account_subtype,
       jl.is_debit, jl.amount_base, jl.branch_id, b.name as branch_name,
       jl.department_id
from public.journal_lines jl
join public.accounts a on a.id = jl.account_id
left join public.branches b on b.id = jl.branch_id
where jl.journal_entry_id = 'b0c995c4-c9b8-49a2-8c45-282a4699120e'
order by jl.line_number;

-- ── e) Employees included in the latest full-cycle run and their branches ───
select e.employee_number, e.first_name, e.last_name, e.status,
       e.branch_id, b.name as branch_name, e.department_id,
       l.gross_pay, l.paye_amount, l.net_pay
from public.pay_run_lines l
join public.employees e on e.id = l.employee_id
left join public.branches b on b.id = e.branch_id
where l.pay_run_id = '8aba42a0-d5fa-44ff-bf5d-068a2eab8a19'
order by e.last_name, e.first_name;

-- ── f) Branch P&L expense allocation for November 2026 ─────────────────────
select coalesce(jl.branch_id, je.branch_id) as branch_id,
       coalesce(b.name, 'Unassigned') as branch_name,
       a.account_subtype,
       round(sum(case when jl.is_debit then jl.amount_base else -jl.amount_base end), 2) as signed_amount
from public.journal_lines jl
join public.journal_entries je on je.id = jl.journal_entry_id
join public.accounts a on a.id = jl.account_id
left join public.branches b on b.id = coalesce(jl.branch_id, je.branch_id)
where jl.business_id = '93851ac2-73ac-4241-b462-ec8d9d663f8b'
  and je.entry_date between '2026-11-01' and '2026-11-30'
  and je.status = 'posted'
  and je.reversal_of is null
  and a.account_subtype = 'operating_expense'
group by 1, 2, 3
order by 2, 3;

-- ── g) Secondary finding: pension payable must not point at an expense ──────
-- The legacy approval path credits tax_configurations.tax_payable_account_id.
-- For this tenant it points at 6110 Basic Salaries, so the October pension
-- credit reduced salary expense instead of crediting 2132 Pension Payable.
select tc.tax_code, tc.name, tc.tax_payable_account_id,
       a.code as payable_code, a.name as payable_name, a.account_type
from public.tax_configurations tc
left join public.accounts a on a.id = tc.tax_payable_account_id
where tc.business_id = '93851ac2-73ac-4241-b462-ec8d9d663f8b'
order by tc.tax_code;
