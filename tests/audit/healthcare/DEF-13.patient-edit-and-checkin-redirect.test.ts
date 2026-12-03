import { describe, expect, it } from 'vitest';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-13: PatientsPage must provide patient editing and avoid routing reception check-in to /healthcare/consultation', () => {
  it('exposes an updatePatient edit flow and avoids forcing checkIn straight to /healthcare/consultation', () => {
    const serviceSrc = readRepoFile('src/services/healthcareService.ts');
    const pageSrc = readRepoFile('src/pages/healthcare/PatientsPage.tsx');

    // FAILS against current code: no updatePatient function or edit action in PatientsPage
    expect(serviceSrc).toMatch(/export async function updatePatient/);
    // FAILS against current code: navigates clinic check-in directly to /healthcare/consultation (denies reception)
    expect(pageSrc).not.toMatch(/\/healthcare\/consultation\?visitId=/);
  });
});
