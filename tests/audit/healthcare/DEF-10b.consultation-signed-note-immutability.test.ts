import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-10b: Clinical consultations support signed-note lock and immutable addendum workflow', () => {
  it('defines signed lock status columns, immutability triggers, and addenda table across migrations', () => {
    const lockMigration = readRepoFile(
      'supabase/migrations/20270125000000_healthcare_consultation_signed_lock_and_addenda.sql',
    );
    expect(lockMigration).toMatch(/ALTER TABLE public\.clinical_consultations[\s\S]*?ADD COLUMN IF NOT EXISTS status text/);
    expect(lockMigration).toMatch(/ADD COLUMN IF NOT EXISTS signed_at timestamptz/);
    expect(lockMigration).toMatch(/ADD COLUMN IF NOT EXISTS signed_by uuid/);
    expect(lockMigration).toMatch(/CREATE TRIGGER trg_enforce_clinical_consultation_immutability[\s\S]*?BEFORE INSERT OR UPDATE OR DELETE ON public\.clinical_consultations/);
    expect(lockMigration).toMatch(/CREATE TABLE IF NOT EXISTS public\.clinical_consultation_addenda/);
    expect(lockMigration).toMatch(/ALTER TABLE public\.clinical_consultation_addenda FORCE ROW LEVEL SECURITY/);
    expect(lockMigration).toMatch(/CREATE TRIGGER trg_audit_clinical_consultation_addenda/);
  });

  it('prevents silent overwrites in saveConsultation and exposes sign + addendum helpers in service and UI', () => {
    const serviceSrc = readRepoFile('src/services/healthcareService.ts');
    const consultStart = serviceSrc.indexOf('export async function saveConsultation');
    const consultEnd = serviceSrc.indexOf('export async function getConsultationForVisit');
    const consultBody = serviceSrc.slice(consultStart, consultEnd);

    expect(consultBody).toMatch(/Signed clinical consultation note is locked and immutable/);
    expect(consultBody).toMatch(/export async function signConsultation/);
    expect(consultBody).toMatch(/export async function addConsultationAddendum/);

    const pageSrc = readRepoFile('src/pages/healthcare/ConsultationRoomPage.tsx');
    expect(pageSrc).toMatch(/signAndLockNote/);
    expect(pageSrc).toMatch(/appendAddendum/);
    expect(pageSrc).toMatch(/readOnly=\{!canWrite \|\| isSigned\}/);
  });
});
