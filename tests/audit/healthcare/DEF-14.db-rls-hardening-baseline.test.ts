import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-14: Healthcare tables should enforce FORCE ROW LEVEL SECURITY in migrations', () => {
  it('enables FORCE ROW LEVEL SECURITY on core PHI tables (patients, clinical_consultations)', () => {
    const healthcareSql = [
      'supabase/migrations/20261229000000_healthcare_clinic_foundation.sql',
      'supabase/migrations/20270112000000_healthcare_module_revisions.sql',
      'supabase/migrations/20270113000000_healthcare_clinical_rbac_and_invitations.sql',
    ]
      .map(readRepoFile)
      .join('\n');

    // FAILS against current code: 0 tables use FORCE ROW LEVEL SECURITY (confirmed by docs/production-readiness-audit.md)
    expect(healthcareSql).toMatch(/ALTER TABLE public\.patients FORCE ROW LEVEL SECURITY/i);
    expect(healthcareSql).toMatch(/ALTER TABLE public\.clinical_consultations FORCE ROW LEVEL SECURITY/i);
  });
});
