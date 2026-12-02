import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const MIGRATION_PATH = 'supabase/migrations/20270112000000_healthcare_module_revisions.sql';
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('healthcare module revisions migration contract (20270112000000)', () => {
  it('adds clinical_role to business_users and keeps role enum untouched', () => {
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS clinical_role TEXT');
    expect(sql).toContain("'reception'");
    expect(sql).toContain("'pharmacist'");
    expect(sql).toContain("'medical_director'");
    expect(sql).not.toMatch(/ALTER TYPE\s+public\.user_role/i);
  });

  it('adds doctor fee category columns and links co-pay invoices on insurance_claims', () => {
    expect(sql).toContain('radiology_amount');
    expect(sql).toContain('procedure_amount');
    expect(sql).toContain('accommodation_amount');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS copay_invoice_id UUID');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.can_read_clinical_notes');
  });

  it('bridges dispense_prescription_item to perpetual stock_movements', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.dispense_prescription_item');
    expect(sql).toContain('INSERT INTO public.stock_movements');
    expect(sql).toContain("'dispensation'");
  });

  it('creates healthcare_appointments and extends inpatient_care_logs for MAR and vitals', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.healthcare_appointments');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS medication_name TEXT');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS vitals_snapshot JSONB');
    expect(sql).toContain("'medication_admin'");
    expect(sql).toContain("'vital_signs'");
  });

  it('enforces clinical-station RLS policies across clinical tables', () => {
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('can_access_healthcare_station');
    expect(sql).toContain('healthcare_appointments_select');
    expect(sql).toContain('healthcare_appointments_write');
  });
});
