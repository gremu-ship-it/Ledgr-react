import { afterEach, describe, expect, it } from 'vitest';
import { dischargePatient } from '@/services/inpatientService';
import { withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-04d: Inpatient ADT discharge must be atomic or roll back bed allocation and bed state', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('rolls back bed_allocations and hospital_beds if updating patient_admissions fails', async () => {
    const patchCalls: Array<{ path: string; body: unknown }> = [];

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/patient_admissions') && req.method === 'GET') {
        return {
          data: {
            id: 'adm-1',
            business_id: 'biz-1',
            visit_id: 'visit-1',
            current_bed_id: 'bed-1',
            status: 'admitted',
          },
        };
      }
      if (req.pathname.includes('/rest/v1/bed_allocations') && req.method === 'PATCH') {
        patchCalls.push({ path: req.pathname, body: req.body });
        return { data: {} };
      }
      if (req.pathname.includes('/rest/v1/hospital_beds') && req.method === 'PATCH') {
        patchCalls.push({ path: req.pathname, body: req.body });
        return { data: {} };
      }
      if (req.pathname.includes('/rest/v1/patient_admissions') && req.method === 'PATCH') {
        return { status: 500, data: { message: 'Simulated admission update failure' } };
      }
      return { data: {} };
    });
    restoreFetch = harness.restore;

    await expect(
      dischargePatient({
        businessId: 'biz-1',
        admissionId: 'adm-1',
        dischargeType: 'routine',
      }),
    ).rejects.toThrow();

    // FAILS against current code: leaves bed_allocations closed & bed-1 marked 'cleaning' without rollback
    const revertedBed = patchCalls.some(
      (c) => c.path.includes('hospital_beds') && (c.body as Record<string, unknown>)?.status === 'occupied',
    );
    expect(revertedBed).toBe(true);
  });
});
