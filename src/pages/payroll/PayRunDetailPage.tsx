import { useRef, useState } from 'react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { ArrowLeft, Printer, RotateCcw, Send, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { TableSkeleton } from '@/components/ui/Skeleton';
import { PayRunJournalEntryModal } from './PayRunJournalEntryModal';
import { repos } from '@/lib/repositories';
import { printElementRef } from '@/services/reportPrintService';
import { useAppStore } from '@/store/useAppStore';
import { asRow, asRows, employeeDisplayName, formatDate, numeric, text } from './employeeUtils';
import { PayRunLinesTable, PayRunStatusBadge, PayRunSummaryCards } from './payRunComponents';
import { formatPayPeriod, formatPayRunMoney, reportPayRunError } from './payRunUtils';

type Row = Record<string, unknown>;

function reversalUnavailable(error: unknown): boolean {
  const detail = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown } : {};
  const code = String(detail.code ?? '');
  const message = error instanceof Error ? error.message : String(detail.message ?? error ?? '');
  return code === 'PGRST202' || code === '42883' || /reverse_pay_run|function.+does not exist|schema cache|could not find the function/i.test(message);
}

function isEmployerContribution(component: Row): boolean {
  // calculate_pay_run special-cases this exact code before component_type; do not infer from names or suffixes.
  return text(asRow(component.pay_component).code) === 'PENSION_ER';
}

export function PayRunDetailPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const currentBusiness = useAppStore((state) => state.currentBusiness);
  const businessId = currentBusiness?.business?.id ?? '';
  // Payslips print from the dedicated print view, not from the app shell.
  const printViewRef = useRef<HTMLElement>(null);
  const currency = currentBusiness?.business?.base_currency ?? 'MWK';
  const [confirmReverse, setConfirmReverse] = useState(false);
  const dialogRef = useDialogFocus<HTMLDivElement>(confirmReverse, () => setConfirmReverse(false));
  const [selectedJournalEntryId, setSelectedJournalEntryId] = useState<string | null>(null);
  const [reverseFeedback, setReverseFeedback] = useState<{ kind: 'success' | 'warning'; message: string } | null>(null);
  const [postSuccess, setPostSuccess] = useState<{ entryId: string; entryNumber: string } | null>(null);
  const [postErrorMessage, setPostErrorMessage] = useState('');
  const [reversalEntryId, setReversalEntryId] = useState('');
  const [recalculateError, setRecalculateError] = useState<{ key: string; values?: Record<string, string> } | null>(null);
  const [approveError, setApproveError] = useState<{ key: string; values?: Record<string, string> } | null>(null);

  const payRunQuery = useQuery({
    queryKey: ['payroll-pay-run', businessId, id],
    enabled: Boolean(businessId && id),
    queryFn: () => repos.payrollFullCycle.getPayRun(businessId, id),
  });

  const run = payRunQuery.data;
  const status = text(run?.status, 'draft');
  const lines = asRows(run?.lines);

  const recalculateMutation = useMutation({
    mutationFn: () => repos.payrollFullCycle.calculatePayRun(
      businessId,
      text(run?.period_start),
      text(run?.period_end),
      text(run?.pay_date),
    ),
    onSuccess: () => {
      setRecalculateError(null);
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-run', businessId, id] });
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-runs', businessId] });
    },
    onError: (error) => {
      setRecalculateError(reportPayRunError('calculate', error));
    },
  });

  const approveMutation = useMutation({
    mutationFn: () => repos.payrollFullCycle.approvePayRun(businessId, id),
    onSuccess: () => {
      setApproveError(null);
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-run', businessId, id] });
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-runs', businessId] });
    },
    onError: (error) => {
      setApproveError(reportPayRunError('approve', error));
    },
  });

  const postMutation = useMutation({
    mutationFn: async () => {
      const response = await repos.payrollFullCycle.postPayRun(id);
      const entryId = text(response.journalEntryId ?? response.journal_entry_id);
      let entryNumber = text(response.journalEntryNumber ?? response.journal_entry_number);
      if (entryId) {
        try {
          const journal = await repos.journal.findByIdWithLines(entryId);
          entryNumber = text(journal.entry.entry_number, entryNumber);
        } catch { /* Posting remains successful if the optional journal-number lookup fails. */ }
      }
      return { entryId, entryNumber };
    },
    onSuccess: (result) => {
      setPostSuccess({ entryId: result.entryId, entryNumber: result.entryNumber || result.entryId });
      setPostErrorMessage('');
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-run', businessId, id] });
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-runs', businessId] });
    },
    onError: (error) => {
      const translated = reportPayRunError('post', error);
      setPostErrorMessage(t(translated.key, translated.values));
    },
  });

  const reverseMutation = useMutation({
    mutationFn: () => repos.payrollFullCycle.reversePayRun(id),
    onSuccess: (result) => {
      const entryId = text(result.reversalJournalEntryId ?? result.reversal_journal_entry_id ?? result.journalEntryId);
      setReversalEntryId(entryId);
      setReverseFeedback({ kind: 'success', message: t('payroll.reverseSuccess') });
      setConfirmReverse(false);
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-run', businessId, id] });
      void queryClient.invalidateQueries({ queryKey: ['payroll-pay-runs', businessId] });
    },
    onError: (error) => {
      const translated = reportPayRunError('reverse', error);
      // A missing RPC is still reported above, but the operator gets the
      // support sentence rather than a reference to quote.
      const shown = reversalUnavailable(error) ? { key: 'payroll.reverseNotAvailable' } : translated;
      setReverseFeedback({ kind: 'warning', message: t(shown.key, shown.values) });
      setConfirmReverse(false);
    },
  });

  const reversalEntry = reversalEntryId
    || text(run?.reversal_journal_entry_id ?? run?.reversal_entry_id ?? run?.reversalJournalEntryId);
  const originalJournalId = text(run?.journal_entry_id);
  const showReversalEntry = () => {
    if (reversalEntry) setSelectedJournalEntryId(reversalEntry);
    else setReverseFeedback({ kind: 'warning', message: t('payroll.reversalEntryUnavailable') });
  };

  if (payRunQuery.isPending) {
    return <main className="ledgr-specialised-workspace payroll-workspace mx-auto max-w-7xl space-y-5 p-4 sm:p-6"><TableSkeleton rows={6} /></main>;
  }
  if (payRunQuery.isError || !run) {
    return (
      <main className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <Button variant="secondary" onClick={() => navigate('/payroll/pay-runs')}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{t('payroll.backToPayRuns')}</Button>
        <section className="rounded-xl border border-gray-200 bg-white p-8 text-center">
          <h1 className="text-xl font-semibold text-gray-900">{t('payroll.payRunNotFound')}</h1>
          <p className="mt-2 text-sm text-gray-600">{t('payroll.payRunLoadFailed')}</p>
        </section>
      </main>
    );
  }

  const canApprove = status === 'calculated';
  const printRun = () => printElementRef(printViewRef.current, {
    title: t('payroll.printablePayslips'),
    orientation: 'portrait',
    layout: 'payslip',
  });
  const payslipLines = lines;

  return (
    <>
      <main className="no-print mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-3">
              {t('payroll.payRunForPeriod', { period: formatPayPeriod(run.period_start, i18n.language) })}
              <PayRunStatusBadge status={status} />
            </span>
          }
          description={<>{formatDate(run.period_start, i18n.language)} – {formatDate(run.period_end, i18n.language)} · {t('payroll.payDate')}: {formatDate(run.pay_date, i18n.language)}</>}
          actions={
            <>
              <Button variant="secondary" onClick={() => navigate('/payroll/pay-runs')}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {t('payroll.backToPayRuns')}
              </Button>
               
            {(status === 'draft' || status === 'calculated') && (
              <Button variant="secondary" onClick={() => recalculateMutation.mutate()} isLoading={recalculateMutation.isPending}>
                {recalculateMutation.isPending ? t('payroll.recalculatingPayRun') : t('payroll.recalculatePayRun')}
              </Button>
            )}
            {(status === 'draft' || status === 'calculated') && (
              <Button onClick={() => approveMutation.mutate()} isLoading={approveMutation.isPending} disabled={!canApprove}>
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                {approveMutation.isPending ? t('payroll.approvingPayRun') : t('payroll.approvePayRun')}
              </Button>
            )}
            {status === 'approved' && (
              <Button onClick={() => postMutation.mutate()} isLoading={postMutation.isPending}>
                <Send className="h-4 w-4" aria-hidden="true" />
                {postMutation.isPending ? t('payroll.postingPayRun') : t('payroll.postPayRun')}
              </Button>
            )}
            {(status === 'approved' || status === 'posted') && (
              <Button size="lg" className="shadow-md" onClick={printRun}>
                <Printer className="h-5 w-5" aria-hidden="true" />{t('payroll.printPayslips')}
              </Button>
            )}
            {status === 'posted' && (
              <>
                {originalJournalId && <Button variant="secondary" onClick={() => setSelectedJournalEntryId(originalJournalId)}>{t('payroll.viewJournalEntry')}</Button>}
                <Button variant="destructive" onClick={() => { setReverseFeedback(null); setConfirmReverse(true); }}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />{t('payroll.reversePayRun')}
                </Button>
              </>
            )}
            {status === 'reversed' && (
              <Button variant="secondary" onClick={showReversalEntry}>{t('payroll.viewReversalEntry')}</Button>
            )}
            </>
          }
        />

        {status === 'draft' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{t('payroll.approveRequiresCalculation')}</p>}
        {recalculateError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{t(recalculateError.key, recalculateError.values)}</p>}
        {approveError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{t(approveError.key, approveError.values)}</p>}
        {postMutation.isError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{postErrorMessage || t('payroll.postFailed')}</p>}
        {postSuccess && (
          <div role="status" className="rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900">
            <p className="font-semibold">{t('payroll.payRunPosted')}</p>
            <p className="mt-1">{t('payroll.postSuccessWithJournal', { number: postSuccess.entryNumber })}</p>
            {postSuccess.entryId && <Button variant="secondary" size="sm" className="mt-3" onClick={() => setSelectedJournalEntryId(postSuccess.entryId)}>{t('payroll.viewJournalEntry')}</Button>}
          </div>
        )}
        {reverseFeedback && <p role={reverseFeedback.kind === 'warning' ? 'alert' : 'status'} className={`rounded-lg p-3 text-sm ${reverseFeedback.kind === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>{reverseFeedback.message}</p>}

        <PayRunSummaryCards payRun={run} currency={currency} locale={i18n.language} />
        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">{t('payroll.employeeBreakdown')}</h2>
            <p className="mt-1 text-sm text-gray-500">{t('payroll.employeeBreakdownDescription')}</p>
          </div>
          <PayRunLinesTable lines={lines} currency={currency} locale={i18n.language} />
        </section>
      </main>

      <section id="pay-run-print-view" ref={printViewRef} hidden aria-label={t('payroll.printablePayslips')}>
        {payslipLines.map((line, index) => {
          const employee = asRow(line.employee);
          const components = asRows(line.components);
          const employerContributions = components.filter(isEmployerContribution);
          const employeeComponents = components.filter((component) => !isEmployerContribution(component));
          const earnings = employeeComponents.filter((component) => component.is_earning === true);
          const deductions = employeeComponents.filter((component) => component.is_earning !== true);
          const name = employeeDisplayName(employee) || text(employee.employee_number, t('payroll.employee'));
          const componentName = (component: Row) => {
            const payComponent = asRow(component.pay_component);
            return text(payComponent.name, text(payComponent.code, t('payroll.unnamedComponent')));
          };
          const payeAmount = numeric(line.paye_amount);
          const pensionAmount = line.pension_employee == null
            ? deductions.filter((component) => /pension/i.test(componentName(component)))
              .reduce((sum, component) => sum + numeric(component.amount), 0)
            : numeric(line.pension_employee);
          const totalDeductions = numeric(line.total_deductions);
          const otherDeductions = Math.max(0, totalDeductions - payeAmount - pensionAmount);
          return (
            <article key={text(line.id, `${text(line.employee_id)}-${index}`)} className="payslip-page">
              <header className="payslip-header">
                <p className="payslip-eyebrow">{t('payroll.payslip')}</p>
                <h1 className="payslip-company">{text(currentBusiness?.business?.name, t('payroll.companyName'))}</h1>
                <p className="payslip-period">{formatPayPeriod(run.period_start, i18n.language)} · {formatDate(run.period_start, i18n.language)} – {formatDate(run.period_end, i18n.language)}</p>
              </header>
              <div className="payslip-employee-grid">
                <div><p className="payslip-detail-label">{t('payroll.employee')}</p><p className="payslip-detail-value">{name}</p></div>
                <div><p className="payslip-detail-label">{t('payroll.employeeNumber')}</p><p className="payslip-detail-value">{text(employee.employee_number, '—')}</p></div>
                <div><p className="payslip-detail-label">{t('payroll.payDate')}</p><p className="payslip-detail-value">{formatDate(run.pay_date, i18n.language)}</p></div>
                <div><p className="payslip-detail-label">{t('payroll.daysWorked')}</p><p className="payslip-detail-value">{numeric(line.days_worked)}</p></div>
              </div>
              <div className="payslip-components">
                <PayslipComponents title={t('payroll.earnings')} items={earnings} nameFor={componentName} currency={currency} locale={i18n.language} noItems={t('payroll.noComponentDetails')} />
                <PayslipComponents title={t('payroll.deductions')} items={deductions} nameFor={componentName} currency={currency} locale={i18n.language} noItems={t('payroll.noComponentDetails')} />
                {employerContributions.length > 0 && (
                  <PayslipComponents
                    className="payslip-employer-contributions"
                    title={t('payroll.employerContributions')}
                    items={employerContributions}
                    nameFor={componentName}
                    currency={currency}
                    locale={i18n.language}
                    noItems={t('payroll.noComponentDetails')}
                  />
                )}
              </div>
              <dl className="payslip-totals">
                <div className="payslip-total-row payslip-gross-pay"><dt>{t('payroll.grossPay')}</dt><dd>{formatPayRunMoney(line.gross_pay, currency, i18n.language)}</dd></div>
                <div className="payslip-total-row"><dt>{t('payroll.payeAmount')}</dt><dd>{formatPayRunMoney(payeAmount, currency, i18n.language)}</dd></div>
                <div className="payslip-total-row"><dt>{t('payroll.pensionEmployee')}</dt><dd>{formatPayRunMoney(pensionAmount, currency, i18n.language)}</dd></div>
                <div className="payslip-total-row"><dt>{t('payroll.otherDeductions')}</dt><dd>{formatPayRunMoney(otherDeductions, currency, i18n.language)}</dd></div>
                <div className="payslip-total-row"><dt>{t('payroll.totalDeductions')}</dt><dd>{formatPayRunMoney(totalDeductions, currency, i18n.language)}</dd></div>
                <div className="payslip-total-row payslip-net-pay"><dt>{t('payroll.netPay')}</dt><dd>{formatPayRunMoney(line.net_pay, currency, i18n.language)}</dd></div>
              </dl>
              <p className="payslip-footer">{t('payroll.payslipFooter')}</p>
            </article>
          );
        })}
      </section>

      {confirmReverse && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/50 p-4" role="presentation">
          <section ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="reverse-title" tabIndex={-1} className="w-full max-w-lg rounded-xl border border-gray-200 bg-white p-6 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <h2 id="reverse-title" className="text-lg font-semibold text-gray-900 dark:text-slate-100">{t('payroll.reverseConfirmationTitle')}</h2>
            <p className="mt-2 text-sm leading-6 text-gray-600 dark:text-slate-300">{t('payroll.reverseConfirmationDescription')}</p>
            <div className="mt-6 flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setConfirmReverse(false)}>{t('payroll.cancel')}</Button>
              <Button variant="destructive" onClick={() => reverseMutation.mutate()} isLoading={reverseMutation.isPending}>{t('payroll.confirmReverse')}</Button>
            </div>
          </section>
        </div>
      )}

      {selectedJournalEntryId && <PayRunJournalEntryModal entryId={selectedJournalEntryId} onClose={() => setSelectedJournalEntryId(null)} />}
    </>
  );
}

function PayslipComponents({
  title,
  items,
  nameFor,
  currency,
  locale,
  noItems,
  className = 'payslip-component-section',
}: {
  title: string;
  items: Row[];
  nameFor: (component: Row) => string;
  currency: string;
  locale: string;
  noItems: string;
  className?: string;
}) {
  return (
    <section className={className}>
      <h2 className="payslip-section-heading">{title}</h2>
      {items.length ? (
        <ul className="payslip-component-list">
          {items.map((item, index) => (
            <li key={text(item.id, `${title}-${index}`)} className="payslip-component-row">
              <span>{nameFor(item)}</span>
              <span className="payslip-component-amount">{formatPayRunMoney(item.amount, currency, locale)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="payslip-component-empty">{noItems}</p>}
    </section>
  );
}
