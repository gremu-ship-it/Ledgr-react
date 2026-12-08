import { supabase } from '@/lib/supabase';
import { newSaveClientKey } from '@/services/quickSaveService';

/**
 * invoiceVoidService — the ONLY client path for voiding a non-POS invoice.
 *
 * Mirrors the discipline of posCorrectionRpc: the browser never writes a
 * financial row. It calls `invoice_void_eligibility` to render the button's
 * state and `void_invoice` to act, and both take every decision server-side —
 * membership and branch scope, document state, open period, VAT return, and
 * whether a stock/COGS reversal is even possible. There is no client fallback:
 * a backend that does not have these functions fails closed, because the
 * alternative is a raw-DML void that bypasses the post-check guard.
 *
 * The client key is generated once per attempt and reused across retries of
 * that attempt, which is what makes the command idempotent rather than merely
 * protected by a unique constraint.
 */

export class InvoiceVoidUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(
      'This workspace needs the invoice-void database update before invoices can be voided. Ask the system administrator to apply the latest migrations.',
      { cause },
    );
    this.name = 'InvoiceVoidUnavailableError';
  }
}

/** The caller is authenticated but not permitted to void this invoice. */
export class InvoiceVoidNotPermittedError extends Error {
  readonly code: string;

  constructor(message: string, code = '') {
    super(message);
    this.name = 'InvoiceVoidNotPermittedError';
    this.code = code;
  }
}

export type VoidReasonCategory =
  | 'entered_in_error'
  | 'cancelled_and_refunded'
  | 'other';

export type InvoiceVoidEligibility = {
  eligible: boolean;
  /** Machine-readable refusal; empty when eligible. */
  code: string;
  /** Human text for the refusal, already safe to show. */
  reason: string;
  /** Units the command would return to stock; 0 when nothing restocks. */
  stockToReturn: number;
};

export type VoidInvoiceResult = {
  /** True when the command returned the result of a previous identical call. */
  alreadyProcessed: boolean;
  saleMirrorEntryId: string | null;
  receiptMirrorEntryId: string | null;
  cogsMirrorEntryId: string | null;
  stockReturned: number;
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
export async function getInvoiceVoidEligibility(
  invoiceId: string,
): Promise<InvoiceVoidEligibility> {
  const { data, error } = await rpcClient.rpc('invoice_void_eligibility', {
    p_invoice_id: invoiceId,
  });
  if (isMissingFunction(error)) throw new InvoiceVoidUnavailableError(error);
  if (error) throw new Error(error.message);

  // Column names follow the function's RETURNS TABLE exactly: refusal_message,
  // not refusal_reason; stock_to_return, not a boolean "restocks".
  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        eligible?: boolean;
        refusal_code?: string | null;
        refusal_message?: string | null;
        stock_to_return?: number | string | null;
      }
    | null;

  return {
    eligible: !!row?.eligible,
    code: row?.refusal_code ?? '',
    reason: row?.refusal_message ?? '',
    stockToReturn: Number(row?.stock_to_return ?? 0),
  };
}

export async function voidInvoice(options: {
  invoiceId: string;
  reasonCategory: VoidReasonCategory;
  reasonText: string;
  commandDate: string;
  /** Reuse across retries of one attempt; a fresh key per user intent. */
  clientKey?: string;
}): Promise<VoidInvoiceResult> {
  // Argument order is positional in the function signature:
  //   void_invoice(p_invoice_id, p_client_key, p_reason_category, p_reason_text, p_command_date)
  const { data, error } = await rpcClient.rpc('void_invoice', {
    p_invoice_id: options.invoiceId,
    p_client_key: options.clientKey ?? newSaveClientKey(),
    p_reason_category: options.reasonCategory,
    p_reason_text: options.reasonText,
    p_command_date: options.commandDate,
  });

  if (isMissingFunction(error)) throw new InvoiceVoidUnavailableError(error);
  if (error) {
    // The command raises SQLSTATE 42501 for authority refusals and 22023 for
    // document/period/return state. Both carry the server's own wording, which
    // is written to be shown; surface it rather than paraphrasing it here.
    const code = error.code ?? '';
    if (code === '42501' || code === '22023' || code === '23514') {
      throw new InvoiceVoidNotPermittedError(error.message, code);
    }
    throw new Error(error.message);
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        already_processed?: boolean;
        sale_mirror_entry_id?: string | null;
        receipt_mirror_entry_id?: string | null;
        cogs_mirror_entry_id?: string | null;
        stock_returned?: number | string | null;
        audit_log_id?: number | string | null;
      }
    | null;

  if (!row) throw new InvoiceVoidUnavailableError(new Error('void_invoice returned no row'));

  return {
    alreadyProcessed: !!row.already_processed,
    saleMirrorEntryId: row.sale_mirror_entry_id ?? null,
    receiptMirrorEntryId: row.receipt_mirror_entry_id ?? null,
    cogsMirrorEntryId: row.cogs_mirror_entry_id ?? null,
    stockReturned: Number(row.stock_returned ?? 0),
    auditLogId: row.audit_log_id === null || row.audit_log_id === undefined
      ? null
      : Number(row.audit_log_id),
  };
}
