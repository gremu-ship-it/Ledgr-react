// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { PayRunListPage } from '@/pages/payroll/PayRunListPage';
import { PayRunNewPage } from '@/pages/payroll/PayRunNewPage';
import { PayRunDetailPage } from '@/pages/payroll/PayRunDetailPage';

const mocks = vi.hoisted(() => ({
  getPayRuns: vi.fn(),
  findLegacyPayRuns: vi.fn(),
  getPayRun: vi.fn(),
  getPayRunByPeriod: vi.fn(),
  calculatePayRun: vi.fn(),
  approvePayRun: vi.fn(),
  postPayRun: vi.fn(),
  reversePayRun: vi.fn(),
  findByIdWithLines: vi.fn(),
  printElementRef: vi.fn(),
}));

// Payslips print through the isolated-iframe engine, not a bare window.print().
vi.mock('@/services/reportPrintService', () => ({ printElementRef: mocks.printElementRef }));

vi.mock('@/lib/repositories', () => ({
  repos: {
    payroll: { findByBusiness: mocks.findLegacyPayRuns },
    payrollFullCycle: {
      getPayRuns: mocks.getPayRuns,
      getPayRun: mocks.getPayRun,
      getPayRunByPeriod: mocks.getPayRunByPeriod,
      calculatePayRun: mocks.calculatePayRun,
      approvePayRun: mocks.approvePayRun,
      postPayRun: mocks.postPayRun,
      reversePayRun: mocks.reversePayRun,
    },
    journal: { findByIdWithLines: mocks.findByIdWithLines },
  },
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    currentBusiness: {
      business: { id: 'business-1', base_currency: 'MWK', name: 'Test Business' },
      role: 'owner',
    },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key === 'payroll.employerContributions'
      ? 'Employer Contributions — not included in gross/net pay'
      : key,
    i18n: { language: 'en' },
  }),
}));

const run = {
  id: 'run-1',
  business_id: 'business-1',
  period_start: '2026-10-01',
  period_end: '2026-10-31',
  pay_date: '2026-10-30',
  status: 'calculated',
  employee_count: 1,
  total_gross: 500000,
  total_deductions: 50000,
  total_net: 450000,
  total_employer_cost: 520000,
  lines: [
    {
      id: 'line-1',
      employee_id: 'employee-1',
      gross_pay: 500000,
      taxable_pay: 500000,
      total_deductions: 50000,
      net_pay: 450000,
      paye_amount: 40000,
      days_worked: 22,
      status: 'included',
      employee: {
        first_name: 'Test',
        last_name: 'Employee',
        employee_number: 'SYN-001',
      },
      components: [
        {
          id: 'component-1',
          amount: 500000,
          is_earning: true,
          pay_component: { name: 'Basic salary' },
        },
      ],
    },
  ],
};

const defaultRunPage = '/payroll/pay-runs';
const originalPrintDescriptor = Object.getOwnPropertyDescriptor(window, 'print');

function renderWithRoute(element: ReactNode, initialEntry = defaultRunPage) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/payroll/pay-runs" element={element} />
          <Route path="/payroll/pay-runs/new" element={element} />
          <Route path="/payroll/pay-runs/:id" element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function resetRepositoryMocks() {
  mocks.findLegacyPayRuns.mockReset().mockResolvedValue([]);
  mocks.getPayRuns.mockReset().mockResolvedValue({
    rows: [],
    count: 0,
    page: 1,
    pageSize: 25,
  });
  mocks.getPayRun.mockReset().mockResolvedValue(run);
  mocks.getPayRunByPeriod.mockReset().mockResolvedValue(null);
  mocks.calculatePayRun.mockReset().mockResolvedValue({ payRunId: 'run-1' });
  mocks.approvePayRun.mockReset().mockResolvedValue({ ...run, status: 'approved' });
  mocks.postPayRun.mockReset().mockResolvedValue({ journalEntryId: 'journal-1' });
  mocks.reversePayRun.mockReset().mockResolvedValue({ reversalJournalEntryId: 'reversal-1' });
  mocks.findByIdWithLines.mockReset().mockResolvedValue({
    entry: { entry_number: 'JE-001' },
    lines: [],
  });
}

beforeEach(resetRepositoryMocks);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  if (originalPrintDescriptor) {
    Object.defineProperty(window, 'print', originalPrintDescriptor);
  } else {
    Reflect.deleteProperty(window, 'print');
  }
});

describe('pay-run pages', () => {
  it('loads a paginated run list, applies a status filter, and shows row summaries', async () => {
    mocks.getPayRuns.mockResolvedValue({
      rows: [{ ...run, status: 'posted' }],
      count: 1,
      page: 1,
      pageSize: 25,
    });

    renderWithRoute(<PayRunListPage />);

    expect(await screen.findByText('payroll.payRuns')).toBeTruthy();
    expect(await screen.findByText('payroll.totalGross')).toBeTruthy();
    expect((await screen.findAllByText(/MWK/)).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'posted' } });
    await waitFor(() => {
      expect(mocks.getPayRuns).toHaveBeenCalledWith(
        'business-1',
        expect.objectContaining({ status: 'posted', page: 1 }),
      );
    });
  });

  it('keeps pre-update payroll runs visible when the new-cycle list has no runs', async () => {
    mocks.findLegacyPayRuns.mockResolvedValue([{
      id: 'legacy-run-1',
      business_id: 'business-1',
      run_number: 'PAY-001',
      payroll_period: 'March 2026',
      period_start: '2026-03-01',
      period_end: '2026-03-31',
      pay_date: '2026-03-31',
      total_gross: 500000,
      total_net: 450000,
      status: 'paid',
    }]);

    renderWithRoute(<PayRunListPage />);

    expect(await screen.findByText('payroll.legacyHistoryTitle')).toBeTruthy();
    expect(await screen.findByText('PAY-001')).toBeTruthy();
    expect(await screen.findByText('March 2026')).toBeTruthy();
    expect(await screen.findByText('payroll.noNewRunsLegacyAvailable')).toBeTruthy();
    expect(mocks.findLegacyPayRuns).toHaveBeenCalledWith('business-1');
  });

  it('calculates, reviews, approves, and posts a pay run through the wizard', async () => {
    mocks.getPayRun.mockImplementation(async (_businessId: string, id: string) => ({
      ...run,
      id,
      status: mocks.postPayRun.mock.calls.length > 0 ? 'posted' : 'calculated',
      journal_entry_id: 'journal-1',
    }));

    renderWithRoute(<PayRunNewPage />, '/payroll/pay-runs/new');

    fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
    expect(await screen.findByText('payroll.reviewPayRun')).toBeTruthy();
    expect(await screen.findByText('Test Employee')).toBeTruthy();
    expect(mocks.calculatePayRun).toHaveBeenCalledWith(
      'business-1',
      expect.any(String),
      expect.any(String),
      expect.any(String),
    );

    fireEvent.click(screen.getByRole('button', { name: /payroll.confirmAndApprove/ }));
    expect(await screen.findByText('payroll.confirmPosting')).toBeTruthy();
    await waitFor(() => expect(mocks.approvePayRun).toHaveBeenCalledWith('business-1', 'run-1'));

    fireEvent.click(screen.getByRole('button', { name: 'payroll.postPayRun' }));
    expect(await screen.findByText(/payroll.postSuccessWithJournal/)).toBeTruthy();
    expect(mocks.postPayRun).toHaveBeenCalledWith('run-1');
    expect(mocks.findByIdWithLines).toHaveBeenCalledWith('journal-1');

    fireEvent.click(await screen.findByRole('button', { name: 'payroll.viewJournalEntry' }));
    expect(await screen.findByText('payroll.journalEntryDetails')).toBeTruthy();
  });

  it('asks for confirmation before recalculating an existing run for the period', async () => {
    mocks.getPayRunByPeriod.mockResolvedValue({ id: 'old-run', status: 'calculated' });

    renderWithRoute(<PayRunNewPage />, '/payroll/pay-runs/new');

    fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    expect(mocks.calculatePayRun).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'payroll.recalculatePayRun' }));
    await waitFor(() => expect(mocks.calculatePayRun).toHaveBeenCalledTimes(1));
  });

  it('uses the exact PENSION_ER calculation exception and keeps similarly named employee deductions in deductions', async () => {
    const approvedRun = {
      ...run,
      status: 'approved',
      lines: [{
        ...run.lines[0],
        total_deductions: 55000,
        net_pay: 445000,
        pension_employee: 10000,
        components: [
          ...run.lines[0].components,
          { id: 'pension-ee', amount: 10000, is_earning: false, pay_component: { code: 'PENSION_EE', name: 'Employee pension' } },
          { id: 'pension-er', amount: 20000, is_earning: true, pay_component: { code: 'PENSION_ER', name: 'Employer pension' } },
          { id: 'loan-er', amount: 5000, is_earning: false, pay_component: { code: 'LOAN_ER', name: 'Employer loan repayment' } },
        ],
      }],
    };
    mocks.getPayRun.mockResolvedValue(approvedRun);
    mocks.printElementRef.mockClear();

    renderWithRoute(<PayRunDetailPage />, '/payroll/pay-runs/run-1');

    fireEvent.click(await screen.findByRole('button', { name: 'payroll.printPayslips' }));
    expect(mocks.printElementRef).toHaveBeenCalledTimes(1);
    // The printed source is the payslip print view itself, not the app shell.
    const [printElement, printOptions] = mocks.printElementRef.mock.calls[0];
    const printRoot = document.querySelector('#pay-run-print-view');
    expect(printElement).toBe(printRoot);
    expect(printOptions).toMatchObject({ layout: 'payslip', orientation: 'portrait' });

    const printable = printRoot?.textContent ?? '';
    for (const content of [
      'Test Employee', 'payroll.grossPay', 'payroll.payeAmount', 'payroll.pensionEmployee',
      'payroll.otherDeductions', 'payroll.totalDeductions', 'payroll.netPay',
    ]) expect(printable).toContain(content);

    const componentSections = Array.from(printRoot?.querySelectorAll('.payslip-component-section') ?? []);
    const earnings = componentSections.find((section) => section.querySelector('h2')?.textContent === 'payroll.earnings');
    const deductions = componentSections.find((section) => section.querySelector('h2')?.textContent === 'payroll.deductions');
    const employerContributions = printRoot?.querySelector('.payslip-employer-contributions');
    expect(earnings?.textContent).toContain('Basic salary');
    expect(earnings?.textContent).not.toContain('Employer pension');
    expect(earnings?.textContent).not.toContain('Employer loan repayment');
    expect(deductions?.textContent).toContain('Employer loan repayment');
    expect(deductions?.textContent).not.toContain('Employer pension');
    expect(employerContributions?.textContent).toContain('Employer Contributions — not included in gross/net pay');
    expect(employerContributions?.textContent).toContain('Employer pension');
    expect(employerContributions?.textContent).not.toContain('Employer loan repayment');
    const totalDeductions = Array.from(printRoot?.querySelectorAll('.payslip-total-row') ?? [])
      .find((row) => row.querySelector('dt')?.textContent === 'payroll.totalDeductions');
    expect(printRoot?.querySelector('.payslip-gross-pay')?.textContent).toContain('500,000.00');
    expect(totalDeductions?.textContent).toContain('55,000.00');
    expect(printRoot?.querySelector('.payslip-net-pay')?.textContent).toContain('445,000.00');
  });

  it('prints payslips for a posted pay run', async () => {
    mocks.getPayRun.mockResolvedValue({ ...run, status: 'posted', journal_entry_id: 'journal-1' });
    mocks.printElementRef.mockClear();

    renderWithRoute(<PayRunDetailPage />, '/payroll/pay-runs/run-1');

    fireEvent.click(await screen.findByRole('button', { name: 'payroll.printPayslips' }));
    expect(mocks.printElementRef).toHaveBeenCalledTimes(1);
  });

  it('shows a support message when the pay-run reversal RPC is unavailable', async () => {
    mocks.getPayRun.mockResolvedValue({ ...run, status: 'posted', journal_entry_id: 'journal-1' });
    mocks.reversePayRun.mockRejectedValue(
      Object.assign(new Error('Could not find the function reverse_pay_run'), { code: 'PGRST202' }),
    );

    renderWithRoute(<PayRunDetailPage />, '/payroll/pay-runs/run-1');

    fireEvent.click(await screen.findByRole('button', { name: 'payroll.reversePayRun' }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'payroll.confirmReverse' }));
    expect(await screen.findByText('payroll.reverseNotAvailable')).toBeTruthy();
    expect(mocks.reversePayRun).toHaveBeenCalledWith('run-1');
  });
});
