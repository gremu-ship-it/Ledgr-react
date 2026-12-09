// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * The Reverse payment button, rendered through the real invoice DETAIL page.
 *
 * Why the detail page and not the list: reversal acts on one payment of one
 * invoice, so the control lives on the invoice being looked at. And why the real
 * page: the lesson from the void button is that a predicate can be wrong while
 * every component test stays green, because those tests pass a props object
 * that no longer resembles what the page actually computes.
 *
 * The rule asserted here:
 *   owner / admin / accountant see Reverse payment on a `paid` or
 *   `partially_paid` non-POS invoice, and not on draft / sent / void /
 *   credit_note / any POS invoice;
 *   every other role sees no button on any of them.
 *
 * Whether the reversal is *permitted* is still the server's answer, and the
 * dialog renders it verbatim — these tests only pin who is offered the control.
 */

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  invoice: {} as Record<string, unknown>,
}));
const reversalEligibility = vi.hoisted(() => vi.fn());
const reversePayment = vi.hoisted(() => vi.fn());
const voidEligibility = vi.hoisted(() => vi.fn());

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      currentBusiness: { role: state.role, business: { id: 'biz-1', name: 'Demo Co' } },
      currentUser: { id: 'user-1' },
      selectedBusinessId: 'biz-1',
    }),
}));

vi.mock('@/services/invoicePaymentReversalService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/services/invoicePaymentReversalService',
  );
  return { ...actual, getPaymentReversalEligibility: reversalEligibility, reverseInvoicePayment: reversePayment };
});

vi.mock('@/services/invoiceVoidService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/invoiceVoidService');
  return { ...actual, getInvoiceVoidEligibility: voidEligibility, voidInvoice: vi.fn() };
});

vi.mock('@/services/quickSaveService', () => ({ newSaveClientKey: () => 'key-from-mock' }));

vi.mock('@/hooks/useBrandTheme', () => ({
  useBrandTheme: () => ({
    logoUrl: null,
    businessName: 'Demo Co',
    tradingName: null,
    business: { name: 'Demo Co', base_currency: 'MWK', logo_url: null },
  }),
}));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useDensity', () => ({ useDensity: () => ({ thClass: '', tdClass: '' }) }));
vi.mock('@/hooks/usePullToRefresh', () => ({
  usePullToRefresh: () => ({
    containerRef: { current: null },
    pullDistance: 0,
    isRefreshing: false,
    progress: 0,
  }),
}));

vi.mock('@/lib/repositories', () => ({
  repos: {
    invoice: {
      listPage: vi.fn(async () => ({ rows: [state.invoice], nextCursor: null })),
      findByIdWithLines: vi.fn(async () => ({ invoice: state.invoice, lines: [] })),
      findPayments: vi.fn(async () => []),
      findBankAccounts: vi.fn(async () => []),
    },
    account: { findBankAccounts: vi.fn(async () => []) },
  },
}));

vi.mock('@/components/data/ImportTemplateMenu', () => ({ ImportTemplateMenu: () => null }));
vi.mock('@/components/mobile/PullToRefreshIndicator', () => ({
  PullToRefreshIndicator: () => null,
}));
vi.mock('@/components/mobile/SwipeableRow', () => ({
  SwipeableRow: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { InvoicesPage } from '../InvoicesPage';

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    invoice_number: 'INV-0001',
    status: 'paid',
    invoice_type: 'invoice',
    issue_date: '2026-12-01',
    due_date: '2026-12-01',
    total_amount: 100,
    amount_paid: 100,
    amount_due: 0,
    subtotal: 100,
    tax_amount: 0,
    discount_amount: 0,
    currency: 'MWK',
    notes: null,
    contact_id: 'contact-1',
    pos_shift_id: null,
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <InvoicesPage />
    </QueryClientProvider>,
  );
}

/** Open the single row, then report whether the detail page offers the control. */
async function openDetail(): Promise<number> {
  const row = await screen.findByText(/^INV-\d{4}$/);
  fireEvent.click(row);
  // Wait for the detail pane rather than counting immediately: a vacuous 0
  // would otherwise pass for the wrong reason.
  await screen.findByText(/Back to Invoices/i);
  return screen.queryAllByRole('button', { name: /^Reverse payment$/i }).length;
}

beforeEach(() => {
  state.role = 'owner';
  state.invoice = invoice();
  reversalEligibility.mockReset();
  reversePayment.mockReset();
  voidEligibility.mockReset();
  reversalEligibility.mockResolvedValue({
    eligible: true,
    code: '',
    reason: '',
    paymentId: 'pay-1',
    amountPaidAfter: 0,
    statusAfter: 'sent',
  });
  voidEligibility.mockResolvedValue({ eligible: false, code: 'void_invoice:paid', reason: 'Reverse the payment first.', stockToReturn: 0 });
});

afterEach(() => {
  cleanup();
});

describe('invoice detail — Reverse payment button visibility', () => {
  it('shows the button on a paid invoice for an owner', async () => {
    state.invoice = invoice({ status: 'paid' });
    renderPage();
    expect(await openDetail()).toBe(1);
  });

  it('shows the button on a partially paid invoice', async () => {
    state.invoice = invoice({ status: 'partially_paid', amount_paid: 40, amount_due: 60 });
    renderPage();
    expect(await openDetail()).toBe(1);
  });

  it.each(['draft', 'sent', 'void'])('hides the button on a %s invoice', async (status) => {
    state.invoice = invoice({ status, amount_paid: 0, amount_due: 100 });
    renderPage();
    expect(await openDetail()).toBe(0);
  });

  it('hides the button on a credit note even when it is paid', async () => {
    state.invoice = invoice({ status: 'paid', invoice_type: 'credit_note' });
    renderPage();
    expect(await openDetail()).toBe(0);
  });

  it('hides the button on a POS invoice even when it is paid', async () => {
    state.invoice = invoice({ status: 'paid', pos_shift_id: 'shift-1' });
    renderPage();
    expect(await openDetail()).toBe(0);
  });

  it.each(['admin', 'accountant'])('shows the button for %s', async (role) => {
    state.role = role;
    state.invoice = invoice({ status: 'paid' });
    renderPage();
    expect(await openDetail()).toBe(1);
  });

  it.each(['cashier', 'sales', 'viewer', ''])('hides the button for %s', async (role) => {
    state.role = role;
    state.invoice = invoice({ status: 'paid' });
    renderPage();
    expect(await openDetail()).toBe(0);
  });

  it('opens the dialog and asks the server, rather than deciding on the client', async () => {
    state.invoice = invoice({ status: 'paid' });
    renderPage();
    await openDetail();

    fireEvent.click(screen.getByRole('button', { name: /^Reverse payment$/i }));

    await waitFor(() => expect(reversalEligibility).toHaveBeenCalledWith('inv-1'));
    expect(await screen.findByText(/would still be paid/i)).toBeTruthy();
    expect(reversePayment).not.toHaveBeenCalled();
  });

  it('guides the user from the reversal to the void as a second step', async () => {
    state.invoice = invoice({ status: 'paid' });
    reversePayment.mockResolvedValue({
      alreadyProcessed: false,
      invoicePaymentId: 'pay-1',
      reversalJournalEntryId: 'je-9',
      amountReversed: 100,
      amountPaidAfter: 0,
      statusAfter: 'sent',
      auditLogId: 3,
    });
    renderPage();
    await openDetail();

    fireEvent.click(screen.getByRole('button', { name: /^Reverse payment$/i }));
    await waitFor(() => expect(reversalEligibility).toHaveBeenCalled());

    // The page control and the dialog's submit share a name; scope to the dialog.
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Notes/i), {
      target: { value: 'Bounced cheque' },
    });
    const submit = within(dialog).getByRole('button', { name: /^Reverse payment$/i });
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(reversePayment).toHaveBeenCalledTimes(1));
    const next = await screen.findByRole('button', { name: /Void invoice next/i });
    fireEvent.click(next);

    // The reversal dialog closes and the void dialog takes over, so the user is
    // not left to find the void control themselves.
    await waitFor(() => expect(voidEligibility).toHaveBeenCalledWith('inv-1'));
    expect(screen.queryByRole('button', { name: /Void invoice next/i })).toBeNull();
  });
});
