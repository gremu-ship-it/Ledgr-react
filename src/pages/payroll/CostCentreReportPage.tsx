import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChartPie, Lock, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { TableSkeleton } from '@/components/ui/Skeleton';
import { ReportExportButtons } from '@/components/reports/ReportExportButtons';
import { repos } from '@/lib/repositories';
import { useAppStore } from '@/store/useAppStore';
import { usePermissions } from '@/hooks/usePermissions';
import { downloadFile, generateCSV, reportFilename } from '@/lib/reports/export';
import { printElementRef } from '@/services/reportPrintService';
import {
  ALL_FILTER,
  UNASSIGNED_BRANCH_ID,
  UNASSIGNED_DEPARTMENT_ID,
  UNASSIGNED_FILTER,
  buildCostCentreReport,
  costCentreFilterOptions,
} from '@/lib/payroll/costCentreReport';
import { asRow, formatDate, text } from './employeeUtils';
import { formatPayPeriod, formatPayRunMoney } from './payRunUtils';

const selectClassName =
  'h-10 min-w-44 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

function formatShare(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)}%`;
}

function periodLabel(periodStart: unknown, periodEnd: unknown): string {
  return `${formatDate(periodStart, 'en-GB')} – ${formatDate(periodEnd, 'en-GB')}`;
}

export function CostCentreReportPage() {
  const { t, i18n } = useTranslation();
  const { canViewPayroll, role } = usePermissions();
  const currentBusiness = useAppStore((state) => state.currentBusiness);
  const businessId = currentBusiness?.business?.id ?? '';
  const currency = currentBusiness?.business?.base_currency ?? 'MWK';
  // Only roles the database treats as branch-bound (`payroll_manager` with an
  // assigned branch) are scoped to one branch; owner/admin/accountant stay
  // organisation-wide even when `business_users.branch_id` is populated.
  const branchBoundId = role === 'payroll_manager' ? (currentBusiness?.branch_id ?? null) : null;

  const [payRunId, setPayRunId] = useState('');
  const [branchFilter, setBranchFilter] = useState(ALL_FILTER);
  const [departmentFilter, setDepartmentFilter] = useState(ALL_FILTER);
  const reportContentRef = useRef<HTMLDivElement>(null);

  const runsQuery = useQuery({
    queryKey: ['payroll-cost-centre-runs', businessId],
    enabled: Boolean(businessId) && canViewPayroll,
    queryFn: () => repos.payrollFullCycle.getPayRuns(businessId, { status: 'posted', page: 1, pageSize: 100 }),
  });
  const runs = Array.isArray(runsQuery.data?.rows) ? runsQuery.data.rows : [];
  // Default to the most recent posted run; `getPayRuns` orders by period end.
  const selectedRunId = payRunId && runs.some((run) => text(run.id) === payRunId)
    ? payRunId
    : text(runs[0]?.id);
  const selectedRun = runs.find((run) => text(run.id) === selectedRunId) ?? null;

  const reportQuery = useQuery({
    queryKey: ['payroll-cost-centre-report', businessId, selectedRunId, branchBoundId],
    enabled: Boolean(businessId && selectedRunId) && canViewPayroll,
    queryFn: () => repos.payrollFullCycle.getCostCentreReport(businessId, selectedRunId, { branchId: branchBoundId }),
  });
  const run = reportQuery.data ? asRow(reportQuery.data) : null;

  const filterOptions = useMemo(
    () => costCentreFilterOptions(run, branchBoundId),
    [run, branchBoundId],
  );
  const report = useMemo(
    () => buildCostCentreReport(run, { branchFilter, departmentFilter, branchBoundId }),
    [run, branchFilter, departmentFilter, branchBoundId],
  );
  const { branchRows, departmentRows, totals, unitsInScope } = report;

  const handleExportCSV = () => {
    const headers = [
      t('payroll.costCentreCode'),
      t('payroll.departmentName'),
      t('payroll.branch'),
      t('payroll.branchCode'),
      t('payroll.headcount'),
      t('payroll.grossPay'),
      t('payroll.payeDeductions'),
      t('payroll.pensionDeductions'),
      t('payroll.employerPension'),
      t('payroll.employerCost'),
      t('payroll.totalDeductions'),
      t('payroll.netPay'),
      t('payroll.shareOfPayroll'),
    ];
    const rows: (string | number | null)[][] = departmentRows.map((row) => [
      row.costCentre,
      row.departmentName,
      row.branchName,
      row.branchCode,
      String(row.headcount),
      row.gross,
      row.paye,
      row.pension,
      row.employerPension,
      row.employerCost,
      row.totalDeductions,
      row.net,
      row.share,
    ]);
    rows.push([
      t('common.total'),
      null,
      null,
      null,
      String(totals.headcount),
      totals.gross,
      totals.paye,
      totals.pension,
      totals.employerPension,
      totals.employerCost,
      totals.totalDeductions,
      totals.net,
      totals.gross ? 100 : null,
    ]);
    downloadFile(
      generateCSV(headers, rows),
      reportFilename('cost-centre-payroll', text(run?.period_start), text(run?.period_end)),
      'text/csv;charset=utf-8',
    );
  };

  const handlePrint = () => printElementRef(reportContentRef.current, {
    title: t('payroll.costCentreReport'),
    subtitle: selectedRun ? periodLabel(selectedRun.period_start, selectedRun.period_end) : undefined,
    orientation: 'landscape',
  });

  const hasFilters = branchFilter !== ALL_FILTER || departmentFilter !== ALL_FILTER;
  const resetFilters = () => {
    setBranchFilter(ALL_FILTER);
    setDepartmentFilter(ALL_FILTER);
  };

  if (!canViewPayroll) {
    return (
      <main className="ledgr-specialised-workspace payroll-workspace mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <EmptyState
          icon={Lock}
          title={t('payroll.costCentreAccessDeniedTitle')}
          description={t('payroll.costCentreAccessDeniedBody')}
          variant="finance"
        />
      </main>
    );
  }

  return (
    <main className="ledgr-specialised-workspace payroll-workspace mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{t('payroll.costCentreReport')}</h1>
          <p className="mt-1 text-sm text-gray-600">{t('payroll.costCentreReportDescription')}</p>
        </div>
        <ReportExportButtons
          onExportCSV={handleExportCSV}
          onExportPDF={handlePrint}
          disabled={!selectedRunId || reportQuery.isPending || reportQuery.isError}
        />
      </header>

      <section className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm" aria-label={t('payroll.costCentreReport')}>
        <label className="flex flex-col gap-1 text-sm text-gray-600">
          <span>{t('payroll.selectPayRun')}</span>
          <select
            value={selectedRunId}
            onChange={(event) => {
              setPayRunId(event.target.value);
              setBranchFilter(ALL_FILTER);
              setDepartmentFilter(ALL_FILTER);
            }}
            disabled={runsQuery.isPending || runs.length === 0}
            className={selectClassName}
          >
            {runs.map((runRow) => (
              <option key={text(runRow.id)} value={text(runRow.id)}>
                {formatPayPeriod(runRow.period_start, i18n.language)} · {formatDate(runRow.pay_date, i18n.language)}
              </option>
            ))}
          </select>
        </label>
        {!branchBoundId && (
          <label className="flex flex-col gap-1 text-sm text-gray-600">
            <span>{t('payroll.branch')}</span>
            <select
              value={branchFilter}
              onChange={(event) => setBranchFilter(event.target.value)}
              disabled={!selectedRunId || reportQuery.isPending}
              className={selectClassName}
            >
              <option value={ALL_FILTER}>{t('payroll.allBranches')}</option>
              {filterOptions.hasUnassignedBranch && (
                <option value={UNASSIGNED_FILTER}>{t('payroll.unassigned')}</option>
              )}
              {filterOptions.branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name ?? t('payroll.unassigned')}{branch.code ? ` (${branch.code})` : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm text-gray-600">
          <span>{t('payroll.department')}</span>
          <select
            value={departmentFilter}
            onChange={(event) => setDepartmentFilter(event.target.value)}
            disabled={!selectedRunId || reportQuery.isPending}
            className={selectClassName}
          >
            <option value={ALL_FILTER}>{t('payroll.allDepartments')}</option>
            {filterOptions.hasUnassignedDepartment && (
              <option value={UNASSIGNED_FILTER}>{t('payroll.unassigned')}</option>
            )}
            {filterOptions.departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name ?? t('payroll.unassigned')}{department.costCentre ? ` · ${department.costCentre}` : ''}
              </option>
            ))}
          </select>
        </label>
        {hasFilters && (
          <Button variant="secondary" size="sm" onClick={resetFilters}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('payroll.resetFilters')}
          </Button>
        )}
      </section>

      {runsQuery.isError && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{t('payroll.payRunsLoadFailed')}</p>
      )}
      {reportQuery.isError && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {t('payroll.costCentreReportLoadFailed')}{' '}
          <button type="button" onClick={() => reportQuery.refetch()} className="font-semibold underline">
            {t('common.retry')}
          </button>
        </p>
      )}

      {runsQuery.isPending || (Boolean(selectedRunId) && reportQuery.isPending) ? (
        <TableSkeleton rows={6} />
      ) : runs.length === 0 ? (
        <EmptyState
          icon={ChartPie}
          title={t('payroll.noPostedPayRuns')}
          description={t('payroll.noPostedPayRunsDescription')}
          variant="finance"
        />
      ) : report.lines.length === 0 ? (
        <EmptyState
          icon={ChartPie}
          title={t('payroll.noCostCentreLines')}
          description={t('payroll.noCostCentreLinesDescription')}
          variant="finance"
        />
      ) : (
        <div ref={reportContentRef} className="space-y-6">
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label={t('payroll.costCentreReport')}>
            <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-gray-500">{t('payroll.unitsInScope')}</p>
              <p className="mt-2 text-xl font-semibold tabular-nums text-gray-900">{unitsInScope}</p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-gray-500">{t('payroll.totalGross')}</p>
              <p className="mt-2 text-xl font-semibold tabular-nums text-gray-900">{formatPayRunMoney(totals.gross, currency, i18n.language)}</p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-gray-500">{t('payroll.totalEmployerCost')}</p>
              <p className="mt-2 text-xl font-semibold tabular-nums text-gray-900">{formatPayRunMoney(totals.employerCost, currency, i18n.language)}</p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-gray-500">{t('payroll.totalDeductions')}</p>
              <p className="mt-2 text-xl font-semibold tabular-nums text-gray-900">{formatPayRunMoney(totals.totalDeductions, currency, i18n.language)}</p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium text-gray-500">{t('payroll.totalNetDisbursement')}</p>
              <p className="mt-2 text-xl font-semibold tabular-nums text-gray-900">{formatPayRunMoney(totals.net, currency, i18n.language)}</p>
            </div>
          </section>

          {totals.pensionEstimated && (
            <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {t('payroll.pensionEstimatedNotice')}
            </p>
          )}

          <section className="space-y-3" aria-labelledby="cost-centre-by-branch-heading">
            <h2 id="cost-centre-by-branch-heading" className="text-lg font-semibold text-gray-900">
              {t('payroll.costCentresByBranch')}
            </h2>
            <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                    <tr>
                      <th scope="col" className="px-4 py-3">{t('payroll.branch')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.costCentres')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.headcount')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.grossPay')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.employerCost')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.payeAmount')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.pension')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.netPayable')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.share')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {branchRows.map((row) => (
                      <tr key={row.branchId}>
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-gray-900">
                          {row.branchId === UNASSIGNED_BRANCH_ID ? t('payroll.unassigned') : (row.branchName ?? t('payroll.unassigned'))}
                          {row.branchCode ? <span className="ml-2 text-xs text-gray-500">{row.branchCode}</span> : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{row.costCentres}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{row.headcount}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatPayRunMoney(row.gross, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatPayRunMoney(row.employerCost, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatPayRunMoney(row.paye, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">
                          {formatPayRunMoney(row.pension, currency, i18n.language)}
                          {row.pensionEstimated ? (
                            <span
                              title={t('payroll.pensionEstimatedHint')}
                              className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
                            >
                              ({t('payroll.estimatedShort')})
                            </span>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-medium tabular-nums text-gray-900">{formatPayRunMoney(row.net, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatShare(row.share)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-gray-50 font-medium text-gray-900">
                    <tr>
                      <td className="px-4 py-3">{t('common.total')}</td>
                      <td className="px-4 py-3 tabular-nums">{branchRows.reduce((sum, row) => sum + row.costCentres, 0)}</td>
                      <td className="px-4 py-3 tabular-nums">{totals.headcount}</td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.gross, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.employerCost, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.paye, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">
                        {formatPayRunMoney(totals.pension, currency, i18n.language)}
                        {totals.pensionEstimated ? (
                          <span
                            title={t('payroll.pensionEstimatedHint')}
                            className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
                          >
                            ({t('payroll.estimatedShort')})
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.net, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">{formatShare(totals.gross ? 100 : null)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="cost-centre-by-department-heading">
            <h2 id="cost-centre-by-department-heading" className="text-lg font-semibold text-gray-900">
              {t('payroll.costCentresByDepartment')}
            </h2>
            <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                    <tr>
                      <th scope="col" className="px-4 py-3">{t('payroll.costCentreCode')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.departmentName')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.branch')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.headcount')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.grossPay')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.employerCost')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.totalDeductions')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.netPay')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.averagePay')}</th>
                      <th scope="col" className="px-4 py-3">{t('payroll.share')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {departmentRows.map((row) => (
                      <tr key={`${row.departmentId}|${row.branchId}`}>
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-gray-900">
                          {row.costCentre ?? '—'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-gray-700">
                          {row.departmentId === UNASSIGNED_DEPARTMENT_ID ? t('payroll.unassigned') : (row.departmentName ?? t('payroll.unassigned'))}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-gray-700">
                          {row.branchId === UNASSIGNED_BRANCH_ID ? t('payroll.unassigned') : (row.branchName ?? t('payroll.unassigned'))}
                          {row.branchCode ? <span className="ml-2 text-xs text-gray-500">{row.branchCode}</span> : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{row.headcount}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatPayRunMoney(row.gross, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatPayRunMoney(row.employerCost, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatPayRunMoney(row.totalDeductions, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 font-medium tabular-nums text-gray-900">{formatPayRunMoney(row.net, currency, i18n.language)}</td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">
                          {row.averagePay === null ? '—' : formatPayRunMoney(row.averagePay, currency, i18n.language)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 tabular-nums text-gray-700">{formatShare(row.share)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-gray-50 font-medium text-gray-900">
                    <tr>
                      <td className="px-4 py-3">{t('common.total')}</td>
                      <td className="px-4 py-3" />
                      <td className="px-4 py-3" />
                      <td className="px-4 py-3 tabular-nums">{totals.headcount}</td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.gross, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.employerCost, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.totalDeductions, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">{formatPayRunMoney(totals.net, currency, i18n.language)}</td>
                      <td className="px-4 py-3 tabular-nums">
                        {totals.headcount ? formatPayRunMoney(totals.gross / totals.headcount, currency, i18n.language) : '—'}
                      </td>
                      <td className="px-4 py-3 tabular-nums">{formatShare(totals.gross ? 100 : null)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
