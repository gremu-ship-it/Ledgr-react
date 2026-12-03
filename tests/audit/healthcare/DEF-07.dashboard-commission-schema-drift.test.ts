import { afterEach, describe, expect, it } from 'vitest';
import { getHealthcarePlatformDashboard } from '@/services/healthcareDashboardService';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-07: healthcareDashboardService must query existing earned_commission column and paid status', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('queries doctor_fee_earnings.earned_commission and aggregates status=paid instead of net_doctor_fee / settled', async () => {
    let selectParam = '';

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/doctor_fee_earnings')) {
        selectParam = req.searchParams.get('select') ?? '';
        // Simulate real Postgres schema: earned_commission exists with status='paid'
        return {
          data: [
            {
              status: 'paid',
              earned_commission: 12000,
              consultation_amount: 15000,
              lab_amount: 8000,
              radiology_amount: 20000,
              procedure_amount: 12000,
              accommodation_amount: 0,
            },
          ],
        };
      }
      return { data: [] };
    });
    restoreFetch = harness.restore;

    const dashboard = await getHealthcarePlatformDashboard('biz-1', 30);

    // FAILS against current code: queries net_doctor_fee (42703 in Postgres) and checks status==='settled'
    expect(selectParam).toContain('earned_commission');
    expect(selectParam).not.toContain('net_doctor_fee');
    expect(dashboard.commissions.settledAmount).toBe(12000);
  });
});
