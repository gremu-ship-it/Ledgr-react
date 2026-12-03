import { afterEach, describe, expect, it } from 'vitest';
import { finalizeAndPayVisitInvoice } from '@/services/healthcareService';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('DEF-01: finalizeAndPayVisitInvoice must send a valid UUID p_client_key to record_invoice_payment', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('sends a valid UUID p_client_key and distinct keys for equal-amount split payments', async () => {
    const rpcKeys: unknown[] = [];

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/invoices') && req.method === 'GET') {
        return {
          data: {
            id: '11111111-1111-4111-8111-111111111111',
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
      if (req.pathname.includes('/rest/v1/rpc/record_invoice_payment')) {
        const body = (req.body ?? {}) as Record<string, unknown>;
        rpcKeys.push(body.p_client_key);
        return {
          data: {
            payment: {
              id: 'pay-1',
              invoice_id: '11111111-1111-4111-8111-111111111111',
              amount: 50,
            },
            invoice: {
              id: '11111111-1111-4111-8111-111111111111',
              status: 'partial',
              amount_paid: 50,
              amount_due: 80,
            },
            journal_entry_id: null,
            idempotent: false,
          },
        };
      }
      return { data: {} };
    });
    restoreFetch = harness.restore;

    await finalizeAndPayVisitInvoice({
      businessId: 'biz-1',
      visitId: 'visit-1',
      invoiceId: '11111111-1111-4111-8111-111111111111',
      amount: 50,
      currency: 'MWK',
      paymentMethod: 'cash',
      paymentDate: '2026-12-02',
    });

    await finalizeAndPayVisitInvoice({
      businessId: 'biz-1',
      visitId: 'visit-1',
      invoiceId: '11111111-1111-4111-8111-111111111111',
      amount: 50,
      currency: 'MWK',
      paymentMethod: 'cash',
      paymentDate: '2026-12-02',
    });

    expect(rpcKeys).toHaveLength(2);
    // FAILS against current code: sends "hc-pay:11111111-...:50:2026-12-02" (22P02 in Postgres)
    expect(String(rpcKeys[0])).toMatch(UUID_REGEX);
    // FAILS against current code: two equal-amount same-day payments reuse identical key
    expect(rpcKeys[0]).not.toBe(rpcKeys[1]);
  });
});
