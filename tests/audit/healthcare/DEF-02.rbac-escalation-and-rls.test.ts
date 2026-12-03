import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePermissions } from '@/hooks/usePermissions';
import { useAppStore } from '@/store/useAppStore';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-02: Clinical RBAC must enforce least privilege in usePermissions and RLS', () => {
  beforeEach(() => {
    useAppStore.getState().reset();
  });

  it('must not escalate read-only viewer or auditor roles to canWrite=true when clinical_role is set', () => {
    type StoreBusinesses = Parameters<ReturnType<typeof useAppStore.getState>['setBusinesses']>[0];
    useAppStore.getState().setCurrentBusiness({
      business: { id: 'clinic-a', name: 'Clinic A', operating_models: ['HEALTHCARE'], plan_tier: 'enterprise' },
      role: 'viewer',
      clinical_role: 'reception',
    } as unknown as StoreBusinesses[number]);

    const { result } = renderHook(() => usePermissions());
    // FAILS against current code: usePermissions.ts:484-499 forces canWrite: true
    expect(result.current.canWrite).toBe(false);
  });

  it('must enforce triage_write on patient_visits_write instead of patients_write', () => {
    const rlsSql = readRepoFile('supabase/migrations/20270112000000_healthcare_module_revisions.sql');
    // FAILS against current code: patient_visits_write checks 'patients_write' instead of 'triage_write'
    expect(rlsSql).toMatch(/CREATE POLICY "patient_visits_write"[\s\S]*?triage_write/);
  });

  it('must deny clinical note read access to non-clinical accountant when clinical_role IS NULL', () => {
    const rlsSql = readRepoFile('supabase/migrations/20270112000000_healthcare_module_revisions.sql');
    const fnMatch = /CREATE OR REPLACE FUNCTION public\.can_read_clinical_notes[\s\S]*?\$\$;/m.exec(rlsSql);
    expect(fnMatch).not.toBeNull();
    // FAILS against current code: grants clinical note read to 'accountant' when clinical_role IS NULL
    expect(fnMatch?.[0]).not.toMatch(/'accountant'/);
  });
});
