// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { EmployeeListPage } from '@/pages/payroll/EmployeeListPage';
import { EmployeeNewPage } from '@/pages/payroll/EmployeeNewPage';
import { EmployeeDetailPage } from '@/pages/payroll/EmployeeDetailPage';
import { PayRunNewPage } from '@/pages/payroll/PayRunNewPage';
import { repos } from '@/lib/repositories';
import { useAppStore } from '@/store/useAppStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values && 'names' in values ? `${key}:${values.names}` : key),
    i18n: { language: 'en' },
  }),
}));

const businessId = 'business-1';
const branches = [
  { id: 'branch-ho', name: 'Head Office', code: 'HO' },
  { id: 'branch-a49', name: 'Area 49', code: 'A49' },
];
const departments = [
  { id: 'dept-sales', name: 'Sales & Marketing' },
  { id: 'dept-fin', name: 'Finance' },
];

function membership(overrides: Record<string, unknown> = {}) {
  return {
    role: 'owner',
    branch_id: null,
    business: { id: businessId, name: 'Eagle Nova', base_currency: 'MWK' },
    ...overrides,
  };
}

function renderWith(node: React.ReactNode, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useAppStore.setState({ currentBusiness: membership() as never });
  vi.spyOn(repos.branch, 'findActive').mockResolvedValue(branches as never);
  vi.spyOn(repos.department, 'findActive').mockResolvedValue(departments as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CORE-010 — branch and department on the employee pages', () => {
  it('offers branch and department on create and saves both', async () => {
    const createEmployee = vi.spyOn(repos.payrollFullCycle, 'createEmployee').mockResolvedValue({ id: 'employee-new' });

    renderWith(<EmployeeNewPage />, '/payroll/employees/new');

    // The controls that #307 removed are back, and the branch is required
    // because this business has branches.
    const branchSelect = await screen.findByLabelText('payroll.branch');
    expect(await screen.findByLabelText('payroll.departmentSelect')).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/payroll.firstName/), { target: { value: 'Grace' } });
    fireEvent.change(screen.getByLabelText(/payroll.lastName/), { target: { value: 'Moyo' } });
    fireEvent.change(screen.getByLabelText(/payroll.grossSalary/), { target: { value: '250000' } });
    fireEvent.change(branchSelect, { target: { value: 'branch-a49' } });
    fireEvent.change(screen.getByLabelText('payroll.departmentSelect'), { target: { value: 'dept-sales' } });
    fireEvent.click(screen.getByRole('button', { name: 'payroll.saveEmployee' }));

    await waitFor(() => expect(createEmployee).toHaveBeenCalledWith(businessId, expect.objectContaining({
      branch_id: 'branch-a49',
      department_id: 'dept-sales',
    })));
  });

  it('refuses to save a create with no branch when the business has branches', async () => {
    const createEmployee = vi.spyOn(repos.payrollFullCycle, 'createEmployee').mockResolvedValue({ id: 'employee-new' });

    renderWith(<EmployeeNewPage />, '/payroll/employees/new');

    fireEvent.change(await screen.findByLabelText(/payroll.firstName/), { target: { value: 'Grace' } });
    fireEvent.change(screen.getByLabelText(/payroll.lastName/), { target: { value: 'Moyo' } });
    fireEvent.change(screen.getByLabelText(/payroll.grossSalary/), { target: { value: '250000' } });
    fireEvent.click(screen.getByRole('button', { name: 'payroll.saveEmployee' }));

    expect((await screen.findByRole('alert')).textContent).toContain('payroll.employeeBranchRequired');
    expect(createEmployee).not.toHaveBeenCalled();
  });

  it('does not require a branch when the business has none', async () => {
    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([] as never);
    const createEmployee = vi.spyOn(repos.payrollFullCycle, 'createEmployee').mockResolvedValue({ id: 'employee-new' });

    renderWith(<EmployeeNewPage />, '/payroll/employees/new');

    fireEvent.change(await screen.findByLabelText(/payroll.firstName/), { target: { value: 'Grace' } });
    fireEvent.change(screen.getByLabelText(/payroll.lastName/), { target: { value: 'Moyo' } });
    fireEvent.change(screen.getByLabelText(/payroll.grossSalary/), { target: { value: '250000' } });
    fireEvent.click(screen.getByRole('button', { name: 'payroll.saveEmployee' }));

    await waitFor(() => expect(createEmployee).toHaveBeenCalledWith(businessId, expect.objectContaining({
      branch_id: null,
      department_id: null,
    })));
  });

  it('saves both columns from the edit form', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-1', first_name: 'Ada', last_name: 'Lovelace', employee_number: 'EMP-001',
      status: 'active', gross_salary: 300000, pay_frequency: 'monthly', hire_date: '2024-03-01',
      branch_id: 'branch-ho', department_id: 'dept-fin', contracts: [], components: [],
    });
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([] as never);
    const updateEmployee = vi.spyOn(repos.payrollFullCycle, 'updateEmployee').mockResolvedValue({});

    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/payroll/employees/employee-1']}>
          <Routes><Route path="/payroll/employees/:id" element={<EmployeeDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /payroll.editEmployee/ }));
    const branchSelect = await screen.findByLabelText('payroll.branch') as HTMLSelectElement;
    // The edit form arrives carrying the employee's current attribution.
    await waitFor(() => expect(branchSelect.value).toBe('branch-ho'));
    expect((screen.getByLabelText('payroll.departmentSelect') as HTMLSelectElement).value).toBe('dept-fin');
    fireEvent.change(branchSelect, { target: { value: 'branch-a49' } });
    fireEvent.change(screen.getByLabelText('payroll.departmentSelect'), { target: { value: 'dept-sales' } });
    fireEvent.click(screen.getByRole('button', { name: /payroll.saveChanges/ }));

    await waitFor(() => expect(updateEmployee).toHaveBeenCalledWith(businessId, 'employee-1', expect.objectContaining({
      branch_id: 'branch-a49',
      department_id: 'dept-sales',
    })));
  });

  it('locks the branch to a branch-bound user', async () => {
    useAppStore.setState({ currentBusiness: membership({ branch_id: 'branch-ho' }) as never });

    renderWith(<EmployeeNewPage />, '/payroll/employees/new');

    const branchSelect = await screen.findByLabelText('payroll.branch') as HTMLSelectElement;
    expect(branchSelect.disabled).toBe(true);
    expect(branchSelect.value).toBe('branch-ho');
    // Only the allowed branch is offered.
    await waitFor(() => expect(branchSelect.querySelectorAll('option')).toHaveLength(1));
  });

  it('flags an employee with no branch in the list', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployees').mockResolvedValue({
      rows: [
        { id: 'employee-1', first_name: 'Aisha', last_name: 'Banda', employee_number: 'EMP-001', status: 'active', branch_id: 'branch-ho', branch: { name: 'Head Office' }, gross_salary: 180000 },
        { id: 'employee-2', first_name: 'Peter', last_name: 'Phiri', employee_number: 'EMP-002', status: 'active', branch_id: null, gross_salary: 220000 },
      ],
      count: 2, page: 1, pageSize: 25,
    });

    renderWith(<EmployeeListPage />);

    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    expect(screen.getByText('Head Office')).toBeTruthy();
    // The flag the owner asked for, in plain words.
    expect(screen.getByText('payroll.noBranchPayrollBlock')).toBeTruthy();
  });
});

describe('CORE-010 — the pay-run screen names the employees that block a run', () => {
  it('lists them instead of surfacing SQLSTATE 23502', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployeesMissingBranch').mockResolvedValue([
      { id: 'employee-2', name: 'Peter Phiri', employeeNumber: 'EMP-002' },
    ]);

    renderWith(<PayRunNewPage />, '/payroll/pay-runs/new');

    expect(await screen.findByText('payroll.payRunBlockedTitle')).toBeTruthy();
    expect(screen.getByText(/Peter Phiri/)).toBeTruthy();
    expect(screen.getByText('payroll.payRunBlockedAction')).toBeTruthy();
    expect(screen.queryByText(/23502/)).toBeNull();
  });

  it('translates a 23502 from the database into names, not a code', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployeesMissingBranch').mockResolvedValue([
      { id: 'employee-2', name: 'Peter Phiri', employeeNumber: 'EMP-002' },
    ]);
    vi.spyOn(repos.payrollFullCycle, 'getPayRunByPeriod').mockResolvedValue(null as never);
    vi.spyOn(repos.payrollFullCycle, 'calculatePayRun').mockRejectedValue(
      new Error('Employee EMP-002 (Peter Phiri) has no branch assigned. Assign a branch before calculating payroll.'),
    );

    renderWith(<PayRunNewPage />, '/payroll/pay-runs/new');

    await screen.findByText('payroll.payRunBlockedTitle');
    fireEvent.click(screen.getByRole('button', { name: /payroll.calculatePayRun/ }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('payroll.calculateBlockedNoBranchNames:Peter Phiri');
    expect(alert.textContent).not.toContain('23502');
  });
});
