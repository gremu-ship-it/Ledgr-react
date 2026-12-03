// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getClinicalRoleConfig, normalizeClinicalRole } from '@/lib/healthcare/roles';
import type { ClinicalRole } from '@/types/healthcare';

const mockState = vi.hoisted(() => ({
  role: 'viewer' as string,
  clinicalRole: null as string | null,
  businessType: 'clinic' as string,
  orgCapabilities: [] as string[],
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      currentBusiness: {
        role: mockState.role,
        clinical_role: mockState.clinicalRole,
        business: {
          id: 'biz-hc-1',
          business_type: mockState.businessType,
          healthcare_enabled: true,
        },
        orgCapabilities: mockState.orgCapabilities,
      },
    }),
}));

import {
  getHomePathForRole,
  isHealthcarePathAllowedForRole,
  isPathAllowedForRole,
  usePermissions,
} from '../usePermissions';

afterEach(() => {
  mockState.role = 'viewer';
  mockState.clinicalRole = null;
  mockState.businessType = 'clinic';
  mockState.orgCapabilities = [];
});

describe('Healthcare Clinical Role RBAC', () => {
  it('normalizes doctor/physician aliases to clinician', () => {
    expect(normalizeClinicalRole('doctor')).toBe('clinician');
    expect(normalizeClinicalRole('Doctor')).toBe('clinician');
    expect(normalizeClinicalRole('physician')).toBe('clinician');
    expect(normalizeClinicalRole('md')).toBe('clinician');
    expect(normalizeClinicalRole('lab_tech')).toBe('lab_tech');
    expect(normalizeClinicalRole('invalid_role')).toBeNull();
  });

  it('scopes doctor/clinician permissions even if base role was viewer/supervisor', () => {
    mockState.role = 'supervisor';
    mockState.clinicalRole = 'doctor';

    const { result } = renderHook(() => usePermissions());
    expect(result.current.clinicalRole).toBe('clinician');
    expect(result.current.canWrite).toBe(true);
    expect(result.current.canReadClinicalNotes).toBe(true);
    expect(result.current.canWriteClinicalNotes).toBe(true);
    expect(result.current.canViewFinance).toBe(false);
    expect(result.current.canViewPayroll).toBe(false);
    expect(result.current.canManageUsers).toBe(false);
  });

  it('grants nurse clinical read and ward inventory without consultation note write or finance access', () => {
    mockState.role = 'supervisor';
    mockState.clinicalRole = 'nurse';

    const { result } = renderHook(() => usePermissions());
    expect(result.current.clinicalRole).toBe('nurse');
    expect(result.current.canWrite).toBe(true);
    expect(result.current.canReadClinicalNotes).toBe(true);
    expect(result.current.canWriteClinicalNotes).toBe(false);
    expect(result.current.canViewFinance).toBe(false);
    expect(result.current.canViewInventory).toBe(true);
  });

  it('grants pharmacist inventory visibility and prescription read without clinical note write or accounting', () => {
    mockState.role = 'supervisor';
    mockState.clinicalRole = 'pharmacist';

    const { result } = renderHook(() => usePermissions());
    expect(result.current.canWrite).toBe(true);
    expect(result.current.canReadClinicalNotes).toBe(true);
    expect(result.current.canWriteClinicalNotes).toBe(false);
    expect(result.current.canViewInventory).toBe(true);
    expect(result.current.canViewFinance).toBe(false);
  });

  it('grants billing_clerk clinic finance and reports without clinical notes write', () => {
    mockState.role = 'accountant';
    mockState.clinicalRole = 'billing_clerk';

    const { result } = renderHook(() => usePermissions());
    expect(result.current.canWrite).toBe(true);
    expect(result.current.canReadClinicalNotes).toBe(false);
    expect(result.current.canWriteClinicalNotes).toBe(false);
    expect(result.current.canViewFinance).toBe(true);
    expect(result.current.canViewReports).toBe(true);
    expect(result.current.canViewPayroll).toBe(false);
  });

  it('grants medical_director full clinical notes, finance, and reports without owner-only flags', () => {
    mockState.role = 'accountant';
    mockState.clinicalRole = 'medical_director';

    const { result } = renderHook(() => usePermissions());
    expect(result.current.canWrite).toBe(true);
    expect(result.current.canReadClinicalNotes).toBe(true);
    expect(result.current.canWriteClinicalNotes).toBe(true);
    expect(result.current.canViewFinance).toBe(true);
    expect(result.current.canViewReports).toBe(true);
    expect(result.current.canManageBilling).toBe(false);
    expect(result.current.canManageUsers).toBe(false);
  });

  it('preserves full owner privileges when owner assigns themselves a clinical role', () => {
    mockState.role = 'owner';
    mockState.clinicalRole = 'clinician';

    const { result } = renderHook(() => usePermissions());
    expect(result.current.clinicalRole).toBe('clinician');
    expect(result.current.canManageUsers).toBe(true);
    expect(result.current.canManageBilling).toBe(true);
    expect(result.current.canViewFinance).toBe(true);
    expect(result.current.canViewPayroll).toBe(true);
    expect(result.current.canWriteClinicalNotes).toBe(true);
  });

  it('routes and restricts each clinical role to its designated clinic stations', () => {
    const expectations: Array<{
      clinicalRole: ClinicalRole;
      home: string;
      allowed: string[];
      denied: string[];
    }> = [
      {
        clinicalRole: 'reception',
        home: '/healthcare/patients',
        allowed: ['/healthcare', '/healthcare/patients'],
        denied: ['/healthcare/consultation', '/healthcare/lab', '/healthcare/pharmacy', '/healthcare/billing', '/accounts', '/payroll'],
      },
      {
        clinicalRole: 'nurse',
        home: '/healthcare/triage',
        allowed: ['/healthcare', '/healthcare/triage', '/healthcare/patients', '/healthcare/wards', '/healthcare/admissions'],
        denied: ['/healthcare/consultation', '/healthcare/lab', '/healthcare/pharmacy', '/healthcare/billing', '/accounts', '/payroll'],
      },
      {
        clinicalRole: 'clinician',
        home: '/healthcare/consultation',
        allowed: ['/healthcare', '/healthcare/consultation', '/healthcare/telemedicine', '/healthcare/admissions', '/healthcare/triage'],
        denied: ['/healthcare/pharmacy', '/healthcare/billing', '/accounts', '/payroll', '/settings'],
      },
      {
        clinicalRole: 'lab_tech',
        home: '/healthcare/lab',
        allowed: ['/healthcare', '/healthcare/lab', '/healthcare/patients'],
        denied: ['/healthcare/consultation', '/healthcare/radiology', '/healthcare/pharmacy', '/healthcare/billing', '/accounts'],
      },
      {
        clinicalRole: 'radiologist',
        home: '/healthcare/radiology',
        allowed: ['/healthcare', '/healthcare/radiology', '/healthcare/patients'],
        denied: ['/healthcare/consultation', '/healthcare/lab', '/healthcare/pharmacy', '/healthcare/billing'],
      },
      {
        clinicalRole: 'pharmacist',
        home: '/healthcare/pharmacy',
        allowed: ['/healthcare', '/healthcare/pharmacy', '/healthcare/inventory', '/healthcare/catalogue'],
        denied: ['/healthcare/consultation', '/healthcare/lab', '/healthcare/billing', '/accounts', '/payroll'],
      },
      {
        clinicalRole: 'billing_clerk',
        home: '/healthcare/billing',
        allowed: ['/healthcare', '/healthcare/billing', '/healthcare/insurance', '/healthcare/doctor-fees'],
        denied: ['/healthcare/consultation', '/healthcare/triage', '/healthcare/lab', '/healthcare/pharmacy', '/payroll'],
      },
      {
        clinicalRole: 'medical_director',
        home: '/healthcare',
        allowed: ['/healthcare', '/healthcare/consultation', '/healthcare/billing', '/healthcare/doctor-fees', '/dashboard', '/reports'],
        denied: ['/payroll'],
      },
    ];

    for (const item of expectations) {
      const cfg = getClinicalRoleConfig(item.clinicalRole);
      expect(cfg?.homePath).toBe(item.home);
      expect(getHomePathForRole('supervisor', undefined, item.clinicalRole)).toBe(item.home);

      for (const path of item.allowed) {
        expect(isPathAllowedForRole('supervisor', path, item.clinicalRole), `${item.clinicalRole} -> ${path}`).toBe(true);
      }
      for (const path of item.denied) {
        expect(isPathAllowedForRole('supervisor', path, item.clinicalRole), `${item.clinicalRole} !-> ${path}`).toBe(false);
      }
    }

    // Healthcare sub-route helper also enforces clinical role scoping
    expect(isHealthcarePathAllowedForRole('supervisor', '/healthcare/pharmacy', 'pharmacist')).toBe(true);
    expect(isHealthcarePathAllowedForRole('supervisor', '/healthcare/consultation', 'pharmacist')).toBe(false);
    // Owner keeps full access across stations regardless of clinical role
    expect(isHealthcarePathAllowedForRole('owner', '/healthcare/billing', 'clinician')).toBe(true);
  });

  it('does not escalate read-only viewer or auditor base roles to canWrite even when clinical_role is set', () => {
    for (const roRole of ['viewer', 'auditor'] as const) {
      mockState.role = roRole;
      mockState.clinicalRole = 'reception';
      const { result } = renderHook(() => usePermissions());
      expect(result.current.canWrite).toBe(false);
      expect(result.current.canWriteClinicalNotes).toBe(false);
    }
  });
});
