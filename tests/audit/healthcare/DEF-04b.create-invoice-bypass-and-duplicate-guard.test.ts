import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-04b: createInvoiceForVisit must guard against duplicate visit invoices and use atomic repository', () => {
  it('routes visit invoice creation through repos.invoice.createWithLines and guards existing visit.invoice_id', () => {
    const src = readRepoFile('src/services/healthcareService.ts');
    const start = src.indexOf('export async function createInvoiceForVisit');
    const end = src.indexOf('export interface FinalizeAndPayVisitInvoiceInput');
    const body = src.slice(start, end);

    // FAILS against current code: inserts directly into invoices/invoice_lines bypassing createWithLines
    expect(body).toMatch(/repos\.invoice\.createWithLines/);
    // FAILS against current code: does not refuse when visit.invoice_id already exists (for non-copay)
    expect(body).toMatch(/bill\.invoiceId|visit\.invoice_id/);
  });
});
