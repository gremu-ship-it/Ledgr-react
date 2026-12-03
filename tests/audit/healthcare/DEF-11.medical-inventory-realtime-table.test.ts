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

  it('DEF-18a: ships an idempotent DO-block supabase_realtime publication migration for healthcare tables', () => {
    const sql = readRepoFile(
      'supabase/migrations/20270126000000_healthcare_realtime_publication_and_tax_config.sql',
    );
    expect(sql).toMatch(/pg_publication\s+WHERE\s+pubname\s*=\s*'supabase_realtime'/i);
    expect(sql).toMatch(/pg_publication_tables/i);
    expect(sql).toMatch(/ALTER PUBLICATION supabase_realtime ADD TABLE public\.%I/i);
    expect(sql).toContain("'medication_batches'");
    expect(sql).toContain("'stock_movements'");
    expect(sql).toContain("'products'");
  });
});
