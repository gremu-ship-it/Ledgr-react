import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The reversal service's contract, pinned where it would be dangerous to get
 * wrong in the browser:
 *
 *   * eligibility is read from invoice_payment_reversal_eligibility, never
 *     inferred from the invoice row;
 *   * the RPC argument names match the SQL signature, because PostgREST binds
 *     them by name and a typo is a PGRST202 that looks like a missing migration;
 *   * a missing function fails closed instead of falling back to a raw write of
 *     the #402 reversal-link columns;
 *   * the SQLSTATE mapping is exact — a refusal is only reported as a refusal
 *     when the server said `reverse_invoice_payment:<code>`, so an unrelated
 *     plpgsql error (also P0001) is not disguised as a policy decision.
 */

const rpc = vi.hoisted(() => vi.fn());
const newSaveClientKey = vi.hoisted(() => vi.fn(() => 'generated-key'));

vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('@/services/quickSaveService', () => ({ newSaveClientKey }));

import {
  getPaymentReversalEligibility,
  reverseInvoicePayment,
  PaymentReversalNotPermittedError,
  PaymentReversalUnavailableError,
} from '../invoicePaymentReversalService';

beforeEach(() => {
  rpc.mockReset();
  newSaveClientKey.mockClear();
});

describe('getPaymentReversalEligibility', () => {
  it('sends only the invoice id and reads the server’s own column names', async () => {
    rpc.mockResolvedValue({
      data: [{
        eligible: false,
        refusal_code: 'reverse_invoice_payment:bank_reconciled',
        refusal_message: 'This payment appears on a reconciled bank statement.',
        invoice_payment_id: null,
        amount_paid_after: 45,
        status_after: 'paid',
      }],
      error: null,
    });

    const result = await getPaymentReversalEligibility('inv-1');

    expect(rpc).toHaveBeenCalledWith('invoice_payment_reversal_eligibility', {
      p_invoice_id: 'inv-1',
    });
    expect(result).toEqual({
      eligible: false,
      code: 'reverse_invoice_payment:bank_reconciled',
      reason: 'This payment appears on a reconciled bank statement.',
      paymentId: null,
      amountPaidAfter: 45,
      statusAfter: 'paid',
    });
  });

  it('fails closed when the function is not deployed', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    await expect(getPaymentReversalEligibility('inv-1')).rejects.toBeInstanceOf(
      PaymentReversalUnavailableError,
    );
  });

  it('does not swallow a real error as a missing migration', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied' } });
    await expect(getPaymentReversalEligibility('inv-1')).rejects.toThrow('permission denied');
  });
});

describe('reverseInvoicePayment', () => {
  it('calls the command with the SQL argument names and one client key', async () => {
    rpc.mockResolvedValue({
      data: [{
        already_processed: false,
        invoice_payment_id: 'pay-1',
        reversal_journal_entry_id: 'je-9',
        amount_reversed: '45.00',
        amount_paid_after: '0.00',
        status_after: 'sent',
        audit_log_id: '7',
      }],
      error: null,
    });

    const result = await reverseInvoicePayment({
      invoiceId: 'inv-1',
      reasonCategory: 'duplicate_payment',
      reasonText: 'Paid twice',
      commandDate: '2026-12-06',
    });

    expect(rpc).toHaveBeenCalledWith('reverse_invoice_payment', {
      p_invoice_id: 'inv-1',
      p_client_key: 'generated-key',
      p_reason_category: 'duplicate_payment',
      p_reason_text: 'Paid twice',
      p_command_date: '2026-12-06',
    });
    expect(result).toEqual({
      alreadyProcessed: false,
      invoicePaymentId: 'pay-1',
      reversalJournalEntryId: 'je-9',
      amountReversed: 45,
      amountPaidAfter: 0,
      statusAfter: 'sent',
      auditLogId: 7,
    });
  });

  it('reuses a supplied client key so a retry is the same attempt', async () => {
    rpc.mockResolvedValue({
      data: [{ already_processed: true, invoice_payment_id: 'pay-1' }],
      error: null,
    });

    await reverseInvoicePayment({
      invoiceId: 'inv-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-06',
      clientKey: 'same-key',
    });

    expect(rpc.mock.calls[0][1].p_client_key).toBe('same-key');
    expect(newSaveClientKey).not.toHaveBeenCalled();
  });

  it('reports a refusal with the server’s code, not the SQLSTATE', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'reverse_invoice_payment:ambiguous' },
    });

    const error = await reverseInvoicePayment({
      invoiceId: 'inv-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-06',
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PaymentReversalNotPermittedError);
    expect((error as PaymentReversalNotPermittedError).code).toBe('ambiguous');
  });

  it('treats an unrelated plpgsql error as an error, not a policy refusal', async () => {
    // P0001 is what plpgsql raises by default. Without the message prefix this
    // would be misreported as a refusal and the UI would show it as guidance.
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'division by zero' },
    });

    const error = await reverseInvoicePayment({
      invoiceId: 'inv-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-06',
    }).catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(PaymentReversalNotPermittedError);
    expect((error as Error).message).toBe('division by zero');
  });

  it('fails closed when the command is not deployed', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    await expect(
      reverseInvoicePayment({
        invoiceId: 'inv-1',
        reasonCategory: 'other',
        reasonText: 'x',
        commandDate: '2026-12-06',
      }),
    ).rejects.toBeInstanceOf(PaymentReversalUnavailableError);
  });

  it('refuses to invent a result when the command returns no row', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await expect(
      reverseInvoicePayment({
        invoiceId: 'inv-1',
        reasonCategory: 'other',
        reasonText: 'x',
        commandDate: '2026-12-06',
      }),
    ).rejects.toBeInstanceOf(PaymentReversalUnavailableError);
  });
});
