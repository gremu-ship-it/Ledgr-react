import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-04c: Insurance split billing must post insurer AR and sync claim settlement to claim.invoice_id', () => {
  it('finalizes split insurer invoice out of draft during submitInsuranceBilling', () => {
    const billingSrc = readRepoFile('src/pages/healthcare/BillingPage.tsx');
    const fnMatch = /const submitInsuranceBilling = async \(\) => \{([\s\S]*?)^\s{2}\};/m.exec(billingSrc);
    expect(fnMatch).not.toBeNull();
    // FAILS against current code: createInvoiceForVisit leaves insurer invoice in 'draft'
    expect(fnMatch?.[1]).toMatch(/createInvoiceReceivableEntry|status:\s*['"]sent['"]|finalize/);
  });

  it('updates claim.invoice_id payment/status when settleInsuranceClaim posts settlement GL', () => {
    const insuranceSrc = readRepoFile('src/services/insuranceService.ts');
    const fnStart = insuranceSrc.indexOf('export async function settleInsuranceClaim');
    const fnEnd = insuranceSrc.indexOf('export function generateClaimsExportCsv');
    const fnBody = insuranceSrc.slice(fnStart, fnEnd);

    // FAILS against current code: settleInsuranceClaim never updates invoices or calls recordPayment
    expect(fnBody).toMatch(/\.from\(['"]invoices['"]\)|recordPayment|record_invoice_payment/);
  });
});
