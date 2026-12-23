import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { PlanGate } from '@/components/billing/PlanGate';
import { ProjectsSection } from '@/components/construction/projects/ProjectsSection';
import { ProjectDetail } from '@/components/construction/projects/ProjectDetail';
import { RetentionAgingReport } from '@/components/construction/reports/RetentionAgingReport';
import { Link, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { HardHat, ShieldCheck } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { repos } from '@/lib/repositories';
import { CONSTRUCTION_CAPABILITIES, CONSTRUCTION_CAPABILITY_LABELS } from '@/dal/repositories/ConstructionProcurementRepository';
import { JOURNAL_BOUNDARY_NOTE } from '@/lib/construction/constructionWorkspaceView';
import { ConstructionOverviewSection } from '@/components/construction/ConstructionOverviewSection';
import { ConstructionPurchaseOrdersSection } from '@/components/construction/ConstructionPurchaseOrdersSection';
import { ConstructionReceiptsSection } from '@/components/construction/ConstructionReceiptsSection';
import { ConstructionBillMatchingSection } from '@/components/construction/ConstructionBillMatchingSection';
import { ConstructionMaterialIssuesSection } from '@/components/construction/ConstructionMaterialIssuesSection';
import { ConstructionReturnsSection } from '@/components/construction/ConstructionReturnsSection';
import { ConstructionSetupSection } from '@/components/construction/ConstructionSetupSection';
import { ErrorBanner, LoadingBlock } from '@/components/construction/constructionUi';

/**
 * The Construction workspace.
 *
 * It is a thin, honest shell over the existing database command layer:
 * every screen reads with a member-scoped SELECT and writes only through a
 * construction command. Capabilities are read from the server
 * (`construction_procurement_capabilities_for`) and are used to enable or disable
 * controls with a visible reason — the database refuses the command regardless.
 *
 * Deep links: `/construction?section=…` is not used. Each section has its own
 * path, and record selection uses query parameters (`?po=`, `?grn=`, `?issue=`),
 * so a screen can be linked, reloaded and tested on its own.
 */

const SECTIONS = [
  { path: '/construction/projects', label: 'construction.projects.title' },
  { path: '/construction/retention', label: 'construction.reports.retentionAging.tabTitle' },
  { path: '/construction', label: 'construction.procurement.workspace.overview' },
  { path: '/construction/purchase-orders', label: 'construction.procurement.workspace.purchaseOrders' },
  { path: '/construction/receipts', label: 'construction.procurement.workspace.receipts' },
  { path: '/construction/bill-matching', label: 'construction.procurement.workspace.billMatching' },
  { path: '/construction/material-issues', label: 'construction.procurement.workspace.materialIssues' },
  { path: '/construction/returns', label: 'construction.procurement.workspace.materialReturns' },
  { path: '/construction/setup', label: 'construction.procurement.workspace.setup' },
] as const;

export function ConstructionWorkspacePage() {
  return (
    <PlanGate minPlan="enterprise" featureNameKey="navigation.sections.construction">
      <ConstructionWorkspacePageContent />
    </PlanGate>
  );
}

function ConstructionWorkspacePageContent() {
  const { t } = useTranslation();
  const location = useLocation();
  const currentBusiness = useAppStore((state) => state.currentBusiness);
  const businessId = currentBusiness?.business?.id ?? null;
  const businessName = currentBusiness?.business?.name ?? '';

  const capabilitiesQuery = useQuery({
    queryKey: ['construction', 'capabilities', businessId],
    queryFn: () => repos.construction.findCapabilities(businessId as string),
    enabled: Boolean(businessId),
    staleTime: 30_000,
  });

  const capabilities = useMemo(() => capabilitiesQuery.data ?? [], [capabilitiesQuery.data]);
  const heldCapabilities = useMemo(
    () =>
      capabilities.filter(
        (code) =>
          code in CONSTRUCTION_CAPABILITY_LABELS ||
          (Object.values(CONSTRUCTION_CAPABILITIES) as readonly string[]).includes(code),
      ),
    [capabilities],
  );

  // Path-based tab selection. `startsWith` keeps deep links such as
  // `/construction/purchase-orders?po=…` on the right tab.
  const activePath = SECTIONS.reduce((matched, section) => {
    if (location.pathname === section.path) return section.path;
    if (section.path !== '/construction' && location.pathname.startsWith(`${section.path}/`)) return section.path;
    return matched;
  }, '/construction');

  if (!businessId) {
    return (
      <div className="px-4 py-6">
        <ErrorBanner message={t('construction.procurement.workspace.selectBusiness')} />
      </div>
    );
  }

  return (
    <div className="ledgr-specialised-workspace construction-workspace mx-auto max-w-[1200px] space-y-5 px-4 py-6">
      <header className="mb-5 rounded-2xl border border-slate-200 bg-slate-50 p-5 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
            <HardHat className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-xl font-semibold text-slate-900">{t('construction.procurement.workspace.title')}</h1>
            <p className="text-sm text-slate-500">
              {businessName
                ? t('construction.procurement.workspace.subtitleWithBusiness', { businessName })
                : t('construction.procurement.workspace.subtitle')}
            </p>
          </div>
        </div>
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
          {JOURNAL_BOUNDARY_NOTE}
        </p>
      </header>

      <nav className="mb-5 flex flex-wrap gap-1 border-b border-slate-200" aria-label={t('construction.procurement.workspace.sectionsAriaLabel')}>
        {SECTIONS.map((section) => {
          const active = section.path === activePath;
          return (
            <Link
              key={section.path}
              to={section.path}
              aria-current={active ? 'page' : undefined}
              className={
                active
                  ? 'border-b-2 border-blue-600 px-3 py-2 text-sm font-semibold text-blue-700'
                  : 'border-b-2 border-transparent px-3 py-2 text-sm text-slate-600 hover:border-blue-300 hover:text-slate-900'
              }
            >
              {section.label.startsWith('construction.') ? t(section.label) : section.label}
            </Link>
          );
        })}
      </nav>

      {capabilitiesQuery.isLoading ? <LoadingBlock label={t('construction.procurement.workspace.checkingCapabilities')} /> : null}
      {capabilitiesQuery.isError ? (
        <ErrorBanner
          message={t('construction.procurement.workspace.capabilitiesError', {
            detail:
              capabilitiesQuery.error instanceof Error
                ? capabilitiesQuery.error.message
                : t('construction.procurement.shared.unknownError'),
          })}
        />
      ) : null}

      {capabilitiesQuery.isSuccess ? (
        <CapabilitySummary held={heldCapabilities} all={Object.values(CONSTRUCTION_CAPABILITIES)} />
      ) : null}

      <div className="mt-5 space-y-6">
        {activePath === '/construction/projects' ? (location.pathname === '/construction/projects' ?
          <ProjectsSection key={businessId} businessId={businessId} capabilities={capabilities} /> :
          <ProjectDetail key={businessId} businessId={businessId} projectId={location.pathname.split('/')[3]} capabilities={capabilities} />) : null}
        {activePath === '/construction/retention' ? (
          <RetentionAgingReport key={businessId} businessId={businessId} capabilities={capabilities} />
        ) : null}
        {activePath === '/construction' ? <ConstructionOverviewSection businessId={businessId} capabilities={capabilities} /> : null}
        {activePath === '/construction/purchase-orders' ? (
          <ConstructionPurchaseOrdersSection businessId={businessId} capabilities={capabilities} />
        ) : null}
        {activePath === '/construction/receipts' ? (
          <ConstructionReceiptsSection businessId={businessId} capabilities={capabilities} />
        ) : null}
        {activePath === '/construction/bill-matching' ? (
          <ConstructionBillMatchingSection businessId={businessId} capabilities={capabilities} />
        ) : null}
        {activePath === '/construction/material-issues' ? (
          <ConstructionMaterialIssuesSection businessId={businessId} capabilities={capabilities} />
        ) : null}
        {activePath === '/construction/returns' ? (
          <ConstructionReturnsSection businessId={businessId} capabilities={capabilities} />
        ) : null}
        {activePath === '/construction/setup' ? (
          <ConstructionSetupSection businessId={businessId} capabilities={capabilities} />
        ) : null}
      </div>
    </div>
  );
}

function CapabilitySummary({ held, all }: { held: string[]; all: string[] }) {
  const { t } = useTranslation();
  const missing = all.filter((code) => !held.includes(code));
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('construction.procurement.workspace.yourCapabilities')}</span>
        {held.length === 0 ? (
          <span className="text-xs text-slate-600">
            {t('construction.procurement.workspace.noneGranted')}
          </span>
        ) : (
          held.map((code) => (
            <span key={code} className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
              {CONSTRUCTION_CAPABILITY_LABELS[code] ?? code}
            </span>
          ))
        )}
      </div>
      {missing.length > 0 && held.length > 0 ? (
        <p className="mt-2 text-xs text-slate-500">
          {t('construction.procurement.workspace.notGranted', {
            list: missing.map((code) => CONSTRUCTION_CAPABILITY_LABELS[code] ?? code).join(', '),
          })}
        </p>
      ) : null}
    </div>
  );
}
