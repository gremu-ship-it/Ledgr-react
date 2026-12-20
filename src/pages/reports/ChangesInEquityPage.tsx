import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionErrorBoundary } from '@/components/SectionErrorBoundary';
import { PeriodPicker } from '@/components/reports/PeriodPicker';
import { StatementOfChangesInEquity } from '@/components/reports/StatementOfChangesInEquity';
import { periodForPreset } from '@/lib/reports/periods';
import { useAppStore } from '@/store/useAppStore';

export function ChangesInEquityPage() {
  const { t } = useTranslation();
  const currentBusiness = useAppStore((state) => state.currentBusiness);
  const businessId = currentBusiness?.business?.id ?? '';
  const [period, setPeriod] = useState(() => periodForPreset('thisMonth'));
  const title = t('reports.statementOfChangesInEquity');

  return (
    <main className="report-container mx-auto w-full max-w-7xl p-4 sm:p-6 lg:p-8">
      <PageHeader title={{title}} description={{t('reports.changesInEquityDescription')}} />

      <section
        aria-label={t('reports.shared.filters')}
        className="report-filters mb-6 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm"
      >
        <PeriodPicker
          value={period}
          onChange={(from, to) => setPeriod({ from, to })}
        />
      </section>

      {businessId ? (
        <SectionErrorBoundary sectionName={title}>
          <StatementOfChangesInEquity
            businessId={businessId}
            periodStart={period.from}
            periodEnd={period.to}
            standalone
          />
        </SectionErrorBoundary>
      ) : (
        <p className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-500">
          {t('reports.shared.noBusinessSelected')}
        </p>
      )}
    </main>
  );
}
