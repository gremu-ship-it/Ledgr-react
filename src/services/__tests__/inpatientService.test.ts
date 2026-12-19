import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  admitPatientToBed,
  calculateBedNights,
  calculateInpatientStayCharges,
  createWardAndBeds,
  dischargePatient,
  formatAdmissionNumber,
  generateAdmissionNumber,
  transferPatientBed,
} from '../inpatientService';
import { calculateAccommodationCoverage } from '@/lib/healthcare/accommodation';

type Row = Record<string, unknown>;
type Filter = { column: string; value: unknown };

const state = vi.hoisted(() => ({
  admissions: [] as Row[],
  beds: [] as Row[],
  allocations: [] as Row[],
  careLogs: [] as Row[],
  wards: [] as Row[],
  nextAdmission: 'ADM-2026-0007',
  idCounter: 0,
  rpcResult: { data: { id: 'adm-1' } as unknown, error: null as unknown },
  rpcCalls: [] as Array<{ name: string; args: Row }>,
  writes: [] as Array<{ table: string; operation: string }>,
  tables: [] as string[],
  rpcRejection: null as Error | null,
}));

vi.mock('@/lib/supabase', () => {
  const makeBuilder = (table: string) => {
    state.tables.push(table);
    let operation = 'select';
    let values: Row = {};
    const filters: Filter[] = [];

    const resolve = () => {
      if (operation !== 'select') state.writes.push({ table, operation });
      if (table === 'patient_admissions' && operation === 'select') {
        const byId = filters.find((filter) => filter.column === 'id');
        if (byId) {
          const admission = state.admissions.find((row) => row.id === byId.value);
          if (!admission) return { data: null, error: null };
          return {
            data: {
              ...admission,
              allocations: state.allocations
                .filter((allocation) => allocation.admission_id === admission.id)
                .map((allocation) => ({
                  ...allocation,
                  bed: state.beds.find((bed) => bed.id === allocation.bed_id) ?? null,
                })),
              care_logs: state.careLogs.filter(
                (log) => log.admission_id === admission.id,
              ),
            },
            error: null,
          };
        }
        return { data: null, error: null };
      }

      if (table === 'patient_admissions' && operation === 'insert') {
        state.idCounter += 1;
        const admission = {
          id: `adm-${state.idCounter}`,
          status: 'admitted',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
          ...values,
        };
        state.admissions.push(admission);
        return { data: admission, error: null };
      }

      if (table === 'patient_admissions' && operation === 'update') {
        const byId = filters.find((filter) => filter.column === 'id');
        const admission = state.admissions.find((row) => row.id === byId?.value);
        if (admission) Object.assign(admission, values);
        return { data: admission ?? null, error: null };
      }

      if (table === 'hospital_beds' && operation === 'select') {
        const byId = filters.find((filter) => filter.column === 'id');
        const bed = state.beds.find((row) => row.id === byId?.value) ?? null;
        return { data: bed, error: null };
      }

      if (table === 'hospital_beds' && operation === 'update') {
        const byId = filters.find((filter) => filter.column === 'id');
        const bed = state.beds.find((row) => row.id === byId?.value);
        if (bed) Object.assign(bed, values);
        return { data: bed ?? null, error: null };
      }

      if (table === 'bed_allocations' && operation === 'insert') {
        state.idCounter += 1;
        const allocation = {
          id: `alloc-${state.idCounter}`,
          released_at: null,
          created_at: '2026-01-01T00:00:00.000Z',
          ...values,
        };
        state.allocations.push(allocation);
        return { data: allocation, error: null };
      }

      if (table === 'bed_allocations' && operation === 'update') {
        const byId = filters.find((filter) => filter.column === 'id');
        const allocation = state.allocations.find((row) => row.id === byId?.value);
        if (allocation) Object.assign(allocation, values);
        return { data: allocation ?? null, error: null };
      }

      if (table === 'bed_allocations' && operation === 'select') {
        const admissionId = filters.find((filter) => filter.column === 'admission_id')?.value;
        const rows = state.allocations
          .filter((allocation) => allocation.admission_id === admissionId)
          .map((allocation) => {
            const bed = state.beds.find((row) => row.id === allocation.bed_id) ?? {};
            return {
              ...allocation,
              bed: {
                ...bed,
                ward: state.wards.find((ward) => ward.id === bed.ward_id) ?? null,
              },
            };
          });
        return { data: rows, error: null };
      }

      if (table === 'inpatient_care_logs') {
        return { data: null, error: null };
      }

      if (table === 'user_profiles') {
        return { data: [], error: null };
      }

      return { data: null, error: null };
    };

    const builder: Record<string, unknown> = {};
    const passthrough = () => builder;
    Object.assign(builder, {
      select: passthrough,
      insert: (input: Row) => {
        operation = 'insert';
        values = input;
        return builder;
      },
      update: (input: Row) => {
        operation = 'update';
        values = input;
        return builder;
      },
      delete: () => {
        operation = 'delete';
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push({ column, value });
        return builder;
      },
      neq: passthrough,
      in: passthrough,
      like: passthrough,
      is: (column: string, value: unknown) => {
        filters.push({ column, value });
        return builder;
      },
      order: passthrough,
      limit: passthrough,
      single: () => Promise.resolve(resolve()),
      maybeSingle: () => Promise.resolve(resolve()),
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => Promise.resolve(resolve()).then(onFulfilled, onRejected),
    });
    return builder;
  };

  return {
    supabase: {
      from: makeBuilder,
      rpc: async (name: string, args: Row) => {
        state.rpcCalls.push({ name, args });
        if (state.rpcRejection) throw state.rpcRejection;
        return name === 'next_admission_number'
          ? { data: state.nextAdmission, error: null } : state.rpcResult;
      },
    },
  };
});

function reset(): void {
  state.admissions.splice(0);
  state.beds.splice(0);
  state.allocations.splice(0);
  state.careLogs.splice(0);
  state.wards.splice(0);
  state.idCounter = 0;
  state.rpcCalls.length = 0;
  state.writes.length = 0;
  state.tables.length = 0;
  state.rpcRejection = null;
  state.rpcResult = { data: { id: 'adm-1' }, error: null };
}

beforeEach(reset);

describe('calculateBedNights', () => {
  it('bills a stay under 24 hours as one night', () => {
    expect(
      calculateBedNights('2026-01-01T08:00:00.000Z', '2026-01-01T20:00:00.000Z'),
    ).toBe(1);
  });

  it('bills an exact 24 hours as one night and 24h+1m as two', () => {
    expect(
      calculateBedNights('2026-01-01T08:00:00.000Z', '2026-01-02T08:00:00.000Z'),
    ).toBe(1);
    expect(
      calculateBedNights('2026-01-01T08:00:00.000Z', '2026-01-02T08:01:00.000Z'),
    ).toBe(2);
  });

  it('bills multi-day stays by calendar night count', () => {
    expect(
      calculateBedNights('2026-01-01T08:00:00.000Z', '2026-01-06T08:00:00.000Z'),
    ).toBe(5);
  });
});

describe('admission numbering', () => {
  it('formats ADM-YYYY-NNNN with at least four sequence digits', () => {
    expect(formatAdmissionNumber(2026, 7)).toBe('ADM-2026-0007');
    expect(formatAdmissionNumber(2026, 12345)).toBe('ADM-2026-12345');
  });

  it('uses the race-safe RPC allocator', async () => {
    await expect(generateAdmissionNumber('biz-1')).resolves.toBe('ADM-2026-0007');
  });
});

describe('atomic inpatient ADT commands', () => {
  const admittedAt = '2026-01-01T08:00:00.000Z';
  const commands = [
    {
      name: 'admit_patient_to_bed',
      call: () => admitPatientToBed({ businessId: 'biz-1', visitId: 'visit-1', patientId: 'patient-1',
        bedId: 'bed-1', admittingDoctorId: 'doc-1', attendingDoctorId: 'doc-2',
        admissionReason: ' Observation ', expectedDischargeDate: '2026-01-03', admittedAt }),
      args: { p_business_id: 'biz-1', p_visit_id: 'visit-1', p_patient_id: 'patient-1',
        p_bed_id: 'bed-1', p_admitting_doctor_id: 'doc-1', p_attending_doctor_id: 'doc-2',
        p_admission_reason: 'Observation', p_expected_discharge_date: '2026-01-03', p_admitted_at: admittedAt },
    },
    {
      name: 'transfer_patient_bed',
      call: () => transferPatientBed({ businessId: 'biz-1', admissionId: 'adm-1', newBedId: 'bed-2', reason: 'ICU', transferredAt: admittedAt }),
      args: { p_business_id: 'biz-1', p_admission_id: 'adm-1', p_new_bed_id: 'bed-2', p_reason: 'ICU', p_transferred_at: admittedAt },
    },
    {
      name: 'discharge_patient',
      call: () => dischargePatient({ businessId: 'biz-1', admissionId: 'adm-1', dischargeSummary: ' Well ',
        dischargeCondition: 'improved', dischargedAt: admittedAt, bedAlreadyClean: true }),
      args: { p_business_id: 'biz-1', p_admission_id: 'adm-1', p_discharge_summary: 'Well',
        p_discharge_condition: 'improved', p_discharged_at: admittedAt, p_bed_already_clean: true },
    },
  ];

  it.each(commands)('$name calls exactly one RPC and reads the returned admission', async ({ name, call, args }) => {
    state.admissions.push({ id: 'adm-1', business_id: 'biz-1', status: 'admitted' });
    const admission = await call();
    expect(admission.id).toBe('adm-1');
    expect(state.rpcCalls).toEqual([{ name, args }]);
    expect(state.writes).toEqual([]);
  });

  it.each(commands.flatMap((command) => [
    { ...command, error: { code: 'PGRST202', message: 'RPC missing' } },
    { ...command, error: { code: '42883', message: 'function does not exist' } },
    { ...command, error: { code: '42501', message: 'not authorised' } },
    { ...command, error: { code: '23505', message: 'bed occupied' } },
    { ...command, error: { code: 'FETCH_ERROR', message: 'connection lost' } },
  ]))('$name fails closed on $error.code without client writes', async ({ name, call, error }) => {
    state.rpcResult = { data: null, error };
    await expect(call()).rejects.toBe(error);
    expect(state.rpcCalls.map((entry) => entry.name)).toEqual([name]);
    expect(state.writes).toEqual([]);
    expect(state.tables).toEqual([]);
  });

  it.each(commands)('$name propagates a transport rejection without retry or table access', async ({ name, call }) => {
    const error = new Error('connection lost');
    state.rpcRejection = error;
    await expect(call()).rejects.toBe(error);
    expect(state.rpcCalls.map((entry) => entry.name)).toEqual([name]);
    expect(state.tables).toEqual([]);
  });

  it.each(commands.flatMap((command) => [null, {}, { id: '' }, { id: 7 }].map((data) => ({ ...command, data }))))(
    '$name fails closed on malformed success without client writes', async ({ name, call, data }) => {
      state.rpcResult = { data, error: null };
      await expect(call()).rejects.toThrow(/outcome may be unknown; refresh/i);
      expect(state.rpcCalls.map((entry) => entry.name)).toEqual([name]);
      expect(state.writes).toEqual([]);
      expect(state.tables).toEqual([]);
    },
  );
});

describe('multi-ward stay charging', () => {
  it('sums one line per allocation at the rate applied in each ward', async () => {
    state.wards.push(
      { id: 'ward-1', name: 'General Ward A', ward_type: 'general' },
      { id: 'ward-2', name: 'Private Wing', ward_type: 'private' },
    );
    state.beds.push(
      { id: 'bed-1', ward_id: 'ward-1', bed_number: 'Bed 1' },
      { id: 'bed-2', ward_id: 'ward-2', bed_number: 'Bed 9' },
    );
    state.allocations.push(
      {
        id: 'alloc-1',
        business_id: 'biz-1',
        admission_id: 'adm-1',
        bed_id: 'bed-1',
        assigned_at: '2026-01-01T08:00:00.000Z',
        released_at: '2026-01-04T08:00:00.000Z',
        daily_rate_applied: 50_000,
      },
      {
        id: 'alloc-2',
        business_id: 'biz-1',
        admission_id: 'adm-1',
        bed_id: 'bed-2',
        assigned_at: '2026-01-04T08:00:00.000Z',
        released_at: '2026-01-06T20:00:00.000Z',
        daily_rate_applied: 120_000,
      },
    );

    const charges = await calculateInpatientStayCharges(
      'biz-1',
      'adm-1',
      new Date('2026-01-07T00:00:00.000Z'),
    );

    expect(charges).toHaveLength(2);
    expect(charges[0]).toMatchObject({
      wardName: 'General Ward A',
      bedNumber: 'Bed 1',
      nights: 3,
      dailyRate: 50_000,
      totalCharge: 150_000,
    });
    expect(charges[1]).toMatchObject({
      wardName: 'Private Wing',
      bedNumber: 'Bed 9',
      nights: 3,
      dailyRate: 120_000,
      totalCharge: 360_000,
    });
    expect(charges.reduce((total, charge) => total + charge.totalCharge, 0)).toBe(510_000);
  });
});

describe('HMO accommodation coverage', () => {
  const charge = {
    bedNumber: 'Bed 9',
    wardName: 'Private Wing',
    assignedAt: '2026-01-01T08:00:00.000Z',
    releasedAt: '2026-01-03T08:00:00.000Z',
    nights: 2,
    dailyRate: 120_000,
    totalCharge: 240_000,
  };

  it('caps the covered nightly rate and charges the upgrade differential to the patient', () => {
    const coverage = calculateAccommodationCoverage([charge], {
      dailyCap: 80_000,
      copayPercent: 10,
      roomUpgradeChargeToPatient: true,
    });

    expect(coverage.lines[0]).toMatchObject({
      coveredDailyRate: 80_000,
      coveredAmount: 160_000,
      upgradeDifferential: 80_000,
      patientCopay: 16_000,
      patientShare: 96_000,
      insurerShare: 144_000,
    });
    expect(coverage.totalCharge).toBe(240_000);
    expect(coverage.patientShare + coverage.insurerShare).toBe(240_000);
  });

  it('leaves the differential with the payer when upgrades are not patient-charged', () => {
    const coverage = calculateAccommodationCoverage([charge], {
      dailyCap: 80_000,
      copayPercent: 10,
      roomUpgradeChargeToPatient: false,
    });

    expect(coverage.lines[0].upgradeDifferential).toBe(0);
    expect(coverage.lines[0].patientShare).toBe(16_000);
    expect(coverage.lines[0].insurerShare).toBe(224_000);
  });

  it('applies the co-pay to the full charge when no cap is configured', () => {
    const coverage = calculateAccommodationCoverage([charge], { copayPercent: 20 });
    expect(coverage.patientShare).toBe(48_000);
    expect(coverage.insurerShare).toBe(192_000);
  });
});

describe('createWardAndBeds atomic RPC', () => {
  it('uses one branch-scoped RPC and propagates RPC failures without table-write fallbacks', async () => {
    state.rpcRejection = new Error('ward creation failed');
    await expect(createWardAndBeds('biz-1', {
      name: 'North Ward', wardType: 'general', bedCount: 3, dailyRate: 5000, branchId: 'branch-1',
    })).rejects.toThrow('ward creation failed');
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0]).toMatchObject({
      name: 'create_ward_and_beds',
      args: { p_business_id: 'biz-1', p_branch_id: 'branch-1', p_bed_count: 3 },
    });
    expect(state.writes).toHaveLength(0);
  });
});
