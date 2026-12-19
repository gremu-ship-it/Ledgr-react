import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  errors: {} as Record<string, Error>,
  wards: [] as unknown[],
  batches: [] as unknown[],
  claims: [] as unknown[],
}));

function makeQuery(tableName: string) {
  const rows = mocks.tables[tableName] ?? [];
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    then: (resolve: (val: { data: unknown[]; error: Error | null }) => void) =>
      Promise.resolve(resolve({ data: rows, error: mocks.errors[tableName] ?? null })),
  };
  return chain;
}

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => makeQuery(table),
  },
}));

vi.mock('@/services/inpatientService', () => ({
  getWardsAndBeds: vi.fn(async () => mocks.wards),
}));

vi.mock('@/services/pharmacyService', () => ({
  listMedicationBatches: vi.fn(async () => mocks.batches),
  getBatchExpiryStatus: vi.fn((batch: { expiry_date?: string }) => {
    if (!batch.expiry_date) return 'ok';
    if (batch.expiry_date < '2026-12-01') return 'expired';
    if (batch.expiry_date <= '2027-01-30') return 'near_expiry';
    return 'ok';
  }),
}));

vi.mock('@/services/insuranceService', () => ({
  listInsuranceClaims: vi.fn(async () => mocks.claims),
}));

import { getHealthcarePlatformDashboard } from '../healthcareDashboardService';

describe('getHealthcarePlatformDashboard', () => {
  beforeEach(() => {
    mocks.errors = {};
    mocks.tables = {
      patient_visits: [
        {
          id: 'v1',
          stage: 'triaged',
          acuity_level: 'emergency',
          visit_type: 'emergency',
          visit_date: '2026-12-02',
          created_at: '2026-12-02T08:00:00Z',
          triaged_at: '2026-12-02T08:10:00Z',
          completed_at: null,
        },
        {
          id: 'v2',
          stage: 'with_doctor',
          acuity_level: 'urgent',
          visit_type: 'telemedicine',
          visit_date: '2026-12-02',
          created_at: '2026-12-02T09:00:00Z',
          triaged_at: '2026-12-02T09:20:00Z',
          completed_at: null,
        },
        {
          id: 'v3',
          stage: 'completed',
          acuity_level: 'routine',
          visit_type: 'outpatient',
          visit_date: '2026-12-01',
          created_at: '2026-12-01T08:00:00Z',
          triaged_at: '2026-12-01T08:15:00Z',
          completed_at: '2026-12-01T09:00:00Z',
        },
      ],
      healthcare_appointments: [
        { id: 'a1', status: 'checked_in', appointment_date: '2026-12-02' },
        { id: 'a2', status: 'confirmed', appointment_date: '2026-12-02' },
        { id: 'a3', status: 'completed', appointment_date: '2026-12-02' },
      ],
      patient_admissions: [{ id: 'adm1', status: 'admitted' }],
      lab_orders: [
        { id: 'l1', status: 'ordered', items: [{ result_status: 'critical' }] },
        { id: 'l2', status: 'completed', items: [{ result_status: 'normal' }] },
      ],
      radiology_orders: [{ id: 'r1', status: 'scheduled' }],
      prescriptions: [
        { id: 'rx1', status: 'pending' },
        { id: 'rx2', status: 'dispensed' },
      ],
      doctor_fee_earnings: [
        {
          status: 'pending',
          earned_commission: 15000,
          consultation_amount: 25000,
          lab_amount: 5000,
          radiology_amount: 0,
          procedure_amount: 0,
          accommodation_amount: 0,
        },
        {
          status: 'paid',
          earned_commission: 10000,
          consultation_amount: 20000,
          lab_amount: 0,
          radiology_amount: 0,
          procedure_amount: 0,
          accommodation_amount: 0,
        },
      ],
      clinical_consultations: [
        { icd10_code: 'B54', diagnosis: 'Unspecified malaria', created_at: '2026-12-02T10:00:00Z' },
        { icd10_code: 'B54', diagnosis: 'Unspecified malaria', created_at: '2026-12-01T10:00:00Z' },
      ],
    };

    mocks.wards = [
      {
        id: 'w1',
        name: 'General Ward',
        ward_type: 'general',
        beds: [
          { id: 'b1', status: 'occupied' },
          { id: 'b2', status: 'available' },
          { id: 'b3', status: 'cleaning' },
          { id: 'b4', status: 'occupied' },
        ],
      },
    ];

    mocks.batches = [
      { quantity_on_hand: 20, unit_cost: 500, expiry_date: '2027-06-01' },
      { quantity_on_hand: 5, unit_cost: 1000, expiry_date: '2026-12-20' },
      { quantity_on_hand: 8, unit_cost: 400, expiry_date: '2026-11-01' },
    ];

    mocks.claims = [
      {
        status: 'submitted',
        insurer_claim_amount: 80000,
        approved_amount: 0,
        disallowance_amount: 0,
        provider: { name: 'MASM' },
      },
      {
        status: 'settled',
        insurer_claim_amount: 120000,
        approved_amount: 110000,
        disallowance_amount: 10000,
        provider: { name: 'MASM' },
      },
    ];
  });

  it('aggregates live clinical, inpatient, pharmacy, HMO, and commission KPIs accurately', async () => {
    const now = new Date('2026-12-02T12:00:00Z');
    const result = await getHealthcarePlatformDashboard('biz-1', 30, now);

    expect(result.queue.activeTotal).toBe(2);
    expect(result.queue.emergencyCount).toBe(1);
    expect(result.queue.urgentCount).toBe(1);
    expect(result.queue.avgTriageWaitMins).toBe(15);
    expect(result.queue.avgTurnaroundMins).toBe(60);
    expect(result.queue.encountersInWindow).toBe(3);

    expect(result.appointmentsToday.total).toBe(3);
    expect(result.appointmentsToday.checkedIn).toBe(1);

    expect(result.inpatient.totalBeds).toBe(4);
    expect(result.inpatient.occupiedBeds).toBe(2);
    expect(result.inpatient.occupancyPct).toBe(50);
    expect(result.inpatient.activeAdmissions).toBe(1);

    expect(result.diagnostics.openLabOrders).toBe(1);
    expect(result.diagnostics.criticalLabItems).toBe(1);
    expect(result.diagnostics.openRadiologyOrders).toBe(1);

    expect(result.pharmacy.pendingPrescriptions).toBe(1);
    expect(result.pharmacy.totalStockValue).toBe(15000);
    expect(result.pharmacy.expiringStockValue).toBe(5000);
    expect(result.pharmacy.expiringBatchCount).toBe(1);
    expect(result.pharmacy.expiredBatchCount).toBe(1);
    expect(result.pharmacy.lowStockBatchCount).toBe(1);

    expect(result.claims.openClaimsCount).toBe(1);
    expect(result.claims.openClaimsAmount).toBe(80000);
    expect(result.claims.totalClaimed).toBe(200000);
    expect(result.claims.totalApproved).toBe(110000);
    expect(result.claims.byPayer[0].providerName).toBe('MASM');

    expect(result.commissions.pendingAmount).toBe(15000);
    expect(result.commissions.settledAmount).toBe(10000);
    expect(result.topDiagnoses[0]).toEqual({ label: 'B54 · Unspecified malaria', count: 2 });

    expect(result.alerts.map((a) => a.id)).toEqual(
      expect.arrayContaining([
        'alert-emergency-queue',
        'alert-critical-lab',
        'alert-pharmacy-expiry',
        'alert-open-claims',
        'alert-doctor-payouts',
      ]),
    );
  });

  it('propagates failed dashboard reads rather than presenting empty metrics', async () => {
    const failure = new Error('dashboard read denied');
    mocks.errors.patient_visits = failure;
    await expect(getHealthcarePlatformDashboard('biz-1', 30, new Date('2026-12-02T12:00:00Z'))).rejects.toBe(failure);
  });
});
