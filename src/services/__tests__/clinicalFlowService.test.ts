import { beforeEach, describe, expect, it, vi } from 'vitest';

const hc = vi.hoisted(() => ({
  handlers: new Map<string, (operation: string, values: unknown) => { data?: unknown; error?: unknown }>(),
  calls: [] as Array<{ table: string; operation: string; values: unknown }>,
  rpcValues: new Map<string, { data: unknown; error: unknown }>(),
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
}));

vi.mock('@/lib/supabase', () => {
  const makeBuilder = (table: string) => {
    let operation = 'select';
    let values: unknown = null;

    const resolve = () => {
      hc.calls.push({ table, operation, values });
      const handler = hc.handlers.get(table);
      if (handler) return handler(operation, values);
      if (table === 'business_users') return { data: { branch_id: 'branch-1', role: 'owner', clinical_role: null }, error: null };
      if (table === 'branches') return { data: [{ id: 'branch-1' }], error: null };
      return { data: null, error: null };
    };

    const builder: Record<string, unknown> = {};
    const passthrough = () => builder;

    Object.assign(builder, {
      select: passthrough,
      insert: (input: unknown) => {
        operation = 'insert';
        values = input;
        return builder;
      },
      update: (input: unknown) => {
        operation = 'update';
        values = input;
        return builder;
      },
      upsert: (input: unknown) => {
        operation = 'upsert';
        values = input;
        return builder;
      },
      delete: () => {
        operation = 'delete';
        return builder;
      },
      eq: passthrough,
      neq: passthrough,
      in: passthrough,
      ilike: passthrough,
      like: passthrough,
      or: passthrough,
      is: passthrough,
      not: passthrough,
      order: passthrough,
      limit: passthrough,
      single: () => Promise.resolve(resolve()),
      maybeSingle: () => Promise.resolve(resolve()),
      then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
        Promise.resolve(resolve()).then(onFulfilled, onRejected),
    });

    return builder;
  };

  return { supabase: {
    from: makeBuilder,
    auth: { getUser: async () => ({ data: { user: { id: 'staff-1' } }, error: null }) },
    rpc: (name: string, args: Record<string, unknown>) => {
      hc.rpcCalls.push({ name, args });
      const preset = hc.rpcValues.get(name);
      if (preset) return Promise.resolve(preset);
      if (name === 'next_patient_visit_number') return Promise.resolve({ data: 'VST-2026-0007', error: null });
      if (name === 'next_healthcare_queue_token') return Promise.resolve({ data: 'Q-007', error: null });
      return Promise.resolve({ data: null, error: null });
    },
  } };
});

import {
  checkAndTriggerResultsReview,
  checkInPatient,
  completeClinicalProcedureOrder,
  formatQueueToken,
  generateQueueToken,
  parseQueueToken,
  sortVisitsByAcuity,
  submitNurseTriage,
} from '../clinicalFlowService';

const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';
const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const VISIT_ID = '33333333-3333-4333-8333-333333333333';

const PATIENT = {
  id: PATIENT_ID,
  business_id: BUSINESS_ID,
  mrn: 'PAT-2026-0001',
  first_name: 'Jane',
  last_name: 'Banda',
  billing_type: 'cash',
};

beforeEach(() => {
  hc.handlers.clear();
  hc.calls.length = 0;
  hc.rpcCalls.length = 0;
  hc.rpcValues.clear();
});

describe('queue tokens', () => {
  it('formats Q-NNN and parses the numeric sequence', () => {
    expect(formatQueueToken(1)).toBe('Q-001');
    expect(formatQueueToken(42)).toBe('Q-042');
    expect(formatQueueToken(1234)).toBe('Q-1234');
    expect(parseQueueToken('Q-042')).toBe(42);
    expect(parseQueueToken(' q-007 ')).toBe(7);
    expect(parseQueueToken('A-007')).toBeNull();
    expect(parseQueueToken(null)).toBeNull();
  });

  it('reserves the next token from the highest token already issued today', async () => {
    hc.rpcValues.set('next_healthcare_queue_token', { data: 'Q-012', error: null });

    await expect(generateQueueToken(BUSINESS_ID, new Date('2026-11-27T08:00:00Z'))).resolves.toBe(
      'Q-012',
    );
  });
});

describe('acuity prioritisation', () => {
  it('sorts Emergency before Urgent before Priority before Routine', () => {
    const sorted = sortVisitsByAcuity([
      { id: 'routine', acuity_level: 'routine', queue_token: 'Q-001', created_at: '2026-11-27T08:00:00Z' },
      { id: 'priority', acuity_level: 'priority', queue_token: 'Q-002', created_at: '2026-11-27T08:01:00Z' },
      { id: 'urgent', acuity_level: 'urgent', queue_token: 'Q-003', created_at: '2026-11-27T08:02:00Z' },
      { id: 'emergency', acuity_level: 'emergency', queue_token: 'Q-004', created_at: '2026-11-27T08:03:00Z' },
    ]);

    expect(sorted.map((visit) => visit.id)).toEqual([
      'emergency',
      'urgent',
      'priority',
      'routine',
    ]);
  });

  it('breaks acuity ties with the earliest queue token', () => {
    const sorted = sortVisitsByAcuity([
      { id: 'later', acuity_level: 'urgent', queue_token: 'Q-009' },
      { id: 'earlier', acuity_level: 'urgent', queue_token: 'Q-002' },
    ]);

    expect(sorted.map((visit) => visit.id)).toEqual(['earlier', 'later']);
  });
});

describe('reception check-in', () => {
  it('creates a registered visit with a Q-NNN token and a Jitsi room for telemedicine', async () => {
    const createdVisit = {
      id: VISIT_ID,
      business_id: BUSINESS_ID,
      patient_id: PATIENT_ID,
      branch_id: 'branch-1',
      visit_number: 'VST-2026-0007',
      visit_date: '2026-11-27',
      visit_type: 'telemedicine',
      stage: 'registered',
      queue_token: 'Q-007',
      telemedicine_status: 'waiting',
      patient: PATIENT,
    };
    hc.handlers.set('patients', () => ({ data: { branch_id: 'branch-1' }, error: null }));
    hc.rpcValues.set('create_healthcare_visit', { data: createdVisit, error: null });

    const visit = await checkInPatient(BUSINESS_ID, {
      patientId: PATIENT_ID,
      visitType: 'telemedicine',
      now: new Date('2026-11-27T08:00:00Z'),
    });

    const createRpc = hc.rpcCalls.find((call) => call.name === 'create_healthcare_visit');
    expect(createRpc?.args).toMatchObject({
      p_business_id: BUSINESS_ID,
      p_patient_id: PATIENT_ID,
      p_branch_id: 'branch-1',
      p_visit_type: 'telemedicine',
      p_visit_date: '2026-11-27',
    });
    expect(createRpc?.args.p_meeting_url).toMatch(
      /^https:\/\/meet\.jit\.si\/Ledgr-[a-z0-9]+-[a-z0-9]+#config\.prejoinPageEnabled=false$/,
    );
    expect(hc.calls.some((call) => call.table === 'patient_visits' && call.operation === 'insert')).toBe(false);
    expect(visit.queue_token).toBe('Q-007');
    expect(visit.patient?.mrn).toBe('PAT-2026-0001');
  });
});

describe('nurse triage', () => {
  it('persists acuity + vitals and moves the visit to triaged', async () => {
    const triagedVisit = {
      id: VISIT_ID, business_id: BUSINESS_ID, stage: 'triaged', acuity_level: 'urgent', patient: PATIENT,
    };
    hc.rpcValues.set('record_healthcare_triage', { data: triagedVisit, error: null });

    const visit = await submitNurseTriage({
      visitId: VISIT_ID,
      businessId: BUSINESS_ID,
      acuity: 'urgent',
      vitals: {
        systolic_bp: 138,
        diastolic_bp: 92,
        heart_rate: 104,
        temperature: 38.2,
        oxygen_saturation: 96,
      },
      notes: 'Febrile, priority review.',
    });

    const triageRpc = hc.rpcCalls.find((call) => call.name === 'record_healthcare_triage');
    expect(triageRpc?.args).toMatchObject({
      p_business_id: BUSINESS_ID,
      p_visit_id: VISIT_ID,
      p_acuity: 'urgent',
      p_vitals: {
        systolic_bp: 138,
        diastolic_bp: 92,
        heart_rate: 104,
        temperature: 38.2,
        oxygen_saturation: 96,
      },
      p_notes: 'Febrile, priority review.',
    });
    expect(hc.calls.some((call) => call.table === 'patient_visits' && call.operation === 'update')).toBe(false);
    expect(visit.stage).toBe('triaged');
  });

  it('rejects triage without any vitals', async () => {
    await expect(
      submitNurseTriage({
        visitId: VISIT_ID,
        businessId: BUSINESS_ID,
        acuity: 'routine',
        vitals: {},
      }),
    ).rejects.toThrow('Record at least one vital sign');
  });
});

describe('clinical procedure completion', () => {
  it('calls the atomic procedure completion RPC and returns the completed order', async () => {
    const completed = { id: 'proc-1', status: 'completed', procedure_name: 'Dressing' };
    hc.rpcValues.set('complete_clinical_procedure_order', { data: completed, error: null });
    await expect(completeClinicalProcedureOrder(BUSINESS_ID, 'proc-1', 'doctor-1')).resolves.toEqual(completed);
    expect(hc.rpcCalls.at(-1)).toMatchObject({ name: 'complete_clinical_procedure_order', args: { p_business_id: BUSINESS_ID, p_procedure_id: 'proc-1', p_performed_by: 'doctor-1' } });
  });
});

describe('diagnostic loop-back', () => {
  it('reconciles pending diagnostics through the guarded command', async () => {
    hc.rpcValues.set('reconcile_healthcare_visit_diagnostics', {
      data: { id: VISIT_ID, results_ready_for_review: false }, error: null,
    });

    const loopedBack = await checkAndTriggerResultsReview(VISIT_ID, BUSINESS_ID);

    expect(loopedBack).toBe(false);
    expect(hc.rpcCalls.at(-1)).toEqual({
      name: 'reconcile_healthcare_visit_diagnostics',
      args: { p_business_id: BUSINESS_ID, p_visit_id: VISIT_ID },
    });
    expect(hc.calls).toHaveLength(0);
  });

  it('returns the server result when diagnostics are ready for clinician review', async () => {
    hc.rpcValues.set('reconcile_healthcare_visit_diagnostics', {
      data: { id: VISIT_ID, stage: 'results_review', results_ready_for_review: true }, error: null,
    });

    const loopedBack = await checkAndTriggerResultsReview(VISIT_ID, BUSINESS_ID);

    expect(loopedBack).toBe(true);
    expect(hc.rpcCalls.at(-1)?.name).toBe('reconcile_healthcare_visit_diagnostics');
    expect(hc.calls).toHaveLength(0);
  });
});
