// @vitest-environment jsdom
/**
 * What the pay-run screen says when the server refuses, and what it must never
 * say.
 *
 * The run that failed on production showed "Could not post the pay run. Please
 * try again." for a one-line bug — `column "created_by" is of type uuid but
 * expression is of type text`. That sentence is the opposite of generic, and
 * showing it would have been worse than hiding it: it names a column, and a
 * constraint message can carry the whole failing row.
 *
 * So there are exactly two outcomes, and each has a test here:
 *
 *   a refusal the server wrote for the operator (P0001 / 22023 / 55000)
 *     → shown as written, so the cause is named
 *   anything else
 *     → the generic sentence plus a short reference code to quote
 *
 * Both are driven through the real page and the real repository call; only the
 * transport is stubbed, which is where the error arrives from.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { PayRunNewPage } from '@/pages/payroll/PayRunNewPage';
import { PayRunDetailPage } from '@/pages/payroll/PayRunDetailPage';
import { repos } from '@/lib/repositories';
import { useAppStore } from '@/store/useAppStore';

const logged: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = [];
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    error: (message: string, meta?: Record<string, unknown>) => { logged.push({ level: 'error', message, meta }); },
    warn: () => {}, info: () => {}, debug: () => {}, fatal: () => {},
  }),
}));

const translated: Array<{ key: string; values?: Record<string, unknown> }> = [];
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      translated.push({ key, values });
      if (values && 'reason' in values) return `${key}|${values.reason}`;
      if (values && 'reference' in values) return `${key}|${values.reference}`;
      return key;
    },
    i18n: { language: 'en' },
  }),
}));

const businessId = 'business-1';

function renderWith() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/payroll/pay-runs/new']}>
        <PayRunNewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** A run the page can show and try to post. */
const approvedRun = {
  id: 'run-1', business_id: businessId, status: 'approved', period_start: '2026-11-01',
  period_end: '2026-11-30', pay_date: '2026-11-30', total_gross: 6390000, total_net: 4603500,
  employee_count: 9, lines: [],
};

beforeEach(() => {
  translated.length = 0;
  logged.length = 0;
  useAppStore.setState({
    currentBusiness: { role: 'owner', branch_id: null, business: { id: businessId, name: 'Demo', base_currency: 'MWK' } },
  } as never);
  vi.spyOn(repos.payrollFullCycle, 'getEmployeesMissingBranch').mockResolvedValue([]);
  vi.spyOn(repos.payrollFullCycle, 'getPayRunByPeriod').mockResolvedValue(null as never);
  vi.spyOn(repos.payrollFullCycle, 'calculatePayRun').mockResolvedValue({ payRunId: 'run-1' } as never);
  vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue(approvedRun as never);
  vi.spyOn(repos.payrollFullCycle, 'approvePayRun').mockResolvedValue(approvedRun as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * Walk the page the way an operator does — calculate, approve — and then press
 * the button that posts. The post button only exists on the third step, so a
 * test that jumped straight to it would prove nothing about the screen.
 */
const post = async () => {
  renderWith();
  fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
  fireEvent.click(await screen.findByRole('button', { name: /payroll.confirmAndApprove/ }));
  const button = await screen.findByRole('button', { name: /payroll.postPayRun/ });
  fireEvent.click(button);
  // The alert carries the reason; wait for it to say something.
  return waitFor(async () => {
    const alert = await screen.findByRole('alert');
    if (!alert.textContent?.includes('payroll.')) throw new Error('alert not populated yet');
    return alert;
  });
};

describe('the pay-run screen names the cause when the server refuses', () => {
  it('shows a P0001 refusal as the server wrote it', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('The payroll journal would be out of balance by 500.00 MWK.'), { code: 'P0001' }),
    );

    const alert = await post();

    expect(alert.textContent).toContain('The payroll journal would be out of balance by 500.00 MWK.');
    expect(alert.textContent).not.toContain('payroll.postFailed');
  });

  it('shows a 55000 refusal as the server wrote it', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('Only approved pay runs can be posted.'), { code: '55000' }),
    );

    const alert = await post();

    expect(alert.textContent).toContain('Only approved pay runs can be posted.');
  });

  it('shows a 22023 refusal as the server wrote it', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('The pay date 2026-11-30 falls in a closed accounting period (November 2026).'), { code: '22023' }),
    );

    const alert = await post();

    expect(alert.textContent).toContain('The pay date 2026-11-30 falls in a closed accounting period (November 2026).');
    expect(alert.textContent).not.toContain('payroll.postFailedWithReference');
  });

  it('prefers the named cause when the refusal is one the screen already explains', async () => {
    // A refusal that has an operator-facing sentence of its own keeps it: the
    // generic pass-through must never replace a better message.
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('Link an active bank account before posting payroll.'), { code: '22023' }),
    );

    const alert = await post();

    expect(alert.textContent).toBe('payroll.postMissingBankAccount');
  });
});

describe('the pay-run screen never shows constraint text, columns or row contents', () => {
  it('keeps the generic text for a column-type mismatch and adds a reference code', async () => {
    // The exact shape of the production failure.
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(
        new Error('column "created_by" is of type uuid but expression is of type text'),
        { code: '42804' },
      ),
    );

    const alert = await post();

    expect(alert.textContent).toContain('payroll.postFailedWithReference');
    // The reference the operator quotes.
    expect(alert.textContent).toMatch(/payroll\.postFailedWithReference\|[A-Z0-9]{4,8}/);
    // And not the thing that caused it.
    expect(alert.textContent).not.toContain('created_by');
    expect(alert.textContent).not.toContain('uuid');
    expect(alert.textContent).not.toContain('42804');
  });

  it('keeps a constraint violation and its failing row out of the alert', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(
        new Error('duplicate key value violates unique constraint "journal_entries_business_entry_number_key"'),
        {
          code: '23505',
          details: 'Key (business_id, entry_number)=(d38e4ce8-324b, JE-000123) already exists.',
        },
      ),
    );

    const alert = await post();

    expect(alert.textContent).toContain('payroll.postFailedWithReference');
    for (const leaked of ['duplicate key', 'journal_entries_business_entry_number_key', 'JE-000123', 'd38e4ce8']) {
      expect(alert.textContent).not.toContain(leaked);
    }
  });

  it('covers a not-null violation the same way', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('null value in column "branch_id" violates not-null constraint'), {
        code: '23502',
        details: 'Failing row contains (a1b2c3, 2026-11-30, 6390000, null).',
      }),
    );

    const alert = await post();

    expect(alert.textContent).toContain('payroll.postFailedWithReference');
    for (const leaked of ['null value', 'branch_id', 'Failing row contains', '6390000']) {
      expect(alert.textContent).not.toContain(leaked);
    }
  });

  it('gives the same failure the same reference code, so it can be quoted', async () => {
    const failure = () => Object.assign(
      new Error('column "created_by" is of type uuid but expression is of type text'), { code: '42804' },
    );

    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(failure());
    const first = await post();
    const firstCode = first.textContent?.split('|')[1];
    cleanup();

    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(failure());
    const second = await post();
    const secondCode = second.textContent?.split('|')[1];

    expect(firstCode).toBeTruthy();
    expect(secondCode).toBe(firstCode);
  });

  it('gives different failures different reference codes', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('column "created_by" is of type uuid but expression is of type text'), { code: '42804' }),
    );
    const first = await post();
    cleanup();

    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('deadlock detected'), { code: '40P01' }),
    );
    const second = await post();

    expect(first.textContent?.split('|')[1]).not.toBe(second.textContent?.split('|')[1]);
  });
});

describe('an unknown error still says something the operator can act on', () => {
  it('shows the generic sentence and a reference, never the raw message', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      new Error('TypeError: Cannot read properties of undefined (reading "map")'),
    );

    const alert = await post();

    expect(alert.textContent).toContain('payroll.postFailedWithReference');
    expect(alert.textContent).not.toContain('Cannot read properties');
  });

  it('never renders an empty alert', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(new Error(''));

    const alert = await post();

    await waitFor(() => expect(alert.textContent?.trim().length).toBeGreaterThan(0));
  });
});

/**
 * The second screen that posts a pay run.
 *
 * Both pages answer to `payRunPostingErrorTranslation`, so the rule is defined
 * once; this proves the detail page actually applies it rather than keeping its
 * own fallback. It cannot drift: the same two outcomes are asserted here.
 */
describe('the pay-run detail screen follows the same rule', () => {
  it('shows a refusal as written and keeps a column mismatch generic with a reference', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue(approvedRun as never);
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('Only approved pay runs can be posted.'), { code: '55000' }),
    );

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <MemoryRouter initialEntries={['/payroll/pay-runs/run-1']}>
          <Routes><Route path="/payroll/pay-runs/:id" element={<PayRunDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /payroll.postPayRun/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Only approved pay runs can be posted.');
  });
});

/**
 * Recalculate, approve and reverse follow the same two outcomes as posting.
 * Each is its own button and its own sentence, so each is driven through the
 * screen the operator actually presses.
 */
function renderDetail() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MemoryRouter initialEntries={['/payroll/pay-runs/run-1']}>
        <Routes><Route path="/payroll/pay-runs/:id" element={<PayRunDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the detail page keeps unexpected errors generic with a reference', () => {
  it('shows the reference for a column mismatch when posting, not the column', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue(approvedRun as never);
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('column "created_by" is of type uuid but expression is of type text'), { code: '42804' }),
    );

    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.postPayRun/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toMatch(/payroll\.postFailedWithReference\|[A-Z0-9]{4,8}/);
    for (const leaked of ['created_by', 'uuid', '42804']) expect(alert.textContent).not.toContain(leaked);
  });
});

describe('recalculate names a refusal and keeps constraint text out of the alert', () => {
  it('shows a 55000 refusal from calculate_pay_run as the server wrote it', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue({ ...approvedRun, status: 'calculated' } as never);
    vi.spyOn(repos.payrollFullCycle, 'calculatePayRun').mockRejectedValue(
      Object.assign(new Error('Only a draft or calculated pay run can be recalculated.'), { code: '55000' }),
    );

    renderWith();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toBe('payroll.calculateRefused|Only a draft or calculated pay run can be recalculated.');
  });

  it('keeps the generic text and a reference when calculate fails unexpectedly', async () => {
    vi.spyOn(repos.payrollFullCycle, 'calculatePayRun').mockRejectedValue(
      Object.assign(new Error('null value in column "branch_id" violates not-null constraint'), {
        code: '23502',
        details: 'Failing row contains (a1b2c3, 2026-11-30, 6390000, null).',
      }),
    );

    renderWith();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toMatch(/payroll\.calculateFailedWithReference\|[A-Z0-9]{4,8}/);
    for (const leaked of ['null value', 'branch_id', 'Failing row contains']) expect(alert.textContent).not.toContain(leaked);
  });

  it('shows a refusal from the detail page recalculate button as written', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue({ ...approvedRun, status: 'calculated' } as never);
    vi.spyOn(repos.payrollFullCycle, 'calculatePayRun').mockRejectedValue(
      Object.assign(new Error('No PAYE tax bands are configured for fiscal year 2027.'), { code: 'P0001' }),
    );

    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.recalculatePayRun/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toBe('payroll.postNoTaxBands');
    expect(translated).toContainEqual({ key: 'payroll.postNoTaxBands', values: { year: '2027' } });
  });

  it('keeps the detail page recalculate failure generic with a reference', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue({ ...approvedRun, status: 'calculated' } as never);
    vi.spyOn(repos.payrollFullCycle, 'calculatePayRun').mockRejectedValue(
      Object.assign(new Error('invalid input syntax for type uuid: "abc"'), { code: '22P02' }),
    );

    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.recalculatePayRun/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toMatch(/payroll\.calculateFailedWithReference\|[A-Z0-9]{4,8}/);
    expect(alert.textContent).not.toContain('invalid input syntax');
  });
});

describe('approve names a refusal and keeps constraint text out of the alert', () => {
  it('shows a refusal from approve as written', async () => {
    vi.spyOn(repos.payrollFullCycle, 'approvePayRun').mockRejectedValue(
      Object.assign(new Error('Only a calculated pay run can be approved.'), { code: '55000' }),
    );

    renderWith();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
    fireEvent.click(await screen.findByRole('button', { name: /payroll.confirmAndApprove/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toBe('payroll.approveRefused|Only a calculated pay run can be approved.');
  });

  it('keeps the generic text and a reference when approve fails unexpectedly', async () => {
    vi.spyOn(repos.payrollFullCycle, 'approvePayRun').mockRejectedValue(
      Object.assign(new Error('duplicate key value violates unique constraint "pay_runs_approval_key"'), {
        code: '23505',
        details: 'Key (business_id, pay_run_id)=(d38e4ce8, run-1) already exists.',
      }),
    );

    renderWith();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
    fireEvent.click(await screen.findByRole('button', { name: /payroll.confirmAndApprove/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toMatch(/payroll\.approveFailedWithReference\|[A-Z0-9]{4,8}/);
    for (const leaked of ['duplicate key', 'pay_runs_approval_key', 'd38e4ce8']) expect(alert.textContent).not.toContain(leaked);
  });

  it('keeps the detail page approve failure generic with a reference', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue({ ...approvedRun, status: 'calculated' } as never);
    vi.spyOn(repos.payrollFullCycle, 'approvePayRun').mockRejectedValue(
      Object.assign(new Error('permission denied for table pay_runs'), { code: '42501' }),
    );

    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.approvePayRun/ }));
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toMatch(/payroll\.approveFailedWithReference\|[A-Z0-9]{4,8}/);
    expect(alert.textContent).not.toContain('permission denied');
  });
});

describe('reverse names a refusal and keeps constraint text out of the alert', () => {
  const postedRun = { ...approvedRun, status: 'posted', journal_entry_id: 'journal-1' };

  const confirmReverse = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /payroll.reversePayRun/ }));
    fireEvent.click(await screen.findByRole('button', { name: /payroll.confirmReverse/ }));
  };

  it('shows a 55000 refusal from reverse_pay_run as the server wrote it', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue(postedRun as never);
    vi.spyOn(repos.payrollFullCycle, 'reversePayRun').mockRejectedValue(
      Object.assign(new Error('This pay run has already been reversed.'), { code: '55000' }),
    );

    renderDetail();
    await confirmReverse();
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toBe('payroll.reverseRefused|This pay run has already been reversed.');
  });

  it('keeps the generic text and a reference when reverse fails unexpectedly', async () => {
    vi.spyOn(repos.payrollFullCycle, 'getPayRun').mockResolvedValue(postedRun as never);
    vi.spyOn(repos.payrollFullCycle, 'reversePayRun').mockRejectedValue(
      Object.assign(new Error('null value in column "reversal_entry_id" violates not-null constraint'), {
        code: '23502',
        details: 'Failing row contains (a1b2c3, 2026-11-30, 6390000, null).',
      }),
    );

    renderDetail();
    await confirmReverse();
    const alert = await screen.findByRole('alert');

    expect(alert.textContent).toMatch(/payroll\.reverseFailedWithReference\|[A-Z0-9]{4,8}/);
    for (const leaked of ['null value', 'reversal_entry_id', 'Failing row contains']) expect(alert.textContent).not.toContain(leaked);
  });
});

describe('every pay-run failure is reported to error tracking with the reference the operator sees', () => {
  it('logs the displayed reference with the command and the raw PostgREST fields', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(
        new Error('column "created_by" is of type uuid but expression is of type text'),
        {
          code: '42804',
          details: 'Failing row contains (a1b2c3, 2026-11-30, 6390000, null).',
          hint: 'column created_by has type uuid',
        },
      ),
    );

    const alert = await post();

    const displayed = alert.textContent?.split('|')[1];
    expect(displayed).toMatch(/^[A-Z0-9]{4,8}$/);
    const entry = logged.find((item) => item.meta?.reference);
    expect(entry).toBeTruthy();
    expect(entry!.meta?.reference).toBe(displayed);
    expect(entry!.message).toContain(String(displayed));
    expect(entry!.meta?.command).toBe('post');
    expect(entry!.meta?.code).toBe('42804');
    expect(entry!.meta?.message).toContain('created_by');
    expect(entry!.meta?.details).toBe('Failing row contains (…).');
    for (const value of ['a1b2c3', '2026-11-30', '6390000', 'null']) expect(entry!.meta?.details).not.toContain(value);
    expect(entry!.meta?.hint).toBe('column created_by has type uuid');
  });

  it('logs calculate, approve and reverse failures with their command named', async () => {
    vi.spyOn(repos.payrollFullCycle, 'approvePayRun').mockRejectedValue(
      Object.assign(new Error('duplicate key value violates unique constraint "pay_runs_approval_key"'), {
        code: '23505',
        details: 'Key (business_id, pay_run_id)=(d38e4ce8, run-1) already exists.',
      }),
    );

    renderWith();
    fireEvent.click(await screen.findByRole('button', { name: /payroll.calculatePayRun/ }));
    fireEvent.click(await screen.findByRole('button', { name: /payroll.confirmAndApprove/ }));
    const alert = await screen.findByRole('alert');

    const displayed = alert.textContent?.split('|')[1];
    const entry = logged.find((item) => item.meta?.command === 'approve');
    expect(entry).toBeTruthy();
    expect(entry!.meta?.reference).toBe(displayed);
    expect(entry!.meta?.code).toBe('23505');
    expect(entry!.meta?.details).toBe('Key (business_id, pay_run_id)=(…) already exists.');
    for (const value of ['d38e4ce8', 'run-1']) expect(entry!.meta?.details).not.toContain(value);
  });

  it('logs a refusal with its raw fields while the screen shows only the sentence', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('Only approved pay runs can be posted.'), {
        code: '55000',
        details: 'Failing row contains (run-1, draft).',
        hint: 'pay_runs_status_check',
      }),
    );

    const alert = await post();

    expect(alert.textContent).toBe('payroll.postRefused|Only approved pay runs can be posted.');
    const entry = logged.find((item) => item.meta?.command === 'post');
    expect(entry).toBeTruthy();
    expect(entry!.meta?.reference).toMatch(/^[A-Z0-9]{4,8}$/);
    expect(entry!.meta?.code).toBe('55000');
    expect(entry!.meta?.details).toBe('Failing row contains (…).');
    expect(entry!.meta?.details).not.toContain('run-1');
    expect(entry!.meta?.details).not.toContain('draft');
    expect(entry!.meta?.hint).toBe('pay_runs_status_check');
  });
});

describe('a refusal carrying PostgREST details and hint shows the message only', () => {
  const refusals: Array<{ code: string; message: string }> = [
    { code: 'P0001', message: 'The payroll journal would be out of balance by 500.00 MWK.' },
    { code: '22023', message: 'The pay date 2026-11-30 falls in a closed accounting period (November 2026).' },
    { code: '55000', message: 'Only approved pay runs can be posted.' },
  ];

  for (const { code, message } of refusals) {
    it(`shows only the server message for a ${code} refusal, never details, hint, a failing row or a column or constraint name`, async () => {
      vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
        Object.assign(new Error(message), {
          code,
          details: 'Failing row contains (a1b2c3, 2026-11-30, 6390000, null).',
          hint: 'column branch_id violates constraint pay_runs_branch_fkey',
        }),
      );

      const alert = await post();

      expect(alert.textContent).toBe(`payroll.postRefused|${message}`);
      for (const leaked of [
        'Failing row contains', 'a1b2c3', '6390000', 'details', 'hint',
        'branch_id', 'constraint', 'pay_runs_branch_fkey', 'column',
      ]) {
        expect(alert.textContent).not.toContain(leaked);
      }
    });
  }
});

describe('the logged details keep names and drop row values', () => {
  it('masks the failing row of a 23502 while keeping the column name', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(new Error('null value in column "branch_id" violates not-null constraint'), {
        code: '23502',
        details: 'Failing row contains (a1b2c3-4444, 2026-11-30, 6390000, Jane Banda, null).',
        hint: 'column branch_id',
      }),
    );

    const alert = await post();
    const displayed = alert.textContent?.split('|')[1];
    const entry = logged.find((item) => item.meta?.command === 'post');

    expect(displayed).toMatch(/^[A-Z0-9]{4,8}$/);
    expect(entry!.meta?.reference).toBe(displayed);
    expect(entry!.meta?.code).toBe('23502');
    expect(entry!.meta?.message).toBe('null value in column "branch_id" violates not-null constraint');
    expect(entry!.meta?.details).toBe('Failing row contains (…).');
    for (const value of ['a1b2c3-4444', '2026-11-30', '6390000', 'Jane Banda']) {
      expect(JSON.stringify(entry!.meta)).not.toContain(value);
    }
  });

  it('masks the key values of a 23505 while keeping the key columns', async () => {
    vi.spyOn(repos.payrollFullCycle, 'postPayRun').mockRejectedValue(
      Object.assign(
        new Error('duplicate key value violates unique constraint "journal_entries_business_entry_number_key"'),
        {
          code: '23505',
          details: 'Key (business_id, entry_number)=(d38e4ce8-324b, JE-000123) already exists.',
          hint: 'journal_entries_business_entry_number_key',
        },
      ),
    );

    const alert = await post();
    const displayed = alert.textContent?.split('|')[1];
    const entry = logged.find((item) => item.meta?.command === 'post');

    expect(entry!.meta?.reference).toBe(displayed);
    expect(entry!.meta?.details).toBe('Key (business_id, entry_number)=(…) already exists.');
    expect(entry!.meta?.hint).toBe('journal_entries_business_entry_number_key');
    for (const value of ['d38e4ce8-324b', 'JE-000123']) {
      expect(JSON.stringify(entry!.meta)).not.toContain(value);
    }
  });
});
