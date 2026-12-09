import { supabase } from '@/lib/supabase';
import { newSaveClientKey } from '@/services/quickSaveService';

/**
 * invoicePaymentReversalService — the ONLY client path for reversing a payment.
 *
 * Same discipline as invoiceVoidService: the browser never writes a financial
 * row. It calls `invoice_payment_reversal_eligibility` to render the button's
 * state and `reverse_invoice_payment` to act, and both take every decision
 * server-side — membership and branch scope, POS, document state, whether there
 * is exactly one active payment with a provable settlement journal, bank
 * reconciliation, and the open period. There is no client fallback: a backend
 * without these functions fails closed, because the alternative is raw DML
 * against the #402 reversal-link columns, which the guard triggers refuse.
 *
 * The client key is generated once per attempt and reused across retries of that
 * attempt, which is what makes the command idempotent rather than merely
 * protected by a unique constraint.
 */

export class PaymentReversalUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(
      'This workspace needs the payment-reversal database update before payments can be reversed. Ask the system administrator to apply the latest migrations.',
      { cause },
    );
    this.name = 'PaymentReversalUnavailableError';
  }
}

/** The caller is authenticated but not permitted to reverse this payment. */
export class PaymentReversalNotPermittedError extends Error {
  readonly code: string;

  constructor(message: string, code = '') {
    super(message);
    this.name = 'PaymentReversalNotPermittedError';
    this.code = code;
  }
}

export type PaymentReversalReasonCategory =
  | 'bank_error'
  | 'duplicate_payment'
  | 'wrong_amount'
  | 'other';

export type PaymentReversalEligibility = {
  eligible: boolean;
  /** Machine-readable refusal; empty when eligible. */
  code: string;
  /** Human text for the refusal, already safe to show. */
  reason: string;
  /** The payment that would be reversed; null when none qualifies. */
  paymentId: string | null;
  /** What the invoice would owe after the reversal. */
  amountPaidAfter: number;
  /** The status the invoice would take. */
  statusAfter: string;
};

export type ReverseInvoicePaymentResult = {
  alreadyProcessed: boolean;
  invoicePaymentId: string;
  reversalJournalEntryId: string | null;
  amountReversed: number;
  amountPaidAfter: number;
  statusAfter: string;
  auditLogId: number | null;
};

type RpcClient = {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
};

const rpcClient = supabase as unknown as RpcClient;

/**
 * A missing function (PostgREST PGRST202) means this backend predates the
 * migration. Anything else is a real error and must not be swallowed.
 */
function isMissingFunction(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202') return true;
  return /could not find the function|schema cache/i.test(error.message ?? '');
}

/** Reads the server's own answer. Never infers eligibility on the client. */
export async function getPaymentReversalEligibility(
  invoiceId: string,
): Promise<PaymentReversalEligibility> {
  const { data, error } = await rpcClient.rpc('invoice_payment_reversal_eligibility', {
    p_invoice_id: invoiceId,
  });
  if (isMissingFunction(error)) throw new PaymentReversalUnavailableError(error);
  if (error) throw new Error(error.message);

  // Column names follow the function's RETURNS TABLE exactly.
  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        eligible?: boolean;
        refusal_code?: string | null;
        refusal_message?: string | null;
        invoice_payment_id?: string | null;
        amount_paid_after?: number | string | null;
        status_after?: string | null;
      }
    | null;

  return {
    eligible: !!row?.eligible,
    code: row?.refusal_code ?? '',
    reason: row?.refusal_message ?? '',
    paymentId: row?.invoice_payment_id ?? null,
    amountPaidAfter: Number(row?.amount_paid_after ?? 0),
    statusAfter: row?.status_after ?? '',
  };
}

export async function reverseInvoicePayment(options: {
  invoiceId: string;
  reasonCategory: PaymentReversalReasonCategory;
  reasonText: string;
  commandDate: string;
  /** Reuse across retries of one attempt; a fresh key per user intent. */
  clientKey?: string;
}): Promise<ReverseInvoicePaymentResult> {
  // Signature: reverse_invoice_payment(p_invoice_id, p_client_key,
  //   p_reason_category, p_reason_text, p_command_date)
  const { data, error } = await rpcClient.rpc('reverse_invoice_payment', {
    p_invoice_id: options.invoiceId,
    p_client_key: options.clientKey ?? newSaveClientKey(),
    p_reason_category: options.reasonCategory,
    p_reason_text: options.reasonText,
    p_command_date: options.commandDate,
  });

  if (isMissingFunction(error)) throw new PaymentReversalUnavailableError(error);
  if (error) {
    // Refusals are raised as `reverse_invoice_payment:<code>` with 42501 for
    // authority, P0002 for an invisible payment, 22023 for state, P0001 for
    // everything else. The message is the server's own wording, written to be
    // shown, so surface it rather than paraphrasing it here. Matching on the
    // prefix rather than the SQLSTATE keeps the classification exact: P0001 is
    // also what an unrelated plpgsql error would raise.
    const message = error.message ?? '';
    const refusal = /^reverse_invoice_payment:([a-z_]+)/.exec(message);
    if (refusal) {
      throw new PaymentReversalNotPermittedError(message, refusal[1]);
    }
    throw new Error(message);
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        already_processed?: boolean;
        invoice_payment_id?: string;
        reversal_journal_entry_id?: string | null;
        amount_reversed?: number | string | null;
        amount_paid_after?: number | string | null;
        status_after?: string | null;
        audit_log_id?: number | string | null;
      }
    | null;

  if (!row) throw new PaymentReversalUnavailableError(new Error('reverse_invoice_payment returned no row'));

  return {
    alreadyProcessed: !!row.already_processed,
    invoicePaymentId: row.invoice_payment_id ?? '',
    reversalJournalEntryId: row.reversal_journal_entry_id ?? null,
    amountReversed: Number(row.amount_reversed ?? 0),
    amountPaidAfter: Number(row.amount_paid_after ?? 0),
    statusAfter: row.status_after ?? '',
    auditLogId:
      row.audit_log_id === null || row.audit_log_id === undefined
        ? null
        : Number(row.audit_log_id),
  };
}
