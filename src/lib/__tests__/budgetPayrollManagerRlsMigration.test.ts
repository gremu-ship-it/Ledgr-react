import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = 'supabase/migrations/20270321000000_budget_reader_role_scope.sql';
const SQL = readFileSync(MIGRATION, 'utf8');
const CODE = SQL.replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/--[^\n]*/g, ' ')
  .toLowerCase();

const policyBlock = (name: string) => {
  const start = CODE.indexOf(`create policy ${name.toLowerCase()}`);
  if (start < 0) return '';
  const end = CODE.indexOf('create policy ', start + 1);
  return CODE.slice(start, end < 0 ? undefined : end);
};

describe('TARGET 1C budget payroll-manager RLS migration', () => {
  it('is a unique forward migration after the current migration head', () => {
    const versions = readdirSync('supabase/migrations')
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => file.split('_')[0]);

    expect(versions.filter((version) => version === '20270321000000')).toHaveLength(1);
    expect(versions.indexOf('20270321000000')).toBe(versions.indexOf('20270320000000') + 1);
    expect(MIGRATION).toBe('supabase/migrations/20270321000000_budget_reader_role_scope.sql');
  });

  it('replaces only the two budget SELECT policies and leaves shared helpers and write policies alone', () => {
    for (const policy of ['budgets_financial_read', 'budget_lines_financial_read']) {
      expect(CODE).toContain(`drop policy if exists ${policy}`);
      expect(policyBlock(policy)).toContain('for select to authenticated');
      expect(policyBlock(policy)).toContain('can_read_budget_data');
    }

    expect(CODE).toContain('create or replace function public.can_read_budget_data(p_business_id uuid)');
    expect(CODE).not.toMatch(/create\s+(or\s+replace\s+)?function\s+public\.can_read_financial_data/);
    expect(CODE).not.toMatch(/create\s+(or\s+replace\s+)?function\s+public\.can_write_financial_data/);
    for (const policy of [
      'budgets_financial_insert', 'budgets_financial_update', 'budgets_financial_delete',
      'budget_lines_financial_insert', 'budget_lines_financial_update', 'budget_lines_financial_delete',
    ]) {
      expect(CODE).not.toContain(policy);
    }
    expect(CODE).not.toMatch(/\bfor\s+(insert|update|delete)\b/);
  });

  it('denies active payroll_manager membership without removing the platform-admin override', () => {
    const helperStart = CODE.indexOf('create or replace function public.can_read_budget_data');
    const helperEnd = CODE.indexOf('comment on function public.can_read_budget_data', helperStart);
    const helper = CODE.slice(helperStart, helperEnd);

    expect(helper).toContain('set search_path = public, pg_temp');
    expect(helper).toContain('public.can_read_financial_data(p_business_id)');
    expect(helper).toContain("bu.role::text = 'payroll_manager'");
    expect(helper).toContain('bu.is_active is true');
    expect(helper).toContain('bu.user_id = auth.uid()');
    expect(helper).toContain('public.is_platform_admin(auth.uid())');
    expect(helper).toContain('not exists');
    expect(CODE).toContain('revoke all on function public.can_read_budget_data(uuid) from public, anon');
    expect(CODE).toContain('grant execute on function public.can_read_budget_data(uuid) to authenticated, service_role');
  });

  it('retains tenant, parent-budget and budget-line branch checks', () => {
    const budgets = policyBlock('budgets_financial_read');
    const lines = policyBlock('budget_lines_financial_read');

    expect(budgets).toContain('can_read_budget_data(business_id)');
    expect(lines).toContain('can_read_budget_data(business_id)');
    expect(lines).toContain('from public.budgets b');
    expect(lines).toContain('b.id = budget_lines.budget_id');
    expect(lines).toContain('b.business_id = budget_lines.business_id');
    expect(lines).toContain('public.can_access_branch(business_id, branch_id)');
  });
});
