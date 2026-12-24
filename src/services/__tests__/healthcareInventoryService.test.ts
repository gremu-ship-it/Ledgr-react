import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  catalogueItems: [] as Array<Record<string, unknown>>,
  batches: [] as Array<Record<string, unknown>>,
  balances: [] as Array<Record<string, unknown>>,
  locations: [] as Array<Record<string, unknown>>,
  movements: [] as Array<Record<string, unknown>>,
  batchUpdateResult: null as Record<string, unknown> | null,
  batchLookupResult: null as Record<string, unknown> | null,
  adjustmentRpcResult: null as Record<string, unknown> | null,
  adjustmentRpcError: null as unknown,
  adjustBatchRpc: vi.fn(),
  recordInventoryJournalMovement: vi.fn(),
  createLocation: vi.fn(),
}));

vi.mock('@/services/healthcareCatalogueService', () => ({
  listHealthcareCatalogue: vi.fn(async () => mockState.catalogueItems),
  summariseStockForItem: vi.fn((item: { id: string; name: string }, batches: Array<Record<string, unknown>>) => {
    const matched = batches.filter((b) =>
      b.product_id ? b.product_id === item.id : String(b.medication_name).toLowerCase() === item.name.toLowerCase(),
    );
    const usable = matched.filter((b) => Number(b.quantity_on_hand) > 0);
    return {
      onHand: usable.reduce((sum, b) => sum + Number(b.quantity_on_hand), 0),
      nearestExpiry: usable[0] ? String(usable[0].expiry_date) : null,
      batchCount: usable.length,
    };
  }),
}));

vi.mock('@/services/pharmacyService', () => ({
  listMedicationBatches: vi.fn(async () => mockState.batches),
  getBatchExpiryStatus: vi.fn((batch: { expiry_date: string; quantity_on_hand: number }, withinDays = 60, now = new Date()) => {
    const exp = new Date(batch.expiry_date);
    const diffDays = Math.ceil((exp.getTime() - now.getTime()) / 86_400_000);
    if (diffDays < 0) return 'expired';
    if (diffDays <= withinDays) return 'near_expiry';
    return 'valid';
  }),
}));

vi.mock('@/lib/repositories', () => ({
  repos: {
    inventory: {
      findAllWithDetails: vi.fn(async () => mockState.balances),
      findLocations: vi.fn(async () => mockState.locations),
      recordInventoryJournalMovement: mockState.recordInventoryJournalMovement,
    },
    location: {
      create: mockState.createLocation,
    },
  },
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => {
      mockState.adjustBatchRpc(name, args);
      return Promise.resolve({ data: mockState.adjustmentRpcResult, error: mockState.adjustmentRpcError });
    },
    from: vi.fn((table: string) => {
      if (table === 'stock_movements') {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: mockState.movements, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'medication_batches') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({ data: mockState.batchLookupResult, error: null }),
              }),
            }),
          }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: async () => ({ data: mockState.batchUpdateResult, error: null }),
                }),
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    }),
  },
}));

import {
  adjustMedicationBatchStock,
  ensureDefaultClinicLocation,
  getHealthcareInventorySnapshot,
  isHealthcareSupplyMovementItem,
  recordHealthcareSupplyMovement,
} from '../healthcareInventoryService';

describe('healthcareInventoryService', () => {
  beforeEach(() => {
    mockState.catalogueItems = [];
    mockState.batches = [];
    mockState.balances = [];
    mockState.locations = [];
    mockState.movements = [];
    mockState.batchLookupResult = null;
    mockState.batchUpdateResult = null;
    mockState.adjustmentRpcResult = null;
    mockState.adjustmentRpcError = null;
    mockState.adjustBatchRpc.mockReset();
    mockState.recordInventoryJournalMovement.mockReset().mockResolvedValue({
      idempotent: false,
      movement_ids: ['mov-1'],
      journal_entry_id: 'je-1',
    });
    mockState.createLocation.mockReset().mockResolvedValue({
      id: 'loc-new',
      business_id: 'biz-1',
      name: 'Main Clinic Store',
      is_default: true,
    });
  });

  it('keeps lot-tracked drugs out of generic supply movement choices', () => {
    expect(isHealthcareSupplyMovementItem({ kind: 'supply', is_active: true, track_inventory: true })).toBe(true);
    expect(isHealthcareSupplyMovementItem({ kind: 'product', is_active: true, track_inventory: true })).toBe(true);
    expect(isHealthcareSupplyMovementItem({ kind: 'drug', is_active: true, track_inventory: true })).toBe(false);
    expect(isHealthcareSupplyMovementItem({ kind: 'service', is_active: true, track_inventory: false })).toBe(false);
    expect(isHealthcareSupplyMovementItem({ kind: 'supply', is_active: false, track_inventory: true })).toBe(false);
  });

  it('unifies drug FEFO batches and supply inventory balances in one snapshot', async () => {
    const now = new Date('2026-12-02T00:00:00Z');
    mockState.catalogueItems = [
      {
        id: 'drug-1',
        name: 'Amoxicillin 500mg',
        kind: 'drug',
        sku: 'AMX-500',
        strength: '500mg',
        dosage_form: 'Capsule',
        unit_of_measure: 'capsule',
        sale_price: 500,
        purchase_price: 200,
        track_inventory: true,
        reorder_level: 50,
        is_active: true,
      },
      {
        id: 'sup-1',
        name: 'Sterile Examination Gloves',
        kind: 'supply',
        sku: 'GLV-M',
        unit_of_measure: 'box',
        sale_price: 4500,
        purchase_price: 3000,
        track_inventory: true,
        reorder_level: 10,
        is_active: true,
      },
      {
        id: 'sup-2',
        name: 'IV Cannula 20G',
        kind: 'supply',
        sku: 'IV-20G',
        unit_of_measure: 'piece',
        sale_price: 800,
        purchase_price: 400,
        track_inventory: true,
        reorder_level: 25,
        is_active: true,
      },
      {
        id: 'svc-1',
        name: 'General Consultation',
        kind: 'service',
        sku: 'CON-GEN',
        unit_of_measure: 'visit',
        sale_price: 15000,
        purchase_price: 0,
        track_inventory: false,
        reorder_level: null,
        is_active: true,
      },
    ];
    mockState.batches = [
      {
        id: 'b-1',
        product_id: 'drug-1',
        medication_name: 'Amoxicillin 500mg',
        batch_number: 'AMX-26',
        expiry_date: '2026-12-25',
        quantity_received: 120,
        quantity_on_hand: 100,
        unit_cost: 200,
      },
    ];
    mockState.locations = [
      { id: 'loc-1', name: 'Main Clinic Store', is_default: true },
    ];
    mockState.balances = [
      {
        product_id: 'sup-1',
        productid: 'sup-1',
        location_id: 'loc-1',
        locationid: 'loc-1',
        quantity_on_hand: 8,
        average_cost: 3000,
        inventory_locations: { name: 'Main Clinic Store' },
      },
    ];
    mockState.movements = [
      {
        id: 'mov-1',
        product_id: 'sup-1',
        location_id: 'loc-1',
        movement_type: 'purchase',
        movement_date: '2026-12-01',
        quantity: 8,
        unit_cost: 3000,
        reference: 'GRN-01',
        notes: 'Initial delivery',
        created_at: '2026-12-01T10:00:00Z',
      },
    ];

    const snapshot = await getHealthcareInventorySnapshot('biz-1', now);

    expect(snapshot.summary.totalTrackedItems).toBe(3);
    expect(snapshot.summary.drugCount).toBe(1);
    expect(snapshot.summary.supplyAndProductCount).toBe(2);
    expect(snapshot.summary.lowStockCount).toBe(1);
    expect(snapshot.summary.outOfStockCount).toBe(1);
    expect(snapshot.summary.nearExpiryBatchCount).toBe(1);
    expect(snapshot.summary.totalStockValue).toBe(44000);

    const gloves = snapshot.items.find((r) => r.item.id === 'sup-1');
    expect(gloves?.onHand).toBe(8);
    expect(gloves?.status).toBe('low_stock');
    expect(gloves?.locationBreakdown).toEqual([
      { locationId: 'loc-1', locationName: 'Main Clinic Store', quantity: 8 },
    ]);

    expect(snapshot.movements).toHaveLength(1);
    expect(snapshot.movements[0]?.productName).toBe('Sterile Examination Gloves');
  });

  it('auto-creates Main Clinic Store when no inventory location exists', async () => {
    mockState.locations = [];
    const loc = await ensureDefaultClinicLocation('biz-1');
    expect(mockState.createLocation).toHaveBeenCalledWith({
      business_id: 'biz-1',
      name: 'Main Clinic Store',
      code: 'CLINIC-MAIN',
      is_default: true,
      location_type: 'warehouse',
    });
    expect(loc.id).toBe('loc-new');
  });

  it('records supply receipts and adjustments through atomic recordInventoryJournalMovement', async () => {
    mockState.locations = [{ id: 'loc-default', name: 'Main Clinic Store', is_default: true }];

    await recordHealthcareSupplyMovement({
      businessId: 'biz-1',
      productId: 'sup-1',
      movementType: 'purchase',
      quantity: 20,
      unitCost: 3000,
      movementDate: '2026-12-02',
      reference: 'GRN-100',
      clientKey: 'ck-1',
    });

    expect(mockState.recordInventoryJournalMovement).toHaveBeenCalledWith({
      businessId: 'biz-1',
      kind: 'receipt',
      clientKey: 'ck-1',
      locationId: 'loc-default',
      movementDate: '2026-12-02',
      movementType: 'purchase',
      reference: 'GRN-100',
      notes: null,
      lines: [{ productId: 'sup-1', quantity: 20, unitCost: 3000 }],
    });

    await expect(
      recordHealthcareSupplyMovement({
        businessId: 'biz-1',
        productId: 'sup-1',
        movementType: 'adjustment_out',
        quantity: 2,
        unitCost: 3000,
        reference: '',
        notes: '',
      }),
    ).rejects.toThrow(/reference or reason/i);
  });

  it('adjusts medication batch and linked stock movement through one atomic RPC', async () => {
    mockState.adjustmentRpcResult = {
      batch: {
        id: 'b-1', business_id: 'biz-1', product_id: 'drug-1',
        medication_name: 'Amoxicillin 500mg', batch_number: 'AMX-26', quantity_on_hand: 90,
      },
      movement_ids: ['mov-1'], journal_entry_id: 'je-1', idempotent: false,
    };

    const updated = await adjustMedicationBatchStock({
      businessId: 'biz-1',
      batchId: 'b-1',
      deltaQuantity: -10,
      reason: 'Issued to Maternity Ward',
      movementDate: '2026-12-02',
      clientKey: '55555555-5555-4555-8555-555555555555',
    });

    expect(updated.quantity_on_hand).toBe(90);
    expect(mockState.adjustBatchRpc).toHaveBeenCalledWith('adjust_medication_batch_stock', {
      p_business_id: 'biz-1',
      p_batch_id: 'b-1',
      p_delta_quantity: -10,
      p_reason: 'Issued to Maternity Ward',
      p_movement_date: '2026-12-02',
      p_client_key: '55555555-5555-4555-8555-555555555555',
    });
    expect(mockState.recordInventoryJournalMovement).not.toHaveBeenCalled();

    mockState.adjustmentRpcError = new Error('Cannot reduce batch below zero');
    await expect(
      adjustMedicationBatchStock({
        businessId: 'biz-1',
        batchId: 'b-1',
        deltaQuantity: -200,
        reason: 'Too much',
      }),
    ).rejects.toThrow(/below zero/i);
  });
});
