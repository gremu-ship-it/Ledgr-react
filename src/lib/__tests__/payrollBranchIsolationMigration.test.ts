import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = 'supabase/migrations/20270228000000_employee_branch_isolation_rls.sql';
const SQL = readFileSync(MIGRATION, 'utf8');

// Comments stripped before assertions so prose can never satisfy a contract.
const CODE = SQL.replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/--[^\n]*/g, ' ')
  .toLowerCase();

const BRANCH_TABLES = [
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
] as const;
const ORG_TABLES = ['pay_components', 'tax_bands', 'leave_types'] as const;
const HELPERS = [
  'can_access_payroll_employee',
  'can_access_payroll_line',
  'can_access_payroll_run',
  'can_access_payroll_legacy_run',
] as const;

describe('B-15 payroll branch isolation migration contract', () => {
  it('is uniquely versioned, sorts after the previous head and keeps the payroll slug rule', () => {
    const files = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
    const versions = files.map((f) => f.split('_')[0]);
    expect(versions.filter((v) => v === '20270228000000')).toHaveLength(1);
    expect(versions.indexOf('20270228000000')).toBe(versions.indexOf('20270227000000') + 1);
    // The newest file whose name contains "payroll" must stay the attribution
    // migration pinned by payrollBranchAttributionMigration.test.ts; this
    // file's name therefore avoids the word.
    const payrollNamed = files.filter((f) => f.includes('payroll'));
    expect(payrollNamed[payrollNamed.length - 1]).toBe('20270106000000_payroll_branch_attribution.sql');
  });

  it('defines the four branch predicates as stable security definer helpers, closed to anon', () => {
    for (const helper of HELPERS) {
      expect(CODE, `${helper} defined`).toContain(
        `create or replace function public.${helper}(`,
      );
    }
    // Every helper body: stable + security definer + pinned search_path.
    for (const helper of HELPERS) {
      const start = CODE.indexOf(`create or replace function public.${helper}(`);
      const end = CODE.indexOf('$$;', start);
      const body = CODE.slice(start, end);
      expect(body, `${helper} stable`).toContain('stable');
      expect(body, `${helper} security definer`).toContain('security definer');
      expect(body, `${helper} search_path`).toContain('set search_path = public, pg_temp');
      expect(body, `${helper} view tier`).toContain('public.can_view_payroll(p_business_id)');
    }
    for (const helper of HELPERS) {
      expect(CODE).toContain(
        `revoke all on function public.${helper}(uuid, uuid) from public, anon;`,
      );
      expect(CODE).toContain(
        `grant execute on function public.${helper}(uuid, uuid) to authenticated, service_role;`,
      );
    }
    // No anon or PUBLIC grant anywhere in the file.
    expect(CODE).not.toMatch(/grant\s+[^;]*\bto\b[^;]*\banon\b/);
    expect(CODE).not.toMatch(/grant\s+[^;]*\bto\s+public\b/);
    expect(CODE).not.toMatch(/alter\s+default\s+privileges/);
  });

  it('derives branch scope through can_access_branch and the owning employee, never through a raw subquery on employees inside employees policy', () => {
    const employeeHelper = CODE.slice(
      CODE.indexOf('create or replace function public.can_access_payroll_employee('),
      CODE.indexOf('create or replace function public.can_access_payroll_line('),
    );
    expect(employeeHelper).toContain('public.can_access_branch(p_business_id, e.branch_id)');
    expect(employeeHelper).toContain('e.business_id = p_business_id');

    const lineHelper = CODE.slice(
      CODE.indexOf('create or replace function public.can_access_payroll_line('),
      CODE.indexOf('create or replace function public.can_access_payroll_run('),
    );
    expect(lineHelper).toContain('from public.pay_run_lines l');
    expect(lineHelper).toContain('join public.employees e');
    expect(lineHelper).toContain('l.id = p_pay_run_line_id');

    const runHelper = CODE.slice(
      CODE.indexOf('create or replace function public.can_access_payroll_run('),
      CODE.indexOf('create or replace function public.can_access_payroll_legacy_run('),
    );
    expect(runHelper).toContain('l.pay_run_id = p_pay_run_id');
    expect(runHelper).toContain('not exists');
    expect(runHelper).toContain('public.can_access_branch(p_business_id, e.branch_id)');

    const legacyHelper = CODE.slice(
      CODE.indexOf('create or replace function public.can_access_payroll_legacy_run('),
      CODE.indexOf('comment on function public.can_access_payroll_legacy_run'),
    );
    expect(legacyHelper).toContain('from public.payroll_employee_lines l');
    expect(legacyHelper).toContain('l.payroll_run_id = p_payroll_run_id');
  });

  it('rewrites exactly the branch-attributed tables through the guarded dynamic loop', () => {
    const loop = CODE.slice(
      CODE.indexOf('do $branch_policies$'),
      CODE.indexOf('$branch_policies$;'),
    );
    expect(loop).toContain('alter table public.%i enable row level security');
    expect(loop).toContain('from pg_policies');
    expect(loop).toContain("execute format('drop policy if exists %i on public.%i'");
    for (const table of BRANCH_TABLES) {
      expect(loop, `${table} in branch loop`).toContain(`'${table}'`);
    }
    for (const table of ORG_TABLES) {
      expect(loop, `${table} excluded from branch loop`).not.toContain(`'${table}'`);
    }
    expect(loop).toContain("|| '_payroll_read'");
    expect(loop).toContain("|| '_payroll_insert'");
    expect(loop).toContain("|| '_payroll_update'");
    expect(loop).toContain("|| '_payroll_delete'");
    expect(loop).toContain('to authenticated');
    // The payroll tier helper names stay in every predicate (payroll-rls T3).
    expect(loop).toContain('public.can_view_payroll(business_id)');
    expect(loop).toContain('public.can_write_payroll(business_id)');
    expect(loop).toContain('public.can_admin_business_data(business_id)');
    // employees is the one direct column predicate; every other table uses a helper.
    expect(loop).toContain(
      'public.can_view_payroll(business_id) and public.can_access_branch(business_id, branch_id)',
    );
    expect(loop).toContain(
      'public.can_write_payroll(business_id) and public.can_access_branch(business_id, branch_id)',
    );
    // Header tables: insert stays at the payroll-writer tier; select/update use
    // the run predicate; line writes require the header to be branch-relevant.
    expect(loop).toContain("if v_table in ('pay_runs', 'payroll_runs') then");
    expect(loop).toContain('public.can_access_payroll_run(business_id, id)');
    expect(loop).toContain('public.can_access_payroll_legacy_run(business_id, id)');
    expect(loop).toContain(
      'public.can_access_payroll_employee(business_id, employee_id) and public.can_access_payroll_run(business_id, pay_run_id)',
    );
    expect(loop).toContain(
      'public.can_access_payroll_employee(business_id, employee_id) and public.can_access_payroll_legacy_run(business_id, payroll_run_id)',
    );
    expect(loop).toContain(
      'public.can_access_payroll_line(business_id, pay_run_line_id)',
    );
    // Hard delete stays owner/admin only on every table in the loop (the loop
    // carries a single delete predicate).
    expect(loop.match(/for delete to authenticated using \(public\.can_admin_business_data\(business_id\)\)/g))
      .toHaveLength(1);
  });

  it('moves paye_bands to authenticated-only policies with its predicates intact', () => {
    for (const name of [
      'paye_bands_member_read',
      'paye_bands_platform_admin_read',
      'paye_bands_writer_insert',
      'paye_bands_writer_update',
      'paye_bands_admin_delete',
    ]) {
      expect(CODE).toContain(`drop policy if exists ${name} on public.paye_bands;`);
      expect(CODE).toContain(`create policy ${name} on public.paye_bands`);
    }
    expect(CODE).toMatch(
      /create policy paye_bands_member_read on public\.paye_bands\s+for select to authenticated\s+using \(public\.is_business_member\(business_id\)\);/,
    );
    // Predicate bodies are unchanged.
    const bands = CODE.slice(CODE.indexOf('drop policy if exists paye_bands_member_read'));
    expect(bands).toContain('public.is_business_member(business_id)');
    expect(bands).toContain('public.is_platform_admin(auth.uid())');
    expect(bands).toContain('public.can_write_business_data(business_id)');
    expect(bands).toContain('public.can_admin_business_data(business_id)');
    // No PUBLIC role left on any recreated policy.
    expect(bands).not.toMatch(/create policy[^;]*on public\.paye_bands[^;]*\bto public\b/);
  });

  it('aligns table privileges on all sixteen payroll tables and never touches other tables', () => {
    const grants = CODE.slice(CODE.indexOf('do $payroll_grants$'), CODE.indexOf('$payroll_grants$;'));
    for (const table of [...BRANCH_TABLES, ...ORG_TABLES, 'paye_bands']) {
      expect(grants, `${table} in grant loop`).toContain(`'${table}'`);
    }
    expect(grants.match(/revoke all on public\.%i from public, anon/g)).toHaveLength(1);
    expect(grants.match(/grant select, insert, update, delete on public\.%i to authenticated/g))
      .toHaveLength(1);
    expect(grants.match(/grant all on public\.%i to service_role/g)).toHaveLength(1);
    // The migrate file never redefines a function that predates it.
    for (const existing of ['can_view_payroll', 'can_write_payroll', 'can_access_branch', 'can_admin_business_data']) {
      expect(CODE).not.toMatch(new RegExp(`create or replace function public\\.${existing}\\(`));
    }
  });

  it('post-checks fail loudly on a half-applied boundary', () => {
    expect(CODE).toContain('do $postcheck$');
    expect(CODE).toContain('raise exception \'20270228000000 post-check failed');
    expect(CODE).toContain("p.roles <> array['authenticated']::name[]");
    expect(CODE).toContain('has_table_privilege(\'anon\'');
    expect(CODE).toContain('has_table_privilege(\'authenticated\'');
  });
});
