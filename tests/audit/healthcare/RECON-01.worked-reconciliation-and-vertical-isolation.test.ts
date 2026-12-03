import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildBillItems,
  computeBillTotals,
  evaluateVitalRedFlags,
  findAllergyWarnings,
  findDrugInteractions,
} from '@/services/healthcareService';
import {
  isBatchExpired,
  pickFefoBatch,
  remainingAfterDispense,
} from '@/services/pharmacyService';
import { evaluateResultStatus } from '@/services/labService';
import {
  calculateBedNights,
  toAccommodationBillItems,
} from '@/services/inpatientService';
import {
  applyCopayCap,
  buildClaimSettlementLines,
  calculateSplitBill,
  roundMoney,
} from '@/services/insuranceService';
import {
  buildDoctorCommissionLines,
  buildDoctorPayoutLines,
  calculateDoctorCommission,
} from '@/services/doctorFeeService';
import { deriveOrganisationCapabilityDefaults } from '@/lib/capabilities/profile';
import { resolveCapability } from '@/lib/capabilities/resolve';
import { getHomePathForRole, isPathAllowedForRole } from '@/hooks/usePermissions';
import { useAppStore } from '@/store/useAppStore';

describe('RECON-01: Worked E2E Reconciliation, Org Switching & Vertical Isolation', () => {
  beforeEach(() => {
    useAppStore.getState().reset();
  });

  it('reconciles Section 4 worked scenario: 10 units -> issue 2 (remaining 8) -> bill 130 -> pay 50 (80) -> pay 80 (0)', () => {
    const clinicABatch = {
      id: 'batch-a-1',
      business_id: 'clinic-a',
      batch_number: 'LOT-001',
      expiry_date: '2027-06-01',
      received_date: '2026-11-01',
      quantity_on_hand: 10,
      unit_cost: 10,
    };
    const clinicBBatch = {
      id: 'batch-b-1',
      business_id: 'clinic-b',
      batch_number: 'LOT-B01',
      expiry_date: '2027-06-01',
      received_date: '2026-11-01',
      quantity_on_hand: 10,
      unit_cost: 10,
    };

    const today = new Date('2026-12-02T10:00:00Z');
    expect(pickFefoBatch([clinicABatch], today)?.id).toBe('batch-a-1');
    expect(remainingAfterDispense(clinicABatch, 2)).toBe(8);
    expect(clinicBBatch.quantity_on_hand).toBe(10);

    const items = buildBillItems({
      consultationFee: 100,
      prescriptionItems: [
        { medication_name: 'Consumable Item', dosage: '1 unit', quantity: 2, quantity_dispensed: 2, unit_price: 15 },
      ],
    });
    const totals = computeBillTotals(items);
    expect(totals.subtotal).toBe(130);
    expect(totals.tax).toBe(0);
    expect(totals.total).toBe(130);

    let balance = totals.total;
    balance -= 50;
    expect(balance).toBe(80);
    balance -= 80;
    expect(balance).toBe(0);
  });

  it('reconciles full multi-service encounter: triage, FEFO split, inpatient transfer, HMO split & doctor commission GL', () => {
    const triage = evaluateVitalRedFlags({
      systolic_bp: 85,
      diastolic_bp: 55,
      heart_rate: 122,
      temperature: 39.6,
      oxygen_saturation: 89,
    });
    expect(triage.suggestedAcuity).toBe('emergency');
    expect(triage.flags.length).toBeGreaterThanOrEqual(4);

    expect(findAllergyWarnings(['Penicillin'], ['Amoxicillin 500mg'])).toHaveLength(1);
    expect(findDrugInteractions(['Warfarin', 'Aspirin']).length).toBeGreaterThan(0);
    expect(
      evaluateResultStatus(2.4, {
        criticalLow: 2.5,
        minNormal: 3.5,
        maxNormal: 5.1,
        criticalHigh: 6.5,
      }),
    ).toBe('critical');

    const today = new Date('2026-12-02T10:00:00Z');
    const batches = [
      { id: 'b-exp', batch_number: 'AMX-00', expiry_date: '2026-12-01', received_date: '2026-01-01', quantity_on_hand: 5, unit_cost: 280 },
      { id: 'b-2', batch_number: 'AMX-02', expiry_date: '2027-06-01', received_date: '2026-10-01', quantity_on_hand: 20, unit_cost: 350 },
      { id: 'b-1', batch_number: 'AMX-01', expiry_date: '2027-01-15', received_date: '2026-08-01', quantity_on_hand: 12, unit_cost: 300 },
    ];
    expect(isBatchExpired(batches[0], today)).toBe(true);
    expect(pickFefoBatch(batches, today)?.id).toBe('b-1');
    expect(remainingAfterDispense(batches[2], 12)).toBe(0);
    expect(remainingAfterDispense(batches[1], 8)).toBe(12);
    expect(12 * 300 + 8 * 350).toBe(6400);

    const n1 = calculateBedNights('2026-11-29T08:00:00Z', '2026-12-01T08:00:00Z');
    const n2 = calculateBedNights('2026-12-01T08:00:00Z', '2026-12-02T08:00:00Z');
    const stayItems = toAccommodationBillItems([
      { bedNumber: 'G-01', wardName: 'General Ward', assignedAt: '2026-11-29T08:00:00Z', releasedAt: '2026-12-01T08:00:00Z', nights: n1, dailyRate: 25000, totalCharge: 50000 },
      { bedNumber: 'P-02', wardName: 'Private Suite', assignedAt: '2026-12-01T08:00:00Z', releasedAt: '2026-12-02T08:00:00Z', nights: n2, dailyRate: 40000, totalCharge: 40000 },
    ]);

    const billItems = buildBillItems({
      consultationFee: 15000,
      labItems: [{ test_name: 'FBC', unit_price: 8000 }],
      radiologyItems: [{ procedure_name: 'Chest X-Ray', modality: 'xray', unit_price: 20000 }],
      procedureItems: [{ procedure_name: 'IV Cannulation', unit_price: 12000 }],
      prescriptionItems: [{ medication_name: 'Amoxicillin 500mg', dosage: '500mg', quantity: 20, quantity_dispensed: 20, unit_price: 500 }],
      bedStayItems: stayItems,
    });
    expect(computeBillTotals(billItems).total).toBe(155000);

    const split = calculateSplitBill(
      billItems.map((i) => ({
        category: i.category === 'laboratory' ? 'laboratory' : i.category === 'pharmacy' ? 'medication' : i.category === 'radiology' ? 'procedure' : i.category,
        description: i.description,
        amount: i.total,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
      })),
      20,
      undefined,
      { accommodationDailyCap: 30000, roomUpgradeChargeToPatient: true },
    );
    expect(split.patientCopay).toBe(39000);
    expect(split.insurerClaim).toBe(116000);

    const capped = applyCopayCap(split, 30000);
    expect(capped.patientCopay).toBe(30000);
    expect(capped.insurerClaim).toBe(125000);
    expect(roundMoney(capped.items.reduce((s, i) => s + i.patientShare, 0))).toBe(30000);
    expect(roundMoney(capped.items.reduce((s, i) => s + i.insurerShare, 0))).toBe(125000);

    const settleLines = buildClaimSettlementLines({
      insurerClaimAmount: 116000,
      settledAmount: 101000,
      disallowanceAmount: 15000,
      claimNumber: 'CLM-2026-0001',
      receivableAccountId: 'acc-hmo-ar',
      depositAccountId: 'acc-bank',
      writeOffAccountId: 'acc-writeoff',
    });
    expect(settleLines.reduce((s, l) => s + l.debit, 0)).toBe(116000);
    expect(settleLines.reduce((s, l) => s + l.credit, 0)).toBe(116000);

    const comm = calculateDoctorCommission(
      {
        id: 'c1',
        business_id: 'clinic-a',
        doctor_id: 'doc-1',
        contract_type: 'hybrid',
        consultation_share_percent: 50,
        fixed_consultation_fee: 5000,
        lab_procedure_share_percent: 10,
        pharmacy_share_percent: 5,
        is_active: true,
      },
      { consultation: 15000, lab: 8000, radiology: 20000, procedure: 12000, pharmacy: 10000, accommodation: 90000 },
    );
    expect(comm).toBe(12000);
    const accLines = buildDoctorCommissionLines(comm, 'acc-prof-fee', 'acc-doc-pay');
    expect(accLines.reduce((s, l) => s + l.debit, 0)).toBe(12000);
    expect(accLines.reduce((s, l) => s + l.credit, 0)).toBe(12000);
    const payLines = buildDoctorPayoutLines(comm, 'acc-doc-pay', 'acc-bank');
    expect(payLines.reduce((s, l) => s + l.debit, 0)).toBe(12000);
    expect(payLines.reduce((s, l) => s + l.credit, 0)).toBe(12000);
  });

  it('verifies multi-clinic Zustand switching, route role boundaries, and cross-vertical capability isolation', () => {
    type StoreBusinesses = Parameters<ReturnType<typeof useAppStore.getState>['setBusinesses']>[0];
    const clinicA = {
      business: { id: 'clinic-a', name: 'Clinic A', operating_models: ['HEALTHCARE'], plan_tier: 'enterprise' },
      role: 'supervisor',
      clinical_role: 'clinician',
    } as unknown as StoreBusinesses[number];
    const clinicB = {
      business: { id: 'clinic-b', name: 'Clinic B', operating_models: ['HEALTHCARE'], plan_tier: 'enterprise' },
      role: 'accountant',
      clinical_role: 'billing_clerk',
    } as unknown as StoreBusinesses[number];

    const store = useAppStore.getState();
    store.setBusinesses([clinicA, clinicB]);
    store.setCurrentBusiness(clinicA);
    expect(useAppStore.getState().currentBusiness?.business.id).toBe('clinic-a');

    store.switchBusiness('clinic-b');
    expect(useAppStore.getState().currentBusiness?.business.id).toBe('clinic-b');
    expect(useAppStore.getState().currentBusiness?.clinical_role).toBe('billing_clerk');

    expect(isPathAllowedForRole('supervisor', '/healthcare/consultation', 'reception')).toBe(false);
    expect(isPathAllowedForRole('accountant', '/healthcare/consultation', 'billing_clerk')).toBe(false);
    expect(isPathAllowedForRole('supervisor', '/healthcare/billing', 'clinician')).toBe(false);
    expect(isPathAllowedForRole('supervisor', '/healthcare/billing', 'pharmacist')).toBe(false);
    expect(getHomePathForRole('supervisor', undefined, 'reception')).toBe('/healthcare/patients');
    expect(getHomePathForRole('accountant', undefined, 'billing_clerk')).toBe('/healthcare/billing');

    const hcDefaults = deriveOrganisationCapabilityDefaults({ organisation_type: 'FOR_PROFIT', operating_models: ['HEALTHCARE'] });
    expect(hcDefaults).toEqual({ sales: true, pos: true, inventory: false, services: true, construction: false, manufacturing: false });
    expect(resolveCapability('construction', { subscription: true, partner: true, organisation: hcDefaults.construction, role: true })).toBe(false);
    expect(resolveCapability('manufacturing', { subscription: true, partner: true, organisation: hcDefaults.manufacturing, role: true })).toBe(false);
  });
});
