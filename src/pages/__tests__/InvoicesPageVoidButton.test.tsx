// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * The Void button on the invoice LIST, rendered through the real page.
 *
 * WHY THIS FILE EXISTS
 *
 * The fifteen earlier frontend tests never rendered the list or the button.
 * They mounted VoidInvoiceModal directly with a props object that had no status
 * in it at all, and the service tests only exercised the RPC wrapper. So the
 * predicate that actually decided whether the button appeared — `canVoid =
 * canPay`, where canPay excluded `paid` — had no test anywhere. A Quick Income
 * sale is `status = 'paid'` with no payment row, so it was excluded and the
 * button vanished in production with every test still green.
 *
 * These tests render InvoicesPage and assert on the button, which is the only
 * way that bug is visible.
 *
 * The rule asserted here:
 *   owner / admin / accountant see the button on any non-POS invoice whose
 *   status is neither `void` nor `credit_note`, INCLUDING `paid`;
 *   every other role sees no button.
 * Whether the void is permitted is still decided by invoice_void_eligibility.
 */

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  mobile: false,
  rows: [] as Record<string, unknown>[],
}));
const voidInvoiceRpc = vi.hoisted(() => vi.fn());

const eligibility = vi.hoisted(() => vi.fn());

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      currentBusiness: { role: state.role, business: { id: 'biz-1', name: 'Demo Co' } },
      currentUser: { id: 'user-1' },
    }),
}));

vi.mock('@/services/invoiceVoidService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/invoiceVoidService');
  return { ...actual, getInvoiceVoidEligibility: eligibility, voidInvoice: voidInvoiceRpc };
});

vi.mock('@/hooks/useBrandTheme', () => ({
  useBrandTheme: () => ({
    logoUrl: null,
    businessName: 'Demo Co',
    tradingName: null,
    business: { name: 'Demo Co', base_currency: 'MWK', logo_url: null },
  }),
}));

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => state.mobile }));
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
      listPage: vi.fn(async () => ({ rows: state.rows, nextCursor: null })),
      findBankAccounts: vi.fn(async () => []),
    },
    account: { findBankAccounts: vi.fn(async () => []) },
  },
}));

vi.mock('@/components/data/ImportTemplateMenu', () => ({
  ImportTemplateMenu: () => null,
}));

vi.mock('@/components/mobile/PullToRefreshIndicator', () => ({
  PullToRefreshIndicator: () => null,
}));

vi.mock('@/components/mobile/SwipeableRow', () => ({
  // Renders the revealed action buttons alongside the row so the swipe path can
  // be exercised. Real swiping only reveals them; a tap fires the action.
  SwipeableRow: ({ children, actions }: {
    children: React.ReactNode;
    actions: { label: string; action: () => void }[];
  }) => (
    <div>
      {children}
      {actions.map((a) => (
        <button key={a.label} type="button" onClick={a.action}>{`swipe-${a.label}`}</button>
      ))}
    </div>
  ),
}));

import { InvoicesPage } from '../InvoicesPage';

function invoice(overrides: Record<string, unknown>) {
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
    pos_shift_id: null,
    contact_id: 'contact-1',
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

/**
 * The list's Void buttons carry a title; the dialog's submit says "Void
 * invoice". Always wait for the row to be on screen first: a vacuous "count is
 * 0" would otherwise pass for the wrong reason, which is the whole failure mode
 * this file exists to catch.
 */
async function voidButtonCount() {
  await screen.findByText(/^INV-\d{4}$/);
  return screen.queryAllByTitle(/^Void invoice/).length;
}

beforeEach(() => {
  state.role = 'owner';
  state.mobile = false;
  state.rows = [];
  voidInvoiceRpc.mockReset();
  eligibility.mockReset();
  eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReturn: 0 });
});

afterEach(() => {
  cleanup();
});

describe('invoice list — Void button visibility', () => {
  it('shows the button on a Quick Income sale (status paid, no payment row)', async () => {
    // This is the production case: paid, no invoice_payments row.
    state.rows = [invoice({ status: 'paid', amount_paid: 100 })];
    renderPage();

    expect(await voidButtonCount()).toBe(1);
    expect(screen.getByTitle('Void invoice INV-0001')).toBeTruthy();
  });

  it('shows the button on a row-backed paid invoice too', async () => {
    // "Paid" is not a reason to hide: whether it can be voided is the server's
    // answer, and it refuses this one.
    state.rows = [invoice({ id: 'inv-2', invoice_number: 'INV-0002', status: 'paid' })];
    renderPage();

    expect(await voidButtonCount()).toBe(1);
  });

  it('shows the button on an unpaid invoice', async () => {
    state.rows = [invoice({ status: 'sent', amount_paid: 0, amount_due: 100 })];
    renderPage();

    expect(await voidButtonCount()).toBe(1);
  });

  it('shows no button on a POS invoice', async () => {
    state.rows = [invoice({ status: 'paid', pos_shift_id: 'shift-1' })];
    renderPage();

    // Wait for the row itself, so this cannot pass by rendering nothing.
    expect(await screen.findByText('INV-0001')).toBeTruthy();
    expect(await voidButtonCount()).toBe(0);
  });

  it('shows no button on a void invoice', async () => {
    state.rows = [invoice({ status: 'void', amount_paid: 0 })];
    renderPage();

    expect(await screen.findByText('INV-0001')).toBeTruthy();
    expect(await voidButtonCount()).toBe(0);
  });

  it('shows no button on a credit note', async () => {
    state.rows = [invoice({ status: 'sent', invoice_type: 'credit_note' })];
    renderPage();

    expect(await screen.findByText('INV-0001')).toBeTruthy();
    expect(await voidButtonCount()).toBe(0);
  });

  for (const role of ['owner', 'admin', 'accountant']) {
    it(`shows the button to ${role}`, async () => {
      state.role = role;
      state.rows = [invoice({ status: 'paid' })];
      renderPage();

      expect(await voidButtonCount()).toBe(1);
    });
  }

  for (const role of ['viewer', 'cashier', 'manager', 'supervisor', '']) {
    it(`hides the button from ${role || 'a user with no role'}`, async () => {
      state.role = role;
      state.rows = [invoice({ status: 'paid' })];
      renderPage();

      expect(await screen.findByText('INV-0001')).toBeTruthy();
      expect(await voidButtonCount()).toBe(0);
    });
  }
});

describe('invoice swipe action — opens the dialog, never voids directly', () => {
  it('the mobile Void action opens the reason dialog and posts nothing', async () => {
    state.mobile = true;
    state.rows = [invoice({ status: 'paid' })];
    renderPage();

    await screen.findByText(/^INV-\d{4}$/);
    fireEvent.click(screen.getByRole('button', { name: 'swipe-Void' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(screen.getByText('Void invoice INV-0001')).toBeTruthy();
    await waitFor(() => expect(eligibility).toHaveBeenCalledWith('inv-1'));

    // The command needs a reason, a category and a date; a swipe supplies none.
    expect(voidInvoiceRpc).not.toHaveBeenCalled();
  });

  it('offers no swipe Void action to a viewer', async () => {
    state.mobile = true;
    state.role = 'viewer';
    state.rows = [invoice({ status: 'paid' })];
    renderPage();

    await screen.findByText(/^INV-\d{4}$/);
    expect(screen.queryByRole('button', { name: 'swipe-Void' })).toBeNull();
  });
});

describe('POS detection matches the server, on the LIST shape', () => {
  it('the list query selects pos_shift_id, so the client can tell POS apart', async () => {
    // The REST of this file would pass even if the column were missing, because
    // the fixtures supply it directly. Assert the projection that feeds them.
    const { InvoiceRepository } = await import('@/dal/repositories/InvoiceRepository');
    const projection = (InvoiceRepository as unknown as { LIST_SELECT?: string }).LIST_SELECT
      ?? '';
    expect(projection).toContain('pos_shift_id');
  });

  it('a POS row in the list gets no button', async () => {
    state.rows = [invoice({ status: 'paid', pos_shift_id: 'shift-1' })];
    renderPage();
    expect(await voidButtonCount()).toBe(0);
  });

  it('a back-office row is offered the button', async () => {
    state.rows = [invoice({ status: 'paid', pos_shift_id: null })];
    renderPage();
    expect(await voidButtonCount()).toBe(1);
  });
});
