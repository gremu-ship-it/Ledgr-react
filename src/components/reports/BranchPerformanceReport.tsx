import { formatMwkDetailed } from '@/lib/formatters';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { fetchAllRows } from '@/lib/paginateQuery';
import {
  AlertTriangle,
  BarChart3,
  BedDouble,
  Building2,
  ChevronDown,
  FolderTree,
  Table2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { repos } from '@/lib/repositories';
import { useAppStore } from '@/store/useAppStore';
import { isHealthcareBusiness } from '@/lib/healthcare/access';
import type { AccountSubtype } from '@/dal/types/database';
import { ReportExportButtons } from './ReportExportButtons';
import { downloadFile, generateCSV, reportFilename } from '@/lib/reports/export';
import { printElementRef } from '@/services/reportPrintService';
import {
  buildBranchPerformance,
  UNASSIGNED_BRANCH_ID,
  type AccountBreakdown,
  type BranchPerformanceRow,
  type BranchRef,
  type JournalLineForBranchReport,
} from '@/lib/branchPerformance';
import {
  buildDepartmentPerformance,
  UNASSIGNED_DEPARTMENT_ID,
  type DepartmentPerformanceRow,
  type DepartmentRef,
  type JournalLineForDepartmentReport,
} from '@/lib/departmentPerformance';

type PerformanceDimension = 'branches' | 'departments';

const EMPTY_BRANCH_PERFORMANCE_ROWS: BranchPerformanceRow[] = [];
const EMPTY_DEPARTMENT_PERFORMANCE_ROWS: DepartmentPerformanceRow[] = [];

function formatCompactMwk(amount: number): string {
  const abs = Math.abs(amount);
  if (abs >= 1_000_000_000) return `MK ${(amount / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `MK ${(amount / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `MK ${(amount / 1_000).toFixed(1)}K`;
  return `MK ${amount.toFixed(0)}`;
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)}%`;
}

function periodLabel(periodStart: string, periodEnd: string): string {
  const from = new Date(periodStart).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const to = new Date(periodEnd).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${from} to ${to}`;
}

const SUBTYPE_LABELS: Record<AccountSubtype, string> = {
  current_asset: 'Current Assets',
  contra_ar: 'accounting.accountSubtypes.contraAr',
  non_current_asset: 'Non-Current Assets',
  fixed_asset: 'Fixed Assets',
  current_liability: 'Current Liabilities',
  non_current_liability: 'Non-Current Liabilities',
  share_capital: 'Share Capital',
  retained_earnings: 'Retained Earnings',
  reserves: 'Reserves',
  revenue: 'Revenue',
  other_income: 'Other Income',
  cost_of_sales: 'Cost of Sales',
  operating_expense: 'Operating Expenses',
  finance_cost: 'Finance Costs',
  tax_expense: 'Tax Expense',
  depreciation_amortisation: 'Depreciation & Amortisation',
};

function SummaryCard({
  label,
  value,
  helper,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  helper: string;
  tone?: 'neutral' | 'good' | 'bad';
}) {
  const Icon = tone === 'bad' ? TrendingDown : tone === 'good' ? TrendingUp : BarChart3;
  const colour = tone === 'bad' ? 'text-red-600 bg-red-50' : tone === 'good' ? 'text-emerald-600 bg-emerald-50' : 'text-brand-600 bg-brand-50';

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-400">{label}</p>
        <div className={`flex h-8 w-8 items-center justify-center rounded-xl ${colour}`}>
          <Icon className="h-4 w-4" />
        </div>
      </div>
      <p className={`mt-3 text-xl font-bold ${tone === 'bad' ? 'text-red-600' : 'text-gray-900'}`}>{value}</p>
      <p className="mt-1 text-xs text-gray-500">{helper}</p>
    </div>
  );
}

function BranchPerformanceTable({ rows, selectedBranchId, onSelect }: {
  rows: BranchPerformanceRow[];
  selectedBranchId: string;
  onSelect: (branchId: string) => void;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
      <div className="border-b border-gray-200 px-6 py-4">
        <h2 className="text-base font-semibold text-gray-900">Branch comparison</h2>
        <p className="text-xs text-gray-600">Revenue, costs and profitability by branch</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
            <tr>
              <th scope="col" className="px-4 py-3 text-left">Branch</th>
              <th scope="col" className="px-4 py-3 text-right">Revenue</th>
              <th scope="col" className="hidden md:table-cell px-4 py-3 text-right">Cost of Sales</th>
              <th scope="col" className="px-4 py-3 text-right">Gross Profit</th>
              <th scope="col" className="hidden lg:table-cell px-4 py-3 text-right">Expenses</th>
              <th scope="col" className="px-4 py-3 text-right">Net Profit</th>
              <th scope="col" className="hidden sm:table-cell px-4 py-3 text-right">Net Margin</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((row) => {
              const isSelected = row.branchId === selectedBranchId;
              const totalExpenses = row.operatingExpenses + row.depreciationAmortisation + row.financeCosts + row.taxExpense;
              return (
                <tr
                  key={row.branchId}
                  onClick={() => onSelect(row.branchId)}
                  className={`cursor-pointer transition-colors ${isSelected ? 'bg-brand-50' : 'hover:bg-gray-50'}`}
                >
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gray-100 text-gray-500">
                        <Building2 className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="font-semibold text-gray-900">{row.branchName}</p>
                        <p className="text-xs text-gray-600">
                          {row.branchCode ? `${row.branchCode} · ` : ''}{row.location ?? 'No location'}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right font-medium text-gray-900">{formatMwkDetailed(row.revenue)}</td>
                  <td className="hidden md:table-cell px-4 py-3 text-right text-gray-600">{formatMwkDetailed(row.costOfSales)}</td>
                  <td className="px-4 py-3 text-right font-medium text-gray-900">{formatMwkDetailed(row.grossProfit)}</td>
                  <td className="hidden lg:table-cell px-4 py-3 text-right text-gray-600">{formatMwkDetailed(totalExpenses)}</td>
                  <td className={`px-4 py-3 text-right font-semibold ${row.netProfit < 0 ? 'text-red-600' : 'text-brand-600'}`}>
                    {formatMwkDetailed(row.netProfit)}
                  </td>
                  <td className={`hidden sm:table-cell px-4 py-3 text-right font-medium ${(row.netMargin ?? 0) < 0 ? 'text-red-600' : 'text-gray-600'}`}>
                    {formatPercent(row.netMargin)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DepartmentPerformanceTable({
  rows,
  selectedDepartmentId,
  onSelect,
}: {
  rows: DepartmentPerformanceRow[];
  selectedDepartmentId: string;
  onSelect: (departmentId: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
      <div className="border-b border-gray-200 px-6 py-4">
        <h2 className="text-base font-semibold text-gray-900">
          {t('reports.departmentPerformance.tableTitle')}
        </h2>
        <p className="text-xs text-gray-600">
          {t('reports.departmentPerformance.tableSubtitle')}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-medium uppercase tracking-wide text-gray-500">
            <tr>
              <th scope="col" className="px-4 py-3 text-left">{t('reports.departmentPerformance.columnUnit')}</th>
              <th scope="col" className="px-4 py-3 text-right">{t('reports.branchPerformanceCsv.revenue')}</th>
              <th scope="col" className="hidden md:table-cell px-4 py-3 text-right">{t('reports.branchPerformanceCsv.costOfSales')}</th>
              <th scope="col" className="px-4 py-3 text-right">{t('reports.branchPerformanceCsv.grossProfit')}</th>
              <th scope="col" className="hidden lg:table-cell px-4 py-3 text-right">{t('reports.departmentPerformance.columnExpenses')}</th>
              <th scope="col" className="px-4 py-3 text-right">{t('reports.branchPerformanceCsv.netProfit')}</th>
              <th scope="col" className="hidden sm:table-cell px-4 py-3 text-right">{t('reports.departmentPerformance.columnNetMargin')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((row) => {
              const isSelected = row.departmentId === selectedDepartmentId;
              const isParentRollup = row.childCount > 0;
              const totalExpenses =
                row.rolledUpOperatingExpenses +
                row.rolledUpDepreciationAmortisation +
                row.rolledUpFinanceCosts +
                row.rolledUpTaxExpense;
              const indentPx = Math.min(row.depth, 4) * 20;

              return (
                <tr
                  key={row.departmentId}
                  onClick={() => onSelect(row.departmentId)}
                  className={`cursor-pointer transition-colors ${isSelected ? 'bg-brand-50' : 'hover:bg-gray-50'}`}
                >
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3" style={{ paddingLeft: `${indentPx}px` }}>
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-gray-500">
                        {row.centreType === 'ward' ? (
                          <BedDouble className="h-4 w-4 text-sky-600" />
                        ) : (
                          <FolderTree className="h-4 w-4" />
                        )}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-gray-900">
                            {row.depth > 0 ? '↳ ' : ''}{row.departmentName}
                          </p>
                          {row.departmentId !== UNASSIGNED_DEPARTMENT_ID ? (
                            <span className="rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-[10px] font-semibold text-gray-600">
                              {t(`pages.departments.centreTypes.${row.centreType}`)}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-gray-600">
                          {[
                            row.costCentre ? `CC: ${row.costCentre}` : row.departmentCode,
                            row.parentDepartmentName ? `Under ${row.parentDepartmentName}` : null,
                            row.linkedWardNames.length > 0
                              ? `Ward: ${row.linkedWardNames.join(', ')}`
                              : null,
                            isParentRollup
                              ? t('reports.departmentPerformance.rolledUpUnits', { count: row.childCount })
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right font-medium text-gray-900">
                    {formatMwkDetailed(row.rolledUpRevenue)}
                  </td>
                  <td className="hidden md:table-cell px-4 py-3 text-right text-gray-600">
                    {formatMwkDetailed(row.rolledUpCostOfSales)}
                  </td>
                  <td className="px-4 py-3 text-right font-medium text-gray-900">
                    {formatMwkDetailed(row.rolledUpGrossProfit)}
                  </td>
                  <td className="hidden lg:table-cell px-4 py-3 text-right text-gray-600">
                    {formatMwkDetailed(totalExpenses)}
                  </td>
                  <td className={`px-4 py-3 text-right font-semibold ${row.rolledUpNetProfit < 0 ? 'text-red-600' : 'text-brand-600'}`}>
                    {formatMwkDetailed(row.rolledUpNetProfit)}
                  </td>
                  <td className={`hidden sm:table-cell px-4 py-3 text-right font-medium ${(row.rolledUpNetMargin ?? 0) < 0 ? 'text-red-600' : 'text-gray-600'}`}>
                    {formatPercent(row.rolledUpNetMargin)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SelectedBranchDetails({ row }: { row: BranchPerformanceRow }) {
  const { t } = useTranslation();
  const grouped = row.accountBreakdown.reduce<Record<string, AccountBreakdown[]>>((acc, line) => {
    const label = line.subtype === 'contra_ar'
      ? t(SUBTYPE_LABELS[line.subtype])
      : SUBTYPE_LABELS[line.subtype];
    acc[label] = acc[label] ?? [];
    acc[label].push(line);
    return acc;
  }, {});

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-4">
        <div>
          <h2 className="text-base font-semibold text-gray-900">{row.branchName} performance detail</h2>
          <p className="mt-1 text-xs text-gray-600">Account-level profit or loss lines assigned to this branch.</p>
        </div>
        <div className="rounded-xl bg-gray-50 px-3 py-2 text-right">
          <p className="text-xs text-gray-600">Net Profit</p>
          <p className={`text-sm font-bold ${row.netProfit < 0 ? 'text-red-600' : 'text-gray-900'}`}>{formatMwkDetailed(row.netProfit)}</p>
        </div>
      </div>

      {row.accountBreakdown.length === 0 ? (
        <div className="flex min-h-[18vh] flex-col items-center justify-center gap-2 text-center">
          <Table2 className="h-8 w-8 text-gray-300" />
          <p className="text-sm text-gray-500">No P&amp;L activity was posted to this branch in the selected period.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {Object.entries(grouped).map(([label, lines]) => (
            <div key={label}>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</p>
              <div className="overflow-hidden rounded-xl border border-gray-100">
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-gray-100">
                    {lines.map((line) => (
                      <tr key={line.key}>
                        <td className="px-3 py-2 font-mono text-xs text-gray-600">{line.code}</td>
                        <td className="px-3 py-2 text-gray-700">{line.name}</td>
                        <td className="px-3 py-2 text-right font-medium text-gray-900">{formatMwkDetailed(line.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SelectedDepartmentDetails({ row }: { row: DepartmentPerformanceRow }) {
  const { t } = useTranslation();
  const grouped = row.accountBreakdown.reduce<Record<string, AccountBreakdown[]>>((acc, line) => {
    const label = line.subtype === 'contra_ar'
      ? t(SUBTYPE_LABELS[line.subtype])
      : SUBTYPE_LABELS[line.subtype];
    acc[label] = acc[label] ?? [];
    acc[label].push(line);
    return acc;
  }, {});

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-4">
        <div>
          <h2 className="text-base font-semibold text-gray-900">
            {row.departmentName} {t('reports.departmentPerformance.detailSuffix')}
          </h2>
          <p className="mt-1 text-xs text-gray-600">
            {row.childCount > 0
              ? t('reports.departmentPerformance.detailHintRollup', {
                  direct: formatMwkDetailed(row.netProfit),
                  rolledUp: formatMwkDetailed(row.rolledUpNetProfit),
                })
              : t('reports.departmentPerformance.detailHint')}
          </p>
        </div>
        <div className="rounded-xl bg-gray-50 px-3 py-2 text-right">
          <p className="text-xs text-gray-600">
            {row.childCount > 0
              ? t('reports.departmentPerformance.rolledUpNetProfit')
              : t('reports.branchPerformanceCsv.netProfit')}
          </p>
          <p className={`text-sm font-bold ${row.rolledUpNetProfit < 0 ? 'text-red-600' : 'text-gray-900'}`}>
            {formatMwkDetailed(row.rolledUpNetProfit)}
          </p>
        </div>
      </div>

      {row.accountBreakdown.length === 0 ? (
        <div className="flex min-h-[18vh] flex-col items-center justify-center gap-2 text-center">
          <Table2 className="h-8 w-8 text-gray-300" />
          <p className="text-sm text-gray-500">
            {row.childCount > 0
              ? t('reports.departmentPerformance.noDirectActivityRollup')
              : t('reports.departmentPerformance.noActivityForUnit')}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {Object.entries(grouped).map(([label, lines]) => (
            <div key={label}>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</p>
              <div className="overflow-hidden rounded-xl border border-gray-100">
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-gray-100">
                    {lines.map((line) => (
                      <tr key={line.key}>
                        <td className="px-3 py-2 font-mono text-xs text-gray-600">{line.code}</td>
                        <td className="px-3 py-2 text-gray-700">{line.name}</td>
                        <td className="px-3 py-2 text-right font-medium text-gray-900">{formatMwkDetailed(line.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function BranchPerformanceReport({
  businessId,
  periodStart,
  periodEnd,
  standalone = false,
}: {
  businessId: string;
  periodStart: string;
  periodEnd: string;
  standalone?: boolean;
}) {
  const { t } = useTranslation();
  const currentBusiness = useAppStore((state) => state.currentBusiness?.business ?? null);
  const healthcareMode = isHealthcareBusiness(currentBusiness);
  const [dimension, setDimension] = useState<PerformanceDimension>(
    healthcareMode ? 'departments' : 'branches',
  );
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [selectedDepartmentId, setSelectedDepartmentId] = useState<string>('');
  // One ref for every branch of this render: each return renders a single root.
  const reportContentRef = useRef<HTMLDivElement>(null);

  const handlePrint = () => printElementRef(reportContentRef.current, {
    title:
      dimension === 'departments'
        ? t('reports.departmentPerformance.title')
        : t('reports.branchPerformance'),
    subtitle: periodLabel(periodStart, periodEnd),
    orientation: 'landscape',
  });

  const { data, isLoading, error } = useQuery({
    queryKey: [
      dimension === 'departments' ? 'department_performance' : 'branch_performance',
      businessId,
      periodStart,
      periodEnd,
    ],
    queryFn: async () => {
      if (dimension === 'departments') {
        const [departments, lines, wardsResult] = await Promise.all([
          repos.department.findByBusiness(businessId),
          fetchAllRows<JournalLineForDepartmentReport>(
            repos.journal.db
              .from('journal_lines')
              .select(`
                department_id,
                is_debit,
                amount_base,
                accounts!inner(id, code, name, account_subtype, normal_balance),
                journal_entries!inner(department_id, entry_date, status, business_id, reversal_of)
              `)
              .eq('business_id', businessId)
              .eq('journal_entries.business_id', businessId)
              .gte('journal_entries.entry_date', periodStart)
              .lte('journal_entries.entry_date', periodEnd)
              .in('journal_entries.status', ['posted', 'reversed'])
              .neq('journal_entries.status', 'reversed')
              .is('journal_entries.reversal_of', null),
          ),
          healthcareMode
            ? (repos.journal.db as unknown as SupabaseClient)
                .from('hospital_wards')
                .select('name, department_id')
                .eq('business_id', businessId)
                .not('department_id', 'is', null)
            : Promise.resolve({ data: [] as Array<{ name: string; department_id: string | null }> }),
        ]);

        const wardNamesByDept = new Map<string, string[]>();
        for (const ward of (wardsResult.data ?? []) as Array<{ name: string; department_id: string | null }>) {
          if (!ward.department_id) continue;
          const bucket = wardNamesByDept.get(ward.department_id) ?? [];
          bucket.push(ward.name);
          wardNamesByDept.set(ward.department_id, bucket);
        }

        const deptRefs: DepartmentRef[] = departments.map((dept) => ({
          id: dept.id,
          name: dept.name,
          code: dept.code,
          cost_centre: dept.cost_centre,
          centre_type: dept.centre_type,
          parent_department_id: dept.parent_department_id,
          branch_id: dept.branch_id,
          is_active: dept.is_active,
          linked_ward_names: wardNamesByDept.get(dept.id) ?? [],
        }));

        return {
          departments: deptRefs,
          departmentRows: buildDepartmentPerformance(deptRefs, lines),
        };
      }

      const [branches, lines] = await Promise.all([
        repos.branch.findByBusiness(businessId),
        fetchAllRows<JournalLineForBranchReport>(
          repos.journal.db
            .from('journal_lines')
            .select(`
              branch_id,
              is_debit,
              amount_base,
              accounts!inner(id, code, name, account_subtype, normal_balance),
              journal_entries!inner(branch_id, entry_date, status, business_id, reversal_of)
            `)
            .eq('business_id', businessId)
            .eq('journal_entries.business_id', businessId)
            .gte('journal_entries.entry_date', periodStart)
            .lte('journal_entries.entry_date', periodEnd)
            .in('journal_entries.status', ['posted', 'reversed'])
            .neq('journal_entries.status', 'reversed')
            .is('journal_entries.reversal_of', null),
        ),
      ]);

      return {
        branches: branches as BranchRef[],
        rows: buildBranchPerformance(branches as BranchRef[], lines),
      };
    },
    staleTime: 5 * 60_000,
    enabled: Boolean(businessId && periodStart && periodEnd),
  });

  const rows = data?.rows ?? EMPTY_BRANCH_PERFORMANCE_ROWS;
  const departmentRows = data?.departmentRows ?? EMPTY_DEPARTMENT_PERFORMANCE_ROWS;

  const selectedRow = useMemo(() => {
    if (rows.length === 0) return null;
    return rows.find((row) => row.branchId === selectedBranchId) ?? rows[0];
  }, [rows, selectedBranchId]);

  const selectedDepartmentRow = useMemo(() => {
    if (departmentRows.length === 0) return null;
    return (
      departmentRows.find((row) => row.departmentId === selectedDepartmentId) ??
      departmentRows[0]
    );
  }, [departmentRows, selectedDepartmentId]);

  const totals = useMemo(() => rows.reduce(
    (acc, row) => ({
      revenue: acc.revenue + row.revenue,
      grossProfit: acc.grossProfit + row.grossProfit,
      netProfit: acc.netProfit + row.netProfit,
    }),
    { revenue: 0, grossProfit: 0, netProfit: 0 },
  ), [rows]);

  // Direct totals across all departments (avoid double-counting child + parent rollups).
  const departmentTotals = useMemo(() => departmentRows.reduce(
    (acc, row) => ({
      revenue: acc.revenue + row.revenue,
      otherIncome: acc.otherIncome + row.otherIncome,
      costOfSales: acc.costOfSales + row.costOfSales,
      operatingExpenses: acc.operatingExpenses + row.operatingExpenses,
      depreciationAmortisation: acc.depreciationAmortisation + row.depreciationAmortisation,
      financeCosts: acc.financeCosts + row.financeCosts,
      taxExpense: acc.taxExpense + row.taxExpense,
      grossProfit: acc.grossProfit + row.grossProfit,
      netProfit: acc.netProfit + row.netProfit,
    }),
    {
      revenue: 0,
      otherIncome: 0,
      costOfSales: 0,
      operatingExpenses: 0,
      depreciationAmortisation: 0,
      financeCosts: 0,
      taxExpense: 0,
      grossProfit: 0,
      netProfit: 0,
    },
  ), [departmentRows]);

  const bestBranch = rows
    .filter((row) => row.branchId !== UNASSIGNED_BRANCH_ID && row.accountBreakdown.length > 0)
    .sort((a, b) => b.netProfit - a.netProfit)[0] ?? null;

  const bestDepartment = departmentRows
    .filter(
      (row) =>
        row.departmentId !== UNASSIGNED_DEPARTMENT_ID &&
        (row.accountBreakdown.length > 0 || row.childCount > 0),
    )
    .sort((a, b) => b.rolledUpNetProfit - a.rolledUpNetProfit)[0] ?? null;

  const chartData =
    dimension === 'departments'
      ? departmentRows.map((row) => ({
          name: row.costCentre ?? row.departmentCode ?? row.departmentName,
          Revenue: row.rolledUpRevenue,
          'Gross Profit': row.rolledUpGrossProfit,
          'Net Profit': row.rolledUpNetProfit,
        }))
      : rows.map((row) => ({
          name: row.branchCode ?? row.branchName,
          Revenue: row.revenue,
          'Gross Profit': row.grossProfit,
          'Net Profit': row.netProfit,
        }));

  const handleExportCSV = () => {
    if (dimension === 'departments') {
      const headers = [
        t('reports.departmentPerformance.csvUnit'),
        t('reports.departmentPerformance.csvType'),
        t('reports.departmentPerformance.csvCostCentre'),
        t('reports.departmentPerformance.csvParent'),
        t('reports.branchPerformanceCsv.revenue'),
        t('reports.branchPerformanceCsv.otherIncome'),
        t('reports.branchPerformanceCsv.costOfSales'),
        t('reports.branchPerformanceCsv.grossProfit'),
        t('reports.branchPerformanceCsv.operatingExpenses'),
        t('reports.branchPerformanceCsv.depreciationAmortisation'),
        t('reports.branchPerformanceCsv.financeCosts'),
        t('reports.branchPerformanceCsv.taxExpense'),
        t('reports.branchPerformanceCsv.netProfit'),
        t('reports.branchPerformanceCsv.grossMarginPercent'),
        t('reports.branchPerformanceCsv.netMarginPercent'),
      ];
      const csvRows: (string | number | null)[][] = departmentRows.map((row) => [
        row.departmentName,
        row.centreType,
        row.costCentre,
        row.parentDepartmentName,
        row.rolledUpRevenue,
        row.rolledUpOtherIncome,
        row.rolledUpCostOfSales,
        row.rolledUpGrossProfit,
        row.rolledUpOperatingExpenses,
        row.rolledUpDepreciationAmortisation,
        row.rolledUpFinanceCosts,
        row.rolledUpTaxExpense,
        row.rolledUpNetProfit,
        row.rolledUpGrossMargin,
        row.rolledUpNetMargin,
      ]);
      const totalIncome = departmentTotals.revenue + departmentTotals.otherIncome;
      csvRows.push([
        t('reports.shared.total'),
        null,
        null,
        null,
        departmentTotals.revenue,
        departmentTotals.otherIncome,
        departmentTotals.costOfSales,
        departmentTotals.grossProfit,
        departmentTotals.operatingExpenses,
        departmentTotals.depreciationAmortisation,
        departmentTotals.financeCosts,
        departmentTotals.taxExpense,
        departmentTotals.netProfit,
        departmentTotals.revenue ? (departmentTotals.grossProfit / departmentTotals.revenue) * 100 : null,
        totalIncome ? (departmentTotals.netProfit / totalIncome) * 100 : null,
      ]);
      downloadFile(
        generateCSV(headers, csvRows),
        reportFilename('department-cost-centre-performance', periodStart, periodEnd),
        'text/csv;charset=utf-8',
      );
      return;
    }

    const headers = [
      t('reports.branchPerformanceCsv.branch'),
      t('reports.branchPerformanceCsv.location'),
      t('reports.branchPerformanceCsv.revenue'),
      t('reports.branchPerformanceCsv.otherIncome'),
      t('reports.branchPerformanceCsv.costOfSales'),
      t('reports.branchPerformanceCsv.grossProfit'),
      t('reports.branchPerformanceCsv.operatingExpenses'),
      t('reports.branchPerformanceCsv.depreciationAmortisation'),
      t('reports.branchPerformanceCsv.financeCosts'),
      t('reports.branchPerformanceCsv.taxExpense'),
      t('reports.branchPerformanceCsv.netProfit'),
      t('reports.branchPerformanceCsv.grossMarginPercent'),
      t('reports.branchPerformanceCsv.netMarginPercent'),
    ];
    const csvRows: (string | number | null)[][] = rows.map((row) => [
      row.branchName,
      row.location,
      row.revenue,
      row.otherIncome,
      row.costOfSales,
      row.grossProfit,
      row.operatingExpenses,
      row.depreciationAmortisation,
      row.financeCosts,
      row.taxExpense,
      row.netProfit,
      row.grossMargin,
      row.netMargin,
    ]);
    const totalIncome = rows.reduce((sum, row) => sum + row.revenue + row.otherIncome, 0);
    csvRows.push([
      t('reports.shared.total'),
      null,
      totals.revenue,
      rows.reduce((sum, row) => sum + row.otherIncome, 0),
      rows.reduce((sum, row) => sum + row.costOfSales, 0),
      totals.grossProfit,
      rows.reduce((sum, row) => sum + row.operatingExpenses, 0),
      rows.reduce((sum, row) => sum + row.depreciationAmortisation, 0),
      rows.reduce((sum, row) => sum + row.financeCosts, 0),
      rows.reduce((sum, row) => sum + row.taxExpense, 0),
      totals.netProfit,
      totals.revenue ? (totals.grossProfit / totals.revenue) * 100 : null,
      totalIncome ? (totals.netProfit / totalIncome) * 100 : null,
    ]);
    downloadFile(
      generateCSV(headers, csvRows),
      reportFilename('branch-performance', periodStart, periodEnd),
      'text/csv;charset=utf-8',
    );
  };

  const dimensionToggle = (
    <div className="inline-flex rounded-xl border border-gray-200 bg-gray-50 p-1">
      <button
        type="button"
        onClick={() => setDimension('departments')}
        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
          dimension === 'departments'
            ? 'bg-white text-brand-700 shadow-sm'
            : 'text-gray-600 hover:text-gray-900'
        }`}
      >
        {t('reports.departmentPerformance.tabCostCentres')}
      </button>
      <button
        type="button"
        onClick={() => setDimension('branches')}
        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
          dimension === 'branches'
            ? 'bg-white text-brand-700 shadow-sm'
            : 'text-gray-600 hover:text-gray-900'
        }`}
      >
        {t('reports.departmentPerformance.tabBranches')}
      </button>
    </div>
  );

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[...Array(8)].map((_, i) => <div key={i} className="h-12 animate-pulse rounded bg-gray-100" />)}
      </div>
    );
  }

  if (error) {
    return (
      <div ref={reportContentRef} className="flex min-h-[30vh] flex-col items-center justify-center gap-2 text-center">
        <AlertTriangle className="h-8 w-8 text-red-400" />
        <p className="text-sm text-gray-500">Could not load performance report.</p>
        {standalone && <ReportExportButtons onExportCSV={handleExportCSV} onExportPDF={handlePrint} disabled />}
      </div>
    );
  }

  if (dimension === 'departments') {
    const hasDepartments = (data?.departments?.length ?? 0) > 0;
    const hasActivity = departmentRows.some((row) => row.accountBreakdown.length > 0);

    if (!hasDepartments) {
      return (
        <div ref={reportContentRef} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {dimensionToggle}
            {standalone && <ReportExportButtons onExportCSV={handleExportCSV} onExportPDF={handlePrint} disabled />}
          </div>
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center">
            <FolderTree className="mx-auto h-10 w-10 text-gray-300" />
            <h2 className="mt-3 text-base font-semibold text-gray-900">
              {t('reports.departmentPerformance.emptySetupTitle')}
            </h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">
              {t('reports.departmentPerformance.emptySetupDescription')}
            </p>
          </div>
        </div>
      );
    }

    if (departmentRows.length === 0 || !hasActivity) {
      return (
        <div ref={reportContentRef} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {dimensionToggle}
            {standalone && <ReportExportButtons onExportCSV={handleExportCSV} onExportPDF={handlePrint} />}
          </div>
          <div className="rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm">
            <BarChart3 className="mx-auto h-10 w-10 text-gray-300" />
            <h2 className="mt-3 text-base font-semibold text-gray-900">
              {t('reports.departmentPerformance.emptyActivityTitle')}
            </h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">
              {t('reports.departmentPerformance.emptyActivityDescription')}
            </p>
          </div>
        </div>
      );
    }

    return (
      <div ref={reportContentRef} className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {dimensionToggle}
          {standalone && <ReportExportButtons onExportCSV={handleExportCSV} onExportPDF={handlePrint} />}
        </div>

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <SummaryCard
            label={t('reports.departmentPerformance.totalRevenue')}
            value={formatMwkDetailed(departmentTotals.revenue)}
            helper={periodLabel(periodStart, periodEnd)}
          />
          <SummaryCard
            label="Gross profit"
            value={formatMwkDetailed(departmentTotals.grossProfit)}
            helper={`${formatPercent(departmentTotals.revenue ? (departmentTotals.grossProfit / departmentTotals.revenue) * 100 : null)} gross margin`}
            tone={departmentTotals.grossProfit < 0 ? 'bad' : 'good'}
          />
          <SummaryCard
            label="Net profit"
            value={formatMwkDetailed(departmentTotals.netProfit)}
            helper={t('reports.departmentPerformance.acrossAllUnits')}
            tone={departmentTotals.netProfit < 0 ? 'bad' : 'good'}
          />
          <SummaryCard
            label={t('reports.departmentPerformance.topUnit')}
            value={bestDepartment?.departmentName ?? '—'}
            helper={
              bestDepartment
                ? `${formatMwkDetailed(bestDepartment.rolledUpNetProfit)} net profit`
                : t('reports.departmentPerformance.noProfitableUnit')
            }
            tone="neutral"
          />
        </div>

        <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900">
                {t('reports.departmentPerformance.chartTitle')}
              </h2>
              <p className="text-xs text-gray-600">
                {t('reports.departmentPerformance.chartSubtitle')}
              </p>
            </div>
            <div className="flex items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-600">
              <ChevronDown className="h-4 w-4 text-gray-400" />
              {t('reports.departmentPerformance.sortedHierarchy')}
            </div>
          </div>
          <div
            className="h-80"
            role="img"
            aria-label={`Bar chart comparing cost centre performance across ${departmentRows.length} units.`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 10, right: 20, left: 10, bottom: 10 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 12 }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12 }} tickFormatter={formatCompactMwk} />
                <Tooltip formatter={(value) => formatMwkDetailed(Number(value))} />
                <Legend />
                <Bar dataKey="Revenue" fill="#3b82f6" radius={[6, 6, 0, 0]} />
                <Bar dataKey="Gross Profit" fill="#0E7C5A" radius={[6, 6, 0, 0]} />
                <Bar dataKey="Net Profit" fill="#7c3aed" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <DepartmentPerformanceTable
          rows={departmentRows}
          selectedDepartmentId={selectedDepartmentRow?.departmentId ?? ''}
          onSelect={setSelectedDepartmentId}
        />

        {selectedDepartmentRow && <SelectedDepartmentDetails row={selectedDepartmentRow} />}
      </div>
    );
  }

  if (!data || !data.branches || data.branches.length === 0) {
    return (
      <div ref={reportContentRef} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {dimensionToggle}
          {standalone && <ReportExportButtons onExportCSV={handleExportCSV} onExportPDF={handlePrint} disabled />}
        </div>
        <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center">
          <Building2 className="mx-auto h-10 w-10 text-gray-300" />
          <h2 className="mt-3 text-base font-semibold text-gray-900">No branches set up yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">
            Create branches first, then assign income and expenses to a branch to monitor performance by selling point or campus.
          </p>
        </div>
      </div>
    );
  }

  if (rows.length === 0 || rows.every((row) => row.accountBreakdown.length === 0)) {
    return (
      <div ref={reportContentRef} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {dimensionToggle}
          {standalone && <ReportExportButtons onExportCSV={handleExportCSV} onExportPDF={handlePrint} />}
        </div>
        <div className="rounded-2xl border border-gray-200 bg-white p-8 text-center shadow-sm">
          <BarChart3 className="mx-auto h-10 w-10 text-gray-300" />
          <h2 className="mt-3 text-base font-semibold text-gray-900">No branch activity for this period</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">
            Branch reports use posted journal entries from income and expense transactions that have a branch selected.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div ref={reportContentRef} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {dimensionToggle}
        {standalone && <ReportExportButtons onExportCSV={handleExportCSV} onExportPDF={handlePrint} />}
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <SummaryCard label="Total branch revenue" value={formatMwkDetailed(totals.revenue)} helper={periodLabel(periodStart, periodEnd)} />
        <SummaryCard label="Gross profit" value={formatMwkDetailed(totals.grossProfit)} helper={`${formatPercent(totals.revenue ? (totals.grossProfit / totals.revenue) * 100 : null)} gross margin`} tone={totals.grossProfit < 0 ? 'bad' : 'good'} />
        <SummaryCard label="Net profit" value={formatMwkDetailed(totals.netProfit)} helper="Across all reported branches" tone={totals.netProfit < 0 ? 'bad' : 'good'} />
        <SummaryCard label="Top branch" value={bestBranch?.branchName ?? '—'} helper={bestBranch ? `${formatMwkDetailed(bestBranch.netProfit)} net profit` : 'No profitable branch yet'} tone="neutral" />
      </div>

      <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Performance chart</h2>
            <p className="text-xs text-gray-600">Compare revenue, gross profit and net profit side by side.</p>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-sm text-gray-600">
            <ChevronDown className="h-4 w-4 text-gray-400" />
            Sorted by net profit
          </div>
        </div>
        <div
          className="h-80"
          role="img"
          aria-label={`Bar chart comparing branch performance across ${rows.length} branch${rows.length === 1 ? '' : 'es'}. Sorted by net profit. ${rows.map((r) => `${r.branchName}: revenue ${formatMwkDetailed(r.revenue)}, net profit ${formatMwkDetailed(r.netProfit)}`).join('. ')}`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 10, right: 20, left: 10, bottom: 10 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 12 }} />
              <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12 }} tickFormatter={formatCompactMwk} />
              <Tooltip formatter={(value) => formatMwkDetailed(Number(value))} />
              <Legend />
              <Bar dataKey="Revenue" fill="#3b82f6" radius={[6, 6, 0, 0]} />
              <Bar dataKey="Gross Profit" fill="#0E7C5A" radius={[6, 6, 0, 0]} />
              <Bar dataKey="Net Profit" fill="#7c3aed" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <BranchPerformanceTable
        rows={rows}
        selectedBranchId={selectedRow?.branchId ?? ''}
        onSelect={setSelectedBranchId}
      />

      {selectedRow && <SelectedBranchDetails row={selectedRow} />}
    </div>
  );
}
