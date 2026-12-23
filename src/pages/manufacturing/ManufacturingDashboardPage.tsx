import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PlanGate } from '@/components/billing/PlanGate';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Factory, Plus, RefreshCw } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { getManufacturingDashboard, type DashboardRange } from '@/dal/repositories/ManufacturingDashboardRepository';
import { pushError } from '@/lib/notifications';
import { FinancialStatementRepository } from '@/dal/repositories/FinancialStatementRepository';
import { supabase } from '@/lib/supabase';

const tPrefix = 'manufacturing.dashboard';
const financialStatementRepository = new FinancialStatementRepository(supabase);
type Period = 'thisWeek' | 'thisMonth' | 'thisQuarter' | 'thisYear' | 'custom';

function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function startOfWeek(date: Date): Date {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  result.setDate(result.getDate() - ((result.getDay() + 6) % 7));
  return result;
}

function periodRange(period: Period, customStart: string, customEnd: string, now = new Date()): DashboardRange {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start: Date;
  let end = today;
  let granularity: DashboardRange['granularity'] = 'day';

  if (period === 'thisWeek') {
    start = startOfWeek(today);
  } else if (period === 'thisQuarter') {
    start = new Date(today.getFullYear(), Math.floor(today.getMonth() / 3) * 3, 1);
    granularity = 'week';
  } else if (period === 'thisYear') {
    start = new Date(today.getFullYear(), 0, 1);
    granularity = 'month';
  } else if (period === 'custom') {
    start = customStart ? new Date(`${customStart}T00:00:00`) : new Date(today.getFullYear(), today.getMonth(), 1);
    end = customEnd ? new Date(`${customEnd}T00:00:00`) : today;
    const days = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86_400_000) + 1);
    granularity = days > 120 ? 'month' : days > 35 ? 'week' : 'day';
  } else {
    start = new Date(today.getFullYear(), today.getMonth(), 1);
  }

  // Compare the selected window with the immediately preceding window of equal length.
  const spanDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86_400_000) + 1);
  const previousEnd = new Date(start);
  previousEnd.setDate(previousEnd.getDate() - 1);
  const previousStart = new Date(previousEnd);
  previousStart.setDate(previousStart.getDate() - spanDays + 1);

  return {
    startDate: dateKey(start),
    endDate: dateKey(end),
    previousStartDate: dateKey(previousStart),
    previousEndDate: dateKey(previousEnd),
    granularity,
  };
}

function formatQuantity(value: number | null | undefined): string {
  return Number(value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function formatCurrency(value: number | null | undefined, currency: string): string {
  return `${currency} ${Number(value ?? 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDate(value: string): string {
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function yieldColor(value: number): string {
  if (value >= 95) return '#16a34a';
  if (value >= 85) return '#d97706';
  return '#dc2626';
}

function ageBucketClass(bucket: string): string {
  if (bucket === '0-7 days') return 'bg-green-100 text-green-800';
  if (bucket === '8-14 days') return 'bg-amber-100 text-amber-800';
  if (bucket === '15-30 days') return 'bg-orange-100 text-orange-800';
  return 'bg-red-100 text-red-800';
}

function statusLabelKey(status: string): string {
  const statusKey = status === 'in_progress' ? 'inProgress' : status;
  return `manufacturing.wo.status.${statusKey}`;
}

function LoadingSkeleton({ label }: { label: string }) {
  return (
    <div aria-label={label} className="space-y-6 animate-pulse">
      <div className="h-9 w-64 rounded bg-slate-200" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((item) => <div key={item} className="h-28 rounded-2xl bg-slate-200" />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {[0, 1].map((item) => <div key={item} className="h-80 rounded-2xl bg-slate-200" />)}
      </div>
      <div className="h-72 rounded-2xl bg-slate-200" />
    </div>
  );
}

function Section({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
      {children}
    </section>
  );
}

export function ManufacturingDashboardPage() {
  return (
    <PlanGate minPlan="enterprise" featureNameKey="navigation.sections.manufacturing">
      <ManufacturingDashboardPageContent />
    </PlanGate>
  );
}

function ManufacturingDashboardPageContent() {
  const { t } = useTranslation();
  const business = useAppStore((state) => state.currentBusiness?.business);
  const businessId = business?.id ?? '';
  const businessName = business?.name ?? '';
  const currency = (business as { base_currency?: string } | undefined)?.base_currency ?? 'MWK';
  const [period, setPeriod] = useState<Period>('thisMonth');
  const today = dateKey(new Date());
  const [customStart, setCustomStart] = useState(`${today.slice(0, 7)}-01`);
  const [customEnd, setCustomEnd] = useState(today);

  const range = useMemo(
    () => periodRange(period, customStart, customEnd),
    [period, customStart, customEnd],
  );
  const query = useQuery({
    queryKey: ['manufacturing', 'dashboard', businessId, range],
    queryFn: () => getManufacturingDashboard(businessId, range),
    enabled: Boolean(businessId),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  // Use the posted general ledger P&L as the financial source of truth.
  // This is deliberately labelled business-wide: the current ledger does not
  // allocate revenue and overheads to the manufacturing segment.
  const financialQuery = useQuery({
    queryKey: ['manufacturing', 'dashboard-financial-performance', businessId, range],
    queryFn: () => financialStatementRepository.getProfitOrLoss(
      businessId,
      range.startDate,
      range.endDate,
      range.previousStartDate,
      range.previousEndDate,
    ),
    enabled: Boolean(businessId),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (query.error) {
      pushError(t(`${tPrefix}.errorTitle`), t(`${tPrefix}.errorMessage`), { businessId });
    }
  }, [query.error, businessId, t]);

  const data = query.data;
  const trend = useMemo(() => {
    const current = Number(data?.metrics.total_output_this_period ?? 0);
    const previous = Number(data?.previousMetrics.total_output_this_period ?? 0);
    return previous === 0 ? (current === 0 ? 0 : null) : ((current - previous) / previous) * 100;
  }, [data]);

  if (query.isLoading) return <div className="mx-auto max-w-[1440px] px-4 py-6"><LoadingSkeleton label={t(`${tPrefix}.loading`)} /></div>;

  if (query.isError) {
    return (
      <main className="mx-auto max-w-[1440px] px-4 py-6">
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
          <p>{t(`${tPrefix}.errorMessage`)}</p>
          <button type="button" onClick={() => void query.refetch()} className="mt-3 inline-flex items-center gap-2 font-semibold underline">
            <RefreshCw className="h-4 w-4" aria-hidden />{t(`${tPrefix}.retry`)}
          </button>
        </div>
      </main>
    );
  }

  const metrics = data?.metrics;
  const throughputData = (data?.throughput ?? []).map((row) => ({
    ...row,
    period_label: formatDate(row.period_start),
  }));
  const yields = data?.yieldByProduct ?? [];
  const wipRows = data?.wipAging ?? [];
  const varianceRows = data?.costVariance ?? [];
  const summaryRows = data?.productionSummary ?? [];
  const agedWipRows = wipRows.filter((row) => Number(row.days_in_wip) > 14);
  const costOverrunRows = varianceRows.filter((row) => Number(row.variance) > 0);
  const lowYieldRows = yields.filter((row) => Number(row.yield_pct) < 85);
  const reviewCount = agedWipRows.length + costOverrunRows.length + lowYieldRows.length;

  const outputTrendLabel = trend === null
    ? t(`${tPrefix}.newOutput`)
    : `${trend > 0 ? '+' : ''}${trend.toFixed(1)}% ${t(`${tPrefix}.vsPreviousPeriod`)}`;

  return (
    <main className="ledgr-specialised-workspace manufacturing-workspace mx-auto max-w-[1440px] space-y-6 px-4 py-6 sm:px-6">
      <header className="flex flex-col gap-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><Factory className="h-5 w-5" aria-hidden="true" /></span>
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-blue-700">{t('navigation.sections.manufacturing')}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">{t(`${tPrefix}.title`)}</h1>
            {businessName ? <p className="mt-1 text-sm font-medium text-slate-600">{businessName}</p> : null}
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">{t(`${tPrefix}.overviewSubtitle`)}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
            <span>{t(`${tPrefix}.period.label`)}</span>
            <select aria-label={t(`${tPrefix}.period.label`)} value={period} onChange={(event) => setPeriod(event.target.value as Period)} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
              <option value="thisWeek">{t(`${tPrefix}.period.thisWeek`)}</option><option value="thisMonth">{t(`${tPrefix}.period.thisMonth`)}</option><option value="thisQuarter">{t(`${tPrefix}.period.thisQuarter`)}</option><option value="thisYear">{t(`${tPrefix}.period.thisYear`)}</option><option value="custom">{t(`${tPrefix}.period.custom`)}</option>
            </select>
          </label>
          {period === 'custom' ? <>
            <label className="grid gap-1 text-xs font-medium text-slate-600 dark:text-slate-300"><span>{t(`${tPrefix}.period.from`)}</span><input type="date" aria-label={t(`${tPrefix}.period.from`)} value={customStart} max={customEnd} onChange={(event) => setCustomStart(event.target.value)} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" /></label>
            <label className="grid gap-1 text-xs font-medium text-slate-600 dark:text-slate-300"><span>{t(`${tPrefix}.period.to`)}</span><input type="date" aria-label={t(`${tPrefix}.period.to`)} value={customEnd} min={customStart} max={today} onChange={(event) => setCustomEnd(event.target.value)} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" /></label>
          </> : null}
          <Link to="/manufacturing/production/new" className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"><Plus className="h-4 w-4" aria-hidden="true" />{t(`${tPrefix}.createWorkOrderAction`)}</Link>
        </div>
      </header>

      <section aria-labelledby="manufacturing-position-heading" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div><h2 id="manufacturing-position-heading" className="text-base font-semibold text-slate-900 dark:text-slate-100">{t(`${tPrefix}.productionPosition`)}</h2><p className="mt-1 text-xs text-slate-500">{t(`${tPrefix}.period.label`)}: {formatDate(range.startDate)} – {formatDate(range.endDate)}</p></div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500"><Link to="/manufacturing/mrp" className="font-medium text-blue-700 hover:underline">{t('navigation.items.manufacturingMrp')}</Link><Link to="/warehouse" className="font-medium text-blue-700 hover:underline">{t('manufacturing.dashboard.viewInventoryStockAction')}</Link></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard title={t(`${tPrefix}.activeWorkOrders`)} value={formatQuantity(metrics?.active_work_orders)} href="/manufacturing/production" detail={t(`${tPrefix}.openWorkOrders`)} />
          <MetricCard title={t(`${tPrefix}.goodOutputThisPeriod`)} value={`${formatQuantity(metrics?.total_output_this_period)} ${t(`${tPrefix}.units`)}`} detail={outputTrendLabel} trend={trend} emphasis />
          <MetricCard title={t(`${tPrefix}.averageYield`)} value={`${formatQuantity(metrics?.avg_yield_pct)}%`} accent={yieldColor(Number(metrics?.avg_yield_pct ?? 0))} detail={t(`${tPrefix}.yieldThreshold.good`)} />
          <MetricCard title={t(`${tPrefix}.completedThisPeriod`)} value={formatQuantity(metrics?.completed_this_period)} detail={t(`${tPrefix}.completedWorkOrdersDetail`)} />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <CompactMetric title={t(`${tPrefix}.scrapThisPeriod`)} value={`${formatQuantity(metrics?.total_scrap_this_period)} ${t(`${tPrefix}.units`)}`} detail={t(`${tPrefix}.scrapDetail`)} />
          <CompactMetric title={t(`${tPrefix}.estimatedMaterialConsumption`)} value={formatCurrency(metrics?.total_material_cost_this_period, currency)} detail={t(`${tPrefix}.materialCostDetail`)} />
          <CompactMetric title={t(`${tPrefix}.estimatedMaterialCostInWip`)} value={formatCurrency(metrics?.wip_value, currency)} detail={t(`${tPrefix}.wipValueDetail`)} />
        </div>
        <p className="text-xs leading-5 text-slate-500">{t(`${tPrefix}.costBasisNote`)}</p>
      </section>

      <section aria-labelledby="manufacturing-financial-heading" className="space-y-3" data-testid="manufacturing-financial-performance">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="manufacturing-financial-heading" className="text-base font-semibold text-slate-900 dark:text-slate-100">{t(`${tPrefix}.financialPerformance`)}</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">{t(`${tPrefix}.financialPerformanceSubtitle`)}</p>
          </div>
          <Link to="/reports/profit-loss" className="text-xs font-semibold text-blue-700 hover:underline">{t(`${tPrefix}.openProfitAndLoss`)}</Link>
        </div>
        {financialQuery.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label={t(`${tPrefix}.financialLoading`)}>
            {[0, 1, 2, 3].map((item) => <div key={item} className="h-28 animate-pulse rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800" />)}
          </div>
        ) : financialQuery.isError || !financialQuery.data ? (
          <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{t(`${tPrefix}.financialUnavailable`)}</div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <FinancialMetric title={t(`${tPrefix}.revenue`)} value={formatCurrency(financialQuery.data.totalRevenue, currency)} detail={t(`${tPrefix}.postedLedgerResult`)} />
              <FinancialMetric title={t(`${tPrefix}.grossProfit`)} value={formatCurrency(financialQuery.data.grossProfit, currency)} detail={t(`${tPrefix}.grossMargin`, { margin: financialQuery.data.totalRevenue > 0 ? formatQuantity((financialQuery.data.grossProfit / financialQuery.data.totalRevenue) * 100) : '0' })} positive={financialQuery.data.grossProfit >= 0} />
              <FinancialMetric title={t(`${tPrefix}.operatingExpenses`)} value={formatCurrency(financialQuery.data.totalOperatingExpenses + financialQuery.data.totalDepreciationAmortisation, currency)} detail={t(`${tPrefix}.operatingExpensesDetail`)} />
              <FinancialMetric title={t(`${tPrefix}.netProfit`)} value={formatCurrency(financialQuery.data.netProfit, currency)} detail={t(`${tPrefix}.netMargin`, { margin: financialQuery.data.totalRevenue > 0 ? formatQuantity((financialQuery.data.netProfit / financialQuery.data.totalRevenue) * 100) : '0' })} positive={financialQuery.data.netProfit >= 0} emphasis />
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{t(`${tPrefix}.profitabilityBreakdown`)}</h3>
                <span className="text-xs text-slate-500">{formatDate(range.startDate)} – {formatDate(range.endDate)}</span>
              </div>
              <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
                <FinancialLine label={t(`${tPrefix}.revenue`)} value={financialQuery.data.totalRevenue} currency={currency} />
                <FinancialLine label={t(`${tPrefix}.costOfSales`)} value={-financialQuery.data.totalCostOfSales} currency={currency} />
                <FinancialLine label={t(`${tPrefix}.grossProfit`)} value={financialQuery.data.grossProfit} currency={currency} strong />
                <FinancialLine label={t(`${tPrefix}.otherIncome`)} value={financialQuery.data.totalOtherIncome} currency={currency} />
                <FinancialLine label={t(`${tPrefix}.operatingExpenses`)} value={-financialQuery.data.totalOperatingExpenses - financialQuery.data.totalDepreciationAmortisation} currency={currency} />
                <FinancialLine label={t(`${tPrefix}.financeCosts`)} value={-financialQuery.data.totalFinanceCosts} currency={currency} />
                <FinancialLine label={t(`${tPrefix}.taxExpense`)} value={-financialQuery.data.totalTaxExpense} currency={currency} />
                <FinancialLine label={t(`${tPrefix}.netProfit`)} value={financialQuery.data.netProfit} currency={currency} strong />
              </div>
            </div>
            <p className="text-xs leading-5 text-slate-500">{t(`${tPrefix}.financialScopeNote`)}</p>
          </>
        )}
      </section>

      <section aria-labelledby="manufacturing-review-heading" className="rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 id="manufacturing-review-heading" className="text-base font-semibold text-slate-900">{t(`${tPrefix}.itemsToReview`)}</h2><p className="mt-1 text-sm text-slate-500">{t(`${tPrefix}.itemsToReviewDescription`)}</p></div>
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${reviewCount > 0 ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>{reviewCount > 0 ? t(`${tPrefix}.reviewItemsCount`, { count: reviewCount }) : t(`${tPrefix}.noExceptions`)}</span>
        </div>
        {reviewCount > 0 ? <div className="mt-4 grid gap-3 md:grid-cols-3">
          <ReviewCard label={t(`${tPrefix}.agedWip`)} count={agedWipRows.length} href="#wip-aging" detail={t(`${tPrefix}.agedWipDetail`)} />
          <ReviewCard label={t(`${tPrefix}.ordersOverMaterialBudget`)} count={costOverrunRows.length} href="#cost-control" detail={t(`${tPrefix}.ordersOverMaterialBudgetDetail`)} />
          <ReviewCard label={t(`${tPrefix}.productsBelowYieldTarget`)} count={lowYieldRows.length} href="#product-performance" detail={t(`${tPrefix}.productsBelowYieldTargetDetail`)} />
        </div> : <p className="mt-3 rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm text-emerald-800">{t(`${tPrefix}.noExceptionsDetail`)}</p>}
      </section>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title={t(`${tPrefix}.throughputTrend`)}>
          {throughputData.length ? (
            <div className="h-72" role="img" aria-label={t(`${tPrefix}.throughputTrend`)}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={throughputData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="period_label" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Legend />
                  <Tooltip
                    labelFormatter={(label, payload) => `${label} · ${t(`${tPrefix}.workOrderCount`)}: ${payload?.[0]?.payload?.work_order_count ?? 0}`}
                    formatter={(value, name) => [formatQuantity(Number(value)), name === 'output_quantity' ? t(`${tPrefix}.output`) : t(`${tPrefix}.scrap`)]}
                  />
                  <Line type="monotone" dataKey="output_quantity" name={t(`${tPrefix}.output`)} stroke="#16a34a" strokeWidth={2.5} dot={{ r: 3 }} />
                  <Line type="monotone" dataKey="scrap_quantity" name={t(`${tPrefix}.scrap`)} stroke="#dc2626" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : <EmptyState>{t(`${tPrefix}.emptyThroughput`)}</EmptyState>}
        </Section>

        <Section id="product-performance" title={t(`${tPrefix}.yieldByProduct`)}>
          {yields.length ? (
            <div className="h-72" role="img" aria-label={t(`${tPrefix}.yieldByProduct`)}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={yields} layout="vertical" margin={{ top: 8, right: 24, left: 8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="product_name" width={112} tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(value) => [`${formatQuantity(Number(value))}%`, t(`${tPrefix}.averageYield`)]} labelFormatter={(label, payload) => `${label} · ${t(`${tPrefix}.workOrderCount`)}: ${payload?.[0]?.payload?.work_order_count ?? 0} · ${t(`${tPrefix}.totalOutput`)}: ${formatQuantity(payload?.[0]?.payload?.total_output ?? 0)}`} />
                  <Bar dataKey="yield_pct" name={t(`${tPrefix}.averageYield`)} radius={[0, 5, 5, 0]}>
                    {yields.map((row) => <Cell key={row.product_id} fill={yieldColor(Number(row.yield_pct))} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : <EmptyState>{t(`${tPrefix}.emptyYield`)}</EmptyState>}
          {yields.length ? (
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-slate-300">
              {(['good', 'warning', 'poor'] as const).map((level) => (
                <span key={level} className="inline-flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: level === 'good' ? '#16a34a' : level === 'warning' ? '#d97706' : '#dc2626' }} aria-hidden />
                  {t(`${tPrefix}.yieldThreshold.${level}`)}
                </span>
              ))}
            </div>
          ) : null}
        </Section>
      </div>

      <Section id="wip-aging" title={t(`${tPrefix}.wipAging`)}>
        {wipRows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead><tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-3">{t(`${tPrefix}.workOrder`)}</th><th className="px-3 py-3">{t(`${tPrefix}.product`)}</th><th className="px-3 py-3">{t('common.status')}</th><th className="px-3 py-3">{t(`${tPrefix}.planned`)}</th><th className="px-3 py-3">{t(`${tPrefix}.completed`)}</th><th className="px-3 py-3">{t(`${tPrefix}.daysInWip`)}</th><th className="px-3 py-3">{t(`${tPrefix}.wipCost`)}</th><th className="px-3 py-3">{t(`${tPrefix}.ageBucket`)}</th>
              </tr></thead>
              <tbody>{wipRows.map((row) => (
                <tr key={row.work_order_id} className="border-b border-slate-100 last:border-0">
                  <td className="px-3 py-3 font-medium"><Link className="text-blue-700 hover:underline" to={`/manufacturing/production/${row.work_order_id}`}>{row.work_order_number}</Link></td>
                  <td className="px-3 py-3">{row.product_name}</td><td className="px-3 py-3">{t(statusLabelKey(row.status))}</td><td className="px-3 py-3">{formatQuantity(row.planned_quantity)}</td><td className="px-3 py-3">{formatQuantity(row.completed_quantity)}</td><td className="px-3 py-3">{formatQuantity(row.days_in_wip)}</td><td className="px-3 py-3">{formatCurrency(row.wip_cost, currency)}</td>
                  <td className="px-3 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-medium ${ageBucketClass(row.age_bucket)}`}>{t(`${tPrefix}.ageBucket.${row.age_bucket === '0-7 days' ? '0to7' : row.age_bucket === '8-14 days' ? '8to14' : row.age_bucket === '15-30 days' ? '15to30' : '30plus'}`)}</span></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <EmptyState>{t(`${tPrefix}.emptyWip`)}</EmptyState>}
      </Section>

      <Section id="cost-control" title={t(`${tPrefix}.costVariance`)}>
        {varianceRows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead><tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-3">{t(`${tPrefix}.workOrder`)}</th><th className="px-3 py-3">{t(`${tPrefix}.product`)}</th><th className="px-3 py-3">{t(`${tPrefix}.plannedCost`)}</th><th className="px-3 py-3">{t(`${tPrefix}.actualCost`)}</th><th className="px-3 py-3">{t(`${tPrefix}.variance`)}</th><th className="px-3 py-3">{t(`${tPrefix}.variancePct`)}</th>
              </tr></thead>
              <tbody>{varianceRows.map((row) => (
                <tr key={row.work_order_id} className="border-b border-slate-100 last:border-0">
                  <td className="px-3 py-3 font-medium"><Link className="text-blue-700 hover:underline" to={`/manufacturing/production/${row.work_order_id}`}>{row.work_order_number}</Link></td><td className="px-3 py-3">{row.product_name}</td><td className="px-3 py-3">{formatCurrency(row.planned_cost, currency)}</td><td className="px-3 py-3">{formatCurrency(row.actual_cost, currency)}</td><td className={`px-3 py-3 font-medium ${Number(row.variance) <= 0 ? 'text-green-700' : 'text-red-700'}`}>{formatCurrency(row.variance, currency)}</td><td className={`px-3 py-3 font-medium ${Number(row.variance_pct) <= 0 ? 'text-green-700' : 'text-red-700'}`}>{formatQuantity(row.variance_pct)}%</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <EmptyState>{t(`${tPrefix}.emptyVariance`)}</EmptyState>}
      </Section>

      <Section title={t(`${tPrefix}.productionSummary`)}>
        {summaryRows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-sm">
              <thead><tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-3">{t(`${tPrefix}.product`)}</th><th className="px-3 py-3">{t(`${tPrefix}.totalPlanned`)}</th><th className="px-3 py-3">{t(`${tPrefix}.totalCompleted`)}</th><th className="px-3 py-3">{t(`${tPrefix}.totalScrapped`)}</th><th className="px-3 py-3">{t(`${tPrefix}.averageYield`)}</th><th className="px-3 py-3">{t(`${tPrefix}.totalMaterialCost`)}</th><th className="px-3 py-3">{t(`${tPrefix}.costPerUnit`)}</th><th className="px-3 py-3">{t(`${tPrefix}.workOrderCount`)}</th><th className="px-3 py-3">{t(`${tPrefix}.productionRunCount`)}</th>
              </tr></thead>
              <tbody>{summaryRows.map((row) => (
                <tr key={row.product_id} className="border-b border-slate-100 last:border-0"><td className="px-3 py-3 font-medium">{row.product_name}</td><td className="px-3 py-3">{formatQuantity(row.total_planned)}</td><td className="px-3 py-3">{formatQuantity(row.total_completed)}</td><td className="px-3 py-3">{formatQuantity(row.total_scrapped)}</td><td className="px-3 py-3">{formatQuantity(row.yield_pct)}%</td><td className="px-3 py-3">{formatCurrency(row.total_material_cost, currency)}</td><td className="px-3 py-3">{formatCurrency(row.cost_per_unit, currency)}</td><td className="px-3 py-3">{formatQuantity(row.work_order_count)}</td><td className="px-3 py-3">{formatQuantity(row.production_run_count)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : <EmptyState>{t(`${tPrefix}.emptyVariance`)}</EmptyState>}
      </Section>
    </main>
  );
}

function CompactMetric({ title, value, detail }: { title: string; value: string; detail: string }) {
  return <article className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"><p className="text-xs font-medium text-slate-500">{title}</p><p className="mt-1 break-words text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">{value}</p><p className="mt-1 text-xs leading-5 text-slate-500">{detail}</p></article>;
}

function FinancialMetric({ title, value, detail, positive, emphasis }: { title: string; value: string; detail: string; positive?: boolean; emphasis?: boolean }) {
  return <article className={`min-h-28 rounded-xl border p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 ${emphasis ? 'border-blue-200 bg-blue-50/60 dark:bg-slate-900' : 'border-slate-200 bg-white'}`}>
    <p className="text-xs font-medium text-slate-500">{title}</p>
    <p className={`mt-2 break-words text-[clamp(1rem,1.5vw,1.35rem)] font-semibold leading-tight tabular-nums ${positive === undefined ? 'text-slate-900 dark:text-slate-100' : positive ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>{value}</p>
    <p className="mt-2 text-xs leading-5 text-slate-500">{detail}</p>
  </article>;
}

function FinancialLine({ label, value, currency, strong }: { label: string; value: number; currency: string; strong?: boolean }) {
  return <div className={`flex items-center justify-between gap-3 border-b border-slate-100 py-2 text-sm last:border-0 dark:border-slate-800 ${strong ? 'font-semibold text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300'}`}>
    <span>{label}</span><span className="whitespace-nowrap text-right tabular-nums">{formatCurrency(value, currency)}</span>
  </div>;
}

function ReviewCard({ label, count, href, detail }: { label: string; count: number; href: string; detail: string }) {
  return <Link to={href} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-blue-300 hover:shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"><span className="min-w-0"><span className="block text-sm font-semibold text-slate-800">{label}</span><span className="mt-1 block text-xs leading-5 text-slate-500">{detail}</span></span><span className="flex shrink-0 items-center gap-2"><span className={`text-xl font-semibold tabular-nums ${count > 0 ? "text-amber-700" : "text-slate-500"}`}>{count}</span><ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" /></span></Link>;
}

function MetricCard({
  title,
  value,
  detail,
  href,
  trend,
  accent,
  emphasis,
}: {
  title: string;
  value: string;
  detail?: string;
  href?: string;
  trend?: number | null;
  accent?: string;
  emphasis?: boolean;
}) {
  const content = (
    <>
      <p className="text-sm font-medium text-slate-500">{title}</p>
      <p className="mt-2 whitespace-normal break-words [overflow-wrap:anywhere] text-[clamp(1rem,1.6vw,1.5rem)] font-semibold leading-tight tabular-nums text-slate-900 dark:text-slate-100" style={accent ? { color: accent } : undefined}>{value}</p>
      {detail ? <p className="mt-2 flex min-w-0 flex-wrap items-center gap-1 text-xs text-slate-500">
        {trend == null ? null : trend > 0 ? <ArrowUpRight className="h-4 w-4 text-green-700" aria-hidden /> : trend < 0 ? <ArrowDownRight className="h-4 w-4 text-red-700" aria-hidden /> : <ArrowRight className="h-4 w-4" aria-hidden />}
        {detail}
      </p> : null}
    </>
  );
  const className = `block min-h-32 rounded-2xl border p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900 ${emphasis ? 'border-blue-200 bg-blue-50/60 dark:bg-slate-900' : 'border-slate-200 bg-white'}`;
  return href ? <Link to={href} className={`${className} transition hover:border-blue-300 hover:shadow`}>{content}</Link> : <article className={className}>{content}</article>;
}

function EmptyState({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-gray-300 bg-slate-50 px-5 py-9 text-center text-sm text-slate-500">{children}</div>;
}

export default ManufacturingDashboardPage;
