-- B-15 — Branch-bound payroll_manager isolation at the RLS boundary.
--
-- Before this migration every payroll table carried one tenant-level tier:
--   SELECT  public.can_view_payroll(business_id)
--   INSERT  public.can_write_payroll(business_id)
--   UPDATE  public.can_write_payroll(business_id)
--   DELETE  public.can_admin_business_data(business_id)
-- can_view_payroll / can_write_payroll admit owner, admin, accountant and
-- payroll_manager without consulting business_users.branch_id, so a
-- payroll_manager bound to one branch could read and write every branch's
-- salary, contract, pay-run line and leave data through PostgREST.
--
-- THE RULE THIS INSTALLS
--
--   * owner, admin and accountant are DEC-03 org-wide roles inside
--     public.can_access_branch(business_id, branch_id): they remain
--     organisation-wide even when their business_users.branch_id is set.
--   * A payroll_manager with business_users.branch_id NULL keeps the legacy
--     org-wide behaviour (can_access_branch's unlisted-role rule).
--   * A payroll_manager bound to a branch reaches only rows attributed to that
--     branch, and never an unassigned (branch_id IS NULL) row.
--
-- Branch attribution per table (no branch_id column exists on the child rows,
-- so the branch is resolved through the owning employee):
--
--   employees                    employees.branch_id (direct)
--   employee_contracts           employee_id -> employees.branch_id
--   employee_pay_components      employee_id -> employees.branch_id
--   leave_balances               employee_id -> employees.branch_id
--   leave_requests               employee_id -> employees.branch_id
--   pay_run_lines                employee_id -> employees.branch_id (write
--                                also requires the header to be branch-relevant,
--                                see pay_runs)
--   pay_run_component_details    pay_run_line_id -> pay_run_lines -> employee
--   employee_allowances (legacy) employee_id -> employees.branch_id
--   employee_deductions (legacy) employee_id -> employees.branch_id
--   payroll_employee_lines       employee_id -> employees.branch_id (write
--                                also requires the legacy header to be
--                                branch-relevant)
--   pay_runs                     at least one pay_run_line whose employee is
--                                attributed to the caller's branch; a header
--                                with no lines yet has no branch dimension and
--                                stays at the payroll-view tier
--   payroll_runs (legacy)        at least one payroll_employee_line whose
--                                employee is attributed to the caller's branch,
--                                with the same line-less rule
--
-- Inserting a pay_runs / payroll_runs header is left at the payroll-writer
-- tier: the header has no branch dimension and its lines do not exist yet.
-- Attribution is enforced on the lines as they are inserted, so a bound
-- manager can only ever assemble a run out of their own branch's employees.
-- The line-less clause is required for INSERT ... RETURNING (PostgREST's
-- representation): PostgreSQL evaluates the SELECT policy against the new row,
-- and a freshly inserted header has no lines to derive a branch from. Once the
-- first line exists the run is branch-relevant and every later read or update
-- goes through the line predicate.
--
-- Line writes also require the header to be branch-relevant, so a bound
-- manager cannot silently graft one of their own employees onto a run that
-- already belongs to another branch and so make that header (and its
-- aggregate totals) visible to their branch. A fresh, line-less header is
-- reachable by any payroll writer, which is exactly the draft-run case.
-- Hard DELETE stays owner/admin only (can_admin_business_data), as before.
--
-- Organisation-level payroll configuration has no branch dimension and keeps
-- its payroll-tier policies unchanged: pay_components, tax_bands, leave_types.
--
-- PAY-RUN COMMAND SEMANTICS (settled here, nothing widened)
--
-- calculate_pay_run, post_pay_run and reverse_pay_run keep their existing
-- can_write_business_data gate (15 roles; payroll_manager is deliberately not
-- one of them). A payroll_manager — branch-bound or not — therefore still
-- cannot create, calculate, post or reverse a whole-organisation pay run or a
-- branch-scoped one; no branch-scoped pay-run command is introduced. The one
-- direct write the UI performs, approving a calculated run (pay_runs UPDATE),
-- is limited by the UPDATE policy to runs that already include a line from the
-- manager's branch. A bound manager who could not see the run cannot approve it.
--
-- The four legacy tables (employee_allowances, employee_deductions,
-- payroll_runs, payroll_employee_lines) and paye_bands carried {public}-role
-- policies. They are rebuilt TO authenticated only: anon never held table
-- privileges on them and no new helper may be named from a PUBLIC-role policy
-- (the 20270206000000 sweep derives its anon allowlist from anon-applicable
-- policies). paye_bands has no branch dimension; its predicates are unchanged,
-- only the role list is narrowed.
--
-- Idempotent: create-or-replace helpers, DROP POLICY IF EXISTS for everything
-- recreated, static drop/create for paye_bands. No table, column, constraint
-- or row is changed, and no function existing before this file is redefined.

-- ── 1. Branch predicates for payroll rows ───────────────────────────────────
-- One security-definer predicate per attribution shape. Each one carries the
-- payroll view tier AND the DEC-03 branch scope, so the policy expressions stay
-- readable and the tier check can never be dropped by accident.

create or replace function public.can_access_payroll_employee(
  p_business_id uuid,
  p_employee_id uuid
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.employees e
    where e.id = p_employee_id
      and e.business_id = p_business_id
      and public.can_view_payroll(p_business_id)
      and public.can_access_branch(p_business_id, e.branch_id)
  );
$$;

comment on function public.can_access_payroll_employee(uuid, uuid) is
  'B-15: true when the caller holds the payroll view tier for the business and DEC-03 branch scope covers the employee''s branch. Org-wide payroll roles (owner, admin, accountant) and unbounded payroll_manager pass; a branch-bound payroll_manager passes only for an employee attributed to that branch.';

create or replace function public.can_access_payroll_line(
  p_business_id uuid,
  p_pay_run_line_id uuid
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.pay_run_lines l
    join public.employees e
      on e.id = l.employee_id
     and e.business_id = l.business_id
    where l.id = p_pay_run_line_id
      and l.business_id = p_business_id
      and public.can_view_payroll(p_business_id)
      and public.can_access_branch(p_business_id, e.branch_id)
  );
$$;

comment on function public.can_access_payroll_line(uuid, uuid) is
  'B-15: branch predicate for pay_run_component_details, resolved through pay_run_lines.employee_id to employees.branch_id.';

create or replace function public.can_access_payroll_run(
  p_business_id uuid,
  p_pay_run_id uuid
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.can_view_payroll(p_business_id)
     and (
       exists (
         select 1
         from public.pay_run_lines l
         join public.employees e
           on e.id = l.employee_id
          and e.business_id = l.business_id
         where l.pay_run_id = p_pay_run_id
           and l.business_id = p_business_id
           and public.can_access_branch(p_business_id, e.branch_id)
       )
       or not exists (
         select 1
         from public.pay_run_lines l
         where l.pay_run_id = p_pay_run_id
           and l.business_id = p_business_id
       )
     );
$$;

comment on function public.can_access_payroll_run(uuid, uuid) is
  'B-15: branch-relevance predicate for a pay_runs header — true when the caller holds the payroll view tier for the business and either at least one pay_run_line belongs to an employee attributed to the caller''s branch, or the header has no lines yet (no branch dimension; also what makes INSERT ... RETURNING pass).';

create or replace function public.can_access_payroll_legacy_run(
  p_business_id uuid,
  p_payroll_run_id uuid
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.can_view_payroll(p_business_id)
     and (
       exists (
         select 1
         from public.payroll_employee_lines l
         join public.employees e
           on e.id = l.employee_id
          and e.business_id = l.business_id
         where l.payroll_run_id = p_payroll_run_id
           and l.business_id = p_business_id
           and public.can_access_branch(p_business_id, e.branch_id)
       )
       or not exists (
         select 1
         from public.payroll_employee_lines l
         where l.payroll_run_id = p_payroll_run_id
           and l.business_id = p_business_id
       )
     );
$$;

comment on function public.can_access_payroll_legacy_run(uuid, uuid) is
  'B-15: branch-relevance predicate for a legacy payroll_runs header — true when the caller holds the payroll view tier for the business and either at least one payroll_employee_line belongs to an employee attributed to the caller''s branch, or the header has no lines yet.';

revoke all on function public.can_access_payroll_employee(uuid, uuid) from public, anon;
revoke all on function public.can_access_payroll_line(uuid, uuid) from public, anon;
revoke all on function public.can_access_payroll_run(uuid, uuid) from public, anon;
revoke all on function public.can_access_payroll_legacy_run(uuid, uuid) from public, anon;

grant execute on function public.can_access_payroll_employee(uuid, uuid) to authenticated, service_role;
grant execute on function public.can_access_payroll_line(uuid, uuid) to authenticated, service_role;
grant execute on function public.can_access_payroll_run(uuid, uuid) to authenticated, service_role;
grant execute on function public.can_access_payroll_legacy_run(uuid, uuid) to authenticated, service_role;

-- ── 2. Replace the payroll policy set on every branch-attributed table ──────
-- Same four policy names and the same four payroll-tier helper names the
-- previous set carried (so the tier assertions in payroll-rls.test.ts keep
-- holding), now AND-ed with the branch predicate for SELECT/INSERT/UPDATE.
-- org-level configuration tables (pay_components, tax_bands, leave_types) are
-- deliberately not in this list.

do $branch_policies$
declare
  v_table text;
  v_policy record;
  v_read_pred text;
  v_write_pred text;
  v_insert_pred text;
begin
  foreach v_table in array array[
    'employees',
    'employee_contracts',
    'employee_pay_components',
    'leave_balances',
    'leave_requests',
    'pay_run_lines',
    'pay_run_component_details',
    'pay_runs',
    'employee_allowances',
    'employee_deductions',
    'payroll_runs',
    'payroll_employee_lines'
  ] loop
    if v_table = 'employees' then
      v_read_pred := 'public.can_view_payroll(business_id) and public.can_access_branch(business_id, branch_id)';
      v_write_pred := 'public.can_write_payroll(business_id) and public.can_access_branch(business_id, branch_id)';
    elsif v_table = 'pay_run_lines' then
      v_read_pred := 'public.can_view_payroll(business_id) and public.can_access_payroll_employee(business_id, employee_id)';
      v_write_pred := 'public.can_write_payroll(business_id) and public.can_access_payroll_employee(business_id, employee_id) and public.can_access_payroll_run(business_id, pay_run_id)';
    elsif v_table = 'payroll_employee_lines' then
      v_read_pred := 'public.can_view_payroll(business_id) and public.can_access_payroll_employee(business_id, employee_id)';
      v_write_pred := 'public.can_write_payroll(business_id) and public.can_access_payroll_employee(business_id, employee_id) and public.can_access_payroll_legacy_run(business_id, payroll_run_id)';
    elsif v_table = 'pay_run_component_details' then
      v_read_pred := 'public.can_view_payroll(business_id) and public.can_access_payroll_line(business_id, pay_run_line_id)';
      v_write_pred := 'public.can_write_payroll(business_id) and public.can_access_payroll_line(business_id, pay_run_line_id)';
    elsif v_table = 'pay_runs' then
      v_read_pred := 'public.can_view_payroll(business_id) and public.can_access_payroll_run(business_id, id)';
      v_write_pred := 'public.can_write_payroll(business_id) and public.can_access_payroll_run(business_id, id)';
    elsif v_table = 'payroll_runs' then
      v_read_pred := 'public.can_view_payroll(business_id) and public.can_access_payroll_legacy_run(business_id, id)';
      v_write_pred := 'public.can_write_payroll(business_id) and public.can_access_payroll_legacy_run(business_id, id)';
    else
      -- employee_contracts, employee_pay_components, leave_balances,
      -- leave_requests, employee_allowances, employee_deductions:
      -- attributed through employee_id.
      v_read_pred := 'public.can_view_payroll(business_id) and public.can_access_payroll_employee(business_id, employee_id)';
      v_write_pred := 'public.can_write_payroll(business_id) and public.can_access_payroll_employee(business_id, employee_id)';
    end if;

    -- Header tables have no branch dimension until their lines exist; a header
    -- insert stays at the payroll-writer tier and its lines are branch-checked
    -- one by one.
    if v_table in ('pay_runs', 'payroll_runs') then
      v_insert_pred := 'public.can_write_payroll(business_id)';
    else
      v_insert_pred := v_write_pred;
    end if;

    execute format('alter table public.%I enable row level security', v_table);

    for v_policy in
      select policyname
      from pg_policies
      where schemaname = 'public' and tablename = v_table
    loop
      execute format('drop policy if exists %I on public.%I', v_policy.policyname, v_table);
    end loop;

    execute format(
      'create policy %I on public.%I for select to authenticated using (%s)',
      v_table || '_payroll_read', v_table, v_read_pred
    );
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (%s)',
      v_table || '_payroll_insert', v_table, v_insert_pred
    );
    execute format(
      'create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
      v_table || '_payroll_update', v_table, v_write_pred, v_write_pred
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.can_admin_business_data(business_id))',
      v_table || '_payroll_delete', v_table
    );

  end loop;
end
$branch_policies$;

-- ── 3. paye_bands: identical predicates, authenticated-only role list ───────
-- PAYE bands are business-wide reference data with no branch dimension. Only
-- the role list narrows from PUBLIC to authenticated; the predicates and the
-- policy names are unchanged.

drop policy if exists paye_bands_member_read on public.paye_bands;
create policy paye_bands_member_read on public.paye_bands
  for select to authenticated
  using (public.is_business_member(business_id));

drop policy if exists paye_bands_platform_admin_read on public.paye_bands;
create policy paye_bands_platform_admin_read on public.paye_bands
  for select to authenticated
  using (public.is_platform_admin(auth.uid()));

drop policy if exists paye_bands_writer_insert on public.paye_bands;
create policy paye_bands_writer_insert on public.paye_bands
  for insert to authenticated
  with check (public.can_write_business_data(business_id));

drop policy if exists paye_bands_writer_update on public.paye_bands;
create policy paye_bands_writer_update on public.paye_bands
  for update to authenticated
  using (public.can_write_business_data(business_id))
  with check (public.can_write_business_data(business_id));

drop policy if exists paye_bands_admin_delete on public.paye_bands;
create policy paye_bands_admin_delete on public.paye_bands
  for delete to authenticated
  using (public.can_admin_business_data(business_id));

-- ── 3b. Table privileges across the whole payroll surface ──────────────────
-- The legacy four and paye_bands carried {public}-role policies and, in the
-- repository-built schema, no client grant at all (production holds one for
-- authenticated). Align every payroll table: authenticated may read and write
-- (RLS is the boundary), anon and PUBLIC hold nothing, service_role keeps ALL.

do $payroll_grants$
declare
  v_table text;
begin
  foreach v_table in array array[
    'employees',
    'employee_contracts',
    'employee_pay_components',
    'leave_balances',
    'leave_requests',
    'pay_run_lines',
    'pay_run_component_details',
    'pay_runs',
    'employee_allowances',
    'employee_deductions',
    'payroll_runs',
    'payroll_employee_lines',
    'pay_components',
    'tax_bands',
    'leave_types',
    'paye_bands'
  ] loop
    execute format('revoke all on public.%I from public, anon', v_table);
    execute format('grant select, insert, update, delete on public.%I to authenticated', v_table);
    execute format('grant all on public.%I to service_role', v_table);
  end loop;
end
$payroll_grants$;

-- ── 4. Post-check: fail loudly rather than leave a half-open boundary ───────

do $postcheck$
declare
  v_bad text;
begin
  with expected(t) as (
    values
      ('employees'),
      ('employee_contracts'),
      ('employee_pay_components'),
      ('leave_balances'),
      ('leave_requests'),
      ('pay_run_lines'),
      ('pay_run_component_details'),
      ('pay_runs'),
      ('employee_allowances'),
      ('employee_deductions'),
      ('payroll_runs'),
      ('payroll_employee_lines')
  )
  select string_agg(e.t, ', ' order by e.t)
    into v_bad
    from expected e
   where (select count(*) from pg_policies p
           where p.schemaname = 'public' and p.tablename = e.t) <> 4
      or exists (select 1 from pg_policies p
                  where p.schemaname = 'public' and p.tablename = e.t
                    and p.roles <> array['authenticated']::name[]);

  if v_bad is not null then
    raise exception '20270228000000 post-check FAILED: payroll branch isolation policies missing or not authenticated-only on: %', v_bad;
  end if;

  if (select count(*) from pg_policies p
       where p.schemaname = 'public' and p.tablename = 'paye_bands') <> 5
     or exists (select 1 from pg_policies p
                 where p.schemaname = 'public' and p.tablename = 'paye_bands'
                   and p.roles <> array['authenticated']::name[]) then
    raise exception '20270228000000 post-check FAILED: paye_bands must carry exactly its five authenticated-only policies';
  end if;

  -- The organisation-wide configuration tables keep their payroll tier
  -- untouched: four authenticated policies each, no branch helper.
  with org_tables(t) as (
    values ('pay_components'), ('tax_bands'), ('leave_types')
  )
  select string_agg(o.t, ', ' order by o.t)
    into v_bad
    from org_tables o
   where (select count(*) from pg_policies p
           where p.schemaname = 'public' and p.tablename = o.t) <> 4
      or exists (select 1 from pg_policies p
                  where p.schemaname = 'public' and p.tablename = o.t
                    and (p.roles <> array['authenticated']::name[]
                         or coalesce(p.qual, '') || coalesce(p.with_check, '') ilike '%can_access_payroll%'));

  if v_bad is not null then
    raise exception '20270228000000 post-check FAILED: organisation-level payroll config tables must stay business-wide: %', v_bad;
  end if;

  -- Table privileges on all sixteen payroll tables: authenticated may read and
  -- write, anon and PUBLIC hold nothing.
  with all_tables(t) as (
    values
      ('employees'), ('employee_contracts'), ('employee_pay_components'),
      ('leave_balances'), ('leave_requests'), ('pay_run_lines'),
      ('pay_run_component_details'), ('pay_runs'), ('employee_allowances'),
      ('employee_deductions'), ('payroll_runs'), ('payroll_employee_lines'),
      ('pay_components'), ('tax_bands'), ('leave_types'), ('paye_bands')
  )
  select string_agg(a.t, ', ' order by a.t)
    into v_bad
    from all_tables a
   where not has_table_privilege('authenticated', 'public.' || a.t, 'SELECT')
      or not has_table_privilege('authenticated', 'public.' || a.t, 'INSERT')
      or not has_table_privilege('authenticated', 'public.' || a.t, 'UPDATE')
      or not has_table_privilege('authenticated', 'public.' || a.t, 'DELETE')
      or has_table_privilege('anon', 'public.' || a.t, 'SELECT')
      or has_table_privilege('anon', 'public.' || a.t, 'INSERT')
      or has_table_privilege('anon', 'public.' || a.t, 'UPDATE')
      or has_table_privilege('anon', 'public.' || a.t, 'DELETE');

  if v_bad is not null then
    raise exception '20270228000000 post-check FAILED: payroll table privileges are wrong on: %', v_bad;
  end if;
end
$postcheck$;
