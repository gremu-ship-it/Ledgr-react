// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import en from '@/i18n/locales/en.json';
import { useAppStore } from '@/store/useAppStore';

const mocks = vi.hoisted(() => ({ getDashboard: vi.fn() }));
vi.mock('@/dal/repositories/ManufacturingDashboardRepository', () => ({ getManufacturingDashboard: mocks.getDashboard }));
vi.mock('react-i18next', async () => {
  const translations = (await import('@/i18n/locales/en.json')).default as unknown as Record<string, unknown>;
  const lookup = (key: string): unknown => key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], translations);
  return { useTranslation: () => ({ t: (key: string) => { const value = lookup(key); return typeof value === 'string' ? value : key; } }) };
});
import ManufacturingQualityPage from '@/pages/manufacturing/ManufacturingQualityPage';

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><ManufacturingQualityPage /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ currentBusiness: { role: 'owner', business: { id: '30000000-0000-4000-8000-000000000001', name: 'Chirwa Engineering', operating_models: ['MANUFACTURING'] } } as never });
  mocks.getDashboard.mockResolvedValue({
    metrics: { total_output_this_period: 90, total_scrap_this_period: 10, avg_yield_pct: 90 },
    previousMetrics: { total_output_this_period: 80 },
    throughput: [],
    yieldByProduct: [
      { product_id: 'p1', product_name: 'Steel Frame', total_output: 90, total_scrap: 10, yield_pct: 90, work_order_count: 3 },
      { product_id: 'p2', product_name: 'Bracket', total_output: 30, total_scrap: 12, yield_pct: 71.4, work_order_count: 2 },
    ],
    wipAging: [], costVariance: [], productionSummary: [],
  });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ currentBusiness: null as never });
});

describe('ManufacturingQualityPage', () => {
  it('shows production quality signals and flags products below the review threshold', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: en.manufacturing.qualityWorkspace.title })).toBeTruthy();
    expect(screen.getAllByText('90%').length).toBeGreaterThan(0);
    expect(screen.getByText('10%')).toBeTruthy();
    expect(screen.getByText('Bracket')).toBeTruthy();
    expect(screen.getByText(en.manufacturing.qualityWorkspace.review)).toBeTruthy();
    expect(screen.getByText(/not yet a formal quality-management system/)).toBeTruthy();
  });

  it('provides working workspace destinations', async () => {
    renderPage();
    expect(await screen.findByRole('link', { name: /Overview/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Production/ }).getAttribute('href')).toBe('/manufacturing/production');
    expect(screen.getByRole('link', { name: /Machines/ }).getAttribute('href')).toBe('/manufacturing/work-centres');
    expect(screen.getByRole('link', { name: /Inventory/ }).getAttribute('href')).toBe('/manufacturing/inventory');
  });
});
