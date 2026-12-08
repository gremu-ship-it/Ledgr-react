import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The bill void button decides nothing itself: it asks the server twice. These
 * tests pin the parts that would be dangerous to get wrong in the browser.
 *
 *   * eligibility is read from supplier_bill_void_eligibility, not inferred;
 *   * the argument names match the SQL function's signature, positionally;
 *   * one client key survives a retry, and a new intent gets a new key;
 *   * a missing function fails closed rather than falling back to a raw write;
 *   * a server refusal is surfaced verbatim — including the stock refusals,
 *     which are the ones a client would be most tempted to paraphrase.
 */

const rpc = vi.hoisted(() => vi.fn());
const newSaveClientKey = vi.hoisted(() => vi.fn(() => 'generated-key'));

vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('@/services/quickSaveService', () => ({ newSaveClientKey }));

import {
  getSupplierBillVoidEligibility,
  voidSupplierBill,
  SupplierBillVoidNotPermittedError,
  SupplierBillVoidUnavailableError,
} from '../supplierBillVoidService';

beforeEach(() => {
  rpc.mockReset();
  newSaveClientKey.mockClear();
});

describe('getSupplierBillVoidEligibility', () => {
  it('sends only the bill id and reads the server’s own column names', async () => {
    rpc.mockResolvedValue({
      data: [{
        eligible: false,
        refusal_code: 'void_supplier_bill:stock_consumed',
        refusal_message: 'Stock bought on this bill has already been sold, used or transferred, so the bill cannot be voided.',
        stock_to_reverse: 10,
      }],
      error: null,
    });

    const result = await getSupplierBillVoidEligibility('bill-1');

    expect(rpc).toHaveBeenCalledWith('supplier_bill_void_eligibility', { p_expense_id: 'bill-1' });
    expect(result).toEqual({
      eligible: false,
      code: 'void_supplier_bill:stock_consumed',
      reason: 'Stock bought on this bill has already been sold, used or transferred, so the bill cannot be voided.',
      stockToReverse: 10,
    });
  });

  it('treats a bare object response the same as a one-row array', async () => {
    rpc.mockResolvedValue({
      data: { eligible: true, refusal_code: null, refusal_message: null, stock_to_reverse: null },
      error: null,
    });

    await expect(getSupplierBillVoidEligibility('bill-1')).resolves.toEqual({
      eligible: true,
      code: '',
      reason: '',
      stockToReverse: 0,
    });
  });

  it('fails closed when the function is not deployed', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    await expect(getSupplierBillVoidEligibility('bill-1')).rejects.toBeInstanceOf(
      SupplierBillVoidUnavailableError,
    );
  });

  it('does not swallow an unrelated error', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'canceling statement' } });
    await expect(getSupplierBillVoidEligibility('bill-1')).rejects.toThrow('canceling statement');
  });
});

describe('voidSupplierBill', () => {
  it('passes the arguments in the function’s declaration order', async () => {
    rpc.mockResolvedValue({
      data: [{
        expense_id: 'bill-1',
        already_processed: false,
        purchase_mirror_entry_id: 'j1',
        payment_mirror_entry_id: 'j2',
        stock_reversed: '10',
        audit_log_id: '77',
      }],
      error: null,
    });

    const result = await voidSupplierBill({
      expenseId: 'bill-1',
      reasonCategory: 'entered_in_error',
      reasonText: 'duplicate bill',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    });

    expect(rpc).toHaveBeenCalledWith('void_supplier_bill', {
      p_expense_id: 'bill-1',
      p_client_key: 'key-1',
      p_reason_category: 'entered_in_error',
      p_reason_text: 'duplicate bill',
      p_command_date: '2026-12-08',
    });
    expect(result).toEqual({
      alreadyProcessed: false,
      purchaseMirrorEntryId: 'j1',
      paymentMirrorEntryId: 'j2',
      stockReversed: 10,
      auditLogId: 77,
    });
  });

  it('reports a replay distinctly from a first run', async () => {
    rpc.mockResolvedValue({
      data: [{
        expense_id: 'bill-1',
        already_processed: true,
        purchase_mirror_entry_id: 'j1',
        payment_mirror_entry_id: null,
        stock_reversed: 10,
        audit_log_id: 77,
      }],
      error: null,
    });

    const result = await voidSupplierBill({
      expenseId: 'bill-1',
      reasonCategory: 'other',
      reasonText: 'retry',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    });

    expect(result.alreadyProcessed).toBe(true);
  });

  it('surfaces a server refusal verbatim with its machine code', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: '22023',
        message: 'void_supplier_bill:period_closed',
        hint: 'The period this bill was recorded in is closed, so it cannot be voided.',
      },
    });

    await expect(voidSupplierBill({
      expenseId: 'bill-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    })).rejects.toMatchObject({
      name: 'SupplierBillVoidNotPermittedError',
      code: '22023',
      message: 'void_supplier_bill:period_closed',
    });
  });

  it('treats authority refusal as a permission error, not a crash', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'void_supplier_bill:authority' },
    });

    await expect(voidSupplierBill({
      expenseId: 'bill-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    })).rejects.toBeInstanceOf(SupplierBillVoidNotPermittedError);
  });

  it('mints one key when the caller does not supply one', async () => {
    rpc.mockResolvedValue({
      data: [{ already_processed: false, purchase_mirror_entry_id: 'j1', payment_mirror_entry_id: null, stock_reversed: 0, audit_log_id: 1 }],
      error: null,
    });

    await voidSupplierBill({
      expenseId: 'bill-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
    });

    expect(newSaveClientKey).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_client_key: 'generated-key' });
  });

  it('fails closed when the command is not deployed', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    await expect(voidSupplierBill({
      expenseId: 'bill-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'k',
    })).rejects.toBeInstanceOf(SupplierBillVoidUnavailableError);
  });
});
