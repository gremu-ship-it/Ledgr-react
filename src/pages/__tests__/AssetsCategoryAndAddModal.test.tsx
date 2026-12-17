// @vitest-environment jsdom
/**
 * Real rendered `AssetsPage` + `AssetModal` UI tests (jsdom, mocked repositories)
 * plus pure `resolveBranchScope` unit checks for PR A:
 *   - category query loading, error (+ retry, no raw DB diagnostics), and empty states
 *   - role-gated write controls & zero-category setup CTA
 *   - missing-GL error message precedence (depreciable & non-depreciable)
 *   - manual Add Asset & Edit Asset branch handling, `created_by`, and raw DB error redaction
 *   - branch-scoped role locking, unassigned/inactive blocking, and branch loading/error/0-branch states
 *
 * Note: Repository calls are mocked here; this suite proves UI/state behavior,
 * not PostgreSQL RLS or persistence (see `tests/release/fixed-assets-provisioning.test.ts`).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '@/dal/types/database';
import {
  ASSIGNED_BRANCH_ROLES,
  ORG_WIDE_BRANCH_ROLES,
  resolveBranchScope,
} from '@/lib/branch/branchScope';

const storeState = vi.hoisted(() => ({
  currentBusiness: {
    role: 'accountant',
    branch_id: null as string | null | undefined,
    business: {
      id: 'biz-1',
      name: 'Synthetic Test Co',
      currency: 'MWK',
    },
  },
  currentUser: {
    id: 'user-1',
    email: 'tester@synth.local',
  },
}));

const spies = vi.hoisted(() => ({
  findByBusiness: vi.fn(),
  findCategories: vi.fn(),
  findActiveBranches: vi.fn(),
  findAccountsByType: vi.fn(),
  findAccountsByBusiness: vi.fn(),
  insertAsset: vi.fn(),
  updateAsset: vi.fn(),
  syncAssetCapitalisation: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock('@/components/data/ImportTemplateMenu', () => ({
  ImportTemplateMenu: () => <div data-testid="import-template-menu" />,
}));

vi.mock('@/components/common/CsvImportModal', () => ({
  CsvImportModal: () => null,
}));

vi.mock('@/services/nativeCsvImportService', () => ({
  importValidatedRows: vi.fn(),
}));

vi.mock('@/services/FixedAssetsJournalService', async () => {
  const actual = await vi.importActual<typeof import('@/services/FixedAssetsJournalService')>(
    '@/services/FixedAssetsJournalService',
  );
  return {
    ...actual,
    postAssetDepreciation: vi.fn(),
    disposeAsset: vi.fn(),
    backfillAssetCapitalisation: vi.fn(),
    syncAssetCapitalisation: spies.syncAssetCapitalisation,
  };
});

vi.mock('@/lib/repositories', () => ({
  repos: {
    asset: {
      findByBusiness: spies.findByBusiness,
      findCategories: spies.findCategories,
      softDelete: vi.fn(),
      deactivateCategory: vi.fn(),
      createCategory: vi.fn(),
      updateCategory: vi.fn(),
      client: {
        from: (table: string) => {
          if (table !== 'fixed_assets') {
            throw new Error(`Unexpected table: ${table}`);
          }
          return {
            insert: (payload: unknown) => ({
              select: () => ({
                single: () => spies.insertAsset(payload),
              }),
            }),
            update: (payload: unknown) => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  single: () => spies.updateAsset(id, payload),
                }),
              }),
            }),
          };
        },
      },
    },
    branch: {
      findActive: spies.findActiveBranches,
    },
    account: {
      findByType: spies.findAccountsByType,
      findByBusiness: spies.findAccountsByBusiness,
    },
  },
}));

import { AssetModal, AssetsPage } from '@/pages/AssetsPage';

const BRANCH_A = {
  id: 'br-a',
  business_id: 'biz-1',
  name: 'Head Office',
  code: 'HQ',
  is_active: true,
} as Row<'branches'>;

const BRANCH_B = {
  id: 'br-b',
  business_id: 'biz-1',
  name: 'Lilongwe Branch',
  code: 'LLW',
  is_active: true,
} as Row<'branches'>;

const LINKED_COMPUTER_CAT = {
  id: 'cat-comp',
  business_id: 'biz-1',
  name: 'Computer Equipment',
  is_depreciable: true,
  is_active: true,
  depreciation_method: 'straight_line',
  useful_life_years: 3,
  residual_percent: 0,
  mra_depreciation_rate: 33.33,
  asset_account_id: 'acct-1516',
  accumulated_dep_account_id: 'acct-1525',
  dep_expense_account_id: 'acct-6805',
} as Row<'asset_categories'>;

const UNLINKED_VEHICLE_CAT = {
  id: 'cat-veh',
  business_id: 'biz-1',
  name: 'Vehicles',
  is_depreciable: true,
  is_active: true,
  depreciation_method: 'reducing_balance',
  useful_life_years: null,
  residual_percent: 0,
  mra_depreciation_rate: 25,
  asset_account_id: 'acct-1513',
  accumulated_dep_account_id: null,
  dep_expense_account_id: null,
} as Row<'asset_categories'>;

const UNLINKED_LAND_CAT = {
  id: 'cat-land',
  business_id: 'biz-1',
  name: 'Land',
  is_depreciable: false,
  is_active: true,
  depreciation_method: 'straight_line',
  useful_life_years: null,
  residual_percent: 0,
  mra_depreciation_rate: 0,
  asset_account_id: null,
  accumulated_dep_account_id: null,
  dep_expense_account_id: null,
} as Row<'asset_categories'>;

const FUNDING_ACCOUNTS = [
  { id: 'acct-1010', code: '1010', name: 'Main Bank', account_type: 'asset', is_group: false },
];

const EXISTING_ASSET = {
  id: 'asset-1',
  business_id: 'biz-1',
  category_id: 'cat-comp',
  branch_id: 'br-a',
  asset_number: 'FA-010',
  name: 'Workstation',
  acquisition_date: '2026-07-01',
  acquisition_cost: 500000,
  residual_value: 0,
  useful_life_years: 3,
  depreciation_method: 'straight_line',
  depreciation_start_date: '2026-07-01',
  accumulated_depreciation: 0,
  net_book_value: 500000,
  status: 'active',
  is_active: true,
  is_depreciable: true,
} as Row<'fixed_assets'>;

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  storeState.currentBusiness = {
    role: 'accountant',
    branch_id: null,
    business: { id: 'biz-1', name: 'Synthetic Test Co', currency: 'MWK' },
  };
  storeState.currentUser = { id: 'user-1', email: 'tester@synth.local' };

  spies.findByBusiness.mockResolvedValue([]);
  spies.findCategories.mockResolvedValue([LINKED_COMPUTER_CAT]);
  spies.findActiveBranches.mockResolvedValue([BRANCH_A, BRANCH_B]);
  spies.findAccountsByType.mockResolvedValue([]);
  spies.findAccountsByBusiness.mockResolvedValue(FUNDING_ACCOUNTS);
  spies.syncAssetCapitalisation.mockResolvedValue(undefined);
  spies.insertAsset.mockImplementation(async (payload: Record<string, unknown>) => ({
    data: { id: 'asset-new', ...payload },
    error: null,
  }));
  spies.updateAsset.mockImplementation(async (id: string, payload: Record<string, unknown>) => ({
    data: { id, ...payload },
    error: null,
  }));
});

afterEach(() => {
  cleanup();
});

describe('resolveBranchScope (DEC-03 mirror)', () => {
  it.each([...ORG_WIDE_BRANCH_ROLES])('treats org-wide role %s as unbound even if branch_id is set', (role) => {
    expect(resolveBranchScope(role, null)).toEqual({
      isBranchBound: false,
      lockedBranchId: null,
      missingRequiredAssignment: false,
    });
    expect(resolveBranchScope(role, 'br-a')).toEqual({
      isBranchBound: false,
      lockedBranchId: null,
      missingRequiredAssignment: false,
    });
  });

  it.each([...ASSIGNED_BRANCH_ROLES])('binds assigned-branch role %s and fails closed when unassigned', (role) => {
    expect(resolveBranchScope(role, 'br-a')).toEqual({
      isBranchBound: true,
      lockedBranchId: 'br-a',
      missingRequiredAssignment: false,
    });
    expect(resolveBranchScope(role, null)).toEqual({
      isBranchBound: true,
      lockedBranchId: null,
      missingRequiredAssignment: true,
    });
  });

  it('allows unlisted roles org-wide when branch_id is null, and binds when branch_id is set', () => {
    expect(resolveBranchScope('asset_manager', null)).toEqual({
      isBranchBound: false,
      lockedBranchId: null,
      missingRequiredAssignment: false,
    });
    expect(resolveBranchScope('asset_manager', 'br-b')).toEqual({
      isBranchBound: true,
      lockedBranchId: 'br-b',
      missingRequiredAssignment: false,
    });
  });
});

describe('AssetsPage & AssetModal — category states, permissions, missing-GL, and branch handling', () => {
  it('shows a loading state instead of an empty dropdown while categories are fetching', async () => {
    let resolveCats!: (value: Row<'asset_categories'>[]) => void;
    spies.findCategories.mockReturnValue(new Promise((res) => { resolveCats = res; }));

    renderWithQuery(<AssetsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /add asset/i }))[0]);

    expect(screen.getByText('Loading categories…')).not.toBeNull();
    expect(screen.queryByLabelText(/category/i)).toBeNull();
    expect(screen.queryByText(/no asset categories/i)).toBeNull();

    const submitButtons = screen.getAllByRole('button', { name: /^add asset$/i });
    expect(submitButtons[submitButtons.length - 1]).toHaveProperty("disabled", true);

    resolveCats([LINKED_COMPUTER_CAT]);
    expect(await screen.findByLabelText(/category/i)).not.toBeNull();
  });

  it('shows an error alert with retry on category failure without leaking raw DB diagnostics', async () => {
    spies.findCategories
      .mockRejectedValueOnce(new Error('permission denied for table asset_categories (SQLSTATE 42501)'))
      .mockResolvedValueOnce([LINKED_COMPUTER_CAT]);

    renderWithQuery(<AssetsPage />);
    expect(await screen.findByText(/could not load asset categories/i)).not.toBeNull();
    expect(screen.queryByText(/SQLSTATE 42501/i)).toBeNull();
    expect(screen.queryByText(/permission denied for table/i)).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: /add asset/i })[0]);
    expect(screen.queryByRole('combobox', { name: /category/i })).toBeNull();

    const retryButtons = screen.getAllByRole('button', { name: /^retry$/i });
    fireEvent.click(retryButtons[retryButtons.length - 1]);

    expect(await screen.findByRole('combobox', { name: /category/i })).not.toBeNull();
  });

  it('shows error + retry inside CategoriesTab when loading fails', async () => {
    spies.findCategories.mockRejectedValue(new Error('raw db error xyz'));
    renderWithQuery(<AssetsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /^categories$/i }));

    expect(await screen.findByText(/could not load asset categories/i)).not.toBeNull();
    expect(screen.queryByText(/raw db error xyz/i)).toBeNull();
    expect(screen.getByRole('button', { name: /^retry$/i })).not.toBeNull();
  });

  it('explains zero categories and routes authorized users to Categories tab', async () => {
    spies.findCategories.mockResolvedValue([]);
    renderWithQuery(<AssetsPage />);

    fireEvent.click((await screen.findAllByRole('button', { name: /add asset/i }))[0]);
    expect(await screen.findByText(/no asset categories are configured/i)).not.toBeNull();
    expect(screen.queryByRole('combobox', { name: /category/i })).toBeNull();

    const cta = screen.getByRole('button', { name: /go to categories/i });
    fireEvent.click(cta);

    await waitFor(() => {
      expect(screen.queryByText('Add Fixed Asset')).toBeNull();
    });
    expect(await screen.findByText('No asset categories yet')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: /new category/i }).length).toBeGreaterThan(0);
  });

  it.each(['viewer', 'payroll_manager'])('hides write controls and setup CTAs for read-only role %s', async (role) => {
    storeState.currentBusiness.role = role;
    spies.findCategories.mockResolvedValue([]);
    spies.findByBusiness.mockResolvedValue([EXISTING_ASSET]);

    renderWithQuery(<AssetsPage />);
    expect(await screen.findByText('Workstation')).not.toBeNull();

    expect(screen.queryByRole('button', { name: /add asset/i })).toBeNull();
    expect(screen.queryByText('csvImport.uploadButton')).toBeNull();
    expect(screen.queryByText('Import CSV')).toBeNull();
    expect(screen.queryByRole('button', { name: /capitalise assets/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /run depreciation/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /edit workstation/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /delete workstation/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^categories$/i }));
    expect(await screen.findByText('No asset categories yet')).not.toBeNull();
    expect(screen.getByText(/ask an administrator or accountant/i)).not.toBeNull();
    expect(screen.queryByRole('button', { name: /new category/i })).toBeNull();
  });

  it('omits Go to Categories CTA inside AssetModal when canManageCategories is false', () => {
    renderWithQuery(
      <AssetModal
        businessId="biz-1"
        userId="user-1"
        categories={[]}
        categoriesLoading={false}
        categoriesError={null}
        onRetryCategories={vi.fn()}
        canManageCategories={false}
        onConfigureCategories={vi.fn()}
        branches={[BRANCH_A]}
        branchesLoading={false}
        branchesError={null}
        onRetryBranches={vi.fn()}
        role="viewer"
        membershipBranchId={null}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/ask an administrator or accountant/i)).not.toBeNull();
    expect(screen.queryByRole('button', { name: /go to categories/i })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /category/i })).toBeNull();
  });

  it('formats the missing-GL error message accurately for both depreciable and non-depreciable categories', async () => {
    spies.findCategories.mockResolvedValue([UNLINKED_VEHICLE_CAT, UNLINKED_LAND_CAT]);
    renderWithQuery(<AssetsPage />);

    fireEvent.click((await screen.findAllByRole('button', { name: /add asset/i }))[0]);
    fireEvent.change(screen.getByLabelText(/asset number/i), { target: { value: 'FA-100' } });
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: 'Delivery Truck' } });
    fireEvent.change(await screen.findByRole('combobox', { name: /category/i }), {
      target: { value: 'cat-veh' },
    });

    const submitButtons = screen.getAllByRole('button', { name: /^add asset$/i });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    expect(
      await screen.findByText(
        /Category "Vehicles" is missing:.*Set all three defaults in the Categories tab, or expand GL Account Overrides below\./,
      ),
    ).not.toBeNull();

    fireEvent.change(screen.getByRole('combobox', { name: /category/i }), {
      target: { value: 'cat-land' },
    });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    expect(
      await screen.findByText(
        /Category "Land" is missing:.*Set the asset cost account in the Categories tab, or expand GL Account Overrides below\./,
      ),
    ).not.toBeNull();
    expect(spies.insertAsset).not.toHaveBeenCalled();
  });

  it('persists category_id, selected branch_id, and created_by (without generated net_book_value), and shows/reopens branch on edit', async () => {
    spies.findByBusiness.mockResolvedValue([EXISTING_ASSET]);
    renderWithQuery(<AssetsPage />);

    // Expanded row displays the resolved branch name.
    fireEvent.click(await screen.findByRole('button', { name: /toggle details for workstation/i }));
    expect(await screen.findByText(/Head Office \(HQ\)/)).not.toBeNull();

    // Reopening edit preserves existing branch selection.
    fireEvent.click(screen.getByRole('button', { name: /edit workstation/i }));
    expect((await screen.findByRole('combobox', { name: /branch/i }) as HTMLSelectElement).value).toBe('br-a');
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

    // Add Asset flow submits chosen branch_id and created_by.
    fireEvent.click(screen.getByRole('button', { name: /add asset/i }));
    fireEvent.change(screen.getByLabelText(/asset number/i), { target: { value: 'FA-200' } });
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: 'Laptop' } });
    fireEvent.change(screen.getByRole('combobox', { name: /category/i }), { target: { value: 'cat-comp' } });
    fireEvent.change(screen.getByRole('combobox', { name: /branch/i }), { target: { value: 'br-b' } });
    fireEvent.change(screen.getByLabelText(/acquisition cost/i), { target: { value: '250000' } });
    fireEvent.change(await screen.findByLabelText(/paid from/i), { target: { value: 'acct-1010' } });

    const submitButtons = screen.getAllByRole('button', { name: /^add asset$/i });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    await waitFor(() => expect(spies.insertAsset).toHaveBeenCalledTimes(1));
    const payload = spies.insertAsset.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.category_id).toBe('cat-comp');
    expect(payload.branch_id).toBe('br-b');
    expect(payload.created_by).toBe('user-1');
    expect(payload).not.toHaveProperty('net_book_value');
    expect(payload).not.toHaveProperty('depreciable_amount');
    expect(spies.syncAssetCapitalisation).toHaveBeenCalledWith(
      'biz-1',
      expect.objectContaining({ branch_id: 'br-b' }),
      0,
      'acct-1010',
      'user-1',
    );
  });

  it('preserves an inactive existing branch on edit and allows org-wide null when zero active branches exist', async () => {
    spies.findActiveBranches.mockResolvedValue([]);
    renderWithQuery(
      <AssetModal
        existing={{ ...EXISTING_ASSET, branch_id: 'br-inactive' }}
        businessId="biz-1"
        userId="user-1"
        categories={[LINKED_COMPUTER_CAT]}
        categoriesLoading={false}
        categoriesError={null}
        onRetryCategories={vi.fn()}
        canManageCategories={true}
        branches={[]}
        branchesLoading={false}
        branchesError={null}
        onRetryBranches={vi.fn()}
        role="owner"
        membershipBranchId={null}
        onClose={vi.fn()}
      />,
    );
    expect((screen.getByRole('combobox', { name: /branch/i }) as HTMLSelectElement).value).toBe('br-inactive');
    expect(screen.getByText('Current branch (inactive)')).not.toBeNull();

    cleanup();
    renderWithQuery(
      <AssetModal
        businessId="biz-1"
        userId="user-1"
        categories={[LINKED_COMPUTER_CAT]}
        categoriesLoading={false}
        categoriesError={null}
        onRetryCategories={vi.fn()}
        canManageCategories={true}
        branches={[]}
        branchesLoading={false}
        branchesError={null}
        onRetryBranches={vi.fn()}
        role="owner"
        membershipBranchId={null}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/no active branches configured/i)).not.toBeNull();
    expect(screen.getByRole('button', { name: /^add asset$/i })).toHaveProperty("disabled", false);
  });

  it('redacts raw PostgreSQL errors on insert failure', async () => {
    spies.insertAsset.mockResolvedValueOnce({
      data: null,
      error: {
        code: '42501',
        message: 'new row violates row-level security policy for table "fixed_assets"',
      },
    });
    renderWithQuery(<AssetsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /add asset/i }))[0]);
    fireEvent.change(screen.getByLabelText(/asset number/i), { target: { value: 'FA-300' } });
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: 'Router' } });
    fireEvent.change(await screen.findByRole('combobox', { name: /category/i }), { target: { value: 'cat-comp' } });
    fireEvent.change(screen.getByLabelText(/acquisition cost/i), { target: { value: '10000' } });
    fireEvent.change(await screen.findByLabelText(/paid from/i), { target: { value: 'acct-1010' } });

    const submitButtons = screen.getAllByRole('button', { name: /^add asset$/i });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    expect(await screen.findByText(/you do not have permission to save a fixed asset/i)).not.toBeNull();
    expect(screen.queryByText(/row-level security policy/i)).toBeNull();
  });

  it('locks branch_manager to their assigned branch and blocks unassigned or inactive assignments', async () => {
    storeState.currentBusiness.role = 'branch_manager';
    storeState.currentBusiness.branch_id = 'br-a';

    renderWithQuery(<AssetsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /add asset/i }))[0]);

    const lockedInput = (await screen.findByLabelText(/branch/i)) as HTMLInputElement;
    expect(lockedInput.readOnly).toBe(true);
    expect(lockedInput.value).toBe('Head Office (HQ)');
    expect(screen.queryByRole('combobox', { name: /branch/i })).toBeNull();

    fireEvent.change(screen.getByLabelText(/asset number/i), { target: { value: 'FA-400' } });
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: 'Scanner' } });
    fireEvent.change(screen.getByRole('combobox', { name: /category/i }), { target: { value: 'cat-comp' } });
    fireEvent.change(screen.getByLabelText(/acquisition cost/i), { target: { value: '5000' } });
    fireEvent.change(await screen.findByLabelText(/paid from/i), { target: { value: 'acct-1010' } });

    const submitButtons = screen.getAllByRole('button', { name: /^add asset$/i });
    fireEvent.click(submitButtons[submitButtons.length - 1]);
    await waitFor(() => expect(spies.insertAsset).toHaveBeenCalledTimes(1));
    expect((spies.insertAsset.mock.calls[0][0] as Record<string, unknown>).branch_id).toBe('br-a');

    // Unassigned branch_manager fails closed.
    cleanup();
    renderWithQuery(
      <AssetModal
        businessId="biz-1"
        userId="user-1"
        categories={[LINKED_COMPUTER_CAT]}
        categoriesLoading={false}
        categoriesError={null}
        onRetryCategories={vi.fn()}
        canManageCategories={true}
        branches={[BRANCH_A]}
        branchesLoading={false}
        branchesError={null}
        onRetryBranches={vi.fn()}
        role="branch_manager"
        membershipBranchId={null}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/requires a branch assignment/i)).not.toBeNull();
    expect(screen.getByRole('button', { name: /^add asset$/i })).toHaveProperty("disabled", true);

    // Inactive assigned branch fails closed.
    cleanup();
    renderWithQuery(
      <AssetModal
        businessId="biz-1"
        userId="user-1"
        categories={[LINKED_COMPUTER_CAT]}
        categoriesLoading={false}
        categoriesError={null}
        onRetryCategories={vi.fn()}
        canManageCategories={true}
        branches={[BRANCH_A]}
        branchesLoading={false}
        branchesError={null}
        onRetryBranches={vi.fn()}
        role="branch_manager"
        membershipBranchId="br-inactive"
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/assigned branch is inactive or unavailable/i)).not.toBeNull();
    expect(screen.getByRole('button', { name: /^add asset$/i })).toHaveProperty("disabled", true);
  });

  it('disables Save and offers Retry when branches fail to load', () => {
    const retryBranches = vi.fn();
    renderWithQuery(
      <AssetModal
        businessId="biz-1"
        userId="user-1"
        categories={[LINKED_COMPUTER_CAT]}
        categoriesLoading={false}
        categoriesError={null}
        onRetryCategories={vi.fn()}
        canManageCategories={true}
        branches={[]}
        branchesLoading={false}
        branchesError="Could not load branches. Retry before saving an asset."
        onRetryBranches={retryBranches}
        role="accountant"
        membershipBranchId={null}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/could not load branches/i)).not.toBeNull();
    expect(screen.getByRole('button', { name: /^add asset$/i })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole('button', { name: /^retry$/i }));
    expect(retryBranches).toHaveBeenCalledTimes(1);
  });
});
