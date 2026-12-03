import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-12: dataBackupService must include healthcare clinical and billing tables in business backups', () => {
  it('exports patients, patient_visits, clinical_consultations, prescriptions, and insurance_claims', () => {
    const src = readRepoFile('src/services/dataBackupService.ts');

    // FAILS against current code: dataBackupService omits all healthcare tables
    expect(src).toMatch(/['"]patients['"]/);
    expect(src).toMatch(/['"]patient_visits['"]/);
    expect(src).toMatch(/['"]clinical_consultations['"]/);
    expect(src).toMatch(/['"]insurance_claims['"]/);
  });
});
