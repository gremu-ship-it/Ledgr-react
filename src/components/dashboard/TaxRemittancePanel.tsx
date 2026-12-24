import { formatCurrency } from '@/lib/formatters';
import { useAppStore } from '@/store/useAppStore';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle, Clock, Calendar } from 'lucide-react';
import { getMraDueDates, useVatSummary, usePayeSummary } from '@/hooks/useTaxData';


interface TaxRemittancePanelProps {
  businessId: string;
}

export function TaxRemittancePanel({ businessId }: TaxRemittancePanelProps) {
  const { t, i18n } = useTranslation();
  const currencyCode = useAppStore((state) => state.currentBusiness?.business.base_currency || 'MWK');
  const dueDates = getMraDueDates();
  const vat = useVatSummary(businessId);
  const paye = usePayeSummary(businessId);

  const overdueDates = dueDates.filter((d) => d.isOverdue);
  const dueSoonDates = dueDates.filter((d) => !d.isOverdue && d.isDueSoon);
  
  const hasUrgent = overdueDates.length > 0 || dueSoonDates.length > 0;

  return (
    <div className={`mb-6 rounded-2xl border p-5 ${
      overdueDates.length > 0
        ? 'border-red-200 bg-red-50'
        : dueSoonDates.length > 0
        ? 'border-amber-200 bg-amber-50'
        : 'border-brand-100 bg-brand-50'
    }`}>
      {/* Header */}
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          {overdueDates.length > 0 ? (
            <AlertTriangle className="h-5 w-5 text-red-500" />
          ) : dueSoonDates.length > 0 ? (
            <Clock className="h-5 w-5 text-amber-500" />
          ) : (
            <Calendar className="h-5 w-5 text-brand-500" />
          )}
          <h2 className="text-base font-semibold text-gray-900">
            {t('dashboard.mraTaxRemittance')}
          </h2>
          {hasUrgent && (
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
              overdueDates.length > 0
                ? 'bg-red-100 text-red-700'
                : 'bg-amber-100 text-amber-700'
            }`}>
              {overdueDates.length > 0
                ? t('dashboard.overdue', { count: overdueDates.length })
                : t('dashboard.dueSoon', { count: dueSoonDates.length })}
            </span>
          )}
        </div>
        <span className="text-xs text-gray-600">
          {new Date().toLocaleDateString('en-MW', { month: 'long', year: 'numeric' })}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* VAT Summary */}
        <div className="min-w-0 rounded-xl border border-[#DCE5EB] bg-white p-4 shadow-sm">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
            {t('dashboard.vatPositionLastMonth')}
          </p>
          {vat.isError ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <p>{t('dashboard.vatSummaryLoadError')}</p>
              <button type="button" onClick={() => void vat.refetch()} className="mt-2 font-semibold underline">
                {t('common.retry')}
              </button>
            </div>
          ) : vat.isLoading ? (
            <div className="space-y-2">
              {[...Array(3)].map((_, i) => (
                <div key={i} className="h-4 animate-pulse rounded bg-gray-100" />
              ))}
            </div>
          ) : (
            <div className="space-y-1.5 text-sm">
              <div className="flex min-w-0 items-start justify-between gap-3 text-gray-600">
                <span>{t('dashboard.outputVatSales')}</span>
                <span className="min-w-0 break-words text-right font-medium tabular-nums">{formatCurrency(vat.data?.outputVat ?? 0, currencyCode, i18n.language)}</span>
              </div>
              <div className="flex justify-between text-gray-600">
                <span>{t('dashboard.inputVatExpenses')}</span>
                <span className="min-w-0 break-words text-right font-medium tabular-nums text-brand-600">
                  − {formatCurrency(vat.data?.inputVat ?? 0, currencyCode, i18n.language)}
                </span>
              </div>
              <div className={`flex justify-between border-t border-gray-100 pt-1.5 font-semibold ${
                (vat.data?.vatPayable ?? 0) > 0 ? 'text-red-600' : 'text-brand-600'
              }`}>
                <span>{t('dashboard.vatPayableToMra')}</span>
                <span className="min-w-0 break-words text-right tabular-nums">{formatCurrency(vat.data?.vatPayable ?? 0, currencyCode, i18n.language)}</span>
              </div>
              <p className="text-xs text-gray-600">{t('dashboard.period', { period: vat.data?.period ?? '—' })}</p>
            </div>
          )}
        </div>

        {/* PAYE Summary */}
        <div className="rounded-xl border border-white/60 bg-white p-4 shadow-sm">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
            {t('dashboard.payeDueLastMonth')}
          </p>
          {paye.isError ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <p>{t('dashboard.payeSummaryLoadError')}</p>
              <button type="button" onClick={() => void paye.refetch()} className="mt-2 font-semibold underline">
                {t('common.retry')}
              </button>
            </div>
          ) : paye.isLoading ? (
            <div className="h-4 animate-pulse rounded bg-gray-100" />
          ) : (
            <div className="space-y-1.5 text-sm">
              <div className="flex min-w-0 items-start justify-between gap-3 font-semibold text-red-600">
                <span>{t('dashboard.totalPayeToRemit')}</span>
                <span className="min-w-0 break-words text-right tabular-nums">{formatCurrency(paye.data?.totalPaye ?? 0, currencyCode, i18n.language)}</span>
              </div>
              <p className="text-xs text-gray-600">{t('dashboard.period', { period: paye.data?.period ?? '—' })}</p>
              <p className="text-xs text-gray-600">
                {t('dashboard.due14th')}
              </p>
            </div>
          )}
        </div>

        {/* Due Dates */}
        <div className="rounded-xl border border-white/60 bg-white p-4 shadow-sm">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
            {t('dashboard.upcomingDueDates')}
          </p>
          <div className="space-y-2">
            {dueDates.slice(0, 4).map((d) => (
              <div key={d.taxType} className="flex items-center justify-between text-sm">
                <div className="flex items-center gap-1.5">
                  {d.isOverdue ? (
                    <AlertTriangle className="h-3.5 w-3.5 text-red-500" />
                  ) : d.isDueSoon ? (
                    <Clock className="h-3.5 w-3.5 text-amber-500" />
                  ) : (
                    <CheckCircle className="h-3.5 w-3.5 text-gray-300" />
                  )}
                  <span className={`font-medium ${
                    d.isOverdue ? 'text-red-700' : d.isDueSoon ? 'text-amber-700' : 'text-gray-700'
                  }`}>
                    {d.taxType}
                  </span>
                </div>
                <div className="text-right">
                  <p className={`text-xs font-semibold ${
                    d.isOverdue ? 'text-red-600' : d.isDueSoon ? 'text-amber-600' : 'text-gray-500'
                  }`}>
                    {d.isOverdue
                      ? t('dashboard.daysOverdueShort', { count: Math.abs(d.daysUntilDue) })
                      : d.daysUntilDue === 0
                      ? t('dashboard.dueTodayBang')
                      : t('dashboard.daysLeft', { count: d.daysUntilDue })}
                  </p>
                  <p className="text-xs text-gray-600">{d.dueDateStr}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
