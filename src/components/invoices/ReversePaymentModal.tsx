import { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { AlertTriangle, Loader2, RotateCcw, X } from 'lucide-react';
import {
  getPaymentReversalEligibility,
  reverseInvoicePayment,
  PaymentReversalNotPermittedError,
  PaymentReversalUnavailableError,
  type PaymentReversalEligibility,
  type PaymentReversalReasonCategory,
  type ReverseInvoicePaymentResult,
} from '@/services/invoicePaymentReversalService';
import { newSaveClientKey } from '@/services/quickSaveService';

/**
 * ReversePaymentModal — the dialog behind the invoice's Reverse payment control.
 *
 * Same shape as VoidInvoiceModal on purpose: the client decides only whether
 * the control is offered, the server decides whether the reversal is allowed.
 * On open the dialog asks `invoice_payment_reversal_eligibility` and renders the
 * server's refusal verbatim, because the rule set — POS, exactly one active
 * payment, a provable settlement journal, bank reconciliation, the open period —
 * lives in SQL and a second copy here would eventually disagree with it.
 *
 * This is also step one of the guided correction for a paid invoice: the user
 * reverses the payment here, and the void control becomes available afterwards.
 * The footer says so rather than leaving them to discover it.
 */

const REASONS: { value: PaymentReversalReasonCategory; label: string; hint: string }[] = [
  {
    value: 'bank_error',
    label: 'Payment never cleared',
    hint: 'The bank statement does not show this payment.',
  },
  {
    value: 'duplicate_payment',
    label: 'Duplicate payment',
    hint: 'The customer paid twice and the extra one was recorded here.',
  },
  {
    value: 'wrong_amount',
    label: 'Wrong amount or date',
    hint: 'Recorded against the wrong invoice, amount or date.',
  },
  {
    value: 'other',
    label: 'Other',
    hint: 'Describe it below.',
  },
];

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function ReversePaymentModal({
  open,
  invoiceId,
  invoiceNumber,
  onClose,
  onReversed,
  onRequestVoid,
}: {
  open: boolean;
  invoiceId: string;
  invoiceNumber: string;
  onClose: () => void;
  onReversed: (result: ReverseInvoicePaymentResult) => void;
  /** Called when the user takes the guided next step: void the invoice. */
  onRequestVoid?: () => void;
}) {
  const [eligibility, setEligibility] = useState<PaymentReversalEligibility | null>(null);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<PaymentReversalReasonCategory>('bank_error');
  const [reasonText, setReasonText] = useState('');
  const [commandDate, setCommandDate] = useState(today());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<ReverseInvoicePaymentResult | null>(null);
  const dialogRef = useDialogFocus(open, onClose);

  // One key per intent, minted on the first submit and kept in a ref, so a
  // timed-out call that the user retries returns the first result instead of
  // reversing twice. Minting in a ref rather than during render keeps the
  // render pure.
  const clientKey = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getPaymentReversalEligibility(invoiceId)
      .then((result) => {
        if (!cancelled) setEligibility(result);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, invoiceId]);

  if (!open) return null;

  const blocked = eligibility !== null && !eligibility.eligible;
  const canSubmit = !loading && !submitting && !blocked && !done && !error
    && reasonText.trim().length > 0 && commandDate.length === 10;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError('');
    try {
      clientKey.current = clientKey.current ?? newSaveClientKey();
      const result = await reverseInvoicePayment({
        invoiceId,
        reasonCategory: category,
        reasonText: reasonText.trim(),
        commandDate,
        clientKey: clientKey.current,
      });
      setDone(result);
      onReversed(result);
    } catch (err) {
      // A refusal is not a bug: show the server's own wording and leave the
      // dialog open so the user can change the date or the reason.
      if (err instanceof PaymentReversalNotPermittedError
        || err instanceof PaymentReversalUnavailableError) {
        setError(err.message);
      } else {
        setError((err as Error).message || String(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reverse-payment-title"
        tabIndex={-1}
        className="max-h-[min(92dvh,60rem)] w-full max-w-lg overflow-y-auto rounded-xl border border-gray-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-4 py-4 dark:border-slate-700 sm:px-5">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
              <RotateCcw className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 id="reverse-payment-title" className="text-sm font-black text-gray-900">
                Reverse payment on {invoiceNumber}
              </h2>
              <p className="text-[11px] text-gray-500">
                A reversing journal is posted. The payment stays on record, marked reversed.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close"
            className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-4 py-4 sm:px-5">
          {loading && (
            <p className="flex items-center gap-2 text-xs text-gray-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Checking whether this payment can be reversed…
            </p>
          )}

          {blocked && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div className="text-xs text-amber-900">
                <p className="font-bold">This payment cannot be reversed.</p>
                <p className="mt-0.5">{eligibility?.reason || 'No reason was given.'}</p>
                {eligibility?.code && (
                  <p className="mt-1 font-mono text-[10px] text-amber-700">{eligibility.code}</p>
                )}
              </div>
            </div>
          )}

          {eligibility?.eligible && !done && (
            <p className="rounded-xl bg-gray-50 px-3 py-2 text-xs text-gray-600">
              {new Intl.NumberFormat(undefined, { minimumFractionDigits: 2 })
                .format(Math.max(eligibility.amountPaidAfter, 0))}{' '}
              would still be paid after the reversal
              {eligibility.statusAfter ? `, and the invoice would return to ${eligibility.statusAfter}` : ''}.
            </p>
          )}

          {done && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              <p className="font-bold">
                {done.alreadyProcessed ? 'This payment was already reversed.' : 'Payment reversed.'}
              </p>
              <p className="mt-0.5">
                {done.alreadyProcessed
                  ? 'Nothing was posted twice.'
                  : `Reversing journal posted. The invoice is now ${done.statusAfter || 'unpaid'}.`}{' '}
                {onRequestVoid
                  ? 'You can void the invoice now if it should never have existed.'
                  : ''}
              </p>
            </div>
          )}

          <fieldset disabled={submitting || blocked || !!done}>
            <legend className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500">
              Reason
            </legend>
            <div className="space-y-1.5">
              {REASONS.map((reason) => (
                <label
                  key={reason.value}
                  className="flex cursor-pointer items-start gap-2 rounded-xl border border-gray-200 px-3 py-2 hover:bg-gray-50"
                >
                  <input
                    type="radio"
                    name="reverse-payment-reason"
                    value={reason.value}
                    checked={category === reason.value}
                    onChange={() => setCategory(reason.value)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block text-xs font-semibold text-gray-900">{reason.label}</span>
                    <span className="block text-[11px] text-gray-500">{reason.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div>
            <label
              htmlFor="reverse-payment-notes"
              className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-gray-500"
            >
              Notes
            </label>
            <textarea
              id="reverse-payment-notes"
              value={reasonText}
              onChange={(event) => setReasonText(event.target.value)}
              disabled={submitting || blocked || !!done}
              rows={3}
              placeholder="Why is this payment being reversed?"
              className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs text-gray-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50"
            />
          </div>

          <div>
            <label
              htmlFor="reverse-payment-date"
              className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-gray-500"
            >
              Posting date
            </label>
            <input
              id="reverse-payment-date"
              type="date"
              value={commandDate}
              onChange={(event) => setCommandDate(event.target.value)}
              disabled={submitting || blocked || !!done}
              className="rounded-xl border border-gray-200 px-3 py-2 text-xs text-gray-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50"
            />
            <p className="mt-1 text-[11px] text-gray-500">
              The reversal posts on this date and must fall in an open accounting period.
            </p>
          </div>

          {error && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-gray-200 bg-gray-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-xl px-3 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-100 disabled:opacity-50"
          >
            {done ? 'Close' : 'Cancel'}
          </button>
          {done && onRequestVoid ? (
            <button
              type="button"
              onClick={() => {
                onRequestVoid();
              }}
              className="flex items-center gap-2 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-700"
            >
              Void invoice next
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={!canSubmit}
              className="flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
              {submitting ? 'Reversing…' : 'Reverse payment'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
