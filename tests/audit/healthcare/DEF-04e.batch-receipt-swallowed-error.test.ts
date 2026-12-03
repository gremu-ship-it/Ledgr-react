import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-04e: receiveMedicationBatch must not silently swallow stock-movement and GL sync errors', () => {
  it('awaits syncBatchReceiptToStockAndGl without catching and discarding failures', () => {
    const src = readRepoFile('src/services/pharmacyService.ts');
    const fnStart = src.indexOf('export async function receiveMedicationBatch');
    const fnEnd = src.indexOf('async function resolvePharmacyAccounts');
    const body = src.slice(fnStart, fnEnd);

    // FAILS against current code: uses `void syncBatchReceiptToStockAndGl(...).catch(() => undefined)`
    expect(body).not.toMatch(/\.catch\(\(\)\s*=>\s*undefined\)/);
    expect(body).toMatch(/await\s+syncBatchReceiptToStockAndGl/);
  });
});
