import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-03: Healthcare schema and visit invoicing must enforce multi-site branch_id isolation', () => {
  it('defines branch_id on healthcare operational tables (visits, wards, batches, appointments)', () => {
    const migrations = [
      'supabase/migrations/20261229000000_healthcare_clinic_foundation.sql',
      'supabase/migrations/20261230000000_healthcare_pharmacy_and_lab.sql',
      'supabase/migrations/20270102000000_healthcare_inpatient_and_wards.sql',
      'supabase/migrations/20270111000000_healthcare_departments_wards_cost_centres.sql',
      'supabase/migrations/20270112000000_healthcare_module_revisions.sql',
      'supabase/migrations/20270113000000_healthcare_clinical_rbac_and_invitations.sql',
    ]
      .map(readRepoFile)
      .join('\n');

    // FAILS against current code: zero branch_id columns exist on healthcare tables
    expect(migrations).toMatch(/patient_visits[\s\S]*branch_id\s+uuid/i);
    expect(migrations).toMatch(/hospital_wards[\s\S]*branch_id\s+uuid/i);
    expect(migrations).toMatch(/medication_batches[\s\S]*branch_id\s+uuid/i);
  });

  it('populates branch_id when creating an invoice from a clinic visit', () => {
    const src = readRepoFile('src/services/healthcareService.ts');
    const createFn = /export async function createInvoiceForVisit[\s\S]*?\.from\('invoices'\)[\s\S]*?\.insert\(\{([\s\S]*?)\}\)/m.exec(src);
    expect(createFn).not.toBeNull();
    // FAILS against current code: invoices.insert omits branch_id
    expect(createFn?.[1]).toMatch(/\bbranch_id\s*:/);
  });
});
