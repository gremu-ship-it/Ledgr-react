import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const MIGRATION = '20270106000000_payroll_branch_attribution.sql';
const sql = readFileSync(`supabase/migrations/${MIGRATION}`, 'utf8');
const legacyApproval = readFileSync('src/dal/repositories/PayrollRepository.ts', 'utf8');
const remediation = readFileSync('scripts/database/remediate-payroll-branch-attribution.sql', 'utf8');

/**
 * Static contract for payroll branch attribution.
 *
 * The production incident was not a report-filter bug: post_pay_run() wrote
 * every payroll line with branch_id = NULL, so Branch Performance correctly
 * put the whole payroll under "Unassigned transactions". These assertions keep
 * the three write paths aligned:
 *   * calculate_pay_run() refuses an employee without a branch;
 *   * post_pay_run() inserts branch/department on every debit and credit;
 *   * post_financial_journal() preserves line-level dimensions for the legacy
 *     payroll approval path.
 */
describe('payroll branch attribution migration contract', () => {
  it('sits after the previous migration head and is the newest payroll change', () => {
    const versions = readdirSync('supabase/migrations')
      .filter((file) => file.endsWith('.sql'))
      .map((file) => file.split('_')[0])
      .sort();
    expect(versions.indexOf('20270106000000')).toBeGreaterThan(
      versions.indexOf('20270105000000'),
    );
    const newerPayroll = readdirSync('supabase/migrations')
      .filter((file) => file.endsWith('.sql') && file.includes('payroll'))
      .map((file) => file.split('_')[0])
      .sort();
    expect(newerPayroll[newerPayroll.length - 1]).toBe('20270106000000');
  });

  it('blocks calculation for an employee with no branch', () => {
    expect(sql).toMatch(/FUNCTION public\.calculate_pay_run/i);
    expect(sql).toContain('v_employee.branch_id IS NULL');
    expect(sql).toMatch(/has no branch assigned\. Assign a branch before calculating payroll/i);
    expect(sql).toContain("ERRCODE = '23502'");
  });

  it('posts every payroll debit and credit with the employee branch and department', () => {
    expect(sql).toMatch(/FUNCTION public\.post_pay_run/i);
    expect(sql).toContain('Assign a branch to every employee included in pay run');
    expect(sql).toContain('GROUP BY pc.gl_account_id, pc.code, e.branch_id, e.department_id');
    expect(sql).toContain('branch_id, department_id');
    expect(sql).toContain('v_line.branch_id, v_line.department_id');
    expect(sql).toMatch(/SELECT e\.branch_id, e\.department_id, SUM\(line\.net_pay\)/);
  });

  it('keeps the legacy approval path branch-mandatory and off expense accounts', () => {
    expect(legacyApproval).toContain('has no branch assigned. Assign a branch before approving payroll');
    expect(legacyApproval).toContain("configuredPensionAccount?.account_type !== 'liability'");
    expect(legacyApproval).toContain("findAccountByCode(run.business_id, '2132')");
    expect(legacyApproval).toContain('branch_id: total.branchId');
    expect(legacyApproval).toContain('department_id: total.departmentId');
  });

  it('ships a guarded, transactional backfill that never rewrites the posted header', () => {
    expect(remediation).toContain('alter table public.journal_lines disable trigger trg_prevent_posted_line_edit');
    expect(remediation).toContain('alter table public.journal_lines enable trigger trg_prevent_posted_line_edit');
    expect(remediation).toContain('Assign a branch before running this remediation');
    expect(remediation).toContain("a.account_type <> 'liability'");
    expect(remediation).not.toContain('update public.journal_entries');
  });

  it('preserves optional line dimensions through the journal command', () => {
    expect(sql).toMatch(/FUNCTION public\.post_financial_journal/i);
    expect(sql).toContain("v_line_branch_id := nullif(v_line->>'branch_id', '')::uuid");
    expect(sql).toContain("v_line_department_id := nullif(v_line->>'department_id', '')::uuid");
    expect(sql).toContain('names a branch outside this business');
    expect(sql).toContain("'branch_id', v_line_branch_id");
    expect(sql).toContain("'department_id', v_line_department_id");
    expect(sql).toContain('reconciled, branch_id, department_id');
    expect(sql).toContain("(v_line->>'branch_id')::uuid");
  });
});
