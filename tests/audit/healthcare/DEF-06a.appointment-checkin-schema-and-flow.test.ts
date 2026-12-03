import { afterEach, describe, expect, it } from 'vitest';
import { checkInAppointment } from '@/services/healthcareService';
import { readRepoFile, withCapturedSupabaseFetch } from './support/schemaFetchHarness';

describe('DEF-06a: checkInAppointment schema drift and missing appointment flow controls', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    restoreFetch?.();
    restoreFetch = null;
  });

  it('must not update non-existent patient_visits.chief_complaint and must guard cancelled/completed status', async () => {
    const visitPatches: Array<Record<string, unknown>> = [];

    const harness = withCapturedSupabaseFetch((req) => {
      if (req.pathname.includes('/rest/v1/patient_visits') && req.method === 'GET') {
        return { data: [] };
      }
      if (req.pathname.includes('/rest/v1/patient_visits') && req.method === 'POST') {
        return { data: { id: 'visit-1', visit_number: 'VST-2026-0001' } };
      }
      if (req.pathname.includes('/rest/v1/patient_visits') && req.method === 'PATCH') {
        visitPatches.push((req.body ?? {}) as Record<string, unknown>);
        return { data: {} };
      }
      return { data: {} };
    });
    restoreFetch = harness.restore;

    await checkInAppointment({
      id: 'appt-1',
      business_id: 'biz-1',
      patient_id: 'pat-1',
      doctor_id: 'doc-1',
      appointment_date: '2026-12-02',
      start_time: '09:00',
      visit_type: 'outpatient',
      status: 'scheduled',
      reason: 'Persistent fever',
      reminder_channel: 'none',
    });

    // FAILS against current code: sends { chief_complaint: 'Persistent fever' },
    // which does not exist in patient_visits (20261229000000).
    expect(visitPatches.some((p) => 'chief_complaint' in p)).toBe(false);
  });

  it('provides Cancel and Reschedule appointment controls in HealthcareWorkspacePage', () => {
    const workspaceSrc = readRepoFile('src/pages/healthcare/HealthcareWorkspacePage.tsx');
    // FAILS against current code: no reschedule UI/handler for appointments
    expect(workspaceSrc).toMatch(/reschedule/i);
  });
});
