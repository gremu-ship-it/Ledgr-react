import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { repos } from '@/lib/repositories';
import { resolveBranchScope } from '@/lib/branch/branchScope';
import { isAssetDepreciable } from '@/lib/fixedAssetAccounts';
import {
  FIXED_ASSET_IMPORT_HEADERS,
  FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE,
  FIXED_ASSET_REQUIRED_HEADERS,
  formatPreviewMwk,
  parseFixedAssetCsv,
  validateFixedAssetCsv,
  type ParsedFixedAssetCsv,
} from '@/lib/csv/fixedAssetImport';
import {
  submitFixedAssetImport,
  type FixedAssetImportResult,
} from '@/services/fixedAssetImportService';
import { downloadTemplate } from '@/services/dataImportService';

function readCsvFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read CSV file.'));
    reader.readAsText(file);
  });
}

function formatIssueRowLabel(row: number): string {
  if (row <= 0) return 'File';
  return `Row ${row}`;
}

export interface FixedAssetImportWorkflowProps {
  businessId: string;
  canWrite: boolean;
  role: string | null | undefined;
  membershipBranchId: string | null | undefined;
  /** Optional back button callback (used inside DataImportPage). */
  onBack?: () => void;
  /** Called when the user clicks Close / Cancel / View Asset Register. */
  onClose?: () => void;
  /** Optional callback for navigating to the asset register (used inside DataImportPage). */
  onViewRegister?: () => void;
  /** Unique id suffix for the file input when rendered in different hosts. */
  inputId?: string;
}

/**
 * Single unified, strictly atomic fixed-asset CSV import workflow shared by
 * `/assets` (`ImportFixedAssetsModal`) and `/import`, `/data-import`,
 * `/onboarding/import` (`DataImportPage`).
 */
export function FixedAssetImportWorkflow({
  businessId,
  canWrite,
  role,
  membershipBranchId,
  onBack,
  onClose,
  onViewRegister,
  inputId = 'fixed-asset-csv-import-file',
}: FixedAssetImportWorkflowProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);

  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedCsv, setParsedCsv] = useState<ParsedFixedAssetCsv | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<'valid' | 'errors'>('valid');
  const [result, setResult] = useState<FixedAssetImportResult | null>(null);
  const [refreshedAfterUncertain, setRefreshedAfterUncertain] = useState(false);

  const {
    data: categories = [],
    isLoading: categoriesLoading,
    isError: categoriesIsError,
    refetch: refetchCategories,
  } = useQuery({
    queryKey: ['asset_categories', businessId],
    queryFn: () => repos.asset.findCategories(businessId),
    enabled: Boolean(businessId) && canWrite,
  });

  const {
    data: branches = [],
    isLoading: branchesLoading,
    isError: branchesIsError,
    refetch: refetchBranches,
  } = useQuery({
    queryKey: ['branches', businessId],
    queryFn: () => repos.branch.findActive(businessId),
    enabled: Boolean(businessId) && canWrite,
  });

  const {
    data: existingAssets = [],
    isError: assetsIsError,
  } = useQuery({
    queryKey: ['assets', businessId],
    queryFn: () => repos.asset.findByBusiness(businessId),
    enabled: Boolean(businessId) && canWrite,
  });

  const branchScope = resolveBranchScope(role, membershipBranchId);
  const lockedBranch = branchScope.lockedBranchId
    ? branches.find((b) => b.id === branchScope.lockedBranchId) ?? null
    : null;
  const visibleBranches = branchScope.isBranchBound
    ? lockedBranch
      ? [lockedBranch]
      : []
    : branches;

  const existingAssetNumbers = useMemo(
    () => existingAssets.map((asset) => asset.asset_number),
    [existingAssets],
  );

  const referenceLoading = categoriesLoading || branchesLoading;
  const referenceError = categoriesIsError || branchesIsError;
  const scopeBlocked =
    !referenceLoading &&
    !referenceError &&
    (branchScope.missingRequiredAssignment || (branchScope.isBranchBound && !lockedBranch));
  const uploadDisabled = !canWrite || referenceLoading || referenceError || scopeBlocked || isImporting;

  const validation = useMemo(() => {
    if (!parsedCsv || referenceLoading || referenceError) return null;
    return validateFixedAssetCsv(parsedCsv, {
      categories,
      branches,
      role,
      membershipBranchId,
      existingAssetNumbers,
    });
  }, [
    parsedCsv,
    referenceLoading,
    referenceError,
    categories,
    branches,
    role,
    membershipBranchId,
    existingAssetNumbers,
  ]);

  const resetUpload = () => {
    setFileName(null);
    setParsedCsv(null);
    setReadError(null);
    setResult(null);
    setActiveTab('valid');
    setRefreshedAfterUncertain(false);
  };

  const handleFile = async (file: File | undefined) => {
    if (!file || uploadDisabled) return;
    const isCsv =
      file.name.toLowerCase().endsWith('.csv') ||
      file.type === 'text/csv' ||
      file.type === 'application/vnd.ms-excel';
    if (!isCsv) {
      setReadError('Please choose a valid .csv file.');
      return;
    }

    setIsReading(true);
    setReadError(null);
    setResult(null);
    setRefreshedAfterUncertain(false);
    try {
      const text = await readCsvFileText(file);
      const parsed = parseFixedAssetCsv(text);
      const nextValidation = validateFixedAssetCsv(parsed, {
        categories,
        branches,
        role,
        membershipBranchId,
        existingAssetNumbers,
      });
      setFileName(file.name);
      setParsedCsv(parsed);
      setActiveTab(nextValidation.allErrors.length > 0 ? 'errors' : 'valid');
    } catch {
      setReadError('Could not read that CSV file. Check the file and try again.');
    } finally {
      setIsReading(false);
    }
  };

  const handleRefreshRegister = async () => {
    setIsRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: ['assets', businessId] });
      await queryClient.refetchQueries({ queryKey: ['assets', businessId] });
      setRefreshedAfterUncertain(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleImport = async () => {
    if (!canWrite || !parsedCsv || referenceLoading || referenceError || scopeBlocked) return;
    if (submittingRef.current || isImporting) return;
    if (result?.status === 'uncertain' && !refreshedAfterUncertain) return;

    const freshValidation = validateFixedAssetCsv(parsedCsv, {
      categories,
      branches,
      role,
      membershipBranchId,
      existingAssetNumbers,
    });
    if (!freshValidation.canImport) {
      setActiveTab('errors');
      return;
    }

    submittingRef.current = true;
    setIsImporting(true);
    setResult(null);
    try {
      const response = await submitFixedAssetImport(
        businessId,
        freshValidation.validRows.map((row) => row.rpcRow),
      );
      setResult(response);
      if (response.status === 'uncertain') {
        setRefreshedAfterUncertain(false);
      } else if (response.status === 'imported') {
        await queryClient.invalidateQueries({ queryKey: ['assets', businessId] });
        await queryClient.invalidateQueries({ queryKey: ['asset_categories', businessId] });
        await queryClient.invalidateQueries({ queryKey: ['sofp'] });
        await queryClient.invalidateQueries({ queryKey: ['trial_balance'] });
      }
    } finally {
      submittingRef.current = false;
      setIsImporting(false);
    }
  };

  if (!canWrite) {
    return (
      <div className="space-y-4">
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Permission required</p>
            <p className="mt-0.5 text-xs">
              You do not have permission to import fixed assets for this business.
            </p>
          </div>
        </div>
        {(onBack || onClose) && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onBack ?? onClose}
              className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              {onBack ? 'Back' : 'Close'}
            </button>
          </div>
        )}
      </div>
    );
  }

  const isImported = result?.status === 'imported';
  const isRejected = result?.status === 'rejected';
  const isUncertain = result?.status === 'uncertain';
  const validCount = validation?.validRows.length ?? 0;
  const invalidRowCount = validation?.invalidRows.length ?? 0;
  const totalErrorCount = validation?.allErrors.length ?? 0;
  const canSubmit =
    Boolean(validation?.canImport) &&
    !isImporting &&
    !referenceLoading &&
    !referenceError &&
    !scopeBlocked &&
    !isImported &&
    (!isUncertain || refreshedAfterUncertain);

  return (
    <div className="space-y-4">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to import options
        </button>
      )}

      {referenceLoading && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-xs text-gray-600"
        >
          <Loader2 className="h-4 w-4 animate-spin text-brand-500" />
          Loading active asset categories and branches…
        </div>
      )}

      {referenceError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>
              Could not load required{' '}
              {categoriesIsError && branchesIsError
                ? 'asset categories and branches'
                : categoriesIsError
                  ? 'asset categories'
                  : 'branches'}
              . Retry before uploading a CSV.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (categoriesIsError) void refetchCategories();
              if (branchesIsError) void refetchBranches();
            }}
            className="shrink-0 font-semibold underline hover:text-red-900"
          >
            Retry
          </button>
        </div>
      )}

      {assetsIsError && !referenceError && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Could not preload existing asset numbers. Duplicate numbers will still be checked and blocked atomically when you import.
        </div>
      )}

      {branchScope.missingRequiredAssignment && !referenceLoading && !referenceError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          Your account requires a branch assignment before importing fixed assets. Ask an administrator to assign your branch.
        </div>
      )}

      {branchScope.isBranchBound && !branchScope.missingRequiredAssignment && !lockedBranch && !referenceLoading && !referenceError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          Your assigned branch is inactive or unavailable. Ask an administrator to update your branch assignment.
        </div>
      )}

      {!referenceLoading && !referenceError && !scopeBlocked && (
        <div className="rounded-xl border border-blue-100 bg-blue-50/70 p-4 text-xs text-blue-900">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="flex items-center gap-1.5 font-semibold">
                <Building2 className="h-4 w-4 text-blue-600" />
                Strict all-or-nothing fixed-asset import
              </p>
              <p className="text-blue-800">
                Use the official Fixed Assets CSV template and replace the example row with your assets.
                Dates must use <code className="rounded bg-blue-100 px-1 py-0.5 font-mono">YYYY-MM-DD</code>.
                Comma-formatted MWK amounts (e.g. <code className="rounded bg-blue-100 px-1 py-0.5 font-mono">&quot;1,250,000.00&quot;</code>) must be quoted.
                If any row is invalid, <strong>zero assets</strong> are imported.
              </p>
            </div>
            <button
              type="button"
              onClick={() => downloadTemplate('fixed_assets')}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download template
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-blue-800">
            <span>
              <strong>Required columns:</strong> {FIXED_ASSET_REQUIRED_HEADERS.join(', ')}
            </span>
            <span>
              <strong>Optional columns:</strong>{' '}
              {FIXED_ASSET_IMPORT_HEADERS.filter(
                (h) => !(FIXED_ASSET_REQUIRED_HEADERS as readonly string[]).includes(h),
              ).join(', ')}
            </span>
          </div>

          {branchScope.isBranchBound && lockedBranch && (
            <p className="mt-2 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] font-medium text-blue-900">
              Branch-restricted import: every row must target{' '}
              <strong>
                {lockedBranch.name}
                {lockedBranch.code ? ` (${lockedBranch.code})` : ''}
              </strong>
              .
            </p>
          )}

          {categories.length > 0 && (
            <p className="mt-2 text-[11px] text-blue-800">
              <strong>Active categories:</strong>{' '}
              {categories
                .map((c) => (isAssetDepreciable({}, c) ? c.name : `${c.name} (non-depreciable)`))
                .join(', ')}
            </p>
          )}

          {categories.length === 0 && (
            <p className="mt-2 text-[11px] font-medium text-amber-800">
              No active asset categories are configured yet. Configure categories before importing.
            </p>
          )}

          {visibleBranches.length > 0 && (
            <p className="mt-1 text-[11px] text-blue-800">
              <strong>Available branches:</strong>{' '}
              {visibleBranches.map((b) => (b.code ? `${b.name} (${b.code})` : b.name)).join(', ')}
              {!branchScope.isBranchBound && ' (leave blank for organisation-wide)'}
            </p>
          )}
        </div>
      )}

      {/* Result banners */}
      {isImported && result && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            <div className="space-y-1">
              <p className="font-semibold">
                Import successful — {result.success} fixed{' '}
                {result.success === 1 ? 'asset' : 'assets'} imported.
              </p>
              <p className="text-xs text-emerald-800">
                All rows were validated and committed together with their configured category GL links.
                No capitalisation journals are posted automatically by CSV import.
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={resetUpload}
              className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              Import another file
            </button>
            {(onViewRegister || onClose) && (
              <button
                type="button"
                onClick={onViewRegister ?? onClose}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                View asset register
              </button>
            )}
          </div>
        </div>
      )}

      {isRejected && result && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold">
                Import rejected — 0 fixed assets were imported.
              </p>
              <p className="text-xs text-red-800">
                No changes were saved. Fix the issues below in your CSV file and upload it again.
              </p>
              {result.errors.length > 0 && (
                <ul className="mt-2 max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-xs text-red-800">
                  {result.errors.map((issue, idx) => (
                    <li key={`${issue.row}-${idx}`}>
                      <strong>{formatIssueRowLabel(issue.row)}:</strong> {issue.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {isUncertain && result && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="space-y-1.5">
              <p className="font-semibold">Import outcome uncertain</p>
              <p className="text-xs text-amber-900">
                {result.uncertainMessage ?? FIXED_ASSET_IMPORT_OUTCOME_UNCERTAIN_MESSAGE}
              </p>
              {refreshedAfterUncertain && (
                <p className="text-xs font-medium text-amber-900">
                  Asset register refreshed. Review the register and the validation status below before deciding whether to run a controlled retry.
                </p>
              )}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isRefreshing || isImporting}
              onClick={() => void handleRefreshRegister()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              {isRefreshing ? 'Refreshing asset register…' : 'Refresh asset register'}
            </button>
            {(onViewRegister || onClose) && (
              <button
                type="button"
                onClick={onViewRegister ?? onClose}
                className="rounded-lg border border-amber-300 bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-200"
              >
                Open asset register
              </button>
            )}
          </div>
        </div>
      )}

      {/* Dropzone */}
      {!isImported && (
        <div
          onDragOver={(e) => {
            if (!uploadDisabled) e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (!uploadDisabled) void handleFile(e.dataTransfer.files?.[0]);
          }}
          className={`rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors ${
            uploadDisabled
              ? 'border-gray-200 bg-gray-50 opacity-60'
              : 'border-gray-300 bg-gray-50/60 hover:border-brand-400'
          }`}
        >
          <Upload className="mx-auto mb-2 h-6 w-6 text-brand-500" />
          <label
            htmlFor={inputId}
            className={`text-sm font-semibold ${
              uploadDisabled ? 'cursor-not-allowed text-gray-400' : 'cursor-pointer text-brand-700 hover:underline'
            }`}
          >
            Click to upload or drag &amp; drop CSV file
          </label>
          <input
            id={inputId}
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            disabled={uploadDisabled}
            className="hidden"
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <p className="mt-1 text-xs text-gray-500">.csv files only (up to 1,000 rows per batch)</p>
          {fileName && (
            <p className="mt-2 text-xs font-semibold text-gray-700">
              Selected file: {fileName}
            </p>
          )}
          {isReading && <p className="mt-1 text-xs text-gray-500">Reading CSV file…</p>}
        </div>
      )}

      {readError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          {readError}
        </div>
      )}

      {/* Validation preview */}
      {validation && !isImported && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-700">
              {validation.totalRows} total {validation.totalRows === 1 ? 'row' : 'rows'}
            </span>
            <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              {validCount} valid
            </span>
            <span
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                totalErrorCount > 0 ? 'bg-red-50 text-red-700' : 'bg-gray-100 text-gray-600'
              }`}
            >
              {totalErrorCount} {totalErrorCount === 1 ? 'error' : 'errors'}
            </span>
          </div>

          {totalErrorCount > 0 && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
            >
              <p className="font-semibold">
                Import blocked — fix all {totalErrorCount} {totalErrorCount === 1 ? 'error' : 'errors'} before importing.
              </p>
              <p className="mt-0.5">
                This import is strictly all-or-nothing. Zero assets will be imported while any row or header has an error.
              </p>
            </div>
          )}

          <div className="flex gap-2 border-b border-gray-200">
            <button
              type="button"
              onClick={() => setActiveTab('valid')}
              className={`border-b-2 px-3 py-2 text-xs font-semibold ${
                activeTab === 'valid'
                  ? 'border-brand-600 text-brand-700'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              Valid Rows ({validCount})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('errors')}
              className={`border-b-2 px-3 py-2 text-xs font-semibold ${
                activeTab === 'errors'
                  ? 'border-red-500 text-red-700'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              Errors ({totalErrorCount})
            </button>
          </div>

          {activeTab === 'errors' ? (
            <div className="max-h-72 overflow-auto rounded-xl border border-gray-200">
              {totalErrorCount === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-gray-400">
                  No validation errors.
                </p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-gray-50 text-[11px] uppercase text-gray-500">
                    <tr>
                      <th className="w-24 px-3 py-2">Source Row</th>
                      <th className="px-3 py-2">Asset #</th>
                      <th className="px-3 py-2">Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {validation.fileErrors.map((issue, idx) => (
                      <tr key={`file-${issue.row}-${idx}`} className="bg-red-50/40">
                        <td className="px-3 py-2 font-mono font-medium text-red-700">
                          {formatIssueRowLabel(issue.row)}
                        </td>
                        <td className="px-3 py-2 text-gray-400">—</td>
                        <td className="px-3 py-2 text-red-800">{issue.message}</td>
                      </tr>
                    ))}
                    {validation.invalidRows.flatMap((row) =>
                      row.errors.map((message, idx) => (
                        <tr key={`row-${row.rowNumber}-${idx}`} className="bg-red-50/20">
                          <td className="px-3 py-2 font-mono font-medium text-red-700">
                            Row {row.rowNumber}
                          </td>
                          <td className="px-3 py-2 font-mono text-gray-700">
                            {row.data.asset_number || '—'}
                          </td>
                          <td className="px-3 py-2 text-red-800">{message}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div className="max-h-72 overflow-auto rounded-xl border border-gray-200">
              <table className="w-full min-w-max text-left text-xs">
                <thead className="sticky top-0 bg-gray-50 text-[11px] uppercase text-gray-500">
                  <tr>
                    <th className="px-3 py-2">Row</th>
                    <th className="px-3 py-2">Asset #</th>
                    <th className="px-3 py-2">Name</th>
                    <th className="px-3 py-2">Category</th>
                    <th className="px-3 py-2">Branch</th>
                    <th className="px-3 py-2">Acq. Date</th>
                    <th className="px-3 py-2 text-right">Cost</th>
                    <th className="px-3 py-2 text-right">Accum. Dep.</th>
                    <th className="px-3 py-2">Method</th>
                    <th className="px-3 py-2">Life (yrs)</th>
                    <th className="px-3 py-2">Location</th>
                    <th className="px-3 py-2">Serial #</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {validation.validRows.slice(0, 100).map((row) => {
                    const r = row.resolved!;
                    return (
                      <tr key={row.rowNumber}>
                        <td className="px-3 py-2 font-mono text-gray-500">{row.rowNumber}</td>
                        <td className="px-3 py-2 font-mono text-gray-900">{r.assetNumber}</td>
                        <td className="px-3 py-2 text-gray-900">{r.name}</td>
                        <td className="px-3 py-2 text-gray-700">
                          {r.categoryName}
                          {!r.isDepreciable && (
                            <span className="ml-1.5 rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600">
                              Non-depreciable
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-gray-700">{r.branchLabel}</td>
                        <td className="px-3 py-2 font-mono text-gray-700">{r.acquisitionDate}</td>
                        <td className="px-3 py-2 text-right font-mono text-gray-900">
                          {formatPreviewMwk(r.acquisitionCost)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-gray-700">
                          {formatPreviewMwk(r.accumulatedDepreciation)}
                        </td>
                        <td className="px-3 py-2 text-gray-700">
                          {r.isDepreciable ? r.depreciationMethod.replace(/_/g, ' ') : 'Not depreciated'}
                        </td>
                        <td className="px-3 py-2 text-gray-700">
                          {r.isDepreciable && r.usefulLifeYears != null ? r.usefulLifeYears : '—'}
                        </td>
                        <td className="px-3 py-2 text-gray-700">{r.location ?? '—'}</td>
                        <td className="px-3 py-2 text-gray-700">{r.serialNumber ?? '—'}</td>
                      </tr>
                    );
                  })}
                  {validation.validRows.length === 0 && (
                    <tr>
                      <td colSpan={12} className="px-4 py-6 text-center text-gray-400">
                        {invalidRowCount > 0 || totalErrorCount > 0
                          ? 'No valid rows. Review the Errors tab.'
                          : 'Nothing to show here.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              {validation.validRows.length > 100 && (
                <p className="border-t border-gray-100 bg-gray-50 px-3 py-2 text-center text-[11px] text-gray-500">
                  Showing first 100 of {validation.validRows.length} valid rows. All {validation.validRows.length} rows will be imported together.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Footer actions */}
      {!isImported && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
          <div>
            {fileName && (
              <button
                type="button"
                disabled={isImporting}
                onClick={resetUpload}
                className="text-xs font-medium text-gray-500 hover:text-gray-700 disabled:opacity-50"
              >
                Choose another file
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => void handleImport()}
              className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isImporting && <Loader2 className="h-4 w-4 animate-spin" />}
              {isImporting
                ? 'Importing fixed assets…'
                : isUncertain && refreshedAfterUncertain
                  ? `Retry import (${validCount} ${validCount === 1 ? 'asset' : 'assets'})`
                  : `Import ${validCount} ${validCount === 1 ? 'Asset' : 'Assets'}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface ImportFixedAssetsModalProps {
  isOpen: boolean;
  onClose: () => void;
  businessId: string;
  canWrite: boolean;
  role: string | null | undefined;
  membershipBranchId: string | null | undefined;
}

export function ImportFixedAssetsModal({
  isOpen,
  onClose,
  businessId,
  canWrite,
  role,
  membershipBranchId,
}: ImportFixedAssetsModalProps) {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-fixed-assets-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-brand-600" />
            <h2 id="import-fixed-assets-modal-title" className="text-base font-bold text-gray-900">
              Import Fixed Assets from CSV
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close fixed asset CSV import"
            onClick={onClose}
            className="rounded-xl p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          <FixedAssetImportWorkflow
            businessId={businessId}
            canWrite={canWrite}
            role={role}
            membershipBranchId={membershipBranchId}
            onClose={onClose}
            inputId="assets-page-fixed-asset-csv-file"
          />
        </div>
      </div>
    </div>
  );
}

export default ImportFixedAssetsModal;
