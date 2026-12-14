import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/dal/types/database';
import { PayrollRepository } from '@/lib/repositories/payroll.repository';

interface TableMock {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  order: ReturnType<typeof vi.fn>;
  range: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
  eqCalls: [string, unknown][];
}

function makeTableMock(options: {
  maybeSingle?: { data: unknown; error: unknown };
  pages?: { data: unknown[] | null; error: unknown }[];
}): TableMock {
  let pageIndex = 0;
  const eqCalls: [string, unknown][] = [];
  const mock: TableMock = {
    eqCalls,
    select: vi.fn(() => mock),
    eq: vi.fn((col: string, val: unknown) => {
      eqCalls.push([col, val]);
      return mock;
    }),
    order: vi.fn(() => mock),
    range: vi.fn(async () => {
      const page = options.pages?.[pageIndex] ?? { data: [], error: null };
      pageIndex += 1;
      return page;
    }),
    maybeSingle: vi.fn(async () => options.maybeSingle ?? { data: null, error: null }),
  };
  return mock;
}

function makeClient(tables: Record<string, TableMock>): SupabaseClient<Database> {
  return {
    from: vi.fn((table: string) => tables[table]),
  } as unknown as SupabaseClient<Database>;
}

describe('PayrollRepository cost centre report', () => {
  it('loads one run with its lines, employees, branches, departments and component details', async () => {
    const run = { id: 'run-1', business_id: 'business-1', status: 'posted' };
    const line = {
      id: 'line-1',
      gross_pay: 500000,
      employee: {
        id: 'employee-1',
        branch_id: 'branch-1',
        department_id: 'department-1',
        branch: { name: 'Lilongwe — Head Office', code: 'LGW' },
        department: { name: 'Sales & Distribution', cost_centre: 'CC-100', code: 'SLS' },
      },
    };
    const components = [
      { pay_run_line_id: 'line-1', amount: 500000, is_earning: true, pay_component: { code: 'BASIC' } },
      { pay_run_line_id: 'line-1', amount: 26000, is_earning: false, pay_component: { code: 'PENSION_EE' } },
      { pay_run_line_id: 'line-1', amount: 50000, is_earning: true, pay_component: { code: 'PENSION_ER' } },
    ];
    const payRuns = makeTableMock({ maybeSingle: { data: run, error: null } });
    const payRunLines = makeTableMock({ pages: [{ data: [line], error: null }] });
    const payRunDetails = makeTableMock({ pages: [{ data: components, error: null }] });
    const client = makeClient({
      pay_runs: payRuns,
      pay_run_lines: payRunLines,
      pay_run_component_details: payRunDetails,
    });
    const repository = new PayrollRepository(client);

    await expect(repository.getCostCentreReport('business-1', 'run-1')).resolves.toEqual({
      ...run,
      lines: [{ ...line, components }],
    });
    expect(payRuns.eqCalls).toEqual([['business_id', 'business-1'], ['id', 'run-1']]);
    expect(payRunLines.eqCalls).toEqual([['business_id', 'business-1'], ['pay_run_id', 'run-1']]);
    expect(payRunDetails.eqCalls).toEqual([['business_id', 'business-1'], ['pay_run_lines.pay_run_id', 'run-1']]);
  });

  it('filters pay_run_lines and pay_run_component_details server-side when branchId is provided', async () => {
    const run = { id: 'run-1', business_id: 'business-1', status: 'posted' };
    const payRuns = makeTableMock({ maybeSingle: { data: run, error: null } });
    const payRunLines = makeTableMock({ pages: [{ data: [], error: null }] });
    const payRunDetails = makeTableMock({ pages: [{ data: [], error: null }] });
    const client = makeClient({
      pay_runs: payRuns,
      pay_run_lines: payRunLines,
      pay_run_component_details: payRunDetails,
    });
    const repository = new PayrollRepository(client);

    await repository.getCostCentreReport('business-1', 'run-1', { branchId: 'branch-1' });

    expect(payRunLines.select).toHaveBeenCalledWith(
      '*, employee:employees!inner(*, branch:branches(name, code), department:departments(name, cost_centre, code))',
    );
    expect(payRunLines.eqCalls).toContainEqual(['employees.branch_id', 'branch-1']);
    expect(payRunDetails.select).toHaveBeenCalledWith(
      '*, pay_component:pay_components(*), pay_run_lines!inner(pay_run_id, employees!inner(branch_id))',
    );
    expect(payRunDetails.eqCalls).toContainEqual(['pay_run_lines.employees.branch_id', 'branch-1']);
  });

  it('pages pay_run_lines and pay_run_component_details past 1,000 rows without truncation', async () => {
    const run = { id: 'run-big', business_id: 'business-1', status: 'posted' };
    const linesPage1 = Array.from({ length: 1000 }, (_, i) => ({ id: `line-${i}`, gross_pay: 1000 }));
    const linesPage2 = Array.from({ length: 250 }, (_, i) => ({ id: `line-${1000 + i}`, gross_pay: 1000 }));
    const detailsPage1 = Array.from({ length: 1000 }, (_, i) => ({
      id: `det-${i}`,
      pay_run_line_id: `line-${i % 1250}`,
      amount: 100,
    }));
    const detailsPage2 = Array.from({ length: 1000 }, (_, i) => ({
      id: `det-${1000 + i}`,
      pay_run_line_id: `line-${(1000 + i) % 1250}`,
      amount: 50,
    }));
    const detailsPage3 = Array.from({ length: 500 }, (_, i) => ({
      id: `det-${2000 + i}`,
      pay_run_line_id: `line-${(2000 + i) % 1250}`,
      amount: 25,
    }));

    const payRuns = makeTableMock({ maybeSingle: { data: run, error: null } });
    const payRunLines = makeTableMock({
      pages: [
        { data: linesPage1, error: null },
        { data: linesPage2, error: null },
      ],
    });
    const payRunDetails = makeTableMock({
      pages: [
        { data: detailsPage1, error: null },
        { data: detailsPage2, error: null },
        { data: detailsPage3, error: null },
      ],
    });
    const client = makeClient({
      pay_runs: payRuns,
      pay_run_lines: payRunLines,
      pay_run_component_details: payRunDetails,
    });
    const repository = new PayrollRepository(client);

    const result = await repository.getCostCentreReport('business-1', 'run-big');
    const lines = result.lines as { id: string; components: unknown[] }[];

    expect(lines).toHaveLength(1250);
    expect(payRunLines.range).toHaveBeenNthCalledWith(1, 0, 999);
    expect(payRunLines.range).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(payRunDetails.range).toHaveBeenNthCalledWith(1, 0, 999);
    expect(payRunDetails.range).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(payRunDetails.range).toHaveBeenNthCalledWith(3, 2000, 2999);
    expect(lines.reduce((sum, l) => sum + l.components.length, 0)).toBe(2500);
  });

  it('throws NotFound when the run does not belong to the business', async () => {
    const payRuns = makeTableMock({ maybeSingle: { data: null, error: null } });
    const client = makeClient({ pay_runs: payRuns });
    const repository = new PayrollRepository(client);

    await expect(repository.getCostCentreReport('business-1', 'missing')).rejects.toThrow();
  });

  it('surfaces a database error instead of an empty report', async () => {
    const payRuns = makeTableMock({ maybeSingle: { data: null, error: { message: 'boom', code: 'XX000' } } });
    const client = makeClient({ pay_runs: payRuns });
    const repository = new PayrollRepository(client);

    await expect(repository.getCostCentreReport('business-1', 'run-1')).rejects.toThrow();
  });
});
