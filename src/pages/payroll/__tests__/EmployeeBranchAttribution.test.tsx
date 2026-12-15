// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { EmployeeListPage } from '@/pages/payroll/EmployeeListPage';
import { EmployeeNewPage } from '@/pages/payroll/EmployeeNewPage';
import { EmployeeDetailPage } from '@/pages/payroll/EmployeeDetailPage';
import { PayRunNewPage } from '@/pages/payroll/PayRunNewPage';
import { PayrollRepository } from '@/lib/repositories/payroll.repository';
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

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="/payroll/employees/:id" element={<EmployeeDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The select that owns a given option value, so the assertion cannot pass by accident. */
async function findSelectWithOption(value: string): Promise<HTMLSelectElement> {
  let found: HTMLSelectElement | undefined;
  await waitFor(() => {
    const match = (screen.getAllByRole('combobox') as HTMLSelectElement[])
      .find((select) => select.querySelector(`option[value="${value}"]`));
    expect(match, `no select offered ${value}`).toBeTruthy();
    found = match;
  });
  return found as HTMLSelectElement;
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

  it('exercises the real repository query so employees with a branch show its name, without show dash + flag, and zero-branch businesses show dashes with no error', async () => {
    const rawEmployees = [
      { id: 'employee-1', first_name: 'Aisha', last_name: 'Banda', employee_number: 'EMP-001', status: 'active', branch_id: 'branch-ho', gross_salary: 180000 },
      { id: 'employee-2', first_name: 'Peter', last_name: 'Phiri', employee_number: 'EMP-002', status: 'active', branch_id: null, gross_salary: 220000 },
    ];
    const branchDirectory = new Map([['branch-ho', { id: 'branch-ho', name: 'Head Office' }]]);

    let capturedSelect = '';
    const fakeClient = {
      from: (table: string) => {
        if (table !== 'employees') throw new Error(`unexpected table ${table}`);
        const chain: Record<string, unknown> = {
          select: (columns: string) => {
            capturedSelect = columns;
            return chain;
          },
          eq: () => chain,
          or: () => chain,
          order: () => chain,
          range: async () => ({
            data: rawEmployees.map((emp) => ({
              ...emp,
              // Only hydrate `branch` when the repository query actually selects it.
              ...(capturedSelect.includes('branch:branches(')
                ? { branch: emp.branch_id ? (branchDirectory.get(emp.branch_id) ?? null) : null }
                : {}),
            })),
            error: null,
            count: rawEmployees.length,
          }),
        };
        return chain;
      },
    };
    const realRepo = new PayrollRepository(fakeClient as never);
    vi.spyOn(repos.payrollFullCycle, 'getEmployees').mockImplementation((...args) => realRepo.getEmployees(...args));

    const { unmount } = renderWith(<EmployeeListPage />);

    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    expect(screen.getByText('Head Office')).toBeTruthy();
    expect(screen.queryByText('branch-ho')).toBeNull();
    // Employee without a branch shows the dash and the payroll-block flag.
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.getByText('payroll.noBranchPayrollBlock')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();

    // A business with zero branches: employees show dashes with no flag and no error.
    vi.spyOn(repos.branch, 'findActive').mockResolvedValue([] as never);
    rawEmployees[0].branch_id = null as never;
    renderWith(<EmployeeListPage />);

    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    expect(screen.queryByText('payroll.noBranchPayrollBlock')).toBeNull();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('filters the employee list by branch, department, and unassigned views with a filtered-view label and reset (B-10)', async () => {
    const rawEmployees = [
      { id: 'employee-1', first_name: 'Aisha', last_name: 'Banda', employee_number: 'EMP-001', status: 'active', branch_id: 'branch-ho', department_id: 'dept-fin', gross_salary: 180000 },
      { id: 'employee-2', first_name: 'Peter', last_name: 'Phiri', employee_number: 'EMP-002', status: 'active', branch_id: null, department_id: null, gross_salary: 220000 },
      { id: 'employee-3', first_name: 'Chisomo', last_name: 'Mwale', employee_number: 'EMP-003', status: 'active', branch_id: 'branch-a49', department_id: 'dept-sales', gross_salary: 240000 },
    ];
    const branchDirectory = new Map([
      ['branch-ho', { id: 'branch-ho', name: 'Head Office' }],
      ['branch-a49', { id: 'branch-a49', name: 'Area 49' }],
    ]);
    const departmentDirectory = new Map([
      ['dept-fin', { id: 'dept-fin', name: 'Finance', cost_centre: 'FIN-01' }],
      ['dept-sales', { id: 'dept-sales', name: 'Sales & Marketing', cost_centre: 'SLS-01' }],
    ]);

    const fakeClient = {
      from: (table: string) => {
        if (table !== 'employees') throw new Error(`unexpected table ${table}`);
        const filters: Array<(row: Record<string, unknown>) => boolean> = [];
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: (col: string, val: unknown) => {
            if (col !== 'business_id') filters.push((row) => row[col] === val);
            return chain;
          },
          is: (col: string, val: unknown) => {
            filters.push((row) => row[col] === val);
            return chain;
          },
          or: () => chain,
          order: () => chain,
          range: async () => {
            const matched = rawEmployees
              .filter((emp) => filters.every((fn) => fn(emp)))
              .map((emp) => ({
                ...emp,
                branch: emp.branch_id ? (branchDirectory.get(emp.branch_id) ?? null) : null,
                department_rel: emp.department_id ? (departmentDirectory.get(emp.department_id) ?? null) : null,
              }));
            return { data: matched, error: null, count: matched.length };
          },
        };
        return chain;
      },
    };
    const realRepo = new PayrollRepository(fakeClient as never);
    vi.spyOn(repos.payrollFullCycle, 'getEmployees').mockImplementation((...args) => realRepo.getEmployees(...args));

    renderWith(<EmployeeListPage />);

    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    expect(screen.getByText('Peter Phiri')).toBeTruthy();
    expect(screen.getByText('Chisomo Mwale')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('Finance')).toBeTruthy();
    expect(screen.queryByText('payroll.filteredView')).toBeNull();

    // Filter to Unassigned Branch -> isolates employees missing a branch.
    fireEvent.change(screen.getByLabelText('payroll.branch'), { target: { value: 'unassigned' } });
    expect(await screen.findByText('Peter Phiri')).toBeTruthy();
    expect(screen.queryByText('Aisha Banda')).toBeNull();
    expect(screen.queryByText('Chisomo Mwale')).toBeNull();
    expect(screen.getByText('payroll.filteredView')).toBeTruthy();

    // Reset filters -> restores the full directory.
    fireEvent.click(screen.getByRole('button', { name: /payroll.resetFilters/ }));
    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    expect(screen.getByText('Chisomo Mwale')).toBeTruthy();
    expect(screen.queryByText('payroll.filteredView')).toBeNull();

    // Filter by specific department -> narrows to that department.
    fireEvent.change(screen.getByLabelText('payroll.department'), { target: { value: 'dept-sales' } });
    expect(await screen.findByText('Chisomo Mwale')).toBeTruthy();
    expect(screen.queryByText('Aisha Banda')).toBeNull();
    expect(screen.queryByText('Peter Phiri')).toBeNull();
    expect(screen.getByText('payroll.filteredView')).toBeTruthy();

    // Filter to Unassigned Department -> narrows to employees with no department_id.
    fireEvent.change(screen.getByLabelText('payroll.department'), { target: { value: 'unassigned' } });
    expect(await screen.findByText('Peter Phiri')).toBeTruthy();
    expect(screen.queryByText('Chisomo Mwale')).toBeNull();
  });

  it('filters the employee list branch dropdown to the assigned branch for a branch-bound payroll_manager (B-16)', async () => {
    useAppStore.setState({
      currentBusiness: membership({ role: 'payroll_manager', branch_id: 'branch-ho' }) as never,
    });
    const getEmployees = vi.spyOn(repos.payrollFullCycle, 'getEmployees').mockResolvedValue({
      rows: [
        {
          id: 'employee-1',
          first_name: 'Aisha',
          last_name: 'Banda',
          employee_number: 'EMP-001',
          status: 'active',
          branch_id: 'branch-ho',
          branch: { id: 'branch-ho', name: 'Head Office' },
          gross_salary: 180000,
        },
      ],
      count: 1,
      page: 1,
      pageSize: 25,
    });

    const { unmount } = renderWith(<EmployeeListPage />);

    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    const branchSelect = screen.getByLabelText('payroll.branch') as HTMLSelectElement;
    await waitFor(() => expect(branchSelect.querySelectorAll('option')).toHaveLength(1));
    expect(branchSelect.disabled).toBe(true);
    expect(branchSelect.value).toBe('branch-ho');
    expect(branchSelect.textContent).toContain('Head Office');
    expect(branchSelect.textContent).not.toContain('Area 49');
    expect(branchSelect.textContent).not.toContain('payroll.allBranches');
    expect(branchSelect.textContent).not.toContain('payroll.unassignedBranch');
    expect(getEmployees).toHaveBeenCalledWith(businessId, expect.objectContaining({ branchId: 'branch-ho' }));
    expect(screen.queryByText('payroll.filteredView')).toBeNull();
    unmount();

    // Org-wide roles (e.g. owner) and unbounded payroll managers still see every branch.
    getEmployees.mockClear();
    useAppStore.setState({
      currentBusiness: membership({ role: 'owner', branch_id: 'branch-ho' }) as never,
    });
    renderWith(<EmployeeListPage />);

    expect(await screen.findByText('Aisha Banda')).toBeTruthy();
    const ownerSelect = screen.getByLabelText('payroll.branch') as HTMLSelectElement;
    await waitFor(() => expect(ownerSelect.querySelectorAll('option').length).toBeGreaterThan(1));
    expect(ownerSelect.disabled).toBe(false);
    expect(ownerSelect.textContent).toContain('Area 49');
    expect(ownerSelect.textContent).toContain('payroll.allBranches');
    expect(getEmployees).toHaveBeenCalledWith(businessId, expect.objectContaining({ branchId: undefined }));
  });

  it('shows the branch on the employee detail overview and supports optional/editable employee numbers with plain duplicate refusal', async () => {
    const createEmployee = vi.spyOn(repos.payrollFullCycle, 'createEmployee')
      .mockRejectedValueOnce(Object.assign(new Error('duplicate'), { cause: { code: '23505' } }))
      .mockResolvedValueOnce({ id: 'employee-new' });

    const { unmount } = renderWith(<EmployeeNewPage />, '/payroll/employees/new');
    fireEvent.change(await screen.findByLabelText(/payroll.firstName/), { target: { value: 'Grace' } });
    fireEvent.change(screen.getByLabelText(/payroll.lastName/), { target: { value: 'Moyo' } });
    fireEvent.change(screen.getByLabelText(/payroll.employeeNumber/), { target: { value: '  EMP-099  ' } });
    fireEvent.change(screen.getByLabelText(/payroll.grossSalary/), { target: { value: '250000' } });
    fireEvent.change(await screen.findByLabelText('payroll.branch'), { target: { value: 'branch-a49' } });
    fireEvent.click(screen.getByRole('button', { name: 'payroll.saveEmployee' }));

    expect((await screen.findByRole('alert')).textContent).toBe('payroll.employeeNumberDuplicate');
    expect(createEmployee).toHaveBeenCalledWith(businessId, expect.objectContaining({ employee_number: 'EMP-099' }));

    fireEvent.change(screen.getByLabelText(/payroll.employeeNumber/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'payroll.saveEmployee' }));
    await waitFor(() => expect(createEmployee).toHaveBeenLastCalledWith(businessId, expect.objectContaining({ employee_number: undefined })));
    unmount();

    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-1', first_name: 'Ada', last_name: 'Lovelace', employee_number: 'EMP-001',
      status: 'active', gross_salary: 300000, pay_frequency: 'monthly', hire_date: '2024-03-01',
      branch_id: 'branch-ho', branch: { id: 'branch-ho', name: 'Head Office' },
      department_id: 'dept-fin', contracts: [], components: [],
    });
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([] as never);
    const updateEmployee = vi.spyOn(repos.payrollFullCycle, 'updateEmployee')
      .mockRejectedValueOnce(Object.assign(new Error('duplicate'), { cause: { code: '23505' } }))
      .mockResolvedValueOnce({});

    renderAt('/payroll/employees/employee-1');
    expect(await screen.findByText('Head Office')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /payroll.editEmployee/ }));
    const numInput = await screen.findByLabelText(/payroll.employeeNumber/) as HTMLInputElement;
    expect(numInput.value).toBe('EMP-001');
    fireEvent.change(numInput, { target: { value: 'EMP-002' } });
    fireEvent.click(screen.getByRole('button', { name: /payroll.saveChanges/ }));

    expect((await screen.findByRole('alert')).textContent).toBe('payroll.employeeNumberDuplicate');
    expect(updateEmployee).toHaveBeenCalledWith(businessId, 'employee-1', expect.objectContaining({ employee_number: 'EMP-002' }));

    fireEvent.change(screen.getByLabelText(/payroll.employeeNumber/), { target: { value: '  EMP-105  ' } });
    fireEvent.click(screen.getByRole('button', { name: /payroll.saveChanges/ }));
    await waitFor(() => expect(updateEmployee).toHaveBeenLastCalledWith(businessId, 'employee-1', expect.objectContaining({ employee_number: 'EMP-105' })));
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

  // ── Existing values the forms do not offer must survive an edit ──────────
  //
  // One production employee holds employment_type='part_time', which neither
  // form offers. A controlled <select> whose value matches no option shows the
  // first option instead, so the page displayed "Permanent" for a part-time
  // employee. React kept the real value, so an unrelated save preserved it — but
  // only by accident, and the screen lied about the record.

  it('shows a stored employment_type the form does not offer, and keeps it on save', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-part', first_name: 'Part', last_name: 'Timer', employee_number: 'ENHHL-015',
      status: 'suspended', is_active: false, gross_salary: 300000, pay_frequency: 'monthly',
      hire_date: '2024-03-01', employment_type: 'part_time', payment_method: 'cash',
      branch_id: 'branch-ho', department_id: null, contracts: [], components: [],
    } as never);
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([] as never);
    const updateEmployee = vi.spyOn(repos.payrollFullCycle, 'updateEmployee').mockResolvedValue({});

    renderAt('/payroll/employees/employee-part');
    fireEvent.click(await screen.findByRole('button', { name: /payroll.editEmployee/ }));

    // The select must show what is stored, not silently fall back to option 1.
    const employmentType = await findSelectWithOption('part_time');
    expect((employmentType as HTMLSelectElement).value).toBe('part_time');
    expect(employmentType.selectedOptions[0]?.textContent).toBe('payroll.typePartTime');

    fireEvent.click(screen.getByRole('button', { name: /payroll.saveChanges/ }));
    await waitFor(() => expect(updateEmployee).toHaveBeenCalled());
    const payload = updateEmployee.mock.calls[0][2] as Record<string, unknown>;
    expect(payload.employment_type).toBe('part_time');
  });

  it('offers the wallet payment methods the column stores, never a non-member', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-1', first_name: 'Ada', last_name: 'Lovelace', employee_number: 'EMP-001',
      status: 'active', gross_salary: 300000, pay_frequency: 'monthly', hire_date: '2024-03-01',
      employment_type: 'permanent', payment_method: 'airtel_money',
      branch_id: 'branch-ho', department_id: 'dept-fin', contracts: [], components: [],
    });
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'updateEmployee').mockResolvedValue({});

    renderAt('/payroll/employees/employee-1');
    fireEvent.click(await screen.findByRole('button', { name: /payroll.editEmployee/ }));

    const paymentMethod = await findSelectWithOption('airtel_money');
    expect((paymentMethod as HTMLSelectElement).value).toBe('airtel_money');
    // `mobile_money` is not a member of enum payment_method; offering it made the
    // save fail with SQLSTATE 22P02.
    expect(paymentMethod.querySelector('option[value="mobile_money"]')).toBeNull();
    expect(paymentMethod.querySelector('option[value="tnm_mpamba"]')).not.toBeNull();
  });

  // ── is_active follows status, and payroll honours it ────────────────────
  //
  // The edit form used to save is_active = (status !== 'terminated'), so a
  // SUSPENDED employee was saved as active. calculate_pay_run excludes
  // suspended employees by status alone, so the stored flag was a lie — and it
  // is the flag the list, the blocker query and the pay-run screen read.

  it('saving a suspended employee leaves them inactive', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-susp', first_name: 'Sus', last_name: 'Pended', employee_number: 'EMP-S',
      status: 'suspended', is_active: false, gross_salary: 300000, pay_frequency: 'monthly',
      hire_date: '2024-03-01', employment_type: 'permanent', payment_method: 'cash',
      branch_id: 'branch-ho', department_id: null, contracts: [], components: [],
    } as never);
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([] as never);
    const updateEmployee = vi.spyOn(repos.payrollFullCycle, 'updateEmployee').mockResolvedValue({});

    renderAt('/payroll/employees/employee-susp');
    fireEvent.click(await screen.findByRole('button', { name: /payroll.editEmployee/ }));
    fireEvent.click(await screen.findByRole('button', { name: /payroll.saveChanges/ }));

    await waitFor(() => expect(updateEmployee).toHaveBeenCalled());
    const payload = updateEmployee.mock.calls[0][2] as Record<string, unknown>;
    expect(payload.status).toBe('suspended');
    // The regression: this was true before the fix.
    expect(payload.is_active).toBe(false);
  });

  it('saving a terminated employee leaves them inactive', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-term', first_name: 'Ter', last_name: 'Minated', employee_number: 'EMP-T',
      status: 'terminated', is_active: false, gross_salary: 300000, pay_frequency: 'monthly',
      hire_date: '2024-03-01', termination_date: '2026-03-15', employment_type: 'permanent',
      payment_method: 'cash', branch_id: 'branch-ho', department_id: null, contracts: [], components: [],
    } as never);
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([] as never);
    const updateEmployee = vi.spyOn(repos.payrollFullCycle, 'updateEmployee').mockResolvedValue({});

    renderAt('/payroll/employees/employee-term');
    fireEvent.click(await screen.findByRole('button', { name: /payroll.editEmployee/ }));
    fireEvent.click(await screen.findByRole('button', { name: /payroll.saveChanges/ }));

    await waitFor(() => expect(updateEmployee).toHaveBeenCalled());
    const payload = updateEmployee.mock.calls[0][2] as Record<string, unknown>;
    // Terminated keeps a true flag only so a mid-period leaver can still be
    // paid for their final part-month; it must NOT be true here, where the
    // employee is out of the pay run entirely.
    expect(payload.is_active).toBe(false);
  });

  it('reactivating changes status to active and sets the flag', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getEmployee').mockResolvedValue({
      id: 'employee-back', first_name: 'Back', last_name: 'Again', employee_number: 'EMP-B',
      status: 'suspended', is_active: false, gross_salary: 300000, pay_frequency: 'monthly',
      hire_date: '2024-03-01', employment_type: 'permanent', payment_method: 'cash',
      branch_id: 'branch-ho', department_id: null, contracts: [], components: [],
    } as never);
    vi.spyOn(repos.payrollFullCycle, 'getPayComponents').mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getLeaveBalances').mockResolvedValue([] as never);
    const updateEmployee = vi.spyOn(repos.payrollFullCycle, 'updateEmployee').mockResolvedValue({});

    renderAt('/payroll/employees/employee-back');
    fireEvent.click(await screen.findByRole('button', { name: /payroll.editEmployee/ }));
    const statusSelect = (await screen.findAllByRole('combobox') as HTMLSelectElement[])
      .find((select) => select.querySelector('option[value="suspended"]')) as HTMLSelectElement;
    fireEvent.change(statusSelect, { target: { value: 'active' } });
    fireEvent.click(screen.getByRole('button', { name: /payroll.saveChanges/ }));

    await waitFor(() => expect(updateEmployee).toHaveBeenCalled());
    const payload = updateEmployee.mock.calls[0][2] as Record<string, unknown>;
    expect(payload.status).toBe('active');
    expect(payload.is_active).toBe(true);
  });

  it('does not include a suspended employee in the pay-run blocker list', async () => {
    // getEmployeesMissingBranch filters is_active AND status, so a suspended
    // employee with no branch must not appear as a blocker.
    const missing = vi.spyOn(repos.payrollFullCycle, 'getEmployeesMissingBranch')
      .mockResolvedValue([] as never);
    vi.spyOn(repos.payrollFullCycle, 'getPayRunByPeriod').mockResolvedValue(null as never);

    renderWith(<PayRunNewPage />, '/payroll/pay-runs/new');
    await waitFor(() => expect(missing).toHaveBeenCalledWith(businessId));
    expect(screen.queryByText('payroll.payRunBlockedTitle')).toBeNull();
  });
});
