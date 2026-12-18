import { afterEach, describe, expect, it } from 'vitest';
import { dischargePatient } from '@/services/inpatientService';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-04d: inpatient discharge uses the atomic RPC without client-side fallback', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('fails closed when the discharge RPC is missing without mutating any tables', async () => {
    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.endsWith('/rpc/discharge_patient')) {
        return { status: 404, data: { code: 'PGRST202', message: 'Function not found' } };
      }
      return { data: {} };
    });
    restoreFetch = harness.restore;

    await expect(dischargePatient({ businessId: 'biz-1', admissionId: 'adm-1' }))
      .rejects.toMatchObject({ code: 'PGRST202' });
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]).toMatchObject({
      method: 'POST',
      pathname: '/rest/v1/rpc/discharge_patient',
      body: { p_business_id: 'biz-1', p_admission_id: 'adm-1' },
    });
  });
});
