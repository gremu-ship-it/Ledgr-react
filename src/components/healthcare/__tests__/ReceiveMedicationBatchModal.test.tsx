// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listCatalogue: vi.fn(),
  findLocations: vi.fn(),
  createMedicationBatch: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? ({
      'healthcare.pharmacy.receive.medicationName': 'Medication name',
      'healthcare.pharmacy.receive.batchNumber': 'Batch number',
      'healthcare.pharmacy.receive.quantity': 'Quantity',
      'healthcare.pharmacy.receive.expiryDate': 'Expiry date',
      'healthcare.pharmacy.receive.submit': 'Receive stock',
      'healthcare.common.close': 'Close',
      'healthcare.common.cancel': 'Cancel',
    } as Record<string, string>)[key] ?? key,
  }),
}));

vi.mock('@/hooks/useHealthcareBranchSelection', () => ({
  useHealthcareBranchSelection: () => ({
    branches: [{ id: 'branch-1', name: 'Main Branch' }],
    branchId: 'branch-1',
    requiresSelection: false,
    locked: true,
    isLoading: false,
    error: null,
    setBranchId: vi.fn(),
  }),
}));

vi.mock('@/services/healthcareCatalogueService', () => ({
  listHealthcareCatalogue: mocks.listCatalogue,
}));

vi.mock('@/lib/repositories', () => ({
  repos: { inventory: { findLocations: mocks.findLocations } },
}));

vi.mock('@/services/pharmacyService', () => ({
  addDaysToDateKey: (dateKey: string, days: number) => {
    const date = new Date(`${dateKey}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  },
  createMedicationBatch: mocks.createMedicationBatch,
  toDateKey: () => '2026-12-21',
}));

import { ReceiveMedicationBatchModal } from '../ReceiveMedicationBatchModal';

function renderModal() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onClose = vi.fn();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ReceiveMedicationBatchModal
        open
        onClose={onClose}
        businessId="biz-1"
        canWrite
      />
    </QueryClientProvider>,
  );
  return { ...view, onClose, queryClient };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listCatalogue.mockResolvedValue([
    {
      id: 'drug-1',
      business_id: 'biz-1',
      name: 'Amoxicillin 500mg',
      sku: 'AMX-500',
      kind: 'drug',
      product_type: 'trading_good',
      is_dispensable: true,
      strength: '500mg',
      dosage_form: 'capsule',
      unit_of_measure: 'capsule',
      sale_price: 100,
      purchase_price: 40,
      track_inventory: true,
      reorder_level: null,
      department_id: null,
      is_active: true,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 'inactive-drug', business_id: 'biz-1', name: 'Inactive medication', sku: null,
      description: null, kind: 'drug', product_type: 'trading_good', is_dispensable: true,
      strength: null, dosage_form: null, unit_of_measure: 'each', sale_price: 0,
      purchase_price: 0, track_inventory: true, reorder_level: null, department_id: null,
      is_active: false, created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 'foreign-drug', business_id: 'biz-other', name: 'Foreign medication', sku: null,
      description: null, kind: 'drug', product_type: 'trading_good', is_dispensable: true,
      strength: null, dosage_form: null, unit_of_measure: 'each', sale_price: 0,
      purchase_price: 0, track_inventory: true, reorder_level: null, department_id: null,
      is_active: true, created_at: '2026-01-01T00:00:00Z',
    },
  ]);
  mocks.findLocations.mockResolvedValue([
    {
      id: 'loc-1',
      business_id: 'biz-1',
      branch_id: 'branch-1',
      name: 'Main Pharmacy Store',
      is_default: true,
      is_active: true,
    },
    {
      id: 'loc-other-branch',
      business_id: 'biz-1',
      branch_id: 'branch-2',
      name: 'Other Branch Store',
      is_default: true,
      is_active: true,
    },
    {
      id: 'loc-inactive',
      business_id: 'biz-1',
      branch_id: 'branch-1',
      name: 'Inactive Pharmacy Store',
      is_default: false,
      is_active: false,
    },
  ]);
  mocks.createMedicationBatch.mockResolvedValue({ id: 'batch-1' });
});

afterEach(() => cleanup());

describe('ReceiveMedicationBatchModal', () => {
  it('requires an explicit product and branch location rather than inferring either from names or defaults', async () => {
    renderModal();

    const productSelect = await screen.findByLabelText(/Catalogue medication/i) as HTMLSelectElement;
    await screen.findByRole('option', { name: /Amoxicillin 500mg/ });
    await screen.findByRole('option', { name: 'Main Pharmacy Store' });
    const locationSelect = screen.getByLabelText(/Physical inventory location/i) as HTMLSelectElement;
    expect(screen.queryByRole('option', { name: 'Inactive medication' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Foreign medication' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Inactive Pharmacy Store' })).toBeNull();
    expect(productSelect.value).toBe('');
    expect(locationSelect.value).toBe('');
    expect(screen.getByRole('option', { name: 'Main Pharmacy Store' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Other Branch Store' })).toBeNull();

    fireEvent.change(productSelect, { target: { value: 'drug-1' } });
    fireEvent.change(locationSelect, { target: { value: 'loc-1' } });
    fireEvent.change(screen.getByLabelText('Medication name'), { target: { value: 'Amoxicillin 500mg' } });
    fireEvent.change(screen.getByLabelText('Batch number'), { target: { value: 'SYNTH-RECEIPT-1' } });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(/Expiry date/), { target: { value: '2027-01-01' } });
    fireEvent.submit(document.getElementById('receive-batch-form')!);

    await waitFor(() => expect(mocks.createMedicationBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: 'biz-1',
        branchId: 'branch-1',
        productId: 'drug-1',
        locationId: 'loc-1',
        medicationName: 'Amoxicillin 500mg',
        batchNumber: 'SYNTH-RECEIPT-1',
      }),
    ));
  });
});
