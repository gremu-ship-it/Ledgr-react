import { beforeEach, describe, expect, it, vi } from 'vitest';

const hc = vi.hoisted(() => ({
  handlers: new Map<string, (operation: string, values: unknown) => { data?: unknown; error?: unknown }>(),
  calls: [] as Array<{ table: string; operation: string; values: unknown; filters: Array<[string, ...unknown[]]> }>,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcResults: new Map<string, { data: unknown; error: unknown }>(),
}));

vi.mock('@/lib/supabase', () => {
  const makeBuilder = (table: string) => {
    let operation = 'select';
    let values: unknown = null;
    const filters: Array<[string, ...unknown[]]> = [];

    const resolve = () => {
      hc.calls.push({ table, operation, values, filters: [...filters] });
      const handler = hc.handlers.get(table);
      return handler ? handler(operation, values) : { data: null, error: null };
    };

    const builder: Record<string, unknown> = {};
    const passthrough = () => builder;

    Object.assign(builder, {
      select: passthrough,
      insert: (input: unknown) => {
        operation = 'insert';
        values = input;
        return builder;
      },
      update: (input: unknown) => {
        operation = 'update';
        values = input;
        return builder;
      },
      upsert: (input: unknown) => {
        operation = 'upsert';
        values = input;
        return builder;
      },
      delete: () => {
        operation = 'delete';
        return builder;
      },
      eq: (column: string, value: unknown) => { filters.push(['eq', column, value]); return builder; },
      neq: (column: string, value: unknown) => { filters.push(['neq', column, value]); return builder; },
      in: (column: string, value: unknown) => { filters.push(['in', column, value]); return builder; },
      ilike: (column: string, value: unknown) => { filters.push(['ilike', column, value]); return builder; },
      like: (column: string, value: unknown) => { filters.push(['like', column, value]); return builder; },
      or: (value: unknown) => { filters.push(['or', value]); return builder; },
      is: (column: string, value: unknown) => { filters.push(['is', column, value]); return builder; },
      not: (column: string, operator: string, value: unknown) => { filters.push(['not', column, operator, value]); return builder; },
      order: passthrough,
      limit: passthrough,
      single: () => Promise.resolve(resolve()),
      maybeSingle: () => Promise.resolve(resolve()),
      then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
        Promise.resolve(resolve()).then(onFulfilled, onRejected),
    });

    return builder;
  };

  return { supabase: {
    from: makeBuilder,
    rpc: (name: string, args: Record<string, unknown>) => {
      hc.rpcCalls.push({ name, args });
      return Promise.resolve(hc.rpcResults.get(name) ?? { data: null, error: null });
    },
  } };
});

import {
  calculateDiagnosticTotal,
  calculateRadiologyOrderTotal,
  createRadiologyOrder,
  formatRadiologyOrderNumber,
  generateRadiologyOrderNumber,
  isOpenRadiologyOrderStatus,
  listRadiologyOrders,
  OPEN_RADIOLOGY_ORDER_STATUSES,
  parseRadiologyOrderNumber,
  recordScanFindings,
} from '../radiologyService';

const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';
const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const VISIT_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';
const ITEM_ID = '55555555-5555-4555-8555-555555555555';

beforeEach(() => {
  hc.handlers.clear();
  hc.calls.length = 0;
  hc.rpcCalls.length = 0;
  hc.rpcResults.clear();
});

describe('radiology order numbers', () => {
  it('formats and parses RAD-YYYY-XXXX', () => {
    expect(formatRadiologyOrderNumber(2026, 7)).toBe('RAD-2026-0007');
    expect(formatRadiologyOrderNumber(2026, 1234)).toBe('RAD-2026-1234');
    expect(parseRadiologyOrderNumber('RAD-2026-0042')).toEqual({ year: 2026, sequence: 42 });
    expect(parseRadiologyOrderNumber('RAD-26-0042')).toBeNull();
  });

  it('allocates the next number from the highest order this year', async () => {
    hc.handlers.set('radiology_orders', (operation) =>
      operation === 'select'
        ? {
            data: [{ order_number: 'RAD-2026-0010' }, { order_number: 'RAD-2026-0007' }],
            error: null,
          }
        : { data: null, error: null },
    );

    await expect(
      generateRadiologyOrderNumber(BUSINESS_ID, new Date('2026-11-27T08:00:00Z')),
    ).resolves.toBe('RAD-2026-0011');
  });
});

describe('radiology worklist status', () => {
  it('classifies only ordered, scheduled, and in-progress orders as open', () => {
    expect(OPEN_RADIOLOGY_ORDER_STATUSES).toEqual(['ordered', 'scheduled', 'in_progress']);
    expect(isOpenRadiologyOrderStatus('ordered')).toBe(true);
    expect(isOpenRadiologyOrderStatus('in_progress')).toBe(true);
    expect(isOpenRadiologyOrderStatus('completed')).toBe(false);
    expect(isOpenRadiologyOrderStatus('cancelled')).toBe(false);
  });

  it('pushes the same open-status set into the database worklist query', async () => {
    hc.handlers.set('radiology_orders', () => ({ data: [], error: null }));

    await expect(listRadiologyOrders(BUSINESS_ID, { status: 'open' })).resolves.toEqual([]);

    expect(hc.calls[0]).toMatchObject({
      table: 'radiology_orders',
      filters: expect.arrayContaining([
        ['eq', 'business_id', BUSINESS_ID],
        ['in', 'status', OPEN_RADIOLOGY_ORDER_STATUSES],
      ]),
    });
  });
});

describe('radiology requisitions', () => {
  it('creates the radiology requisition through the atomic command', async () => {
    hc.rpcResults.set('create_radiology_order', {
      data: {
        id: ORDER_ID,
        business_id: BUSINESS_ID,
        visit_id: VISIT_ID,
        patient_id: PATIENT_ID,
        doctor_id: 'doctor-1',
        order_number: 'RAD-2026-0005',
        urgency: 'urgent',
        status: 'ordered',
        items: [
          { id: `${ITEM_ID}-0`, radiology_order_id: ORDER_ID, business_id: BUSINESS_ID, modality: 'xray', procedure_name: 'Chest X-Ray PA', status: 'pending', unit_price: 25000 },
          { id: `${ITEM_ID}-1`, radiology_order_id: ORDER_ID, business_id: BUSINESS_ID, modality: 'ultrasound', procedure_name: 'Abdominal ultrasound', status: 'pending', unit_price: 18000 },
        ],
      },
      error: null,
    });

    const order = await createRadiologyOrder({
      businessId: BUSINESS_ID,
      visitId: VISIT_ID,
      patientId: PATIENT_ID,
      doctorId: 'doctor-1',
      clinicalIndication: 'Rule out pneumonia',
      urgency: 'urgent',
      items: [
        { modality: 'xray', procedureName: 'Chest X-Ray PA', bodySite: 'Chest', unitPrice: 25000 },
        { modality: 'ultrasound', procedureName: 'Abdominal ultrasound', unitPrice: 18000 },
      ],
      now: new Date('2026-11-27T08:00:00Z'),
    });

    expect(order.order_number).toBe('RAD-2026-0005');
    expect(order.urgency).toBe('urgent');
    expect(order.items).toHaveLength(2);
    expect(hc.rpcCalls[0]).toMatchObject({
      name: 'create_radiology_order',
      args: {
        p_business_id: BUSINESS_ID,
        p_visit_id: VISIT_ID,
        p_patient_id: PATIENT_ID,
        p_doctor_id: 'doctor-1',
        p_urgency: 'urgent',
        p_items: [
          { modality: 'xray', procedureName: 'Chest X-Ray PA', bodySite: 'Chest', unitPrice: 25000 },
          { modality: 'ultrasound', procedureName: 'Abdominal ultrasound', bodySite: null, unitPrice: 18000 },
        ],
      },
    });
    expect(hc.calls).toHaveLength(0);
    expect(calculateRadiologyOrderTotal(order.items)).toBe(43000);
    expect(calculateDiagnosticTotal(order.items)).toBe(43000);
  });

  it('records the signed radiology report through the atomic command', async () => {
    const item = {
      id: ITEM_ID,
      radiology_order_id: ORDER_ID,
      business_id: BUSINESS_ID,
      modality: 'xray',
      procedure_name: 'Chest X-Ray PA',
      status: 'completed',
      unit_price: 25000,
      findings: 'Patchy right lower lobe consolidation.',
      impression: 'Right lower lobe pneumonia.',
      reported_at: '2026-11-27T10:00:00Z',
    };
    hc.rpcResults.set('record_radiology_findings', {
      data: { item, order_completed: true, order_id: ORDER_ID },
      error: null,
    });

    const result = await recordScanFindings({
      businessId: BUSINESS_ID,
      itemId: ITEM_ID,
      orderId: ORDER_ID,
      findings: 'Patchy right lower lobe consolidation.',
      impression: 'Right lower lobe pneumonia.',
      recommendations: 'Follow-up after antibiotics.',
      imageUrls: ['https://images.example/xray-1.jpg'],
      radiologistId: 'radiologist-1',
    });

    expect(result.orderCompleted).toBe(true);
    expect(result.item).toMatchObject({
      findings: 'Patchy right lower lobe consolidation.',
      impression: 'Right lower lobe pneumonia.',
      reported_at: expect.any(String),
    });
    expect(hc.rpcCalls[0]).toMatchObject({
      name: 'record_radiology_findings',
      args: {
        p_business_id: BUSINESS_ID,
        p_item_id: ITEM_ID,
        p_findings: 'Patchy right lower lobe consolidation.',
        p_impression: 'Right lower lobe pneumonia.',
        p_recommendations: 'Follow-up after antibiotics.',
        p_image_urls: ['https://images.example/xray-1.jpg'],
        p_radiologist_id: 'radiologist-1',
      },
    });
    expect(hc.calls).toHaveLength(0);
  });
});
