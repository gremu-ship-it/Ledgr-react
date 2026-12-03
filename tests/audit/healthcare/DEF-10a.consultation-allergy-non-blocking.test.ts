import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-10a: ConsultationRoomPage must require confirmation/override before prescribing an allergy or interaction conflict', () => {
  it('blocks saving/prescribing when allergyWarnings or drugInteractions exist without explicit acknowledgement', () => {
    const consultationSrc = readRepoFile('src/pages/healthcare/ConsultationRoomPage.tsx');
    const saveStart = consultationSrc.indexOf('const handleSaveConsultation');
    const saveEnd = consultationSrc.indexOf('const handleOrderLab');
    const saveBody = consultationSrc.slice(saveStart, saveEnd > saveStart ? saveEnd : saveStart + 2500);

    // FAILS against current code: DispensePrescriptionModal enforces allergyConfirmed,
    // whereas ConsultationRoomPage only displays passive warning banners and saves anyway.
    expect(saveBody).toMatch(/allergyConfirmed|interactionConfirmed|allergyWarnings\.length\s*>\s*0/);
  });
});
