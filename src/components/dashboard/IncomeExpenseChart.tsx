import { useTranslation } from 'react-i18next';
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  Area,
  AreaChart,
} from 'recharts';
import { formatCurrency } from '@/lib/formatters';

interface ChartDataPoint {
  month: string;
  income: number;
  expenses: number;
}

interface IncomeExpenseChartProps {
  data?: ChartDataPoint[];
  isLoading?: boolean;
  isError?: boolean;
  compact?: boolean;
  currencyCode?: string;
}

function CustomTooltip({
  active,
  payload,
  label,
  currencyCode,
  locale,
}: {
  active?: boolean;
  payload?: { name: string; value: number; color: string }[];
  label?: string;
  currencyCode: string;
  locale: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-gray-100 bg-white px-4 py-3 shadow-lg">
      <p className="mb-2 text-xs font-bold uppercase tracking-wide text-gray-400">{label}</p>
      {payload.map((entry) => (
        <div key={entry.name} className="flex items-center gap-2 text-sm">
          <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="capitalize text-gray-500">{entry.name}:</span>
          <span className="font-bold text-gray-900">{formatCurrency(entry.value, currencyCode, locale)}</span>
        </div>
      ))}
    </div>
  );
}

function fmtShort(v: number) {
  const abs = Math.abs(v);
  if (abs >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(0)}K`;
  return String(v);
}

export function IncomeExpenseChart({ data, isLoading, isError, compact, currencyCode = 'MWK' }: IncomeExpenseChartProps) {
  const { t, i18n } = useTranslation();
  if (isLoading) {
    return (
      <div
        className={compact ? 'flex h-52 items-center justify-center' : 'flex h-72 items-center justify-center'}
        role="status"
        aria-live="polite"
      >
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
        <span className="sr-only">{t('common.loading') ?? 'Loading chart…'}</span>
      </div>
    );
  }

  if (isError) {
    return (
      <div
        className={compact ? 'flex h-52 flex-col items-center justify-center gap-2 text-center' : 'flex h-72 flex-col items-center justify-center gap-2 text-center'}
        role="alert"
      >
        <p className="text-sm font-medium text-red-700">
          <span aria-hidden="true">⚠ </span>
          {t('dashboard.failedChart')}
        </p>
      </div>
    );
  }

  const isEmpty = !data || data.every((d) => d.income === 0 && d.expenses === 0);

  if (isEmpty) {
    return (
      <div
        className={compact ? 'flex h-52 flex-col items-center justify-center gap-2 text-center' : 'flex h-72 flex-col items-center justify-center gap-2 text-center'}
        role="status"
      >
        <p className="text-sm font-medium text-gray-500">{t('dashboard.noTransactionsYet')}</p>
        <p className="text-xs text-gray-600">{t('dashboard.transactionsWillAppear')}</p>
      </div>
    );
  }

  return (
    <div role="group" aria-label={t('dashboard.chart.accessibleLabel')}>
      <table className="sr-only">
        <caption>{t('dashboard.chart.accessibleSummary')}</caption>
        <thead><tr><th scope="col">{t('dashboard.chart.period')}</th><th scope="col">{t('dashboard.income')}</th><th scope="col">{t('dashboard.expenses')}</th></tr></thead>
        <tbody>{data.map((point) => <tr key={point.month}><th scope="row">{point.month}</th><td>{formatCurrency(point.income, currencyCode, i18n.language)}</td><td>{formatCurrency(point.expenses, currencyCode, i18n.language)}</td></tr>)}</tbody>
      </table>
      <div className={compact ? 'h-52' : 'h-72'} aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
          <defs>
            <linearGradient id="incomeGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%"  stopColor="#367FAF" stopOpacity={0.2} />
              <stop offset="95%" stopColor="#367FAF" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="expensesGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%"  stopColor="#e3342f" stopOpacity={0.12} />
              <stop offset="95%" stopColor="#e3342f" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#E7EDF1" vertical={false} />
          <XAxis
            dataKey="month"
            tick={{ fontSize: 11, fill: '#778795' }}
            axisLine={false}
            tickLine={false}
            dy={8}
          />
          <YAxis
            tickFormatter={fmtShort}
            tick={{ fontSize: 11, fill: '#778795' }}
            axisLine={false}
            tickLine={false}
            width={52}
          />
          <Tooltip content={<CustomTooltip currencyCode={currencyCode} locale={i18n.language} />} />
          <Legend
            wrapperStyle={{ fontSize: 12, paddingTop: 16 }}
            iconType="circle"
            formatter={(value) => (
              <span style={{ color: '#526B80', textTransform: 'capitalize' }}>{value}</span>
            )}
          />
          <Area
            type="monotone"
            dataKey="income"
            name={t('dashboard.income')}
            stroke="#367FAF"
            strokeWidth={3}
            fill="url(#incomeGradient)"
            dot={{ r: compact ? 5 : 4, fill: '#367FAF', strokeWidth: 0, stroke: '#367FAF' }}
            activeDot={{ r: 7, strokeWidth: 0 }}
          />
          <Area
            type="monotone"
            dataKey="expenses"
            name={t('dashboard.expenses')}
            stroke="#e3342f"
            strokeWidth={3}
            strokeDasharray="6 4"
            fill="url(#expensesGradient)"
            dot={{ r: compact ? 5 : 4, fill: '#e3342f', strokeWidth: 0 }}
            activeDot={{ r: 7, strokeWidth: 0 }}
          />
        </AreaChart>
      </ResponsiveContainer>
      </div>
    </div>
  );
}
