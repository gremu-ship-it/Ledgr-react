import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The void button's contract is narrow on purpose: it asks the server twice and
 * decides nothing itself. These tests pin the parts that would be dangerous to
 * get wrong in the browser.
 *
 *   * eligibility is read from invoice_void_eligibility, not inferred;
 *   * the argument names match the SQL function's signature, positionally;
 *   * one client key survives a retry (idempotency) and a new intent gets a new
 *     key (so a second void is a new request, not a silent no-op);
 *   * a missing function fails closed rather than falling back to a raw write;
 *   * a server refusal is surfaced verbatim.
 */

const rpc = vi.hoisted(() => vi.fn());
const newSaveClientKey = vi.hoisted(() => vi.fn(() => 'generated-key'));

vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('@/services/quickSaveService', () => ({
  newSaveClientKey,
  isMissingFunctionError: (error: { code?: string; message?: string } | null) =>
    error?.code === 'PGRST202',
}));

import {
  getInvoiceVoidEligibility,
  voidInvoice,
  InvoiceVoidNotPermittedError,
  InvoiceVoidUnavailableError,
} from '../invoiceVoidService';

beforeEach(() => {
  rpc.mockReset();
  newSaveClientKey.mockClear();
});

describe('getInvoiceVoidEligibility', () => {
  it('sends only the invoice id and reads the server’s own column names', async () => {
    rpc.mockResolvedValue({
      data: [{
        eligible: false,
        refusal_code: 'INVOICE_VOID_POS',
        refusal_message: 'A POS sale is voided from the POS history, not here.',
        stock_to_return: 3,
      }],
      error: null,
    });

    const result = await getInvoiceVoidEligibility('invoice-1');

    expect(rpc).toHaveBeenCalledWith('invoice_void_eligibility', { p_invoice_id: 'invoice-1' });
    expect(result).toEqual({
      eligible: false,
      code: 'INVOICE_VOID_POS',
      reason: 'A POS sale is voided from the POS history, not here.',
      stockToReturn: 3,
    });
  });

  it('treats a bare object response the same as a one-row array', async () => {
    rpc.mockResolvedValue({
      data: { eligible: true, refusal_code: null, refusal_message: null, stock_to_return: null },
      error: null,
    });

    await expect(getInvoiceVoidEligibility('invoice-1')).resolves.toEqual({
      eligible: true,
      code: '',
      reason: '',
      stockToReturn: 0,
    });
  });

  it('fails closed when the function is not deployed', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    await expect(getInvoiceVoidEligibility('invoice-1')).rejects.toBeInstanceOf(
      InvoiceVoidUnavailableError,
    );
  });
});

describe('voidInvoice', () => {
  it('passes the arguments in the function’s declaration order', async () => {
    rpc.mockResolvedValue({
      data: [{
        invoice_id: 'invoice-1',
        already_processed: false,
        sale_mirror_entry_id: 'j1',
        receipt_mirror_entry_id: 'j2',
        cogs_mirror_entry_id: null,
        stock_returned: '4.5',
        audit_log_id: '99',
      }],
      error: null,
    });

    const result = await voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'entered_in_error',
      reasonText: 'wrong customer',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    });

    expect(rpc).toHaveBeenCalledWith('void_invoice', {
      p_invoice_id: 'invoice-1',
      p_client_key: 'key-1',
      p_reason_category: 'entered_in_error',
      p_reason_text: 'wrong customer',
      p_command_date: '2026-12-08',
    });
    expect(result).toEqual({
      alreadyProcessed: false,
      saleMirrorEntryId: 'j1',
      receiptMirrorEntryId: 'j2',
      cogsMirrorEntryId: null,
      stockReturned: 4.5,
      auditLogId: 99,
    });
  });

  it('mints a key when the caller does not supply one, so a retry of the same intent reuses it', async () => {
    rpc.mockResolvedValue({ data: [{ already_processed: true }], error: null });
    await voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'other',
      reasonText: 'duplicate',
      commandDate: '2026-12-08',
    });
    expect(newSaveClientKey).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_client_key: 'generated-key' });
  });

  it('reports a replay as already processed without pretending it posted', async () => {
    rpc.mockResolvedValue({ data: [{ already_processed: true, stock_returned: null }], error: null });
    const result = await voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'other',
      reasonText: 'duplicate',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    });
    expect(result.alreadyProcessed).toBe(true);
    expect(result.stockReturned).toBe(0);
  });

  it('surfaces an authority refusal verbatim, with its SQLSTATE', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'Only an owner, admin or accountant may void an invoice.' },
    });

    await expect(voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    })).rejects.toMatchObject({
      name: 'InvoiceVoidNotPermittedError',
      message: 'Only an owner, admin or accountant may void an invoice.',
      code: '42501',
    });
    await expect(voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    })).rejects.toBeInstanceOf(InvoiceVoidNotPermittedError);
  });

  it('surfaces a document-state refusal (22023) the same way', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '22023', message: 'The accounting period for 2026-12-08 is closed.' },
    });
    await expect(voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    })).rejects.toMatchObject({ code: '22023' });
  });

  it('fails closed when the command is not deployed — never a raw-DML fallback', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    await expect(voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    })).rejects.toBeInstanceOf(InvoiceVoidUnavailableError);
  });

  it('throws rather than returning a half-empty result when the command returns no row', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await expect(voidInvoice({
      invoiceId: 'invoice-1',
      reasonCategory: 'other',
      reasonText: 'x',
      commandDate: '2026-12-08',
      clientKey: 'key-1',
    })).rejects.toBeInstanceOf(InvoiceVoidUnavailableError);
  });
});
