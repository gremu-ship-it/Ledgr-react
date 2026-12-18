import { useTranslation } from 'react-i18next';
import { FlaskConical } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorNotice, LoadingNotice } from '@/components/healthcare/healthcareUi';
import type { LabOrderRecord } from '@/services/healthcareService';

interface DiagnosticLabResultsProps {
  orders: LabOrderRecord[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
}

export function DiagnosticLabResults({
  orders,
  isLoading,
  isError,
  onRetry,
}: DiagnosticLabResultsProps) {
  const { t } = useTranslation();

  return (
    <div>
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">
        <FlaskConical className="h-3.5 w-3.5 text-amber-600" aria-hidden />
        {t('healthcare.consultation.labResultsHeading')}
      </h3>
      {isLoading ? (
        <div className="mt-2">
          <LoadingNotice label={t('healthcare.consultation.loadingLabResults')} />
        </div>
      ) : isError ? (
        <div className="mt-2 space-y-2">
          <ErrorNotice message={t('healthcare.consultation.labResultsLoadError')} />
          <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
            {t('common.retry')}
          </Button>
        </div>
      ) : orders.length === 0 ? (
        <p className="mt-1.5 text-xs text-gray-400">{t('healthcare.consultation.noLabResults')}</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-100 text-xs">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wide text-gray-400">
                <th className="py-1.5 pr-3">{t('healthcare.lab.test')}</th>
                <th className="py-1.5 pr-3">{t('healthcare.lab.resultColumn')}</th>
                <th className="py-1.5 pr-3">{t('healthcare.lab.reference')}</th>
                <th className="py-1.5">{t('healthcare.lab.status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {orders.flatMap((order) => order.items ?? []).map((item) => (
                <tr key={item.id}>
                  <td className="py-1.5 pr-3 font-medium text-gray-800">{item.test_name}</td>
                  <td className="py-1.5 pr-3 font-mono text-gray-900">{item.result_value ?? '—'}</td>
                  <td className="py-1.5 pr-3 text-gray-500">{item.reference_range ?? '—'}</td>
                  <td className="py-1.5">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        item.result_status === 'critical'
                          ? 'bg-red-100 text-red-800'
                          : item.result_status === 'abnormal'
                            ? 'bg-amber-100 text-amber-800'
                            : item.result_status === 'normal'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-gray-100 text-gray-600'
                      }`}
                    >
                      {item.result_status ?? 'pending'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
