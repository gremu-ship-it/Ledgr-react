import { afterEach, describe, expect, it } from 'vitest';
import { fetchHealthcareAiMetrics } from '@/lib/ai/context';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-08: fetchHealthcareAiMetrics must query hospital_beds and approved_amount (not drifted names)', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('queries hospital_beds (not ward_beds) and insurance_claims.approved_amount (not insurer_approved_amount)', async () => {
    const requestedTables: string[] = [];
    let claimsSelect = '';

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/')) {
        const table = req.pathname.split('/rest/v1/')[1] ?? '';
        requestedTables.push(table);
        if (table === 'insurance_claims') {
          claimsSelect = req.searchParams.get('select') ?? '';
        }
      }
      return { data: [] };
    });
    restoreFetch = harness.restore;

    await fetchHealthcareAiMetrics('biz-1');

    // FAILS against current code: queries ward_beds and insurer_approved_amount
    expect(requestedTables).toContain('hospital_beds');
    expect(requestedTables).not.toContain('ward_beds');
    expect(claimsSelect).toContain('approved_amount');
    expect(claimsSelect).not.toContain('insurer_approved_amount');
  });
});
