/**
 * One place where a failed manual audit write is handled.
 *
 * The policy, and why it is not "throw":
 *
 *   An audit entry is a record OF an action, not the action. By the time this
 *   runs, the sale has been posted, the journal reversed, the period closed. The
 *   money has moved. Losing the audit row is a compliance defect; undoing a
 *   completed financial action because its log line failed is a worse one, and
 *   it is not recoverable by the cashier standing at a till.
 *
 * So a failure here:
 *   1. is reported to error tracking (log.error reaches Sentry),
 *   2. is shown to the user as a visible warning that names the gap,
 *   3. never throws, so the caller's return value is unaffected.
 *
 * WHY THIS EXISTS AS A HELPER
 *
 * Before this, five call sites handled a failure five different ways: three
 * swallowed it, one logged it, and the POS sale path never inspected `error` at
 * all — the RPC resolved successfully, so a real 42804 was invisible. Audit
 * writes had been failing on production while the screen reported success, and
 * nothing anywhere said so. A single implementation is the only way that stays
 * true when a sixth call site is added.
 */
import { createLogger } from '@/lib/logger';
import { pushWarning } from '@/lib/notifications';

const log = createLogger('AuditTrail');

type RpcError = { message?: string; code?: string } | null;

export interface AuditWriteOutcome {
  /** True when the row was written; false when it was not. Callers may report it. */
  written: boolean;
  /** The RPC error, when there was one, for callers that want to assert on it. */
  error: RpcError;
}

let failureCallback: ((detail: { action: string; message: string }) => void) | null = null;

/**
 * Test seam: the notification store is a zustand singleton that tests cannot
 * mount, so a suite can observe audit warnings here instead of mocking the UI.
 * Not used in the application.
 */
export function onAuditWriteFailure(callback: typeof failureCallback): void {
  failureCallback = callback;
}

const ACTIONS: Record<string, string> = {
  pos_sale: 'POS sale',
  pos_refund: 'POS refund',
  pos_void: 'POS void',
  journal_entry_reversed: 'journal reversal',
  period_locked: 'period close',
  period_unlocked: 'period reopen',
};

/**
 * Record that an audit write failed, in words a shopkeeper can act on.
 *
 * `reference` is a short quotable code so the failure can be matched to a
 * tracker event without exposing the underlying message, which may carry column
 * names or row content.
 */
export function reportAuditWriteFailure(
  eventType: string,
  businessId: string | null | undefined,
  error: RpcError,
): void {
  const action = ACTIONS[eventType] ?? eventType;
  const reference = `AUD-${eventType.toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 24)}`;

  // Every failed audit write carries the event type in `title`, so the same
  // shape reaches tracking whether the failure came from POS, the journal or a
  // period command.
  log.error(`audit write failed: ${action} not recorded`, {
    eventType,
    businessId: businessId ?? null,
    reference,
    code: error?.code ?? null,
    rpcMessage: error?.message ?? null,
  });

  pushWarning(
    `${action} was recorded without an audit entry`,
    `The ${action} completed, but the audit trail entry for it could not be written. `
      + `Reference ${reference}. Please report this to your administrator.`,
    { businessId: businessId ?? null },
  );

  failureCallback?.({ action, message: `${reference}: ${error?.message ?? 'no message'}` });
}

/**
 * Inspect the result of a Loggr audit RPC and report any failure.
 *
 * Takes the `{ error }` shape supabase-js returns rather than the response, so
 * a call site cannot accidentally pass the data.
 */
export function checkAuditWrite(
  result: { error?: RpcError } | null | undefined,
  eventType: string,
  businessId: string | null | undefined,
): AuditWriteOutcome {
  const error = result?.error ?? null;
  if (error) {
    reportAuditWriteFailure(eventType, businessId, error);
    return { written: false, error };
  }
  return { written: true, error: null };
}
