import { afterEach, describe, expect, it } from 'vitest';
import { finalizeAndPayVisitInvoice } from '@/services/healthcareService';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVOICE_ID = '11111111-1111-4111-8111-111111111111';

describe('DEF-01: healthcare composite payment command receives a UUID idempotency key', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('sends valid, distinct UUID p_client_key values for equal-amount split payments', async () => {
    const rpcKeys: unknown[] = [];

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/rpc/finalize_and_pay_visit_invoice')) {
        const body = (req.body ?? {}) as Record<string, unknown>;
        rpcKeys.push(body.p_client_key);
        return {
          data: {
            invoice_id: INVOICE_ID,
            status: 'partially_paid',
            amount_paid: 50,
            amount_due: 80,
            visit_completed: false,
          },
        };
      }
      return { data: {} };
    });
    restoreFetch = harness.restore;

    await finalizeAndPayVisitInvoice({
      businessId: 'biz-1',
      visitId: 'visit-1',
      invoiceId: INVOICE_ID,
      amount: 50,
      currency: 'MWK',
      paymentMethod: 'cash',
      paymentDate: '2026-12-02',
    });

    await finalizeAndPayVisitInvoice({
      businessId: 'biz-1',
      visitId: 'visit-1',
      invoiceId: INVOICE_ID,
      amount: 50,
      currency: 'MWK',
      paymentMethod: 'cash',
      paymentDate: '2026-12-02',
    });

    expect(rpcKeys).toHaveLength(2);
    expect(String(rpcKeys[0])).toMatch(UUID_REGEX);
    expect(String(rpcKeys[1])).toMatch(UUID_REGEX);
    expect(rpcKeys[0]).not.toBe(rpcKeys[1]);
  });
});
