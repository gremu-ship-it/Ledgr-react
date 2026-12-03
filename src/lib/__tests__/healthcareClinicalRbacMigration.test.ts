import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../../supabase/migrations/20270113000000_healthcare_clinical_rbac_and_invitations.sql',
);

const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('20270113000000_healthcare_clinical_rbac_and_invitations.sql contract', () => {
  it('adds clinical_role column and constraint to business_invitations', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS clinical_role TEXT/i);
    expect(sql).toContain('business_invitations_clinical_role_check');
  });

  it('updates R01 invitation trigger guard and acceptance RPC to preserve clinical_role', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.r01_guard_invitation_write()');
    expect(sql).toMatch(/new\.clinical_role IS DISTINCT FROM old\.clinical_role/i);
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.accept_invitation_membership(');
    expect(sql).toContain('inv.clinical_role');
  });

  it('expands can_access_healthcare_station for Phase 2-4 stations and switches remaining RLS policies', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.can_access_healthcare_station(');
    for (const station of [
      'procedure_read',
      'procedure_write',
      'inpatient_read',
      'inpatient_write',
      'billing_read',
      'billing_write',
      'commissions_read',
      'commissions_write',
    ]) {
      expect(sql).toContain(station);
    }

    for (const table of [
      'clinical_procedure_orders',
      'medication_batches',
      'dispensation_records',
      'lab_specimens',
      'hospital_wards',
      'hospital_beds',
      'patient_admissions',
      'bed_allocations',
      'insurance_providers',
      'insurance_claims',
      'insurance_claim_items',
      'doctor_fee_contracts',
      'doctor_fee_earnings',
    ]) {
      expect(sql).toContain(`ON public.${table}`);
    }
  });
});
