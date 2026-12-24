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

  it('settles and reconciles a linked invoice inside the atomic settlement RPC', () => {
    const insuranceSrc = readRepoFile('src/services/insuranceService.ts');
    const fnStart = insuranceSrc.indexOf('export async function settleInsuranceClaim');
    const fnEnd = insuranceSrc.indexOf('export const CLAIM_CSV_HEADERS', fnStart);
    const fnBody = insuranceSrc.slice(fnStart, fnEnd);
    expect(fnBody).toMatch(/rpc\('settle_insurance_claim'/);
    expect(fnBody).toMatch(/p_business_id:\s*businessId/);
    expect(fnBody).toMatch(/p_claim_id:\s*claimId/);
    expect(fnBody).not.toMatch(/\.from\(['"]insurance_claims['"]\)/);

    const migration = readRepoFile('supabase/migrations/20270323000000_healthcare_claim_settlement_atomic_retry.sql');
    const settlementStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.settle_insurance_claim(');
    const settlementEnd = migration.indexOf('REVOKE ALL ON FUNCTION public.settle_insurance_claim', settlementStart);
    const settlementSql = migration.slice(settlementStart, settlementEnd);
    expect(settlementSql).toMatch(/v_invoice_id := COALESCE\(v_claim\.invoice_id,v_visit\.invoice_id\)/);
    expect(settlementSql).toMatch(/WHERE id=v_invoice_id AND business_id=p_business_id AND deleted_at IS NULL FOR UPDATE/);
    expect(settlementSql).toMatch(/UPDATE public\.insurance_claims[\s\S]*?settlement_request_hash=v_request_hash/);
    expect(settlementSql).toMatch(/UPDATE public\.invoices SET amount_paid=v_new_paid,status=v_new_inv_status/);
  });
});
