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
--   pay_runs                     caller has no branch restriction, OR at least
--                                one pay_run_line and every line resolves to an
--                                employee in the caller's branch
--   payroll_runs (legacy)        caller has no branch restriction, OR at least
--                                one payroll_employee_line and every line
--                                resolves to an employee in the caller's branch
--
-- Org-wide roles and a branchless payroll_manager resolve to the same result:
-- can_access_branch(business_id, NULL) is true for the DEC-03 org-wide roles
-- (owner, admin, manager, accountant, auditor) and for an unlisted role whose
-- business_users.branch_id is NULL. The header predicates therefore add one
-- clause that the line-level helpers do not need: a header is readable and
-- updatable only when the caller itself has NO branch restriction, or when the
-- header has at least one line and EVERY line belongs to an employee the caller
-- can access. The second arm keeps a mixed-branch run hidden from a
-- branch-bound manager: a single foreign line in the run makes the header (and
-- its aggregate totals) invisible, and therefore unapprovable, to that
-- manager. A bound manager reaches only runs whose lines are all in their
-- branch.
--
-- Inserting a pay_runs / payroll_runs header is refused for a branch-bound
-- payroll_manager and left to the org-wide payroll writers: the header carries
-- no branch dimension of its own and the last line the run ever receives can
-- only be known after the fact, so any predicate that admitted a header insert
-- would also admit a header whose later lines are elsewhere. The header INSERT
-- WITH CHECK is public.can_write_payroll(business_id) AND
-- public.can_access_branch(business_id, NULL), which is true only for a caller
-- with no branch restriction (owner/admin/accountant, or an unbranched
-- payroll_manager). This is also why a branch-bound manager's offline-sync
-- insert of a payroll_runs row is denied here: the insert never reaches a
-- command wrapper. A bound manager calling calculate_pay_run is refused earlier,
-- with a sentence, by 20270228000001; a direct header insert gets the plain RLS
-- policy violation (42501) and the row is not created.
--
-- Line writes also require the header to be branch-relevant, so a bound
-- manager cannot silently graft one of their own employees onto a run that
-- already belongs to another branch and so make that header (and its
-- aggregate totals) visible to their branch. The line-level insert/update
-- predicates therefore carry the header predicate as well, and the header
-- predicate already fails for a header holding any foreign line. Hard DELETE
-- stays owner/admin only (can_admin_business_data), as before.
--
-- Organisation-level payroll configuration has no branch dimension and keeps
-- its payroll-tier policies unchanged: pay_components, tax_bands, leave_types.
--
-- PAY-RUN AND LEAVE COMMAND SEMANTICS (settled here, nothing widened)
--
-- The six payroll command RPCs replace their can_write_business_data gate with
-- the B-15 role matrix in the companion file 20270228000001. The tier itself is
-- never changed: r04-roles pins it to owner/admin/accountant plus the generic
-- writer roles and never to payroll_manager. The matrix is
--
--   calculate_pay_run / accrue_leave       owner, admin, accountant, or an
--                                          unbranched payroll_manager
--   post_pay_run / reverse_pay_run         owner, admin, accountant only
--   submit_leave_request / approve_leave   owner, admin, accountant, or a
--     _request                             payroll_manager inside branch scope
--
-- Every refusal is SQLSTATE 42501 raised before any target row is read (the
-- id-only commands resolve authority through the target row's business before
-- locking it, so a missing row and a forbidden row answer identically). The
-- command bodies are otherwise byte-identical to their effective definitions.
--
-- The direct write the UI performs, approving a calculated run (pay_runs
-- UPDATE), is limited by the UPDATE policy to a run with at least one line, all
-- of whose employees are in the manager's branch. A bound manager who cannot
-- see the run cannot approve it, and a run whose only line is in another
-- branch is not visible either.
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
       public.can_access_branch(p_business_id, null)
       or (
         exists (
           select 1
           from public.pay_run_lines l
           where l.pay_run_id = p_pay_run_id
             and l.business_id = p_business_id
         )
         and not exists (
           select 1
           from public.pay_run_lines l
           join public.employees e
             on e.id = l.employee_id
            and e.business_id = l.business_id
           where l.pay_run_id = p_pay_run_id
             and l.business_id = p_business_id
             and not public.can_access_branch(p_business_id, e.branch_id)
         )
       )
     );
$$;

comment on function public.can_access_payroll_run(uuid, uuid) is
  'B-15: branch predicate for a pay_runs header — true when the caller holds the payroll view tier for the business and either has no branch restriction (can_access_branch(business, NULL): DEC-03 org-wide roles and an unbound payroll_manager) or the header has at least one pay_run_line and every line belongs to an employee in the caller''s branch. A header with no lines yet is visible only to an unbound caller, and a header holding any foreign line is invisible to a bound one.';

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
       public.can_access_branch(p_business_id, null)
       or (
         exists (
           select 1
           from public.payroll_employee_lines l
           where l.payroll_run_id = p_payroll_run_id
             and l.business_id = p_business_id
         )
         and not exists (
           select 1
           from public.payroll_employee_lines l
           join public.employees e
             on e.id = l.employee_id
            and e.business_id = l.business_id
           where l.payroll_run_id = p_payroll_run_id
             and l.business_id = p_business_id
             and not public.can_access_branch(p_business_id, e.branch_id)
         )
       )
     );
$$;

comment on function public.can_access_payroll_legacy_run(uuid, uuid) is
  'B-15: branch predicate for a legacy payroll_runs header — true when the caller holds the payroll view tier for the business and either has no branch restriction (can_access_branch(business, NULL)) or the header has at least one payroll_employee_line and every line belongs to an employee in the caller''s branch.';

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

    -- Header tables have no branch dimension of their own, and the lines that
    -- would give it one do not exist yet. A branch-bound payroll_manager may
    -- therefore not insert a header directly: the WITH CHECK names the org-wide
    -- branch scope and the detailed refusal comes from the command wrapper
    -- (20270228000001) before PostgreSQL reaches this policy.
    if v_table in ('pay_runs', 'payroll_runs') then
      v_insert_pred := 'public.can_write_payroll(business_id) and public.can_access_branch(business_id, null)';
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
