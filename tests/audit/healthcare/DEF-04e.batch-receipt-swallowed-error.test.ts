import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-04e: createMedicationBatch must not silently swallow stock-movement and GL sync errors', () => {
  it('awaits syncBatchReceiptToStockAndGl without catching and discarding failures, and ships atomic receive_medication_batch RPC', () => {
    const src = readRepoFile('src/services/pharmacyService.ts');
    const fnStart = src.indexOf('export async function createMedicationBatch');
    const fnEnd = src.indexOf('async function resolvePharmacyAccounts');
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = src.slice(fnStart, fnEnd);

    expect(body).not.toMatch(/\.catch\(\(\)\s*=>\s*undefined\)/);
    expect(body).toMatch(/await\s+syncBatchReceiptToStockAndGl/);
    expect(body).toMatch(/receive_medication_batch/);
  });
});
