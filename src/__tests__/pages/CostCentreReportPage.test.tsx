// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { CostCentreReportPage } from '@/pages/payroll/CostCentreReportPage';

const mocks = vi.hoisted(() => ({
  getPayRuns: vi.fn(),
  getCostCentreReport: vi.fn(),
  downloadFile: vi.fn(),
  printElementRef: vi.fn(),
  branchId: null as string | null,
  role: 'owner' as string,
}));

vi.mock('@/lib/repositories', () => ({
  repos: {
    payrollFullCycle: {
      getPayRuns: mocks.getPayRuns,
      getCostCentreReport: mocks.getCostCentreReport,
    },
  },
}));

vi.mock('@/lib/reports/export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/reports/export')>();
  return {
    ...actual,
    downloadFile: mocks.downloadFile,
  };
});

vi.mock('@/services/reportPrintService', () => ({
  printElementRef: mocks.printElementRef,
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    currentBusiness: {
      business: { id: 'business-1', base_currency: 'MWK', name: 'Lilongwe Trading' },
      role: mocks.role,
      branch_id: mocks.branchId,
    },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

const postedRuns = {
  rows: [
    {
      id: 'run-2',
      business_id: 'business-1',
      period_start: '2026-10-01',
      period_end: '2026-10-31',
      pay_date: '2026-10-31',
      status: 'posted',
    },
    {
      id: 'run-1',
      business_id: 'business-1',
      period_start: '2026-09-01',
      period_end: '2026-09-30',
      pay_date: '2026-09-30',
      status: 'posted',
    },
  ],
  count: 2,
  page: 1,
  pageSize: 100,
};

const reportRun = {
  id: 'run-2',
  business_id: 'business-1',
  period_start: '2026-10-01',
  period_end: '2026-10-31',
  pay_date: '2026-10-31',
  status: 'posted',
  lines: [
    {
      id: 'line-1',
      employee_id: 'emp-1',
      status: 'included',
      gross_pay: 600000,
      paye_amount: 120000,
      total_deductions: 150000,
      net_pay: 450000,
      employee: {
        id: 'emp-1',
        branch_id: 'branch-lgw',
        department_id: 'dept-sales',
        branch: { name: 'Lilongwe HQ', code: 'LGW' },
        department: { name: 'Sales & Distribution', code: 'SLS', cost_centre: 'CC-100' },
      },
      components: [
        { amount: 30000, is_earning: false, pay_component: { code: 'PENSION_EE' } },
        { amount: 60000, is_earning: true, pay_component: { code: 'PENSION_ER' } },
      ],
    },
    {
      id: 'line-2',
      employee_id: 'emp-2',
      status: 'included',
      gross_pay: 400000,
      paye_amount: 60000,
      total_deductions: 80000,
      net_pay: 320000,
      employee: {
        id: 'emp-2',
        branch_id: 'branch-bt',
        department_id: null,
        branch: { name: 'Blantyre Branch', code: 'BT' },
        department: null,
      },
      components: [
        { amount: 20000, is_earning: false, pay_component: { code: 'PENSION_EE' } },
        { amount: 40000, is_earning: true, pay_component: { code: 'PENSION_ER' } },
      ],
    },
  ],
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CostCentreReportPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.branchId = null;
  mocks.role = 'owner';
  mocks.getPayRuns.mockResolvedValue(postedRuns);
  mocks.getCostCentreReport.mockResolvedValue(reportRun);
});

afterEach(() => {
  cleanup();
});

describe('CostCentreReportPage', () => {
  it('loads the latest posted pay run and renders branch and cost centre tables with employer cost', async () => {
    renderPage();

    await waitFor(() => {
      expect(mocks.getCostCentreReport).toHaveBeenCalledWith('business-1', 'run-2', { branchId: null });
    });

    expect(await screen.findByText('CC-100')).toBeTruthy();
    expect(screen.getByText('Sales & Distribution')).toBeTruthy();
    expect(screen.getAllByText('Lilongwe HQ').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Blantyre Branch').length).toBeGreaterThan(0);
    expect(screen.getAllByText('payroll.unassigned').length).toBeGreaterThan(0);
    expect(screen.getByText('payroll.totalEmployerCost')).toBeTruthy();
    expect(screen.queryByText('payroll.pensionEstimatedNotice')).toBeNull();
  });

  it('filters by branch and exports CSV and PDF with employer cost and all in-scope rows', async () => {
    renderPage();
    await screen.findByText('CC-100');

    fireEvent.click(screen.getByRole('button', { name: 'reports.shared.exportCSV' }));
    expect(mocks.downloadFile).toHaveBeenCalledTimes(1);
    const [csvContent, filename] = mocks.downloadFile.mock.calls[0];
    expect(filename).toContain('cost-centre-payroll');
    expect(csvContent).toContain('CC-100,Sales & Distribution,Lilongwe HQ,LGW,1,600000.00,120000.00,30000.00,60000.00,660000.00,150000.00,450000.00,60.00');
    expect(csvContent).toContain('common.total,,,,2,1000000.00,180000.00,50000.00,100000.00,1100000.00,230000.00,770000.00,100.00');

    fireEvent.click(screen.getByRole('button', { name: 'reports.shared.exportPDF' }));
    expect(mocks.printElementRef).toHaveBeenCalledTimes(1);

    const branchSelect = screen.getByLabelText('payroll.branch');
    fireEvent.change(branchSelect, { target: { value: 'branch-bt' } });
    expect(screen.queryByText('CC-100')).toBeNull();
    expect(screen.getAllByText('Blantyre Branch').length).toBeGreaterThan(0);
  });

  it('scopes a branch-bound payroll_manager server-side and hides the branch filter', async () => {
    mocks.role = 'payroll_manager';
    mocks.branchId = 'branch-lgw';
    renderPage();
    await screen.findByText('CC-100');

    expect(mocks.getCostCentreReport).toHaveBeenCalledWith('business-1', 'run-2', { branchId: 'branch-lgw' });
    expect(screen.queryByLabelText('payroll.branch')).toBeNull();
    expect(screen.queryByText('Blantyre Branch')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'reports.shared.exportCSV' }));
    const [csvContent] = mocks.downloadFile.mock.calls[0];
    expect(csvContent).toContain('common.total,,,,1,600000.00,120000.00,30000.00,60000.00,660000.00,150000.00,450000.00,100.00');
  });

  it.each(['owner', 'admin', 'accountant'])(
    'keeps %s with a branch_id organisation-wide',
    async (orgWideRole) => {
      mocks.role = orgWideRole;
      mocks.branchId = 'branch-lgw';
      renderPage();
      await screen.findByText('CC-100');

      expect(mocks.getCostCentreReport).toHaveBeenCalledWith('business-1', 'run-2', { branchId: null });
      expect(screen.getByLabelText('payroll.branch')).toBeTruthy();
      expect(screen.getAllByText('Blantyre Branch').length).toBeGreaterThan(0);
    },
  );

  it('labels pension as estimated when a line falls back to total deductions minus PAYE', async () => {
    mocks.getCostCentreReport.mockResolvedValue({
      ...reportRun,
      lines: [
        {
          ...reportRun.lines[0],
          components: [],
        },
      ],
    });
    renderPage();

    expect(await screen.findByText('payroll.pensionEstimatedNotice')).toBeTruthy();
    expect(screen.getAllByText('(payroll.estimatedShort)').length).toBeGreaterThan(0);
  });

  it('blocks roles without payroll view access and makes no payroll queries', async () => {
    mocks.role = 'supervisor';
    renderPage();

    expect(await screen.findByText('payroll.costCentreAccessDeniedTitle')).toBeTruthy();
    expect(mocks.getPayRuns).not.toHaveBeenCalled();
    expect(mocks.getCostCentreReport).not.toHaveBeenCalled();
  });

  it('renders an empty state when no posted pay runs exist', async () => {
    mocks.getPayRuns.mockResolvedValue({ rows: [], count: 0, page: 1, pageSize: 100 });
    renderPage();

    expect(await screen.findByText('payroll.noPostedPayRuns')).toBeTruthy();
  });
});
