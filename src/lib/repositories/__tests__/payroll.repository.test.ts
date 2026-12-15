import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/dal/types/database';
import { PayrollRepository } from '@/lib/repositories/payroll.repository';

const bands = [
  { band_number: 1, lower_bound: 0, upper_bound: 170_000, rate: 0, currency: 'MWK' },
  { band_number: 2, lower_bound: 170_000, upper_bound: null, rate: 0.3, currency: 'MWK' },
];

describe('PayrollRepository', () => {
  it('upserts tax bands using the injected client without deleting omitted stored rows', async () => {
    const query = {
      upsert: vi.fn(function (this: unknown) { return this; }),
      select: vi.fn().mockResolvedValue({ data: bands, error: null }),
      delete: vi.fn(),
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    await expect(repository.updateTaxBands('business-1', 2026, bands)).resolves.toEqual(bands);
    expect(client.from).toHaveBeenCalledWith('tax_bands');
    expect(query.upsert).toHaveBeenCalledWith(
      bands.map((band) => ({ ...band, business_id: 'business-1', fiscal_year: 2026 })),
      { onConflict: 'business_id,fiscal_year,band_number' },
    );
    expect(query.delete).not.toHaveBeenCalled();
  });

  it('rejects non-contiguous progressive bands before writing', async () => {
    const from = vi.fn();
    const repository = new PayrollRepository({ from } as unknown as SupabaseClient<Database>);

    await expect(repository.updateTaxBands('business-1', 2026, [
      bands[0], { ...bands[1], lower_bound: 200_000 },
    ])).rejects.toThrow(/previous band/);
    expect(from).not.toHaveBeenCalled();
  });

  it('searches the employee directory through the injected query builder', async () => {
    const query = {
      select: vi.fn(function (this: unknown) { return this; }),
      eq: vi.fn(function (this: unknown) { return this; }),
      is: vi.fn(function (this: unknown) { return this; }),
      or: vi.fn(function (this: unknown) { return this; }),
      order: vi.fn(function (this: unknown) { return this; }),
      range: vi.fn().mockResolvedValue({ data: [{ id: 'employee-1' }], error: null, count: 1 }),
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    const result = await repository.getEmployees('business-1', {
      search: 'Janet Doe,%',
      status: 'active',
      branchId: 'branch-1',
      departmentId: 'unassigned',
      page: 2,
      pageSize: 25,
    });

    expect(client.from).toHaveBeenCalledWith('employees');
    expect(query.select).toHaveBeenCalledWith('*, branch:branches(id, name), department_rel:departments(id, name, cost_centre), contracts:employee_contracts(*)', { count: 'exact' });
    expect(query.eq).toHaveBeenCalledWith('status', 'active');
    expect(query.eq).toHaveBeenCalledWith('branch_id', 'branch-1');
    expect(query.is).toHaveBeenCalledWith('department_id', null);
    expect(query.or).toHaveBeenCalledWith('first_name.ilike.%Janet Doe%,last_name.ilike.%Janet Doe%,employee_number.ilike.%Janet Doe%,and(first_name.ilike.%Janet%,last_name.ilike.%Doe%),and(first_name.ilike.%Doe%,last_name.ilike.%Janet%)');
    expect(query.range).toHaveBeenCalledWith(25, 49);
    expect(result).toMatchObject({ count: 1, page: 2, pageSize: 25, rows: [{ id: 'employee-1' }] });

    await repository.getEmployees('business-1', { branchId: 'unassigned', departmentId: 'dept-1' });
    expect(query.is).toHaveBeenCalledWith('branch_id', null);
    expect(query.eq).toHaveBeenCalledWith('department_id', 'dept-1');
  });

  it('adds employee pay-component overrides through the injected client', async () => {
    const query = {
      insert: vi.fn(function (this: unknown) { return this; }),
      select: vi.fn(function (this: unknown) { return this; }),
      single: vi.fn().mockResolvedValue({ data: { id: 'override-1' }, error: null }),
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    await expect(repository.addPayComponentOverride('business-1', 'employee-1', 'component-1', {
      override_amount: 45000,
      effective_from: '2026-11-01',
    })).resolves.toEqual({ id: 'override-1' });
    expect(query.insert).toHaveBeenCalledWith({
      business_id: 'business-1',
      employee_id: 'employee-1',
      pay_component_id: 'component-1',
      override_amount: 45000,
      override_rate: null,
      effective_from: '2026-11-01',
      effective_to: null,
    });
  });

  it('rejects invalid pay-component overrides before writing', async () => {
    const from = vi.fn();
    const repository = new PayrollRepository({ from } as unknown as SupabaseClient<Database>);

    await expect(repository.addPayComponentOverride('business-1', 'employee-1', 'component-1', {
      override_amount: -1,
      effective_from: '2026-11-01',
    })).rejects.toThrow(/valid override/);
    expect(from).not.toHaveBeenCalled();
  });

  it('versions compensation edits on their effective date without sending UI-only fields to employees', async () => {
    const employeeQuery = {
      update: vi.fn(function (this: unknown) { return this; }),
      eq: vi.fn(function (this: unknown) { return this; }),
      select: vi.fn(function (this: unknown) { return this; }),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: { id: 'employee-1', hire_date: '2024-01-01', gross_salary: 300000, currency: 'MWK', employment_type: 'permanent', pay_frequency: 'monthly' }, error: null })
        .mockResolvedValueOnce({ data: { id: 'employee-1', hire_date: '2024-01-01', gross_salary: 350000, currency: 'MWK', employment_type: 'permanent', pay_frequency: 'monthly' }, error: null }),
    };
    const contractQuery = {
      upsert: vi.fn().mockResolvedValue({ data: null, error: null }),
      update: vi.fn(function (this: unknown) { return this; }),
      eq: vi.fn(function (this: unknown) { return this; }),
      is: vi.fn(function (this: unknown) { return this; }),
      lt: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    const client = { from: vi.fn((table: string) => table === 'employees' ? employeeQuery : contractQuery) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    await repository.updateEmployee('business-1', 'employee-1', {
      gross_salary: 350000,
      pay_frequency: 'monthly',
      employment_type: 'permanent',
      contract_effective_from: '2026-11-04',
    });

    expect(employeeQuery.update).toHaveBeenCalledWith(expect.not.objectContaining({ contract_effective_from: expect.anything() }));
    expect(contractQuery.upsert).toHaveBeenCalledWith(expect.objectContaining({
      business_id: 'business-1', employee_id: 'employee-1', effective_from: '2026-11-04', gross_salary: 350000,
    }), { onConflict: 'business_id,employee_id,effective_from' });
    expect(contractQuery.update).toHaveBeenCalledWith({ effective_to: '2026-11-03' });
    expect(contractQuery.lt).toHaveBeenCalledWith('effective_from', '2026-11-04');
  });

  // ── CORE-010: the six columns #307 dropped must reach the database ──────────
  //
  // The page tests spy on createEmployee/updateEmployee, so they prove what the
  // form sends. These exercise the repository itself and assert the payload it
  // actually hands to PostgREST — the layer where the columns were lost.

  /** A client whose `from(table)` returns a fresh chainable stub per table. */
  function attributionClient(options: { activeBranches?: number; businessCurrency?: string } = {}) {
    const { activeBranches = 1, businessCurrency = 'MWK' } = options;
    const calls: Record<string, unknown[]> = {};
    const record = (table: string, method: string, args: unknown[]) => {
      calls[`${table}.${method}`] = args;
    };

    const chain = (table: string, terminal: (method: string) => unknown) => {
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'is', 'in', 'order', 'limit', 'update', 'upsert', 'delete', 'insert']) {
        builder[method] = vi.fn(function (this: unknown, ...args: unknown[]) {
          record(table, method, args);
          return this;
        });
      }
      builder.maybeSingle = vi.fn(() => Promise.resolve(terminal('maybeSingle') as never));
      builder.single = vi.fn(() => Promise.resolve(terminal('single') as never));
      // Awaiting the builder directly resolves to the terminal value.
      builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve(terminal('then')).then(resolve);
      return builder;
    };

    const client = {
      from: vi.fn((table: string) => {
        if (table === 'branches') {
          // Existence check for a chosen branch, plus the active-branch count.
          return chain('branches', (method) => method === 'maybeSingle'
            ? { data: { id: 'branch-ho' }, error: null, count: activeBranches }
            : { data: null, error: null, count: activeBranches });
        }
        if (table === 'departments') {
          return chain('departments', (method) => method === 'maybeSingle'
            ? { data: { id: 'dept-fin' }, error: null }
            : { data: null, error: null });
        }
        if (table === 'businesses') {
          return chain('businesses', () => ({ data: { base_currency: businessCurrency }, error: null }));
        }
        if (table === 'employee_contracts') {
          return chain('employee_contracts', () => ({ data: null, error: null }));
        }
        // employees: the insert returns the written row.
        return chain('employees', () => ({
          data: { id: 'employee-new', branch_id: 'branch-ho', department_id: 'dept-fin' }, error: null, count: 0,
        }));
      }),
    } as unknown as SupabaseClient<Database>;

    return { client, calls };
  }

  it('createEmployee writes branch_id and department_id', async () => {
    const { client, calls } = attributionClient();
    const repository = new PayrollRepository(client);

    await repository.createEmployee('business-1', {
      first_name: 'Page', last_name: 'Created', gross_salary: 900000,
      branch_id: 'branch-ho', department_id: 'dept-fin',
    });

    // The regression: this payload used to omit both dimensions entirely.
    expect(calls['employees.insert']).toEqual([
      expect.objectContaining({ branch_id: 'branch-ho', department_id: 'dept-fin' }),
    ]);
  });

  it('createEmployee writes the other five columns #307 dropped', async () => {
    const { client, calls } = attributionClient();
    const repository = new PayrollRepository(client);

    await repository.createEmployee('business-1', {
      first_name: 'Page', last_name: 'Created', gross_salary: 900000,
      branch_id: 'branch-ho', department_id: 'dept-fin',
      salary_account_id: 'acct-1', mobile_money_type: 'airtel_money',
      mobile_money_number: '0999999999', tpin: 'TPIN-123',
    });

    const payload = (calls['employees.insert'] as Record<string, unknown>[])[0];
    expect(payload.salary_account_id).toBe('acct-1');
    expect(payload.mobile_money_type).toBe('airtel_money');
    expect(payload.mobile_money_number).toBe('0999999999');
    expect(payload.tpin).toBe('TPIN-123');
    expect(payload.tax_id).toBe('TPIN-123');
  });

  it('createEmployee refuses a branch-less create when the business has branches', async () => {
    const { client, calls } = attributionClient({ activeBranches: 1 });
    const repository = new PayrollRepository(client);

    await expect(repository.createEmployee('business-1', {
      first_name: 'No', last_name: 'Branch', gross_salary: 900000,
    })).rejects.toThrow(/Assign a branch/);
    expect(calls['employees.insert']).toBeUndefined();
  });

  it('createEmployee allows a branch-less create when the business has no branches', async () => {
    const { client, calls } = attributionClient({ activeBranches: 0 });
    const repository = new PayrollRepository(client);

    await repository.createEmployee('business-1', {
      first_name: 'No', last_name: 'Branches', gross_salary: 900000,
    });
    expect(calls['employees.insert']).toEqual([
      expect.objectContaining({ branch_id: null, department_id: null }),
    ]);
  });

  it('updateEmployee writes both dimensions through the same rule', async () => {
    const { client, calls } = attributionClient();
    const repository = new PayrollRepository(client);

    await repository.updateEmployee('business-1', 'employee-1', {
      branch_id: 'branch-ho', department_id: 'dept-fin',
    });

    expect(calls['employees.update']).toEqual([
      expect.objectContaining({ branch_id: 'branch-ho', department_id: 'dept-fin' }),
    ]);
  });

  it('getEmployee joins branch:branches(id, name)', async () => {
    const query = {
      select: vi.fn(function (this: unknown) { return this; }),
      eq: vi.fn(function (this: unknown) { return this; }),
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'employee-1', branch: { id: 'branch-ho', name: 'Head Office' } }, error: null }),
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new PayrollRepository(client);

    const employee = await repository.getEmployee('business-1', 'employee-1');
    expect(query.select).toHaveBeenCalledWith(
      '*, branch:branches(id, name), contracts:employee_contracts(*), components:employee_pay_components(*, pay_component:pay_components(*))',
    );
    expect(employee.branch).toEqual({ id: 'branch-ho', name: 'Head Office' });
  });

  it('createEmployee keeps a trimmed supplied employee_number and translates 23505 into a plain refusal', async () => {
    const { client, calls } = attributionClient();
    const repository = new PayrollRepository(client);

    await repository.createEmployee('business-1', {
      first_name: 'Page', last_name: 'Created', gross_salary: 900000,
      branch_id: 'branch-ho', employee_number: '  EMP-099  ',
    });

    expect(calls['employees.insert']).toEqual([
      expect.objectContaining({ employee_number: 'EMP-099' }),
    ]);

    const dupClient = {
      from: vi.fn((table: string) => {
        if (table === 'branches') {
          const branchQuery: Record<string, unknown> = {
            select: () => branchQuery,
            eq: () => branchQuery,
            is: () => branchQuery,
            maybeSingle: async () => ({ data: { id: 'branch-ho' }, error: null }),
            then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null, count: 1 }).then(resolve),
          };
          return branchQuery;
        }
        if (table === 'businesses') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { base_currency: 'MWK' }, error: null }) }) }),
          };
        }
        return {
          insert: () => ({
            select: () => ({
              single: async () => ({
                data: null,
                error: { code: '23505', message: 'duplicate key value violates unique constraint "employees_business_id_employee_number_key"' },
              }),
            }),
          }),
        };
      }),
    } as unknown as SupabaseClient<Database>;
    const dupRepo = new PayrollRepository(dupClient);

    await expect(dupRepo.createEmployee('business-1', {
      first_name: 'Page', last_name: 'Created', gross_salary: 900000,
      branch_id: 'branch-ho', employee_number: 'EMP-099',
    })).rejects.toThrow('An employee with this employee number already exists in this business.');
  });

  it('updateEmployee writes trimmed employee_number, rejects blank, and translates 23505 into a plain refusal', async () => {
    const { client, calls } = attributionClient();
    const repository = new PayrollRepository(client);

    await repository.updateEmployee('business-1', 'employee-1', { employee_number: '  EMP-200  ' });
    expect(calls['employees.update']).toEqual([
      expect.objectContaining({ employee_number: 'EMP-200' }),
    ]);

    await expect(repository.updateEmployee('business-1', 'employee-1', { employee_number: '   ' }))
      .rejects.toThrow('Employee number cannot be blank.');

    const dupUpdateClient = {
      from: vi.fn(() => ({
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: null,
                  error: { code: '23505', message: 'duplicate key value violates unique constraint "employees_business_id_employee_number_key"' },
                }),
              }),
            }),
          }),
        }),
      })),
    } as unknown as SupabaseClient<Database>;
    const dupUpdateRepo = new PayrollRepository(dupUpdateClient);

    await expect(dupUpdateRepo.updateEmployee('business-1', 'employee-1', { employee_number: 'EMP-001' }))
      .rejects.toThrow('An employee with this employee number already exists in this business.');
  });
});
