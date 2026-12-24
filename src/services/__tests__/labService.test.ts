import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabOrder } from '@/types/healthcare';

const lab = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (operation: string, values: unknown, filters: Array<[string, unknown[]]>) => {
      data?: unknown;
      error?: unknown;
    }
  >(),
  calls: [] as Array<{
    table: string;
    operation: string;
    values: unknown;
    filters: Array<[string, unknown[]]>;
  }>,
  user: { id: 'tech-1' } as { id: string } | null,
  rpcData: 'SMP-2026-0001' as unknown,
  rpcQueue: [] as string[],
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  rpcResults: new Map<string, { data: unknown; error: unknown }>(),
}));

vi.mock('@/lib/supabase', () => {
  const makeBuilder = (table: string) => {
    let operation = 'select';
    let values: unknown = null;
    const filters: Array<[string, unknown[]]> = [];

    const resolve = () => {
      lab.calls.push({ table, operation, values, filters });
      const handler = lab.handlers.get(table);
      return handler ? handler(operation, values, filters) : { data: null, error: null };
    };

    const builder: Record<string, unknown> = {};
    const passthrough = (name: string) => (...args: unknown[]) => {
      filters.push([name, args]);
      return builder;
    };

    Object.assign(builder, {
      select: passthrough('select'),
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
      delete: () => {
        operation = 'delete';
        return builder;
      },
      eq: passthrough('eq'),
      neq: passthrough('neq'),
      in: passthrough('in'),
      gt: passthrough('gt'),
      lt: passthrough('lt'),
      like: passthrough('like'),
      ilike: passthrough('ilike'),
      or: passthrough('or'),
      is: passthrough('is'),
      not: passthrough('not'),
      order: passthrough('order'),
      limit: passthrough('limit'),
      single: () => Promise.resolve(resolve()),
      maybeSingle: () => Promise.resolve(resolve()),
      then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
        Promise.resolve(resolve()).then(onFulfilled, onRejected),
    });

    return builder;
  };

  return {
    supabase: {
      from: makeBuilder,
      auth: { getUser: async () => ({ data: { user: lab.user } }) },
      rpc: (name: string, args: Record<string, unknown>) => {
        lab.rpcCalls.push({ name, args });
        const preset = lab.rpcResults.get(name);
        if (preset) return Promise.resolve(preset);
        if (name === 'collect_lab_specimen') return Promise.resolve({ data: { id: 'specimen-1', specimen_barcode: 'SMP-2026-0001', status: 'collected', collected_by: lab.user?.id }, error: null });
        if (name === 'verify_lab_order') return Promise.resolve({ data: { id: 'order-1', status: 'completed' }, error: null });
        if (name === 'record_lab_result') return Promise.resolve({ data: { id: 'item-1', result_status: 'critical' }, error: null });
        if (name === 'update_lab_specimen_status') return Promise.resolve({ data: { id: 'specimen-1', status: args.p_status }, error: null });
        return Promise.resolve({ data: lab.rpcQueue.length ? lab.rpcQueue.shift() : lab.rpcData, error: null });
      },
    },
  };
});

const {
  buildReferenceRangeLabel,
  collectSpecimen,
  evaluateLabItemStatus,
  evaluateResultStatus,
  findLabReferenceDefaults,
  formatSpecimenBarcode,
  generateSpecimenBarcode,
  getLabOrders,
  isResultPending,
  nextSpecimenSequence,
  recordLabResult,
  rejectSpecimen,
  splitLabWorklist,
  verifyLabOrder,
} = await import('../labService');

const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';

function order(overrides: Partial<LabOrder> = {}): LabOrder {
  return {
    id: ORDER_ID,
    business_id: BUSINESS_ID,
    visit_id: 'visit-1',
    patient_id: 'patient-1',
    doctor_id: 'doctor-1',
    status: 'ordered',
    created_at: '2026-06-15T08:00:00Z',
    items: [
      {
        id: 'item-1',
        test_name: 'Random Blood Sugar',
        unit_price: 5000,
        result_value: null,
        result_status: 'pending',
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  lab.handlers.clear();
  lab.calls.length = 0;
  lab.user = { id: 'tech-1' };
  lab.rpcData = 'SMP-2026-0001';
  lab.rpcQueue = [];
  lab.rpcCalls.length = 0;
  lab.rpcResults.clear();
});

describe('evaluateResultStatus', () => {
  const range = { minNormal: 3.9, maxNormal: 7.8, criticalLow: 2.5, criticalHigh: 25 };

  it('returns pending for an empty value', () => {
    expect(evaluateResultStatus('')).toBe('pending');
    expect(evaluateResultStatus('   ')).toBe('pending');
    expect(evaluateResultStatus(null)).toBe('pending');
    expect(evaluateResultStatus(undefined)).toBe('pending');
  });

  it('treats the critical bounds as inclusive', () => {
    expect(evaluateResultStatus(2.5, range)).toBe('critical');
    expect(evaluateResultStatus(25, range)).toBe('critical');
    expect(evaluateResultStatus('2.4', range)).toBe('critical');
    expect(evaluateResultStatus('30', range)).toBe('critical');
  });

  it('flags values outside the normal interval but inside the critical bounds', () => {
    expect(evaluateResultStatus(3.8, range)).toBe('abnormal');
    expect(evaluateResultStatus(8.1, range)).toBe('abnormal');
    expect(evaluateResultStatus('3.9', range)).toBe('normal');
    expect(evaluateResultStatus('7.8', range)).toBe('normal');
    expect(evaluateResultStatus('5.4', range)).toBe('normal');
  });

  it('accepts comma decimal separators', () => {
    expect(evaluateResultStatus('3,5', range)).toBe('abnormal');
  });

  it('classifies qualitative results', () => {
    expect(evaluateResultStatus('POSITIVE')).toBe('abnormal');
    expect(evaluateResultStatus('reactive')).toBe('abnormal');
    expect(evaluateResultStatus('Abnormal')).toBe('abnormal');
    expect(evaluateResultStatus('CRITICAL')).toBe('critical');
    expect(evaluateResultStatus('Panic value')).toBe('critical');
    expect(evaluateResultStatus('NEGATIVE')).toBe('normal');
    expect(evaluateResultStatus('Non-Reactive')).toBe('normal');
    expect(evaluateResultStatus('Not detected')).toBe('normal');
  });

  it('accepts the short min/max aliases used by callers', () => {
    expect(evaluateResultStatus('2', { min: 3, max: 8, criticalMin: 2.5, criticalMax: 20 })).toBe(
      'critical',
    );
    expect(evaluateResultStatus('4', { min: 3, max: 8 })).toBe('normal');
  });

  it('ignores absent bounds', () => {
    expect(evaluateResultStatus('900')).toBe('normal');
    expect(evaluateResultStatus('900', { minNormal: 10, maxNormal: 100 })).toBe('abnormal');
  });

  it('evaluates a stored item using its captured bounds', () => {
    expect(
      evaluateLabItemStatus({
        result_value: '1.9',
        min_normal: 3.9,
        max_normal: 7.8,
        critical_low: 2.5,
        critical_high: 25,
      }),
    ).toBe('critical');
  });

  it('knows which statuses still block verification', () => {
    expect(isResultPending('pending')).toBe(true);
    expect(isResultPending(null)).toBe(true);
    expect(isResultPending('normal')).toBe(false);
  });
});

describe('reference ranges', () => {
  it('renders both bounds with a unit', () => {
    expect(buildReferenceRangeLabel({ minNormal: 3.9, maxNormal: 7.8, unit: 'mmol/L' })).toBe(
      '3.9 - 7.8 mmol/L',
    );
  });

  it('renders one-sided ranges', () => {
    expect(buildReferenceRangeLabel({ maxNormal: 5, unit: 'mg/L' })).toBe('<= 5 mg/L');
    expect(buildReferenceRangeLabel({ minNormal: 40 })).toBe('>= 40');
    expect(buildReferenceRangeLabel({ unit: 'mmol/L' })).toBe('mmol/L');
  });

  it('offers defaults for common tests only', () => {
    expect(findLabReferenceDefaults('Random Blood Sugar').unit).toBe('mmol/L');
    expect(findLabReferenceDefaults('Fasting Blood Glucose').maxNormal).toBe(5.6);
    expect(findLabReferenceDefaults('Malaria RDT')).toEqual({});
  });
});

describe('specimen barcodes', () => {
  it('uses SMP-YYYY-NNNN with four digits', () => {
    expect(formatSpecimenBarcode(2026, 1)).toBe('SMP-2026-0001');
    expect(formatSpecimenBarcode(2026, 42)).toBe('SMP-2026-0042');
    expect(formatSpecimenBarcode(2026, 0)).toBe('SMP-2026-0001');
  });

  it('continues after the highest number for that year only', () => {
    expect(
      nextSpecimenSequence(
        ['SMP-2026-0007', 'SMP-2026-0012', 'SMP-2025-0099', 'garbage'],
        2026,
      ),
    ).toBe(13);
    expect(nextSpecimenSequence([], 2026)).toBe(1);
  });

  it('reads the latest barcode for the business', async () => {
    lab.rpcData = 'SMP-2026-0005';
    await expect(generateSpecimenBarcode(BUSINESS_ID, new Date('2026-06-15T00:00:00'))).resolves.toBe(
      'SMP-2026-0005',
    );
    expect(lab.rpcCalls[0]).toEqual({ name: 'next_specimen_barcode', args: { p_business_id: BUSINESS_ID } });
    expect(lab.calls).toHaveLength(0);
  });
});

describe('collectSpecimen', () => {
  it('calls the atomic collection RPC with the requested specimen details', async () => {
    const specimen = await collectSpecimen({ businessId: BUSINESS_ID, labOrderId: ORDER_ID, specimenType: 'blood', notes: 'drawn' });
    expect(specimen).toMatchObject({ id: 'specimen-1', status: 'collected' });
    expect(lab.rpcCalls.at(-1)).toEqual({ name: 'collect_lab_specimen', args: {
      p_business_id: BUSINESS_ID, p_lab_order_id: ORDER_ID, p_specimen_type: 'blood', p_notes: 'drawn', p_specimen_barcode: null,
    } });
    expect(lab.calls).toHaveLength(0);
  });
  it('rejects invalid specimen type before calling the RPC', async () => {
    await expect(collectSpecimen({ businessId: BUSINESS_ID, labOrderId: ORDER_ID, specimenType: 'invalid' as never })).rejects.toThrow(/valid specimen/i);
    expect(lab.rpcCalls).toHaveLength(0);
  });
});

describe('recordLabResult', () => {
  it('stores the numeric bounds and the computed status', async () => {
    lab.handlers.set('lab_order_items', () => ({
      data: { id: 'item-1', result_status: 'critical' },
      error: null,
    }));

    await recordLabResult({
      businessId: BUSINESS_ID,
      itemId: 'item-1',
      resultValue: '1.9',
      referenceRange: {
        unit: 'mmol/L',
        minNormal: 3.9,
        maxNormal: 7.8,
        criticalLow: 2.5,
        criticalHigh: 25,
      },
      technicianNotes: '  Repeat requested  ',
    });

    const resultRpc = lab.rpcCalls.find((call) => call.name === 'record_lab_result');
    expect(resultRpc?.args).toMatchObject({
      p_business_id: BUSINESS_ID,
      p_lab_item_id: 'item-1',
      p_result_value: '1.9',
      p_reference_range: '3.9 - 7.8 mmol/L',
      p_unit_of_measure: 'mmol/L',
      p_min_normal: 3.9,
      p_max_normal: 7.8,
      p_critical_low: 2.5,
      p_critical_high: 25,
      p_technician_notes: 'Repeat requested',
      p_technician_id: 'tech-1',
    });
    expect(lab.calls.some((call) => call.table === 'lab_order_items' && call.operation === 'update')).toBe(false);
  });

  it('falls back to the bounds already stored on the item', async () => {
    lab.handlers.set('lab_order_items', (operation) =>
      operation === 'select'
        ? {
            data: {
              min_normal: 3.9,
              max_normal: 7.8,
              critical_low: 2.5,
              critical_high: 25,
              unit_of_measure: 'mmol/L',
            },
            error: null,
          }
        : { data: { id: 'item-1' }, error: null },
    );

    await recordLabResult({
      businessId: BUSINESS_ID,
      itemId: 'item-1',
      resultValue: '1.9',
    });

    const resultRpc = lab.rpcCalls.find((call) => call.name === 'record_lab_result');
    expect(resultRpc?.args).toMatchObject({
      p_reference_range: '3.9 - 7.8 mmol/L',
      p_unit_of_measure: 'mmol/L',
      p_min_normal: 3.9,
      p_max_normal: 7.8,
      p_critical_low: 2.5,
      p_critical_high: 25,
    });
    expect(lab.calls.some((call) => call.table === 'lab_order_items' && call.operation === 'update')).toBe(false);
  });

  it('marks an empty result pending and clears the completion stamp', async () => {
    lab.handlers.set('lab_order_items', () => ({ data: { id: 'item-1' }, error: null }));
    await recordLabResult({
      businessId: BUSINESS_ID,
      itemId: 'item-1',
      resultValue: '   ',
      referenceRange: {},
    });
    const resultRpc = lab.rpcCalls.find((call) => call.name === 'record_lab_result');
    expect(resultRpc?.args).toMatchObject({ p_result_value: '', p_reference_range: null });
    expect(lab.calls.some((call) => call.table === 'lab_order_items' && call.operation === 'update')).toBe(false);
  });

  it('refuses overwriting an item whose verified_at stamp is set in storage', async () => {
    lab.handlers.set('lab_order_items', (operation) =>
      operation === 'select'
        ? { data: { verified_at: '2026-12-01T10:00:00Z' }, error: null }
        : { data: null, error: null },
    );

    await expect(
      recordLabResult({
        businessId: BUSINESS_ID,
        itemId: 'item-1',
        resultValue: '4.5',
        referenceRange: { minNormal: 3.5, maxNormal: 5.1 },
      }),
    ).rejects.toThrow(/verified|locked|reopen/i);
    expect(lab.calls.some((call) => call.operation === 'update')).toBe(false);
  });
});

describe('specimen rejection', () => {
  it('requires a reason and scopes the update to the tenant', async () => {
    lab.handlers.set('lab_specimens', () => ({ error: null }));
    await rejectSpecimen(BUSINESS_ID, 'specimen-1', 'Haemolysed sample');
    expect(lab.rpcCalls.at(-1)).toEqual({
      name: 'update_lab_specimen_status',
      args: {
        p_business_id: BUSINESS_ID,
        p_specimen_id: 'specimen-1',
        p_status: 'rejected',
        p_rejection_reason: 'Haemolysed sample',
      },
    });
    expect(lab.calls).toHaveLength(0);

    await expect(rejectSpecimen(BUSINESS_ID, 'specimen-1', ' ')).rejects.toThrow(/reason/i);
  });
});

describe('verifyLabOrder', () => {
  it('uses the atomic verification RPC and returns its order result', async () => {
    const verified = await verifyLabOrder(BUSINESS_ID, ORDER_ID, 'tech-1');
    expect(verified).toMatchObject({ id: 'order-1', status: 'completed' });
    expect(lab.rpcCalls.at(-1)).toEqual({ name: 'verify_lab_order', args: {
      p_business_id: BUSINESS_ID, p_lab_order_id: ORDER_ID, p_technician_id: 'tech-1',
    } });
    expect(lab.calls).toHaveLength(0);
  });
  it('requires business and order before calling the RPC', async () => {
    await expect(verifyLabOrder('', ORDER_ID)).rejects.toThrow(/order/i);
    expect(lab.rpcCalls).toHaveLength(0);
  });
});

describe('worklist buckets', () => {
  function specimenOrder(
    status: LabOrder['status'],
    specimenStatus: 'pending' | 'collected' | 'in_analysis' | 'rejected',
    resultStatus: 'pending' | 'normal' = 'pending',
  ): LabOrder {
    return order({
      status,
      specimens: [
        {
          id: 'specimen-1',
          business_id: BUSINESS_ID,
          lab_order_id: ORDER_ID,
          specimen_barcode: 'SMP-2026-0001',
          specimen_type: 'blood',
          status: specimenStatus,
        },
      ],
      items: [
        {
          id: 'item-1',
          test_name: 'Random Blood Sugar',
          unit_price: 5000,
          result_value: resultStatus === 'pending' ? null : '5.2',
          result_status: resultStatus,
        },
      ],
    });
  }

  it('routes orders to the right tab', () => {
    const worklist = splitLabWorklist([
      specimenOrder('ordered', 'pending'),
      specimenOrder('sample_collected', 'collected'),
      specimenOrder('sample_collected', 'in_analysis'),
      specimenOrder('sample_collected', 'collected', 'normal'),
      specimenOrder('completed', 'collected', 'normal'),
      specimenOrder('sample_collected', 'rejected'),
    ]);

    expect(worklist.awaitingCollection).toHaveLength(2);
    expect(worklist.collected).toHaveLength(1);
    expect(worklist.inAnalysis).toHaveLength(1);
    expect(worklist.pendingVerification).toHaveLength(1);
    expect(worklist.verified).toHaveLength(1);
  });
});

describe('getLabOrders', () => {
  it('reads non-cancelled orders for the tenant with patient, items and specimens', async () => {
    lab.handlers.set('lab_orders', () => ({ data: [order()], error: null }));
    await expect(getLabOrders(BUSINESS_ID)).resolves.toHaveLength(1);
    const [call] = lab.calls;
    expect(call.filters).toContainEqual(['eq', ['business_id', BUSINESS_ID]]);
    expect(call.filters).toContainEqual(['neq', ['status', 'cancelled']]);
    expect(String(call.filters.find(([name]) => name === 'select')?.[1][0])).toContain(
      'items:lab_order_items',
    );
  });

  it('returns nothing without a business', async () => {
    await expect(getLabOrders('')).resolves.toEqual([]);
    expect(lab.calls).toHaveLength(0);
  });
});
