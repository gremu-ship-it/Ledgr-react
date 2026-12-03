// @vitest-environment jsdom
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
    expect(result.current.canWrite).toBe(false);
  });

  it('must enforce triage_write on patient_visits vitals, triage fields, and clinical stage transitions', () => {
    const triggerSql = readRepoFile(
      'supabase/migrations/20270120000000_healthcare_triage_trigger_audit_and_force_rls.sql',
    );
    expect(triggerSql).toMatch(/CREATE TRIGGER trg_enforce_patient_visits_triage_write/i);
    expect(triggerSql).toMatch(/can_access_healthcare_station\(NEW\.business_id,\s*'triage_write'\)/i);
  });

  it('must deny clinical note read access to non-clinical accountant when clinical_role IS NULL', () => {
    const rlsSql = readRepoFile(
      'supabase/migrations/20270116000000_harden_healthcare_rbac_accountant_auditor.sql',
    );
    const fnMatch = /CREATE OR REPLACE FUNCTION public\.can_read_clinical_notes[\s\S]*?\$function\$;/m.exec(rlsSql);
    expect(fnMatch).not.toBeNull();
    // Only appears in comment explaining non-clinical roles are denied, never in a RETURN branch
    expect(fnMatch?.[0]).not.toMatch(/WHEN\s+'accountant'|IN\s*\([^)]*'accountant'/);
    expect(fnMatch?.[0]).toMatch(/RETURN false;\s*END;/);
  });
});
