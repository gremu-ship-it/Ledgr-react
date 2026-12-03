import { afterEach, describe, expect, it } from 'vitest';
import { recordLabResult } from '@/services/labService';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-10c: recordLabResult must refuse overwriting an already-verified lab order item', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('throws when attempting to overwrite a verified lab result passed in existing', async () => {
    const harness = withCapturedSupabaseFetch(() => ({ data: {} }));
    restoreFetch = harness.restore;

    await expect(
      recordLabResult(
        {
          businessId: 'biz-1',
          itemId: 'item-1',
          resultValue: '4.2',
          technicianId: 'tech-2',
        },
        {
          id: 'item-1',
          min_normal: 3.5,
          max_normal: 5.1,
          critical_low: 2.5,
          critical_high: 6.5,
          unit_of_measure: 'mmol/L',
          verified_at: '2026-12-01T10:00:00Z',
        },
      ),
    ).rejects.toThrow(/verified|locked|reopen/i);
    expect(harness.requests.some((r) => r.method === 'PATCH')).toBe(false);
  });

  it('throws when attempting to overwrite a verified lab result discovered in storage without existing', async () => {
    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/lab_order_items') && req.method === 'GET') {
        return {
          data: {
            id: 'item-1',
            lab_order_id: 'order-1',
            min_normal: 3.5,
            max_normal: 5.1,
            critical_low: 2.5,
            critical_high: 6.5,
            unit_of_measure: 'mmol/L',
            verified_at: '2026-12-01T10:00:00Z',
          },
        };
      }
      return { data: {} };
    });
    restoreFetch = harness.restore;

    await expect(
      recordLabResult({
        businessId: 'biz-1',
        itemId: 'item-1',
        resultValue: '4.2',
        technicianId: 'tech-2',
      }),
    ).rejects.toThrow(/verified|locked|reopen/i);
    expect(harness.requests.some((r) => r.method === 'PATCH')).toBe(false);
  });
});
