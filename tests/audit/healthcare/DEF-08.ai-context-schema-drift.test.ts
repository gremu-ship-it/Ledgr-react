import { afterEach, describe, expect, it } from 'vitest';
import { fetchAiData } from '@/lib/ai/context';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-08: fetchHealthcareAiMetrics must query hospital_beds, approved_amount, and valid claim statuses', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('queries hospital_beds (not ward_beds), insurance_claims.approved_amount (not insurer_approved_amount), and counts under_review open claims', async () => {
    const requestedTables: string[] = [];
    let claimsSelect = '';

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/rpc/ai_context')) {
        return {
          data: {
            generated_at: '2026-12-02T00:00:00Z',
            company: { id: 'biz-1', name: 'Clinic', currency: 'MWK', vat_registered: false, financial_year_start: '01-01' },
            kpis: {},
            monthlyTrend: [],
            overdueInvoices: [],
            topExpenses: [],
            topCustomers: [],
            concentration: {},
            anomalies: [],
            receivablesSchedule: [],
            payablesSchedule: [],
          },
        };
      }
      if (req.pathname.includes('/rest/v1/')) {
        const table = req.pathname.split('/rest/v1/')[1] ?? '';
        requestedTables.push(table);
        if (table === 'businesses') {
          return { data: { operating_models: ['HEALTHCARE'] } };
        }
        if (table === 'hospital_beds') {
          return { data: [{ status: 'occupied' }, { status: 'available' }] };
        }
        if (table === 'insurance_claims') {
          claimsSelect = req.searchParams.get('select') ?? '';
          return {
            data: [
              { status: 'under_review', insurer_claim_amount: 50000, approved_amount: 0 },
            ],
          };
        }
      }
      return { data: [] };
    });
    restoreFetch = harness.restore;

    const aiData = await fetchAiData('biz-1');

    // FAILS against current code: queries ward_beds and insurer_approved_amount,
    // and checks c.status === 'partially_approved' (invalid status).
    expect(requestedTables).toContain('hospital_beds');
    expect(requestedTables).not.toContain('ward_beds');
    expect(claimsSelect).toContain('approved_amount');
    expect(claimsSelect).not.toContain('insurer_approved_amount');
    expect(aiData?.healthcare?.occupied_beds).toBe(1);
    expect(aiData?.healthcare?.open_hmo_claims_count).toBe(1);
  });
});
