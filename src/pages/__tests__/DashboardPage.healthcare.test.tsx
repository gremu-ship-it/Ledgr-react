// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  capabilities: {
    construction: false,
    manufacturing: false,
    healthcare: false,
    inventory: false,
  } as Record<string, boolean>,
  currentBusiness: {
    role: 'owner',
    business: {
      id: 'biz-1',
      name: 'Queen Elizabeth Clinic',
      base_currency: 'MWK',
      operating_models: ['HEALTHCARE'] as string[],
    },
  },
}));

vi.mock('@/hooks/useCapability', () => ({
  useCapability: (cap: string) => mocks.capabilities[cap] ?? false,
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => selector({ currentBusiness: mocks.currentBusiness }),
}));

vi.mock('@/components/dashboard/ExecutiveHealthStrip', () => ({
  ExecutiveHealthStrip: () => <div data-testid="executive-health-strip" />,
}));

vi.mock('@/components/dashboard/DashboardFreshnessToolbar', () => ({
  DashboardFreshnessToolbar: () => <div data-testid="dashboard-freshness-toolbar" />,
}));

vi.mock('@/components/dashboard/ActionableExceptions', () => ({
  ActionableExceptions: () => <div data-testid="actionable-exceptions" />,
}));

vi.mock('@/components/dashboard/DashboardVerticalModules', () => ({
  DashboardVerticalModules: () => <div data-testid="dashboard-vertical-modules" />,
}));

vi.mock('@/components/construction/dashboard/ConstructionDashboard', () => ({
  ConstructionDashboard: () => <div data-testid="construction-dashboard" />,
}));

vi.mock('@/pages/manufacturing/ManufacturingDashboardPage', () => ({
  ManufacturingDashboardPage: () => <div data-testid="manufacturing-dashboard" />,
}));

vi.mock('@/components/healthcare/dashboard/HealthcarePlatformDashboard', () => ({
  HealthcarePlatformDashboard: () => <div data-testid="healthcare-platform-dashboard" />,
}));

vi.mock('@/components/mobile/MobileDashboard', () => ({
  MobileDashboard: () => <div data-testid="mobile-dashboard" />,
}));

import { DashboardPage } from '@/pages/DashboardPage';

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => cleanup());

beforeEach(() => {
  Object.assign(mocks.capabilities, {
    construction: false,
    manufacturing: false,
    healthcare: false,
    inventory: false,
  });
  mocks.currentBusiness.business.operating_models = ['HEALTHCARE'];
});

describe('DashboardPage healthcare vertical routing', () => {
  it('renders HealthcarePlatformDashboard when HEALTHCARE operating model is active', () => {
    renderPage();
    expect(screen.getByTestId('healthcare-platform-dashboard')).toBeTruthy();
    expect(screen.getByTestId('dashboard-freshness-toolbar')).toBeTruthy();
    expect(screen.queryByTestId('construction-dashboard')).toBeNull();
    expect(screen.queryByTestId('manufacturing-dashboard')).toBeNull();
  });

  it('renders HealthcarePlatformDashboard case-insensitively for lowercase healthcare operating model', () => {
    mocks.currentBusiness.business.operating_models = ['healthcare'];
    renderPage();
    expect(screen.getByTestId('healthcare-platform-dashboard')).toBeTruthy();
  });
});
