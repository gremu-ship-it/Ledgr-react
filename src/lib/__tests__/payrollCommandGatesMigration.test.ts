import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = 'supabase/migrations/20270228000001_employee_branch_command_gates.sql';
const SQL = readFileSync(MIGRATION, 'utf8');

// Comments stripped before assertions so prose can never satisfy a contract.
const CODE = SQL.replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/--[^\n]*/g, ' ')
  .toLowerCase();

const COMMANDS = [
  'calculate_pay_run',
  'post_pay_run',
  'reverse_pay_run',
  'submit_leave_request',
  'approve_leave_request',
  'accrue_leave',
] as const;

/** Body of one CREATE OR REPLACE FUNCTION in the stripped source. */
function bodyOf(name: string): string {
  const start = CODE.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name} defined`).toBeGreaterThanOrEqual(0);
  const bodyStart = CODE.indexOf('as $$', start);
  const bodyEnd = CODE.indexOf('$$;', bodyStart);
  expect(bodyStart).toBeGreaterThan(start);
  expect(bodyEnd).toBeGreaterThan(bodyStart);
  return CODE.slice(bodyStart, bodyEnd);
}

describe('B-15 payroll command role gates migration contract', () => {
  it('is uniquely versioned, sits after the branch isolation migration and keeps the payroll slug rule', () => {
    const files = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort();
    const versions = files.map((f) => f.split('_')[0]);
    expect(versions.filter((v) => v === '20270228000001')).toHaveLength(1);
    expect(versions.indexOf('20270228000001')).toBe(versions.indexOf('20270228000000') + 1);
    // The newest file whose name contains "payroll" must stay the attribution
    // migration pinned elsewhere; this file's slug avoids the word.
    const payrollNamed = files.filter((f) => f.includes('payroll'));
    expect(payrollNamed[payrollNamed.length - 1]).toBe('20270106000000_payroll_branch_attribution.sql');
  });

  it('redefines exactly the six existing commands and creates nothing else', () => {
    const starts = [...CODE.matchAll(/create or replace function public\.([a-z_]+)\(/g)]
      .map((m) => m[1]);
    expect(starts.sort()).toEqual([...COMMANDS].sort());
    // Functions only: no table, policy, column or type is touched.
    expect(CODE).not.toMatch(/\bcreate\s+(?:or\s+replace\s+)?(?:table|policy|type|trigger|index)\b/);
    expect(CODE).not.toMatch(/\bdrop\s+(?:table|policy|function|type|trigger|index)\b/);
    expect(CODE).not.toMatch(/\balter\s+table\b/);
    expect(CODE).not.toMatch(/\balter\s+default\s+privileges\b/);
  });

  it('keeps every command SECURITY DEFINER with a pinned search_path and the original signature', () => {
    for (const name of COMMANDS) {
      const start = CODE.indexOf(`create or replace function public.${name}(`);
      const head = CODE.slice(start, CODE.indexOf('as $$', start));
      expect(head, `${name} security definer`).toContain('security definer');
      expect(head, `${name} search_path`).toContain('set search_path = public, pg_temp');
      expect(head, `${name} volatile`).toContain('volatile');
    }
    // Signatures other tests and callers depend on.
    expect(CODE).toContain('create or replace function public.calculate_pay_run(\n  p_business_id uuid,\n  p_period_start date,\n  p_period_end date,\n  p_pay_date date\n) returns jsonb');
    expect(CODE).toContain('create or replace function public.post_pay_run(p_pay_run_id uuid)\nreturns jsonb');
    expect(CODE).toContain('create or replace function public.reverse_pay_run(p_pay_run_id uuid)\nreturns jsonb');
    expect(CODE).toContain('p_total_days numeric,\n  p_reason text\n) returns jsonb');
    expect(CODE).toContain('create or replace function public.approve_leave_request(\n  p_request_id uuid,\n  p_approved boolean\n) returns jsonb');
    expect(CODE).toContain('create or replace function public.accrue_leave(p_business_id uuid, p_year int, p_month int)\nreturns jsonb');
  });

  it('replaces the generic writer gate with the B-15 role matrix and never edits the tier itself', () => {
    // The tier is untouched; it keeps excluding payroll_manager.
    expect(CODE).not.toContain('can_write_business_data');
    expect(CODE).not.toContain('create or replace function public.can_write_');

    // Whole-organisation commands: owner/admin/accountant, or an unbranched
    // payroll_manager.
    for (const name of ['calculate_pay_run', 'accrue_leave'] as const) {
      const body = bodyOf(name);
      expect(body, `${name} org-wide roles`).toContain("bu.role::text in ('owner', 'admin', 'accountant')");
      expect(body, `${name} branchless payroll_manager`).toContain("bu.role::text = 'payroll_manager' and bu.branch_id is null");
      expect(body, `${name} active membership`).toContain('bu.is_active');
      expect(body, `${name} caller identity`).toContain('bu.user_id = auth.uid()');
    }

    // Post and reverse: owner/admin/accountant only — payroll_manager absent.
    for (const name of ['post_pay_run', 'reverse_pay_run'] as const) {
      const body = bodyOf(name);
      expect(body, `${name} role list`).toContain("bu.role::text in ('owner', 'admin', 'accountant')");
      expect(body, `${name} excludes payroll_manager`).not.toContain("'payroll_manager'");
      expect(body, `${name} active membership`).toContain('bu.is_active');
    }

    // Leave submission: payroll_manager scoped through the employee's branch.
    const submit = bodyOf('submit_leave_request');
    expect(submit).toContain("bu.role::text in ('owner', 'admin', 'accountant')");
    expect(submit).toContain("bu.role::text = 'payroll_manager'");
    expect(submit).toContain('public.can_access_branch(');
    expect(submit).toContain('select e.branch_id from public.employees e');
    expect(submit).toContain('e.id = p_employee_id');
    expect(submit).toContain('e.business_id = p_business_id');

    // Leave approval: payroll_manager scoped through the request's employee.
    const approve = bodyOf('approve_leave_request');
    expect(approve).toContain("bu.role::text in ('owner', 'admin', 'accountant')");
    expect(approve).toContain("bu.role::text = 'payroll_manager'");
    expect(approve).toContain('public.can_access_branch(lr.business_id, e.branch_id)');
    expect(approve).toContain('e.id = lr.employee_id');
  });

  it('resolves authority before any target row is read or written, closing the P0002 oracle', () => {
    for (const [name, gateAnchor] of [
      ['post_pay_run', 'where r.id = p_pay_run_id'],
      ['reverse_pay_run', 'where r.id = p_pay_run_id'],
      ['approve_leave_request', 'where lr.id = p_request_id'],
    ] as const) {
      const body = bodyOf(name);
      const gate = body.indexOf("using errcode = '42501'");
      const lock = body.indexOf('for update');
      expect(gate, `${name} gate present`).toBeGreaterThanOrEqual(0);
      expect(lock, `${name} lock present`).toBeGreaterThan(gate);
      // The gate joins the target table by id instead of reading it first.
      expect(body).toContain(gateAnchor);
      expect(body.indexOf(gateAnchor), `${name} gate before lock`).toBeLessThan(lock);
    }
    for (const name of COMMANDS) {
      const body = bodyOf(name);
      const gate = body.indexOf("using errcode = '42501'");
      expect(gate, `${name} gate present`).toBeGreaterThanOrEqual(0);
      // The gate is the first BEGIN statement: nothing mutates before it.
      const firstWrite = Math.min(
        ...[
          body.indexOf('insert into public.'),
          body.indexOf('update public.'),
          body.indexOf('delete from public.'),
        ].filter((i) => i >= 0),
      );
      expect(gate, `${name} gate precedes first write`).toBeLessThan(firstWrite);
    }
  });

  it('stays closed to anon and PUBLIC and restates the grants for each command', () => {
    expect(CODE).not.toMatch(/grant\s+[^;]*\bto\b[^;]*\banon\b/);
    expect(CODE).not.toMatch(/grant\s+[^;]*\bto\s+public\b/);
    for (const signature of [
      'calculate_pay_run(uuid, date, date, date)',
      'post_pay_run(uuid)',
      'reverse_pay_run(uuid)',
      'submit_leave_request(uuid, uuid, uuid, date, date, numeric, text)',
      'approve_leave_request(uuid, boolean)',
      'accrue_leave(uuid, int, int)',
    ]) {
      expect(CODE).toContain(`revoke all on function public.${signature} from public, anon`);
      expect(CODE).toContain(`grant execute on function public.${signature} to authenticated, service_role`);
    }
  });

  it('preserves the pinned bodies of all six commands verbatim outside the gate', () => {
    // Strings other contract tests and the UI error translator pin.
    const calculate = bodyOf('calculate_pay_run');
    expect(calculate).toContain('has no branch assigned. assign a branch before calculating payroll.');
    expect(calculate).toContain("using errcode = '23502'");
    expect(calculate).toContain("'employeecount', v_employee_count");

    const post = bodyOf('post_pay_run');
    expect(post).toContain('assign a branch to every employee included in pay run % before posting.');
    expect(post).toContain('group by pc.gl_account_id, pc.code, e.branch_id, e.department_id');
    expect(post).toContain('posted_by = auth.uid()');
    expect(post).toContain("set status = 'posted'");
    expect(post).toContain('created_by');

    const reverse = bodyOf('reverse_pay_run');
    expect(reverse).toContain("v_run.status::text = 'reversed'");
    expect(reverse).toContain('this pay run has already been reversed.');
    expect(reverse).toContain("set status = 'reversed', reversed_by = v_reversal_je_id");
    expect(reverse).toContain('v_original_je.reversal_of is not null');

    const submit = bodyOf('submit_leave_request');
    expect(submit).toContain('end date must be on or after start date.');
    expect(submit).toContain('insufficient leave balance');
    expect(submit).toContain("'status', 'pending'");

    const approve = bodyOf('approve_leave_request');
    expect(approve).toContain('only pending leave requests can be approved or rejected.');
    expect(approve).toContain('used_days = used_days + v_request.total_days');
    expect(approve).toContain("status = 'rejected'");
    expect(approve).toContain('from public.leave_requests\n  where id = p_request_id\n  for update');

    const accrue = bodyOf('accrue_leave');
    expect(accrue).toContain('select e.id from public.employees e');
    expect(accrue).toContain('last_accrued_month is null or leave_balances.last_accrued_month < excluded.last_accrued_month');
  });
});
