import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-04e: medication batch receipt uses the atomic stock and GL RPC', () => {
  it('propagates receive_medication_batch errors instead of swallowing them', () => {
    const src = readRepoFile('src/services/pharmacyService.ts');
    const fnStart = src.indexOf('export async function createMedicationBatch');
    const nextExport = src.indexOf('\nexport async function ', fnStart + 1);
    const fnEnd = nextExport === -1 ? src.length : nextExport;
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = src.slice(fnStart, fnEnd);

    expect(body).not.toMatch(/\.catch\(\(\)\s*=>\s*undefined\)/);
    expect(body).toMatch(/rpc\('receive_medication_batch'/);
    expect(body).toMatch(/if \(error\) throw error/);
  });
});
