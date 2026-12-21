import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BedDouble,
  Boxes,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  FlaskConical,
  HeartPulse,
  Hospital,
  Pill,
  RefreshCw,
  Scan,
  ShieldCheck,
  Stethoscope,
  Users,
  Video,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAppStore } from '@/store/useAppStore';
import { formatCurrency } from '@/lib/formatters';
import { isHealthcarePathAllowedForRole, usePermissions } from '@/hooks/usePermissions';
import { useHealthcareRealtime } from '@/hooks/useHealthcareRealtime';
import {
  getHealthcarePlatformDashboard,
  type HealthcareDashboardWindow,
} from '@/services/healthcareDashboardService';
import type { VisitStage } from '@/services/healthcareService';

const STAGE_LABEL_FALLBACK: Record<VisitStage, string> = {
  registered: 'Registered',
  triaged: 'Triaged',
  with_doctor: 'With Doctor',
  in_lab: 'In Lab',
  in_radiology: 'In Radiology',
  in_diagnostics: 'In Diagnostics',
  results_review: 'Results Review',
  at_pharmacy: 'At Pharmacy',
  in_billing: 'In Billing',
  admitted: 'Admitted',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const STAGE_BAR_COLORS: Record<string, string> = {
  registered: '#64748b',
  triaged: '#f59e0b',
  with_doctor: '#2563eb',
  in_lab: '#7c3aed',
  in_radiology: '#9333ea',
  in_diagnostics: '#6366f1',
  results_review: '#0284c7',
  at_pharmacy: '#0d9488',
  in_billing: '#059669',
};

const STATION_CARDS = [
  {
    path: '/healthcare',
    labelKey: 'healthcare.dashboard.stations.clinicHub',
    fallback: 'Clinic Hub & Queue',
    icon: Stethoscope,
    tone: 'bg-teal-50 text-teal-700',
  },
  {
    path: '/healthcare/patients',
    labelKey: 'healthcare.dashboard.stations.patients',
    fallback: 'Patients & Check-In',
    icon: Users,
    tone: 'bg-sky-50 text-sky-700',
  },
  {
    path: '/healthcare/triage',
    labelKey: 'healthcare.dashboard.stations.triage',
    fallback: 'Nurse Triage',
    icon: HeartPulse,
    tone: 'bg-rose-50 text-rose-700',
  },
  {
    path: '/healthcare/consultation',
    labelKey: 'healthcare.dashboard.stations.consultation',
    fallback: 'Doctor Consultation',
    icon: ClipboardList,
    tone: 'bg-blue-50 text-blue-700',
  },
  {
    path: '/healthcare/telemedicine',
    labelKey: 'healthcare.dashboard.stations.telemedicine',
    fallback: 'Telemedicine',
    icon: Video,
    tone: 'bg-indigo-50 text-indigo-700',
  },
  {
    path: '/healthcare/lab',
    labelKey: 'healthcare.dashboard.stations.lab',
    fallback: 'Laboratory',
    icon: FlaskConical,
    tone: 'bg-violet-50 text-violet-700',
  },
  {
    path: '/healthcare/radiology',
    labelKey: 'healthcare.dashboard.stations.radiology',
    fallback: 'Radiology',
    icon: Scan,
    tone: 'bg-purple-50 text-purple-700',
  },
  {
    path: '/healthcare/pharmacy',
    labelKey: 'healthcare.dashboard.stations.pharmacy',
    fallback: 'Pharmacy & FEFO',
    icon: Pill,
    tone: 'bg-emerald-50 text-emerald-700',
  },
  {
    path: '/healthcare/inventory',
    labelKey: 'healthcare.dashboard.stations.inventory',
    fallback: 'Medical Inventory',
    icon: Boxes,
    tone: 'bg-teal-50 text-teal-700',
  },
  {
    path: '/healthcare/wards',
    labelKey: 'healthcare.dashboard.stations.wards',
    fallback: 'Wards & Beds',
    icon: BedDouble,
    tone: 'bg-amber-50 text-amber-700',
  },
  {
    path: '/healthcare/admissions',
    labelKey: 'healthcare.dashboard.stations.admissions',
    fallback: 'Inpatient (IPD)',
    icon: Hospital,
    tone: 'bg-orange-50 text-orange-700',
  },
  {
    path: '/healthcare/billing',
    labelKey: 'healthcare.dashboard.stations.billing',
    fallback: 'Patient Billing',
    icon: CreditCard,
    tone: 'bg-green-50 text-green-700',
  },
  {
    path: '/healthcare/insurance',
    labelKey: 'healthcare.dashboard.stations.insurance',
    fallback: 'HMO & Claims',
    icon: ShieldCheck,
    tone: 'bg-cyan-50 text-cyan-700',
  },
  {
    path: '/healthcare/doctor-fees',
    labelKey: 'healthcare.dashboard.stations.doctorFees',
    fallback: 'Doctor Commissions',
    icon: Wallet,
    tone: 'bg-lime-50 text-lime-700',
  },
];

export function HealthcarePlatformDashboard() {
  const { t, i18n } = useTranslation();
  const currentBusiness = useAppStore((s) => s.currentBusiness);
  const businessId = currentBusiness?.business?.id ?? '';
  const businessName = currentBusiness?.business?.name ?? t('healthcare.dashboard.defaultFacility', 'Healthcare Facility');
  const currencyCode = currentBusiness?.business?.base_currency || 'MWK';
  const role = currentBusiness?.role ?? null;
  const { clinicalRole, canViewFinance } = usePermissions();
  const format = (amount: number) => formatCurrency(amount, currencyCode, i18n.language);
  const [windowDays, setWindowDays] = useState<HealthcareDashboardWindow>(30);

  useHealthcareRealtime(businessId || undefined);

  const { data: queryData, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['healthcare-platform-dashboard', businessId, windowDays],
    queryFn: () => getHealthcarePlatformDashboard(businessId, windowDays),
    enabled: Boolean(businessId),
    staleTime: 30_000,
  });

  const data = isError ? undefined : queryData;

  const authorizedStations = useMemo(
    () => STATION_CARDS.filter((s) => isHealthcarePathAllowedForRole(role, s.path, clinicalRole)),
    [role, clinicalRole],
  );

  const stageChartData = useMemo(
    () =>
      (data?.queue.byStage ?? []).map((item) => ({
        stage: item.stage,
        label: STAGE_LABEL_FALLBACK[item.stage] ?? item.stage,
        count: item.count,
      })),
    [data],
  );

  const commissionSplitData = useMemo(() => {
    if (!data) return [];
    return [
      { name: 'Consultation', amount: data.commissions.consultationAmount },
      { name: 'Laboratory', amount: data.commissions.labAmount },
      { name: 'Radiology', amount: data.commissions.radiologyAmount },
      { name: 'Procedures', amount: data.commissions.procedureAmount },
      { name: 'Ward Stay', amount: data.commissions.accommodationAmount },
    ].filter((row) => row.amount > 0);
  }, [data]);

  const approvalRatePct = useMemo(() => {
    if (!data || data.claims.totalClaimed <= 0) return 0;
    return Math.round((data.claims.totalApproved / data.claims.totalClaimed) * 100);
  }, [data]);

  return (
    <div data-testid="healthcare-platform-dashboard" className="space-y-6">
      {/* Command Header */}
      <section className="rounded-2xl border border-teal-200/80 bg-gradient-to-br from-teal-950 via-teal-900 to-slate-900 p-5 text-white shadow-sm sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-400/15 px-3 py-1 text-xs font-semibold text-teal-200 ring-1 ring-teal-400/30">
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                {t('healthcare.dashboard.badge', 'Healthcare Command Centre')}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                {t('healthcare.dashboard.liveSync', 'Live Clinical Sync')}
              </span>
            </div>
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
              {businessName} — {t('healthcare.dashboard.title', 'Platform Operations Dashboard')}
            </h1>
            <p className="max-w-2xl text-xs text-teal-100/80 sm:text-sm">
              {t(
                'healthcare.dashboard.subtitle',
                'Real-time patient flow, inpatient bed capacity, diagnostic turnaround, FEFO pharmacy stock, and HMO claims telemetry.',
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label={t('healthcare.dashboard.windowLabel', 'Time window')}
              className="inline-flex rounded-xl bg-white/10 p-1 ring-1 ring-white/15"
            >
              {([7, 30, 90] as HealthcareDashboardWindow[]).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setWindowDays(days)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    windowDays === days
                      ? 'bg-white text-teal-950 shadow-sm'
                      : 'text-teal-100 hover:bg-white/10'
                  }`}
                >
                  {days}d
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-white ring-1 ring-white/15 hover:bg-white/20 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
              {t('common.refresh', 'Refresh')}
            </button>

            <Link
              to="/healthcare"
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-400 px-3.5 py-2 text-xs font-bold text-teal-950 shadow-sm hover:bg-teal-300"
            >
              <Stethoscope className="h-3.5 w-3.5" aria-hidden="true" />
              {t('healthcare.dashboard.openClinicHub', 'Clinic Hub & Queue')}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>

      {isError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          <span>{t('healthcare.dashboard.loadError', 'Unable to load healthcare telemetry right now.')}</span>
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
          >
            {t('common.retry', 'Retry')}
          </button>
        </div>
      )}

      {/* Top Executive KPI Cards */}
      <section aria-label={t('healthcare.dashboard.kpiSection', 'Clinical KPIs')} className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {/* 1. Active Queue */}
        <Link
          to="/healthcare"
          className="group rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 transition hover:border-teal-300 hover:shadow-md"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wide text-gray-500">
              {t('healthcare.dashboard.kpi.activeQueue', 'Active Queue')}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-teal-50 text-teal-700">
              <Users className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          {isLoading ? (
            <div className="mt-3 h-8 w-20 animate-pulse rounded bg-gray-100" />
          ) : (
            <>
              <p className="mt-2 whitespace-normal break-words [overflow-wrap:anywhere] text-[clamp(1rem,2vw,1.5rem)] font-extrabold leading-tight tabular-nums text-gray-900 dark:text-slate-100">
                {data?.queue.activeTotal ?? 0}
              </p>
              <p className="mt-1 text-xs text-gray-600 dark:text-slate-300">
                {(data?.queue.emergencyCount ?? 0) > 0 ? (
                  <span className="font-semibold text-red-600">
                    {data?.queue.emergencyCount} emergency
                  </span>
                ) : (
                  <span>{data?.queue.urgentCount ?? 0} urgent</span>
                )}
                {' · '}
                {data?.queue.avgTriageWaitMins ?? 0}m avg triage
              </p>
            </>
          )}
        </Link>

        {/* 2. Bed Occupancy */}
        <Link
          to="/healthcare/wards"
          className="group rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 transition hover:border-amber-300 hover:shadow-md"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wide text-gray-500">
              {t('healthcare.dashboard.kpi.bedOccupancy', 'Bed Occupancy')}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
              <BedDouble className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          {isLoading ? (
            <div className="mt-3 h-8 w-20 animate-pulse rounded bg-gray-100" />
          ) : (
            <>
              <p className="mt-2 whitespace-normal break-words [overflow-wrap:anywhere] text-[clamp(1rem,2vw,1.5rem)] font-extrabold leading-tight tabular-nums text-gray-900 dark:text-slate-100">
                {data?.inpatient.occupancyPct ?? 0}%
              </p>
              <p className="mt-1 text-xs text-gray-600 dark:text-slate-300">
                {data?.inpatient.occupiedBeds ?? 0}/{data?.inpatient.totalBeds ?? 0} beds ·{' '}
                {data?.inpatient.activeAdmissions ?? 0} IPD active
              </p>
            </>
          )}
        </Link>

        {/* 3. Today's Appointments */}
        <Link
          to="/healthcare"
          className="group rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 transition hover:border-blue-300 hover:shadow-md"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wide text-gray-500">
              {t('healthcare.dashboard.kpi.appointmentsToday', "Today's Bookings")}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          {isLoading ? (
            <div className="mt-3 h-8 w-20 animate-pulse rounded bg-gray-100" />
          ) : (
            <>
              <p className="mt-2 whitespace-normal break-words [overflow-wrap:anywhere] text-[clamp(1rem,2vw,1.5rem)] font-extrabold leading-tight tabular-nums text-gray-900 dark:text-slate-100">
                {data?.appointmentsToday.total ?? 0}
              </p>
              <p className="mt-1 text-xs text-gray-600 dark:text-slate-300">
                {data?.appointmentsToday.checkedIn ?? 0} checked-in ·{' '}
                {data?.appointmentsToday.completed ?? 0} seen
              </p>
            </>
          )}
        </Link>

        {/* 4. Diagnostics & Dispensary Backlog */}
        <Link
          to="/healthcare/lab"
          className="group rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 transition hover:border-violet-300 hover:shadow-md"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wide text-gray-500">
              {t('healthcare.dashboard.kpi.diagnosticsBacklog', 'Orders & Rx Queue')}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          {isLoading ? (
            <div className="mt-3 h-8 w-20 animate-pulse rounded bg-gray-100" />
          ) : (
            <>
              <p className="mt-2 whitespace-normal break-words [overflow-wrap:anywhere] text-[clamp(1rem,2vw,1.5rem)] font-extrabold leading-tight tabular-nums text-gray-900 dark:text-slate-100">
                {(data?.diagnostics.openLabOrders ?? 0) +
                  (data?.diagnostics.openRadiologyOrders ?? 0) +
                  (data?.pharmacy.pendingPrescriptions ?? 0)}
              </p>
              <p className="mt-1 text-xs text-gray-600 dark:text-slate-300">
                {data?.diagnostics.openLabOrders ?? 0} lab ·{' '}
                {data?.diagnostics.openRadiologyOrders ?? 0} rad ·{' '}
                {data?.pharmacy.pendingPrescriptions ?? 0} Rx
              </p>
            </>
          )}
        </Link>

        {/* 5. HMO Claims or Pharmacy FEFO */}
        {canViewFinance ? (
          <Link
            to="/healthcare/insurance"
            className="group rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 transition hover:border-cyan-300 hover:shadow-md"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wide text-gray-500">
                {t('healthcare.dashboard.kpi.openClaims', 'Open HMO Claims')}
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-cyan-50 text-cyan-700">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {isLoading ? (
              <div className="mt-3 h-8 w-24 animate-pulse rounded bg-gray-100" />
            ) : (
              <>
                <p className="mt-2 whitespace-normal break-words text-[clamp(1rem,2vw,1.5rem)] font-extrabold leading-tight tabular-nums text-gray-900 dark:text-slate-100" title={format(data?.claims.openClaimsAmount ?? 0)}>
                  {format(data?.claims.openClaimsAmount ?? 0)}
                </p>
                <p className="mt-1 text-xs text-gray-600 dark:text-slate-300">
                  {data?.claims.openClaimsCount ?? 0} open · {approvalRatePct}% approved
                </p>
              </>
            )}
          </Link>
        ) : (
          <Link
            to="/healthcare/pharmacy"
            className="group rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 transition hover:border-emerald-300 hover:shadow-md"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wide text-gray-500">
                {t('healthcare.dashboard.kpi.pharmacyRisk', 'FEFO Expiry Alerts')}
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                <Pill className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {isLoading ? (
              <div className="mt-3 h-8 w-20 animate-pulse rounded bg-gray-100" />
            ) : (
              <>
                <p className="mt-2 whitespace-normal break-words [overflow-wrap:anywhere] text-[clamp(1rem,2vw,1.5rem)] font-extrabold leading-tight tabular-nums text-gray-900 dark:text-slate-100">
                  {(data?.pharmacy.expiringBatchCount ?? 0) + (data?.pharmacy.expiredBatchCount ?? 0)}
                </p>
                <p className="mt-1 text-xs text-gray-600 dark:text-slate-300">
                  {data?.pharmacy.expiringBatchCount ?? 0} near expiry ·{' '}
                  {data?.pharmacy.lowStockBatchCount ?? 0} low stock
                </p>
              </>
            )}
          </Link>
        )}
      </section>

      {/* Actionable Clinical & Revenue Alerts */}
      {data && data.alerts.length > 0 && (
        <section aria-label={t('healthcare.dashboard.alertsTitle', 'Clinical & Operational Alerts')} className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.alerts.map((alert) => {
            const tone =
              alert.severity === 'critical'
                ? 'border-red-200 bg-red-50 text-red-900'
                : alert.severity === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-sky-200 bg-sky-50 text-sky-900';
            return (
              <Link
                key={alert.id}
                to={alert.href}
                className={`flex items-start gap-3 rounded-2xl border p-3.5 transition hover:shadow-sm ${tone}`}
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold">{alert.title}</p>
                  <p className="mt-0.5 text-[11px] opacity-85">{alert.detail}</p>
                </div>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
              </Link>
            );
          })}
        </section>
      )}

      {/* Charts Row: Encounter Volume Trend + Live Stage Bottlenecks */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                {t('healthcare.dashboard.charts.encounterTrend', 'Patient Encounters by Visit Mode')}
              </h2>
              <p className="text-xs text-gray-500">
                {data?.queue.encountersInWindow ?? 0} encounters ({data?.queue.completedInWindow ?? 0} completed ·{' '}
                {data?.queue.avgTurnaroundMins ?? 0}m avg turnaround)
              </p>
            </div>
          </div>
          <div className="h-64 w-full">
            {data && data.dailyEncounters.some((d) => d.total > 0) ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.dailyEncounters} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#6b7280' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#6b7280' }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="outpatient" name="Outpatient" stackId="visits" fill="#0d9488" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="telemedicine" name="Telemedicine" stackId="visits" fill="#4f46e5" />
                  <Bar dataKey="followUp" name="Follow-Up" stackId="visits" fill="#0ea5e9" />
                  <Bar dataKey="emergency" name="Emergency" stackId="visits" fill="#ef4444" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center rounded-xl bg-gray-50 text-xs text-gray-500">
                {t('healthcare.dashboard.emptyEncounters', 'No patient visits logged in this period yet.')}
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                {t('healthcare.dashboard.charts.queueStages', 'Live Patient Flow by Station')}
              </h2>
              <p className="text-xs text-gray-500">
                {t('healthcare.dashboard.charts.queueStagesDesc', 'Current active queue distribution across clinic stations')}
              </p>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stageChartData} layout="vertical" margin={{ top: 4, right: 16, left: 20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#6b7280' }} />
                <YAxis type="category" dataKey="label" width={90} tick={{ fontSize: 11, fill: '#374151' }} />
                <Tooltip />
                <Bar dataKey="count" name="Patients" radius={[0, 4, 4, 0]}>
                  {stageChartData.map((entry) => (
                    <Cell key={entry.stage} fill={STAGE_BAR_COLORS[entry.stage] ?? '#0d9488'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Ward Capacity + Pharmacy FEFO & Clinical Insights */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Ward & Bed Matrix */}
        <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900 lg:col-span-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                {t('healthcare.dashboard.wardsTitle', 'Inpatient Wards & Bed Capacity')}
              </h2>
              <p className="text-xs text-gray-500">
                {data?.inpatient.availableBeds ?? 0} available · {data?.inpatient.cleaningBeds ?? 0} cleaning
              </p>
            </div>
            <Link to="/healthcare/wards" className="text-xs font-semibold text-teal-700 hover:underline">
              {t('healthcare.dashboard.manageWards', 'Manage Wards')} →
            </Link>
          </div>

          {data && data.inpatient.wards.length > 0 ? (
            <div className="space-y-3">
              {data.inpatient.wards.map((ward) => (
                <div key={ward.id} className="rounded-xl border border-gray-100 bg-gray-50/70 p-3 dark:border-slate-700 dark:bg-slate-800">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-gray-900 dark:text-slate-100">{ward.name}</span>
                    <span className="font-semibold text-gray-700 dark:text-slate-200">
                      {ward.occupiedBeds}/{ward.totalBeds} occupied ({ward.occupancyPct}%)
                    </span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-slate-700">
                    <div
                      className={`h-full rounded-full ${
                        ward.occupancyPct >= 90
                          ? 'bg-red-500'
                          : ward.occupancyPct >= 70
                            ? 'bg-amber-500'
                            : 'bg-teal-600'
                      }`}
                      style={{ width: `${Math.min(100, ward.occupancyPct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-xl bg-gray-50 p-4 text-xs text-gray-500 dark:bg-slate-800 dark:text-slate-300">
              {t('healthcare.dashboard.emptyWards', 'No inpatient wards configured yet. Create wards & beds to track occupancy.')}
            </div>
          )}
        </div>

        {/* Pharmacy Stock + Top ICD-10 Diagnoses */}
        <div className="space-y-5 lg:col-span-6">
          <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                {t('healthcare.dashboard.pharmacyTitle', 'Pharmacy Inventory & FEFO Valuation')}
              </h2>
              <Link to="/healthcare/pharmacy" className="text-xs font-semibold text-teal-700 hover:underline">
                {t('healthcare.dashboard.openPharmacy', 'Open Pharmacy')} →
              </Link>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-xl bg-gray-50 p-3 dark:bg-slate-800">
                <p className="text-[10px] font-bold uppercase text-gray-500">Usable Stock</p>
                <p className="mt-1 whitespace-normal break-words text-sm font-extrabold leading-tight tabular-nums text-gray-900 dark:text-slate-100">
                  {canViewFinance ? format(data?.pharmacy.totalStockValue ?? 0) : `${data?.pharmacy.pendingPrescriptions ?? 0} Rx`}
                </p>
              </div>
              <div className="rounded-xl bg-amber-50 p-3">
                <p className="text-[10px] font-bold uppercase text-amber-800">Expiring ≤60d</p>
                <p className="mt-1 whitespace-normal break-words text-sm font-extrabold text-amber-900">
                  {data?.pharmacy.expiringBatchCount ?? 0} batches
                </p>
              </div>
              <div className="rounded-xl bg-red-50 p-3">
                <p className="text-[10px] font-bold uppercase text-red-800">Expired</p>
                <p className="mt-1 whitespace-normal break-words text-sm font-extrabold text-red-900">
                  {data?.pharmacy.expiredBatchCount ?? 0} batches
                </p>
              </div>
              <div className="rounded-xl bg-sky-50 p-3">
                <p className="text-[10px] font-bold uppercase text-sky-800">Low Stock</p>
                <p className="mt-1 whitespace-normal break-words text-sm font-extrabold text-sky-900">
                  {data?.pharmacy.lowStockBatchCount ?? 0} batches
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                {t('healthcare.dashboard.topDiagnosesTitle', 'Top Recorded ICD-10 Diagnoses')}
              </h2>
              <span className="text-xs text-gray-500">
                {t('healthcare.dashboard.recentConsults', 'Recent consultations')}
              </span>
            </div>
            {data && data.topDiagnoses.length > 0 ? (
              <div className="space-y-2">
                {data.topDiagnoses.map((diag) => (
                  <div key={diag.label} className="flex items-center justify-between rounded-xl bg-gray-50 px-3 py-2 text-xs dark:bg-slate-800">
                    <span className="min-w-0 flex-1 whitespace-normal break-words font-medium text-gray-800 dark:text-slate-200">{diag.label}</span>
                    <span className="ml-2 shrink-0 rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-bold text-teal-800">
                      {diag.count}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-xl bg-gray-50 p-3 text-xs text-gray-500 dark:bg-slate-800 dark:text-slate-300">
                {t('healthcare.dashboard.emptyDiagnoses', 'No consultation diagnoses recorded yet.')}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Finance & Revenue Cycle Section (gated by canViewFinance) */}
      {canViewFinance && data && (
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900 lg:col-span-7">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                  {t('healthcare.dashboard.hmoTableTitle', 'HMO / Medical Aid Adjudication by Payer')}
                </h2>
                <p className="text-xs text-gray-500">
                  Claimed {format(data.claims.totalClaimed)} · Approved {format(data.claims.totalApproved)} · Disallowed{' '}
                  {format(data.claims.totalDisallowed)}
                </p>
              </div>
              <Link to="/healthcare/insurance" className="text-xs font-semibold text-teal-700 hover:underline">
                {t('healthcare.dashboard.openClaims', 'View Claims')} →
              </Link>
            </div>

            {data.claims.byPayer.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-[11px] font-bold uppercase text-gray-500 dark:border-slate-700 dark:text-slate-400">
                      <th className="py-2 pr-3">Payer</th>
                      <th className="py-2 px-2 text-right">Claims</th>
                      <th className="py-2 px-2 text-right">Claimed</th>
                      <th className="py-2 px-2 text-right">Approved</th>
                      <th className="py-2 pl-2 text-right">Disallowed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-slate-700">
                    {data.claims.byPayer.slice(0, 6).map((payer) => (
                      <tr key={payer.providerName}>
                        <td className="py-2.5 pr-3 font-semibold text-gray-900 dark:text-slate-100">{payer.providerName}</td>
                        <td className="py-2.5 px-2 text-right text-gray-700 dark:text-slate-200">{payer.claimsCount}</td>
                        <td className="py-2.5 px-2 text-right font-medium text-gray-900 dark:text-slate-100">{format(payer.claimedAmount)}</td>
                        <td className="py-2.5 px-2 text-right text-emerald-700">{format(payer.approvedAmount)}</td>
                        <td className="py-2.5 pl-2 text-right text-rose-700">{format(payer.disallowedAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="rounded-xl bg-gray-50 p-4 text-xs text-gray-500">
                {t('healthcare.dashboard.emptyClaims', 'No HMO claims submitted yet.')}
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900 lg:col-span-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
                  {t('healthcare.dashboard.commissionsTitle', 'Clinician Fee Accruals & Revenue Mix')}
                </h2>
                <p className="text-xs text-gray-500">
                  Pending payout {format(data.commissions.pendingAmount)} · Settled {format(data.commissions.settledAmount)}
                </p>
              </div>
              <Link to="/healthcare/doctor-fees" className="text-xs font-semibold text-teal-700 hover:underline">
                {t('healthcare.dashboard.openFees', 'Doctor Fees')} →
              </Link>
            </div>

            {commissionSplitData.length > 0 ? (
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={commissionSplitData} margin={{ top: 6, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <Tooltip formatter={(val) => format(Number(val ?? 0))} />
                    <Bar dataKey="amount" name="Revenue Basis" fill="#0d9488" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex h-44 items-center justify-center rounded-xl bg-gray-50 text-xs text-gray-500">
                {t('healthcare.dashboard.emptyCommissions', 'No clinician commission accruals yet.')}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Authorized Clinical Stations Launchpad */}
      <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-teal-600" aria-hidden="true" />
            <h2 className="text-sm font-bold text-gray-900 dark:text-slate-100">
              {t('healthcare.dashboard.stationsLaunchpad', 'Clinical Stations & Workflows')}
            </h2>
          </div>
          <span className="text-xs text-gray-500">
            {authorizedStations.length} {t('healthcare.dashboard.stationsAvailable', 'stations enabled for your role')}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {authorizedStations.map((station) => {
            const Icon = station.icon;
            return (
              <Link
                key={station.path}
                to={station.path}
                className="flex items-center gap-3 rounded-xl border border-gray-100 bg-gray-50/60 p-3 transition hover:border-teal-300 hover:bg-white hover:shadow-sm"
              >
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${station.tone}`}>
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="truncate text-xs font-semibold text-gray-900 dark:text-slate-100">
                  {t(station.labelKey, station.fallback)}
                </span>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}

export default HealthcarePlatformDashboard;
