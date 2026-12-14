import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/dal/types/database';
import { PayrollRepository } from '@/lib/repositories/payroll.repository';

describe('PayrollRepository cost centre report', () => {
  it('loads one run with its lines, employees, branches, departments and component details', async () => {
    const run = {
      id: 'run-1',
      business_id: 'business-1',
      status: 'posted',
      lines: [
        {
          id: 'line-1',
          gross_pay: 500000,
          employee: {
            id: 'employee-1',
            branch_id: 'branch-1',
            department_id: 'department-1',
            branch: { name: 'Lilongwe — Head Office', code: 'LGW' },
            department: { name: 'Sales & Distribution', cost_centre: 'CC-100', code: 'SLS' },
          },
          components: [
            { amount: 500000, is_earning: true, pay_component: { code: 'BASIC' } },
            { amount: 26000, is_earning: false, pay_component: { code: 'PENSION_EE' } },
          ],
        },
      ],
    };
    const query = {
      select: vi.fn(function (this: unknown) { return this; }),
      eq: vi.fn(function (this: unknown) { return this; }),
      maybeSingle: vi.fn().mockResolvedValue({ data: run, error: null }),
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    await expect(repository.getCostCentreReport('business-1', 'run-1')).resolves.toEqual(run);
    expect(client.from).toHaveBeenCalledWith('pay_runs');
    expect(query.select).toHaveBeenCalledWith(
      '*, lines:pay_run_lines(*, employee:employees(*, branch:branches(name, code), department:departments(name, cost_centre, code)), components:pay_run_component_details(*, pay_component:pay_components(*)))',
    );
    expect(query.eq).toHaveBeenNthCalledWith(1, 'business_id', 'business-1');
    expect(query.eq).toHaveBeenNthCalledWith(2, 'id', 'run-1');
  });

  it('throws NotFound when the run does not belong to the business', async () => {
    const query = {
      select: vi.fn(function (this: unknown) { return this; }),
      eq: vi.fn(function (this: unknown) { return this; }),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    await expect(repository.getCostCentreReport('business-1', 'missing')).rejects.toThrow();
  });

  it('surfaces a database error instead of an empty report', async () => {
    const query = {
      select: vi.fn(function (this: unknown) { return this; }),
      eq: vi.fn(function (this: unknown) { return this; }),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: { message: 'boom', code: 'XX000' } }),
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    await expect(repository.getCostCentreReport('business-1', 'run-1')).rejects.toThrow();
  });
});
