import { NavLink, useNavigate } from 'react-router';
import {
  LayoutDashboard,
  DollarSign,
  Package,
  BarChart2,
  Scale,
  TrendingUp,
  MoreHorizontal,
  Plus,
  Wallet,
  Receipt,
  FileText,
  Users,
  CalendarDays,
  BookOpen,
  Percent,
  Landmark,
  BookUser,
  Sparkles,
  Lock,
  LogOut,
  Warehouse,
  ArrowLeftRight,
  MapPin,
  CircleDollarSign,
  Coins,
  Target,
  Calculator,
  type LucideIcon,
} from 'lucide-react';
import { clsx } from 'clsx';
import { useState, useMemo, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { IconBadge, type IconTone } from '@/components/ui/IconBadge';
import { ThemeToggle } from '@/components/layout/ThemeToggle';
import { QuickExpenseMobile } from '@/components/mobile/QuickExpenseMobile';
import { QuickIncomeMobile } from '@/components/mobile/QuickIncomeMobile';
import { useUsage } from '@/hooks/useUsage';
import { isItemLocked, isOperatingModelEligible, navItemForPath, navLabelResolver, planRequiredForItem } from '@/components/layout/navConfig';
import { buildNavigation } from '@/config/navigation';
import { navIcon } from '@/config/navigationIcons';
import { getHomePathForRole, isPathAllowedForRole, usePermissions } from '@/hooks/usePermissions';
import { usePartner } from '@/partner/PartnerContext';
import type { PartnerFeatureKey } from '@/types/partners';
import { useOrganisationCapabilityVisibility } from '@/hooks/useCapability';
import { pushUpgradeRequired } from '@/lib/notifications';

const BOTTOM_NAV_ITEMS = [
  { labelKey: 'navigation.items.dashboard', path: '/dashboard', icon: LayoutDashboard },
  { labelKey: 'navigation.sections.finance', path: '/income', icon: DollarSign },
  { labelKey: 'navigation.sections.inventory', path: '/products', icon: Package },
  { labelKey: 'navigation.items.reports', path: '/reports/trial-balance', icon: BarChart2 },
];

/** Four clinical tabs replace the generic trading tabs for a clinic tenant. */
const CLINICAL_BOTTOM_NAV_ITEMS = [
  { labelKey: 'nav.clinicHub', path: '/healthcare', icon: navIcon('Activity') },
  { labelKey: 'nav.patientBilling', path: '/healthcare/billing', icon: navIcon('Receipt') },
  { labelKey: 'nav.pharmacyDispensary', path: '/healthcare/pharmacy', icon: navIcon('Pill') },
  { labelKey: 'nav.insuranceClaims', path: '/healthcare/insurance', icon: navIcon('ShieldCheck') },
];

/**
 * Four primary tabs plus the FAB and the More button is what fits the
 * 64px bar at 360px wide (each tab is min-w-48px). Cap the list so adding
 * POS for till roles cannot overflow small phones.
 */
const MAX_PRIMARY_TABS = 4;

const ALL_MORE_MENU_ITEMS: {
  labelKey: string;
  path: string;
  icon: LucideIcon;
  tone: IconTone;
  partnerFeature?: PartnerFeatureKey;
}[] = [
  { labelKey: 'nav.reports.trialBalance', path: '/reports/trial-balance', icon: Scale, tone: 'brand' },
  { labelKey: 'nav.reports.profitLoss', path: '/reports/profit-loss', icon: TrendingUp, tone: 'info' },
  { labelKey: 'nav.reports.balanceSheet', path: '/reports/balance-sheet', icon: Landmark, tone: 'brand' },
  { labelKey: 'nav.reports.cashFlow', path: '/reports/cash-flow', icon: Wallet, tone: 'info' },
  { labelKey: 'navigation.items.fxRevaluation', path: '/reports/fx-revaluation', icon: CircleDollarSign, tone: 'brand' },
  { labelKey: 'navigation.items.budgets', path: '/reports/budgets', icon: Target, tone: 'brand' },
  { labelKey: 'navigation.items.depreciation', path: '/reports/depreciation', icon: Calculator, tone: 'brand' },
  { labelKey: 'navigation.items.expenses', path: '/expenses', icon: Receipt, tone: 'negative' },
  { labelKey: 'navigation.items.invoices', path: '/invoices', icon: FileText, tone: 'info' },
  { labelKey: 'payroll.employees', path: '/payroll/employees', icon: Users, tone: 'neutral', partnerFeature: 'payroll' },
  { labelKey: 'payroll.payRuns', path: '/payroll/pay-runs', icon: FileText, tone: 'info', partnerFeature: 'payroll' },
  { labelKey: 'payroll.leave', path: '/payroll/leave', icon: CalendarDays, tone: 'info', partnerFeature: 'payroll' },
  { labelKey: 'payroll.taxConfig', path: '/payroll/tax-config', icon: Percent, tone: 'brand', partnerFeature: 'payroll' },
  { labelKey: 'navigation.items.accounts', path: '/accounts', icon: BookOpen, tone: 'brand' },
  { labelKey: 'navigation.items.tax', path: '/tax', icon: Percent, tone: 'warning' },
  { labelKey: 'navigation.items.assets', path: '/assets', icon: Landmark, tone: 'info' },
  { labelKey: 'navigation.items.contacts', path: '/contacts', icon: BookUser, tone: 'neutral' },
  { labelKey: 'navigation.items.locations', path: '/locations', icon: MapPin, tone: 'brand' },
  { labelKey: 'navigation.items.warehouse', path: '/warehouse', icon: Warehouse, tone: 'brand', partnerFeature: 'inventory' },
  { labelKey: 'navigation.items.transfers', path: '/transfers', icon: ArrowLeftRight, tone: 'brand', partnerFeature: 'inventory' },
  { labelKey: 'navigation.sections.ai', path: '/ai', icon: Sparkles, tone: 'brand', partnerFeature: 'ai_advisor' },
  { labelKey: 'navigation.items.exchangeRates', path: '/settings/exchange-rates', icon: Coins, tone: 'brand' },
  { labelKey: 'navigation.items.tools', path: '/tools', icon: BarChart2, tone: 'brand' },
];

function vibrate(ms = 10) {
  try {
    if ('vibrate' in navigator) navigator.vibrate(ms);
  } catch {
    /* ignore */
  }
}

export function BottomNav() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [moreOpen, setMoreOpen] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [showExpense, setShowExpense] = useState(false);
  const [showIncome, setShowIncome] = useState(false);
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const operatingModels = currentBusiness?.business?.operating_models ?? null;
  const businessId = currentBusiness?.business?.id;
  const { planTier } = useUsage();
  const clinicalNavigation = useMemo(
    () => buildNavigation({ subscriptionPlan: planTier, operatingModels }),
    [operatingModels, planTier],
  );
  const isClinicalWorkspace = clinicalNavigation.some(
    (section) => section.key === 'clinical_operations',
  );

  const { isFeatureEnabled } = usePartner();
  const isOrgCapabilityEnabled = useOrganisationCapabilityVisibility();
  const { canWrite } = usePermissions();
  const role = currentBusiness?.role || null;
  const clinicalRole = currentBusiness?.clinical_role ?? null;

  // Role filtering mirrors the desktop sidebar (navConfig.visibleSectionsFor):
  // hide what the role cannot open, instead of rendering a tab that RoleRoute
  // would immediately bounce back to the role's home page. When the role is
  // not yet known we keep the (plan-filtered) default list. Memoized because
  // the item lists below derive from it.
  const allowedForRole = useCallback(
    (path: string) => !role || isPathAllowedForRole(role, path.split('?')[0], clinicalRole),
    [clinicalRole, role],
  );

  // Till-centric roles get the POS tab first — it is their home route, but
  // only in a business that actually has POS. Without the capability
  // predicate a construction cashier's "home" would still point at the
  // gated till even though the POS tab itself is filtered out below.
  const posNavItem = navItemForPath('/pos');
  const homeIsPos = Boolean(role)
    && getHomePathForRole(role, isOrgCapabilityEnabled) === '/pos'
    && Boolean(posNavItem && isOperatingModelEligible(posNavItem, operatingModels));

  // Both lists are derived in a memo so their identity stays stable: the
  // left/right FAB split below memoizes on `bottomItems`. The bar keeps its own
  // item lists rather than reading NAV_SECTIONS, so it resolves labels through
  // the shared construction table — a construction business reads Site Stores /
  // Material Transfers here exactly as it does in the sidebar.
  const { bottomItems, moreItems } = useMemo(() => {
    const navLabelFor = navLabelResolver(isOrgCapabilityEnabled, operatingModels);
    const sourcePrimaryItems = isClinicalWorkspace
      ? CLINICAL_BOTTOM_NAV_ITEMS
      : homeIsPos && posNavItem
        ? [posNavItem, ...BOTTOM_NAV_ITEMS]
        : BOTTOM_NAV_ITEMS;
    const primaryItems = sourcePrimaryItems
      .filter((item) => Boolean(item.path))
      .map((item) => ({
        ...item,
        path: item.path!,
        labelKey: navLabelFor(item.labelKey),
      }));
    const sourceMoreItems: Array<{
      labelKey: string;
      path: string;
      icon: LucideIcon;
      tone: IconTone;
      partnerFeature?: PartnerFeatureKey;
    }> = isClinicalWorkspace
      ? clinicalNavigation
          .flatMap((section) => section.items)
          .flatMap((item) => item.children?.length
            ? item.children.map((child) => ({
                labelKey: child.labelKey,
                path: child.path,
                icon: navIcon(child.icon ?? item.icon),
                tone: 'brand' as IconTone,
              }))
            : item.path
              ? [{
                  labelKey: item.labelKey,
                  path: item.path,
                  icon: navIcon(item.icon),
                  tone: 'brand' as IconTone,
                }]
              : [])
          .filter((item) => !CLINICAL_BOTTOM_NAV_ITEMS.some((tab) => tab.path === item.path))
      : ALL_MORE_MENU_ITEMS;

    return {
      bottomItems: primaryItems
        .filter((i) => {
          const navItem = navItemForPath(i.path);
          if (navItem?.partnerFeature && !isFeatureEnabled(navItem.partnerFeature)) return false;
          if (navItem && !isOperatingModelEligible(navItem, operatingModels)) return false;
          return !navItem?.requiresOrgCapability
            || isOrgCapabilityEnabled(navItem.requiresOrgCapability);
        })
        .filter((i) => allowedForRole(i.path))
        .slice(0, MAX_PRIMARY_TABS),
      moreItems: sourceMoreItems
        .filter((i) => !i.partnerFeature || isFeatureEnabled(i.partnerFeature))
        .filter((i) => {
          const navItem = navItemForPath(i.path);
          if (navItem && !isOperatingModelEligible(navItem, operatingModels)) return false;
          return !navItem?.requiresOrgCapability || isOrgCapabilityEnabled(navItem.requiresOrgCapability);
        })
        .filter((i) => allowedForRole(i.path))
        .map((i) => ({ ...i, labelKey: navLabelFor(i.labelKey) })),
    };
  }, [homeIsPos, posNavItem, isFeatureEnabled, isOrgCapabilityEnabled, operatingModels, allowedForRole, isClinicalWorkspace, clinicalNavigation]);

  // The FAB writes, so an action needs both gates:
  //   canWrite             — a viewer or auditor may open /income and /expenses
  //                          but must not write; usePermissions mirrors the DB
  //                          write tier, so this also stops the FAB offering an
  //                          action the database would reject.
  //   route allowed        — the screen the action writes through. Keeps
  //                          "Record expense" away from a cashier and "New
  //                          invoice" away from a stock clerk, matching
  //                          20260922000000_pos_role_write_scope.sql. A role
  //                          with no action left gets no FAB at all.
  // A till role writes sales through its own authority (can_operate_pos), not
  // through the master-data write tier — canWrite is false for a cashier now
  // that can_write_business_data carries production's 15 roles, but the till
  // must keep its "New invoice" action. Gating the POS/income actions on
  // canWrite would have hidden the one button a cashier exists to press, while
  // everything else stays behind both gates.
  const TILL_WRITE_ROLES = ['cashier', 'manager', 'stock_clerk'];
  const isTillWriter = TILL_WRITE_ROLES.includes(role ?? '');
  const mayWrite = canWrite || isTillWriter;
  const canQuickAdd = (path: string) => mayWrite && allowedForRole(path);
  const canCreateInvoice = !isClinicalWorkspace && canQuickAdd('/income');
  const canRecordIncome = !isClinicalWorkspace && canQuickAdd('/income');
  const canRecordExpense = canQuickAdd('/expenses');
  const canRecordStock = !isClinicalWorkspace
    && canQuickAdd('/warehouse')
    && isOrgCapabilityEnabled('inventory');
  // Same construction-vocabulary pattern as the nav label overrides: site
  // staff move materials, not stock. Construction resolves from the
  // organisation profile, so this matches the sidebar in every plan/role.
  const stockMovementLabelKey = isOrgCapabilityEnabled('construction')
    ? 'navigation.fab.materialMovement'
    : 'navigation.fab.stockMovement';
  const hasFabActions = canCreateInvoice || canRecordIncome || canRecordExpense || canRecordStock;

  // Dynamic balanced split for FAB centering
  const { leftItems, rightItems } = useMemo(() => {
    const mid = Math.ceil(bottomItems.length / 2);
    return {
      leftItems: bottomItems.slice(0, mid),
      rightItems: bottomItems.slice(mid),
    };
  }, [bottomItems]);

  // Single backdrop closes both menus, and Escape closes too
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setFabOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const isAnySheetOpen = moreOpen || fabOpen;

  return (
    <>
      {/* Unified backdrop */}
      {isAnySheetOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/20 backdrop-blur-[2px] lg:hidden"
          onClick={() => {
            setMoreOpen(false);
            setFabOpen(false);
          }}
          aria-hidden="true"
        />
      )}

      {/* More menu */}
      {moreOpen && (
        <div className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-4 right-4 z-50 rounded-2xl border border-gray-200 bg-white p-4 shadow-xl lg:hidden">
          <p className="mb-3 text-xs font-semibold text-gray-700">{t('common.more')}</p>
          <div className="mb-2 flex items-center justify-between rounded-xl border border-gray-100 bg-gray-50 px-3 py-2">
            <span className="text-sm font-medium text-gray-700">{t('common.theme', 'Theme')}</span>
            <ThemeToggle />
          </div>
          <div className="grid grid-cols-3 gap-2">
            {moreItems.map((item) => {
              const navItem = navItemForPath(item.path);
              const locked = navItem ? isItemLocked(navItem, planTier) : false;
              const handleMoreClick = (e: React.MouseEvent) => {
                if (locked) {
                  e.preventDefault();
                  pushUpgradeRequired(t(item.labelKey), navItem ? planRequiredForItem(navItem)?.name ?? 'a higher plan' : 'a higher plan', businessId);
                  setMoreOpen(false);
                  return;
                }
                vibrate(10);
                setMoreOpen(false);
              };

              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  onClick={handleMoreClick}
                  className={({ isActive }) =>
                    clsx(
                      'group flex min-h-[84px] flex-col items-center justify-center gap-1.5 rounded-xl px-2 py-3 text-center transition-colors active:bg-gray-50',
                      isActive && 'bg-brand-50 ring-1 ring-brand-100'
                    )
                  }
                >
                  <div className="relative">
                    <IconBadge icon={item.icon} tone={item.tone} size="sm" interactive />
                    {locked && <Lock className="absolute -right-0.5 -top-0.5 h-3 w-3 text-gray-400" />}
                  </div>
                  <span className="text-xs font-medium leading-tight text-gray-700">{t(item.labelKey)}</span>
                </NavLink>
              );
            })}
          </div>
          <button
            type="button"
            onClick={async () => {
              await supabase.auth.signOut();
              navigate('/login', { replace: true });
              setMoreOpen(false);
            }}
            className="mt-3 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-bold uppercase tracking-widest text-red-700 transition-colors hover:bg-red-50"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            {t('auth.signOut')}
          </button>
        </div>
      )}

      {/* FAB action menu */}
      {fabOpen && (
        <div className="fixed bottom-[calc(6rem+env(safe-area-inset-bottom))] left-1/2 z-50 -translate-x-1/2 lg:hidden">
          <div className="flex flex-col items-center gap-3">
            {canCreateInvoice && (
            <button
              onClick={() => {
                vibrate(10);
                setFabOpen(false);
                navigate('/income?action=invoice');
              }}
              className="group flex min-h-[48px] items-center gap-3 rounded-2xl border border-gray-100 bg-white px-5 py-3 shadow-lg active:scale-95"
            >
              <IconBadge icon={FileText} tone="info" size="sm" interactive />
              <span className="text-sm font-semibold text-gray-900">New invoice</span>
            </button>
            )}
            {canRecordStock && (
            <button
              onClick={() => {
                vibrate(10);
                setFabOpen(false);
                navigate('/warehouse');
              }}
              className="group flex min-h-[48px] items-center gap-3 rounded-2xl border border-gray-100 bg-white px-5 py-3 shadow-lg active:scale-95"
            >
              <IconBadge icon={Package} tone="brand" size="sm" interactive />
              <span className="text-sm font-semibold text-gray-900">{t(stockMovementLabelKey)}</span>
            </button>
            )}
            {canRecordIncome && (
            <button
              onClick={() => {
                vibrate(10);
                setFabOpen(false);
                setShowIncome(true);
              }}
              className="group flex min-h-[48px] items-center gap-3 rounded-2xl border border-gray-100 bg-white px-5 py-3 shadow-lg active:scale-95"
            >
              <IconBadge icon={Wallet} tone="brand" size="sm" interactive />
              <span className="text-sm font-semibold text-gray-900">{t('common.recordIncome')}</span>
            </button>
            )}
            {canRecordExpense && (
            <button
              onClick={() => {
                vibrate(10);
                setFabOpen(false);
                setShowExpense(true);
              }}
              className="group flex min-h-[48px] items-center gap-3 rounded-2xl border border-gray-100 bg-white px-5 py-3 shadow-lg active:scale-95"
            >
              <IconBadge icon={Receipt} tone="negative" size="sm" interactive />
              <span className="text-sm font-semibold text-gray-900">{t('common.recordExpense')}</span>
            </button>
            )}
          </div>
        </div>
      )}

      {/* Bottom nav bar — safe-area aware */}
      <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-4 right-4 z-30 lg:hidden">
        <nav className="flex h-[64px] items-center justify-around rounded-[1.75rem] border border-white/30 bg-white/90 px-2 shadow-2xl backdrop-blur-xl ring-1 ring-black/5">
          {leftItems.map((item) => (
            <NavTab key={item.path} {...item} />
          ))}

          {/* FAB center button */}
          {hasFabActions && (
          <button
            type="button"
            onClick={() => {
              vibrate(10);
              setFabOpen((v) => !v);
              if (moreOpen) setMoreOpen(false);
            }}
            aria-expanded={fabOpen}
            aria-label={fabOpen ? t('common.closeAddMenu') : t('common.openAddMenu')}
            className={clsx(
              'flex h-14 w-14 shrink-0 -translate-y-4 items-center justify-center rounded-2xl shadow-xl transition-all active:scale-90 touch-manipulation',
              fabOpen
                ? 'bg-gray-900 rotate-45'
                : 'bg-gradient-to-br from-brand-600 to-brand-700 ring-4 ring-white shadow-brand-500/30',
            )}
          >
            <Plus className="h-7 w-7 text-white" aria-hidden="true" />
          </button>
          )}

          {rightItems.map((item) => (
            <NavTab key={item.path} {...item} />
          ))}

          {/* More button */}
          <button
            type="button"
            onClick={() => {
              vibrate(10);
              setMoreOpen((v) => !v);
              if (fabOpen) setFabOpen(false);
            }}
            aria-expanded={moreOpen}
            aria-label={t('common.more')}
            className="group flex min-h-[48px] min-w-[48px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1 text-[10px] font-bold transition-colors touch-manipulation"
          >
            {moreOpen ? (
              <IconBadge icon={MoreHorizontal} tone="brand" size="sm" interactive />
            ) : (
              <div className="flex flex-col items-center">
                <MoreHorizontal className="h-5 w-5 text-gray-700 transition-colors group-active:text-brand-600" aria-hidden="true" />
                <span className="text-gray-700 group-active:text-brand-600" aria-hidden="true">{t('common.more')}</span>
              </div>
            )}
          </button>
        </nav>
      </div>

      {businessId && (
        <>
          <QuickExpenseMobile businessId={businessId} open={showExpense} onClose={() => setShowExpense(false)} />
          <QuickIncomeMobile businessId={businessId} open={showIncome} onClose={() => setShowIncome(false)} />
        </>
      )}
    </>
  );
}

function NavTab({
  labelKey,
  icon: Icon,
  path,
}: {
  labelKey: string;
  path: string;
  icon: LucideIcon;
}) {
  const { t } = useTranslation();
  const { planTier } = useUsage();
  const navItem = navItemForPath(path);
  const locked = navItem ? isItemLocked(navItem, planTier) : false;

  return (
    <NavLink
      to={path}
      aria-label={t(labelKey)}
      onClick={() => {
        try {
          if ('vibrate' in navigator) navigator.vibrate(5);
        } catch {
          // Haptic feedback is optional.
        }
      }}
      className="group flex min-h-[48px] min-w-[48px] flex-col items-center justify-center gap-1 px-2 py-1 text-[10px] font-bold transition-colors touch-manipulation"
    >
      {({ isActive }) =>
        locked ? (
          <>
            <div className="relative">
              <Icon className="h-5 w-5 text-gray-400" aria-hidden="true" />
              <Lock className="absolute -right-1 -top-1 h-3 w-3 text-gray-500" aria-label="Upgrade required" />
            </div>
            <span className="text-gray-500">{t(labelKey)}</span>
          </>
        ) : isActive ? (
          <>
            <div className="relative">
              <div className="absolute -inset-1 rounded-full bg-brand-500/20 blur-sm" />
              <Icon className="relative h-5 w-5 text-brand-700" aria-hidden="true" />
            </div>
            <span className="text-brand-700" aria-hidden="true">{t(labelKey)}</span>
          </>
        ) : (
          <>
            <Icon className="h-5 w-5 text-gray-600 transition-colors group-active:text-brand-600" aria-hidden="true" />
            <span className="text-gray-700 group-active:text-brand-600" aria-hidden="true">{t(labelKey)}</span>
          </>
        )
      }
    </NavLink>
  );
}
