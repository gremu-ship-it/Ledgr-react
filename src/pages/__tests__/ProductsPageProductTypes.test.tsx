// @vitest-environment jsdom
/**
 * The Products page is the only place a user can create a catalogue item, so it
 * is where "direct materials never appear on a supplier bill" actually starts.
 *
 * Three defects are pinned here, all of them silent in production:
 *
 *   1. The type `<select>` offered only "Physical Product" and "Service". A
 *      `raw_material` row opened for editing therefore showed *trading good*,
 *      and saving rewrote it — the material was reclassified just by opening the
 *      modal to change its price.
 *   2. Inventory tracking was gated on `product_type === 'product'`, so the
 *      inventory and cost-of-sales account fields were hidden for raw materials
 *      and finished goods — the types that need them most.
 *   3. The list printed `{p.product_type}` raw and collapsed everything that was
 *      not a service into a blue "Product" pill, so a material and a finished
 *      good looked identical.
 *
 * Authorisation is not tested here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const inventory = vi.hoisted(() => ({
  client: { from: vi.fn() },
  findAllProducts: vi.fn(),
  findTrackableProducts: vi.fn(),
}));
const account = vi.hoisted(() => ({
  findByType: vi.fn(),
  findBySubtype: vi.fn(),
  findPostingAccounts: vi.fn(),
}));

/**
 * `@tanstack/react-query` is stubbed the way `inventoryPageHeaders.test.tsx`
 * stubs it: a real QueryClient in jsdom re-renders this page in a loop, and none
 * of these assertions are about query plumbing. `catalogue` is mutated per test.
 */
const catalogue: { products: unknown[]; error: Error | null } = { products: [], error: null };
const queryCapture = vi.hoisted(() => ({
  productQueryFn: undefined as (() => Promise<unknown>) | undefined,
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options?: { queryKey?: unknown[]; queryFn?: () => Promise<unknown> }) => {
    if (options?.queryKey?.[0] !== 'products') return { data: [], isLoading: false };
    queryCapture.productQueryFn = options.queryFn;
    if (catalogue.error) return { data: undefined, isLoading: false, error: catalogue.error };
    return { data: catalogue.products, isLoading: false, error: null };
  },
  useMutation: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false, isError: false }),
  useQueryClient: () => ({ invalidateQueries: () => {}, resetQueries: () => {} }),
  QueryClient: class {},
  QueryClientProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('@/lib/repositories', () => ({
  repos: { inventory, account, business: { findById: vi.fn() } },
}));
// useCapability intentionally NOT mocked: match inventoryPageHeaders.test.tsx
vi.mock('@/hooks/useUsage', () => ({ useUsage: () => ({ planTier: 'business', usage: null }) }));
vi.mock('@/partner/PartnerContext', () => ({
  usePartner: () => ({ isFeatureEnabled: () => false, partner: null }),
  PartnerProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const translations = (await import('@/i18n/locales/en.json')).default as unknown as Record<string, unknown>;
  const lookup = (key: string): unknown =>
    key.split('.').reduce<unknown>(
      (value, part) => (value as Record<string, unknown> | undefined)?.[part],
      translations,
    );
  const t = (key: string, opts?: Record<string, unknown>) => {
    const value = lookup(key);
    if (typeof value !== 'string') return key;
    if (!opts) return value;
    return value.replace(/\{\{(\w+)\}\}/g, (_m, name: string) =>
      opts[name] !== undefined ? String(opts[name]) : `{{${name}}}`);
  };
  return { ...actual, useTranslation: () => ({ t }) };
});

vi.mock('@/hooks/useInventoryPageLabels', () => ({
  useInventoryPageLabels: () => ({ title: 'Products & Inventory', subtitle: 'sub' }),
}));
vi.mock('@/components/data/ImportTemplateMenu', () => ({ ImportTemplateMenu: () => null }));
import { ProductsPage } from '@/pages/ProductsPage';
import { useAppStore } from '@/store/useAppStore';

const BUSINESS_ID = '10000000-0000-4000-8000-000000000001';
const CEMENT_ID = '60000000-0000-4000-8000-000000000001';
const BLOCK_ID = '60000000-0000-4000-8000-000000000002';

const cement = {
  id: CEMENT_ID,
  business_id: BUSINESS_ID,
  name: 'Cement 50kg',
  sku: 'CEM-50',
  description: null,
  product_type: 'raw_material',
  unit_of_measure: 'BAG',
  sale_price: 0,
  purchase_price: 18000,
  track_inventory: true,
  reorder_level: 10,
  is_active: true,
  inventory_account_id: null,
  cogs_account_id: null,
  income_account_id: null,
  purchase_account_id: null,
  barcode: null,
};

const block = {
  ...cement,
  id: BLOCK_ID,
  name: 'Concrete Block (Hollow 200mm)',
  sku: null,
  product_type: 'finished_good',
  unit_of_measure: 'EACH',
  purchase_price: 1800,
};

/** The chain ProductsPage's own catalogue query awaits on. */
function productsQuery(result: { data: unknown; error: unknown }) {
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

function renderProducts() {
  return render(
    <MemoryRouter initialEntries={['/products']}>
      <ProductsPage />
    </MemoryRouter>,
  );
}

/**
 * Opens the edit modal for the row showing `name`.
 *
 * The pencil button has no accessible name, so it is reached by position within
 * the row rather than by role — the mobile card uses a swipe action instead and
 * jsdom reports a desktop viewport, so the table row is the one rendered.
 */
function openForEditing(name: string) {
  const row = screen.getByText(name).closest('tr') as HTMLElement;
  const buttons = within(row).getAllByRole('button');
  fireEvent.click(buttons[0]);
}

/** The type selector inside the create/edit modal, located by its visible label. */
function typeSelect(): HTMLSelectElement {
  return screen.getByLabelText('Type') as HTMLSelectElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  queryCapture.productQueryFn = undefined;
  useAppStore.setState({
    currentBusiness: {
      role: 'owner',
      business: { id: BUSINESS_ID, name: 'Customer Construction Co.', base_currency: 'MWK' },
    },
  } as never);

  catalogue.products = [cement, block];
  catalogue.error = null;
  inventory.client.from.mockImplementation(() => productsQuery({ data: [], error: null }));
  inventory.findAllProducts.mockResolvedValue([cement, block]);
  inventory.findTrackableProducts.mockResolvedValue([cement, block]);
  account.findByType.mockResolvedValue([]);
  account.findBySubtype.mockResolvedValue([]);
  account.findPostingAccounts.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Products page — type vocabulary', () => {
  it('offers raw material and finished good as types, not just "Physical Product"', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');

    fireEvent.click(screen.getByRole('button', { name: /Add Item|Add Product/i }));

    const select = await waitFor(() => typeSelect());
    const values = Array.from(select.options).map((o) => o.value);

    // These two are what manufacturing and construction seed paths write, and
    // what the purchasing screens depend on.
    expect(values).toContain('raw_material');
    expect(values).toContain('finished_good');
    expect(values).toContain('trading_good');
  });

  it('does not offer the legacy "product" value to new items', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');
    fireEvent.click(screen.getByRole('button', { name: /Add Item|Add Product/i }));

    const values = Array.from((await waitFor(() => typeSelect())).options).map((o) => o.value);
    // Writing 'product' again would re-fragment the vocabulary.
    expect(values).not.toContain('product');
  });

  it('shows the stored type when editing a raw material instead of silently reclassifying it', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');

    openForEditing('Cement 50kg');

    const select = await waitFor(() => typeSelect());
    expect(select.value).toBe('raw_material');
    // And the option it resolved to must be present, otherwise the browser
    // silently falls back to the first option and the save rewrites the type.
    expect(Array.from(select.options).some((o) => o.value === 'raw_material')).toBe(true);
  });

  it('shows inventory tracking for a raw material, which is stock like any other', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');

    openForEditing('Cement 50kg');

    await waitFor(() => expect(typeSelect().value).toBe('raw_material'));
    // The account fields are the accounting half of "we buy materials": if they
    // are hidden, the purchase cannot capitalise into inventory.
    expect(screen.getByLabelText(/track inventory/i)).toBeTruthy();
  });
});

describe('Products page — list clarity', () => {
  it('queries only generic products; healthcare catalogue rows have their own management screen', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');
    const runQuery = queryCapture.productQueryFn;
    expect(runQuery).toBeTypeOf('function');
    await runQuery?.();

    const query = inventory.client.from.mock.results[inventory.client.from.mock.results.length - 1]?.value as {
      is: ReturnType<typeof vi.fn>;
    };
    expect(query.is).toHaveBeenCalledWith('healthcare_item_type', null);
  });

  it('labels a raw material as "Raw Material" rather than a generic "Product"', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');

    // Included twice (mobile card + table) is fine; the point is the label.
    expect(screen.getAllByText('Raw Material').length).toBeGreaterThan(0);
  });

  it('merges every "Trading Good" alias into a single chip', async () => {
    // Three rows whose column values all label "Trading Good". The filter bar
    // iterates PRODUCT_TYPE_FILTER_ORDER, not the label map, so the aliases
    // collapse into one chip with the combined count rather than one chip each.
    catalogue.products = [
      { ...cement, id: 'p-legacy', name: 'Briquettes', product_type: 'product' },
      { ...cement, id: 'p-goods', name: 'Firewood bundle', product_type: 'goods' },
      { ...cement, id: 'p-trading', name: 'Charcoal bag', product_type: 'trading_good' },
    ];

    renderProducts();
    await screen.findByText('Briquettes');

    const chips = screen
      .getAllByRole('button')
      .map((button) => button.textContent?.trim() ?? '')
      .filter((text) => text.startsWith('Trading Good'));

    expect(chips).toHaveLength(1);
    expect(chips[0]).toBe('Trading Good (3)');
  });

  it('labels a finished good distinctly from a raw material', async () => {
    renderProducts();
    await screen.findByText('Concrete Block (Hollow 200mm)');

    expect(screen.getAllByText('Finished Good').length).toBeGreaterThan(0);
  });

  it('offers a type filter so the catalogue can be narrowed to materials', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');

    const chip = screen.getByRole('button', { name: /^Raw Material \(\d+\)$/ });
    fireEvent.click(chip);

    // The finished good is filtered out; the material remains.
    await waitFor(() => {
      expect(screen.queryByText('Concrete Block (Hollow 200mm)')).toBeNull();
    });
    expect(screen.getAllByText('Cement 50kg').length).toBeGreaterThan(0);
  });

  it('warns when two items share a name, because a picker cannot tell them apart', async () => {
    catalogue.products = [
      cement,
      { ...cement, id: '60000000-0000-4000-8000-000000000009', sku: 'CEM-50B', sale_price: 21000 },
    ];

    renderProducts();
    await waitFor(() => expect(screen.getByText(/duplicated/i)).toBeTruthy());
  });

  it('exposes archived items behind a toggle instead of hiding them for ever', async () => {
    renderProducts();
    await screen.findByText('Cement 50kg');

    const toggle = screen.getByLabelText(/Show archived/i);
    expect(toggle).toBeTruthy();
    // Off by default: an archived item must not clutter a working catalogue.
    expect((toggle as HTMLInputElement).checked).toBe(false);
  });
});
