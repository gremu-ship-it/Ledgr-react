import { Suspense, lazy, useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router';
import { useAuthListener } from '@/hooks/useAuthListener';
import { ProtectedRoute, PublicOnlyRoute, PlatformAdminRoute } from '@/routes/ProtectedRoute';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { SectionErrorBoundary } from '@/components/SectionErrorBoundary';
import { AppLayout } from '@/components/layout/AppLayout';
import { WorkspaceTabRedirect } from '@/components/layout/WorkspaceTabRedirect';
import { InstallPrompt } from '@/offline/InstallPrompt';
import {
  activateServiceWorkerUpdate,
  isServiceWorkerUpdateAvailable,
} from '@/offline/registerServiceWorker';
import { CookieConsentBanner } from '@/components/CookieConsentBanner';
import { useAppStore } from '@/store/useAppStore';
import { queryClient } from '@/lib/queryClient';
import { persistOptions } from '@/lib/queryPersister';
import { isPathAllowedForRole, getHomePathForRole } from '@/hooks/usePermissions';
import { useOrganisationCapabilityVisibility } from '@/hooks/useCapability';
import { useDefaultRoute } from './hooks/useDefaultRoute';
import { LoadingSpinner } from '@/components/LoadingSpinner';
import { PlanGate } from '@/components/billing/PlanGate';
import { ManufacturingDashboardRedirect } from '@/routes/ManufacturingDashboardRedirect';
import { TrialBalanceUpgradePrompt } from '@/components/reports/TrialBalanceUpgradePrompt';
import { ProfitLossUpgradePrompt } from '@/components/reports/ProfitLossUpgradePrompt';
import { BalanceSheetUpgradePrompt } from '@/components/reports/BalanceSheetUpgradePrompt';
import { CashFlowUpgradePrompt } from '@/components/reports/CashFlowUpgradePrompt';
import { TaxReportUpgradePrompt } from '@/components/reports/TaxReportUpgradePrompt';
import { CapabilityGate } from '@/components/billing/CapabilityGate';
import { HealthcareVerticalGate } from '@/components/billing/HealthcareVerticalGate';
import {
  isChunkLoadError,
  attemptChunkRecovery,
  clearChunkRecovery,
} from '@/lib/chunkRecovery';

// Route-level code splitting. Every page is loaded on demand so the initial
// bundle stays small
// and no single chunk can blow past the service-worker precache limit.
// `lazyPage` adapts our named exports to the default export React.lazy wants
// and automatically recovers from chunk load errors (e.g. after a deployment)
// by reloading the page once so users get the latest bundle hashes seamlessly.
function lazyPage<K extends string, T extends Record<K, ComponentType<never>>>(
  loader: () => Promise<T>,
  name: K,
): T[K] {
  return lazy(async () => {
    try {
      const mod = await loader();
      clearChunkRecovery(name);
      return { default: mod[name] as ComponentType<Record<string, unknown>> };
    } catch (error) {
      if (isChunkLoadError(error) && attemptChunkRecovery(name)) {
        // Return a never-resolving promise so React Suspense stays pending while
        // the browser reloads, preventing an ErrorBoundary flicker.
        return new Promise(() => {});
      }
      throw error;
    }
  }) as unknown as T[K];
}

const LoginPage = lazyPage(() => import('@/pages/LoginPage'), 'LoginPage');
const RegisterPage = lazyPage(() => import('@/pages/RegisterPage'), 'RegisterPage');
const TermsAndConditionsPage = lazyPage(() => import('@/pages/TermsAndConditionsPage'), 'TermsAndConditionsPage');
const CreateBusinessPage = lazyPage(() => import('@/pages/CreateBusinessPage'), 'CreateBusinessPage');
const ForgotPasswordPage = lazyPage(() => import('@/pages/auth/ForgotPasswordPage'), 'ForgotPasswordPage');
const PasswordRecoveryPage = lazyPage(() => import('@/pages/auth/PasswordRecoveryPage'), 'PasswordRecoveryPage');
const AcceptInvitationPage = lazyPage(() => import('@/pages/AcceptInvitationPage'), 'AcceptInvitationPage');
const DashboardPage = lazyPage(() => import('@/pages/DashboardPage'), 'DashboardPage');
const ConstructionWorkspacePage = lazyPage(
  () => import('@/pages/construction/ConstructionWorkspacePage'),
  'ConstructionWorkspacePage',
);
const SubcontractorsPage = lazyPage(
  () => import('@/pages/construction/SubcontractorsPage'),
  'SubcontractorsPage',
);
const PaymentCertificatesPage = lazyPage(
  () => import('@/pages/construction/PaymentCertificatesPage'),
  'PaymentCertificatesPage',
);
const RetentionRegisterPage = lazyPage(
  () => import('@/pages/construction/RetentionRegisterPage'),
  'RetentionRegisterPage',
);
const RfiListPage = lazyPage(() => import('@/pages/construction/RfiListPage'), 'RfiListPage');
const RfiNewPage = lazyPage(() => import('@/pages/construction/RfiNewPage'), 'RfiNewPage');
const RfiDetailPage = lazyPage(() => import('@/pages/construction/RfiDetailPage'), 'RfiDetailPage');
const ChangeOrderListPage = lazyPage(() => import('@/pages/construction/ChangeOrderListPage'), 'ChangeOrderListPage');
const ChangeOrderNewPage = lazyPage(() => import('@/pages/construction/ChangeOrderNewPage'), 'ChangeOrderNewPage');
const ChangeOrderDetailPage = lazyPage(() => import('@/pages/construction/ChangeOrderDetailPage'), 'ChangeOrderDetailPage');
const ItpListPage = lazyPage(() => import('@/pages/construction/ItpListPage'), 'ItpListPage');
const ItpNewPage = lazyPage(() => import('@/pages/construction/ItpNewPage'), 'ItpNewPage');
const ItpDetailPage = lazyPage(() => import('@/pages/construction/ItpDetailPage'), 'ItpDetailPage');
const NcrListPage = lazyPage(() => import('@/pages/construction/NcrListPage'), 'NcrListPage');
const NcrNewPage = lazyPage(() => import('@/pages/construction/NcrNewPage'), 'NcrNewPage');
const NcrDetailPage = lazyPage(() => import('@/pages/construction/NcrDetailPage'), 'NcrDetailPage');
const HseIncidentListPage = lazyPage(() => import('@/pages/construction/HseIncidentListPage'), 'HseIncidentListPage');
const HseIncidentNewPage = lazyPage(() => import('@/pages/construction/HseIncidentNewPage'), 'HseIncidentNewPage');
const HseIncidentDetailPage = lazyPage(() => import('@/pages/construction/HseIncidentDetailPage'), 'HseIncidentDetailPage');
const ToolboxTalkListPage = lazyPage(() => import('@/pages/construction/ToolboxTalkListPage'), 'ToolboxTalkListPage');
const ToolboxTalkNewPage = lazyPage(() => import('@/pages/construction/ToolboxTalkNewPage'), 'ToolboxTalkNewPage');
const SchedulePage = lazyPage(() => import('@/pages/construction/SchedulePage'), 'SchedulePage');
const HealthcareWorkspacePage = lazyPage(
  () => import('@/pages/healthcare/HealthcareWorkspacePage'),
  'HealthcareWorkspacePage',
);
const PatientsPage = lazyPage(() => import('@/pages/healthcare/PatientsPage'), 'PatientsPage');
const ConsultationRoomPage = lazyPage(
  () => import('@/pages/healthcare/ConsultationRoomPage'),
  'ConsultationRoomPage',
);
const HealthcareBillingPage = lazyPage(
  () => import('@/pages/healthcare/BillingPage'),
  'BillingPage',
);
const PharmacyStation = lazyPage(
  () => import('@/pages/healthcare/PharmacyStation'),
  'PharmacyStation',
);
const CataloguePage = lazyPage(
  () => import('@/pages/healthcare/CataloguePage'),
  'CataloguePage',
);
const MedicalInventoryStation = lazyPage(
  () => import('@/pages/healthcare/MedicalInventoryStation'),
  'MedicalInventoryStation',
);
const LabStation = lazyPage(
  () => import('@/pages/healthcare/LabStation'),
  'LabStation',
);
const InsuranceStation = lazyPage(
  () => import('@/pages/healthcare/InsuranceStation'),
  'InsuranceStation',
);
const DoctorCommissionsStation = lazyPage(
  () => import('@/pages/healthcare/DoctorCommissionsStation'),
  'DoctorCommissionsStation',
);
const WardsAndBedsStation = lazyPage(
  () => import('@/pages/healthcare/WardsAndBedsStation'),
  'WardsAndBedsStation',
);
const InpatientAdmissionsStation = lazyPage(
  () => import('@/pages/healthcare/InpatientAdmissionsStation'),
  'InpatientAdmissionsStation',
);
const TriageStation = lazyPage(
  () => import('@/pages/healthcare/TriageStation'),
  'TriageStation',
);
const RadiologyStation = lazyPage(
  () => import('@/pages/healthcare/RadiologyStation'),
  'RadiologyStation',
);
const TelemedicineStation = lazyPage(
  () => import('@/pages/healthcare/TelemedicineStation'),
  'TelemedicineStation',
);
const ManufacturingDashboardPage = lazyPage(
  () => import('@/pages/manufacturing/ManufacturingDashboardPage'),
  'ManufacturingDashboardPage',
);
const ManufacturingQualityPage = lazyPage(
  () => import('@/pages/manufacturing/ManufacturingQualityPage'),
  'ManufacturingQualityPage',
);
const ManufacturingInventoryPage = lazyPage(
  () => import('@/pages/manufacturing/ManufacturingInventoryPage'),
  'ManufacturingInventoryPage',
);
const BomListPage = lazyPage(() => import('@/pages/manufacturing/BomListPage'), 'BomListPage');
const BomEditorPage = lazyPage(() => import('@/pages/manufacturing/BomEditorPage'), 'BomEditorPage');
const BomDetailPage = lazyPage(() => import('@/pages/manufacturing/BomDetailPage'), 'BomDetailPage');
const WorkOrderListPage = lazyPage(
  () => import('@/pages/manufacturing/WorkOrderListPage'),
  'WorkOrderListPage',
);
const WorkOrderCreatePage = lazyPage(
  () => import('@/pages/manufacturing/WorkOrderCreatePage'),
  'WorkOrderCreatePage',
);
const WorkOrderDetailPage = lazyPage(
  () => import('@/pages/manufacturing/WorkOrderDetailPage'),
  'WorkOrderDetailPage',
);
const WorkCentresPage = lazyPage(() => import('@/pages/manufacturing/WorkCentresPage'), 'WorkCentresPage');
const RoutingsPage = lazyPage(() => import('@/pages/manufacturing/RoutingsPage'), 'RoutingsPage');
const ProductionRunsPage = lazyPage(() => import('@/pages/manufacturing/ProductionRunsPage'), 'ProductionRunsPage');
const MrpWorkbenchPage = lazyPage(() => import('@/pages/manufacturing/MrpWorkbenchPage'), 'MrpWorkbenchPage');
const ProductCostingPage = lazyPage(() => import('@/pages/manufacturing/ProductCostingPage'), 'ProductCostingPage');
const PosPage = lazyPage(() => import('@/pages/PosPage'), 'PosPage');
const PosRegistersPage = lazyPage(() => import('@/pages/pos/PosRegistersPage'), 'PosRegistersPage');
const PosShiftsPage = lazyPage(() => import('@/pages/pos/PosShiftsPage'), 'PosShiftsPage');
const IncomePage = lazyPage(() => import('@/pages/IncomePage'), 'IncomePage');
const ExpensesPage = lazyPage(() => import('@/pages/ExpensesPage'), 'ExpensesPage');
const InvoicesPage = lazyPage(() => import('@/pages/InvoicesPage'), 'InvoicesPage');
const TaxConfigPage = lazyPage(() => import('@/pages/payroll/TaxConfigPage'), 'TaxConfigPage');
const EmployeeListPage = lazyPage(() => import('@/pages/payroll/EmployeeListPage'), 'EmployeeListPage');
const EmployeeNewPage = lazyPage(() => import('@/pages/payroll/EmployeeNewPage'), 'EmployeeNewPage');
const EmployeeDetailPage = lazyPage(() => import('@/pages/payroll/EmployeeDetailPage'), 'EmployeeDetailPage');
const PayRunListPage = lazyPage(() => import('@/pages/payroll/PayRunListPage'), 'PayRunListPage');
const PayRunNewPage = lazyPage(() => import('@/pages/payroll/PayRunNewPage'), 'PayRunNewPage');
const PayRunDetailPage = lazyPage(() => import('@/pages/payroll/PayRunDetailPage'), 'PayRunDetailPage');
const LeaveRequestsPage = lazyPage(() => import('@/pages/payroll/LeaveRequestsPage'), 'LeaveRequestsPage');
const CostCentreReportPage = lazyPage(() => import('@/pages/payroll/CostCentreReportPage'), 'CostCentreReportPage');
const ContactsPage = lazyPage(() => import('@/pages/ContactsPage'), 'ContactsPage');
const ProductsPage = lazyPage(() => import('@/pages/ProductsPage'), 'ProductsPage');
const AccountsPage = lazyPage(() => import('@/pages/AccountsPage'), 'AccountsPage');
const AssetsPage = lazyPage(() => import('@/pages/AssetsPage'), 'AssetsPage');
const CapitalPage = lazyPage(() => import('@/pages/CapitalPage'), 'CapitalPage');
const TaxPage = lazyPage(() => import('@/pages/TaxPage'), 'TaxPage');
const ApiDocumentationPage = lazyPage(() => import('@/pages/ApiDocumentationPage'), 'ApiDocumentationPage');
const ApiKeysPage = lazyPage(() => import('@/pages/ApiKeysPage'), 'ApiKeysPage');
const ZapierIntegrationPage = lazyPage(() => import('@/pages/ZapierIntegrationPage'), 'ZapierIntegrationPage');
const FxRevaluationPage = lazyPage(() => import('@/pages/FxRevaluationPage'), 'FxRevaluationPage');
const BudgetListPage = lazyPage(() => import('@/pages/reports/BudgetListPage'), 'BudgetListPage');
const BudgetNewPage = lazyPage(() => import('@/pages/reports/BudgetNewPage'), 'BudgetNewPage');
const BudgetVsActualPage = lazyPage(() => import('@/pages/reports/BudgetVsActualPage'), 'BudgetVsActualPage');
const DepreciationRunPage = lazyPage(() => import('@/pages/reports/DepreciationRunPage'), 'DepreciationRunPage');
const ExchangeRatesPage = lazyPage(() => import('@/pages/ExchangeRatesPage'), 'ExchangeRatesPage');
const ReportsPage = lazyPage(() => import('@/pages/Reports'), 'ReportsPage');
const TrialBalancePage = lazyPage(() => import('@/pages/reports/TrialBalancePage'), 'TrialBalancePage');
const ProfitLossPage = lazyPage(() => import('@/pages/reports/ProfitLossPage'), 'ProfitLossPage');
const BalanceSheetPage = lazyPage(() => import('@/pages/reports/BalanceSheetPage'), 'BalanceSheetPage');
const CashFlowPage = lazyPage(() => import('@/pages/reports/CashFlowPage'), 'CashFlowPage');
const CashForecastPage = lazyPage(() => import('@/pages/reports/CashForecastPage'), 'CashForecastPage');
const ChangesInEquityPage = lazyPage(() => import('@/pages/reports/ChangesInEquityPage'), 'ChangesInEquityPage');
const RevenueBreakdownPage = lazyPage(() => import('@/pages/reports/RevenueBreakdownPage'), 'RevenueBreakdownPage');
const BranchPerformancePage = lazyPage(() => import('@/pages/reports/BranchPerformancePage'), 'BranchPerformancePage');
const VatReturnPage = lazyPage(() => import('@/pages/reports/VatReturnPage'), 'VatReturnPage');
const WhtSchedulePage = lazyPage(() => import('@/pages/reports/WhtSchedulePage'), 'WhtSchedulePage');
const AiInsightsPage = lazyPage(() => import('@/pages/AiInsightsPage'), 'AiInsightsPage');
const SettingsPage = lazyPage(() => import('@/pages/SettingsPage'), 'SettingsPage');
const WarehousePage = lazyPage(() => import('@/pages/WarehousePage'), 'WarehousePage');
const TransfersPage = lazyPage(() => import('@/pages/TransfersPage'), 'TransfersPage');
const BranchesPage = lazyPage(() => import('@/pages/BranchesPage'), 'BranchesPage');
const LocationsPage = lazyPage(() => import('@/pages/LocationsPage'), 'LocationsPage');
const DepartmentsPage = lazyPage(() => import('@/pages/DepartmentsPage'), 'DepartmentsPage');
const PeriodManagementPage = lazyPage(() => import('@/pages/PeriodManagementPage'), 'PeriodManagementPage');
const JournalsPage = lazyPage(() => import('@/pages/JournalsPage'), 'JournalsPage');
const RepairCoaPage = lazyPage(() => import('@/pages/RepairCoaPage'), 'RepairCoaPage');
const AuditLogPage = lazyPage(() => import('@/pages/AuditLogPage'), 'AuditLogPage');
const AdminLayout = lazyPage(() => import('@/pages/admin/AdminLayout'), 'AdminLayout');
const AdminBillingPage = lazyPage(() => import('@/pages/admin/AdminBillingPage'), 'AdminBillingPage');
const AdminBusinessesPage = lazyPage(() => import('@/pages/admin/AdminBusinessesPage'), 'AdminBusinessesPage');
const PartnerAdminLayout = lazyPage(() => import('@/pages/partner-admin/PartnerAdminLayout'), 'PartnerAdminLayout');
const PartnerAdminDashboard = lazyPage(() => import('@/pages/partner-admin/PartnerAdminDashboard'), 'PartnerAdminDashboard');
const PartnerOverviewPage = lazyPage(() => import('@/pages/partner-admin/PartnerOverviewPage'), 'PartnerOverviewPage');
const PartnerSettingsPage = lazyPage(() => import('@/pages/partner-admin/PartnerSettingsPage'), 'PartnerSettingsPage');
const PartnerClientsPage = lazyPage(() => import('@/pages/partner-admin/PartnerClientsPage'), 'PartnerClientsPage');
const PartnerBillingPage = lazyPage(() => import('@/pages/partner-admin/PartnerBillingPage'), 'PartnerBillingPage');
const PartnerStaffPage = lazyPage(() => import('@/pages/partner-admin/PartnerStaffPage'), 'PartnerStaffPage');
const CashDepositsPage = lazyPage(() => import('@/pages/cash-deposits/CashDepositsPages'), 'CashDepositsPage');
const NewCashDepositPage = lazyPage(() => import('@/pages/cash-deposits/CashDepositsPages'), 'NewCashDepositPage');
const CashDepositDetailPage = lazyPage(() => import('@/pages/cash-deposits/CashDepositsPages'), 'CashDepositDetailPage');
const BankAccountsPage = lazyPage(() => import('@/pages/bank-reconciliation/BankAccountsPage'), 'BankAccountsPage');
const StatementsPage = lazyPage(() => import('@/pages/bank-reconciliation/StatementsPage'), 'StatementsPage');
const StatementDetailPage = lazyPage(() => import('@/pages/bank-reconciliation/StatementDetailPage'), 'StatementDetailPage');
const ReconcilePage = lazyPage(() => import('@/pages/bank-reconciliation/ReconcilePage'), 'ReconcilePage');
const SupportPage = lazyPage(() => import('@/pages/SupportPage'), 'SupportPage');
const ToolsPage = lazyPage(() => import('@/pages/ToolsPage'), 'default');
const DataImportPage = lazyPage(() => import('@/pages/DataImportPage'), 'DataImportPage');
const DemoPage = lazyPage(() => import('@/pages/DemoPage'), 'DemoPage');
const DemoEntryPage = lazyPage(() => import('@/pages/DemoEntryPage'), 'DemoEntryPage');

// Plan gates wrap routes, so they stay in the main bundle.
import { PartnerAdminRoute } from '@/routes/PartnerAdminRoute';
import { PartnerProvider } from '@/partner/PartnerProvider';
import { PartnerPlanGate } from '@/components/billing/PartnerPlanGate';
import { BankReconciliationPlanGate } from '@/components/bank-reconciliation/BankReconciliationPlanGate';
import { OperatingModelGate } from '@/components/billing/OperatingModelGate';
import { isAdminPortalHost } from '@/lib/partnerDomain';

import { isSupabaseConfigured } from '@/lib/supabase';
import { isDemoMode } from '@/lib/demo/mode';
import { ConfigError } from '@/components/ConfigError';

export function RoleRoute() {
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const role = currentBusiness?.role || null;
  const clinicalRole = currentBusiness?.clinical_role ?? null;
  const location = useLocation();
  const isOrgCapabilityEnabled = useOrganisationCapabilityVisibility();

  if (!isPathAllowedForRole(role, location.pathname, clinicalRole)) {
    // Capability-aware: a till role in a business without POS (e.g.
    // construction) must not be bounced "home" to a gated /pos page.
    const fallback = getHomePathForRole(role, isOrgCapabilityEnabled, clinicalRole);
    return <Navigate to={fallback} replace />;
  }

  return <Outlet />;
}

function ReportsRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate capability="accounting_organisation" featureName={t('reports.reports')}>
      <ReportsPage />
    </PlanGate>
  );
}

function TrialBalanceRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate
      capability="accounting_organisation"
      featureName={t('reports.trialBalance.title')}
      fallback={<TrialBalanceUpgradePrompt />}
    >
      <TrialBalancePage />
    </PlanGate>
  );
}

function ProfitLossRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate
      capability="accounting_organisation"
      featureName={t('reports.profitLoss.title')}
      fallback={<ProfitLossUpgradePrompt />}
    >
      <ProfitLossPage />
    </PlanGate>
  );
}

function BalanceSheetRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate
      capability="accounting_organisation"
      featureName={t('reports.balanceSheet.title')}
      fallback={<BalanceSheetUpgradePrompt />}
    >
      <BalanceSheetPage />
    </PlanGate>
  );
}

function CashFlowRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate
      capability="accounting_organisation"
      featureName={t('reports.cashFlow.title')}
      fallback={<CashFlowUpgradePrompt />}
    >
      <CashFlowPage />
    </PlanGate>
  );
}

function CashForecastRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate minPlan="growth" featureName={t('reports.cashForecast.title')}>
      <CashForecastPage />
    </PlanGate>
  );
}

function ChangesInEquityRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate capability="accounting_organisation" featureName={t('reports.statementOfChangesInEquity')}>
      <ChangesInEquityPage />
    </PlanGate>
  );
}

function RevenueBreakdownRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate capability="accounting_organisation" featureName={t('reports.revenueBreakdown.title')}>
      <RevenueBreakdownPage />
    </PlanGate>
  );
}

function BranchPerformanceRoute() {
  const { t } = useTranslation();
  return (
    <PlanGate capability="accounting_organisation" featureName={t('reports.branchPerformance')}>
      <BranchPerformancePage />
    </PlanGate>
  );
}

function VatReturnRoute() {
  const { t } = useTranslation();
  const title = t('reports.vatReturn.title');
  return (
    <PlanGate
      capability="accounting_organisation"
      featureName={title}
      fallback={<TaxReportUpgradePrompt title={title} />}
    >
      <VatReturnPage />
    </PlanGate>
  );
}

function WhtScheduleRoute() {
  const { t } = useTranslation();
  const title = t('reports.whtSchedule.title');
  return (
    <PlanGate
      capability="accounting_organisation"
      featureName={title}
      fallback={<TaxReportUpgradePrompt title={title} />}
    >
      <WhtSchedulePage />
    </PlanGate>
  );
}

/**
 * Phase 10.4 — new-version banner. The service worker (registered in
 * main.tsx) dispatches 'app:update-available' when a fresh build is ready;
 * we surface a reload button instead of silently waiting for the next load,
 * which previously left users on a stale bundle after deploys.
 */
function UpdateAvailableBanner() {
  const [available, setAvailable] = useState(isServiceWorkerUpdateAvailable);
  const [updating, setUpdating] = useState(false);
  useEffect(() => {
    const show = () => setAvailable(true);
    window.addEventListener('app:update-available', show);
    return () => window.removeEventListener('app:update-available', show);
  }, []);
  if (!available) return null;
  return (
    <div className="fixed inset-x-0 top-0 z-[100] flex justify-center p-3">
      <div className="flex items-center gap-3 rounded-lg bg-gray-900 px-4 py-2.5 text-sm text-white shadow-lg">
        <span>A new version of Ledgr is available.</span>
        <button
          type="button"
          disabled={updating}
          onClick={() => {
            setUpdating(true);
            void activateServiceWorkerUpdate().catch(() => window.location.reload());
          }}
          className="rounded bg-brand-500 px-3 py-1 text-xs font-semibold text-white hover:bg-brand-600 disabled:cursor-wait disabled:opacity-70"
        >
          {updating ? 'Updating…' : 'Update'}
        </button>
      </div>
    </div>
  );
}

export function SmartRedirect() {
  const route = useDefaultRoute();
  return <Navigate to={route} replace />;
}

function App() {
  const { t } = useTranslation();
  useAuthListener();
  const isAuthLoading = useAppStore((state) => state.isAuthLoading);
  const isBusinessesLoading = useAppStore((state) => state.isBusinessesLoading);
  // Store identity setters update the query-persister namespace synchronously
  // before the auth and tenant loading flags are cleared. Keep the provider
  // unmounted until both resolutions finish so persisted data cannot restore
  // under an anonymous or stale tenant identity.
  const cacheIdentityReady = !isAuthLoading && !isBusinessesLoading;

  // Defense-in-depth for audit A-01: if the Supabase env vars were missing at
  // build time, supabase.ts now falls back to a placeholder client instead of
  // throwing at import (which blanks the page). Show a readable error here so
  // operators immediately see what to fix, rather than a white screen or a
  // cascade of network errors.
  // The public demo must stay reachable even when env vars are missing
  // (marketing / preview builds). That covers both the static product tour
  // (/demo) and the client-side demo account (/demo/enter and anything reached
  // from it), neither of which talks to Supabase at all.
  const onPublicDemo =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/demo');
  if (!isSupabaseConfigured && !onPublicDemo && !isDemoMode()) {
    return <ConfigError />;
  }
  if (!cacheIdentityReady) {
    return <LoadingSpinner fullScreen label={t('common.loading')} />;
  }

  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <ErrorBoundary name="App">
      <UpdateAvailableBanner />
      <PartnerProvider>
        <BrowserRouter>
          {/* Lazy route chunks resolve here; fullScreen keeps layout stable. */}
          <Suspense fallback={<LoadingSpinner fullScreen label="Loading…" />}>
          <Routes>
            {/* Public-only */}
            <Route element={<PublicOnlyRoute />}>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            </Route>

            {/* Public legal page */}
            <Route path="/terms-and-conditions" element={<TermsAndConditionsPage />} />

            {/* Public product tour — no auth, no live tenant data */}
            <Route path="/demo" element={<DemoPage />} />

            {/* One-click demo account: signs the visitor in as
                demo@ledgr.test against seeded, browser-local books. This is
                the URL external sites (the marketing site on Vercel) link to. */}
            <Route path="/demo/enter" element={<DemoEntryPage />} />

            {/* Standalone — accessible during PASSWORD_RECOVERY regardless of auth state */}
            <Route path="/reset-password" element={<PasswordRecoveryPage />} />
            <Route path="/accept-invitation" element={<AcceptInvitationPage />} />

            {/* Protected, no AppLayout */}
            <Route element={<ProtectedRoute />}>
              <Route path="/create-business" element={<CreateBusinessPage />} />
            </Route>

            {/* Internal admin tools — wrapped in AdminLayout so there is always
                a visible way back into the main app. */}
            <Route element={<PlatformAdminRoute />}>
              <Route element={<AdminLayout />}>
                <Route path="/admin/billing" element={<AdminBillingPage />} />
                <Route path="/admin/businesses" element={<AdminBusinessesPage />} />
              </Route>
            </Route>

            {/* Partner admin portal */}
            <Route element={<PartnerAdminRoute />}>
              <Route element={<PartnerAdminLayout />}>
                <Route path="/partner-admin" element={<PartnerAdminDashboard />} />
                <Route path="/partner-admin/partners/:id" element={<PartnerOverviewPage />} />
                <Route path="/partner-admin/partners/:id/settings" element={<PartnerSettingsPage />} />
                <Route path="/partner-admin/partners/:id/clients" element={<PartnerClientsPage />} />
                <Route path="/partner-admin/partners/:id/staff" element={<PartnerStaffPage />} />
                <Route path="/partner-admin/partners/:id/billing" element={<PartnerBillingPage />} />
              </Route>
            </Route>

            {/* Protected with AppLayout & RoleRoute — single source of truth, no duplicate paths */}
            <Route element={<ProtectedRoute />}>
              <Route element={<AppLayout />}>
                <Route element={<RoleRoute />}>
                  {/* The Construction workspace is gated at route and page level. */}
                  <Route
                    path="/construction/subcontractors"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.items.constructionSubcontractors')}>
                        <CapabilityGate capability="construction">
                          <SubcontractorsPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/payment-certificates"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.items.paymentCertificates')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction">
                            <PaymentCertificatesPage />
                          </CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route path="/construction/certificates" element={<Navigate to="/construction/payment-certificates" replace />} />
                  <Route
                    path="/construction/retention-register"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.items.retentionRegister')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction">
                            <RetentionRegisterPage />
                          </CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/rfis"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.items.rfis')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><RfiListPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/rfis/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.items.rfis')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><RfiNewPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/rfis/:id"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.items.rfis')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><RfiDetailPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/change-orders"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('changeOrders.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ChangeOrderListPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/change-orders/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('changeOrders.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ChangeOrderNewPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/change-orders/:id"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('changeOrders.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ChangeOrderDetailPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/itps"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.itps.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ItpListPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/itps/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.itps.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ItpNewPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/itps/:id"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.itps.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ItpDetailPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/ncrs"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.ncrs.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><NcrListPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/ncrs/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.ncrs.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><NcrNewPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/ncrs/:id"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.ncrs.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><NcrDetailPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/hse-incidents"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.hseIncidents.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><HseIncidentListPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/hse-incidents/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.hseIncidents.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><HseIncidentNewPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/hse-incidents/:id"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.hseIncidents.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><HseIncidentDetailPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/toolbox-talks"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.toolboxTalks.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ToolboxTalkListPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/toolbox-talks/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('construction.toolboxTalks.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><ToolboxTalkNewPage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/schedule"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('scheduling.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><SchedulePage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/schedule/:projectId"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('scheduling.title')}>
                        <OperatingModelGate requiredOperatingModels={['CONSTRUCTION', 'PROJECT_BASED']}>
                          <CapabilityGate capability="construction"><SchedulePage /></CapabilityGate>
                        </OperatingModelGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/construction/*"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.items.constructionWorkspace')}>
                        <CapabilityGate capability="construction">
                          <ConstructionWorkspacePage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  {/* Healthcare & Clinic is an Enterprise vertical. Every route is
                      redirect-gated on the HEALTHCARE operating model, so a
                      business without it never renders a clinic surface. */}
                  <Route
                    path="/healthcare"
                    element={
                      <HealthcareVerticalGate>
                        <HealthcareWorkspacePage />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/patients"
                    element={
                      <HealthcareVerticalGate>
                        <PatientsPage />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/consultation"
                    element={
                      <HealthcareVerticalGate>
                        <ConsultationRoomPage />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/billing"
                    element={
                      <HealthcareVerticalGate>
                        <HealthcareBillingPage />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/pharmacy"
                    element={
                      <HealthcareVerticalGate>
                        <PharmacyStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/catalogue"
                    element={
                      <HealthcareVerticalGate>
                        <CataloguePage />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/inventory"
                    element={
                      <HealthcareVerticalGate>
                        <MedicalInventoryStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/lab"
                    element={
                      <HealthcareVerticalGate>
                        <LabStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/insurance"
                    element={
                      <HealthcareVerticalGate>
                        <InsuranceStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/doctor-fees"
                    element={
                      <HealthcareVerticalGate>
                        <DoctorCommissionsStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/wards"
                    element={
                      <HealthcareVerticalGate>
                        <WardsAndBedsStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/admissions"
                    element={
                      <HealthcareVerticalGate>
                        <InpatientAdmissionsStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/triage"
                    element={
                      <HealthcareVerticalGate>
                        <TriageStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/radiology"
                    element={
                      <HealthcareVerticalGate>
                        <RadiologyStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/telemedicine"
                    element={
                      <HealthcareVerticalGate>
                        <TelemedicineStation />
                      </HealthcareVerticalGate>
                    }
                  />
                  <Route
                    path="/healthcare/*"
                    element={
                      <HealthcareVerticalGate>
                        <Navigate to="/healthcare" replace />
                      </HealthcareVerticalGate>
                    }
                  />
                  {/* Every Manufacturing URL is Enterprise-only, business-capability gated, and role checked. */}
                  <Route
                    path="/manufacturing"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <ManufacturingDashboardPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/inventory"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <PartnerPlanGate featureKey="inventory" capability="inventory" featureName="Manufacturing inventory">
                            <CapabilityGate capability="inventory" rolePath="/warehouse">
                              <ManufacturingInventoryPage />
                            </CapabilityGate>
                          </PartnerPlanGate>
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/quality"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <ManufacturingQualityPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/bom"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <BomListPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/bom/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <BomEditorPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/bom/:id"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <BomDetailPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/bom/:id/edit"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <BomEditorPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/mrp"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <MrpWorkbenchPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/costing"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <ProductCostingPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/production"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <WorkOrderListPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/production/new"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <WorkOrderCreatePage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/production/:id"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <WorkOrderDetailPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/runs"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <ProductionRunsPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/routings"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <RoutingsPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  <Route
                    path="/manufacturing/work-centres"
                    element={
                      <PlanGate minPlan="enterprise" featureName={t('navigation.sections.manufacturing')}>
                        <CapabilityGate capability="manufacturing">
                          <WorkCentresPage />
                        </CapabilityGate>
                      </PlanGate>
                    }
                  />
                  {/* Compatibility alias: the canonical route applies the same plan and capability gates. */}
                  <Route
                    path="/manufacturing/dashboard"
                    element={<ManufacturingDashboardRedirect />}
                  />
                  <Route path="/dashboard" element={<DashboardPage />} />
                  <Route path="/pos" element={
                    <WorkspaceTabRedirect basePath="/pos">
                      <OperatingModelGate requiredOperatingModels={['RETAIL', 'HEALTHCARE']} redirectTo="/income">
                        <PlanGate minPlan="starter" featureNameKey="pos.pointOfSale">
                          <CapabilityGate capability="pos">
                            <PosPage />
                          </CapabilityGate>
                        </PlanGate>
                      </OperatingModelGate>
                    </WorkspaceTabRedirect>
                  } />
                  <Route path="/pos/registers" element={
                    <OperatingModelGate requiredOperatingModels={['RETAIL', 'HEALTHCARE']} redirectTo="/income">
                      <PlanGate minPlan="starter" featureNameKey="pos.registers">
                        <CapabilityGate capability="pos" rolePath="/pos/registers">
                          <PosRegistersPage />
                        </CapabilityGate>
                      </PlanGate>
                    </OperatingModelGate>
                  } />
                  <Route path="/pos/shifts" element={
                    <OperatingModelGate requiredOperatingModels={['RETAIL', 'HEALTHCARE']} redirectTo="/income">
                      <PlanGate minPlan="growth" featureNameKey="pos.shiftHistory">
                        <CapabilityGate capability="pos" rolePath="/pos/shifts">
                          <PosShiftsPage />
                        </CapabilityGate>
                      </PlanGate>
                    </OperatingModelGate>
                  } />

                  {/* Finance */}
                  <Route path="/income" element={<IncomePage />} />
                  <Route path="/expenses" element={<ExpensesPage />} />
                  <Route path="/invoices" element={<InvoicesPage />} />
                  <Route path="/payroll/employees" element={
                    <PartnerPlanGate featureKey="payroll" capability="core_accounting" featureName={t('payroll.employees')}>
                      <SectionErrorBoundary sectionName="Payroll employees" fallbackHeight="360px"><EmployeeListPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route path="/payroll/employees/new" element={
                    <PartnerPlanGate featureKey="payroll" capability="core_accounting" featureName={t('payroll.employees')}>
                      <SectionErrorBoundary sectionName="New payroll employee" fallbackHeight="360px"><EmployeeNewPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route path="/payroll/employees/:id" element={
                    <PartnerPlanGate featureKey="payroll" capability="core_accounting" featureName={t('payroll.employees')}>
                      <SectionErrorBoundary sectionName="Payroll employee details" fallbackHeight="360px"><EmployeeDetailPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route path="/payroll/pay-runs" element={
                    <PartnerPlanGate featureKey="payroll" capability="accounting_organisation" featureName={t('payroll.payRuns')}>
                      <SectionErrorBoundary sectionName="Payroll pay runs" fallbackHeight="360px"><PayRunListPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route path="/payroll/pay-runs/new" element={
                    <PartnerPlanGate featureKey="payroll" capability="accounting_organisation" featureName={t('payroll.payRuns')}>
                      <SectionErrorBoundary sectionName="New payroll pay run" fallbackHeight="360px"><PayRunNewPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route path="/payroll/pay-runs/:id" element={
                    <PartnerPlanGate featureKey="payroll" capability="accounting_organisation" featureName={t('payroll.payRuns')}>
                      <SectionErrorBoundary sectionName="Payroll pay run details" fallbackHeight="360px"><PayRunDetailPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route path="/payroll/leave" element={
                    <PartnerPlanGate featureKey="payroll" capability="accounting_organisation" featureName={t('payroll.leaveRequests')}>
                      <SectionErrorBoundary sectionName="Payroll leave requests" fallbackHeight="360px"><LeaveRequestsPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route path="/payroll/cost-centres" element={
                    <PartnerPlanGate featureKey="payroll" capability="accounting_organisation" featureName={t('payroll.costCentreReport')}>
                      <SectionErrorBoundary sectionName="Payroll cost centre report" fallbackHeight="360px"><CostCentreReportPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />
                  <Route
                    path="/payroll"
                    element={<WorkspaceTabRedirect basePath="/payroll" fallback="/payroll/employees" />}
                  />
                  <Route path="/payroll/tax-config" element={
                    <PartnerPlanGate featureKey="payroll" capability="core_accounting" featureName={t('payroll.taxConfig')}>
                      <SectionErrorBoundary sectionName="Payroll tax configuration" fallbackHeight="360px"><TaxConfigPage /></SectionErrorBoundary>
                    </PartnerPlanGate>
                  } />

                  {/* Inventory */}
                  <Route path="/products" element={
                    <PartnerPlanGate featureKey="inventory" capability="inventory" featureName="Products">
                      <CapabilityGate capability="inventory">
                        <ProductsPage />
                      </CapabilityGate>
                    </PartnerPlanGate>
                  } />
                  <Route path="/warehouse" element={
                    <PartnerPlanGate featureKey="inventory" capability="inventory" featureName="Warehouses">
                      <CapabilityGate capability="inventory" rolePath="/warehouse">
                        <WarehousePage />
                      </CapabilityGate>
                    </PartnerPlanGate>
                  } />
                  <Route path="/transfers" element={
                    <PartnerPlanGate featureKey="inventory" capability="inventory" featureName="Stock transfers">
                      <CapabilityGate capability="inventory" rolePath="/transfers">
                        <TransfersPage />
                      </CapabilityGate>
                    </PartnerPlanGate>
                  } />

                  {/* Accounting — core modules on Starter; advanced modules on Growth */}
                  <Route path="/accounts" element={
                    <PlanGate capability="core_accounting" featureName="Chart of Accounts">
                      <AccountsPage />
                    </PlanGate>
                  } />
                  <Route path="/assets" element={
                    <PlanGate capability="core_accounting" featureName="Assets">
                      <AssetsPage />
                    </PlanGate>
                  } />
                  <Route path="/capital" element={
                    <PlanGate capability="core_accounting" featureName="Capital">
                      <CapitalPage />
                    </PlanGate>
                  } />
                  <Route path="/tax" element={
                    <PlanGate capability="core_accounting" featureName="Tax">
                      <TaxPage />
                    </PlanGate>
                  } />
                  <Route path="/reports" element={<ReportsRoute />} />
                  <Route path="/reports/trial-balance" element={<TrialBalanceRoute />} />
                  <Route path="/reports/profit-loss" element={<ProfitLossRoute />} />
                  <Route path="/reports/balance-sheet" element={<BalanceSheetRoute />} />
                  <Route path="/reports/cash-flow" element={<CashFlowRoute />} />
                  <Route path="/cash-forecast" element={<CashForecastRoute />} />
                  <Route path="/reports/changes-in-equity" element={<ChangesInEquityRoute />} />
                  <Route path="/reports/revenue-breakdown" element={<RevenueBreakdownRoute />} />
                  <Route path="/reports/branch-performance" element={<BranchPerformanceRoute />} />
                  <Route path="/reports/vat-return" element={<VatReturnRoute />} />
                  <Route path="/reports/wht-schedule" element={<WhtScheduleRoute />} />
                  <Route path="/reports/fx-revaluation" element={
                    <PlanGate capability="accounting_organisation" featureName="FX revaluation">
                      <FxRevaluationPage />
                    </PlanGate>
                  } />
                  <Route path="/reports/budgets" element={
                    <PlanGate capability="accounting_organisation" featureName={t('budgets.title')}>
                      <BudgetListPage />
                    </PlanGate>
                  } />
                  <Route path="/reports/budgets/new" element={
                    <PlanGate capability="accounting_organisation" featureName={t('budgets.title')}>
                      <BudgetNewPage />
                    </PlanGate>
                  } />
                  <Route path="/reports/budgets/:id" element={
                    <PlanGate capability="accounting_organisation" featureName={t('budgets.title')}>
                      <BudgetVsActualPage />
                    </PlanGate>
                  } />
                  <Route path="/reports/depreciation" element={
                    <PlanGate minPlan="growth" featureName={t('depreciation.title')}>
                      <DepreciationRunPage />
                    </PlanGate>
                  } />
                  <Route path="/journals" element={
                    <PlanGate capability="accounting_organisation" featureName="Journals">
                      <JournalsPage />
                    </PlanGate>
                  } />
                  <Route path="/periods" element={
                    <PlanGate capability="accounting_organisation" featureName="Period Management">
                      <PeriodManagementPage />
                    </PlanGate>
                  } />
                  <Route path="/cash-deposits" element={
                    <PlanGate capability="core_accounting" featureName={t('cashDeposits.title')}>
                      <CashDepositsPage />
                    </PlanGate>
                  } />
                  <Route path="/cash-deposits/new" element={
                    <PlanGate capability="core_accounting" featureName={t('cashDeposits.title')}>
                      <NewCashDepositPage />
                    </PlanGate>
                  } />
                  <Route path="/cash-deposits/:id" element={
                    <PlanGate capability="core_accounting" featureName={t('cashDeposits.title')}>
                      <CashDepositDetailPage />
                    </PlanGate>
                  } />
                  <Route path="/bank-reconciliation/accounts" element={
                    <BankReconciliationPlanGate><BankAccountsPage /></BankReconciliationPlanGate>
                  } />
                  <Route path="/bank-reconciliation/reconcile" element={
                    <Navigate to="/bank-reconciliation/statements" replace />
                  } />
                  <Route path="/bank-reconciliation/statements" element={
                    <BankReconciliationPlanGate><StatementsPage /></BankReconciliationPlanGate>
                  } />
                  <Route path="/bank-reconciliation/statements/:id" element={
                    <BankReconciliationPlanGate><StatementDetailPage /></BankReconciliationPlanGate>
                  } />
                  <Route path="/bank-reconciliation/reconcile/:statementId" element={
                    <BankReconciliationPlanGate><ReconcilePage /></BankReconciliationPlanGate>
                  } />
                  <Route path="/audit" element={
                    <PlanGate capability="accounting_organisation" featureName="Audit Log">
                      <AuditLogPage />
                    </PlanGate>
                  } />

                  {/* Organisation */}
                  <Route path="/contacts" element={
                    <PlanGate capability="accounting_organisation" featureName="Contacts">
                      <ContactsPage />
                    </PlanGate>
                  } />
                  <Route path="/branches" element={
                    <PlanGate capability="accounting_organisation" featureName="Branches">
                      <BranchesPage />
                    </PlanGate>
                  } />
                  <Route path="/locations" element={
                    <PlanGate capability="accounting_organisation" featureName="Locations">
                      <LocationsPage />
                    </PlanGate>
                  } />
                  <Route path="/departments" element={
                    <PlanGate capability="accounting_organisation" featureName="Departments">
                      <DepartmentsPage />
                    </PlanGate>
                  } />

                  {/* Integrations — gated */}
                  <Route path="/api-docs" element={
                    <PlanGate capability="api_access" featureName="Public API">
                      <ApiDocumentationPage />
                    </PlanGate>
                  } />
                  <Route path="/api-keys" element={
                    <PlanGate capability="api_access" featureName="API Keys">
                      <ApiKeysPage />
                    </PlanGate>
                  } />
                  <Route path="/zapier" element={
                    <PlanGate capability="webhooks" featureName="Zapier Integration">
                      <ZapierIntegrationPage />
                    </PlanGate>
                  } />

                  {/* AI & Settings */}
                  <Route path="/ai" element={
                    <PartnerPlanGate featureKey="ai_advisor" featureName="AI Insights">
                      <AiInsightsPage />
                    </PartnerPlanGate>
                  } />
                  <Route path="/chat" element={<Navigate to="/ai" replace />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/settings/exchange-rates" element={
                    <PlanGate capability="accounting_organisation" featureName="Exchange rates">
                      <ExchangeRatesPage />
                    </PlanGate>
                  } />
                  <Route path="/settings/approvals" element={<SettingsPage />} />
                  <Route path="/settings/repair-coa" element={<RepairCoaPage />} />
                  <Route path="/support" element={<SupportPage />} />
                  <Route path="/tools" element={<ToolsPage />} />
                  <Route path="/import" element={<DataImportPage />} />
                  <Route path="/data-import" element={<DataImportPage />} />
                  <Route path="/onboarding/import" element={<DataImportPage />} />
                </Route>
              </Route>
            </Route>

            {/* Contextual workspace aliases. The clinical sidebar uses
                department-facing labels and canonical module paths; these
                redirects keep every link live without moving the existing
                routes. */}
            <Route
              path="/banking"
              element={<WorkspaceTabRedirect basePath="/banking" fallback="/bank-reconciliation/accounts" />}
            />
            <Route
              path="/taxation"
              element={<WorkspaceTabRedirect basePath="/taxation" fallback="/tax" />}
            />
            <Route
              path="/accounting"
              element={<WorkspaceTabRedirect basePath="/accounting" fallback="/accounts" />}
            />
            <Route path="/inventory" element={<Navigate to="/products" replace />} />
            <Route path="/budgets" element={<Navigate to="/reports/budgets" replace />} />
            <Route path="/audit-logs" element={<Navigate to="/audit" replace />} />
            <Route path="/organization" element={<Navigate to="/departments" replace />} />
            <Route path="/settings/organization" element={<Navigate to="/departments" replace />} />
            <Route path="/settings/departments" element={<Navigate to="/departments" replace />} />
            <Route path="/insights" element={<Navigate to="/ai" replace />} />

            {/* Fallbacks */}
            <Route
              path="/"
              element={isAdminPortalHost() ? <Navigate to="/partner-admin" replace /> : <SmartRedirect />}
            />
            <Route
              path="*"
              element={isAdminPortalHost() ? <Navigate to="/partner-admin" replace /> : <SmartRedirect />}
            />
          </Routes>
          </Suspense>

          <InstallPrompt />
          <CookieConsentBanner />
        </BrowserRouter>
      </PartnerProvider>
      </ErrorBoundary>
    </PersistQueryClientProvider>
  );
}

export default App;
