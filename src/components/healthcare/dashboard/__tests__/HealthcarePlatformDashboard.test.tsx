// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({
  currentBusiness: {
    role: 'owner',
    clinical_role: null as string | null,
    business: {
      id: 'biz-hc-1',
      name: 'Blantyre Medical Centre',
      base_currency: 'MWK',
      operating_models: ['HEALTHCARE'],
    },
  },
  canViewFinance: true,
  clinicalRole: null as string | null,
  getHealthcarePlatformDashboard: vi.fn(),
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => selector({ currentBusiness: mocks.currentBusiness }),
}));

vi.mock('@/hooks/usePermissions', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/usePermissions')>('@/hooks/usePermissions');
  return {
    ...actual,
    usePermissions: () => ({
      canViewFinance: mocks.canViewFinance,
      clinicalRole: mocks.clinicalRole,
      canWrite: true,
      canRead: true,
    }),
  };
});

vi.mock('@/hooks/useHealthcareRealtime', () => ({
  useHealthcareRealtime: vi.fn(),
}));

vi.mock('@/services/healthcareDashboardService', () => ({
  getHealthcarePlatformDashboard: mocks.getHealthcarePlatformDashboard,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <div style={{ width: 500, height: 240 }}>{children}</div>
    ),
  };
});

import { HealthcarePlatformDashboard } from '../HealthcarePlatformDashboard';

const sampleData = {
  generatedAt: '2026-12-02T12:00:00Z',
  windowDays: 30 as const,
  queue: {
    activeTotal: 9,
    byStage: [
      { stage: 'registered' as const, count: 2 },
      { stage: 'triaged' as const, count: 3 },
      { stage: 'with_doctor' as const, count: 2 },
      { stage: 'in_lab' as const, count: 1 },
      { stage: 'at_pharmacy' as const, count: 1 },
      { stage: 'in_billing' as const, count: 0 },
    ],
    byAcuity: [
      { acuity: 'emergency' as const, count: 1 },
      { acuity: 'urgent' as const, count: 2 },
      { acuity: 'priority' as const, count: 3 },
      { acuity: 'routine' as const, count: 3 },
    ],
    emergencyCount: 1,
    urgentCount: 2,
    avgTriageWaitMins: 11,
    avgTurnaroundMins: 48,
    encountersInWindow: 42,
    completedInWindow: 33,
  },
  dailyEncounters: [
    { date: '2026-12-01', label: 'Dec 1', outpatient: 10, telemedicine: 3, emergency: 1, followUp: 2, total: 16 },
    { date: '2026-12-02', label: 'Dec 2', outpatient: 12, telemedicine: 4, emergency: 1, followUp: 3, total: 20 },
  ],
  appointmentsToday: {
    total: 14,
    scheduled: 4,
    confirmed: 3,
    checkedIn: 5,
    completed: 2,
    noShow: 0,
  },
  inpatient: {
    totalWards: 2,
    totalBeds: 20,
    occupiedBeds: 14,
    availableBeds: 5,
    cleaningBeds: 1,
    occupancyPct: 70,
    activeAdmissions: 14,
    wards: [
      {
        id: 'w1',
        name: 'Maternity Ward',
        wardType: 'maternity',
        totalBeds: 10,
        occupiedBeds: 8,
        availableBeds: 2,
        cleaningBeds: 0,
        maintenanceBeds: 0,
        occupancyPct: 80,
      },
    ],
  },
  diagnostics: {
    openLabOrders: 4,
    criticalLabItems: 1,
    abnormalLabItems: 2,
    openRadiologyOrders: 2,
  },
  pharmacy: {
    pendingPrescriptions: 3,
    totalStockValue: 450000,
    expiringStockValue: 35000,
    expiringBatchCount: 2,
    expiredBatchCount: 0,
    lowStockBatchCount: 3,
  },
  claims: {
    totalClaims: 12,
    openClaimsCount: 4,
    openClaimsAmount: 240000,
    totalClaimed: 800000,
    totalApproved: 640000,
    totalDisallowed: 40000,
    rejectedCount: 1,
    byPayer: [
      {
        providerName: 'MASM',
        claimsCount: 8,
        claimedAmount: 500000,
        approvedAmount: 430000,
        disallowedAmount: 20000,
        rejectedCount: 0,
        rejectionRatePct: 0,
      },
    ],
  },
  commissions: {
    pendingAmount: 85000,
    settledAmount: 145000,
    pendingCount: 5,
    consultationAmount: 200000,
    labAmount: 90000,
    radiologyAmount: 60000,
    procedureAmount: 45000,
    accommodationAmount: 30000,
  },
  topDiagnoses: [{ label: 'J06.9 · Acute URI', count: 11 }],
  alerts: [
    {
      id: 'alert-emergency-queue',
      severity: 'critical' as const,
      kind: 'triage' as const,
      title: '1 emergency case(s) in active queue',
      detail: 'Immediate clinician & triage review required.',
      href: '/healthcare/triage',
    },
  ],
};

function renderDashboard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <HealthcarePlatformDashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => cleanup());

beforeEach(() => {
  mocks.currentBusiness.role = 'owner';
  mocks.currentBusiness.clinical_role = null;
  mocks.canViewFinance = true;
  mocks.clinicalRole = null;
  mocks.getHealthcarePlatformDashboard.mockResolvedValue(sampleData);
});

describe('HealthcarePlatformDashboard', () => {
  it('renders KPI cards, wards, HMO payer adjudication, alerts, and authorized stations', async () => {
    renderDashboard();

    expect(await screen.findByText('Blantyre Medical Centre — Platform Operations Dashboard')).toBeTruthy();
    expect(await screen.findByText('70%')).toBeTruthy();
    expect(screen.getByText('Maternity Ward')).toBeTruthy();
    expect(screen.getByText('MASM')).toBeTruthy();
    expect(screen.getByText('J06.9 · Acute URI')).toBeTruthy();
    expect(screen.getByText('1 emergency case(s) in active queue')).toBeTruthy();
    expect(screen.getByText('13 stations enabled for your role')).toBeTruthy();
  });

  it('refetches with the selected window when switching between 7d / 30d / 90d', async () => {
    renderDashboard();
    await waitFor(() => expect(mocks.getHealthcarePlatformDashboard).toHaveBeenCalledWith('biz-hc-1', 30));

    fireEvent.click(screen.getByRole('button', { name: '7d' }));
    await waitFor(() => expect(mocks.getHealthcarePlatformDashboard).toHaveBeenCalledWith('biz-hc-1', 7));
  });

  it('hides finance/HMO sections and narrows station launchpad for non-finance clinical roles', async () => {
    mocks.currentBusiness.role = 'staff';
    mocks.clinicalRole = 'nurse';
    mocks.canViewFinance = false;

    renderDashboard();

    await waitFor(() => {
      expect(screen.getByText('5 stations enabled for your role')).toBeTruthy();
    });

    expect(screen.queryByText('HMO / Medical Aid Adjudication by Payer')).toBeNull();
    expect(screen.queryByText('Patient Billing')).toBeNull();
    expect(screen.getByText('Nurse Triage')).toBeTruthy();
    expect(screen.getByText('Wards & Beds')).toBeTruthy();
  });
});
