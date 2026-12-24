import { supabase } from '@/lib/supabase';
import type {
  RadiologyModality,
  RadiologyOrder,
  RadiologyOrderItem,
  RadiologyOrderItemInput,
  RadiologyOrderStatus,
  RadiologyUrgency,
} from '@/types/healthcare';

const db = supabase;

export const RADIOLOGY_MODALITIES: readonly RadiologyModality[] = [
  'xray',
  'ultrasound',
  'ct',
  'mri',
  'ecg',
  'echo',
  'mammography',
  'other',
];

export const RADIOLOGY_URGENCIES: readonly RadiologyUrgency[] = [
  'routine',
  'urgent',
  'stat',
];

export const OPEN_RADIOLOGY_ORDER_STATUSES: readonly RadiologyOrderStatus[] = [
  'ordered',
  'scheduled',
  'in_progress',
];

export function isOpenRadiologyOrderStatus(status: RadiologyOrderStatus): boolean {
  return OPEN_RADIOLOGY_ORDER_STATUSES.includes(status);
}

// ── Pure helpers ────────────────────────────────────────────────────────────

/** Radiology order number: RAD-YYYY-0001. */
export function formatRadiologyOrderNumber(year: number, sequence: number): string {
  const safe = Number.isFinite(sequence) ? Math.max(1, Math.trunc(sequence)) : 1;
  return `RAD-${Math.trunc(year)}-${String(safe).padStart(4, '0')}`;
}

export function parseRadiologyOrderNumber(orderNumber: string | null | undefined): {
  year: number;
  sequence: number;
} | null {
  if (!orderNumber) return null;
  const match = /^RAD-(\d{4})-(\d{4,})$/.exec(orderNumber.trim().toUpperCase());
  if (!match) return null;
  return { year: Number(match[1]), sequence: Number(match[2]) };
}

export function calculateRadiologyOrderTotal(
  items: ReadonlyArray<{ unit_price?: number | string | null }> | null | undefined,
): number {
  const total = (items ?? []).reduce((sum, item) => {
    const value = Number(item.unit_price ?? 0);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
  return Math.round(total * 100) / 100;
}

/** Same total, named for the central-bill aggregation call sites. */
export const calculateDiagnosticTotal = calculateRadiologyOrderTotal;

/** Reserve the next radiology order number for the calendar year. */
export async function generateRadiologyOrderNumber(
  businessId: string,
  now = new Date(),
): Promise<string> {
  const year = now.getUTCFullYear();
  const prefix = `RAD-${year}-`;
  const { data, error } = await db
    .from('radiology_orders')
    .select('order_number')
    .eq('business_id', businessId)
    .ilike('order_number', `${prefix}%`)
    .order('order_number', { ascending: false })
    .limit(1);

  if (error) throw error;

  const rows = (data ?? []) as unknown as Array<{ order_number?: string }>;
  const highest = rows.reduce((max, row) => {
    const parsed = parseRadiologyOrderNumber(row.order_number);
    return parsed && parsed.sequence > max ? parsed.sequence : max;
  }, 0);

  return formatRadiologyOrderNumber(year, highest + 1);
}

export interface CreateRadiologyOrderInput {
  businessId: string;
  visitId: string;
  patientId: string;
  doctorId: string;
  items: RadiologyOrderItemInput[];
  clinicalIndication?: string | null;
  urgency?: RadiologyUrgency;
  now?: Date;
}

/**
 * Create a radiology requisition and its scan lines in one pass. The visit is
 * flagged with a pending imaging order and moved into the imaging stage.
 */
export async function createRadiologyOrder(
  input: CreateRadiologyOrderInput,
): Promise<RadiologyOrder> {
  if (!input.businessId) throw new Error('Business is required');
  if (!input.visitId) throw new Error('Visit is required');
  if (!input.patientId || !input.doctorId) throw new Error('Patient and ordering doctor are required');
  const items = (input.items ?? []).filter((item) => item.procedureName?.trim());
  if (items.length === 0) throw new Error('Add at least one scan');
  void input.now;

  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('create_radiology_order', {
    p_business_id: input.businessId,
    p_visit_id: input.visitId,
    p_patient_id: input.patientId,
    p_doctor_id: input.doctorId,
    p_items: items.map((item) => ({
      modality: item.modality,
      procedureName: item.procedureName.trim(),
      bodySite: item.bodySite ?? null,
      unitPrice: Number(item.unitPrice ?? 0) || 0,
    })),
    p_clinical_indication: input.clinicalIndication?.trim() || null,
    p_urgency: input.urgency ?? 'routine',
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('id' in data)) {
    throw new Error('Radiology order creation returned no order.');
  }
  return data as RadiologyOrder;
}

/** Worklist for the imaging station, optionally narrowed to one status. */
export async function listRadiologyOrders(
  businessId: string,
  options: { status?: RadiologyOrderStatus | 'open'; limit?: number } = {},
): Promise<RadiologyOrder[]> {
  let query = db
    .from('radiology_orders')
    .select(
      '*, patient:patients(id, mrn, first_name, last_name, phone, date_of_birth, gender), visit:patient_visits(id, visit_number, queue_token, acuity_level, visit_type, stage), items:radiology_order_items(*)',
    )
    .eq('business_id', businessId);

  if (options.status && options.status !== 'open') {
    query = query.eq('status', options.status);
  } else if (options.status === 'open') {
    query = query.in('status', OPEN_RADIOLOGY_ORDER_STATUSES);
  }

  const { data, error } = await query
    .order('ordered_at', { ascending: true })
    .limit(options.limit ?? 200);

  if (error) throw error;
  return (data ?? []) as unknown as RadiologyOrder[];
}

export async function getRadiologyOrder(
  businessId: string,
  orderId: string,
): Promise<RadiologyOrder> {
  const { data, error } = await db
    .from('radiology_orders')
    .select(
      '*, patient:patients(*), visit:patient_visits(*), items:radiology_order_items(*)',
    )
    .eq('business_id', businessId)
    .eq('id', orderId)
    .single();

  if (error) throw error;
  return data as unknown as RadiologyOrder;
}

export interface RecordScanFindingsInput {
  businessId: string;
  itemId: string;
  orderId?: string;
  findings: string;
  impression: string;
  recommendations?: string | null;
  imageUrls?: string[];
  radiologistId?: string | null;
  technicianId?: string | null;
}

/**
 * Capture the radiologist's findings + impression and sign the scan off.
 * Returns the updated order and whether it was the last open scan.
 */
export async function recordScanFindings(
  input: RecordScanFindingsInput,
): Promise<{ item: RadiologyOrderItem; orderCompleted: boolean; orderId: string | null }> {
  if (!input.businessId) throw new Error('Business is required');
  if (!input.itemId) throw new Error('Radiology item is required');
  if (!input.findings?.trim()) throw new Error('Findings are required');
  if (!input.impression?.trim()) throw new Error('Impression is required');

  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('record_radiology_findings', {
    p_business_id: input.businessId,
    p_item_id: input.itemId,
    p_findings: input.findings.trim(),
    p_impression: input.impression.trim(),
    p_recommendations: input.recommendations?.trim() || null,
    p_image_urls: (input.imageUrls ?? []).filter(Boolean),
    p_radiologist_id: input.radiologistId ?? null,
    p_technician_id: input.technicianId ?? null,
  });
  if (error) throw error;
  const result = data as {
    item?: RadiologyOrderItem;
    order_completed?: boolean;
    order_id?: string | null;
  } | null;
  if (!result?.item) throw new Error('Radiology report returned no updated item.');
  return {
    item: result.item,
    orderCompleted: Boolean(result.order_completed),
    orderId: result.order_id ?? input.orderId ?? result.item.radiology_order_id ?? null,
  };
}

/**
 * Complete the requisition, then run the loop-back check. When the lab track is
 * also finished the visit returns to the doctor at `results_review`.
 */
export async function completeRadiologyOrder(
  businessId: string,
  orderId: string,
  _visitId?: string,
): Promise<RadiologyOrder> {
  // Kept for source compatibility with older callers; the RPC derives the visit from its order.
  void _visitId;
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('complete_radiology_order', {
    p_business_id: businessId,
    p_order_id: orderId,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('id' in data)) {
    throw new Error('Radiology order completion returned no order.');
  }
  return data as RadiologyOrder;
}

export async function updateRadiologyOrderStatus(
  businessId: string,
  orderId: string,
  status: RadiologyOrderStatus,
): Promise<RadiologyOrder> {
  const { data, error } = await (db as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('update_radiology_order_status', {
    p_business_id: businessId,
    p_order_id: orderId,
    p_status: status,
  });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('id' in data)) {
    throw new Error('Radiology status update returned no order.');
  }
  return data as RadiologyOrder;
}

export function isRadiologyModality(value: string): value is RadiologyModality {
  return (RADIOLOGY_MODALITIES as readonly string[]).includes(value);
}
