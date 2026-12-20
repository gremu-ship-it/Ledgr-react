// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { EmployeeListPage } from '@/pages/payroll/EmployeeListPage';
import { EmployeeNewPage } from '@/pages/payroll/EmployeeNewPage';
import { EmployeeDetailPage } from '@/pages/payroll/EmployeeDetailPage';
import { ImportEmployeesModal } from '@/components/payroll/ImportEmployeesModal';
import { repos } from '@/lib/repositories';
import { realSupabase } from '@/lib/supabase';
import * as dataImportService from '@/services/dataImportService';
import { useAppStore } from '@/store/useAppStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const value = values?.code ?? values?.reason ?? values?.reference;
      return value ? `${key}:${String(value)}` : key;
    },
    i18n: { language: 'en' },
  }),
}));

const business = {
  role: 'owner',
  business: { id: 'business-1', name: 'Test Business', base_currency: 'MWK' },
};

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="current-location">{location.pathname}</output>;
}

function renderPage(page: React.ReactNode, initialPath = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <LocationProbe />
        {page}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderDetailPage(initialPath = '/payroll/employees/employee-1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <LocationProbe />
        <Routes><Route path="/payroll/employees/:id" element={<EmployeeDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  useAppStore.setState({ currentBusiness: business });
});

describe('employee management pages', () => {
  it('loads a searchable and status-filtered employee directory', async () => {
    const getEmployees = vi.spyOn(repos.payrollFullCycle, 'getEmployees').mockImplementation(async (_businessId, filters = {}) => {
      const allRows = [
        { id: 'employee-1', first_name: 'Aisha', last_name: 'Banda', employee_number: 'EMP-001', status: 'active', gross_salary: 180000, department: 'Finance', job_title: 'Clerk', hire_date: '2024-01-03' },
        { id: 'employee-2', first_name: 'Peter', last_name: 'Phiri', employee_number: 'EMP-002', status: 'on_leave', gross_salary: 220000, department: 'Sales', job_title: 'Lead', hire_date: '2023-08-11' },
      ];
      const filtered = allRows.filter((row) => (!filters.search || `${row.first_name} ${row.last_name} ${row.employee_number}`.toLowerCase().includes(filters.search.toLowerCase()))
        && (!filters.status || row.status === filters.status));
      return { rows: filtered, count: filtered.length, page: filters.page ?? 1, pageSize: filters.pageSize ?? 25 };
    });

    renderPage(<EmployeeListPage />);
    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    expect(screen.getByText('Peter Phiri')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('payroll.searchEmployees'), { target: { value: 'EMP-002' } });
    expect(await screen.findByText('Peter Phiri')).toBeTruthy();
    await waitFor(() => expect(getEmployees).toHaveBeenLastCalledWith('business-1', expect.objectContaining({ search: 'EMP-002' })));
    expect(screen.queryByText('Aisha Banda')).toBeNull();

    fireEvent.change(screen.getByLabelText('payroll.status'), { target: { value: 'on_leave' } });
    await waitFor(() => expect(getEmployees).toHaveBeenLastCalledWith('business-1', expect.objectContaining({ status: 'on_leave' })));
  });

  it('validates and saves the new employee form using the repository', async () => {
    const createEmployee = vi.spyOn(repos.payrollFullCycle, 'createEmployee').mockResolvedValue({ id: 'employee-new' });
    renderPage(<EmployeeNewPage />, '/payroll/employees/new');

    fireEvent.change(screen.getByLabelText(/payroll.firstName/), { target: { value: 'Grace' } });
    fireEvent.change(screen.getByLabelText(/payroll.lastName/), { target: { value: 'Moyo' } });
    fireEvent.change(screen.getByLabelText(/payroll.grossSalary/), { target: { value: '250000' } });
    fireEvent.click(screen.getByRole('button', { name: 'payroll.saveEmployee' }));

    await waitFor(() => expect(createEmployee).toHaveBeenCalledWith('business-1', expect.objectContaining({
      first_name: 'Grace', last_name: 'Moyo', gross_salary: 250000, currency: 'MWK', hire_date: expect.any(String),
    })));
    await waitFor(() => expect(screen.getByTestId('current-location').textContent).toBe('/payroll/employees/employee-new'));
  });

  it('shows a localized safe reference code when employee creation fails', async () => {
    const failure = new Error('database failure') as Error & { cause?: unknown };
    failure.cause = { code: '22023' };
    vi.spyOn(repos.payrollFullCycle, 'createEmployee').mockRejectedValue(failure);
    renderPage(<EmployeeNewPage />, '/payroll/employees/new');

    fireEvent.change(screen.getByLabelText(/payroll.firstName/), { target: { value: 'Grace' } });
    fireEvent.change(screen.getByLabelText(/payroll.lastName/), { target: { value: 'Moyo' } });
    fireEvent.change(screen.getByLabelText(/payroll.grossSalary/), { target: { value: '250000' } });
    fireEvent.click(screen.getByRole('button', { name: 'payroll.saveEmployee' }));

    expect((await screen.findByRole('alert')).textContent).toContain('payroll.employeeSaveFailedWithCode:22023');
  });

  it('shows employee overview, pay-component overrides, leave balances, and accrual action', async () => {
    const getEmployee = vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-1', first_name: 'Ada', last_name: 'Lovelace', employee_number: 'EMP-001', status: 'active',
      department: 'Engineering', job_title: 'Analyst', hire_date: '2024-03-01', gross_salary: 300000,
      pay_frequency: 'bi_weekly', contracts: [], components: [],
    });
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([
      { id: 'component-1', name: 'Housing allowance', component_type: 'earning', calculation_basis: 'fixed', default_amount: 25000, default_rate: 0 },
    ]);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([
      { id: 'balance-1', year: new Date().getFullYear(), entitled_days: 18, used_days: 4, leave_type: { name: 'Annual leave' } },
    ]);
    const accrueLeave = vi.spyOn(repos.payrollFullCycle, 'accrueLeave').mockResolvedValue({});

    renderDetailPage();
    expect(await screen.findByRole('heading', { name: 'Ada Lovelace' })).toBeTruthy();
    expect(screen.getByText('payroll.frequencyBiweekly')).toBeTruthy();
    expect(getEmployee).toHaveBeenCalledWith('business-1', 'employee-1');

    fireEvent.click(screen.getByRole('tab', { name: 'payroll.payComponentsTab' }));
    expect(await screen.findByText('Housing allowance')).toBeTruthy();
    expect(screen.getByRole('button', { name: /payroll.addOverride/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'payroll.leaveBalanceTab' }));
    expect(await screen.findByText('Annual leave')).toBeTruthy();
    expect(screen.getByText('14 payroll.days')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /payroll.accrueLeave/ }));
    await waitFor(() => expect(accrueLeave).toHaveBeenCalledWith('business-1', new Date().getFullYear(), new Date().getMonth() + 1));
  });

  it('shows a P0001 refusal when leave accrual is refused', async () => {
    const message = 'Leave accrual is not available for this payroll role.';
    const refusal = Object.assign(new Error(message), { cause: { code: 'P0001' } });
    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-1', first_name: 'Ada', last_name: 'Lovelace', employee_number: 'EMP-001', status: 'active',
      contracts: [], components: [],
    });
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([]);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([]);
    vi.spyOn(repos.payrollFullCycle, 'accrueLeave').mockRejectedValue(refusal);

    renderDetailPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'payroll.leaveBalanceTab' }));
    fireEvent.click(await screen.findByRole('button', { name: /payroll.accrueLeave/ }));

    expect((await screen.findByRole('alert')).textContent).toBe(`payroll.leaveAccrualRefused:${message}`);
  });

  it('wires Bulk Import Employees modal from the employee directory header and empty state with branch and department columns', async () => {
    const getEmployees = vi.spyOn(repos.payrollFullCycle, 'getEmployees')
      .mockResolvedValueOnce({ rows: [], count: 0, page: 1, pageSize: 25 })
      .mockResolvedValue({
        rows: [{
          id: 'employee-imported',
          first_name: 'Chisomo',
          last_name: 'Mwale',
          employee_number: 'EMP-050',
          status: 'active',
          branch_id: 'branch-ho',
          branch: { name: 'Head Office' },
          department_id: 'dept-fin',
          department_rel: { name: 'Finance' },
          gross_salary: 350000,
          hire_date: '2026-12-01',
        }],
        count: 1,
        page: 1,
        pageSize: 25,
      });
    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([
      { id: 'branch-ho', name: 'Head Office', code: 'HQ' } as never,
    ]);
    vi.spyOn(repos.department, 'findActive').mockResolvedValue([
      { id: 'dept-fin', name: 'Finance', code: 'FIN', cost_centre: 'FIN-01' } as never,
    ]);
    vi.spyOn(dataImportService, 'parseCSVFile').mockResolvedValue({
      totalRows: 1,
      validRows: 1,
      invalidRows: 0,
      headers: ['first_name', 'last_name', 'employee_number', 'branch_code', 'cost_centre_code', 'gross_salary'],
      rows: [{
        rowNumber: 2,
        data: {
          first_name: 'Chisomo',
          last_name: 'Mwale',
          employee_number: 'EMP-050',
          branch_code: 'HQ',
          cost_centre_code: 'FIN-01',
          gross_salary: '350000',
        },
        errors: [],
        warnings: [],
        isValid: true,
      }],
    });
    const importSpy = vi.spyOn(dataImportService, 'importEmployees').mockResolvedValue({
      success: 1,
      failed: 0,
      errors: [],
    });

    const { container } = renderPage(<EmployeeListPage />);
    expect(await screen.findByText('payroll.noEmployeesYet')).toBeTruthy();

    const importButtons = screen.getAllByRole('button', { name: 'payroll.importCsv' });
    expect(importButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(importButtons[1]);

    expect(await screen.findByRole('heading', { name: 'Bulk Import Employees' })).toBeTruthy();
    expect(screen.getByText(/Available Branches:.*Head Office \(HQ\)/)).toBeTruthy();

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const csvFile = new File(
      ['first_name,last_name,employee_number,branch_code,cost_centre_code,gross_salary\nChisomo,Mwale,EMP-050,HQ,FIN-01,350000\n'],
      'employees.csv',
      { type: 'text/csv' },
    );
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    expect(await screen.findByText('Branch Code')).toBeTruthy();
    expect(screen.getByText('Cost Centre Code')).toBeTruthy();
    expect(screen.getByText('Chisomo Mwale')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Import 1 Employees/ }));

    await waitFor(() => expect(importSpy).toHaveBeenCalledWith(
      'business-1',
      expect.arrayContaining([
        expect.objectContaining({
          data: expect.objectContaining({ branch_code: 'HQ', cost_centre_code: 'FIN-01' }),
        }),
      ]),
      { lockedBranchId: null },
    ));
    await waitFor(() => expect(getEmployees).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Chisomo Mwale')).toBeTruthy();
    expect(within(table).getByText('Head Office')).toBeTruthy();
    expect(within(table).getByText('Finance')).toBeTruthy();
  });

  it('keeps ImportEmployeesModal open on partial CSV failure, shows row-numbered errors, and inserts only the fixed row on retry', async () => {
    const existingNumbers = new Set(['EMP-EXISTING']);
    const committedNumbers: string[] = [];
    const insertCalls: Array<Array<{ employee_number: string }>> = [];

    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([
      { id: 'branch-ho', name: 'Head Office', code: 'HQ' } as never,
    ]);
    vi.spyOn(repos.department, 'findActive').mockResolvedValue([
      { id: 'dept-fin', name: 'Finance', code: 'FIN', cost_centre: 'FIN-01' } as never,
    ]);
    vi.spyOn(realSupabase, 'from').mockImplementation((table: string) => {
      if (table === 'branches') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: [{ id: 'branch-ho', code: 'HQ', name: 'Head Office' }], error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'departments') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: [{ id: 'dept-fin', code: 'FIN', cost_centre: 'FIN-01', name: 'Finance', branch_id: 'branch-ho' }], error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: Array<{ employee_number: string }>) => {
            insertCalls.push(records);
            return {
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
                  committedNumbers.push(r.employee_number);
                }
                return { data: records.map((_, i) => ({ id: `emp-${committedNumbers.length}-${i}` })), error: null };
              },
            };
          },
        } as never;
      }
      return {} as never;
    });

    vi.spyOn(dataImportService, 'parseCSVFile').mockResolvedValue({
      totalRows: 3,
      validRows: 3,
      invalidRows: 0,
      headers: ['employee_number', 'first_name', 'last_name', 'branch_code', 'cost_centre_code', 'gross_salary'],
      rows: [
        {
          rowNumber: 2,
          data: { employee_number: 'EMP-NEW1', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ', cost_centre_code: 'FIN-01', gross_salary: '300000' },
          errors: [],
          warnings: [],
          isValid: true,
        },
        {
          rowNumber: 3,
          data: { employee_number: 'EMP-NEW2', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ', cost_centre_code: 'FIN-01', gross_salary: '320000' },
          errors: [],
          warnings: [],
          isValid: true,
        },
        {
          rowNumber: 4,
          data: { employee_number: 'EMP-EXISTING', first_name: 'Carol', last_name: 'Moyo', branch_code: 'HQ', cost_centre_code: 'FIN-01', gross_salary: '340000' },
          errors: [],
          warnings: [],
          isValid: true,
        },
      ],
    });

    const onClose = vi.fn();
    const onSuccess = vi.fn();
    const { container } = renderPage(
      <ImportEmployeesModal businessId="business-1" onClose={onClose} onSuccess={onSuccess} />,
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const csvFile = new File(['dummy'], 'partial.csv', { type: 'text/csv' });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    const importBtn = await screen.findByRole('button', { name: /Import 3 Employees/ });
    fireEvent.click(importBtn);

    const status = await screen.findByText(/2 employees created successfully/);
    const resultContainer = status.closest('[role="status"]')!;
    expect(resultContainer.textContent).toContain('1 failed');
    expect(resultContainer.textContent).toContain('Row 4: Employee number "EMP-EXISTING" already exists in this business.');

    expect(committedNumbers).toEqual(['EMP-NEW1', 'EMP-NEW2']);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    // Modal must stay open when any row fails.
    await new Promise((r) => setTimeout(r, 1900));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Bulk Import Employees' })).toBeTruthy();

    // Fix the failed row's employee_number and retry: only the fixed row is inserted.
    insertCalls.length = 0;
    const row4Input = screen.getByLabelText('Employee number row 4') as HTMLInputElement;
    fireEvent.change(row4Input, { target: { value: 'EMP-NEW3' } });

    const retryBtn = screen.getByRole('button', { name: /Retry Failed \(1\)/ });
    fireEvent.click(retryBtn);

    const retryStatus = await screen.findByText(/1 employees created successfully/);
    expect(retryStatus.closest('[role="status"]')!.textContent).not.toContain('failed');

    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0].map((r) => r.employee_number)).toEqual(['EMP-NEW3']);
    expect(committedNumbers).toEqual(['EMP-NEW1', 'EMP-NEW2', 'EMP-NEW3']);
    expect(onSuccess).toHaveBeenCalledTimes(2);
  });

  it('keeps ImportEmployeesModal open with uncertain-outcome notice and performs NO retry on timeout/5xx', async () => {
    const insertCalls: Array<Array<{ employee_number: string }>> = [];

    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([
      { id: 'branch-ho', name: 'Head Office', code: 'HQ' } as never,
    ]);
    vi.spyOn(repos.department, 'findActive').mockResolvedValue([]);
    vi.spyOn(realSupabase, 'from').mockImplementation((table: string) => {
      if (table === 'branches') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [{ id: 'branch-ho', code: 'HQ', name: 'Head Office' }], error: null }) }) }) } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: Array<{ employee_number: string }>) => {
            insertCalls.push(records);
            return { select: async () => ({ data: null, error: { message: 'Gateway Timeout', status: 504 } }) };
          },
        } as never;
      }
      return {} as never;
    });

    vi.spyOn(dataImportService, 'parseCSVFile').mockResolvedValue({
      totalRows: 2,
      validRows: 2,
      invalidRows: 0,
      headers: ['employee_number', 'first_name', 'last_name', 'branch_code'],
      rows: [
        { rowNumber: 2, data: { employee_number: 'EMP-T1', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        { rowNumber: 3, data: { employee_number: 'EMP-T2', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
      ],
    });

    const onClose = vi.fn();
    const onSuccess = vi.fn();
    const { container } = renderPage(
      <ImportEmployeesModal businessId="business-1" onClose={onClose} onSuccess={onSuccess} />,
    );

    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['dummy'], 'timeout.csv', { type: 'text/csv' })] },
    });

    fireEvent.click(await screen.findByRole('button', { name: /Import 2 Employees/ }));

    const uncertainBanner = await screen.findByText('Import outcome uncertain; refresh the employee directory before retrying.');
    const statusBox = uncertainBanner.closest('[role="status"]')!;
    expect(statusBox.textContent).not.toContain('0 employees created');
    expect(insertCalls).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('makes failed rows beyond preview row 50 inspectable, editable, and retriable without resubmitting earlier successes', async () => {
    const existingNumbers = new Set(['EMP-055']);
    const insertCalls: Array<Array<{ employee_number: string }>> = [];
    const committedNumbers: string[] = [];

    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([
      { id: 'branch-ho', name: 'Head Office', code: 'HQ' } as never,
    ]);
    vi.spyOn(repos.department, 'findActive').mockResolvedValue([]);
    vi.spyOn(realSupabase, 'from').mockImplementation((table: string) => {
      if (table === 'branches') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [{ id: 'branch-ho', code: 'HQ', name: 'Head Office' }], error: null }) }) }) } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: Array<{ employee_number: string }>) => {
            insertCalls.push(records);
            return {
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
                  committedNumbers.push(r.employee_number);
                }
                return { data: records.map((_, i) => ({ id: `emp-${committedNumbers.length}-${i}` })), error: null };
              },
            };
          },
        } as never;
      }
      return {} as never;
    });

    const rows55 = Array.from({ length: 55 }, (_, i) => {
      const idx = i + 1;
      const num = `EMP-${String(idx).padStart(3, '0')}`;
      return {
        rowNumber: idx + 1,
        data: { employee_number: num, first_name: `First${idx}`, last_name: `Last${idx}`, branch_code: 'HQ' },
        errors: [],
        warnings: [],
        isValid: true,
      };
    });

    vi.spyOn(dataImportService, 'parseCSVFile').mockResolvedValue({
      totalRows: 55,
      validRows: 55,
      invalidRows: 0,
      headers: ['employee_number', 'first_name', 'last_name', 'branch_code'],
      rows: rows55,
    });

    const onClose = vi.fn();
    const onSuccess = vi.fn();
    const { container } = renderPage(
      <ImportEmployeesModal businessId="business-1" onClose={onClose} onSuccess={onSuccess} />,
    );

    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['dummy'], 'large.csv', { type: 'text/csv' })] },
    });

    fireEvent.click(await screen.findByRole('button', { name: /Import 55 Employees/ }));

    const status = await screen.findByText(/54 employees created successfully/);
    expect(status.closest('[role="status"]')!.textContent).toContain('1 failed');
    // Row 56 (index 54, EMP-055) is beyond the initial 50-row preview slice and must be inspectable and editable.
    const row56Input = screen.getByLabelText('Employee number row 56') as HTMLInputElement;
    expect(row56Input.value).toBe('EMP-055');

    insertCalls.length = 0;
    fireEvent.change(row56Input, { target: { value: 'EMP-055-FIXED' } });
    fireEvent.click(screen.getByRole('button', { name: /Retry Failed \(1\)/ }));

    await screen.findByText(/1 employees created successfully/);
    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0].map((r) => r.employee_number)).toEqual(['EMP-055-FIXED']);
    expect(committedNumbers).toHaveLength(55);
    expect(committedNumbers).toContain('EMP-055-FIXED');
  });

  it('skips already-imported employees when re-uploading a partial CSV across modal reopen on EmployeeListPage', async () => {
    const existingNumbers = new Set(['EMP-RE-2']);
    const insertCalls: Array<Array<{ employee_number: string }>> = [];
    const committedNumbers: string[] = [];

    vi.spyOn(repos.payrollFullCycle, 'getEmployees').mockResolvedValue({ rows: [], count: 0, page: 1, pageSize: 25 });
    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([
      { id: 'branch-ho', name: 'Head Office', code: 'HQ' } as never,
    ]);
    vi.spyOn(repos.department, 'findActive').mockResolvedValue([]);
    vi.spyOn(realSupabase, 'from').mockImplementation((table: string) => {
      if (table === 'branches') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [{ id: 'branch-ho', code: 'HQ', name: 'Head Office' }], error: null }) }) }) } as never;
      }
      if (table === 'departments') {
        return { select: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) } as never;
      }
      if (table === 'employees') {
        return {
          insert: (records: Array<{ employee_number: string }>) => {
            insertCalls.push(records);
            return {
              select: async () => {
                const conflict = records.find((r) => existingNumbers.has(r.employee_number.toLowerCase()) || existingNumbers.has(r.employee_number));
                if (conflict) {
                  return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
                }
                for (const r of records) {
                  existingNumbers.add(r.employee_number);
                  committedNumbers.push(r.employee_number);
                }
                return { data: records.map((_, i) => ({ id: `emp-${committedNumbers.length}-${i}` })), error: null };
              },
            };
          },
        } as never;
      }
      return {} as never;
    });

    vi.spyOn(dataImportService, 'parseCSVFile')
      .mockResolvedValueOnce({
        totalRows: 2,
        validRows: 2,
        invalidRows: 0,
        headers: ['employee_number', 'first_name', 'last_name', 'branch_code'],
        rows: [
          { rowNumber: 2, data: { employee_number: 'EMP-RE-1', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
          { rowNumber: 3, data: { employee_number: 'EMP-RE-2', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        ],
      })
      .mockResolvedValueOnce({
        totalRows: 2,
        validRows: 2,
        invalidRows: 0,
        headers: ['employee_number', 'first_name', 'last_name', 'branch_code'],
        rows: [
          { rowNumber: 2, data: { employee_number: 'emp-re-1', first_name: 'Alice', last_name: 'Banda', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
          { rowNumber: 3, data: { employee_number: 'EMP-RE-2-NEW', first_name: 'Bob', last_name: 'Phiri', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        ],
      });

    const { container } = renderPage(<EmployeeListPage />);
    expect(await screen.findByText('payroll.noEmployeesYet')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'payroll.importCsv' })[0]);
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['dummy'], 'partial1.csv', { type: 'text/csv' })] },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Import 2 Employees/ }));
    await screen.findByText(/1 employees created successfully/);

    // Close modal, reopen modal, and re-upload corrected CSV with the already-imported row in lowercase.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'payroll.importCsv' })[0]);
    insertCalls.length = 0;

    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['dummy'], 'partial2.csv', { type: 'text/csv' })] },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Retry Failed \(1\)/ }));
    await screen.findByText(/1 employees created successfully/);

    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0].map((r) => r.employee_number)).toEqual(['EMP-RE-2-NEW']);
    expect(committedNumbers).toEqual(['EMP-RE-1', 'EMP-RE-2-NEW']);
  });

  it('does not fan out into row retries on a batch 42501 auth/session rejection in ImportEmployeesModal and keeps modal open', async () => {
    useAppStore.setState({
      currentBusiness: {
        role: 'payroll_manager',
        branch_id: 'branch-ho',
        business: { id: 'business-1', name: 'Test Business', base_currency: 'MWK' },
      } as never,
    });

    const insertCalls: unknown[] = [];
    vi.spyOn(repos.payrollFullCycle, 'getEmployees').mockResolvedValue({ rows: [], count: 0, page: 1, pageSize: 25 });
    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([
      { id: 'branch-ho', name: 'Head Office', code: 'HQ' } as never,
      { id: 'branch-blz', name: 'Blantyre', code: 'BLZ' } as never,
    ]);
    vi.spyOn(repos.department, 'findActive').mockResolvedValue([]);
    vi.spyOn(realSupabase, 'from').mockImplementation((table: string) => {
      if (table === 'branches') {
        return {
          select: () => ({
            eq: () => ({
              is: async () => ({ data: [{ id: 'branch-ho', code: 'HQ', name: 'Head Office' }], error: null }),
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
              select: async () => ({
                data: null,
                error: { code: '42501', message: 'new row violates row-level security policy for table "employees"' },
              }),
            };
          },
        } as never;
      }
      return {} as never;
    });

    vi.spyOn(dataImportService, 'parseCSVFile').mockResolvedValue({
      totalRows: 2,
      validRows: 2,
      invalidRows: 0,
      headers: ['employee_number', 'first_name', 'last_name', 'branch_code'],
      rows: [
        { rowNumber: 2, data: { employee_number: 'EMP-PM-1', first_name: 'Scoped', last_name: 'User', branch_code: 'HQ' }, errors: [], warnings: [], isValid: true },
        { rowNumber: 3, data: { employee_number: 'EMP-PM-2', first_name: 'Blank', last_name: 'Defaulted', branch_code: '' }, errors: [], warnings: [], isValid: true },
      ],
    });

    const { container } = renderPage(<EmployeeListPage />);
    expect(await screen.findByText('payroll.noEmployeesYet')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'payroll.importCsv' })[0]);
    expect(screen.getByText(/Available Branches: Head Office \(HQ\)$/)).toBeTruthy();

    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['dummy'], 'pm.csv', { type: 'text/csv' })] },
    });
    fireEvent.click(await screen.findByRole('button', { name: /Import 2 Employees/ }));

    await screen.findByText(/session may have expired or you do not have permission/i);
    expect(insertCalls).toHaveLength(1);
    expect(screen.getByText('Bulk Import Employees')).toBeTruthy();
  });
});
