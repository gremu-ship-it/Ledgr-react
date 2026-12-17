import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Trash2, Pencil, AlertCircle, CheckCircle,
  X, Search, Building2, Tag, ChevronDown, PlayCircle,
  ArchiveX, TrendingUp, ListOrdered, Loader2, Landmark, Upload,
} from 'lucide-react';
import { formatMwkDetailed } from '@/lib/formatters';
import { useAppStore } from '@/store/useAppStore';
import { usePermissions } from '@/hooks/usePermissions';
import { resolveBranchScope } from '@/lib/branch/branchScope';
import { repos } from '@/lib/repositories';
import { ImportTemplateMenu } from '@/components/data/ImportTemplateMenu';
import { CsvImportModal } from '@/components/common/CsvImportModal';
import { importValidatedRows } from '@/services/nativeCsvImportService';
import { createLogger } from '@/lib/logger';
import {
  isAssetDepreciable,
  isLandCategoryName,
  resolveAssetAccountLinks,
} from '@/lib/fixedAssetAccounts';

const log = createLogger('AssetsPage');

function extractDbErrorCode(error: unknown): string | null {
  const seen = new Set<object>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { code?: unknown; cause?: unknown };
    if (
      typeof candidate.code === 'string' &&
      (/^[0-9A-Z]{5}$/.test(candidate.code) || /^PGRST\d{3}$/.test(candidate.code))
    ) {
      return candidate.code;
    }
    current = candidate.cause;
  }
  return null;
}

function formatAssetMutationError(error: unknown, isUpdate: boolean): string {
  const code = extractDbErrorCode(error);
  if (code === '42501') {
    return 'You do not have permission to save a fixed asset for this business or branch.';
  }
  if (code === '23505') {
    return 'An asset with this asset number already exists in this business.';
  }
  if (code === '23503') {
    return 'The selected category, branch, or account is no longer available. Refresh and try again.';
  }
  if (code === '23502' || code === '22P02' || code === '23514') {
    return 'One or more asset fields are invalid. Check the form and try again.';
  }
  return isUpdate
    ? 'Could not update the asset. Please try again.'
    : 'Could not save the asset. Please try again.';
}

function formatCapitalisationWarning(error: unknown): string {
  if (extractDbErrorCode(error)) {
    return 'A database error prevented posting the capitalisation journal.';
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return 'Could not post the capitalisation journal.';
}
import type { Row, InsertDto, DepreciationMethod, AssetStatus } from '@/dal/types/database';
import type { Database } from '@/dal/types/database.generated';
import {
  postAssetDepreciation, disposeAsset,
  syncAssetCapitalisation, backfillAssetCapitalisation,
  REVALUATION_UNAVAILABLE_MESSAGE,
  type DepreciationRunResult, type CapitalisationResult,
} from '@/services/FixedAssetsJournalService';

// ── Constants ─────────────────────────────────────────────────────────────────

const DEPRECIATION_METHODS: { value: DepreciationMethod; label: string }[] = [
  { value: 'straight_line',       label: 'Straight Line' },
  { value: 'reducing_balance',    label: 'Reducing Balance' },
  { value: 'units_of_production', label: 'Units of Production' },
  { value: 'sum_of_years_digits', label: 'Sum of Years Digits' },
];

const ASSET_STATUSES: { value: AssetStatus; label: string; color: string }[] = [
  { value: 'active',             label: 'Active',              color: 'bg-brand-50 text-brand-700' },
  { value: 'disposed',           label: 'Disposed',            color: 'bg-gray-100 text-gray-500' },
  { value: 'fully_depreciated',  label: 'Fully Depreciated',   color: 'bg-amber-50 text-amber-700' },
  { value: 'impaired',           label: 'Impaired',            color: 'bg-red-50 text-red-600' },
  { value: 'under_construction', label: 'Under Construction',  color: 'bg-purple-50 text-purple-700' },
];

function statusColor(status: string) {
  return ASSET_STATUSES.find((s) => s.value === status)?.color ?? 'bg-gray-100 text-gray-500';
}

function statusLabel(status: string) {
  return ASSET_STATUSES.find((s) => s.value === status)?.label ?? status;
}


function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// ── Alert ─────────────────────────────────────────────────────────────────────

function Alert({ type, message }: { type: 'success' | 'error'; message: string }) {
  return (
    <div className={`mb-4 flex items-center gap-2 rounded-lg px-4 py-3 text-sm ${
      type === 'success' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'
    }`}>
      {type === 'success' ? <CheckCircle className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
      {message}
    </div>
  );
}

// ── Account Picker (shared) ────────────────────────────────────────────────────

function AccountPicker({
  label, value, onChange, accounts, required, placeholder, disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  accounts: Row<'accounts'>[];
  required?: boolean;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-gray-700">
        {label}{required ? ' *' : ''}
      </label>
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}
        className={`w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 ${
          disabled ? 'cursor-not-allowed bg-gray-50 text-gray-400' : ''
        }`}>
        <option value="">{placeholder ?? 'Select account…'}</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
      </select>
    </div>
  );
}

// ── Category Modal ────────────────────────────────────────────────────────────

interface CategoryForm {
  name: string;
  is_depreciable: boolean;
  depreciation_method: DepreciationMethod;
  useful_life_years: string;
  residual_percent: string;
  mra_depreciation_rate: string;
  asset_account_id: string;
  accumulated_dep_account_id: string;
  dep_expense_account_id: string;
}

function CategoryModal({
  existing, businessId, onClose,
}: {
  existing?: Row<'asset_categories'>;
  businessId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();

  const { data: assetAccountsRaw = [] } = useQuery({
    queryKey: ['accounts_by_type', businessId, 'asset'],
    queryFn: () => repos.account.findByType(businessId, 'asset'),
    enabled: Boolean(businessId),
  });
  const { data: expenseAccountsRaw = [] } = useQuery({
    queryKey: ['accounts_by_type', businessId, 'expense'],
    queryFn: () => repos.account.findByType(businessId, 'expense'),
    enabled: Boolean(businessId),
  });

  // Filter to only non-current / fixed asset accounts for the PPE pickers.
  // Without this, a user could pick a current_asset account (e.g. Trading Stock)
  // as the asset cost account, which would make the fixed asset appear under
  // Current Assets in the SOFP instead of Non-Current Assets.
  const assetAccounts = assetAccountsRaw.filter(
    (a) => a.account_subtype === 'fixed_asset' || a.account_subtype === 'non_current_asset' || a.code.startsWith('15'),
  );
  const expenseAccounts = expenseAccountsRaw.filter(
    (a) => a.account_subtype === 'depreciation_amortisation' || a.code.startsWith('68'),
  );
  // Fallback to raw lists if filtering yields nothing (e.g. custom COA without standard codes)
  const assetAccountsForPicker = assetAccounts.length > 0 ? assetAccounts : assetAccountsRaw;
  const expenseAccountsForPicker = expenseAccounts.length > 0 ? expenseAccounts : expenseAccountsRaw;

  const [form, setForm] = useState<CategoryForm>(
    existing ? {
      name: existing.name ?? '',
      is_depreciable: existing.is_depreciable ?? !isLandCategoryName(existing.name),
      depreciation_method: existing.depreciation_method as DepreciationMethod,
      useful_life_years: String(existing.useful_life_years ?? ''),
      residual_percent: String(existing.residual_percent ?? ''),
      mra_depreciation_rate: String(existing.mra_depreciation_rate ?? ''),
      asset_account_id: existing.asset_account_id ?? '',
      accumulated_dep_account_id: existing.accumulated_dep_account_id ?? '',
      dep_expense_account_id: existing.dep_expense_account_id ?? '',
    } : {
      name: '',
      is_depreciable: true,
      depreciation_method: 'straight_line',
      useful_life_years: '',
      residual_percent: '0',
      mra_depreciation_rate: '',
      asset_account_id: '',
      accumulated_dep_account_id: '',
      dep_expense_account_id: '',
    },
  );
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  function set<K extends keyof CategoryForm>(field: K, value: CategoryForm[K]) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  const isDepreciable = form.is_depreciable && !isLandCategoryName(form.name);

  function setCategoryName(name: string) {
    setForm((f) => ({
      ...f,
      name,
      ...(isLandCategoryName(name)
        ? {
            is_depreciable: false,
            accumulated_dep_account_id: '',
            dep_expense_account_id: '',
          }
        : {}),
    }));
  }

  function setCategoryDepreciable(value: boolean) {
    setForm((f) => ({
      ...f,
      is_depreciable: value,
      ...(value
        ? {}
        : {
            depreciation_method: 'straight_line' as DepreciationMethod,
            useful_life_years: '',
            residual_percent: '0',
            mra_depreciation_rate: '',
            accumulated_dep_account_id: '',
            dep_expense_account_id: '',
          }),
    }));
  }

  const mutation = useMutation({
    mutationFn: async (): Promise<Row<'asset_categories'>> => {
      if (!form.name.trim()) throw new Error('Category name is required');
      if (!form.asset_account_id) throw new Error('Asset (cost) account is required');
      if (isDepreciable && !form.accumulated_dep_account_id) {
        throw new Error('Accumulated depreciation account is required for depreciable categories');
      }
      if (isDepreciable && !form.dep_expense_account_id) {
        throw new Error('Depreciation expense account is required for depreciable categories');
      }

      const payload: InsertDto<'asset_categories'> = {
        business_id: businessId,
        name: form.name.trim(),
        is_depreciable: isDepreciable,
        depreciation_method: isDepreciable ? form.depreciation_method : 'straight_line',
        useful_life_years: isDepreciable && form.useful_life_years ? parseInt(form.useful_life_years) : null,
        residual_percent: isDepreciable ? parseFloat(form.residual_percent) || 0 : 0,
        mra_depreciation_rate: isDepreciable && form.mra_depreciation_rate ? parseFloat(form.mra_depreciation_rate) : null,
        asset_account_id: form.asset_account_id,
        accumulated_dep_account_id: isDepreciable ? form.accumulated_dep_account_id : null,
        dep_expense_account_id: isDepreciable ? form.dep_expense_account_id : null,
        is_active: true,
      };

      return existing
        ? repos.asset.updateCategory(businessId, existing.id, payload)
        : repos.asset.createCategory(payload);
    },
    onSuccess: (savedCategory) => {
      queryClient.setQueryData<Row<'asset_categories'>[]>(
        ['asset_categories', businessId],
        (current = []) => [
          ...current.filter((category) => category.id !== savedCategory.id),
          savedCategory,
        ].sort((a, b) => a.name.localeCompare(b.name)),
      );
      void queryClient.invalidateQueries({ queryKey: ['asset_categories', businessId] });
      setAlert({ type: 'success', message: existing ? 'Category and GL defaults saved.' : 'Category created.' });
      setTimeout(onClose, 1000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">{existing ? 'Edit Category' : 'New Asset Category'}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[72vh] overflow-y-auto px-6 py-5 space-y-4">
          {alert && <Alert type={alert.type} message={alert.message} />}
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className="mb-1 block text-sm font-medium text-gray-700">Name *</label>
              <input type="text" value={form.name} onChange={(e) => setCategoryName(e.target.value)}
                placeholder="e.g. Motor Vehicles"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div className="col-span-2 rounded-lg bg-gray-50 px-3 py-2.5">
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <input
                  type="checkbox"
                  checked={isDepreciable}
                  disabled={isLandCategoryName(form.name)}
                  onChange={(e) => setCategoryDepreciable(e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300 text-brand-600 focus:ring-brand-500 disabled:cursor-not-allowed"
                />
                Depreciate assets in this category
              </label>
              <p className="mt-1 pl-6 text-xs text-gray-500">
                Land is non-depreciable. Uncheck this for any other indefinite-life assets; only the cost account is then required.
              </p>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Depreciation Method {isDepreciable ? '*' : ''}</label>
              {isDepreciable ? (
                <select value={form.depreciation_method} onChange={(e) => set('depreciation_method', e.target.value as DepreciationMethod)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                  {DEPRECIATION_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              ) : (
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-500">
                  Not depreciated
                </div>
              )}
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Useful Life (years)</label>
              <input type="number" min="1" value={form.useful_life_years} disabled={!isDepreciable}
                onChange={(e) => set('useful_life_years', e.target.value)} placeholder="e.g. 5"
                className={`w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 ${!isDepreciable ? 'cursor-not-allowed bg-gray-50 text-gray-400' : ''}`} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Residual Value (%)</label>
              <input type="number" min="0" max="100" step="0.01" value={form.residual_percent} disabled={!isDepreciable}
                onChange={(e) => set('residual_percent', e.target.value)} placeholder="e.g. 10"
                className={`w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 ${!isDepreciable ? 'cursor-not-allowed bg-gray-50 text-gray-400' : ''}`} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">MRA Depreciation Rate (%)</label>
              <input type="number" min="0" max="100" step="0.01" value={form.mra_depreciation_rate} disabled={!isDepreciable}
                onChange={(e) => set('mra_depreciation_rate', e.target.value)} placeholder="e.g. 25"
                className={`w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 ${!isDepreciable ? 'cursor-not-allowed bg-gray-50 text-gray-400' : ''}`} />
            </div>
          </div>

          <div className="border-t border-gray-100 pt-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-400">
              Default GL Accounts — applied to assets in this category unless overridden
            </p>
            {!isDepreciable && (
              <p className="mb-3 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-700">
                This category is non-depreciable, so only the Asset (Cost) Account is required. No depreciation journals will be posted.
              </p>
            )}
            <div className="grid grid-cols-1 gap-4">
              <AccountPicker
                label="Asset (Cost) Account" required
                value={form.asset_account_id}
                onChange={(v) => set('asset_account_id', v)}
                accounts={assetAccountsForPicker}
                placeholder="Select asset account…"
              />
              <AccountPicker
                label="Accumulated Depreciation Account"
                required={isDepreciable}
                disabled={!isDepreciable}
                value={form.accumulated_dep_account_id}
                onChange={(v) => set('accumulated_dep_account_id', v)}
                accounts={assetAccountsForPicker}
                placeholder={isDepreciable ? 'Select accumulated depreciation account…' : 'Not applicable'}
              />
              <AccountPicker
                label="Depreciation Expense Account"
                required={isDepreciable}
                disabled={!isDepreciable}
                value={form.dep_expense_account_id}
                onChange={(v) => set('dep_expense_account_id', v)}
                accounts={expenseAccountsForPicker}
                placeholder={isDepreciable ? 'Select depreciation expense account…' : 'Not applicable'}
              />
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4">
          <button onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            Cancel
          </button>
          <button onClick={() => mutation.mutate()} disabled={mutation.isPending}
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
            {mutation.isPending ? 'Saving…' : existing ? 'Save Changes' : 'Create Category'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Asset Modal ───────────────────────────────────────────────────────────────

interface AssetForm {
  asset_number: string;
  name: string;
  description: string;
  category_id: string;
  branch_id: string;
  is_depreciable: boolean;
  status: AssetStatus;
  acquisition_date: string;
  acquisition_cost: string;
  residual_value: string;
  depreciation_method: DepreciationMethod;
  useful_life_years: string;
  depreciation_start_date: string;
  serial_number: string;
  location: string;
  purchase_invoice_ref: string;
  notes: string;
  asset_account_id: string;
  accumulated_dep_account_id: string;
  dep_expense_account_id: string;
  funding_account_id: string;
}

export function AssetModal({
  existing,
  businessId,
  userId,
  categories,
  categoriesLoading,
  categoriesError,
  onRetryCategories,
  canManageCategories,
  onConfigureCategories,
  branches,
  branchesLoading,
  branchesError,
  onRetryBranches,
  role,
  membershipBranchId,
  onClose,
}: {
  existing?: Row<'fixed_assets'>;
  businessId: string;
  userId: string;
  categories: Row<'asset_categories'>[];
  categoriesLoading: boolean;
  categoriesError: string | null;
  onRetryCategories: () => void;
  canManageCategories: boolean;
  onConfigureCategories?: () => void;
  branches: Row<'branches'>[];
  branchesLoading: boolean;
  branchesError: string | null;
  onRetryBranches: () => void;
  role: string | null | undefined;
  membershipBranchId: string | null | undefined;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const branchScope = resolveBranchScope(role, membershipBranchId);
  const [showAccountOverrides, setShowAccountOverrides] = useState(
    Boolean(existing?.asset_account_id || existing?.accumulated_dep_account_id || existing?.dep_expense_account_id),
  );

  const { data: assetAccountsRaw = [] } = useQuery({
    queryKey: ['accounts_by_type', businessId, 'asset'],
    queryFn: () => repos.account.findByType(businessId, 'asset'),
    enabled: Boolean(businessId),
  });
  const { data: expenseAccountsRaw = [] } = useQuery({
    queryKey: ['accounts_by_type', businessId, 'expense'],
    queryFn: () => repos.account.findByType(businessId, 'expense'),
    enabled: Boolean(businessId),
  });
  // Funding account for the capitalisation journal (DR asset / CR funding).
  const { data: allAccounts = [] } = useQuery({
    queryKey: ['accounts', businessId],
    queryFn: () => repos.account.findByBusiness(businessId),
    enabled: Boolean(businessId),
  });
  const fundingAccounts = allAccounts.filter((a) => !a.is_group);

  const assetAccountsFiltered = assetAccountsRaw.filter(
    (a) => a.account_subtype === 'fixed_asset' || a.account_subtype === 'non_current_asset' || a.code.startsWith('15'),
  );
  const expenseAccountsFiltered = expenseAccountsRaw.filter(
    (a) => a.account_subtype === 'depreciation_amortisation' || a.code.startsWith('68'),
  );
  const assetAccounts = assetAccountsFiltered.length > 0 ? assetAccountsFiltered : assetAccountsRaw;
  const expenseAccounts = expenseAccountsFiltered.length > 0 ? expenseAccountsFiltered : expenseAccountsRaw;

  const [form, setForm] = useState<AssetForm>(
    existing ? {
      asset_number: existing.asset_number ?? '',
      name: existing.name ?? '',
      description: existing.description ?? '',
      category_id: existing.category_id ?? '',
      branch_id: branchScope.isBranchBound ? (branchScope.lockedBranchId ?? '') : (existing.branch_id ?? ''),
      is_depreciable: isAssetDepreciable(
        existing,
        categories.find((category) => category.id === existing.category_id),
      ),
      status: existing.status as AssetStatus,
      acquisition_date: existing.acquisition_date ?? today(),
      acquisition_cost: String(existing.acquisition_cost ?? ''),
      residual_value: String(existing.residual_value ?? '0'),
      depreciation_method: existing.depreciation_method as DepreciationMethod,
      useful_life_years: String(existing.useful_life_years ?? ''),
      depreciation_start_date: existing.depreciation_start_date ?? today(),
      serial_number: existing.serial_number ?? '',
      location: existing.location ?? '',
      purchase_invoice_ref: existing.purchase_invoice_ref ?? '',
      notes: existing.notes ?? '',
      asset_account_id: existing.asset_account_id ?? '',
      accumulated_dep_account_id: existing.accumulated_dep_account_id ?? '',
      dep_expense_account_id: existing.dep_expense_account_id ?? '',
      funding_account_id: '',
    } : {
      asset_number: '', name: '', description: '', category_id: '',
      branch_id: branchScope.lockedBranchId ?? '', is_depreciable: true,
      status: 'active', acquisition_date: today(), acquisition_cost: '',
      residual_value: '0', depreciation_method: 'straight_line',
      useful_life_years: '', depreciation_start_date: today(),
      serial_number: '', location: '', purchase_invoice_ref: '', notes: '',
      asset_account_id: '', accumulated_dep_account_id: '', dep_expense_account_id: '',
      funding_account_id: '',
    },
  );
  const [alert, setAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  function set<K extends keyof AssetForm>(field: K, value: AssetForm[K]) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  const selectedCategory = categories.find((category) => category.id === form.category_id);
  const isDepreciable = isAssetDepreciable(form, selectedCategory);
  const resolvedAccountLinks = resolveAssetAccountLinks(form, selectedCategory);
  const lockedBranch = branchScope.lockedBranchId
    ? branches.find((b) => b.id === branchScope.lockedBranchId) ?? null
    : null;
  const lockedBranchUnavailable = Boolean(
    branchScope.lockedBranchId && !branchesLoading && !branchesError && !lockedBranch,
  );
  const existingBranchInactive = Boolean(
    existing?.branch_id &&
      !branchesLoading &&
      !branchesError &&
      !branches.some((b) => b.id === existing.branch_id),
  );
  const isSubmitBlocked =
    categoriesLoading ||
    Boolean(categoriesError) ||
    categories.length === 0 ||
    branchesLoading ||
    Boolean(branchesError) ||
    branchScope.missingRequiredAssignment ||
    lockedBranchUnavailable;

  function setCategory(categoryId: string) {
    const category = categories.find((item) => item.id === categoryId);
    const categoryIsDepreciable = isAssetDepreciable({}, category);
    setForm((f) => ({
      ...f,
      category_id: categoryId,
      is_depreciable: categoryIsDepreciable,
      ...(categoryIsDepreciable
        ? {}
        : {
            depreciation_method: 'straight_line' as DepreciationMethod,
            useful_life_years: '',
            accumulated_dep_account_id: '',
            dep_expense_account_id: '',
          }),
    }));
  }

  const mutation = useMutation({
    mutationFn: async (): Promise<{ capWarning: string | null }> => {
      if (categoriesLoading) {
        throw new Error('Asset categories are still loading. Please wait a moment.');
      }
      if (categoriesError) {
        throw new Error('Could not load asset categories. Retry loading categories before saving.');
      }
      if (categories.length === 0) {
        throw new Error('No active asset categories are configured. Create a category before saving an asset.');
      }
      if (branchesLoading) {
        throw new Error('Branches are still loading. Please wait a moment.');
      }
      if (branchesError) {
        throw new Error('Could not load branches. Retry loading branches before saving.');
      }
      if (branchScope.missingRequiredAssignment) {
        throw new Error('Your account requires a branch assignment before adding an asset. Ask an administrator to assign your branch.');
      }
      if (lockedBranchUnavailable) {
        throw new Error('Your assigned branch is inactive or unavailable. Ask an administrator to update your branch assignment.');
      }
      if (!form.asset_number.trim()) throw new Error('Asset number is required');
      if (!form.name.trim()) throw new Error('Asset name is required');
      if (!form.category_id) throw new Error('Select a category');
      if (!selectedCategory) {
        throw new Error('The selected category is no longer active. Select an active category.');
      }
      const effectiveBranchId = branchScope.isBranchBound
        ? branchScope.lockedBranchId
        : (form.branch_id.trim() || null);
      if (
        !branchScope.isBranchBound &&
        effectiveBranchId !== null &&
        !branches.some((b) => b.id === effectiveBranchId) &&
        effectiveBranchId !== existing?.branch_id
      ) {
        throw new Error('The selected branch is no longer active. Select an active branch.');
      }
      if (resolvedAccountLinks.missing.length > 0) {
        const guidance = isDepreciable
          ? 'Set all three defaults in the Categories tab, or expand GL Account Overrides below.'
          : 'Set the asset cost account in the Categories tab, or expand GL Account Overrides below.';
        throw new Error(
          `Category "${selectedCategory.name}" is missing: ${resolvedAccountLinks.missing.join(', ')}. ${guidance}`,
        );
      }
      if (!form.funding_account_id) {
        throw new Error('Select the account the asset was paid from (funding account) — it is needed for the capitalisation journal.');
      }
      const cost = parseFloat(form.acquisition_cost);
      if (isNaN(cost) || cost <= 0) throw new Error('Enter a valid acquisition cost');

      const payload: InsertDto<'fixed_assets'> = {
        business_id: businessId,
        asset_number: form.asset_number.trim(),
        name: form.name.trim(),
        description: form.description || null,
        category_id: form.category_id,
        branch_id: effectiveBranchId,
        is_depreciable: isDepreciable,
        status: form.status,
        acquisition_date: form.acquisition_date,
        acquisition_cost: cost,
        residual_value: parseFloat(form.residual_value) || 0,
        depreciation_method: isDepreciable ? form.depreciation_method : 'straight_line',
        useful_life_years: isDepreciable && form.useful_life_years ? parseInt(form.useful_life_years) : null,
        depreciation_start_date: form.depreciation_start_date,
        accumulated_depreciation: existing?.accumulated_depreciation ?? 0,
        serial_number: form.serial_number || null,
        location: form.location || null,
        purchase_invoice_ref: form.purchase_invoice_ref || null,
        notes: form.notes || null,
        is_active: true,
        asset_account_id: form.asset_account_id || null,
        accumulated_dep_account_id: isDepreciable ? form.accumulated_dep_account_id || null : null,
        dep_expense_account_id: isDepreciable ? form.dep_expense_account_id || null : null,
        ...(existing ? {} : { created_by: userId }),
      };

      let saved: Row<'fixed_assets'>;
      if (existing) {
        const { data, error } = await repos.asset['client']
          .from('fixed_assets').update(payload as never).eq('id', existing.id).select('*').single();
        if (error) {
          log.error('Failed to update fixed asset', { code: extractDbErrorCode(error) });
          throw new Error(formatAssetMutationError(error, true));
        }
        saved = data as Row<'fixed_assets'>;
      } else {
        const { data, error } = await repos.asset['client']
          .from('fixed_assets').insert(payload as never).select('*').single();
        if (error) {
          log.error('Failed to create fixed asset', { code: extractDbErrorCode(error) });
          throw new Error(formatAssetMutationError(error, false));
        }
        saved = data as Row<'fixed_assets'>;
      }

      // Post the capitalisation journal (DR asset account / CR funding
      // account) — or the cost-delta adjustment when editing an already
      // capitalised asset. Without this, the SOFP showed fixed assets at
      // zero because only the register row ever existed.
      try {
        await syncAssetCapitalisation(
          businessId,
          saved,
          existing ? existing.acquisition_cost : 0,
          form.funding_account_id,
          userId,
        );
        return { capWarning: null };
      } catch (e) {
        log.warn('Capitalisation journal warning after saving asset', { code: extractDbErrorCode(e) });
        return { capWarning: formatCapitalisationWarning(e) };
      }
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      queryClient.invalidateQueries({ queryKey: ['journal'] });
      queryClient.invalidateQueries({ queryKey: ['sofp'] });
      setAlert({
        type: 'success',
        message: result.capWarning
          ? `${existing ? 'Asset updated.' : 'Asset added.'} Capitalisation journal failed — fix the GL/funding accounts, then use "Capitalise assets": ${result.capWarning}`
          : existing ? 'Asset updated.' : 'Asset added.',
      });
      setTimeout(onClose, 1000);
    },
    onError: (err: Error) => setAlert({ type: 'error', message: err.message }),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">{existing ? 'Edit Asset' : 'Add Fixed Asset'}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[72vh] overflow-y-auto px-6 py-5 space-y-4">
          {alert && <Alert type={alert.type} message={alert.message} />}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="asset-number" className="mb-1 block text-sm font-medium text-gray-700">Asset Number *</label>
              <input id="asset-number" type="text" value={form.asset_number} onChange={(e) => set('asset_number', e.target.value)}
                placeholder="e.g. FA-001"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label htmlFor="asset-name" className="mb-1 block text-sm font-medium text-gray-700">Name *</label>
              <input id="asset-name" type="text" value={form.name} onChange={(e) => set('name', e.target.value)}
                placeholder="e.g. Toyota Hilux"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label htmlFor="asset-category" className="mb-1 block text-sm font-medium text-gray-700">Category *</label>
              {categoriesLoading ? (
                <div aria-busy="true" className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading categories…</span>
                </div>
              ) : categoriesError ? (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  <p>{categoriesError}</p>
                  <button
                    type="button"
                    onClick={onRetryCategories}
                    className="mt-1.5 font-semibold underline hover:text-red-900"
                  >
                    Retry
                  </button>
                </div>
              ) : categories.length === 0 ? (
                <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  <p>
                    {canManageCategories && onConfigureCategories
                      ? 'No asset categories are configured for this business yet. Create at least one active category before adding a fixed asset.'
                      : 'No asset categories are configured for this business yet. Ask an administrator or accountant to set them up before adding a fixed asset.'}
                  </p>
                  {canManageCategories && onConfigureCategories && (
                    <button
                      type="button"
                      onClick={onConfigureCategories}
                      className="mt-1.5 font-semibold text-amber-900 underline hover:text-amber-700"
                    >
                      Go to Categories
                    </button>
                  )}
                </div>
              ) : (
                <select id="asset-category" value={form.category_id} onChange={(e) => setCategory(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                  <option value="">Select category…</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
              {selectedCategory && !isDepreciable && (
                <p className="mt-1 text-xs text-blue-700">Non-depreciable category — only the asset cost account is required.</p>
              )}
              {selectedCategory && resolvedAccountLinks.missing.length > 0 && (
                <p className="mt-1 text-xs text-amber-700">
                  Missing GL links: {resolvedAccountLinks.missing.join(', ')}. Configure the category defaults or use GL Account Overrides below.
                </p>
              )}
              {selectedCategory && resolvedAccountLinks.missing.length === 0 && (
                <p className="mt-1 text-xs text-emerald-700">All required GL accounts are linked.</p>
              )}
            </div>
            <div>
              <label htmlFor="asset-branch" className="mb-1 block text-sm font-medium text-gray-700">
                Branch {branchScope.isBranchBound ? '*' : ''}
              </label>
              {branchesLoading ? (
                <div aria-busy="true" className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading branches…</span>
                </div>
              ) : branchesError ? (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  <p>{branchesError}</p>
                  <button
                    type="button"
                    onClick={onRetryBranches}
                    className="mt-1.5 font-semibold underline hover:text-red-900"
                  >
                    Retry
                  </button>
                </div>
              ) : branchScope.missingRequiredAssignment ? (
                <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Your account requires a branch assignment before adding an asset. Ask an administrator to assign your branch, or refresh the page if you were just invited.
                </div>
              ) : branchScope.isBranchBound ? (
                lockedBranch ? (
                  <div>
                    <input
                      id="asset-branch"
                      type="text"
                      readOnly
                      value={lockedBranch.code ? `${lockedBranch.name} (${lockedBranch.code})` : lockedBranch.name}
                      className="w-full cursor-not-allowed rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700"
                    />
                    <p className="mt-1 text-xs text-gray-500">Locked to your assigned branch.</p>
                  </div>
                ) : (
                  <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Your assigned branch is inactive or unavailable. Ask an administrator to update your branch assignment.
                  </div>
                )
              ) : branches.length === 0 && !existingBranchInactive ? (
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
                  No active branches configured — asset will be recorded at organisation level.
                </div>
              ) : (
                <select id="asset-branch" value={form.branch_id} onChange={(e) => set('branch_id', e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                  <option value="">Organisation-wide (no branch)</option>
                  {existingBranchInactive && existing?.branch_id && (
                    <option value={existing.branch_id}>Current branch (inactive)</option>
                  )}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.code ? `${b.name} (${b.code})` : b.name}</option>
                  ))}
                </select>
              )}
            </div>
            <div>
              <label htmlFor="asset-status" className="mb-1 block text-sm font-medium text-gray-700">Status</label>
              <select id="asset-status" value={form.status} onChange={(e) => set('status', e.target.value as AssetStatus)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                {ASSET_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Acquisition Date *</label>
              <input type="date" value={form.acquisition_date} onChange={(e) => set('acquisition_date', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label htmlFor="asset-acquisition-cost" className="mb-1 block text-sm font-medium text-gray-700">Acquisition Cost (MWK) *</label>
              <input id="asset-acquisition-cost" type="number" min="0" step="0.01" value={form.acquisition_cost}
                onChange={(e) => set('acquisition_cost', e.target.value)} placeholder="0.00"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label htmlFor="asset-funding-account" className="mb-1 block text-sm font-medium text-gray-700">Paid From (Funding Account) *</label>
              <select id="asset-funding-account" value={form.funding_account_id} onChange={(e) => set('funding_account_id', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                <option value="">Select account…</option>
                {fundingAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-400">
                Posts DR asset account / CR this account (bank, creditor or capital) so the asset appears on the Statement of Financial Position.
              </p>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Residual Value (MWK)</label>
              <input type="number" min="0" step="0.01" value={form.residual_value}
                onChange={(e) => set('residual_value', e.target.value)} placeholder="0.00"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Depreciation Method {isDepreciable ? '*' : ''}</label>
              {isDepreciable ? (
                <select value={form.depreciation_method} onChange={(e) => set('depreciation_method', e.target.value as DepreciationMethod)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                  {DEPRECIATION_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              ) : (
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-500">
                  Not depreciated
                </div>
              )}
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Useful Life (years)</label>
              <input type="number" min="1" value={form.useful_life_years} disabled={!isDepreciable}
                onChange={(e) => set('useful_life_years', e.target.value)} placeholder="e.g. 5"
                className={`w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 ${!isDepreciable ? 'cursor-not-allowed bg-gray-50 text-gray-400' : ''}`} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Depreciation Start Date *</label>
              <input type="date" value={form.depreciation_start_date}
                onChange={(e) => set('depreciation_start_date', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Serial Number</label>
              <input type="text" value={form.serial_number} onChange={(e) => set('serial_number', e.target.value)}
                placeholder="e.g. SN123456"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Location</label>
              <input type="text" value={form.location} onChange={(e) => set('location', e.target.value)}
                placeholder="e.g. Head Office"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Purchase Invoice Ref</label>
              <input type="text" value={form.purchase_invoice_ref}
                onChange={(e) => set('purchase_invoice_ref', e.target.value)} placeholder="e.g. INV-001"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div className="col-span-2">
              <label className="mb-1 block text-sm font-medium text-gray-700">Description</label>
              <input type="text" value={form.description} onChange={(e) => set('description', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
            <div className="col-span-2">
              <label className="mb-1 block text-sm font-medium text-gray-700">Notes</label>
              <textarea rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </div>
          </div>

          <div className="border-t border-gray-100 pt-4">
            <button type="button" onClick={() => setShowAccountOverrides((v) => !v)}
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400 hover:text-gray-600">
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showAccountOverrides ? 'rotate-180' : ''}`} />
              Override GL Accounts (optional — inherits from category if left blank)
            </button>
            {showAccountOverrides && (
              <div className="mt-3 grid grid-cols-1 gap-4">
                <AccountPicker
                  label="Asset (Cost) Account"
                  value={form.asset_account_id}
                  onChange={(v) => set('asset_account_id', v)}
                  accounts={assetAccounts}
                  placeholder="Inherit from category"
                />
                <AccountPicker
                  label="Accumulated Depreciation Account"
                  required={isDepreciable}
                  disabled={!isDepreciable}
                  value={form.accumulated_dep_account_id}
                  onChange={(v) => set('accumulated_dep_account_id', v)}
                  accounts={assetAccounts}
                  placeholder={isDepreciable ? 'Inherit from category' : 'Not applicable'}
                />
                <AccountPicker
                  label="Depreciation Expense Account"
                  required={isDepreciable}
                  disabled={!isDepreciable}
                  value={form.dep_expense_account_id}
                  onChange={(v) => set('dep_expense_account_id', v)}
                  accounts={expenseAccounts}
                  placeholder={isDepreciable ? 'Inherit from category' : 'Not applicable'}
                />
              </div>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4">
          <button onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            Cancel
          </button>
          <button onClick={() => mutation.mutate()} disabled={mutation.isPending || isSubmitBlocked}
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
            {mutation.isPending ? 'Saving…' : existing ? 'Save Changes' : 'Add Asset'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Delete Confirm ────────────────────────────────────────────────────────────

function DeleteConfirm({ label, onConfirm, onCancel, isPending }: {
  label: string; onConfirm: () => void; onCancel: () => void; isPending: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <h3 className="text-base font-semibold text-gray-900">Delete?</h3>
        <p className="mt-2 text-sm text-gray-500">
          <span className="font-medium text-gray-700">{label}</span> will be removed permanently.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onCancel}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            Cancel
          </button>
          <button onClick={onConfirm} disabled={isPending}
            className="rounded-lg bg-red-500 px-4 py-2 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-60 transition-colors">
            {isPending ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Capitalise Assets Modal (backfill) ────────────────────────────────────────

function CapitaliseAssetsModal({ businessId, userId, onClose }: {
  businessId: string; userId: string; onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [fundingAccountId, setFundingAccountId] = useState('');
  const [results, setResults] = useState<CapitalisationResult[] | null>(null);

  const { data: allAccounts = [] } = useQuery({
    queryKey: ['accounts', businessId],
    queryFn: () => repos.account.findByBusiness(businessId),
    enabled: Boolean(businessId),
  });
  const fundingAccounts = allAccounts.filter((a) => !a.is_group);

  const mutation = useMutation({
    mutationFn: () => backfillAssetCapitalisation(businessId, fundingAccountId, userId),
    onSuccess: (res) => {
      setResults(res);
      queryClient.invalidateQueries({ queryKey: ['journal'] });
      queryClient.invalidateQueries({ queryKey: ['sofp'] });
    },
  });

  const posted = results?.filter((r) => !r.skipped) ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
        <h3 className="text-base font-semibold text-gray-900">Capitalise assets to the ledger</h3>
        {!results ? (
          <>
            <p className="mt-2 text-sm text-gray-600">
              Posts the missing acquisition journal (DR fixed-asset account / CR funding account,
              dated at each asset's acquisition date) for every registered asset that doesn't
              have a posted one yet — so they appear on the Statement of Financial Position.
              Draft/failed entries are retried; posted and disposed assets are skipped.
            </p>
            <p className="mt-2 text-xs font-medium text-amber-700">
              Only run this if you did NOT already capture these assets in your opening balances —
              otherwise they would be counted twice.
            </p>
            <div className="mt-4">
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Assets were paid from (funding account) *
              </label>
              <select value={fundingAccountId} onChange={(e) => setFundingAccountId(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                <option value="">Select account…</option>
                {fundingAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-400">
                Typically a bank account, Cash on Hand, Trade Creditors (bought on credit), or
                Share Capital / Owner Drawings (brought in by the owner).
              </p>
            </div>
            {mutation.isError && (
              <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs text-red-700">
                {(mutation.error as Error).message}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={onClose}
                className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
                Cancel
              </button>
              <button onClick={() => mutation.mutate()} disabled={!fundingAccountId || mutation.isPending}
                className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
                {mutation.isPending ? 'Posting…' : 'Post capitalisation'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="mt-3 max-h-64 overflow-y-auto space-y-1.5">
              {posted.length === 0 ? (
                <p className="text-sm text-gray-500">
                  Every registered asset already has a posted capitalisation entry — nothing to post.
                </p>
              ) : (
                posted.map((r) => (
                  <div key={r.assetId} className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs">
                    <CheckCircle className="mt-0.5 h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    <span className="text-emerald-800">
                      {r.assetName}: {formatMwkDetailed(r.amount)}
                    </span>
                  </div>
                ))
              )}
              {(results?.filter((r) => r.skipped) ?? []).map((r) => (
                <div key={r.assetId} className="flex items-start gap-2 rounded-lg bg-gray-50 px-3 py-2 text-xs">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 text-gray-400 shrink-0" />
                  <span className="text-gray-600">{r.assetName}: {r.skipped}</span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-gray-500">
              {posted.length} capitalisation journal{posted.length === 1 ? '' : 's'} posted.
              Refresh the Statement of Financial Position to see them.
            </p>
            <div className="mt-5 flex justify-end">
              <button onClick={onClose}
                className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ── Run Depreciation Modal ─────────────────────────────────────────────────────

function RunDepreciationModal({ businessId, userId, onClose }: {
  businessId: string; userId: string; onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [periodId, setPeriodId] = useState('');
  const [results, setResults] = useState<DepreciationRunResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: periods = [] } = useQuery({
    queryKey: ['periods_open', businessId],
    queryFn: async () => {
      const all = await repos.period.findByBusiness(businessId);
      return all.filter((p) => !p.is_closed);
    },
    enabled: Boolean(businessId),
  });

  const mutation = useMutation({
    mutationFn: () => postAssetDepreciation(businessId, periodId, userId),
    onSuccess: (res) => {
      setResults(res);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['assets'] });
    },
    onError: (err: Error) => setError(err.message),
  });

  const posted = results?.filter((r) => !r.skipped) ?? [];
  const skipped = results?.filter((r) => r.skipped) ?? [];
  const totalCharge = posted.reduce((s, r) => s + r.charge, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">Run Depreciation</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[65vh] overflow-y-auto px-6 py-5 space-y-4">
          {error && <Alert type="error" message={error} />}

          {!results && (
            <>
              <p className="text-sm text-gray-500">
                Posts depreciation for all active assets due a charge in the selected period.
                One journal entry per asset — DR Depreciation Expense / CR Accumulated Depreciation.
              </p>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Period *</label>
                <select value={periodId} onChange={(e) => setPeriodId(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
                  <option value="">Select an open period…</option>
                  {periods.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.period_start} – {p.period_end})</option>)}
                </select>
                {periods.length === 0 && (
                  <p className="mt-1 text-xs text-amber-800">No open periods found. Create or unlock a period first.</p>
                )}
              </div>
            </>
          )}

          {results && (
            <div className="space-y-3">
              <div className="rounded-xl bg-brand-50 px-4 py-3">
                <p className="text-sm font-semibold text-brand-800">
                  Posted {posted.length} entr{posted.length === 1 ? 'y' : 'ies'} — total {formatMwkDetailed(totalCharge)}
                </p>
                {skipped.length > 0 && (
                  <p className="mt-1 text-xs text-brand-600">{skipped.length} asset(s) skipped — see below.</p>
                )}
              </div>
              {posted.length > 0 && (
                <div className="rounded-xl border border-gray-200">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-xs font-medium uppercase text-gray-500">
                      <tr><th scope="col" className="px-3 py-2 text-left">Asset</th><th scope="col" className="px-3 py-2 text-right">Charge</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {posted.map((r) => (
                        <tr key={r.assetId}><td className="px-3 py-2">{r.assetName}</td><td className="px-3 py-2 text-right">{formatMwkDetailed(r.charge)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {skipped.length > 0 && (
                <div className="rounded-xl border border-gray-200">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-xs font-medium uppercase text-gray-500">
                      <tr><th scope="col" className="px-3 py-2 text-left">Asset</th><th scope="col" className="px-3 py-2 text-left">Reason</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 text-gray-500">
                      {skipped.map((r) => (
                        <tr key={r.assetId}><td className="px-3 py-2">{r.assetName}</td><td className="px-3 py-2">{r.skipped}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4">
          <button onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            {results ? 'Close' : 'Cancel'}
          </button>
          {!results && (
            <button onClick={() => mutation.mutate()} disabled={!periodId || mutation.isPending}
              className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-60 transition-colors">
              {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlayCircle className="h-4 w-4" />}
              {mutation.isPending ? 'Posting…' : 'Run Depreciation'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Dispose Asset Modal ────────────────────────────────────────────────────────

function DisposeAssetModal({ asset, businessId, userId, onClose }: {
  asset: Row<'fixed_assets'>; businessId: string; userId: string; onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [disposalDate, setDisposalDate] = useState(today());
  const [proceeds, setProceeds] = useState('0');
  const [proceedsAccountId, setProceedsAccountId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ gainLoss: number } | null>(null);

  const { data: bankAccounts = [] } = useQuery({
    queryKey: ['bank_accounts', businessId],
    queryFn: () => repos.account.findBankAccounts(businessId),
    enabled: Boolean(businessId),
  });

  const netBookValue = asset.acquisition_cost - asset.accumulated_depreciation;
  const proceedsNum = parseFloat(proceeds) || 0;
  const previewGainLoss = proceedsNum - netBookValue;

  const mutation = useMutation({
    mutationFn: () => disposeAsset(businessId, asset.id, disposalDate, proceedsNum, proceedsAccountId, userId),
    onSuccess: (res) => {
      setResult({ gainLoss: res.gainLoss });
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['assets'] });
    },
    onError: (err: Error) => setError(err.message),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">Dispose Asset</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <div className="px-6 py-5 space-y-4">
          {error && <Alert type="error" message={error} />}
          {result ? (
            <Alert
              type="success"
              message={`Asset disposed. ${result.gainLoss >= 0 ? 'Gain' : 'Loss'} of ${formatMwkDetailed(Math.abs(result.gainLoss))} recorded.`}
            />
          ) : (
            <>
              <p className="text-sm text-gray-500">
                Disposing <span className="font-medium text-gray-700">{asset.name}</span> ({asset.asset_number}).
                Net book value: <span className="font-medium">{formatMwkDetailed(netBookValue)}</span>
              </p>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Disposal Date *</label>
                <input type="date" value={disposalDate} onChange={(e) => setDisposalDate(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Disposal Proceeds (MWK)</label>
                <input type="number" min="0" step="0.01" value={proceeds} onChange={(e) => setProceeds(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
              </div>
              {proceedsNum > 0 && (
                <AccountPicker
                  label="Proceeds Account" required
                  value={proceedsAccountId} onChange={setProceedsAccountId}
                  accounts={bankAccounts}
                  placeholder="Where were proceeds received?"
                />
              )}
              <div className={`rounded-lg px-4 py-3 text-sm font-semibold ${
                previewGainLoss >= 0 ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-700'
              }`}>
                {previewGainLoss >= 0 ? 'Gain' : 'Loss'} on disposal: {formatMwkDetailed(Math.abs(previewGainLoss))}
              </div>
            </>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4">
          <button onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              onClick={() => mutation.mutate()}
              disabled={mutation.isPending || (proceedsNum > 0 && !proceedsAccountId)}
              className="rounded-lg bg-red-500 px-4 py-2 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-60 transition-colors">
              {mutation.isPending ? 'Processing…' : 'Confirm Disposal'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Revalue Asset Modal ────────────────────────────────────────────────────────

/**
 * Revalue Asset — visible, and refuses before any write.
 *
 * The revaluation command is defined and reachable, but `revalueAsset` throws
 * `RevaluationUnavailableError` on its first line: `fixed_assets.net_book_value`
 * is GENERATED from cost and accumulated depreciation, so a revaluation could
 * not show up in the register, in the disposal calculation or in any NBV-based
 * report. Posting the journal anyway would leave the ledger and the register
 * disagreeing, so nothing is posted and no column is written.
 *
 * There is deliberately no form here. An input that cannot lead anywhere invites
 * someone to fill it in and lose the work; the honest UI is the explanation.
 * The props are kept so the call site does not change when the schema fix lands
 * (B-04 in docs/ops/BACKLOG.md).
 */
function RevalueAssetModal({ asset, onClose }: {
  asset: Row<'fixed_assets'>; businessId: string; userId: string; onClose: () => void;
}) {
  const netBookValue = Number(asset.net_book_value ?? (asset.acquisition_cost - asset.accumulated_depreciation));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white shadow-xl" role="dialog" aria-label="Revalue Asset">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">Revalue Asset</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="px-6 py-5 space-y-4">
          <p className="text-sm text-gray-500">
            Revaluing <span className="font-medium text-gray-700">{asset.name}</span> ({asset.asset_number}).
            Current net book value: <span className="font-medium">{formatMwkDetailed(netBookValue)}</span>
          </p>
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <h3 className="mb-1 flex items-center gap-2 font-semibold">
              <AlertCircle className="h-4 w-4 shrink-0" />Not available yet
            </h3>
            {REVALUATION_UNAVAILABLE_MESSAGE}
          </div>
        </div>
        <div className="flex justify-end border-t border-gray-200 px-6 py-4">
          <button onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Depreciation Schedule Modal ────────────────────────────────────────────────

function DepreciationScheduleModal({ asset, businessId, onClose }: {
  asset: Row<'fixed_assets'>; businessId: string; onClose: () => void;
}) {
  const { data: schedule = [], isLoading } = useQuery({
    queryKey: ['depreciation_schedule', businessId, asset.id],
    queryFn: () => repos.asset.findDepreciationSchedule(businessId, asset.id),
    enabled: Boolean(businessId),
  });

  // findDepreciationSchedule orders descending; reverse for chronological life-of-asset view
  const chronological = [...schedule].reverse();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Depreciation Schedule</h2>
            <p className="text-xs text-gray-600">{asset.name} ({asset.asset_number})</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[65vh] overflow-y-auto px-6 py-5">
          {isLoading ? (
            <div className="space-y-2">{[...Array(6)].map((_, i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />)}</div>
          ) : chronological.length === 0 ? (
            <p className="py-8 text-center text-sm text-gray-600">No depreciation has been posted for this asset yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs font-medium uppercase text-gray-500">
                <tr>
                  <th scope="col" className="px-3 py-2 text-left">Period</th>
                  <th scope="col" className="px-3 py-2 text-right">Charge</th>
                  <th scope="col" className="px-3 py-2 text-right">Accum. to Date</th>
                  <th scope="col" className="px-3 py-2 text-right">Net Book Value</th>
                  <th scope="col" className="px-3 py-2 text-center">Posted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {chronological.map((s) => (
                  <tr key={s.id}>
                    <td className="px-3 py-2">{s.period_start} – {s.period_end}</td>
                    <td className="px-3 py-2 text-right">{formatMwkDetailed(Number(s.depreciation_charge))}</td>
                    <td className="px-3 py-2 text-right text-red-600">{formatMwkDetailed(Number(s.accumulated_to_date))}</td>
                    <td className="px-3 py-2 text-right font-semibold">{formatMwkDetailed(Number(s.net_book_value))}</td>
                    <td className="px-3 py-2 text-center">
                      {s.posted ? <CheckCircle className="mx-auto h-4 w-4 text-brand-500" /> : <span className="text-xs text-gray-600">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="flex justify-end border-t border-gray-200 px-6 py-4">
          <button onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Asset Register Tab ────────────────────────────────────────────────────────

function AssetRegisterTab({
  businessId,
  userId,
  canWrite,
  canDelete,
  role,
  membershipBranchId,
  onNavigateToCategories,
}: {
  businessId: string;
  userId: string;
  canWrite: boolean;
  canDelete: boolean;
  role: string | null | undefined;
  membershipBranchId: string | null | undefined;
  onNavigateToCategories: () => void;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<AssetStatus | 'all'>('all');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Row<'fixed_assets'> | undefined>();
  const [deleting, setDeleting] = useState<Row<'fixed_assets'> | undefined>();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showRunDepreciation, setShowRunDepreciation] = useState(false);
  const [showCapitalise, setShowCapitalise] = useState(false);
  const [disposing, setDisposing] = useState<Row<'fixed_assets'> | undefined>();
  const [revaluing, setRevaluing] = useState<Row<'fixed_assets'> | undefined>();
  const [viewingSchedule, setViewingSchedule] = useState<Row<'fixed_assets'> | undefined>();

  const { data: assets = [], isLoading } = useQuery({
    queryKey: ['assets', businessId],
    queryFn: () => repos.asset.findByBusiness(businessId),
    enabled: Boolean(businessId),
  });

  const {
    data: categories = [],
    isLoading: categoriesLoading,
    isError: categoriesIsError,
    refetch: refetchCategories,
  } = useQuery({
    queryKey: ['asset_categories', businessId],
    queryFn: () => repos.asset.findCategories(businessId),
    enabled: Boolean(businessId),
  });

  const {
    data: branches = [],
    isLoading: branchesLoading,
    isError: branchesIsError,
    refetch: refetchBranches,
  } = useQuery({
    queryKey: ['branches', businessId],
    queryFn: () => repos.branch.findActive(businessId),
    enabled: Boolean(businessId),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => repos.asset.softDelete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['assets'] });
      setDeleting(undefined);
    },
  });

  const categoryMap = Object.fromEntries(categories.map((c) => [c.id, c.name]));
  const branchMap = Object.fromEntries(
    branches.map((b) => [b.id, b.code ? `${b.name} (${b.code})` : b.name]),
  );

  const filtered = assets.filter((a) => {
    const matchSearch = a.name.toLowerCase().includes(search.toLowerCase()) ||
      a.asset_number.toLowerCase().includes(search.toLowerCase());
    const matchStatus = filterStatus === 'all' || a.status === filterStatus;
    return matchSearch && matchStatus;
  });

  return (
    <div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-2 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input type="text" placeholder="Search assets…" value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
          </div>
          <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value as AssetStatus | 'all')}
            className="rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500">
            <option value="all">All Statuses</option>
            {ASSET_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </div>
        {canWrite && (
        <div className="flex gap-2">
          <button onClick={() => setShowCapitalise(true)}
            className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            <Landmark className="h-4 w-4" />Capitalise assets
          </button>
          <button onClick={() => setShowRunDepreciation(true)}
            className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            <PlayCircle className="h-4 w-4" />Run Depreciation
          </button>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">
            <input
              type="file"
              accept=".csv"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const text = await file.text();
                const lines = text.trim().split(/\r?\n/);
                const headers = lines[0].toLowerCase().split(',').map(h => h.trim());
                const idx = (name: string) => headers.indexOf(name);

                const categoryById = new Map(categories.map(c => [c.id, c]));
                const categoryByName = new Map(categories.map(c => [c.name.trim().toLowerCase(), c]));

                for (let i = 1; i < lines.length; i++) {
                  const cols = lines[i].split(',').map(c => c.trim());
                  if (!cols[idx('asset_number')]) continue;

                  try {
                    const rawCategoryId = cols[idx('category_id')] || cols[idx('category')] || '';
                    let resolvedCategory: Row<'asset_categories'> | undefined;
                    if (rawCategoryId) {
                      resolvedCategory = categoryById.get(rawCategoryId) ?? categoryByName.get(rawCategoryId.toLowerCase());
                    }

                    const acquisitionCost = parseFloat(cols[idx('acquisition_cost')] || '0') || 0;
                    const residualValue = parseFloat(cols[idx('residual_value')] || '0') || 0;
                    const accumulatedDep = parseFloat(cols[idx('accumulated_depreciation')] || '0') || 0;
                    const isDepreciable = resolvedCategory ? isAssetDepreciable({}, resolvedCategory) : true;

                    await repos.asset['client'].from('fixed_assets').insert({
                      business_id: businessId,
                      asset_number: cols[idx('asset_number')],
                      name: cols[idx('name')] || 'Imported Asset',
                      category_id: resolvedCategory?.id ?? (rawCategoryId || null),
                      acquisition_date: cols[idx('acquisition_date')] || today(),
                      acquisition_cost: acquisitionCost,
                      residual_value: residualValue,
                      depreciation_method: (cols[idx('depreciation_method')] || resolvedCategory?.depreciation_method || 'straight_line') as Database['public']['Enums']['depreciation_method'],
                      useful_life_years: parseInt(cols[idx('useful_life_years')] || String(resolvedCategory?.useful_life_years ?? '5')),
                      depreciation_start_date: cols[idx('depreciation_start_date')] || cols[idx('acquisition_date')] || today(),
                      accumulated_depreciation: accumulatedDep,
                      // net_book_value is GENERATED ALWAYS in production
                      // (acquisition_cost - accumulated_depreciation), so
                      // sending it raises 428C9 and the whole row is rejected.
                      is_depreciable: isDepreciable,
                      status: 'active',
                      is_active: true,
                      asset_account_id: resolvedCategory?.asset_account_id ?? null,
                      accumulated_dep_account_id: isDepreciable ? resolvedCategory?.accumulated_dep_account_id ?? null : null,
                      dep_expense_account_id: isDepreciable ? resolvedCategory?.dep_expense_account_id ?? null : null,
                      location: cols[idx('location')] || null,
                      serial_number: cols[idx('serial_number')] || null,
                      notes: cols[idx('notes')] || null,
                    } as never);
                  } catch (err) {
                    log.error('CSV import row failed', err as Error);
                  }
                }
                queryClient.invalidateQueries({ queryKey: ['assets'] });
                queryClient.invalidateQueries({ queryKey: ['sofp'] });
                e.target.value = '';
              }}
            />
            <span>Import CSV</span>
          </label>
          <button onClick={() => { setEditing(undefined); setShowModal(true); }}
            className="flex items-center gap-2 rounded-lg bg-brand-500 px-3 py-2 text-sm font-medium text-white hover:bg-brand-600 transition-colors">
            <Plus className="h-4 w-4" />Add Asset
          </button>
        </div>
        )}
      </div>

      {categoriesIsError && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>Could not load asset categories. Category names may be unavailable until you retry.</span>
          </div>
          <button
            type="button"
            onClick={() => void refetchCategories()}
            className="shrink-0 font-semibold underline hover:text-red-900"
          >
            Retry
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">{[...Array(5)].map((_, i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-gray-100" />)}</div>
      ) : filtered.length === 0 ? (
        <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-50">
            <Building2 className="h-7 w-7 text-brand-400" />
          </div>
          <h2 className="text-base font-semibold text-gray-900">{search ? 'No assets match your search' : 'No assets yet'}</h2>
          {!search && canWrite && (
            <button onClick={() => { setEditing(undefined); setShowModal(true); }}
              className="mt-1 flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600 transition-colors">
              <Plus className="h-4 w-4" />Add Asset
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
              <tr>
                <th scope="col" className="w-8 px-4 py-3" />
                <th scope="col" className="px-4 py-3 text-left">Asset</th>
                <th scope="col" className="px-4 py-3 text-left">Category</th>
                <th scope="col" className="px-4 py-3 text-right">Cost</th>
                <th scope="col" className="px-4 py-3 text-right">Accum. Dep.</th>
                <th scope="col" className="px-4 py-3 text-right">Net Book Value</th>
                <th scope="col" className="px-4 py-3 text-center">Status</th>
                <th scope="col" className="px-4 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtered.map((asset) => (
                <>
                  <tr key={asset.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-4 py-3">
                      <button onClick={() => setExpandedId(expandedId === asset.id ? null : asset.id)}
                        aria-label={`Toggle details for ${asset.name}`}
                        className="text-gray-400 hover:text-gray-600">
                        <ChevronDown className={`h-4 w-4 transition-transform ${expandedId === asset.id ? 'rotate-180' : ''}`} />
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-gray-900">{asset.name}</div>
                      <div className="text-xs text-gray-600">{asset.asset_number}</div>
                    </td>
                    <td className="px-4 py-3 text-gray-500">{categoryMap[asset.category_id] ?? '—'}</td>
                    <td className="px-4 py-3 text-right font-medium">{formatMwkDetailed(Number(asset.acquisition_cost))}</td>
                    <td className="px-4 py-3 text-right text-red-600">{formatMwkDetailed(Number(asset.accumulated_depreciation))}</td>
                    <td className="px-4 py-3 text-right font-semibold text-gray-900">
                      {formatMwkDetailed(Number(asset.net_book_value ?? (Number(asset.acquisition_cost) - Number(asset.accumulated_depreciation))))}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${statusColor(asset.status)}`}>
                        {statusLabel(asset.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1">
                        <button onClick={() => setViewingSchedule(asset)} title="Depreciation schedule"
                          className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors">
                          <ListOrdered className="h-4 w-4" />
                        </button>
                        {canWrite && asset.status === 'active' && (
                          <>
                            <button onClick={() => setRevaluing(asset)} title="Revalue"
                              className="rounded-lg p-1.5 text-gray-400 hover:bg-brand-50 hover:text-brand-600 transition-colors">
                              <TrendingUp className="h-4 w-4" />
                            </button>
                            <button onClick={() => setDisposing(asset)} title="Dispose"
                              className="rounded-lg p-1.5 text-gray-400 hover:bg-amber-50 hover:text-amber-600 transition-colors">
                              <ArchiveX className="h-4 w-4" />
                            </button>
                          </>
                        )}
                        {canWrite && (
                          <button onClick={() => { setEditing(asset); setShowModal(true); }}
                            aria-label={`Edit ${asset.name}`}
                            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors">
                            <Pencil className="h-4 w-4" />
                          </button>
                        )}
                        {canDelete && (
                          <button onClick={() => setDeleting(asset)}
                            aria-label={`Delete ${asset.name}`}
                            className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-500 transition-colors">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {expandedId === asset.id && (
                    <tr key={`${asset.id}-detail`} className="bg-gray-50">
                      <td colSpan={8} className="px-8 py-3">
                        <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-xs text-gray-600 sm:grid-cols-4">
                          <div><span className="text-gray-400">Depreciation Method:</span> {isAssetDepreciable(asset, categories.find((category) => category.id === asset.category_id)) ? asset.depreciation_method?.replace(/_/g, ' ') : 'Not depreciated'}</div>
                          <div><span className="text-gray-400">Useful Life:</span> {isAssetDepreciable(asset, categories.find((category) => category.id === asset.category_id)) && asset.useful_life_years ? `${asset.useful_life_years} years` : '—'}</div>
                          <div><span className="text-gray-400">Acquisition Date:</span> {asset.acquisition_date}</div>
                          <div><span className="text-gray-400">Dep. Start Date:</span> {asset.depreciation_start_date}</div>
                          <div><span className="text-gray-400">Residual Value:</span> {formatMwkDetailed(Number(asset.residual_value))}</div>
                          <div><span className="text-gray-400">Last Dep. Date:</span> {asset.last_depreciation_date ?? '—'}</div>
                          <div><span className="text-gray-400">Serial Number:</span> {asset.serial_number ?? '—'}</div>
                          <div><span className="text-gray-400">Location:</span> {asset.location ?? '—'}</div>
                          <div><span className="text-gray-400">Branch:</span> {asset.branch_id ? (branchMap[asset.branch_id] ?? 'Inactive branch') : 'Organisation-wide'}</div>
                          {asset.status === 'disposed' && (
                            <>
                              <div><span className="text-gray-400">Disposal Date:</span> {asset.disposal_date ?? '—'}</div>
                              <div><span className="text-gray-400">Disposal Proceeds:</span> {asset.disposal_proceeds != null ? formatMwkDetailed(Number(asset.disposal_proceeds)) : '—'}</div>
                            </>
                          )}
                          {asset.revalued_amount != null && (
                            <div><span className="text-gray-400">Revalued Amount:</span> {formatMwkDetailed(Number(asset.revalued_amount))} ({asset.revaluation_date})</div>
                          )}
                          {asset.notes && <div className="col-span-4"><span className="text-gray-400">Notes:</span> {asset.notes}</div>}
                        </div>
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showModal && (
        <AssetModal
          existing={editing}
          businessId={businessId}
          userId={userId}
          categories={categories}
          categoriesLoading={categoriesLoading}
          categoriesError={categoriesIsError ? 'Could not load asset categories. Retry before adding an asset.' : null}
          onRetryCategories={() => void refetchCategories()}
          canManageCategories={canWrite}
          onConfigureCategories={() => {
            setShowModal(false);
            setEditing(undefined);
            onNavigateToCategories();
          }}
          branches={branches}
          branchesLoading={branchesLoading}
          branchesError={branchesIsError ? 'Could not load branches. Retry before saving an asset.' : null}
          onRetryBranches={() => void refetchBranches()}
          role={role}
          membershipBranchId={membershipBranchId}
          onClose={() => { setShowModal(false); setEditing(undefined); }}
        />
      )}
      {deleting && (
        <DeleteConfirm
          label={deleting.name}
          onConfirm={() => deleteMutation.mutate(deleting.id)}
          onCancel={() => setDeleting(undefined)}
          isPending={deleteMutation.isPending}
        />
      )}
      {showCapitalise && (
        <CapitaliseAssetsModal
          businessId={businessId}
          userId={userId}
          onClose={() => setShowCapitalise(false)}
        />
      )}
      {showRunDepreciation && (
        <RunDepreciationModal
          businessId={businessId}
          userId={userId}
          onClose={() => setShowRunDepreciation(false)}
        />
      )}
      {disposing && (
        <DisposeAssetModal
          asset={disposing}
          businessId={businessId}
          userId={userId}
          onClose={() => setDisposing(undefined)}
        />
      )}
      {revaluing && (
        <RevalueAssetModal
          asset={revaluing}
          businessId={businessId}
          userId={userId}
          onClose={() => setRevaluing(undefined)}
        />
      )}
      {viewingSchedule && (
        <DepreciationScheduleModal
          asset={viewingSchedule}
          businessId={businessId}
          onClose={() => setViewingSchedule(undefined)}
        />
      )}
    </div>
  );
}

// ── Categories Tab ────────────────────────────────────────────────────────────

function CategoriesTab({ businessId, canWrite }: { businessId: string; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Row<'asset_categories'> | undefined>();
  const [deleting, setDeleting] = useState<Row<'asset_categories'> | undefined>();

  const {
    data: categories = [],
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['asset_categories', businessId],
    queryFn: () => repos.asset.findCategories(businessId),
    enabled: Boolean(businessId),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => repos.asset.deactivateCategory(businessId, id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['asset_categories', businessId] });
      setDeleting(undefined);
    },
  });

  return (
    <div>
      {canWrite && (
        <div className="mb-4 flex justify-end">
          <button onClick={() => { setEditing(undefined); setShowModal(true); }}
            className="flex items-center gap-2 rounded-lg bg-brand-500 px-3 py-2 text-sm font-medium text-white hover:bg-brand-600 transition-colors">
            <Plus className="h-4 w-4" />New Category
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">{[...Array(4)].map((_, i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-gray-100" />)}</div>
      ) : isError ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>Could not load asset categories. Please try again.</span>
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            className="shrink-0 font-semibold underline hover:text-red-900"
          >
            Retry
          </button>
        </div>
      ) : categories.length === 0 ? (
        <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-50">
            <Tag className="h-7 w-7 text-brand-400" />
          </div>
          <h2 className="text-base font-semibold text-gray-900">No asset categories yet</h2>
          {!canWrite && (
            <p className="max-w-sm text-sm text-gray-500">
              Ask an administrator or accountant to configure asset categories before adding fixed assets.
            </p>
          )}
          {canWrite && (
            <button onClick={() => { setEditing(undefined); setShowModal(true); }}
              className="mt-1 flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600 transition-colors">
              <Plus className="h-4 w-4" />New Category
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
              <tr>
                <th scope="col" className="px-4 py-3 text-left">Name</th>
                <th scope="col" className="px-4 py-3 text-left">Method</th>
                <th scope="col" className="px-4 py-3 text-right">Useful Life</th>
                <th scope="col" className="px-4 py-3 text-right">Residual %</th>
                <th scope="col" className="px-4 py-3 text-right">MRA Rate %</th>
                <th scope="col" className="px-4 py-3 text-center">GL Defaults</th>
                {canWrite && <th scope="col" className="px-4 py-3 text-center">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {categories.map((cat) => {
                const accountLinks = resolveAssetAccountLinks({}, cat);
                const categoryIsDepreciable = isAssetDepreciable({}, cat);
                const requiredAccountCount = categoryIsDepreciable ? 3 : 1;
                const methodLabel = categoryIsDepreciable
                  ? cat.depreciation_method?.replace(/_/g, ' ')
                  : 'Not depreciated';
                return (
                  <tr key={cat.id} className="hover:bg-gray-50 transition-colors">
                    <td className="px-4 py-3 font-medium text-gray-900">{cat.name}</td>
                    <td className="px-4 py-3 text-gray-500 capitalize">{methodLabel}</td>
                    <td className="px-4 py-3 text-right text-gray-500">{categoryIsDepreciable && cat.useful_life_years ? `${cat.useful_life_years} yrs` : '—'}</td>
                    <td className="px-4 py-3 text-right text-gray-500">{categoryIsDepreciable ? `${Number(cat.residual_percent).toFixed(1)}%` : '—'}</td>
                    <td className="px-4 py-3 text-right text-gray-500">{categoryIsDepreciable && cat.mra_depreciation_rate != null ? `${Number(cat.mra_depreciation_rate).toFixed(1)}%` : '—'}</td>
                    <td className="px-4 py-3 text-center">
                      {accountLinks.missing.length === 0 ? (
                        <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">{requiredAccountCount}/{requiredAccountCount} linked</span>
                      ) : (
                        <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                          {requiredAccountCount - accountLinks.missing.length}/{requiredAccountCount} linked
                        </span>
                      )}
                    </td>
                    {canWrite && (
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-center gap-1">
                          <button onClick={() => { setEditing(cat); setShowModal(true); }}
                            aria-label={`Edit category ${cat.name}`}
                            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors">
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button onClick={() => setDeleting(cat)}
                            aria-label={`Deactivate category ${cat.name}`}
                            className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-500 transition-colors">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showModal && (
        <CategoryModal
          existing={editing}
          businessId={businessId}
          onClose={() => { setShowModal(false); setEditing(undefined); }}
        />
      )}
      {deleting && (
        <DeleteConfirm
          label={deleting.name}
          onConfirm={() => deleteMutation.mutate(deleting.id)}
          onCancel={() => setDeleting(undefined)}
          isPending={deleteMutation.isPending}
        />
      )}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export function AssetsPage() {
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const businessId = currentBusiness?.business?.id;
  const userId = useAppStore((s) => s.currentUser?.id);
  const { canWrite, canDelete } = usePermissions();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<'register' | 'categories'>('register');
  const [isCsvImportOpen, setIsCsvImportOpen] = useState(false);

  if (!businessId) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-sm text-gray-500">No business selected.</p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Fixed Assets</h1>
          <p className="mt-1 text-sm text-gray-500">Manage fixed assets and depreciation for {currentBusiness.business.name}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ImportTemplateMenu entityTypes={['fixed_assets']} />
          {canWrite && (
            <button
              type="button"
              onClick={() => setIsCsvImportOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
            >
              <Upload className="mr-1.5 h-4 w-4" />{t('csvImport.uploadButton')}
            </button>
          )}
        </div>
      </div>

      <div className="mb-6 flex w-fit gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1">
        <button onClick={() => setTab('register')}
          className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'register' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
          }`}>
          <Building2 className="h-4 w-4" />Asset Register
        </button>
        <button onClick={() => setTab('categories')}
          className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'categories' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
          }`}>
          <Tag className="h-4 w-4" />Categories
        </button>
      </div>

      {tab === 'register' && userId && (
        <AssetRegisterTab
          businessId={businessId}
          userId={userId}
          canWrite={canWrite}
          canDelete={canDelete}
          role={currentBusiness.role}
          membershipBranchId={currentBusiness.branch_id}
          onNavigateToCategories={() => setTab('categories')}
        />
      )}
      {tab === 'categories' && <CategoriesTab businessId={businessId} canWrite={canWrite} />}

      <CsvImportModal
        isOpen={isCsvImportOpen}
        onClose={() => setIsCsvImportOpen(false)}
        entityType="fixed_assets"
        title={t('csvImport.modalTitle', { entity: t('csvImport.entityFixedAssets') })}
        onImport={async (rows) => {
          await importValidatedRows(businessId, 'fixed_assets', rows);
          await queryClient.invalidateQueries({ queryKey: ['assets', businessId] });
          await queryClient.invalidateQueries({ queryKey: ['asset_categories', businessId] });
        }}
      />
    </div>
  );
}
