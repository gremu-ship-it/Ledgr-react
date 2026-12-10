// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * "Void invoice next" — after a reversal, the server says it is eligible.
 *
 * WHY THIS FILE EXISTS
 *
 *   The guided path is: reverse the payment, then void the invoice. Until
 *   20270215000000 the second half could never succeed: invoice_void_eligibility
 *   counted EVERY invoice_payments row, and the reversal keeps its row, so the
 *   void it had just been offered was refused as void_invoice:paid. The page
 *   wired the button correctly and the button was hopeless.
 *
 *   The component test for the modal cannot catch that: it asserts the button
 *   appears after a successful reversal, which was true all along. What was
 *   wrong was what the SERVER answered when the void dialog asked. So this test
 *   drives the real page through the real sequence and asserts the two things
 *   that were actually broken:
 *
 *     1. the void dialog is opened and the server is asked — the page does not
 *        decide for itself;
 *     2. when the server answers eligible (which it now does once the payment is
 *        reversed), the dialog offers "Void invoice" and shows no refusal.
 *
 *   The server's answer is stubbed here on purpose: this is a client test, and
 *   the database behaviour is proved against a real PostgreSQL replay in
 *   tests/database/void_invoice_after_reversal.test.js. What this file pins is
 *   that the client does not second-guess the answer — the shape of the failure
 *   was a client that behaved correctly with a server that refused.
 */

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  invoice: {} as Record<string, unknown>,
}));
const reversalEligibility = vi.hoisted(() => vi.fn());
const reversePayment = vi.hoisted(() => vi.fn());
const voidEligibility = vi.hoisted(() => vi.fn());
const voidInvoice = vi.hoisted(() => vi.fn());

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
  return {
    ...actual,
    getPaymentReversalEligibility: reversalEligibility,
    reverseInvoicePayment: reversePayment,
  };
});

vi.mock('@/services/invoiceVoidService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/invoiceVoidService');
  return { ...actual, getInvoiceVoidEligibility: voidEligibility, voidInvoice };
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

// The same repository surface the Reverse payment page test uses: a list page
// with the one invoice, and the detail read. Anything less leaves the page in
// its error state and the assertions below would be vacuous.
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

import { InvoicesPage } from '@/pages/InvoicesPage';

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    business_id: 'biz-1',
    contact_name: 'Test Customer',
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

async function openDetail() {
  const row = await screen.findByText(/^INV-\d{4}$/);
  fireEvent.click(row);
  await screen.findByText(/Back to Invoices/i);
}

beforeEach(() => {
  state.role = 'owner';
  state.invoice = invoice();
  reversalEligibility.mockReset();
  reversePayment.mockReset();
  voidEligibility.mockReset();
  voidInvoice.mockReset();
  reversalEligibility.mockResolvedValue({
    eligible: true,
    code: '',
    reason: '',
    paymentId: 'pay-1',
    amountPaidAfter: 0,
    statusAfter: 'sent',
  });
  reversePayment.mockResolvedValue({
    alreadyProcessed: false,
    invoicePaymentId: 'pay-1',
    reversalJournalEntryId: 'je-reversal',
    amountReversed: 100,
    amountPaidAfter: 0,
    statusAfter: 'sent',
    auditLogId: 3,
  });
  // BEFORE the fix this is what the server said for ever, because the reversed
  // payment row still counted as a payment.
  voidEligibility.mockResolvedValue({
    eligible: false,
    code: 'void_invoice:paid',
    reason: 'This invoice has a recorded payment. Contact support.',
    stockToReturn: 0,
  });
});

afterEach(() => {
  cleanup();
});

async function reverseThenAskToVoid() {
  renderPage();
  await openDetail();

  fireEvent.click(screen.getByRole('button', { name: /^Reverse payment$/i }));
  const reversalDialog = await screen.findByRole('dialog');
  fireEvent.change(within(reversalDialog).getByLabelText(/Notes/i), {
    target: { value: 'Bounced cheque' },
  });
  const submit = within(reversalDialog).getByRole('button', { name: /^Reverse payment$/i });
  await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(reversePayment).toHaveBeenCalledTimes(1));

  const next = await screen.findByRole('button', { name: /Void invoice next/i });
  fireEvent.click(next);
  const voidDialog = await screen.findByRole('dialog');
  return voidDialog;
}

describe('invoice detail — the guided reversal leads to a void the server allows', () => {
  it('asks the server for void eligibility once the payment is reversed', async () => {
    await reverseThenAskToVoid();
    await waitFor(() => expect(voidEligibility).toHaveBeenCalledWith('inv-1'));
  });

  it('offers Void invoice when the server says the reversed invoice is eligible', async () => {
    // The answer the server gives from 20270215000000 onwards.
    voidEligibility.mockResolvedValue({
      eligible: true,
      code: '',
      reason: '',
      stockToReturn: 0,
    });

    const dialog = await reverseThenAskToVoid();

    // No refusal is rendered, which is the whole difference: the dialog used to
    // say "This invoice cannot be voided." with void_invoice:paid underneath,
    // and every field was disabled by it.
    await waitFor(() => expect(within(dialog).queryByText(/cannot be voided/i)).toBeNull());
    expect(within(dialog).queryByText(/void_invoice:paid/)).toBeNull();
    expect(within(dialog).getByLabelText(/Notes/i).hasAttribute('disabled')).toBe(false);

    // The dialog's own rule still applies once the server has allowed it: a
    // reason is required before the command is reachable.
    const notes = within(dialog).getByLabelText(/Notes/i);
    fireEvent.change(notes, { target: { value: 'Cheque bounced, invoice never happened' } });
    const confirm = within(dialog).getByRole('button', { name: /^Void invoice$/i });
    await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false));

    // And pressing it reaches the command rather than being swallowed.
    voidInvoice.mockResolvedValue({
      alreadyProcessed: false,
      saleMirrorEntryId: 'je-void-sale',
      receiptMirrorEntryId: null,
      cogsMirrorEntryId: null,
      stockReturned: 0,
      auditLogId: 9,
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(voidInvoice).toHaveBeenCalledTimes(1));
    expect(voidInvoice.mock.calls[0][0]).toMatchObject({
      invoiceId: 'inv-1',
      reasonCategory: 'entered_in_error',
    });
  });

  it('still refuses when the server says a payment is live', async () => {
    // The default answer stays in place, so the test above is not passing
    // because the client stopped believing the server: two payments with one
    // reversed leaves an active payment, and this is what that looks like.
    const dialog = await reverseThenAskToVoid();

    await waitFor(() => expect(within(dialog).getByText(/cannot be voided/i)).toBeTruthy());
    expect(within(dialog).getByText(/void_invoice:paid/)).toBeTruthy();
    const confirm = within(dialog).getByRole('button', { name: /^Void invoice$/i });
    expect(confirm.hasAttribute('disabled')).toBe(true);
  });
});
