import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  IMPORT_TEMPLATES,
  validateRows,
  importEmployees,
  type ParsedRow,
  type ImportPreview,
} from '../dataImportService';
import { supabase } from '@/lib/supabase';

vi.mock('@/lib/supabase', () => {
  const from = vi.fn();
  return {
    supabase: {
      from,
    },
  };
});

describe('Bulk Employee Import with branch_code and cost_centre_code', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes branch_code and cost_centre_code in IMPORT_TEMPLATES.employees headers', () => {
    const template = IMPORT_TEMPLATES.employees;
    expect(template.headers).toContain('branch_code');
    expect(template.headers).toContain('cost_centre_code');
    expect(template.headers).toContain('first_name');
    expect(template.headers).toContain('last_name');
    expect(template.requiredHeaders).toContain('employee_number');
  });

  it('validates employee rows successfully when required fields are present', () => {
    const preview: ImportPreview = {
      totalRows: 1,
      validRows: 0,
      invalidRows: 0,
      headers: ['employee_number', 'first_name', 'last_name', 'branch_code', 'cost_centre_code', 'gross_salary'],
      rows: [
        {
          rowNumber: 2,
          data: {
            employee_number: 'EMP-001',
            first_name: 'John',
            last_name: 'Banda',
            branch_code: 'HQ',
            cost_centre_code: 'FIN-01',
            gross_salary: '500000',
          },
          errors: [],
          warnings: [],
          isValid: true,
        },
      ],
    };

    const validated = validateRows(preview, 'employees');
    expect(validated.validRows).toBe(1);
    expect(validated.invalidRows).toBe(0);
    expect(validated.rows[0].errors).toHaveLength(0);
  });

  it('flags errors when first_name or last_name is missing, or salary is negative', () => {
    const preview: ImportPreview = {
      totalRows: 2,
      validRows: 0,
      invalidRows: 0,
      headers: ['first_name', 'last_name', 'gross_salary'],
      rows: [
        {
          rowNumber: 2,
          data: { first_name: '', last_name: 'Phiri', gross_salary: '1000' },
          errors: [],
          warnings: [],
          isValid: true,
        },
        {
          rowNumber: 3,
          data: { first_name: 'Alice', last_name: 'Moyo', gross_salary: '-500' },
          errors: [],
          warnings: [],
          isValid: true,
        },
      ],
    };

    const validated = validateRows(preview, 'employees');
    expect(validated.invalidRows).toBe(2);
    expect(validated.rows[0].errors.some((e) => e.includes('first_name'))).toBe(true);
    expect(validated.rows[1].errors.some((e) => e.includes('Salary must not be negative'))).toBe(true);
  });

  it('resolves branch_id and department_id by code and inserts employees', async () => {
    const mockBranches = [
      { id: 'b-hq', code: 'HQ', name: 'Headquarters' },
      { id: 'b-blz', code: 'BLZ', name: 'Blantyre' },
    ];
    const mockDepartments = [
      { id: 'd-fin', code: 'FIN', cost_centre: 'FIN-01', name: 'Finance', branch_id: 'b-hq' },
      { id: 'd-sls', code: 'SLS', cost_centre: 'SLS-02', name: 'Sales', branch_id: 'b-blz' },
    ];

    const insertedRows: Record<string, unknown>[] = [];

    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: mockBranches, error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'departments') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: mockDepartments, error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: unknown[]) => {
            insertedRows.push(...(records as Record<string, unknown>[]));
            return {
              select: async () => ({ data: [{ id: 'emp-1' }, { id: 'emp-2' }], error: null }),
            };
          },
        } as never;
      }
      return {} as never;
    });

    const parsedRows: ParsedRow[] = [
      {
        rowNumber: 2,
        data: {
          first_name: 'John',
          last_name: 'Banda',
          employee_number: 'EMP-001',
          branch_code: 'HQ',
          cost_centre_code: 'FIN-01',
          gross_salary: '750000',
          payment_method: 'bank_transfer',
          bank_name: 'NBS',
          bank_account_number: '123456',
        },
        errors: [],
        warnings: [],
        isValid: true,
      },
      {
        rowNumber: 3,
        data: {
          first_name: 'Mary',
          last_name: 'Tembo',
          employee_number: 'EMP-002',
          branch_code: 'BLZ',
          cost_centre_code: 'SLS-02',
          gross_salary: '450000',
          payment_method: 'airtel_money',
          mobile_money_number: '0999123456',
        },
        errors: [],
        warnings: [],
        isValid: true,
      },
    ];

    const result = await importEmployees('biz-1', parsedRows);
    expect(result.success).toBe(2);
    expect(result.failed).toBe(0);
    expect(insertedRows).toHaveLength(2);

    expect(insertedRows[0].employee_number).toBe('EMP-001');
    expect(insertedRows[0].branch_id).toBe('b-hq');
    expect(insertedRows[0].department_id).toBe('d-fin');
    expect(insertedRows[0].gross_salary).toBe(750000);

    expect(insertedRows[1].employee_number).toBe('EMP-002');
    expect(insertedRows[1].branch_id).toBe('b-blz');
    expect(insertedRows[1].department_id).toBe('d-sls');
    expect(insertedRows[1].payment_method).toBe('airtel_money');
  });

  it('rejects duplicate employee numbers in the CSV file and translates 23505 insert conflicts plainly', async () => {
    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: () => ({
            select: async () => ({
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint "employees_business_id_employee_number_key"' },
            }),
          }),
        } as never;
      }
      return {} as never;
    });

    const parsedRows: ParsedRow[] = [
      { rowNumber: 2, data: { first_name: 'A', last_name: 'One', employee_number: 'EMP-010' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 3, data: { first_name: 'B', last_name: 'Two', employee_number: 'emp-010' }, errors: [], warnings: [], isValid: true },
    ];

    const result = await importEmployees('biz-1', parsedRows);
    expect(result.success).toBe(0);
    expect(result.failed).toBe(2);
    expect(result.errors.some((e) => e.row === 3 && e.message.includes('Duplicate employee number'))).toBe(true);
    expect(result.errors.some((e) => e.row === 2 && e.message === 'Row 2: Employee number "EMP-010" already exists in this business.')).toBe(true);
  });

  it('refuses blank employee_number with a plain row-numbered message and no random fallback', async () => {
    const insertSpy = vi.fn();
    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return { insert: insertSpy } as never;
      }
      return {} as never;
    });

    const preview = validateRows({
      totalRows: 1,
      validRows: 0,
      invalidRows: 0,
      headers: ['employee_number', 'first_name', 'last_name'],
      rows: [
        {
          rowNumber: 2,
          data: { employee_number: '', first_name: 'Blank', last_name: 'Number' },
          errors: [],
          warnings: [],
          isValid: true,
        },
      ],
    }, 'employees');

    expect(preview.invalidRows).toBe(1);
    expect(preview.rows[0].errors).toContain('Row 2: Employee number is required.');

    // Also verify importEmployees itself refuses blank employee_number even if passed unvalidated rows.
    const result = await importEmployees('biz-1', [
      {
        rowNumber: 2,
        data: { employee_number: '   ', first_name: 'Blank', last_name: 'Number' },
        errors: [],
        warnings: [],
        isValid: true,
      },
    ]);
    expect(result.success).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.errors).toEqual([{ row: 2, message: 'Row 2: Employee number is required.' }]);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('uses atomic-batch-then-retry so partial CSVs (2 valid + 1 DB duplicate) insert valid rows and report only the failed row', async () => {
    const existingNumbers = new Set(['EMP-DUP']);
    const committed: string[] = [];

    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [{ id: 'b-hq', code: 'HQ', name: 'Headquarters' }], error: null }) }) }) } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: Array<{ employee_number: string }>) => ({
            select: async () => {
              const conflict = records.find((r) => existingNumbers.has(r.employee_number));
              if (conflict) {
                return {
                  data: null,
                  error: { code: '23505', message: 'duplicate key value violates unique constraint "employees_business_employee_number_uidx"' },
                };
              }
              for (const r of records) {
                existingNumbers.add(r.employee_number);
                committed.push(r.employee_number);
              }
              return { data: records.map((_, i) => ({ id: `emp-${i}` })), error: null };
            },
          }),
        } as never;
      }
      return {} as never;
    });

    const result = await importEmployees('biz-1', [
      { rowNumber: 2, data: { employee_number: 'EMP-101', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 3, data: { employee_number: 'EMP-DUP', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 4, data: { employee_number: 'EMP-102', first_name: 'Carol', last_name: 'Moyo', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
    ]);

    expect(result.success).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.succeededRows).toEqual([2, 4]);
    expect(result.errors).toEqual([
      { row: 3, message: 'Row 3: Employee number "EMP-DUP" already exists in this business.' },
    ]);
    expect(committed).toEqual(['EMP-101', 'EMP-102']);
  });

  it('returns failure when branch_code or cost_centre_code is specified but not found', async () => {
    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: [{ id: 'b-hq', code: 'HQ', name: 'Headquarters' }], error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'departments') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: [], error: null }),
            }),
          }),
        } as never;
      }
      return {} as never;
    });

    const parsedRows: ParsedRow[] = [
      {
        rowNumber: 2,
        data: {
          employee_number: 'EMP-099',
          first_name: 'Unknown',
          last_name: 'BranchUser',
          branch_code: 'NON_EXISTENT_BRANCH',
          gross_salary: '100000',
        },
        errors: [],
        warnings: [],
        isValid: true,
      },
    ];

    const result = await importEmployees('biz-1', parsedRows);
    expect(result.success).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.errors[0].message).toContain('Branch code or name "NON_EXISTENT_BRANCH" not found');
  });

  it('requires a branch when the business has branches and restricts branch-bound payroll managers to their assigned branch', async () => {
    const insertedRows: Record<string, unknown>[] = [];
    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({
                data: [
                  { id: 'b-hq', code: 'HQ', name: 'Headquarters' },
                  { id: 'b-blz', code: 'BLZ', name: 'Blantyre' },
                ],
                error: null,
              }),
            }),
          }),
        } as never;
      }
      if (table === 'departments') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({
                data: [{ id: 'd-fin', code: 'FIN', cost_centre: 'FIN-01', name: 'Finance', branch_id: null }],
                error: null,
              }),
            }),
          }),
        } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: unknown[]) => {
            insertedRows.push(...(records as Record<string, unknown>[]));
            return { select: async () => ({ data: [{ id: 'emp-1' }], error: null }) };
          },
        } as never;
      }
      return {} as never;
    });

    const missingBranch = await importEmployees('biz-1', [
      { rowNumber: 2, data: { employee_number: 'EMP-201', first_name: 'No', last_name: 'Branch', gross_salary: '100000' }, errors: [], warnings: [], isValid: true },
    ]);
    expect(missingBranch.success).toBe(0);
    expect(missingBranch.failed).toBe(1);
    expect(missingBranch.errors[0].message).toContain('Assign a branch before importing');

    const boundResult = await importEmployees('biz-1', [
      { rowNumber: 2, data: { employee_number: 'EMP-202', first_name: 'Other', last_name: 'Branch', branch_code: 'BLZ', gross_salary: '100000' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 3, data: { employee_number: 'EMP-203', first_name: 'Allowed', last_name: 'User', cost_centre_code: 'FIN-01', gross_salary: '120000' }, errors: [], warnings: [], isValid: true },
    ], { lockedBranchId: 'b-hq' });

    expect(boundResult.success).toBe(1);
    expect(boundResult.failed).toBe(1);
    expect(boundResult.errors[0].message).toContain('assigned branch');
    expect(insertedRows).toHaveLength(1);
    expect(insertedRows[0].branch_id).toBe('b-hq');
    expect(insertedRows[0].department_id).toBe('d-fin');
    expect(insertedRows[0].department).toBe('Finance');
  });

  it('performs NO automatic retry on timeout, network loss, 5xx, or unknown batch errors and marks outcome uncertain', async () => {
    for (const ambiguousError of [
      { message: 'Gateway Timeout', status: 504 },
      { code: '57014', message: 'canceling statement due to statement timeout' },
      { message: 'TypeError: Failed to fetch' },
      { message: 'socket hang up' },
    ]) {
      vi.clearAllMocks();
      const insertCalls: unknown[] = [];

      vi.mocked(supabase.from).mockImplementation((table: string) => {
        if (table === 'branches') {
          return { select: () => ({ eq: () => ({ is: async () => ({ data: [{ id: 'b-hq', code: 'HQ', name: 'Headquarters' }], error: null }) }) }) } as never;
        }
        if (table === 'departments') {
          return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
        }
        if (table === 'employees') {
          return {
            insert: (records: unknown[]) => {
              insertCalls.push(records);
              return { select: async () => ({ data: null, error: ambiguousError }) };
            },
          } as never;
        }
        return {} as never;
      });

      const result = await importEmployees('biz-1', [
        { rowNumber: 2, data: { employee_number: 'EMP-501', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        { rowNumber: 3, data: { employee_number: 'EMP-502', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      ]);

      expect(insertCalls).toHaveLength(1);
      expect(result.outcomeUncertain).toBe(true);
      expect(result.uncertainMessage).toBe('Import outcome uncertain; refresh the employee directory before retrying.');
      expect(result.succeededRows).toEqual([]);
    }
  });

  it('stops row-by-row fallback immediately if an ambiguous error occurs mid-retry while preserving confirmed successes', async () => {
    const insertCalls: Array<Array<{ employee_number: string }>> = [];
    let callIdx = 0;

    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [{ id: 'b-hq', code: 'HQ', name: 'Headquarters' }], error: null }) }) }) } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: Array<{ employee_number: string }>) => {
            insertCalls.push(records);
            callIdx += 1;
            if (callIdx === 1) {
              // Deterministic 23505 batch failure triggers scoped row retries.
              return { select: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }) };
            }
            if (callIdx === 2) {
              // First row succeeds.
              return { select: async () => ({ data: [{ id: 'emp-1' }], error: null }) };
            }
            // Second row times out — must abort without touching third row.
            return { select: async () => ({ data: null, error: { message: 'Upstream timeout', status: 504 } }) };
          },
        } as never;
      }
      return {} as never;
    });

    const result = await importEmployees('biz-1', [
      { rowNumber: 2, data: { employee_number: 'EMP-601', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 3, data: { employee_number: 'EMP-602', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 4, data: { employee_number: 'EMP-603', first_name: 'Carol', last_name: 'Moyo', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
    ]);

    expect(insertCalls).toHaveLength(3);
    expect(result.success).toBe(1);
    expect(result.succeededRows).toEqual([2]);
    expect(result.outcomeUncertain).toBe(true);
    expect(result.uncertainMessage).toBe('Import outcome uncertain; refresh the employee directory before retrying.');
  });

  it('normalizes trimmed case-insensitive employee_number duplicates in validateRows and importEmployees', async () => {
    const preview = validateRows({
      totalRows: 2,
      validRows: 0,
      invalidRows: 0,
      headers: ['employee_number', 'first_name', 'last_name'],
      rows: [
        { rowNumber: 2, data: { employee_number: '  EMP-701 ', first_name: 'A', last_name: 'One' }, errors: [], warnings: [], isValid: true },
        { rowNumber: 3, data: { employee_number: 'emp-701', first_name: 'B', last_name: 'Two' }, errors: [], warnings: [], isValid: true },
      ],
    }, 'employees');

    expect(preview.invalidRows).toBe(1);
    expect(preview.rows[1].errors[0]).toContain('Duplicate employee number');
  });

  it('does NOT fan out into row retries on batch 42501, 401/PGRST301 auth outage, or P0001 generic trigger error', async () => {
    for (const simulatedError of [
      { code: '42501', message: 'new row violates row-level security policy for table "employees"' },
      { code: '42501', message: 'permission denied for table employees', status: 401 },
      { code: 'PGRST301', message: 'JWT expired', status: 401 },
      { code: 'P0001', message: 'Custom trigger exception' },
    ]) {
      const insertCalls: unknown[] = [];

      vi.mocked(supabase.from).mockImplementation((table: string) => {
        if (table === 'branches') {
          return {
            select: () => ({
              eq: () => ({
                is: async () => ({ data: [{ id: 'b-hq', code: 'HQ', name: 'Headquarters' }], error: null }),
              }),
            }),
          } as never;
        }
        if (table === 'departments') {
          return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
        }
        if (table === 'employees') {
          return {
            insert: (records: unknown[]) => {
              insertCalls.push(records);
              return {
                select: async () => ({ data: null, error: simulatedError }),
              };
            },
          } as never;
        }
        return {} as never;
      });

      const result = await importEmployees('biz-1', [
        { rowNumber: 2, data: { employee_number: 'EMP-801', first_name: 'One', last_name: 'User', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        { rowNumber: 3, data: { employee_number: 'EMP-802', first_name: 'Two', last_name: 'User', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        { rowNumber: 4, data: { employee_number: 'EMP-803', first_name: 'Three', last_name: 'User', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      ]);

      expect(insertCalls).toHaveLength(1);
      expect(result.success).toBe(0);
      expect(result.succeededRows).toEqual([]);
      if (simulatedError.code === 'P0001') {
        expect(result.outcomeUncertain).toBe(true);
        expect(result.uncertainMessage).toBe('Import outcome uncertain; refresh the employee directory before retrying.');
      } else {
        expect(result.outcomeUncertain).toBeUndefined();
        expect(result.failed).toBe(3);
        expect(result.errors[0].row).toBe(0);
        expect(result.errors[0].message).toContain('session may have expired or you do not have permission');
      }
    }
  });

  it('aborts remaining row retries immediately if an auth/session 42501 occurs mid-fallback', async () => {
    const insertCalls: unknown[] = [];

    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: [{ id: 'b-hq', code: 'HQ', name: 'Headquarters' }], error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: unknown[]) => {
            insertCalls.push(records);
            if (insertCalls.length === 1) {
              return {
                select: async () => ({
                  data: null,
                  error: { code: '23505', message: 'duplicate key value violates unique constraint' },
                }),
              };
            }
            if (insertCalls.length === 2) {
              return { select: async () => ({ data: [{ id: 'emp-1' }], error: null }) };
            }
            // Session expires before row 3 — must abort without touching row 4.
            return {
              select: async () => ({
                data: null,
                error: { code: '42501', message: 'permission denied for table employees', status: 401 },
              }),
            };
          },
        } as never;
      }
      return {} as never;
    });

    const result = await importEmployees('biz-1', [
      { rowNumber: 2, data: { employee_number: 'EMP-901', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 3, data: { employee_number: 'EMP-902', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      { rowNumber: 4, data: { employee_number: 'EMP-903', first_name: 'Carol', last_name: 'Moyo', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
    ]);

    expect(insertCalls).toHaveLength(3);
    expect(result.success).toBe(1);
    expect(result.succeededRows).toEqual([2]);
    expect(result.failed).toBe(1);
    expect(result.errors).toEqual([
      { row: 3, message: 'Row 3: You do not have permission to import employee "EMP-902" into this branch or your session has expired.' },
    ]);
  });

  it('scopes branch-bound imports via lockedBranchId before DB insert so in-branch rows commit and out-of-branch rows are rejected without 42501 fan-out', async () => {
    const insertCalls: Array<Array<{ employee_number: string; branch_id: string }>> = [];

    vi.mocked(supabase.from).mockImplementation((table: string) => {
      if (table === 'branches') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({
                data: [
                  { id: 'b-hq', code: 'HQ', name: 'Headquarters' },
                  { id: 'b-blz', code: 'BLZ', name: 'Blantyre' },
                ],
                error: null,
              }),
            }),
          }),
        } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: Array<{ employee_number: string; branch_id: string }>) => {
            insertCalls.push(records);
            return {
              select: async () => ({ data: records.map((_, i) => ({ id: `emp-${i}` })), error: null }),
            };
          },
        } as never;
      }
      return {} as never;
    });

    const result = await importEmployees(
      'biz-1',
      [
        { rowNumber: 2, data: { employee_number: 'EMP-801', first_name: 'In', last_name: 'Branch', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        { rowNumber: 3, data: { employee_number: 'EMP-802', first_name: 'Out', last_name: 'Branch', branch_code: 'BLZ' }, errors: [], warnings: [], isValid: true },
      ],
      { lockedBranchId: 'b-hq' },
    );

    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0].map((r) => r.employee_number)).toEqual(['EMP-801']);
    expect(result.success).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.succeededRows).toEqual([2]);
    expect(result.errors).toEqual([
      { row: 3, message: 'You can only import employees into your assigned branch.' },
    ]);
  });
});
