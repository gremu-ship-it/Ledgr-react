// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

/**
 * The Void button on the EXPENDITURE list, rendered through the real page.
 *
 * WHY THIS FILE EXISTS
 *
 * The modal and service tests for void_supplier_bill mount the component with
 * props and never render the list, so the predicate that decides whether the
 * button appears had no test. It gated on `amount_paid > 0`, which excludes a
 * Quick Expense bill — paid with no payment row — so the button was absent from
 * exactly the documents it exists for. That is the same defect that removed the
 * invoice Void button from every Quick Income sale, found in review of #416.
 *
 * Role is part of the rule in the same way: owner, admin and accountant only.
 */

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  mobile: false,
  rows: [] as Record<string, unknown>[],
}));
const voidBill = vi.hoisted(() => vi.fn());

const eligibility = vi.hoisted(() => vi.fn());

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      currentBusiness: { role: state.role, business: { id: 'biz-1', name: 'Demo Co' } },
      currentUser: { id: 'user-1' },
    }),
}));

vi.mock('@/services/supplierBillVoidService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/supplierBillVoidService');
  return { ...actual, getSupplierBillVoidEligibility: eligibility, voidSupplierBill: voidBill };
});

const empty = vi.hoisted(() => ({
  findByBusiness: vi.fn(async () => []),
  findBankAccounts: vi.fn(async () => []),
}));

vi.mock('@/lib/repositories', () => ({
  repos: {
    expense: {
      listPage: vi.fn(async () => ({ rows: state.rows, nextCursor: null })),
      findByBusiness: vi.fn(async () => state.rows),
      reserveNextExpenseNumber: vi.fn(async () => 'BILL-1'),
    },
    account: { findByBusiness: empty.findByBusiness, findPostingAccounts: empty.findByBusiness, findByType: empty.findByBusiness, findBySubtype: empty.findByBusiness, findByCode: empty.findByBusiness },
    contact: { findByBusiness: empty.findByBusiness, create: vi.fn() },
    business: { findById: vi.fn(async () => null), getSettings: vi.fn(async () => null) },
    branch: { findByBusiness: empty.findByBusiness },
    department: { findByBusiness: empty.findByBusiness },
    inventory: { findAllProducts: empty.findByBusiness, db: { from: vi.fn() } },
  },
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
vi.mock('@/hooks/useUsage', () => ({ useUsage: () => ({ planTier: 'business', usage: null }) }));
vi.mock('@/hooks/useBrandTheme', () => ({ useBrandTheme: () => ({ logoUrl: null, businessName: 'Demo Co' }) }));
vi.mock('@/partner/PartnerContext', () => ({
  usePartner: () => ({ isFeatureEnabled: () => false, partner: null }),
  PartnerProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/components/mobile/PullToRefreshIndicator', () => ({ PullToRefreshIndicator: () => null }));
vi.mock('@/components/mobile/SwipeableRow', () => ({
  // Renders the revealed action buttons alongside the row so the swipe path
  // can be exercised. Real swiping only reveals them; a tap fires the action.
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
vi.mock('@/components/data/ImportTemplateMenu', () => ({ ImportTemplateMenu: () => null }));

import { ExpensesPage } from '../ExpensesPage';

function bill(overrides: Record<string, unknown>) {
  return {
    id: 'bill-1',
    expense_number: 'BILL-0001',
    expense_type: 'bill',
    status: 'approved',
    expense_date: '2026-12-01',
    due_date: '2026-12-01',
    total_amount: 100,
    amount_paid: 0,
    notes: 'Paper',
    reference: null,
    journal_entry_id: 'je-1',
    branch_id: null,
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/expenses']}>
        <ExpensesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Always wait for the row first: a vacuous zero would pass for the wrong reason. */
async function voidButtonCount() {
  await screen.findByText(/^BILL-\d{4}$/);
  return screen.queryAllByTitle(/^Void BILL-/).length;
}

beforeEach(() => {
  state.role = 'owner';
  state.mobile = false;
  state.rows = [];
  voidBill.mockReset();
  eligibility.mockReset();
  eligibility.mockResolvedValue({ eligible: true, code: '', reason: '', stockToReverse: 0 });
});

afterEach(() => cleanup());

describe('expenditure list — Void button visibility', () => {
  it('shows the button on a Quick Expense bill (paid, no payment row)', async () => {
    state.rows = [bill({ status: 'paid', amount_paid: 100, expense_type: 'bill' })];
    renderPage();

    expect(await voidButtonCount()).toBe(1);
    expect(screen.getByTitle('Void BILL-0001')).toBeTruthy();
  });

  it('shows the button on an unpaid bill', async () => {
    state.rows = [bill({ status: 'approved', amount_paid: 0 })];
    renderPage();

    expect(await voidButtonCount()).toBe(1);
  });

  it('shows no button on a bill that is already void', async () => {
    state.rows = [bill({ status: 'void', amount_paid: 0 })];
    renderPage();

    expect(await voidButtonCount()).toBe(0);
  });

  it('shows the button on a Quick Expense receipt (paid, no payment row)', async () => {
    // A receipt is paid at the point of entry: one journal debits the expense
    // and credits cash. void_supplier_bill accepts it, so the button must too.
    state.rows = [bill({ expense_type: 'receipt', status: 'paid', amount_paid: 100 })];
    renderPage();

    expect(await voidButtonCount()).toBe(1);
    expect(screen.getByTitle('Void BILL-0001')).toBeTruthy();
  });

  it('shows no button on an expense type the command refuses', async () => {
    state.rows = [bill({ expense_type: 'reimbursable', status: 'paid', amount_paid: 100 })];
    renderPage();

    expect(await voidButtonCount()).toBe(0);
  });

  for (const role of ['owner', 'admin', 'accountant']) {
    it(`shows the button to ${role}`, async () => {
      state.role = role;
      state.rows = [bill({ status: 'paid', amount_paid: 100 })];
      renderPage();

      expect(await voidButtonCount()).toBe(1);
    });
  }

  for (const role of ['viewer', 'cashier', 'manager', '']) {
    it(`hides the button from ${role || 'a user with no role'}`, async () => {
      state.role = role;
      state.rows = [bill({ status: 'paid', amount_paid: 100 })];
      renderPage();

      expect(await voidButtonCount()).toBe(0);
    });
  }
});

describe('bill swipe action — opens the dialog, never voids directly', () => {
  it('the mobile Void action opens the reason dialog and posts nothing', async () => {
    state.mobile = true;
    state.rows = [bill({ status: 'paid', amount_paid: 100 })];
    renderPage();

    await screen.findByText(/^BILL-\d{4}$/);
    const swipeVoid = screen.getByRole('button', { name: 'swipe-Void' });
    fireEvent.click(swipeVoid);

    // The dialog opens and asks the server about this bill...
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(screen.getByText('Void bill BILL-0001')).toBeTruthy();
    await waitFor(() => expect(eligibility).toHaveBeenCalledWith('bill-1'));

    // ...and nothing has been reversed. The command needs a reason, a category
    // and a date, none of which a swipe can supply.
    expect(voidBill).not.toHaveBeenCalled();
  });

  it('offers no swipe Void action to a viewer', async () => {
    state.mobile = true;
    state.role = 'viewer';
    state.rows = [bill({ status: 'paid', amount_paid: 100 })];
    renderPage();

    await screen.findByText(/^BILL-\d{4}$/);
    expect(screen.queryByRole('button', { name: 'swipe-Void' })).toBeNull();
  });
});
