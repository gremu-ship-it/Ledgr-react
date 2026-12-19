import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-04c: Insurance split billing is atomic and claim settlement is RPC-backed', () => {
  it('submits insurer invoice and claim together through create_insurance_visit_billing', () => {
    const service = readRepoFile('src/services/healthcareService.ts');
    const start = service.indexOf('export async function createInsuranceVisitBilling');
    const end = service.indexOf('export interface FinalizeAndPayVisitInvoiceInput', start);
    const body = service.slice(start, end);
    expect(body).toMatch(/rpc\('create_insurance_visit_billing'/);
    expect(body).toMatch(/p_finalize_insurer:\s*true/);
    expect(body).toMatch(/p_claim:/);

    const migration = readRepoFile('supabase/migrations/20270317000000_healthcare_atomic_visit_billing.sql');
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.create_insurance_visit_billing/);
    expect(migration).toMatch(/finalize_visit_invoice\(p_business_id/);
  });

  it('settles claims through the atomic settlement RPC when an invoice is linked', () => {
    const insuranceSrc = readRepoFile('src/services/insuranceService.ts');
    const fnStart = insuranceSrc.indexOf('export async function settleInsuranceClaim');
    const fnEnd = insuranceSrc.indexOf('export function generateClaimsExportCsv', fnStart);
    const fnBody = insuranceSrc.slice(fnStart, fnEnd);
    expect(fnBody).toMatch(/if \(row\.invoice_id\)/);
    expect(fnBody).toMatch(/rpc\('settle_insurance_claim'/);
    expect(fnBody).toMatch(/p_claim_id:\s*claimId/);
  });
});
