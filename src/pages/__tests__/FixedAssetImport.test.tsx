// @vitest-environment jsdom
/**
 * Phase B (PR B) — Real rendered UI tests for the unified, strictly atomic
 * fixed-asset CSV import contract across `/assets` (`AssetsPage`) and
 * `/import` / `/data-import` / `/onboarding/import` (`DataImportPage`).
 *
 * Uses the ACTUAL downloaded template (`downloadTemplate('fixed_assets')` Blob),
 * the REAL RFC 4180 parser (`parseFixedAssetCsv`), REAL validator
 * (`validateFixedAssetCsv`), REAL service (`submitFixedAssetImport`), and REAL
 * reopened `AssetRegisterTab` / `AssetModal`. Zero client data — 100% synthetic.
 *
 * PostgreSQL execution, RLS, generated columns, rollback on DB constraints, and
 * true multi-connection concurrent races are proved in
 * `tests/release/fixed-assets-import.test.ts` against disposable PostgreSQL 17.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '@/dal/types/database';
import {
  FIXED_ASSET_IMPORT_HEADERS,
  FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  parseFixedAssetCsv,
} from '@/lib/csv/fixedAssetImport';
import { importFixedAssets, validateRows, type ImportPreview } from '@/services/dataImportService';
import { importValidatedRows } from '@/services/nativeCsvImportService';
import { AssetsPage } from '../AssetsPage';
import { DataImportPage } from '../DataImportPage';

const storeState = vi.hoisted(() => ({
  currentBusiness: {
    role: 'accountant',
    branch_id: null as string | null | undefined,
    business: {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Synthetic Import Co',
      currency: 'MWK',
    },
  },
  currentUser: {
    id: '00000000-0000-4000-8000-000000000099',
    email: 'tester@synth.invalid',
  },
}));

const spies = vi.hoisted(() => ({
  findByBusiness: vi.fn(),
  findCategories: vi.fn(),
  findActiveBranches: vi.fn(),
  findAccountsByType: vi.fn(),
  findAccountsByBusiness: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock('@/lib/supabase', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabase')>('@/lib/supabase');
  return {
    ...actual,
    supabase: {
      rpc: spies.rpc,
      from: spies.from,
    },
  };
});

vi.mock('@/lib/repositories', () => ({
  repos: {
    asset: {
      client: { from: spies.from, rpc: spies.rpc },
      findByBusiness: spies.findByBusiness,
      findCategories: spies.findCategories,
      softDelete: vi.fn(),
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

vi.mock('@/services/FixedAssetsJournalService', async () => {
  const actual = await vi.importActual<typeof import('@/services/FixedAssetsJournalService')>(
    '@/services/FixedAssetsJournalService',
  );
  return {
    ...actual,
    postAssetDepreciation: vi.fn(),
    disposeAsset: vi.fn(),
    backfillAssetCapitalisation: vi.fn(),
    syncAssetCapitalisation: vi.fn(),
  };
});

const BIZ_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000099';

const ACCT = {
  land: 'acct-1511',
  bldg: 'acct-1512',
  mv: 'acct-1513',
  pm: 'acct-1514',
  furn: 'acct-1515',
  comp: 'acct-1516',
  soft: 'acct-1532',
  accBldg: 'acct-1521',
  accMv: 'acct-1522',
  accPm: 'acct-1523',
  accFurn: 'acct-1524',
  accComp: 'acct-1525',
  accSoft: 'acct-1533',
  expBldg: 'acct-6801',
  expMv: 'acct-6802',
  expPm: 'acct-6803',
  expFurn: 'acct-6804',
  expComp: 'acct-6805',
  expSoft: 'acct-6806',
};

const CATEGORIES = [
  {
    id: 'cat-bldg',
    business_id: BIZ_ID,
    name: 'Buildings',
    is_active: true,
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 40,
    residual_percent: 10,
    mra_depreciation_rate: 2.5,
    asset_account_id: ACCT.bldg,
    accumulated_dep_account_id: ACCT.accBldg,
    dep_expense_account_id: ACCT.expBldg,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-comp',
    business_id: BIZ_ID,
    name: 'Computer Equipment',
    is_active: true,
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 3,
    residual_percent: 0,
    mra_depreciation_rate: 33.33,
    asset_account_id: ACCT.comp,
    accumulated_dep_account_id: ACCT.accComp,
    dep_expense_account_id: ACCT.expComp,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-land',
    business_id: BIZ_ID,
    name: 'Land',
    is_active: true,
    is_depreciable: false,
    depreciation_method: 'straight_line',
    useful_life_years: null,
    residual_percent: 0,
    mra_depreciation_rate: 0,
    asset_account_id: ACCT.land,
    accumulated_dep_account_id: null,
    dep_expense_account_id: null,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-mv',
    business_id: BIZ_ID,
    name: 'Motor Vehicles',
    is_active: true,
    is_depreciable: true,
    depreciation_method: 'reducing_balance',
    useful_life_years: null,
    residual_percent: 0,
    mra_depreciation_rate: 25,
    asset_account_id: ACCT.mv,
    accumulated_dep_account_id: ACCT.accMv,
    dep_expense_account_id: ACCT.expMv,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-furn',
    business_id: BIZ_ID,
    name: 'Office Furniture',
    is_active: true,
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 10,
    residual_percent: 10,
    mra_depreciation_rate: 10,
    asset_account_id: ACCT.furn,
    accumulated_dep_account_id: ACCT.accFurn,
    dep_expense_account_id: ACCT.expFurn,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-pm',
    business_id: BIZ_ID,
    name: 'Plant & Machinery',
    is_active: true,
    is_depreciable: true,
    depreciation_method: 'reducing_balance',
    useful_life_years: null,
    residual_percent: 0,
    mra_depreciation_rate: 25,
    asset_account_id: ACCT.pm,
    accumulated_dep_account_id: ACCT.accPm,
    dep_expense_account_id: ACCT.expPm,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-soft',
    business_id: BIZ_ID,
    name: 'Software',
    is_active: true,
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 3,
    residual_percent: 0,
    mra_depreciation_rate: 33.33,
    asset_account_id: ACCT.soft,
    accumulated_dep_account_id: ACCT.accSoft,
    dep_expense_account_id: ACCT.expSoft,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-no-gl',
    business_id: BIZ_ID,
    name: 'Unlinked Equipment',
    is_active: true,
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 5,
    residual_percent: 0,
    mra_depreciation_rate: 20,
    asset_account_id: ACCT.comp,
    accumulated_dep_account_id: ACCT.accComp,
    dep_expense_account_id: null,
    created_at: '2026-01-01T00:00:00Z',
  },
] as unknown as Row<'asset_categories'>[];

const BRANCHES = [
  {
    id: 'br-hq',
    business_id: BIZ_ID,
    name: 'Head Office',
    code: 'HQ',
    is_active: true,
    deleted_at: null,
  },
  {
    id: 'br-llw',
    business_id: BIZ_ID,
    name: 'Lilongwe Branch',
    code: 'LLW',
    is_active: true,
    deleted_at: null,
  },
] as unknown as Row<'branches'>[];

const ACCOUNTS = Object.entries(ACCT).map(([key, id], idx) => ({
  id,
  business_id: BIZ_ID,
  code: String(1500 + idx),
  name: `Account ${key}`,
  account_type: id.includes('68') ? 'expense' : 'asset',
  account_subtype: id.includes('68') ? 'depreciation_amortisation' : 'fixed_asset',
  is_active: true,
  is_group: false,
  deleted_at: null,
})) as unknown as Row<'accounts'>[];

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

function renderWithQuery(ui: React.ReactElement) {
  return render(<QueryClientProvider client={makeQueryClient()}>{ui}</QueryClientProvider>);
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function buildRow(headers: string[], values: Record<string, string>): string {
  return headers.map((h) => csvCell(values[h] ?? '')).join(',');
}

/**
 * Clicks the REAL template download button inside the rendered UI and captures
 * the exact Blob + filename emitted by `downloadTemplate('fixed_assets')`.
 */
async function captureDownloadedTemplate(button: HTMLElement): Promise<{
  fileName: string;
  headerLine: string;
  headers: string[];
  rawText: string;
}> {
  let capturedBlob: Blob | null = null;
  let capturedFileName = '';
  const origCreate = URL.createObjectURL;
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    capturedBlob = obj as Blob;
    return 'blob:fixed-assets-template';
  };
  HTMLAnchorElement.prototype.click = function () {
    capturedFileName = this.download;
  };
  try {
    fireEvent.click(button);
  } finally {
    URL.createObjectURL = origCreate;
    HTMLAnchorElement.prototype.click = origClick;
  }
  expect(capturedBlob).not.toBeNull();
  const rawText = await capturedBlob!.text();
  const headerLine = rawText.split(/\r?\n/)[0];
  const parsed = parseFixedAssetCsv(headerLine);
  return { fileName: capturedFileName, headerLine, headers: parsed.headers, rawText };
}

function makeCsvFile(content: string, name = 'fixed_assets_template.csv'): File {
  const file = new File([content], name, { type: 'text/csv' });
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(content) });
  return file;
}

function uploadToModal(file: File, inputId = 'assets-page-fixed-asset-csv-file') {
  const input = document.getElementById(inputId) as HTMLInputElement | null;
  expect(input).not.toBeNull();
  fireEvent.change(input!, { target: { files: [file] } });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/');
  storeState.currentBusiness = {
    role: 'accountant',
    branch_id: null,
    business: { id: BIZ_ID, name: 'Synthetic Import Co', currency: 'MWK' },
  };
  storeState.currentUser = { id: USER_ID, email: 'tester@synth.invalid' };
  spies.findByBusiness.mockResolvedValue([]);
  spies.findCategories.mockResolvedValue(CATEGORIES);
  spies.findActiveBranches.mockResolvedValue(BRANCHES);
  spies.findAccountsByType.mockImplementation((_biz: string, type: string) =>
    Promise.resolve(ACCOUNTS.filter((a) => a.account_type === type)),
  );
  spies.findAccountsByBusiness.mockResolvedValue(ACCOUNTS);
  spies.rpc.mockResolvedValue({ data: { status: 'imported', inserted_count: 1, inserted_ids: ['a-1'], errors: [] }, error: null });
});

afterEach(cleanup);

describe('Unified fixed-asset CSV import (PR B)', () => {
  it('removes the inline raw .split(",") file input and opens the same atomic modal from both /assets buttons', async () => {
    const { container } = renderWithQuery(<AssetsPage />);
    await waitFor(() => expect(screen.getByText('No assets yet')).toBeTruthy());

    // Zero inline <input type="file"> on /assets while the modal is closed.
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(0);

    // Header "csvImport.uploadButton" opens the unified modal.
    fireEvent.click(screen.getByRole('button', { name: 'csvImport.uploadButton' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Import Fixed Assets from CSV')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close fixed asset CSV import' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Register toolbar "Import CSV" button opens the EXACT same modal.
    fireEvent.click(screen.getByRole('button', { name: 'Import CSV' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Import Fixed Assets from CSV')).toBeTruthy();
  });

  it('(1) round-trips 1 valid asset from the ACTUAL downloaded template through /assets modal and reopened AssetModal', async () => {
    let persistedAssets: Row<'fixed_assets'>[] = [];
    spies.findByBusiness.mockImplementation(() => Promise.resolve(persistedAssets));
    spies.rpc.mockImplementation(async (_fn: string, args: { p_rows: Array<Record<string, string>> }) => {
      const r = args.p_rows[0];
      persistedAssets = [
        {
          id: 'asset-synth-1',
          business_id: BIZ_ID,
          category_id: 'cat-comp',
          branch_id: 'br-hq',
          asset_number: r.asset_number,
          name: r.name,
          is_depreciable: true,
          status: 'active',
          acquisition_date: r.acquisition_date,
          acquisition_cost: 1250000.5,
          residual_value: 50000,
          accumulated_depreciation: 200000,
          net_book_value: 1050000.5,
          depreciation_method: 'straight_line',
          useful_life_years: 4,
          depreciation_start_date: r.acquisition_date,
          asset_account_id: ACCT.comp,
          accumulated_dep_account_id: ACCT.accComp,
          dep_expense_account_id: ACCT.expComp,
          location: r.location,
          serial_number: r.serial_number,
          is_active: true,
          created_by: USER_ID,
        } as unknown as Row<'fixed_assets'>,
      ];
      return {
        data: { status: 'imported', inserted_count: 1, inserted_ids: ['asset-synth-1'], errors: [] },
        error: null,
      };
    });

    renderWithQuery(<AssetsPage />);
    await waitFor(() => expect(screen.getByText('No assets yet')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'csvImport.uploadButton' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Download template/ })).toBeTruthy());

    const tpl = await captureDownloadedTemplate(within(dialog).getByRole('button', { name: /Download template/ }));
    expect(tpl.fileName).toBe('fixed_assets_template.csv');
    expect(tpl.headers).toEqual([...FIXED_ASSET_IMPORT_HEADERS]);
    expect(tpl.headers).toContain('branch');

    const csv = [
      tpl.headerLine,
      buildRow(tpl.headers, {
        asset_number: 'SYN-001',
        name: 'Synthetic Workstation',
        category: 'Computer Equipment',
        branch: 'Head Office',
        acquisition_date: '2025-04-15',
        acquisition_cost: '1,250,000.50',
        residual_value: '50,000.00',
        useful_life_years: '4',
        depreciation_method: 'straight_line',
        accumulated_depreciation: '200,000.00',
        location: 'Room 101',
        serial_number: 'SN-WS-101',
      }),
    ].join('\n');

    uploadToModal(makeCsvFile(csv));
    await waitFor(() => expect(within(dialog).getByText('1 valid')).toBeTruthy());
    expect(within(dialog).getByText('MWK 1,250,000.50')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Import 1 Asset' }));
    await waitFor(() =>
      expect(within(dialog).getByText(/Import successful — 1 fixed asset imported\./)).toBeTruthy(),
    );

    expect(spies.rpc).toHaveBeenCalledTimes(1);
    expect(spies.rpc.mock.calls[0][0]).toBe('import_fixed_assets_batch');
    expect(spies.rpc.mock.calls[0][1]).toMatchObject({
      p_business_id: BIZ_ID,
      p_rows: [
        {
          row_number: 2,
          asset_number: 'SYN-001',
          name: 'Synthetic Workstation',
          category: 'Computer Equipment',
          branch: 'Head Office',
          acquisition_date: '2025-04-15',
          acquisition_cost: '1,250,000.50',
          residual_value: '50,000.00',
          useful_life_years: '4',
          depreciation_method: 'straight_line',
          accumulated_depreciation: '200,000.00',
          location: 'Room 101',
          serial_number: 'SN-WS-101',
        },
      ],
    });
    expect(spies.from).not.toHaveBeenCalled();

    // Close modal -> register refreshes -> expand -> reopen Edit Asset modal
    fireEvent.click(within(dialog).getByRole('button', { name: 'View asset register' }));
    await waitFor(() => expect(screen.getByText('Synthetic Workstation')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Toggle details for Synthetic Workstation' }));
    expect(screen.getByText('Head Office (HQ)')).toBeTruthy();
    expect(screen.getByText('Room 101')).toBeTruthy();
    expect(screen.getByText('SN-WS-101')).toBeTruthy();
    expect(screen.getAllByText('2025-04-15')).toHaveLength(2);
    expect(screen.getByText('4 years')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Synthetic Workstation' }));
    await waitFor(() => expect(screen.getByDisplayValue('SYN-001')).toBeTruthy());
    expect(screen.getByDisplayValue('Synthetic Workstation')).toBeTruthy();
    expect(screen.getAllByDisplayValue('2025-04-15')).toHaveLength(2);
    expect(screen.getByDisplayValue('1250000.5')).toBeTruthy();
    expect(screen.getByDisplayValue('50000')).toBeTruthy();
    expect(screen.getByDisplayValue('4')).toBeTruthy();
    expect(screen.getByDisplayValue('Room 101')).toBeTruthy();
    expect(screen.getByDisplayValue('SN-WS-101')).toBeTruthy();
    expect(screen.getByText('All required GL accounts are linked.')).toBeTruthy();
    // GL overrides panel auto-opens because asset_account_id is populated; wait for AccountPicker options.
    await waitFor(() => {
      const selectedValues = Array.from(document.querySelectorAll('select')).map((s) => s.value);
      expect(selectedValues).toEqual(
        expect.arrayContaining(['cat-comp', 'br-hq', 'straight_line', ACCT.comp, ACCT.accComp, ACCT.expComp]),
      );
    });
  });

  it('(2) imports 21 valid synthetic assets via /import (DataImportPage) using the same template, preserving Land & reducing_balance & exact row numbers', async () => {
    spies.rpc.mockResolvedValue({
      data: {
        status: 'imported',
        inserted_count: 21,
        inserted_ids: Array.from({ length: 21 }, (_, i) => `id-${i + 1}`),
        errors: [],
      },
      error: null,
    });

    window.history.replaceState({}, '', '/import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    await waitFor(() => expect(screen.getByText('Strict all-or-nothing fixed-asset import')).toBeTruthy());

    const tpl = await captureDownloadedTemplate(screen.getByRole('button', { name: /Download template/ }));
    expect(tpl.headers).toEqual([...FIXED_ASSET_IMPORT_HEADERS]);

    const cycle = [
      'Buildings',
      'Plant & Machinery',
      'Motor Vehicles',
      'Office Furniture',
      'Computer Equipment',
      'Software',
    ];
    const lines = [tpl.headerLine];
    for (let i = 0; i < 21; i++) {
      const code = `SYN-${String(i + 1).padStart(3, '0')}`;
      if (i === 1) lines.push(''); // blank line at physical row 3
      if (i === 20) {
        lines.push(
          buildRow(tpl.headers, {
            asset_number: code,
            name: 'Synthetic Freehold Plot',
            category: 'Land',
            branch: 'HQ',
            acquisition_date: '2024-01-10',
            acquisition_cost: 'MWK 123,456,789,012.34',
            residual_value: '0',
            useful_life_years: '',
            depreciation_method: '',
            accumulated_depreciation: '0',
            location: 'Plot 99',
            serial_number: 'DEED-99',
          }),
        );
      } else {
        const cat = cycle[i % cycle.length];
        const isRb = cat === 'Motor Vehicles' || cat === 'Plant & Machinery';
        lines.push(
          buildRow(tpl.headers, {
            asset_number: code,
            name: `Synthetic Asset ${i + 1}`,
            category: cat,
            branch: i % 3 === 0 ? 'Head Office' : i % 3 === 1 ? 'LLW' : '',
            acquisition_date: '2025-02-01',
            acquisition_cost: i % 2 === 0 ? '2,500,000.00' : 'MK 750,000.25',
            residual_value: '100,000',
            useful_life_years: isRb ? '' : '',
            depreciation_method: '',
            accumulated_depreciation: '50,000',
            location: `Site ${i + 1}`,
            serial_number: `SER-${i + 1}`,
          }),
        );
      }
    }

    uploadToModal(makeCsvFile(`\uFEFF${lines.join('\r\n')}`), 'data-import-page-fixed-asset-csv-file');
    await waitFor(() => expect(screen.getByText('21 valid')).toBeTruthy());
    expect(screen.getByText('Non-depreciable')).toBeTruthy();
    expect(screen.getByText('Not depreciated')).toBeTruthy();
    expect(screen.getByText('MWK 123,456,789,012.34')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Import 21 Assets' }));
    await waitFor(() =>
      expect(screen.getByText(/Import successful — 21 fixed assets imported\./)).toBeTruthy(),
    );

    const sentRows = spies.rpc.mock.calls[0][1].p_rows as Array<{ row_number: number; asset_number: string }>;
    expect(sentRows).toHaveLength(21);
    expect(sentRows[0].row_number).toBe(2);
    // Physical line 3 was blank -> second record starts at physical row 4!
    expect(sentRows[1].row_number).toBe(4);
    expect(sentRows[20].row_number).toBe(23);
  });

  it('(3, 5, 6) blocks a mixed invalid batch with exact 1-based physical source-file row numbers and zero RPC calls', async () => {
    window.history.replaceState({}, '', '/onboarding/import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Download template/ })).toBeTruthy());

    const tpl = await captureDownloadedTemplate(screen.getByRole('button', { name: /Download template/ }));
    const h = tpl.headers;
    const csv = [
      tpl.headerLine, // row 1
      buildRow(h, { asset_number: 'SYN-001', name: 'Valid Row', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '1,000,000', useful_life_years: '3' }), // row 2
      '', // row 3 (blank)
      buildRow(h, { asset_number: 'SYN-004', name: 'Bad Comma', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '1,23' }), // row 4
      buildRow(h, { asset_number: 'SYN-005', name: 'Multi-line\nValid Name', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '500,000' }), // rows 5-6
      buildRow(h, { asset_number: 'SYN-007', name: 'Missing Date', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '', acquisition_cost: '500,000' }), // row 7
      buildRow(h, { asset_number: 'SYN-008', name: 'Bad Cat', category: 'Ghost Category', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '500,000' }), // row 8
      buildRow(h, { asset_number: 'SYN-009', name: 'Bad Branch', category: 'Computer Equipment', branch: 'Ghost Branch', acquisition_date: '2025-05-01', acquisition_cost: '500,000' }), // row 9
      buildRow(h, { asset_number: 'SYN-010', name: 'Bad Cal Date', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-02-30', acquisition_cost: '500,000' }), // row 10
      'SYN-011,Unquoted Cost,Computer Equipment,HQ,2025-05-01,1,250,000,0,3,straight_line,0,HQ,SN', // row 11 (14 cols)
      buildRow(h, { asset_number: ' syn-001 ', name: 'Dup Num', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '500,000' }), // row 12
      buildRow(h, { asset_number: 'SYN-013', name: 'Land With Dep', category: 'Land', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '5,000,000', accumulated_depreciation: '100', useful_life_years: '10', depreciation_method: 'reducing_balance' }), // row 13
      buildRow(h, { asset_number: 'SYN-014', name: 'Unlinked Cat', category: 'Unlinked Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '500,000' }), // row 14
      buildRow(h, { asset_number: 'SYN-015', name: 'USD Amount', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: 'USD 500' }), // row 15
    ].join('\n');

    uploadToModal(makeCsvFile(csv), 'data-import-page-fixed-asset-csv-file');
    await waitFor(() => expect(screen.getByText(/Import blocked — fix all/)).toBeTruthy());

    expect(screen.getByText('2 valid')).toBeTruthy();
    const importBtn = screen.getByRole('button', { name: 'Import 2 Assets' }) as HTMLButtonElement;
    expect(importBtn.disabled).toBe(true);

    // Errors tab opens automatically and displays exact source-file row numbers.
    const table = screen.getByRole('table');
    const getRowText = (rowLabel: string) =>
      within(table)
        .getAllByRole('row')
        .filter((tr) => within(tr).queryByText(rowLabel))
        .map((tr) => tr.textContent ?? '')
        .join(' | ');

    expect(getRowText('Row 4')).toContain('Invalid acquisition cost');
    expect(getRowText('Row 7')).toContain('Acquisition date is required');
    expect(getRowText('Row 8')).toContain('Category "Ghost Category" was not found or is inactive.');
    expect(getRowText('Row 9')).toContain('Branch "Ghost Branch" was not found or you do not have access to it.');
    expect(getRowText('Row 10')).toContain('valid calendar date');
    expect(getRowText('Row 11')).toContain('Too many columns');
    expect(getRowText('Row 12')).toContain('Duplicate asset number "syn-001" (first appears on row 2)');
    expect(getRowText('Row 13')).toContain('Accumulated depreciation must be 0');
    expect(getRowText('Row 13')).toContain('Useful life must be blank');
    expect(getRowText('Row 13')).toContain('cannot use a depreciation method');
    expect(getRowText('Row 14')).toContain('depreciation expense account');
    expect(getRowText('Row 15')).toContain('Invalid acquisition cost');

    fireEvent.click(importBtn);
    expect(spies.rpc).not.toHaveBeenCalled();
  });

  it('(4) prevents duplicate upload in preview, handles stale server rejection safely, and deduplicates rapid double-clicks', async () => {
    spies.findByBusiness.mockResolvedValue([
      {
        id: 'asset-exist-1',
        business_id: BIZ_ID,
        category_id: 'cat-comp',
        branch_id: 'br-hq',
        asset_number: 'SYN-EXIST',
        name: 'Existing Synthetic Asset',
        status: 'active',
        is_depreciable: true,
        is_active: true,
        acquisition_date: '2025-01-01',
        acquisition_cost: 100000,
        residual_value: 0,
        accumulated_depreciation: 0,
        net_book_value: 100000,
        depreciation_method: 'straight_line',
        useful_life_years: 3,
      } as unknown as Row<'fixed_assets'>,
    ]);

    renderWithQuery(<AssetsPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'csvImport.uploadButton' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'csvImport.uploadButton' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Download template/ })).toBeTruthy());
    const tpl = await captureDownloadedTemplate(within(dialog).getByRole('button', { name: /Download template/ }));

    // Upload already-existing asset number (different case + whitespace).
    uploadToModal(
      makeCsvFile(
        [
          tpl.headerLine,
          buildRow(tpl.headers, {
            asset_number: ' syn-exist ',
            name: 'Duplicate',
            category: 'Computer Equipment',
            branch: 'HQ',
            acquisition_date: '2025-05-01',
            acquisition_cost: '100,000',
          }),
        ].join('\n'),
      ),
    );
    await waitFor(() =>
      expect(within(dialog).getByText(/Asset number "syn-exist" already exists in this business\./)).toBeTruthy(),
    );
    expect((within(dialog).getByRole('button', { name: 'Import 0 Assets' }) as HTMLButtonElement).disabled).toBe(true);

    // Now test rapid double-click while RPC is in flight -> only 1 RPC call.
    let resolveRpc!: (val: unknown) => void;
    spies.rpc.mockImplementationOnce(
      () => new Promise((resolve) => { resolveRpc = resolve; }),
    );
    uploadToModal(
      makeCsvFile(
        [
          tpl.headerLine,
          buildRow(tpl.headers, {
            asset_number: 'SYN-RACE',
            name: 'Race Asset',
            category: 'Computer Equipment',
            branch: 'HQ',
            acquisition_date: '2025-05-01',
            acquisition_cost: '100,000',
          }),
        ].join('\n'),
      ),
    );
    await waitFor(() => expect(within(dialog).getByText('1 valid')).toBeTruthy());
    const btn = within(dialog).getByRole('button', { name: 'Import 1 Asset' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(spies.rpc).toHaveBeenCalledTimes(1);

    resolveRpc({
      data: {
        status: 'rejected',
        inserted_count: 0,
        errors: [{ row: 2, message: 'Asset number "SYN-RACE" already exists in this business.' }],
      },
      error: null,
    });
    await waitFor(() =>
      expect(within(dialog).getByText('Import rejected — 0 fixed assets were imported.')).toBeTruthy(),
    );
    expect(within(dialog).getByText(/Row 2:/)).toBeTruthy();
  });

  it('(7) enforces role gating and DEC-03 branch isolation (no branch-existence oracle)', async () => {
    // Viewer on /assets cannot see Upload CSV or Import CSV.
    storeState.currentBusiness = {
      role: 'viewer',
      branch_id: null,
      business: { id: BIZ_ID, name: 'Synthetic Import Co', currency: 'MWK' },
    };
    renderWithQuery(<AssetsPage />);
    await waitFor(() => expect(screen.getByText('Fixed Assets')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'csvImport.uploadButton' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import CSV' })).toBeNull();
    cleanup();

    // payroll_manager on /import?entity=fixed_assets is refused cleanly.
    storeState.currentBusiness = {
      role: 'payroll_manager',
      branch_id: null,
      business: { id: BIZ_ID, name: 'Synthetic Import Co', currency: 'MWK' },
    };
    window.history.replaceState({}, '', '/import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    expect(screen.getByText('You do not have permission to import fixed assets for this business.')).toBeTruthy();
    expect(document.getElementById('data-import-page-fixed-asset-csv-file')).toBeNull();
    cleanup();

    // Assigned branch_manager (Head Office only): blank branch and Lilongwe Branch and unknown branch all refused; no oracle!
    storeState.currentBusiness = {
      role: 'branch_manager',
      branch_id: 'br-hq',
      business: { id: BIZ_ID, name: 'Synthetic Import Co', currency: 'MWK' },
    };
    window.history.replaceState({}, '', '/data-import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    await waitFor(() => expect(screen.getByText(/Branch-restricted import/)).toBeTruthy());
    const tpl = await captureDownloadedTemplate(screen.getByRole('button', { name: /Download template/ }));
    uploadToModal(
      makeCsvFile(
        [
          tpl.headerLine,
          buildRow(tpl.headers, { asset_number: 'B-1', name: 'No Branch', category: 'Computer Equipment', branch: '', acquisition_date: '2025-05-01', acquisition_cost: '100,000' }),
          buildRow(tpl.headers, { asset_number: 'B-2', name: 'Other Branch', category: 'Computer Equipment', branch: 'Lilongwe Branch', acquisition_date: '2025-05-01', acquisition_cost: '100,000' }),
          buildRow(tpl.headers, { asset_number: 'B-3', name: 'Unknown Branch', category: 'Computer Equipment', branch: 'Nowhere', acquisition_date: '2025-05-01', acquisition_cost: '100,000' }),
          buildRow(tpl.headers, { asset_number: 'B-4', name: 'Own Branch By Code', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100,000' }),
        ].join('\n'),
      ),
      'data-import-page-fixed-asset-csv-file',
    );
    await waitFor(() => expect(screen.getByText('1 valid')).toBeTruthy());
    expect(screen.getByText('Branch is required for your account (Head Office).')).toBeTruthy();
    expect(screen.getByText('Branch "Lilongwe Branch" was not found or you do not have access to it.')).toBeTruthy();
    expect(screen.getByText('Branch "Nowhere" was not found or you do not have access to it.')).toBeTruthy();
    cleanup();

    // Unassigned branch_manager is blocked before upload.
    storeState.currentBusiness = {
      role: 'branch_manager',
      branch_id: null,
      business: { id: BIZ_ID, name: 'Synthetic Import Co', currency: 'MWK' },
    };
    window.history.replaceState({}, '', '/import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    await waitFor(() =>
      expect(screen.getByText(/Your account requires a branch assignment before importing fixed assets\./)).toBeTruthy(),
    );
    expect((document.getElementById('data-import-page-fixed-asset-csv-file') as HTMLInputElement).disabled).toBe(true);
  });

  it('(8) treats timeout/lost connection as outcome-uncertain, never auto-retries, and requires refresh before controlled retry', async () => {
    let serverAssets: Row<'fixed_assets'>[] = [];
    spies.findByBusiness.mockImplementation(() => Promise.resolve(serverAssets));
    spies.rpc.mockRejectedValueOnce(new DOMException('Request timed out after 60s', 'TimeoutError'));

    window.history.replaceState({}, '', '/import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Download template/ })).toBeTruthy());
    const tpl = await captureDownloadedTemplate(screen.getByRole('button', { name: /Download template/ }));

    uploadToModal(
      makeCsvFile(
        [
          tpl.headerLine,
          buildRow(tpl.headers, {
            asset_number: 'SYN-TO-1',
            name: 'Timeout Asset',
            category: 'Computer Equipment',
            branch: 'HQ',
            acquisition_date: '2025-05-01',
            acquisition_cost: '500,000',
          }),
        ].join('\n'),
      ),
      'data-import-page-fixed-asset-csv-file',
    );
    await waitFor(() => expect(screen.getByText('1 valid')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 Asset' }));

    await waitFor(() => expect(screen.getByText('Import outcome uncertain')).toBeTruthy());
    expect(screen.getByText(FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(/Import successful/)).toBeNull();
    expect(screen.queryByText(/0 fixed assets were imported/)).toBeNull();
    // Never auto-retried!
    expect(spies.rpc).toHaveBeenCalledTimes(1);
    // Import button stays disabled until user refreshes the asset register.
    expect((screen.getByRole('button', { name: 'Import 1 Asset' }) as HTMLButtonElement).disabled).toBe(true);

    // Refresh reveals the batch did NOT commit -> controlled retry becomes enabled.
    fireEvent.click(screen.getByRole('button', { name: 'Refresh asset register' }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Retry import (1 asset)' }) as HTMLButtonElement).disabled).toBe(false),
    );

    // Simulate a second uncertain failure where the server DID commit before dropping the response.
    spies.rpc.mockResolvedValueOnce({ data: null, error: { status: 504, message: 'Gateway Timeout' } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry import (1 asset)' }));
    await waitFor(() => expect(spies.rpc).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('Import outcome uncertain')).toBeTruthy());

    serverAssets = [{ asset_number: 'SYN-TO-1' } as Row<'fixed_assets'>];
    fireEvent.click(screen.getByRole('button', { name: 'Refresh asset register' }));
    await waitFor(() => expect(screen.getByText(/Import blocked — fix all 1 error/)).toBeTruthy());
    expect((screen.getByRole('button', { name: /Retry import/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('redacts raw PostgreSQL errors and keeps legacy dataImportService/nativeCsvImportService strictly atomic via RPC', async () => {
    spies.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint "fixed_assets_business_asset_number_norm_uidx" Key=(secret)' },
    });

    const res = await importFixedAssets(BIZ_ID, [
      {
        rowNumber: 2,
        data: {
          asset_number: 'FA-1',
          name: 'Desk',
          category: 'Office Furniture',
          branch: 'HQ',
          acquisition_date: '2025-01-01',
          acquisition_cost: '100000',
        },
        errors: [],
        warnings: [],
        isValid: true,
      },
    ]);
    expect(res.success).toBe(0);
    expect(res.failed).toBe(1);
    expect(res.errors[0].message).not.toContain('fixed_assets_business_asset_number_norm_uidx');
    expect(res.errors[0].message).not.toContain('secret');

    // Mixed invalid rows passed to importFixedAssets -> 0 RPC calls, 0 writes.
    spies.rpc.mockClear();
    const invalidRes = await importFixedAssets(BIZ_ID, [
      { rowNumber: 2, data: {}, errors: [], warnings: [], isValid: true },
      { rowNumber: 4, data: {}, errors: ['Bad cost'], warnings: [], isValid: false },
    ]);
    expect(invalidRes.success).toBe(0);
    expect(invalidRes.failed).toBe(2);
    expect(invalidRes.errors).toEqual([{ row: 4, message: 'Bad cost' }]);
    expect(spies.rpc).not.toHaveBeenCalled();

    // nativeCsvImportService delegates to import_fixed_assets_batch and never calls .from('fixed_assets').
    spies.rpc.mockResolvedValueOnce({ data: { status: 'imported', inserted_count: 1, inserted_ids: ['x'], errors: [] }, error: null });
    const count = await importValidatedRows(BIZ_ID, 'fixed_assets', [
      {
        row_number: 2,
        asset_number: 'FA-9',
        name: 'Chair',
        category: 'Office Furniture',
        acquisition_date: '2025-01-01',
        acquisition_cost: '50,000',
      },
    ]);
    expect(count).toBe(1);
    expect(spies.from).not.toHaveBeenCalled();

    // validateRows accepts comma-formatted MWK and rejects missing category/date.
    const preview: ImportPreview = {
      totalRows: 2,
      validRows: 2,
      invalidRows: 0,
      headers: [...FIXED_ASSET_IMPORT_HEADERS],
      rows: [
        {
          rowNumber: 2,
          data: {
            asset_number: 'FA-1',
            name: 'Valid',
            category: 'Computer Equipment',
            branch: '',
            acquisition_date: '2025-01-01',
            acquisition_cost: '1,500,000.00',
            residual_value: '0',
            useful_life_years: '3',
            depreciation_method: 'straight_line',
            accumulated_depreciation: '0',
            location: '',
            serial_number: '',
          },
          errors: [],
          warnings: [],
          isValid: true,
        },
        {
          rowNumber: 5,
          data: { asset_number: 'FA-2', name: 'Bad', category: '', acquisition_date: '', acquisition_cost: '100' },
          errors: [],
          warnings: [],
          isValid: true,
        },
      ],
    };
    const validated = validateRows(preview, 'fixed_assets');
    expect(validated.validRows).toBe(1);
    expect(validated.invalidRows).toBe(1);
    expect(validated.rows[1].rowNumber).toBe(5);
  });

  it('rejects unrecognized headers, duplicate headers, and missing required headers with exact header row number', async () => {
    window.history.replaceState({}, '', '/import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Download template/ })).toBeTruthy());

    // Old legacy headers (asset_name, purchase_cost) are rejected clearly instead of silently mis-mapping.
    uploadToModal(
      makeCsvFile('\nasset_name,purchase_cost,purchase_cost\nTruck,"25,000,000",0'),
      'data-import-page-fixed-asset-csv-file',
    );
    await waitFor(() => expect(screen.getByText(/Missing required column\(s\)/)).toBeTruthy());
    expect(screen.getByText(/Duplicate column header\(s\): purchase_cost/)).toBeTruthy();
    expect(screen.getByText(/Unrecognized column\(s\): asset_name, purchase_cost/)).toBeTruthy();
    expect(screen.getAllByText('Row 2').length).toBeGreaterThan(0);
    expect((screen.getByRole('button', { name: 'Import 0 Assets' }) as HTMLButtonElement).disabled).toBe(true);
    expect(spies.rpc).not.toHaveBeenCalled();
  });

  it('shows safe retry alert when categories or branches fail to load (no raw DB text)', async () => {
    spies.findCategories.mockRejectedValueOnce(new Error('permission denied for relation asset_categories'));
    window.history.replaceState({}, '', '/import?entity=fixed_assets');
    renderWithQuery(<DataImportPage />);
    await waitFor(() =>
      expect(screen.getByText(/Could not load required asset categories\. Retry before uploading a CSV\./)).toBeTruthy(),
    );
    expect(screen.queryByText(/permission denied for relation/)).toBeNull();
    expect((document.getElementById('data-import-page-fixed-asset-csv-file') as HTMLInputElement).disabled).toBe(true);
  });
});
