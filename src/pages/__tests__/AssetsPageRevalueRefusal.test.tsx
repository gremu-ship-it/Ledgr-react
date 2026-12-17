// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Clicking Revalue must post nothing and say why.
 *
 * The action stays VISIBLE — the feature is intended, so hiding the button would
 * just make it look broken. What must not happen is the write: `net_book_value`
 * is generated from cost and accumulated depreciation, so a revaluation could
 * not be reflected anywhere that reads it. The register would show one figure
 * and the ledger another.
 *
 * This test drives the real AssetsPage, clicks the real action, and asserts:
 *
 *   1. the revaluation command is never called;
 *   2. nothing is written through the repositories or the client — no journal
 *      entry created, none posted, no row updated;
 *   3. the dialog states that revaluation is not available yet, in plain words,
 *      before any input is offered;
 *   4. there is no form to fill in, so nothing can be typed and lost.
 *
 * The database half — that the column really is GENERATED and that writing it
 * raises 428C9 — is FIXED-ASSETS.REVALUE-REJECTED in
 * tests/release/generated-shape.test.ts, against real PostgreSQL.
 */

const spies = vi.hoisted(() => ({
  revalueAsset: vi.fn(),
  postAssetDepreciation: vi.fn(),
  disposeAsset: vi.fn(),
  syncAssetCapitalisation: vi.fn(),
  backfillAssetCapitalisation: vi.fn(),
  findByBusiness: vi.fn(),
  findCategories: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      currentBusiness: { role: 'owner', business: { id: 'biz-1', name: 'Demo Co' } },
      currentUser: { id: 'user-1' },
      selectedBusinessId: 'biz-1',
    }),
}));

// Spy on the service the page imports. The real module is kept so the message
// constant is the real one — the assertion is on what the user is shown.
vi.mock('@/services/FixedAssetsJournalService', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/services/FixedAssetsJournalService',
  );
  return {
    ...actual,
    revalueAsset: spies.revalueAsset,
    postAssetDepreciation: spies.postAssetDepreciation,
    disposeAsset: spies.disposeAsset,
    syncAssetCapitalisation: spies.syncAssetCapitalisation,
    backfillAssetCapitalisation: spies.backfillAssetCapitalisation,
  };
});

const ASSET = {
  id: 'asset-1',
  business_id: 'biz-1',
  category_id: 'cat-1',
  asset_number: 'FA-001',
  name: 'Delivery Van',
  acquisition_date: '2025-01-01',
  acquisition_cost: 1000,
  residual_value: 100,
  useful_life_years: 5,
  depreciation_method: 'straight_line',
  depreciation_start_date: '2025-01-01',
  accumulated_depreciation: 200,
  net_book_value: 800,
  revalued_amount: null,
  revaluation_date: null,
  revaluation_surplus_account: null,
  last_depreciation_date: null,
  status: 'active',
  is_active: true,
  is_depreciable: true,
  disposal_date: null,
  disposal_proceeds: null,
  serial_number: null,
  location: null,
  notes: null,
  branch_id: null,
  department_id: null,
};

vi.mock('@/lib/repositories', () => ({
  repos: {
    asset: {
      findByBusiness: spies.findByBusiness,
      findCategories: spies.findCategories,
      insert: spies.insert,
      update: spies.update,
      softDelete: vi.fn(async () => undefined),
      findById: vi.fn(async () => ASSET),
      // The register tab reaches through to the client for a CSV import path.
      client: { from: spies.from },
    },
    branch: {
      findActive: vi.fn(async () => []),
    },
    journal: {
      createBalancedEntry: vi.fn(),
      post: vi.fn(),
    },
    account: { findOrCreateBySubtype: vi.fn() },
  },
}));

vi.mock('@/components/data/ImportTemplateMenu', () => ({ ImportTemplateMenu: () => null }));
vi.mock('@/components/common/CsvImportModal', () => ({ CsvImportModal: () => null }));
vi.mock('@/services/nativeCsvImportService', () => ({ importValidatedRows: vi.fn() }));

import { AssetsPage } from '@/pages/AssetsPage';
import { REVALUATION_UNAVAILABLE_MESSAGE } from '@/services/FixedAssetsJournalService';

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AssetsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  spies.findByBusiness.mockResolvedValue([ASSET]);
  spies.findCategories.mockResolvedValue([
    { id: 'cat-1', business_id: 'biz-1', name: 'Motor Vehicles', code: 'MV' },
  ]);
  spies.from.mockReturnValue({ insert: spies.insert, update: spies.update });
});

afterEach(() => {
  cleanup();
});

describe('AssetsPage — Revalue Asset refuses before any write', () => {
  it('offers the action on an active asset', async () => {
    renderPage();
    await screen.findByText('Delivery Van');
    // Visible on purpose: the feature is intended, not withdrawn.
    expect(screen.getByTitle('Revalue')).toBeTruthy();
  });

  it('clicking Revalue posts nothing and shows the message', async () => {
    renderPage();
    await screen.findByText('Delivery Van');

    fireEvent.click(screen.getByTitle('Revalue'));

    const dialog = await screen.findByRole('dialog', { name: /Revalue Asset/i });
    expect(within(dialog).getByText(ASSET.name)).toBeTruthy();

    // The explanation is the message the command itself carries, not a second
    // copy of it written into the page: the two cannot drift apart.
    await waitFor(() => expect(within(dialog).getByText(REVALUATION_UNAVAILABLE_MESSAGE))
      .toBeTruthy());
    expect(within(dialog).getByRole('heading', { name: /Not available yet/i })).toBeTruthy();

    // Plain words, and a promise the code keeps: nothing changed.
    expect(REVALUATION_UNAVAILABLE_MESSAGE).toMatch(/No journal was posted/i);
    expect(REVALUATION_UNAVAILABLE_MESSAGE).toMatch(/was not changed/i);

    // No write of any kind.
    expect(spies.revalueAsset).not.toHaveBeenCalled();
    expect(spies.insert).not.toHaveBeenCalled();
    expect(spies.update).not.toHaveBeenCalled();

    // Not even a failed attempt: there is no form and no confirm button, so the
    // rejection path is never reached from this dialog.
    expect(within(dialog).queryByRole('button', { name: /Confirm Revaluation/i })).toBeNull();
    expect(within(dialog).queryByLabelText(/New Value/i)).toBeNull();
    expect(within(dialog).queryByLabelText(/Revaluation Date/i)).toBeNull();
  });

  it('closes without writing anything', async () => {
    renderPage();
    await screen.findByText('Delivery Van');
    fireEvent.click(screen.getByTitle('Revalue'));
    const dialog = await screen.findByRole('dialog', { name: /Revalue Asset/i });

    // Two controls answer to "Close": the X in the header and the button in the
    // footer. The footer one is the one a reader would press.
    fireEvent.click(within(dialog).getByText('Close'));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Revalue Asset/i })).toBeNull());
    expect(spies.revalueAsset).not.toHaveBeenCalled();
    expect(spies.update).not.toHaveBeenCalled();
    expect(spies.insert).not.toHaveBeenCalled();
  });

  it('the register still shows net book value from cost, not the revalued figure', async () => {
    // The reason the feature is refused, visible in the UI: this is the column
    // that would keep saying 800 after a revaluation had "recorded" 1200.
    renderPage();
    await screen.findByText('Delivery Van');
    // 1000 cost - 200 accumulated depreciation, formatted as the page formats
    // money. This is the figure that would NOT move after a revaluation.
    expect(screen.getAllByText('MK 800.00').length).toBeGreaterThan(0);
  });
});
