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
      'supabase/migrations/20270124000000_healthcare_multi_site_branch_isolation.sql',
    ].map(readRepoFile).join('\n');

    expect(migrations).toMatch(/patient_visits[\s\S]*branch_id\s+uuid/i);
    expect(migrations).toMatch(/hospital_wards[\s\S]*branch_id\s+uuid/i);
    expect(migrations).toMatch(/medication_batches[\s\S]*branch_id\s+uuid/i);
    expect(migrations).toMatch(/can_access_healthcare_branch/i);
  });

  it('passes the visit branch to the atomic create_visit_invoice RPC', () => {
    const src = readRepoFile('src/services/healthcareService.ts');
    const start = src.indexOf('export async function createInvoiceForVisit');
    const end = src.indexOf('export interface FinalizeAndPayVisitInvoiceInput', start);
    const body = src.slice(start, end);
    expect(body).toMatch(/branch_id:\s*input\.branchId\s*\?\?\s*bill\.branchId\s*\?\?\s*null/);
    expect(body).toMatch(/rpc\('create_visit_invoice'/);
    expect(body).toMatch(/p_invoice:\s*invoiceHeader/);
  });
});
