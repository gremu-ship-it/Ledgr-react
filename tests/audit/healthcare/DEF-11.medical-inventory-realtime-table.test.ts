import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-11: MedicalInventoryStation must subscribe realtime to valid inventory tables (not "pharmacy")', () => {
  it('subscribes to medication_batches / stock_movements / products instead of non-existent table pharmacy', () => {
    const src = readRepoFile('src/pages/healthcare/MedicalInventoryStation.tsx');
    const hookCall = /useHealthcareRealtime\(([^)]+)\)/.exec(src);
    expect(hookCall).not.toBeNull();

    // FAILS against current code: passes ['pharmacy'] (no public.pharmacy table exists)
    expect(hookCall?.[1]).not.toMatch(/['"]pharmacy['"]/);
    expect(hookCall?.[1]).toMatch(/medication_batches|stock_movements/);
  });
});
