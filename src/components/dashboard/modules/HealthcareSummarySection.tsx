import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Stethoscope } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { formatCurrency } from '@/lib/formatters';
import { getHealthcarePlatformDashboard } from '@/services/healthcareDashboardService';
import { Metric, ModuleCard, ModuleEmpty, ModuleError, ModuleLoading, ModuleMetrics } from './ModulePrimitives';

export function HealthcareSummarySection() {
  const { t, i18n } = useTranslation();
  const business = useAppStore((s) => s.currentBusiness?.business);
  const businessId = business?.id;
  const currencyCode = business?.base_currency || 'MWK';

  const { data: queryData, isLoading, isError, refetch } = useQuery({
    queryKey: ['dashboard', 'healthcare-summary', businessId],
    queryFn: () => getHealthcarePlatformDashboard(businessId!, 30),
    enabled: Boolean(businessId),
    staleTime: 60_000,
  });

  const data = isError ? undefined : queryData;
  const hasActivity = Boolean(
    data && (
      data.queue.activeTotal > 0 ||
      data.queue.encountersInWindow > 0 ||
      data.inpatient.totalBeds > 0 ||
      data.claims.totalClaims > 0 ||
      data.appointmentsToday.total > 0
    ),
  );

  return (
    <ModuleCard
      title={t('dashboard.verticals.healthcare.title', 'Healthcare Operations')}
      href="/healthcare"
      action={t('dashboard.verticals.healthcare.open', 'Open Clinic Hub')}
      icon={Stethoscope}
      testId="healthcare-summary-section"
      metadata={
        data
          ? t('dashboard.verticals.healthcare.metadata', '{{beds}} beds · {{claims}} open claims', {
              beds: data.inpatient.totalBeds,
              claims: data.claims.openClaimsCount,
            })
          : undefined
      }
    >
      {isLoading ? (
        <ModuleLoading />
      ) : isError ? (
        <ModuleError
          message={t('dashboard.verticals.healthcare.error', 'Failed to load healthcare summary.')}
          retry={() => void refetch()}
        />
      ) : !hasActivity || !data ? (
        <ModuleEmpty />
      ) : (
        <ModuleMetrics>
          <Metric
            label={t('dashboard.verticals.healthcare.activeQueue', 'Active Queue')}
            value={String(data.queue.activeTotal)}
            detail={t('dashboard.verticals.healthcare.avgTriage', '{{mins}}m avg triage', {
              mins: data.queue.avgTriageWaitMins,
            })}
          />
          <Metric
            label={t('dashboard.verticals.healthcare.bedOccupancy', 'Bed Occupancy')}
            value={`${data.inpatient.occupancyPct}%`}
            detail={`${data.inpatient.occupiedBeds}/${data.inpatient.totalBeds} beds`}
          />
          <Metric
            label={t('dashboard.verticals.healthcare.appointmentsToday', "Today's Bookings")}
            value={String(data.appointmentsToday.total)}
            detail={`${data.appointmentsToday.checkedIn} checked-in`}
          />
          <Metric
            label={t('dashboard.verticals.healthcare.openClaims', 'Open HMO Claims')}
            value={formatCurrency(data.claims.openClaimsAmount, currencyCode, i18n.language)}
            detail={`${data.claims.openClaimsCount} pending`}
          />
        </ModuleMetrics>
      )}
    </ModuleCard>
  );
}
