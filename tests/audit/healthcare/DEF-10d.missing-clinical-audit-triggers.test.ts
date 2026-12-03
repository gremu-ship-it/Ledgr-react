import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-10d: Healthcare clinical tables must attach audit_log triggers', () => {
  it('attaches trg_audit_* triggers to patients, patient_visits, clinical_consultations, prescriptions, lab_orders, and insurance_claims', () => {
    const healthcareSql = [
      'supabase/migrations/20261229000000_healthcare_clinic_foundation.sql',
      'supabase/migrations/20261230000000_healthcare_pharmacy_and_lab.sql',
      'supabase/migrations/20261231000000_healthcare_insurance_and_commissions.sql',
      'supabase/migrations/20270102000000_healthcare_inpatient_and_wards.sql',
      'supabase/migrations/20270103000000_hospital_clinical_flow_radiology_telemedicine.sql',
      'supabase/migrations/20270112000000_healthcare_module_revisions.sql',
      'supabase/migrations/20270113000000_healthcare_clinical_rbac_and_invitations.sql',
      'supabase/migrations/20270120000000_healthcare_triage_trigger_audit_and_force_rls.sql',
    ]
      .map(readRepoFile)
      .join('\n');

    expect(healthcareSql).toMatch(/CREATE TRIGGER trg_audit_patients/i);
    expect(healthcareSql).toMatch(/CREATE TRIGGER trg_audit_patient_visits/i);
    expect(healthcareSql).toMatch(/CREATE TRIGGER trg_audit_clinical_consultations/i);
    expect(healthcareSql).toMatch(/CREATE TRIGGER trg_audit_prescriptions/i);
    expect(healthcareSql).toMatch(/CREATE TRIGGER trg_audit_lab_orders/i);
    expect(healthcareSql).toMatch(/CREATE TRIGGER trg_audit_insurance_claims/i);
  });
});
