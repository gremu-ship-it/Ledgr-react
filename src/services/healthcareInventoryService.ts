import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { repos } from '@/lib/repositories';
import { newSaveClientKey } from '@/services/quickSaveService';
import type { Row } from '@/dal/types/database';
import {
  listHealthcareCatalogue,
  summariseStockForItem,
  type CatalogueItemKind,
  type HealthcareCatalogueItem,
} from '@/services/healthcareCatalogueService';
import {
  getBatchExpiryStatus,
  listMedicationBatches,
  type BatchExpiryStatus,
} from '@/services/pharmacyService';
import type { MedicationBatch } from '@/types/healthcare';

const db = supabase as unknown as SupabaseClient;

export type HealthcareStockStatus =
  | 'in_stock'
  | 'low_stock'
  | 'out_of_stock'
  | 'near_expiry'
  | 'not_tracked';

export interface HealthcareInventoryRow {
  item: HealthcareCatalogueItem;
  onHand: number;
  unitCost: number;
  totalValue: number;
  nearestExpiry: string | null;
  batchCount: number;
  nearExpiryBatchCount: number;
  expiredBatchCount: number;
  locationBreakdown: Array<{
    locationId: string;
    locationName: string;
    quantity: number;
  }>;
  status: HealthcareStockStatus;
}

export interface HealthcareStockMovementRow {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  locationId: string;
  locationName: string;
  movementType: string;
  movementDate: string;
  quantity: number;
  unitCost: number;
  reference: string | null;
  notes: string | null;
  createdAt: string;
}

export interface HealthcareInventorySnapshot {
  items: HealthcareInventoryRow[];
  batches: MedicationBatch[];
  locations: Row<'inventory_locations'>[];
  movements: HealthcareStockMovementRow[];
  summary: {
    totalTrackedItems: number;
    drugCount: number;
    supplyAndProductCount: number;
    lowStockCount: number;
    outOfStockCount: number;
    nearExpiryBatchCount: number;
    expiredBatchCount: number;
    totalStockValue: number;
  };
}

export interface SupplyStockMovementInput {
  businessId: string;
  productId: string;
  locationId?: string | null;
  movementType: 'purchase' | 'opening_balance' | 'adjustment_in' | 'adjustment_out';
  quantity: number;
  unitCost: number;
  movementDate?: string;
  reference?: string | null;
  notes?: string | null;
  clientKey?: string;
}

export interface AdjustMedicationBatchInput {
  businessId: string;
  batchId: string;
  deltaQuantity: number;
  reason: string;
  movementDate?: string;
}

function toNum(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function roundQty(value: number): number {
  return Math.round((toNum(value) + Number.EPSILON) * 100) / 100;
}

function todayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Resolve an active inventory location for a clinic, creating "Main Clinic Store"
 * automatically if the tenant has not configured warehouses yet.
 */
export async function ensureDefaultClinicLocation(
  businessId: string,
): Promise<Row<'inventory_locations'>> {
  const existing = await repos.inventory.findLocations(businessId);
  const preferred = existing.find((loc) => loc.is_default) ?? existing[0];
  if (preferred) return preferred;

  const created = await repos.location.create({
    business_id: businessId,
    name: 'Main Clinic Store',
    code: 'CLINIC-MAIN',
    is_default: true,
    location_type: 'warehouse',
  });
  return created as unknown as Row<'inventory_locations'>;
}

export function deriveHealthcareStockStatus(params: {
  item: Pick<HealthcareCatalogueItem, 'kind' | 'track_inventory' | 'reorder_level'>;
  onHand: number;
  nearExpiryBatchCount: number;
}): HealthcareStockStatus {
  const { item, onHand, nearExpiryBatchCount } = params;
  if (item.kind === 'service' || !item.track_inventory) return 'not_tracked';
  if (onHand <= 0) return 'out_of_stock';
  if (item.reorder_level !== null && item.reorder_level !== undefined && onHand <= item.reorder_level) {
    return 'low_stock';
  }
  if (nearExpiryBatchCount > 0) return 'near_expiry';
  return 'in_stock';
}

export async function getHealthcareInventorySnapshot(
  businessId: string,
  now = new Date(),
): Promise<HealthcareInventorySnapshot> {
  if (!businessId) {
    return {
      items: [],
      batches: [],
      locations: [],
      movements: [],
      summary: {
        totalTrackedItems: 0,
        drugCount: 0,
        supplyAndProductCount: 0,
        lowStockCount: 0,
        outOfStockCount: 0,
        nearExpiryBatchCount: 0,
        expiredBatchCount: 0,
        totalStockValue: 0,
      },
    };
  }

  const [catalogue, batches, balances, locations, movementsRes] = await Promise.all([
    listHealthcareCatalogue(businessId, { kind: 'all', includeInactive: true }),
    listMedicationBatches(businessId, { includeDepleted: true }),
    repos.inventory.findAllWithDetails(businessId).catch(() => []),
    repos.inventory.findLocations(businessId).catch(() => []),
    db
      .from('stock_movements')
      .select('id, product_id, location_id, movement_type, movement_date, quantity, unit_cost, reference, notes, created_at')
      .eq('business_id', businessId)
      .order('created_at', { ascending: false })
      .limit(100),
  ]);

  const productById = new Map(catalogue.map((item) => [item.id, item]));
  const locationById = new Map(locations.map((loc) => [loc.id, loc]));

  const balancesByProduct = new Map<
    string,
    Array<{
      locationId: string;
      locationName: string;
      quantity: number;
      averageCost: number;
    }>
  >();

  for (const bal of balances) {
    const productId = (bal as unknown as { product_id?: string; productid?: string }).product_id ?? bal.productid;
    const locationId = (bal as unknown as { location_id?: string; locationid?: string }).location_id ?? bal.locationid;
    if (!productId) continue;
    const list = balancesByProduct.get(productId) ?? [];
    list.push({
      locationId,
      locationName: bal.inventory_locations?.name ?? locationById.get(locationId)?.name ?? 'Clinic Store',
      quantity: roundQty(bal.quantity_on_hand),
      averageCost: toNum(bal.average_cost),
    });
    balancesByProduct.set(productId, list);
  }

  let globalNearExpiry = 0;
  let globalExpired = 0;
  for (const batch of batches) {
    if (toNum(batch.quantity_on_hand) <= 0) continue;
    const expiryStatus: BatchExpiryStatus = getBatchExpiryStatus(batch, 60, now);
    if (expiryStatus === 'near_expiry') globalNearExpiry += 1;
    else if (expiryStatus === 'expired') globalExpired += 1;
  }

  const items: HealthcareInventoryRow[] = catalogue.map((item) => {
    const itemNameLower = item.name.trim().toLowerCase();
    const matchingBatches = batches.filter((b) =>
      b.product_id ? b.product_id === item.id : b.medication_name.trim().toLowerCase() === itemNameLower,
    );

    const nearExpiryBatchCount = matchingBatches.filter(
      (b) => toNum(b.quantity_on_hand) > 0 && getBatchExpiryStatus(b, 60, now) === 'near_expiry',
    ).length;
    const expiredBatchCount = matchingBatches.filter(
      (b) => toNum(b.quantity_on_hand) > 0 && getBatchExpiryStatus(b, 60, now) === 'expired',
    ).length;

    const productBalances = balancesByProduct.get(item.id) ?? [];
    const balanceQty = roundQty(productBalances.reduce((sum, b) => sum + b.quantity, 0));

    let onHand = 0;
    let nearestExpiry: string | null = null;
    let batchCount = 0;
    let unitCost = toNum(item.purchase_price);
    let totalValue = 0;

    if (item.kind === 'drug') {
      const batchSummary = summariseStockForItem(item, batches, now);
      if (batchSummary.batchCount > 0) {
        onHand = batchSummary.onHand;
        nearestExpiry = batchSummary.nearestExpiry;
        batchCount = batchSummary.batchCount;
        const validBatches = matchingBatches.filter(
          (b) => toNum(b.quantity_on_hand) > 0 && getBatchExpiryStatus(b, 60, now) !== 'expired',
        );
        totalValue = validBatches.reduce(
          (sum, b) => sum + toNum(b.quantity_on_hand) * toNum(b.unit_cost || item.purchase_price),
          0,
        );
        unitCost = onHand > 0 ? totalValue / onHand : unitCost;
      } else {
        onHand = balanceQty;
        const avgCost = productBalances.find((b) => b.averageCost > 0)?.averageCost ?? unitCost;
        unitCost = avgCost;
        totalValue = onHand * unitCost;
      }
    } else if (item.track_inventory) {
      onHand = balanceQty;
      const avgCost = productBalances.find((b) => b.averageCost > 0)?.averageCost ?? unitCost;
      unitCost = avgCost;
      totalValue = onHand * unitCost;
    }

    const status = deriveHealthcareStockStatus({
      item,
      onHand,
      nearExpiryBatchCount,
    });

    return {
      item,
      onHand: roundQty(onHand),
      unitCost: Math.round(unitCost * 100) / 100,
      totalValue: Math.round(totalValue * 100) / 100,
      nearestExpiry,
      batchCount,
      nearExpiryBatchCount,
      expiredBatchCount,
      locationBreakdown: productBalances.map((b) => ({
        locationId: b.locationId,
        locationName: b.locationName,
        quantity: b.quantity,
      })),
      status,
    };
  });

  const movementRows = ((movementsRes.data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => productById.has(String(row.product_id ?? '')))
    .map((row) => {
      const productId = String(row.product_id ?? '');
      const locationId = String(row.location_id ?? '');
      const prod = productById.get(productId);
      const loc = locationById.get(locationId);
      return {
        id: String(row.id),
        productId,
        productName: prod?.name ?? 'Unknown Item',
        productSku: prod?.sku ?? null,
        locationId,
        locationName: loc?.name ?? 'Clinic Store',
        movementType: String(row.movement_type ?? ''),
        movementDate: String(row.movement_date ?? '').slice(0, 10),
        quantity: roundQty(toNum(row.quantity)),
        unitCost: toNum(row.unit_cost),
        reference: (row.reference as string | null) ?? null,
        notes: (row.notes as string | null) ?? null,
        createdAt: String(row.created_at ?? ''),
      };
    });

  const activeTracked = items.filter(
    (row) => row.item.is_active && row.item.track_inventory && row.item.kind !== 'service',
  );

  return {
    items,
    batches,
    locations,
    movements: movementRows,
    summary: {
      totalTrackedItems: activeTracked.length,
      drugCount: activeTracked.filter((row) => row.item.kind === 'drug').length,
      supplyAndProductCount: activeTracked.filter(
        (row) => row.item.kind === 'supply' || row.item.kind === 'product',
      ).length,
      lowStockCount: activeTracked.filter((row) => row.status === 'low_stock').length,
      outOfStockCount: activeTracked.filter((row) => row.status === 'out_of_stock').length,
      nearExpiryBatchCount: globalNearExpiry,
      expiredBatchCount: globalExpired,
      totalStockValue: Math.round(activeTracked.reduce((sum, row) => sum + row.totalValue, 0) * 100) / 100,
    },
  };
}

/**
 * Record a stock receipt, opening balance, or ward/clinic adjustment for any
 * tracked healthcare supply, product, or non-batch item through the atomic
 * `record_inventory_journal_movement` RPC.
 */
export async function recordHealthcareSupplyMovement(
  input: SupplyStockMovementInput,
): Promise<{ movementIds: string[]; journalEntryId: string | null }> {
  if (!input.businessId) throw new Error('A business is required.');
  if (!input.productId) throw new Error('Select a catalogue item.');

  const quantity = roundQty(Math.abs(toNum(input.quantity)));
  if (quantity <= 0) throw new Error('Quantity must be greater than zero.');

  const unitCost = Math.max(0, toNum(input.unitCost));
  const movementDate = input.movementDate || todayKey();
  const locationId = input.locationId || (await ensureDefaultClinicLocation(input.businessId)).id;
  const kind = input.movementType === 'purchase' ? 'receipt' : 'adjustment';

  if (kind === 'adjustment' && !input.reference?.trim() && !input.notes?.trim()) {
    throw new Error('Provide a reference or reason for this stock adjustment.');
  }

  const result = await repos.inventory.recordInventoryJournalMovement({
    businessId: input.businessId,
    kind,
    clientKey: input.clientKey || newSaveClientKey(),
    locationId,
    movementDate,
    movementType: input.movementType,
    reference: input.reference?.trim() || null,
    notes: input.notes?.trim() || null,
    lines: [
      {
        productId: input.productId,
        quantity,
        unitCost,
      },
    ],
  });

  return {
    movementIds: result.movement_ids ?? [],
    journalEntryId: result.journal_entry_id ?? null,
  };
}

/**
 * Adjust a FEFO medication batch (ward stock issue, damaged/expired write-off,
 * or physical count correction). Also syncs the linked product's stock ledger
 * when a product_id is attached and a clinic store exists.
 */
export async function adjustMedicationBatchStock(
  input: AdjustMedicationBatchInput,
): Promise<MedicationBatch> {
  if (!input.businessId) throw new Error('A business is required.');
  if (!input.batchId) throw new Error('A medication batch is required.');
  if (!input.reason.trim()) throw new Error('A reason or reference is required for batch adjustment.');

  const delta = roundQty(input.deltaQuantity);
  if (delta === 0) throw new Error('Adjustment quantity cannot be zero.');

  const { data: existing, error: readErr } = await db
    .from('medication_batches')
    .select('*')
    .eq('business_id', input.businessId)
    .eq('id', input.batchId)
    .single();
  if (readErr) throw readErr;

  const batch = existing as unknown as MedicationBatch;
  const currentQty = toNum(batch.quantity_on_hand);
  const nextQty = roundQty(currentQty + delta);
  if (nextQty < 0) {
    throw new Error(`Cannot reduce batch below zero (${currentQty} currently on hand).`);
  }

  const { data: updated, error: updateErr } = await db
    .from('medication_batches')
    .update({
      quantity_on_hand: nextQty,
      notes: batch.notes
        ? `${batch.notes} | Adj (${delta > 0 ? `+${delta}` : delta}): ${input.reason.trim()}`
        : `Adj (${delta > 0 ? `+${delta}` : delta}): ${input.reason.trim()}`,
    })
    .eq('business_id', input.businessId)
    .eq('id', input.batchId)
    .select('*')
    .single();
  if (updateErr) throw updateErr;

  if (batch.product_id) {
    await recordHealthcareSupplyMovement({
      businessId: input.businessId,
      productId: batch.product_id,
      movementType: delta > 0 ? 'adjustment_in' : 'adjustment_out',
      quantity: Math.abs(delta),
      unitCost: toNum(batch.unit_cost),
      movementDate: input.movementDate || todayKey(),
      reference: `BATCH-${batch.batch_number}`,
      notes: input.reason.trim(),
    }).catch(() => undefined);
  }

  return updated as unknown as MedicationBatch;
}

export const STOCK_STATUS_ORDER: Record<HealthcareStockStatus, number> = {
  out_of_stock: 0,
  low_stock: 1,
  near_expiry: 2,
  in_stock: 3,
  not_tracked: 4,
};

export const INVENTORY_KIND_FILTERS: Array<CatalogueItemKind | 'all'> = [
  'all',
  'drug',
  'supply',
  'product',
];
