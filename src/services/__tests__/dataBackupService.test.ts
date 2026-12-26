import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildJsonBackupPayload,
  buildPatientDsrPackage,
  HEALTHCARE_BACKUP_TABLES,
} from '../dataBackupService';

const dbMock = vi.hoisted(() => ({
  rowsByTable: new Map<string, Array<Record<string, unknown>>>(),
  calls: [] as Array<{ table: string; selectArg: string; eqs: Array<[string, unknown]> }>,
}));

vi.mock('@/lib/repositories', () => {
  const makeBuilder = (table: string) => {
    let selectArg = '*';
    const eqs: Array<[string, unknown]> = [];
    const resolve = () => {
      dbMock.calls.push({ table, selectArg, eqs: [...eqs] });
      return Promise.resolve({ data: dbMock.rowsByTable.get(table) ?? [], error: null });
    };
    const builder: Record<string, unknown> = {
      select: (cols: string) => {
        selectArg = cols;
        return builder;
      },
      eq: (col: string, val: unknown) => {
        eqs.push([col, val]);
        return builder;
      },
      order: () => builder,
      limit: () => resolve(),
      maybeSingle: () => {
        dbMock.calls.push({ table, selectArg, eqs: [...eqs] });
        const rows = dbMock.rowsByTable.get(table) ?? [];
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      },
      then: (
        onFulfilled?: (value: { data: Array<Record<string, unknown>>; error: null }) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => resolve().then(onFulfilled, onRejected),
    };
    return builder;
  };

  const emptyList = async () => [];
  const fakeDb = { from: (table: string) => makeBuilder(table) };

  return {
    repos: {
      expense: { findByBusiness: emptyList, db: fakeDb },
      invoice: {
        findByBusiness: emptyList,
        findPayments: emptyList,
        db: fakeDb,
      },
      contact: { findByBusiness: emptyList },
      inventory: { findAllProducts: emptyList, db: fakeDb },
      journal: { findByBusiness: emptyList, db: fakeDb },
      account: { findByBusiness: emptyList },
      branch: { findByBusiness: emptyList },
      department: { findByBusiness: emptyList },
      employee: { findByBusiness: emptyList },
      taxReturn: { findByBusiness: emptyList },
    },
  };
});

describe('WP-14 (DEF-12) dataBackupService healthcare coverage & patient DSR export', () => {
  const businessId = '11111111-1111-4111-8111-111111111111';
  const patientId = '22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    dbMock.rowsByTable.clear();
    dbMock.calls.length = 0;
  });

  it('includes all 25 healthcare tables in backup payload and unwraps joined prescription/lab items', async () => {
    expect(HEALTHCARE_BACKUP_TABLES).toHaveLength(25);
    dbMock.rowsByTable.set('patients', [{ id: patientId, business_id: businessId, mrn: 'PAT-1' }]);
    dbMock.rowsByTable.set('prescription_items', [
      { id: 'pi-1', prescription_id: 'rx-1', medication_name: 'Amox', prescriptions: { business_id: businessId } },
    ]);
    dbMock.rowsByTable.set('lab_order_items', [
      { id: 'li-1', lab_order_id: 'lab-1', test_name: 'CBC', lab_orders: { business_id: businessId } },
    ]);

    const { manifest, data } = await buildJsonBackupPayload(businessId, 'Demo Clinic');

    for (const tbl of HEALTHCARE_BACKUP_TABLES) {
      expect(Object.prototype.hasOwnProperty.call(data, tbl)).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(manifest.tables, tbl)).toBe(true);
    }
    expect(data.patients).toHaveLength(1);
    expect(data.prescription_items[0]).toEqual({
      id: 'pi-1',
      prescription_id: 'rx-1',
      medication_name: 'Amox',
    });
    expect(data.lab_order_items[0]).toEqual({
      id: 'li-1',
      lab_order_id: 'lab-1',
      test_name: 'CBC',
    });

    const rxCall = dbMock.calls.find((c) => c.table === 'prescription_items');
    expect(rxCall?.selectArg).toContain('prescriptions!inner(business_id)');
    const labCall = dbMock.calls.find((c) => c.table === 'lab_order_items');
    expect(labCall?.selectArg).toContain('lab_orders!inner(business_id)');
  });

  it('builds a scoped GDPR/DSR patient data package keyed by businessId and patientId', async () => {
    dbMock.rowsByTable.set('patients', [{ id: patientId, business_id: businessId, mrn: 'PAT-1' }]);
    dbMock.rowsByTable.set('patient_visits', [{ id: 'v-1', business_id: businessId, patient_id: patientId }]);
    dbMock.rowsByTable.set('clinical_consultations', [{ id: 'c-1', business_id: businessId, patient_id: patientId }]);
    dbMock.rowsByTable.set('inpatient_care_logs', [
      { id: 'care-1', business_id: businessId, admission_id: 'adm-1', note: 'test note', patient_admissions: { patient_id: patientId } },
    ]);

    const pkg = await buildPatientDsrPackage(businessId, patientId);

    expect(pkg.manifest.businessId).toBe(businessId);
    expect(pkg.manifest.patientId).toBe(patientId);
    expect(pkg.patient).toEqual({ id: patientId, business_id: businessId, mrn: 'PAT-1' });
    expect(pkg.data.patient_visits).toHaveLength(1);
    expect(pkg.data.clinical_consultations).toHaveLength(1);
    expect(pkg.data.inpatient_care_logs).toEqual([
      { id: 'care-1', business_id: businessId, patient_id: patientId, note: 'test note' },
    ]);

    const careLogCall = dbMock.calls.find((c) => c.table === 'inpatient_care_logs');
    expect(careLogCall?.selectArg).toContain('patient_admissions!inner(patient_id)');
    expect(careLogCall?.eqs).toEqual([
      ['business_id', businessId],
      ['patient_admissions.patient_id', patientId],
    ]);

    const visitCall = dbMock.calls.find((c) => c.table === 'patient_visits');
    expect(visitCall?.eqs).toEqual([
      ['business_id', businessId],
      ['patient_id', patientId],
    ]);
  });
});
