import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, ClipboardCheck, RefreshCw } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { getManufacturingDashboard } from '@/dal/repositories/ManufacturingDashboardRepository';
import { ManufacturingWorkspaceTabs } from './ManufacturingWorkspaceTabs';

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function qualityRange() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const previousEnd = new Date(start);
  previousEnd.setDate(previousEnd.getDate() - 1);
  const previousStart = new Date(previousEnd.getFullYear(), previousEnd.getMonth(), 1);
  return {
    startDate: dateKey(start),
    endDate: dateKey(today),
    previousStartDate: dateKey(previousStart),
    previousEndDate: dateKey(previousEnd),
    granularity: 'day' as const,
  };
}

function quantity(value: number | null | undefined) {
  return Number(value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export default function ManufacturingQualityPage() {
  const { t } = useTranslation();
  const businessId = useAppStore((state) => state.currentBusiness?.business?.id ?? '');
  const range = useMemo(() => qualityRange(), []);
  const query = useQuery({
    queryKey: ['manufacturing', 'quality-overview', businessId, range],
    queryFn: () => getManufacturingDashboard(businessId, range),
    enabled: Boolean(businessId),
    staleTime: 5 * 60 * 1000,
  });
  const data = query.data;
  const products = data?.yieldByProduct ?? [];
  const lowYield = products.filter((row) => Number(row.yield_pct) < 85);
  const output = Number(data?.metrics.total_output_this_period ?? 0);
  const scrap = Number(data?.metrics.total_scrap_this_period ?? 0);
  const totalProcessed = output + scrap;
  const scrapRate = totalProcessed > 0 ? (scrap / totalProcessed) * 100 : 0;
  const averageYield = Number(data?.metrics.avg_yield_pct ?? 0);

  return (
    <main className="ledgr-specialised-workspace manufacturing-workspace mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6">
      <ManufacturingWorkspaceTabs />
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-blue-700">{t('manufacturing.workspaceTabs.quality')}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">{t('manufacturing.qualityWorkspace.title')}</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">{t('manufacturing.qualityWorkspace.description')}</p>
        </div>
        <span className="rounded-full bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800">{t('manufacturing.qualityWorkspace.periodLabel', { from: range.startDate, to: range.endDate })}</span>
      </header>

      {query.isLoading ? <div className="grid gap-3 sm:grid-cols-3"><div className="h-28 animate-pulse rounded-xl bg-slate-100" /><div className="h-28 animate-pulse rounded-xl bg-slate-100" /><div className="h-28 animate-pulse rounded-xl bg-slate-100" /></div> : null}
      {query.isError ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{t('manufacturing.qualityWorkspace.loadError')}</p><button type="button" onClick={() => void query.refetch()} className="mt-2 inline-flex items-center gap-2 font-semibold underline"><RefreshCw className="h-4 w-4" />{t('common.retry')}</button></div> : null}

      {data && !query.isError ? <>
        <section className="grid gap-3 sm:grid-cols-3">
          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-sm font-medium text-slate-500">{t('manufacturing.qualityWorkspace.averageYield')}</p><p className="mt-2 text-3xl font-semibold tabular-nums text-slate-900">{quantity(averageYield)}%</p><p className="mt-1 text-xs text-slate-500">{t('manufacturing.qualityWorkspace.yieldDescription')}</p></article>
          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-sm font-medium text-slate-500">{t('manufacturing.qualityWorkspace.scrapRate')}</p><p className="mt-2 text-3xl font-semibold tabular-nums text-slate-900">{quantity(scrapRate)}%</p><p className="mt-1 text-xs text-slate-500">{quantity(scrap)} {t('manufacturing.dashboard.units')} · {t('manufacturing.qualityWorkspace.scrapDescription')}</p></article>
          <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-sm font-medium text-slate-500">{t('manufacturing.qualityWorkspace.productsBelowTarget')}</p><p className="mt-2 text-3xl font-semibold tabular-nums text-slate-900">{lowYield.length}</p><p className="mt-1 text-xs text-slate-500">{t('manufacturing.qualityWorkspace.targetDescription')}</p></article>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex items-center justify-between gap-3"><div><h2 className="text-base font-semibold text-slate-900">{t('manufacturing.qualityWorkspace.productYield')}</h2><p className="mt-1 text-sm text-slate-500">{t('manufacturing.qualityWorkspace.productYieldDescription')}</p></div><ClipboardCheck className="h-5 w-5 text-slate-400" aria-hidden="true" /></div>
          {products.length ? <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-sm"><thead><tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500"><th className="px-3 py-3">{t('manufacturing.dashboard.product')}</th><th className="px-3 py-3">{t('manufacturing.dashboard.averageYield')}</th><th className="px-3 py-3">{t('manufacturing.dashboard.totalOutput')}</th><th className="px-3 py-3">{t('manufacturing.dashboard.workOrderCount')}</th><th className="px-3 py-3">{t('common.status')}</th></tr></thead><tbody>{products.map((row) => { const below = Number(row.yield_pct) < 85; return <tr key={row.product_id} className="border-b border-slate-100 last:border-0"><td className="px-3 py-3 font-medium text-slate-900">{row.product_name}</td><td className="px-3 py-3 tabular-nums">{quantity(row.yield_pct)}%</td><td className="px-3 py-3 tabular-nums">{quantity(row.total_output)}</td><td className="px-3 py-3 tabular-nums">{quantity(row.work_order_count)}</td><td className="px-3 py-3"><span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${below ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800'}`}>{below ? <AlertTriangle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}{below ? t('manufacturing.qualityWorkspace.review') : t('manufacturing.qualityWorkspace.onTrack')}</span></td></tr>; })}</tbody></table></div> : <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-500">{t('manufacturing.qualityWorkspace.noProductData')}</p>}
        </section>

        <aside className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 text-sm leading-6 text-blue-950"><strong>{t('manufacturing.qualityWorkspace.scopeTitle')}</strong> {t('manufacturing.qualityWorkspace.scopeNote')}</aside>
      </> : null}
    </main>
  );
}
