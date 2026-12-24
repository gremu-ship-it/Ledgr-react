// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HealthcareInventorySnapshot } from '@/services/healthcareInventoryService';

const mockSnapshot: HealthcareInventorySnapshot = {
  items: [
    {
      item: {
        id: 'drug-1',
        business_id: 'biz-1',
        name: 'Amoxicillin 500mg',
        kind: 'drug',
        product_type: 'good',
        sku: 'AMX-500',
        strength: '500mg',
        dosage_form: 'Capsule',
        description: null,
        unit_of_measure: 'capsule',
        sale_price: 500,
        purchase_price: 200,
        track_inventory: true,
        reorder_level: 50,
        department_id: null,
        is_active: true,
        is_dispensable: true,
        created_at: '2026-12-01T00:00:00Z',
      },
      onHand: 120,
      unitCost: 200,
      totalValue: 24000,
      nearestExpiry: '2027-06-30',
      batchCount: 1,
      nearExpiryBatchCount: 0,
      expiredBatchCount: 0,
      locationBreakdown: [],
      status: 'in_stock',
    },
    {
      item: {
        id: 'sup-1',
        business_id: 'biz-1',
        name: 'Sterile Examination Gloves',
        kind: 'supply',
        product_type: 'good',
        sku: 'GLV-M',
        strength: null,
        dosage_form: null,
        description: null,
        unit_of_measure: 'box',
        sale_price: 4500,
        purchase_price: 3000,
        track_inventory: true,
        reorder_level: 10,
        department_id: null,
        is_active: true,
        is_dispensable: false,
        created_at: '2026-12-01T00:00:00Z',
      },
      onHand: 6,
      unitCost: 3000,
      totalValue: 18000,
      nearestExpiry: null,
      batchCount: 0,
      nearExpiryBatchCount: 0,
      expiredBatchCount: 0,
      locationBreakdown: [
        { locationId: 'loc-1', locationName: 'Main Clinic Store', quantity: 6 },
      ],
      status: 'low_stock',
    },
  ],
  batches: [
    {
      id: 'b-1',
      business_id: 'biz-1',
      product_id: 'drug-1',
      medication_name: 'Amoxicillin 500mg',
      batch_number: 'AMX-2026-01',
      supplier_name: 'MedSupply MW',
      expiry_date: '2027-06-30',
      received_date: '2026-12-01',
      quantity_received: 120,
      quantity_on_hand: 120,
      unit_cost: 200,
      storage_location: 'Pharmacy Dispensary',
      notes: null,
      created_by: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    },
  ],
  locations: [
    {
      id: 'loc-1',
      business_id: 'biz-1',
      name: 'Main Clinic Store',
      code: 'CLINIC-MAIN',
      branch_id: null,
      project_id: null,
      location_type: 'warehouse',
      is_default: true,
      is_active: true,
      created_at: '2026-12-01T00:00:00Z',
    },
  ],
  movements: [
    {
      id: 'mov-1',
      productId: 'sup-1',
      productName: 'Sterile Examination Gloves',
      productSku: 'GLV-M',
      locationId: 'loc-1',
      locationName: 'Main Clinic Store',
      movementType: 'purchase',
      movementDate: '2026-12-01',
      quantity: 6,
      unitCost: 3000,
      reference: 'GRN-01',
      notes: 'Opening delivery',
      createdAt: '2026-12-01T10:00:00Z',
    },
  ],
  summary: {
    totalTrackedItems: 2,
    drugCount: 1,
    supplyAndProductCount: 1,
    lowStockCount: 1,
    outOfStockCount: 0,
    nearExpiryBatchCount: 0,
    expiredBatchCount: 0,
    totalStockValue: 42000,
  },
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({
      currentBusiness: {
        business: {
          id: 'biz-1',
          name: 'Blantyre Medical Centre',
          base_currency: 'MWK',
        },
      },
    }),
}));

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    canWrite: true,
    isReadOnly: false,
  }),
  useHealthcareStationPermission: () => true,
}));

vi.mock('@/hooks/useHealthcareRealtime', () => ({
  useHealthcareRealtime: () => undefined,
}));

vi.mock('@/services/healthcareInventoryService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/healthcareInventoryService')>();
  return {
    ...actual,
    getHealthcareInventorySnapshot: vi.fn(async () => mockSnapshot),
  };
});

import { MedicalInventoryStation } from '../MedicalInventoryStation';

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <MedicalInventoryStation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('MedicalInventoryStation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('displays medicines, supplies, KPI metrics, and tab views', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Amoxicillin 500mg')).toBeTruthy();
    });
    expect(screen.getByText('Sterile Examination Gloves')).toBeTruthy();
    expect(screen.getByText('Main Clinic Store: 6')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Medical Supply' }));
    expect(screen.getByText('Sterile Examination Gloves')).toBeTruthy();
    expect(screen.queryByText('Amoxicillin 500mg')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Drug Batches/i }));
    expect(screen.getByText('AMX-2026-01')).toBeTruthy();
    expect(screen.getByText('MedSupply MW')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Stock Movements/i }));
    expect(screen.getByText('GRN-01 — Opening delivery')).toBeTruthy();
  });
});
