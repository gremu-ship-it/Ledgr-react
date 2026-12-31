import { useState, useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  TrendingUp,
  TrendingDown,
  Receipt,
  DollarSign,
  FileText,
  Users,
  Percent,
  Lock,
  Package,
  Settings,
  ChevronDown,
  Eye,
  EyeOff,
  LoaderCircle,
  Search,
  type LucideIcon,
} from 'lucide-react';
import { clsx } from 'clsx';
import { useAppStore } from '@/store/useAppStore';
import { DashboardVerticalModules } from '@/components/dashboard/DashboardVerticalModules';
import { UsageMeter } from '@/components/billing/UsageMeter';
import {
  useMonthlyIncome,
  useOutstandingInvoices,
  useMonthlyExpenseVat,
  useMonthlyProfitLossReport,
  getDashboardPeriod,
  refreshDashboardQueries,
} from '@/hooks/useDashboardData';
import { formatCurrency, formatDateRange } from '@/lib/formatters';
import { getDashboardExpenseBreakdown, getDashboardIncomeExpenseTotals } from '@/lib/dashboardTotals';
import { DashboardFreshnessToolbar } from '@/components/dashboard/DashboardFreshnessToolbar';
import { useBrandTheme } from '@/hooks/useBrandTheme';
import { QuickExpenseMobile } from './QuickExpenseMobile';
import { QuickIncomeMobile } from './QuickIncomeMobile';
import { IconBadge, type IconTone } from '@/components/ui/IconBadge';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { PullToRefreshIndicator } from './PullToRefreshIndicator';
import { MobileOnboardingChecklist } from '@/components/OnboardingChecklist';
import { isItemLocked, visibleSectionsFor } from '@/components/layout/navConfig';
import { usePartner } from '@/partner/PartnerContext';
import { useUsage } from '@/hooks/useUsage';
import { useOrganisationCapabilityVisibility } from '@/hooks/useCapability';
import { ExecutiveHealthStrip } from '@/components/dashboard/ExecutiveHealthStrip';
import { ActionableExceptions } from '@/components/dashboard/ActionableExceptions';
import { SectionErrorBoundary } from '@/components/SectionErrorBoundary';

// ── Stat Card ────────────────────────────────────────────────────────────

function StatCard({
  label,
  value,
  valueTitle,
  subtext,
  metadata,
  tone = 'neutral',
  icon,
  isLoading,
  isRefreshing,
  onClick,
}: {
  label: string;
  value: string;
  valueTitle?: string;
  subtext?: string;
  metadata?: string;
  tone?: IconTone;
  icon: LucideIcon;
  isLoading?: boolean;
  isRefreshing?: boolean;
  onClick?: () => void;
}) {
  const { t } = useTranslation();
  const valueColor = {
    brand: 'text-brand-700',
    negative: 'text-red-600',
    neutral: 'text-gray-900',
    warning: 'text-amber-600',
    info: 'text-indigo-600',
  }[tone];

  if (isLoading) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-4 animate-pulse">
        <div className="flex items-center justify-between mb-3">
          <div className="h-3 w-16 rounded bg-gray-100" />
          <div className="h-9 w-9 rounded-2xl bg-gray-100" />
        </div>
        <div className="h-5 w-20 rounded bg-gray-100 mb-2" />
        <div className="h-2.5 w-14 rounded bg-gray-100" />
      </div>
    );
  }

  const className = clsx(
    'group min-h-[88px] min-w-0 w-full rounded-xl border border-[#DCE5EB] bg-white p-4 text-left shadow-sm transition-all touch-manipulation',
    onClick && 'active:scale-[0.97] active:bg-white',
  );
  const content = <>
    <div className="mb-3 flex items-center justify-between">
      <IconBadge icon={icon} tone={tone} size="sm" interactive={Boolean(onClick)} />
      {isRefreshing && <LoaderCircle className="h-4 w-4 animate-spin text-brand-600" aria-label={t('dashboard.refreshing')} />}
    </div>
    <p className="mb-0.5 text-[10px] font-bold uppercase tracking-widest text-gray-400">{label}</p>
    <p className={`min-w-0 whitespace-normal break-words [overflow-wrap:anywhere] text-[clamp(0.78rem,4vw,1rem)] font-black leading-snug tracking-tight tabular-nums ${valueColor}`} title={valueTitle ?? value}>
      {value}
    </p>
    {metadata && <p className="mt-1 whitespace-normal break-words text-[10px] font-medium text-gray-500">{metadata}</p>}
    {subtext && <p className="mt-1 whitespace-normal break-words text-[10px] font-medium uppercase text-gray-500">{subtext}</p>}
  </>;

  return onClick ? <button type="button" onClick={onClick} className={className}>{content}</button> : <div className={className}>{content}</div>;
}

function QuickActionButton({
  icon,
  tone,
  label,
  onClick,
}: {
  icon: LucideIcon;
  tone: IconTone;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={() => {
        try {
          if ('vibrate' in navigator) navigator.vibrate(5);
        } catch {
          // Haptic feedback is optional.
        }
        onClick();
      }}
      className="group flex min-h-[72px] flex-col items-center justify-center gap-2 rounded-2xl border border-gray-200 bg-white px-2 py-3 transition-transform active:scale-95 touch-manipulation"
    >
      <IconBadge icon={icon} tone={tone} size="sm" interactive />
      <span className="text-[10px] font-semibold text-gray-700 text-center leading-tight">{label}</span>
    </button>
  );
}

// ── Main ─────────────────────────────────────────────────────────────────

type MobileActionId = 'income' | 'expense' | 'invoice' | 'payroll' | 'stock' | 'contacts';
const DEFAULT_MOBILE_ACTIONS: MobileActionId[] = ['income', 'expense', 'invoice', 'payroll'];

function getMobilePreferences(): { quickActionIds: MobileActionId[]; pinnedPaths: string[] } {
  if (typeof window === 'undefined') return { quickActionIds: DEFAULT_MOBILE_ACTIONS, pinnedPaths: [] };
  try {
    const saved = localStorage.getItem('ledgr-mobile-dashboard-preferences');
    const preferences = saved ? JSON.parse(saved) as { quickActionIds?: MobileActionId[]; pinnedPaths?: string[] } : null;
    return { quickActionIds: preferences?.quickActionIds?.slice(0, 4) || DEFAULT_MOBILE_ACTIONS, pinnedPaths: preferences?.pinnedPaths || [] };
  } catch {
    return { quickActionIds: DEFAULT_MOBILE_ACTIONS, pinnedPaths: [] };
  }
}

export function MobileDashboard() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const { isFeatureEnabled } = usePartner();
  const { planTier } = useUsage();
  const isOrgCapabilityEnabled = useOrganisationCapabilityVisibility();
  const inventoryCapabilityEnabled = isOrgCapabilityEnabled('inventory');
  const constructionCapabilityEnabled = isOrgCapabilityEnabled('construction');
  const manufacturingCapabilityEnabled = isOrgCapabilityEnabled('manufacturing');
  const currentUser = useAppStore((s) => s.currentUser);
  const orientationLock = useAppStore((s) => s.orientationLock);
  const setOrientationLock = useAppStore((s) => s.setOrientationLock);
  const businessId = currentBusiness?.business?.id;
  const businessName = currentBusiness?.business?.name;
  const currencyCode = currentBusiness?.business?.base_currency || 'MWK';
  const dashboardPeriod = getDashboardPeriod(undefined, i18n.language);
  const formattedPeriodLabel = dashboardPeriod.formattedPeriodLabel;
  const periodMetadata = t('dashboard.metadata.period', { period: formatDateRange(dashboardPeriod.from, dashboardPeriod.to, i18n.language) });
  const asOfMetadata = t('dashboard.metadata.asOf', { date: new Date().toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' }) });
  const workspaceSections = visibleSectionsFor(isFeatureEnabled, currentBusiness?.role, isOrgCapabilityEnabled, planTier, currentBusiness?.business?.operating_models ?? null)
    .filter((section) => section.labelKey !== 'navigation.sections.overview');

  const [showExpense, setShowExpense] = useState(false);
  const [showIncome, setShowIncome] = useState(false);
  const [balanceVisible, setBalanceVisible] = useState(true);
  const [preferences] = useState(getMobilePreferences);
  const [quickActionIds, setQuickActionIds] = useState<MobileActionId[]>(preferences.quickActionIds);
  const [showActionEditor, setShowActionEditor] = useState(false);
  const [pinnedPaths, setPinnedPaths] = useState<string[]>(preferences.pinnedPaths);

  useEffect(() => {
    localStorage.setItem('ledgr-mobile-dashboard-preferences', JSON.stringify({ quickActionIds, pinnedPaths }));
  }, [quickActionIds, pinnedPaths]);

  const onRefresh = useCallback(
    () => refreshDashboardQueries(queryClient, businessId),
    [businessId, queryClient],
  );

  const { containerRef, pullDistance, isRefreshing, progress } = usePullToRefresh({ onRefresh, threshold: 70 });

  const income = useMonthlyIncome(businessId);
  const outstanding = useOutstandingInvoices(businessId);

  const plReport = useMonthlyProfitLossReport(businessId);
  const netProfit = plReport.data?.netProfit;
  const pnlTotals = plReport.data ? getDashboardIncomeExpenseTotals(plReport.data) : undefined;
  const expenseBreakdown = plReport.data ? getDashboardExpenseBreakdown(plReport.data) : undefined;
  const totalIncomeValue = pnlTotals?.income;
  // Same P&L basis as the desktop dashboard, hero, and chart — includes cost
  // of sales and other GL-only costs, so it can differ from the expense
  // register total on the Expenses page.
  const totalExpensesValue = pnlTotals?.expenses;
  const expensesSubtext = expenseBreakdown
    && Number.isFinite(expenseBreakdown.costOfSales)
    && Number.isFinite(expenseBreakdown.operatingExpenses)
    ? `${t('dashboard.forPeriod', { period: formattedPeriodLabel })} · ${t('dashboard.expensesBreakdown', {
        costOfSales: formatCurrency(expenseBreakdown.costOfSales, currencyCode, i18n.language),
        operatingExpenses: formatCurrency(expenseBreakdown.operatingExpenses, currencyCode, i18n.language),
      })}`
    : t('dashboard.forPeriod', { period: formattedPeriodLabel });

  const expenseVat = useMonthlyExpenseVat(businessId);
  const outputVat = income.data?.vatAmount ?? 0;
  const inputVat = expenseVat.data ?? 0;
  const netVat = outputVat - inputVat;

  const greeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  };

  const firstName = currentUser?.profile?.full_name?.split(' ')[0] ?? currentUser?.email?.split('@')[0] ?? 'there';
  const { logoUrl } = useBrandTheme();
  const isProfitPositive = netProfit !== undefined && netProfit >= 0;
  const mobileActions: Record<MobileActionId, { label: string; icon: LucideIcon; tone: IconTone; run: () => void }> = {
    income: { label: 'Income', icon: DollarSign, tone: 'brand', run: () => setShowIncome(true) },
    expense: { label: 'Expense', icon: Receipt, tone: 'negative', run: () => setShowExpense(true) },
    invoice: { label: 'Invoice', icon: FileText, tone: 'info', run: () => navigate('/income?action=invoice') },
    payroll: { label: 'Payroll', icon: Users, tone: 'neutral', run: () => navigate('/payroll/employees') },
    stock: { label: 'Stock', icon: Package, tone: 'brand', run: () => navigate('/warehouse') },
    contacts: { label: 'Contacts', icon: Users, tone: 'info', run: () => navigate('/contacts') },
  };

  return (
    <div ref={containerRef} className="relative flex w-full min-w-0 max-w-full flex-col gap-5 overflow-x-clip pb-[calc(6rem+env(safe-area-inset-bottom))] bg-[radial-gradient(120%_60%_at_0%_0%,rgba(14,124,90,0.06),transparent),radial-gradient(80%_50%_at_100%_20%,rgba(99,102,241,0.06),transparent)]">
      <PullToRefreshIndicator pullDistance={pullDistance} isRefreshing={isRefreshing} progress={progress} />

      <div className="space-y-4 px-1" data-testid="mobile-dashboard-executive-summary">
        <SectionErrorBoundary sectionName="Executive Health Summary" fallbackHeight="150px">
          <ExecutiveHealthStrip />
        </SectionErrorBoundary>
        <SectionErrorBoundary sectionName="Actionable Exceptions" fallbackHeight="220px">
          <ActionableExceptions
            construction={constructionCapabilityEnabled}
            manufacturing={manufacturingCapabilityEnabled}
            inventoryEnabled={inventoryCapabilityEnabled}
          />
        </SectionErrorBoundary>
      </div>

      {/* Header */}
      <div className="flex items-center justify-between px-1 pt-1">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative shrink-0">
            {logoUrl ? (
              <img src={logoUrl} alt="Business logo" className="h-12 w-12 rounded-2xl object-cover shadow-sm ring-2 ring-white" />
            ) : (
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-500 text-lg font-black text-white shadow-lg ring-2 ring-white">
                {firstName[0]?.toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0">
            <h1 className="text-[18px] font-black tracking-tight text-gray-900 leading-none">
              {greeting()}, <span className="text-brand-600">{firstName}</span>
            </h1>
            {businessName && (
              <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mt-1.5 truncate">{businessName}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event('ledgr:open-command-palette'))}
            aria-label="Search Ledgr"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white shadow-sm ring-1 ring-black/5 transition-transform active:scale-90 touch-manipulation"
          >
            <Search className="h-5 w-5 text-gray-600" />
          </button>
          <button
          onClick={() => navigate('/settings?tab=appearance')}
          aria-label="Settings"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white shadow-sm ring-1 ring-black/5 transition-transform active:scale-90 touch-manipulation"
        >
          <Settings className="h-5 w-5 text-gray-600" />
          </button>
        </div>
      </div>

      {businessId && <DashboardFreshnessToolbar businessId={businessId} compact />}

      {/* Orientation toggle card */}
      <div className="mx-2 mt-2 rounded-2xl bg-white/80 p-3 shadow-sm ring-1 ring-white/20 backdrop-blur-md">
        <button
          type="button"
          onClick={() => {
            const next = !orientationLock;
            setOrientationLock(next);
            try {
              const s = window.screen as unknown as { orientation?: { lock: (t: string) => Promise<void>; unlock: () => void } };
              if (next && s?.orientation?.lock) s.orientation.lock('portrait').catch(() => {});
              else if (!next && s?.orientation?.unlock) s.orientation.unlock();
            } catch { /* ignore */ }
          }}
          className="flex w-full items-center justify-between"
          aria-pressed={orientationLock}
        >
          <div className="text-left">
            <p className="text-xs font-black uppercase tracking-widest text-gray-900">Screen Rotation</p>
            <p className="text-[10px] font-medium text-gray-500">{orientationLock ? 'Locked to portrait' : 'Auto (device decides)'}</p>
          </div>
          <div className={`h-5 w-9 rounded-full transition-colors ${orientationLock ? 'bg-brand-600' : 'bg-gray-300'}`} aria-hidden="true">
            <div className={`h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${orientationLock ? 'translate-x-5' : 'translate-x-0.5'} mt-0.5`} />
          </div>
        </button>
      </div>

      {/* Hero */}
      <div className="relative overflow-hidden rounded-[1.75rem] p-5 shadow-xl shadow-brand-500/15 ring-1 ring-white/20">
        <div
          className={clsx(
            'absolute inset-0 transition-colors duration-300',
            netProfit === undefined ? 'bg-gray-100' : isProfitPositive ? 'bg-gradient-to-br from-brand-600 to-emerald-600' : 'bg-gradient-to-br from-red-600 to-rose-700',
          )}
        />
        <div className="relative z-10">
          {plReport.isLoading ? (
            <div className="animate-pulse space-y-4">
              <div className="h-3 w-24 rounded bg-white/20" />
              <div className="h-10 w-48 rounded bg-white/20" />
              <div className="h-4 w-32 rounded bg-white/20" />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-black uppercase tracking-[0.2em] text-white/80">{t('dashboard.netProfitPeriod', { period: formattedPeriodLabel })}</p>
                {plReport.isFetching && !plReport.isLoading && <LoaderCircle className="h-4 w-4 animate-spin text-white" aria-label={t('dashboard.refreshing')} />}
                <button
                  type="button"
                  onClick={() => setBalanceVisible((visible) => !visible)}
                  className="flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-[10px] font-bold text-white uppercase"
                  aria-label={balanceVisible ? 'Hide balance' : 'Show balance'}
                >
                  {balanceVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  {balanceVisible ? 'Hide' : 'Show'}
                </button>
                <div className="hidden rounded-full bg-white/20 px-3 py-1">
                  <p className="text-[10px] font-bold text-white uppercase">{new Date().toLocaleDateString('en-MW', { month: 'short', year: 'numeric' })}</p>
                </div>
              </div>

              <div className="mt-3">
                <p className="whitespace-normal break-words text-white font-black leading-tight tracking-tight tabular-nums" style={{ fontSize: 'clamp(1.15rem, 6vw, 2.1rem)' }}>
                  {netProfit !== undefined ? (isProfitPositive ? '+' : '-') : ''}
                  {balanceVisible ? formatCurrency(netProfit !== undefined ? Math.abs(netProfit) : 0, currencyCode, i18n.language) : '••••••'}
                </p>
                {!balanceVisible && <p className="mt-1 text-xs font-medium text-white/75">Balance hidden</p>}
                <p className="mt-1 text-[10px] font-medium text-white/70">{periodMetadata}</p>
              </div>

              <div className="mt-5 flex items-center justify-between border-t border-white/15 pt-3">
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white/20">
                    {isProfitPositive ? <TrendingUp className="h-4 w-4 text-white" /> : <TrendingDown className="h-4 w-4 text-white" />}
                  </div>
                  <div>
                    <p className="text-[9px] font-bold uppercase tracking-wider text-white/60 leading-none">Status</p>
                    <p className="text-xs font-black text-white mt-0.5">{isProfitPositive ? 'Surplus' : 'Deficit'}</p>
                  </div>
                </div>
                <button onClick={() => navigate('/reports/profit-loss')} className="rounded-xl bg-white/20 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-white active:scale-95">
                  Insights
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
        <StatCard label="Income" value={totalIncomeValue !== undefined ? formatCurrency(totalIncomeValue, currencyCode, i18n.language) : formatCurrency(0, currencyCode, i18n.language)} valueTitle={totalIncomeValue !== undefined ? formatCurrency(totalIncomeValue, currencyCode, i18n.language) : formatCurrency(0, currencyCode, i18n.language)} subtext={income.data ? t('dashboard.collectedForPeriod', { amount: formatCurrency(income.data.amountPaid, currencyCode, i18n.language), period: formattedPeriodLabel }) : t('dashboard.forPeriod', { period: formattedPeriodLabel })} metadata={periodMetadata} tone="brand" icon={TrendingUp} isLoading={plReport.isLoading || income.isLoading} isRefreshing={plReport.isFetching || income.isFetching} onClick={() => navigate('/income')} />
        <StatCard label="Expenses" value={totalExpensesValue !== undefined ? formatCurrency(totalExpensesValue, currencyCode, i18n.language) : formatCurrency(0, currencyCode, i18n.language)} valueTitle={totalExpensesValue !== undefined ? formatCurrency(totalExpensesValue, currencyCode, i18n.language) : formatCurrency(0, currencyCode, i18n.language)} subtext={expensesSubtext} metadata={periodMetadata} tone="negative" icon={Receipt} isLoading={plReport.isLoading} isRefreshing={plReport.isFetching} onClick={() => navigate('/expenses')} />
        <StatCard label="Outstanding" value={outstanding.data ? formatCurrency(outstanding.data.total, currencyCode, i18n.language) : formatCurrency(0, currencyCode, i18n.language)} valueTitle={outstanding.data ? formatCurrency(outstanding.data.total, currencyCode, i18n.language) : formatCurrency(0, currencyCode, i18n.language)} subtext={outstanding.data ? `${outstanding.data.count} invoices` : undefined} metadata={asOfMetadata} tone="info" icon={FileText} isLoading={outstanding.isLoading} isRefreshing={outstanding.isFetching} onClick={() => navigate('/invoices')} />
        <StatCard label="VAT" value={formatCurrency(Math.abs(netVat), currencyCode, i18n.language)} valueTitle={formatCurrency(Math.abs(netVat), currencyCode, i18n.language)} subtext={t(netVat >= 0 ? 'dashboard.payableToMraForPeriod' : 'dashboard.refundableVatForPeriod', { period: formattedPeriodLabel })} metadata={periodMetadata} tone="warning" icon={Percent} isLoading={expenseVat.isLoading || income.isLoading} isRefreshing={expenseVat.isFetching || income.isFetching} onClick={() => navigate('/tax')} />
      </div>

      <DashboardVerticalModules mobile />

      {/* Personal quick actions */}
      <section className="px-1" aria-labelledby="quick-actions-title">
        <div className="mb-3 flex items-center justify-between">
          <p id="quick-actions-title" className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-400 dark:text-slate-400">Quick actions</p>
          <button type="button" onClick={() => setShowActionEditor((open) => !open)} className="text-[10px] font-black uppercase tracking-widest text-brand-700">{showActionEditor ? 'Done' : 'Customize'}</button>
        </div>
        {showActionEditor && (
          <div className="mb-3 rounded-2xl bg-brand-50 p-3">
            <p className="mb-2 text-xs font-medium text-brand-900">Choose up to four. Remove an action and add it again to move it to the end.</p>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(mobileActions) as MobileActionId[])
                .filter((id) => id !== 'stock' || inventoryCapabilityEnabled)
                .map((id) => {
                  const selected = quickActionIds.includes(id);
                  return <button key={id} type="button" onClick={() => setQuickActionIds((ids) => selected ? ids.filter((item) => item !== id) : ids.length < 4 ? [...ids, id] : ids)} className={clsx('rounded-full px-3 py-1.5 text-xs font-semibold', selected ? 'bg-brand-700 text-white' : 'bg-white text-gray-700')} aria-pressed={selected}>{mobileActions[id].label}</button>;
                })}
            </div>
          </div>
        )}
        <div className="grid grid-cols-4 gap-2">
          {quickActionIds
            .filter((id) => id !== 'stock' || inventoryCapabilityEnabled)
            .map((id) => <QuickActionButton key={id} {...mobileActions[id]} onClick={mobileActions[id].run} />)}
        </div>
      </section>

      <UsageMeter />
      <MobileOnboardingChecklist />

      {/* All desktop workspaces stay reachable on mobile without crowding the home screen. */}
      <section className="px-1" aria-labelledby="mobile-workspaces">
        <div className="mb-3">
          <p id="mobile-workspaces" className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-400">All workspaces</p>
          <div className="mt-1 flex items-center justify-between gap-3">
            <p className="text-xs text-gray-500 dark:text-slate-400">Open any Ledgr tool when you need it.</p>
            <button type="button" onClick={() => setPinnedPaths((paths) => paths.length ? [] : workspaceSections.flatMap((section) => section.items).filter((item) => Boolean(item.path)).slice(0, 4).map((item) => item.path!))} className="shrink-0 text-[10px] font-black uppercase tracking-widest text-brand-700 dark:text-brand-300">{pinnedPaths.length ? 'Clear pins' : 'Pin essentials'}</button>
          </div>
        </div>
        {pinnedPaths.length > 0 && (
          <div className="mb-3 grid grid-cols-2 gap-2">
            {workspaceSections.flatMap((section) => section.items).filter((item) => Boolean(item.path) && pinnedPaths.includes(item.path!)).map((item) => {
              const Icon = item.icon;
              return <button key={item.path} type="button" onClick={() => navigate(item.path!)} className="flex min-h-[56px] items-center gap-2 rounded-xl bg-brand-50 px-3 text-left text-xs font-bold text-brand-900 dark:bg-slate-800 dark:text-brand-200"><Icon className="h-4 w-4" />{t(item.labelKey)}</button>;
            })}
          </div>
        )}
        <div className="space-y-2">
          {workspaceSections.map((section) => (
            <details key={section.labelKey} className="group overflow-hidden rounded-xl border border-white bg-white/75 shadow-sm backdrop-blur-sm dark:border-slate-700 dark:bg-slate-900/80">
              <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between px-4 py-3 touch-manipulation">
                <span className="text-xs font-black uppercase tracking-widest text-gray-800 dark:text-slate-100">{t(section.labelKey)}</span>
                <ChevronDown className="h-4 w-4 text-gray-400 transition-transform group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="grid grid-cols-2 gap-2 border-t border-gray-100 p-2 dark:border-slate-700">
                {section.items.map((item) => {
                  // Pass 2 of visibleSectionsFor marks plan-locked items.
                  const locked = item.locked ?? isItemLocked(item, planTier, section.minPlan);
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => navigate(locked ? '/settings?tab=billing' : (item.path ?? '/dashboard'))}
                      className={clsx(
                        'flex min-h-[76px] items-center gap-2 rounded-xl p-3 text-left transition-colors active:scale-[0.98]',
                        locked ? 'bg-gray-50 text-gray-500 dark:bg-slate-800 dark:text-slate-400' : 'bg-white hover:bg-brand-50 active:bg-brand-50 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 dark:active:bg-slate-700',
                      )}
                    >
                      <div className="relative">
                        <IconBadge icon={Icon} tone="brand" size="sm" interactive={!locked} />
                        {locked && <Lock className="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full bg-white p-0.5 text-gray-500" aria-label="Upgrade required" />}
                      </div>
                      <span className="line-clamp-2 text-xs font-bold leading-tight">{t(item.labelKey)}</span>
                    </button>
                  );
                })}
              </div>
            </details>
          ))}
        </div>
      </section>

      {businessId && (
        <>
          <QuickExpenseMobile businessId={businessId} open={showExpense} onClose={() => setShowExpense(false)} />
          <QuickIncomeMobile businessId={businessId} open={showIncome} onClose={() => setShowIncome(false)} />
        </>
      )}
    </div>
  );
}
