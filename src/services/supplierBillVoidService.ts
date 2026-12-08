import { supabase } from '@/lib/supabase';
import { newSaveClientKey } from '@/services/quickSaveService';

/**
 * supplierBillVoidService — the ONLY client path for voiding a supplier bill.
 *
 * Same discipline as invoiceVoidService: the browser never writes a financial
 * row. It calls `supplier_bill_void_eligibility` to decide what the button may
 * offer and `void_supplier_bill` to act, and both take every decision
 * server-side — membership and branch scope, document state, open period, VAT
 * return, and whether the purchased stock is still there to give back. There is
 * no client fallback: a backend without these functions fails closed, because
 * the alternative is a raw-DML void that bypasses the post-check guard.
 *
 * The client key is generated once per attempt and reused across retries of
 * that attempt, which is what makes the command idempotent rather than merely
 * protected by a unique constraint.
 */

export class SupplierBillVoidUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(
      'This workspace needs the supplier-bill void update before bills can be voided. Ask the system administrator to apply the latest migrations.',
      { cause },
    );
    this.name = 'SupplierBillVoidUnavailableError';
  }
}

/** The caller is authenticated but not permitted to void this bill. */
export class SupplierBillVoidNotPermittedError extends Error {
  readonly code: string;

  constructor(message: string, code = '') {
    super(message);
    this.name = 'SupplierBillVoidNotPermittedError';
    this.code = code;
  }
}

export type VoidReasonCategory =
  | 'entered_in_error'
  | 'cancelled_and_refunded'
  | 'other';

export type SupplierBillVoidEligibility = {
  eligible: boolean;
  /** Machine-readable refusal; empty when eligible. */
  code: string;
  /** Human text for the refusal, already safe to show. */
  reason: string;
  /** Units the command would take back out of stock; 0 when nothing restocks. */
  stockToReverse: number;
};

export type VoidSupplierBillResult = {
  /** True when the command returned the result of a previous identical call. */
  alreadyProcessed: boolean;
  purchaseMirrorEntryId: string | null;
  paymentMirrorEntryId: string | null;
  stockReversed: number;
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
export async function getSupplierBillVoidEligibility(
  expenseId: string,
): Promise<SupplierBillVoidEligibility> {
  const { data, error } = await rpcClient.rpc('supplier_bill_void_eligibility', {
    p_expense_id: expenseId,
  });
  if (isMissingFunction(error)) throw new SupplierBillVoidUnavailableError(error);
  if (error) throw new Error(error.message);

  // Column names follow the function's RETURNS TABLE exactly.
  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        eligible?: boolean;
        refusal_code?: string | null;
        refusal_message?: string | null;
        stock_to_reverse?: number | string | null;
      }
    | null;

  return {
    eligible: !!row?.eligible,
    code: row?.refusal_code ?? '',
    reason: row?.refusal_message ?? '',
    stockToReverse: Number(row?.stock_to_reverse ?? 0),
  };
}

export async function voidSupplierBill(options: {
  expenseId: string;
  reasonCategory: VoidReasonCategory;
  reasonText: string;
  commandDate: string;
  /** Reuse across retries of one attempt; a fresh key per user intent. */
  clientKey?: string;
}): Promise<VoidSupplierBillResult> {
  //   void_supplier_bill(p_expense_id, p_client_key, p_reason_category, p_reason_text, p_command_date)
  const { data, error } = await rpcClient.rpc('void_supplier_bill', {
    p_expense_id: options.expenseId,
    p_client_key: options.clientKey ?? newSaveClientKey(),
    p_reason_category: options.reasonCategory,
    p_reason_text: options.reasonText,
    p_command_date: options.commandDate,
  });

  if (isMissingFunction(error)) throw new SupplierBillVoidUnavailableError(error);
  if (error) {
    // The command raises 42501 for authority refusals and 22023 for
    // document/period state. Both carry the server's own wording, which is
    // written to be shown; surface it rather than paraphrasing it here.
    const code = error.code ?? '';
    if (code === '42501' || code === '22023' || code === '23514') {
      throw new SupplierBillVoidNotPermittedError(error.message, code);
    }
    throw new Error(error.message);
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        already_processed?: boolean;
        purchase_mirror_entry_id?: string | null;
        payment_mirror_entry_id?: string | null;
        stock_reversed?: number | string | null;
        audit_log_id?: number | string | null;
      }
    | null;

  if (!row) throw new SupplierBillVoidUnavailableError(new Error('void_supplier_bill returned no row'));

  return {
    alreadyProcessed: !!row.already_processed,
    purchaseMirrorEntryId: row.purchase_mirror_entry_id ?? null,
    paymentMirrorEntryId: row.payment_mirror_entry_id ?? null,
    stockReversed: Number(row.stock_reversed ?? 0),
    auditLogId: row.audit_log_id === null || row.audit_log_id === undefined
      ? null
      : Number(row.audit_log_id),
  };
}
