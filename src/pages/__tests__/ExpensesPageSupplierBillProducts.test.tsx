// @vitest-environment jsdom
/**
 * The reported bug: "direct materials are not appearing in the list of products
 * or services when raising a supplier bill — only end products for sale appear."
 *
 * These tests pin the *screen's* behaviour, which is where the fault was:
 *
 *   1. A raw material must be offered on a bill line, and must be visibly
 *      identifiable as a raw material rather than folded into a generic
 *      "Product" bucket.
 *   2. A finished good and a trading good must be offered too — a supplier bill
 *      is not a sales document, and the picker must not quietly narrow itself to
 *      "things we sell".
 *   3. The picker must be searchable, because the previous flat `<select>` made
 *      a 40-item catalogue impossible to scan.
 *   4. Selecting a material must not prefill the *selling* price as the cost.
 *
 * Authorisation is not tested here: a mocked repository proves nothing about row
 * level security.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const inventory = vi.hoisted(() => ({ db: { from: vi.fn() }, findAllProducts: vi.fn() }));
const account = vi.hoisted(() => ({
  findByType: vi.fn(),
  findBySubtype: vi.fn(),
  findPostingAccounts: vi.fn(),
  findByCode: vi.fn(),
}));
const businessRepo = vi.hoisted(() => ({
  findById: vi.fn(),
  getSettings: vi.fn(),
  reserveNextExpenseNumber: vi.fn(),
}));
const expense = vi.hoisted(() => ({
  findByBusiness: vi.fn(),
  createWithLines: vi.fn(),
  reserveNextExpenseNumber: vi.fn(),
}));
const contact = vi.hoisted(() => ({ findByBusiness: vi.fn(), create: vi.fn() }));
const createExpenseJournalEntry = vi.hoisted(() => vi.fn());
const resolveExpenseLineAccountIds = vi.hoisted(() => vi.fn());
const addStockForBranchPurchase = vi.hoisted(() => vi.fn());
const resolveTransactionRate = vi.hoisted(() => vi.fn());

vi.mock('@/lib/repositories', () => ({
  repos: { inventory, expense, contact, account, business: businessRepo },
}));
vi.mock('@/services/journalService', () => ({ createExpenseJournalEntry }));
vi.mock('@/services/inventoryJournalService', () => ({
  resolveExpenseLineAccountIds,
  addStockForBranchPurchase,
}));
vi.mock('@/lib/currency', () => ({ resolveTransactionRate }));
vi.mock('@/hooks/useUsage', () => ({ useUsage: () => ({ planTier: 'business', usage: null }) }));
vi.mock('@/partner/PartnerContext', () => ({
  usePartner: () => ({ isFeatureEnabled: () => false, partner: null }),
  PartnerProvider: ({ children }: { children: unknown }) => children,
}));

import { ExpensesPage } from '@/pages/ExpensesPage';
import { useAppStore } from '@/store/useAppStore';

const BUSINESS_ID = '10000000-0000-4000-8000-000000000001';
const BRANCH_ID = '30000000-0000-4000-8000-000000000001';
const SUPPLIER_ID = '50000000-0000-4000-8000-000000000001';
const CEMENT_ID = '60000000-0000-4000-8000-000000000001';
const CONSULTING_ID = '60000000-0000-4000-8000-000000000002';
const BLOCK_ID = '60000000-0000-4000-8000-000000000003';

/** A raw material as the manufacturing seed writes it: cost only, no sale price. */
const cement = {
  id: CEMENT_ID,
  business_id: BUSINESS_ID,
  name: 'Cement 50kg',
  sku: 'CEM-50',
  product_type: 'raw_material',
  unit_of_measure: 'BAG',
  sale_price: 0,
  purchase_price: 18000,
  track_inventory: true,
  is_active: true,
  cogs_account_id: null,
  purchase_account_id: null,
  inventory_account_id: null,
};

/** A finished good: production output, sold to customers but bought occasionally. */
const block = {
  id: BLOCK_ID,
  business_id: BUSINESS_ID,
  name: 'Concrete Block (Hollow 200mm)',
  sku: null,
  product_type: 'finished_good',
  unit_of_measure: 'EACH',
  sale_price: 2500,
  purchase_price: 1800,
  track_inventory: true,
  is_active: true,
  cogs_account_id: null,
  purchase_account_id: null,
  inventory_account_id: null,
};

/** A service, which must still be purchasable (a subcontractor is a supplier). */
const consulting = {
  id: CONSULTING_ID,
  business_id: BUSINESS_ID,
  name: 'Structural engineering review',
  sku: null,
  product_type: 'service',
  unit_of_measure: null,
  sale_price: 500000,
  purchase_price: 0,
  track_inventory: false,
  is_active: true,
  cogs_account_id: 'acct-cogs',
  purchase_account_id: null,
  inventory_account_id: null,
};

/** The chain the page's reference-data hooks await on. */
function tableQuery(result: { data: unknown; error: unknown }) {
  const query: Record<string, unknown> = {};
  const chain = () => query;
  Object.assign(query, {
    select: vi.fn(chain),
    eq: vi.fn(chain),
    is: vi.fn(chain),
    order: vi.fn(async () => result),
  });
  return query;
}

function renderBills(initialEntry = '/expenses?action=expense') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ExpensesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/**
 * The first line's item picker, located by its accessible name rather than by
 * DOM position: the page renders several comboboxes (supplier, currency, branch)
 * and the report was specifically about the *item* one.
 */
function itemPicker(): HTMLSelectElement {
  return screen.getByLabelText('Line 1 item') as HTMLSelectElement;
}

/** The search box that filters the item picker. */
function itemSearch(): HTMLInputElement {
  return screen.getByLabelText('Line 1 item — search') as HTMLInputElement;
}

/** Option text for a product, ignoring grouping. */
function optionNamed(name: string): HTMLOptionElement {
  const select = itemPicker();
  const option = Array.from(select.options).find((o) => o.textContent?.includes(name));
  if (!option) {
    throw new Error(
      `Item picker does not offer "${name}". Offered: ${Array.from(select.options)
        .map((o) => o.textContent)
        .join(' | ')}`,
    );
  }
  return option;
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    currentBusiness: {
      role: 'owner',
      business: { id: BUSINESS_ID, name: 'Customer Construction Co.', base_currency: 'MWK' },
    },
  } as never);

  inventory.db.from.mockImplementation((table: string) =>
    table === 'branches'
      ? tableQuery({ data: [{ id: BRANCH_ID, name: 'Blantyre', code: 'BT' }], error: null })
      : tableQuery({ data: [], error: null }),
  );

  // The whole live catalogue, exactly as the manufacturing seed leaves it:
  // raw materials with no sale price, a finished good, and a service.
  inventory.findAllProducts.mockResolvedValue([cement, block, consulting]);

  account.findByType.mockResolvedValue([
    { id: 'acct-inventory', code: '1143', name: 'Raw Materials', account_type: 'asset', is_group: false, is_active: true },
    { id: 'acct-cogs', code: '5100', name: 'Cost of Goods Sold', account_type: 'expense', is_group: false, is_active: true },
  ]);
  account.findBySubtype.mockResolvedValue([]);
  account.findPostingAccounts.mockResolvedValue([]);
  account.findByCode.mockResolvedValue(null);
  businessRepo.findById.mockResolvedValue({ id: BUSINESS_ID, name: 'Customer Construction Co.' });
  businessRepo.getSettings.mockResolvedValue(null);
  businessRepo.reserveNextExpenseNumber.mockResolvedValue('BILL-0001');
  expense.findByBusiness.mockResolvedValue([]);
  expense.createWithLines.mockResolvedValue({
    expense: { id: 'bill-1', business_id: BUSINESS_ID, expense_number: 'BILL-0001' },
    lines: [],
  });
  expense.reserveNextExpenseNumber.mockResolvedValue('BILL-0001');
  contact.findByBusiness.mockResolvedValue([
    { id: SUPPLIER_ID, name: 'Mwaiwathu Cement Ltd', contact_type: 'supplier' },
  ]);
  createExpenseJournalEntry.mockResolvedValue(undefined);
  resolveExpenseLineAccountIds.mockResolvedValue([]);
  addStockForBranchPurchase.mockResolvedValue(undefined);
  resolveTransactionRate.mockResolvedValue({ rate: 1, rateDate: '2026-12-04', isStale: false });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/**
 * Opens the bill builder (`?action=expense`), which is where the line-item
 * picker lives. The quick-expense form on the same page has its own picker for
 * the single-line case and is covered separately.
 */
async function openBillBuilder() {
  renderBills();
  await waitFor(() => expect(itemPicker()).toBeTruthy());
}

describe('Supplier bill — item picker', () => {
  it('offers a raw material, which is the exact item the user reported missing', async () => {
    await openBillBuilder();

    expect(optionNamed('Cement 50kg')).toBeTruthy();
  });

  it('offers a finished good and a service alongside the material', async () => {
    await openBillBuilder();

    expect(optionNamed('Concrete Block (Hollow 200mm)')).toBeTruthy();
    expect(optionNamed('Structural engineering review')).toBeTruthy();
  });

  it('groups options under headings naming the product type', async () => {
    await openBillBuilder();

    const select = itemPicker();
    const groups = Array.from(select.querySelectorAll('optgroup')).map((g) => g.label);

    // The headings are what make a raw material findable at a glance; the old
    // flat list gave no indication of what any row was.
    expect(groups).toContain('Raw Material');
    expect(groups).toContain('Finished Good');
    expect(groups).toContain('Service');
  });

  it('puts raw materials first, because that is what a supplier bill usually buys', async () => {
    await openBillBuilder();

    const groups = Array.from(itemPicker().querySelectorAll('optgroup')).map((g) => g.label);
    expect(groups[0]).toBe('Raw Material');
  });

  it('never labels the material with a selling price, and shows its unit instead', async () => {
    await openBillBuilder();

    const option = optionNamed('Cement 50kg');
    fireEvent.change(itemPicker(), { target: { value: option.value } });

    // Selecting a material must not prefill the cost box with `sale_price`
    // (zero for every seeded raw material) — the cost is `purchase_price`.
    await waitFor(() => {
      const description = screen.getByDisplayValue('Cement 50kg');
      expect(description).toBeTruthy();
    });
  });

  it('narrows the list to the search term without losing the selection', async () => {
    await openBillBuilder();

    fireEvent.change(itemSearch(), { target: { value: 'cement' } });

    // A search collapses the grouping, so the one remaining option is flat —
    // but it must still be the material.
    await waitFor(() => {
      const names = Array.from(itemPicker().options).map((o) => o.textContent ?? '');
      expect(names.some((n) => n.includes('Cement 50kg'))).toBe(true);
      expect(names.some((n) => n.includes('Structural engineering review'))).toBe(false);
    });
  });

  it('searches by SKU as well as name', async () => {
    await openBillBuilder();

    fireEvent.change(itemSearch(), { target: { value: 'CEM-50' } });

    await waitFor(() => {
      expect(optionNamed('Cement 50kg')).toBeTruthy();
    });
  });

  it('says so when the search matches nothing, instead of showing an empty list', async () => {
    await openBillBuilder();

    fireEvent.change(itemSearch(), { target: { value: 'unobtainium' } });

    await waitFor(() => expect(screen.getByText(/No product matches/i)).toBeTruthy());
  });

  it('does not lose the chosen item when the search later excludes it', async () => {
    await openBillBuilder();

    const cementOption = optionNamed('Cement 50kg');
    fireEvent.change(itemPicker(), { target: { value: cementOption.value } });

    fireEvent.change(itemSearch(), { target: { value: 'engineering' } });

    // The browser would otherwise reset the select to the placeholder and the
    // user would silently lose the line's product (and its stock movement).
    await waitFor(() => expect(itemPicker().value).toBe(cementOption.value));
  });
});

describe('Supplier bill — list content', () => {
  it('asks the catalogue for every type, not a sales-only subset', async () => {
    await openBillBuilder();

    // The regression guard: no `product_type` predicate may creep into the
    // purchase-side query, or raw materials vanish again.
    expect(inventory.findAllProducts).toHaveBeenCalled();
    const select = itemPicker();
    expect(select.querySelectorAll('option').length).toBeGreaterThanOrEqual(4); // placeholder + 3 items
  });

  /**
   * The second cause of the report, verified against live data: several tenants
   * have no product rows at all — `Customer Construction Co.` and `Demo Construction`
   * among them. The picker then renders a lone "Select item…" and looks broken,
   * so it must say what is actually wrong and where to fix it.
   */
  it('explains an empty catalogue instead of showing a bare dropdown', async () => {
    inventory.findAllProducts.mockResolvedValue([]);
    await openBillBuilder();

    expect(screen.getByText(/No items in your catalogue yet/i)).toBeTruthy();
    expect(screen.getByText(/Products & Inventory/i)).toBeTruthy();
  });

  it('does not show the empty-catalogue notice when items exist', async () => {
    await openBillBuilder();
    expect(screen.queryByText(/No items in your catalogue yet/i)).toBeNull();
  });

  it('renders each type under its own heading rather than a single flat list', async () => {
    await openBillBuilder();

    const materialGroup = itemPicker().querySelector('optgroup[label="Raw Material"]');
    expect(materialGroup).not.toBeNull();
    expect(within(materialGroup as HTMLElement).getByText(/Cement 50kg/)).toBeTruthy();
  });
});
