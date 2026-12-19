import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-04b: createInvoiceForVisit uses atomic repository RPC and idempotency guard', () => {
  it('routes visit invoice creation through create_visit_invoice with the caller idempotency key', () => {
    const src = readRepoFile('src/services/healthcareService.ts');
    const start = src.indexOf('export async function createInvoiceForVisit');
    const end = src.indexOf('export interface FinalizeAndPayVisitInvoiceInput', start);
    const body = src.slice(start, end);

    expect(body).toMatch(/rpc\('create_visit_invoice'/);
    expect(body).toMatch(/p_client_key:\s*input\.clientKey\s*\?\?\s*null/);
    expect(body).toMatch(/p_is_copay:\s*Boolean\(input\.isCopay\)/);
  });
});
