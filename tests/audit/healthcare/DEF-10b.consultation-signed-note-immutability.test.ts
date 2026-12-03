import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-10b: Clinical consultations must support signed-note lock and immutable addendum workflow', () => {
  it('defines signed lock status columns on clinical_consultations and prevents silent overwrites', () => {
    const schemaSql = readRepoFile('supabase/migrations/20261229000000_healthcare_clinic_foundation.sql');
    const serviceSrc = readRepoFile('src/services/healthcareService.ts');
    const consultStart = serviceSrc.indexOf('export async function saveConsultation');
    const consultEnd = serviceSrc.indexOf('export async function getConsultationForVisit');
    const consultBody = serviceSrc.slice(consultStart, consultEnd);

    // FAILS against current code: clinical_consultations has no signed_at/status lock and updates in place
    expect(schemaSql).toMatch(/clinical_consultations[\s\S]*?(signed_at|is_signed|status\s+text)/);
    expect(consultBody).toMatch(/signed|addendum|locked/i);
  });
});
