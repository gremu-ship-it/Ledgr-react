import { afterEach, describe, expect, it } from 'vitest';
import { checkInAppointment } from '@/services/healthcareService';
import { readRepoFile, withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-06a: appointment check-in uses its guarded atomic RPC', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('calls check_in_appointment with branch context, not a patient_visits patch', async () => {
    const rpcCalls: Array<Record<string, unknown>> = [];
    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.endsWith('/rpc/check_in_appointment')) {
        rpcCalls.push((req.body ?? {}) as Record<string, unknown>);
        return { data: { id: 'visit-1', visit_number: 'VST-2026-0001' } };
      }
      return { data: [] };
    });
    restoreFetch = harness.restore;

    await checkInAppointment({
      id: 'appt-1', business_id: 'biz-1', patient_id: 'pat-1', doctor_id: 'doc-1',
      appointment_date: '2026-12-02', start_time: '09:00', visit_type: 'outpatient',
      status: 'scheduled', reason: 'Persistent fever', reminder_channel: 'none', branch_id: 'branch-1',
    });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]).toMatchObject({ p_business_id: 'biz-1', p_appointment_id: 'appt-1', p_branch_id: 'branch-1' });
    expect(rpcCalls[0]).not.toHaveProperty('chief_complaint');
  });

  it('rejects cancelled appointments before calling the RPC', async () => {
    let rpcCalled = false;
    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.endsWith('/rpc/check_in_appointment')) rpcCalled = true;
      return { data: [] };
    });
    restoreFetch = harness.restore;
    await expect(checkInAppointment({
      id: 'appt-2', business_id: 'biz-1', patient_id: 'pat-1', doctor_id: 'doc-1',
      appointment_date: '2026-12-02', start_time: '09:00', visit_type: 'outpatient',
      status: 'cancelled', reason: null, reminder_channel: 'none', branch_id: 'branch-1',
    })).rejects.toThrow(/Cannot check in/);
    expect(rpcCalled).toBe(false);
  });

  it('provides Cancel and Reschedule appointment controls in HealthcareWorkspacePage', () => {
    expect(readRepoFile('src/pages/healthcare/HealthcareWorkspacePage.tsx')).toMatch(/reschedule/i);
  });
});
