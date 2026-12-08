import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Ban, Loader2, X } from 'lucide-react';
import {
  getSupplierBillVoidEligibility,
  voidSupplierBill,
  SupplierBillVoidNotPermittedError,
  SupplierBillVoidUnavailableError,
  type SupplierBillVoidEligibility,
  type VoidReasonCategory,
  type VoidSupplierBillResult,
} from '@/services/supplierBillVoidService';
import { newSaveClientKey } from '@/services/quickSaveService';

/**
 * VoidSupplierBillModal — the bill list's dialog, and the one place the client
 * decides anything, which is only "should this be enabled?".
 *
 * Eligibility is asked of the server on open. The dialog renders the server's
 * refusal verbatim rather than guessing why a bill cannot be voided: the rules
 * live in supplier_bill_void_eligibility, and a second copy here would
 * eventually disagree with it. That matters more for bills than for invoices,
 * because the refusal often means "the stock you bought has since been sold",
 * and guessing at that would be worse than saying nothing.
 */

const REASONS: { value: VoidReasonCategory; label: string; hint: string }[] = [
  {
    value: 'entered_in_error',
    label: 'Entered in error',
    hint: 'The bill should never have existed.',
  },
  {
    value: 'cancelled_and_refunded',
    label: 'Cancelled and refunded',
    hint: 'The supplier cancelled and has refunded outside this system.',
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

export function VoidSupplierBillModal({
  open,
  expenseId,
  expenseNumber,
  expenseType = 'bill',
  onClose,
  onVoided,
}: {
  open: boolean;
  expenseId: string;
  expenseNumber: string;
  /** 'bill' or 'receipt'; only chooses the wording, never the rules. */
  expenseType?: string;
  onClose: () => void;
  onVoided: (result: VoidSupplierBillResult) => void;
}) {
  // A Quick Expense receipt is not a bill, and calling it one in the dialog that
  // asks whether to reverse it is the kind of small wrongness that erodes trust
  // in the money screens.
  const noun = expenseType === 'receipt' ? 'receipt' : 'bill';
  const [eligibility, setEligibility] = useState<SupplierBillVoidEligibility | null>(null);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<VoidReasonCategory>('entered_in_error');
  const [reasonText, setReasonText] = useState('');
  const [commandDate, setCommandDate] = useState(today());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // One key per intent, minted on the first submit and kept in a ref, so a
  // retry after a timeout is the same command rather than a second void.
  const clientKey = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getSupplierBillVoidEligibility(expenseId)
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
  }, [open, expenseId]);

  if (!open) return null;

  const blocked = eligibility !== null && !eligibility.eligible;
  const canSubmit = !loading && !submitting && !blocked && !error
    && reasonText.trim().length > 0 && commandDate.length === 10;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError('');
    try {
      clientKey.current = clientKey.current ?? newSaveClientKey();
      const result = await voidSupplierBill({
        expenseId,
        reasonCategory: category,
        reasonText: reasonText.trim(),
        commandDate,
        clientKey: clientKey.current,
      });
      onVoided(result);
    } catch (err) {
      // A refusal is not a bug: show the server's own wording and leave the
      // dialog open so the user can change the date or reason.
      if (err instanceof SupplierBillVoidNotPermittedError
        || err instanceof SupplierBillVoidUnavailableError) {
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
        role="dialog"
        aria-modal="true"
        aria-labelledby="void-bill-title"
        className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-xl"
      >
        <div className="flex items-start justify-between border-b border-gray-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-50 text-red-600">
              <Ban className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 id="void-bill-title" className="text-sm font-black text-gray-900">
                Void {noun} {expenseNumber}
              </h2>
              <p className="text-[11px] text-gray-500">
                This cannot be undone. The {noun} stays on record, marked void.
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

        <div className="space-y-4 px-5 py-4">
          {loading && (
            <p className="flex items-center gap-2 text-xs text-gray-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Checking whether this {noun} can be voided…
            </p>
          )}

          {blocked && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div className="text-xs text-amber-900">
                <p className="font-bold">This {noun} cannot be voided.</p>
                <p className="mt-0.5">{eligibility?.reason || 'No reason was given.'}</p>
                {eligibility?.code && (
                  <p className="mt-1 font-mono text-[10px] text-amber-700">{eligibility.code}</p>
                )}
              </div>
            </div>
          )}

          {eligibility?.eligible && eligibility.stockToReverse > 0 && (
            <p className="rounded-xl bg-gray-50 px-3 py-2 text-xs text-gray-600">
              {eligibility.stockToReverse} unit{eligibility.stockToReverse === 1 ? '' : 's'} will
              be taken back out of stock at the location and cost recorded on this {noun}.
            </p>
          )}

          <fieldset disabled={submitting || blocked}>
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
                    name="void-bill-reason"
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
              htmlFor="void-bill-reason-text"
              className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-gray-500"
            >
              Notes
            </label>
            <textarea
              id="void-bill-reason-text"
              value={reasonText}
              onChange={(event) => setReasonText(event.target.value)}
              disabled={submitting || blocked}
              rows={3}
              placeholder={`Why is this ${noun} being voided?`}
              className="w-full rounded-xl border border-gray-200 px-3 py-2 text-xs text-gray-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50"
            />
          </div>

          <div>
            <label
              htmlFor="void-bill-command-date"
              className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-gray-500"
            >
              Posting date
            </label>
            <input
              id="void-bill-command-date"
              type="date"
              value={commandDate}
              onChange={(event) => setCommandDate(event.target.value)}
              disabled={submitting || blocked}
              className="rounded-xl border border-gray-200 px-3 py-2 text-xs text-gray-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50"
            />
            <p className="mt-1 text-[11px] text-gray-500">
              The reversal posts on this date and must fall in an open accounting period.
              The period this {noun} was recorded in must also still be open.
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
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            className="flex items-center gap-2 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Ban className="h-3.5 w-3.5" />}
            {submitting ? 'Voiding…' : `Void ${noun}`}
          </button>
        </div>
      </div>
    </div>
  );
}
