import { describe, expect, it } from 'vitest';
import { assertPrescriptionSafetyConfirmed } from '@/services/healthcareService';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-10a: ConsultationRoomPage and saveVisitPrescription enforce allergy and drug interaction overrides', () => {
  it('blocks saving/prescribing in ConsultationRoomPage when allergyWarnings or interactionWarnings exist without explicit confirmation and reason', () => {
    const consultationSrc = readRepoFile('src/pages/healthcare/ConsultationRoomPage.tsx');
    const saveStart = consultationSrc.indexOf('const save = async');
    const saveEnd = consultationSrc.indexOf('return (', saveStart);
    expect(saveStart).toBeGreaterThan(-1);
    expect(saveEnd).toBeGreaterThan(saveStart);
    const saveBody = consultationSrc.slice(saveStart, saveEnd);

    expect(saveBody).toMatch(/allergyWarnings\.length\s*>\s*0\s*&&\s*!allergyConfirmed/);
    expect(saveBody).toMatch(/interactionWarnings\.length\s*>\s*0\s*&&\s*!interactionConfirmed/);
    expect(saveBody).toMatch(/safetyOverrideReason\.trim\(\)/);
    expect(saveBody).toContain('allergyConfirmed');
    expect(saveBody).toContain('interactionConfirmed');
  });

  it('rejects allergy and interaction overrides unless confirmed with a clinical reason', () => {
    expect(() =>
      assertPrescriptionSafetyConfirmed(['Amoxicillin 500mg'], {
        patientAllergies: ['Penicillin'],
      }),
    ).toThrow(/allergy conflict/i);

    expect(() =>
      assertPrescriptionSafetyConfirmed(['Warfarin 5mg', 'Ibuprofen 400mg'], {
        patientAllergies: [],
      }),
    ).toThrow(/drug interaction/i);

    expect(() =>
      assertPrescriptionSafetyConfirmed(['Amoxicillin 500mg'], {
        patientAllergies: ['Penicillin'],
        allergyConfirmed: true,
        overrideReason: '  ',
      }),
    ).toThrow(/override justification/i);

    const allowed = assertPrescriptionSafetyConfirmed(['Amoxicillin 500mg'], {
      patientAllergies: ['Penicillin'],
      allergyConfirmed: true,
      overrideReason: 'Desensitisation protocol supervised in HDU',
    });
    expect(allowed.overrideSummary).toContain('Safety Override Confirmed');
    expect(allowed.overrideSummary).toContain('Desensitisation protocol');
  });
});
