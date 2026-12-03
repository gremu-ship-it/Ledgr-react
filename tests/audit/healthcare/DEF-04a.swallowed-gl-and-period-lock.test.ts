import { afterEach, describe, expect, it } from 'vitest';
import { finalizeAndPayVisitInvoice } from '@/services/healthcareService';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-04a: finalizeAndPayVisitInvoice must fail closed when AR GL / period lock fails', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('rejects finalization instead of swallowing GL/period-lock error and calling payment RPC', async () => {
    let paymentCalled = false;

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/invoices') && req.method === 'GET') {
        return {
          data: {
            id: 'inv-1',
            business_id: 'biz-1',
            invoice_number: 'INV-001',
            status: 'draft',
            total_amount: 130,
            amount_paid: 0,
            amount_due: 130,
            department_id: null,
          },
        };
      }
      if (req.pathname.includes('/rest/v1/invoices') && req.method === 'PATCH') {
        return {
          data: {
            id: 'inv-1',
            business_id: 'biz-1',
            invoice_number: 'INV-001',
            status: 'sent',
            total_amount: 130,
            amount_paid: 0,
            amount_due: 130,
            department_id: null,
          },
        };
      }
      if (req.pathname.includes('/rest/v1/accounts')) {
        return { data: [], status: 500 };
      }
      if (req.pathname.includes('/rest/v1/rpc/post_financial_journal')) {
        return { status: 400, data: { message: 'Accounting period is closed' } };
      }
      if (req.pathname.includes('/rest/v1/rpc/record_invoice_payment')) {
        paymentCalled = true;
        return { data: { invoice: { id: 'inv-1', status: 'paid', amount_paid: 130, amount_due: 0 } } };
      }
      return { data: [] };
    });
    restoreFetch = harness.restore;

    // FAILS against current code: swallows GL error with console.warn and proceeds to recordPayment
    await expect(
      finalizeAndPayVisitInvoice({
        businessId: 'biz-1',
        visitId: 'visit-1',
        invoiceId: 'inv-1',
        amount: 130,
        currency: 'MWK',
        paymentMethod: 'cash',
      }),
    ).rejects.toThrow();

    expect(paymentCalled).toBe(false);
  });
});
