import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../types/database';
import { BranchRepository } from '../BranchRepository';

/**
 * Branch → paired-location name sync (construction org audit §1.1.2 drift fix).
 *
 * createWithLocation() pairs a branch with a same-named location. Renaming the
 * branch must rename its MIRROR location — and only its mirror: provisioning
 * stores that merely share a branch ("Raw Materials Store" under "Main
 * Factory") must never be flattened into the branch name.
 */

interface RecordedCall {
  table: string;
  op: 'select' | 'insert' | 'update';
  filters: Array<{ method: string; column: string; value?: unknown }>;
  values?: Record<string, unknown>;
  terminal: 'list' | 'single' | 'maybeSingle';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test double for the PostgREST chain
type Chain = any;

function createClientMock(responder: (call: RecordedCall) => { data?: unknown; error?: { message: string } | null }) {
  const calls: RecordedCall[] = [];
  const from = (table: string): Chain => {
    const call: RecordedCall = { table, op: 'select', filters: [], terminal: 'list' };
    calls.push(call);
    const chain: Chain = {};
    const filter =
      (method: string) =>
      (column: string, ...rest: unknown[]) => {
        call.filters.push({ method, column, value: rest.length === 1 ? rest[0] : rest });
        return chain;
      };
    chain.select = (columns?: string) => {
      call.filters.push({ method: 'select', column: columns ?? '*' });
      return chain;
    };
    for (const method of ['eq', 'neq', 'is', 'order', 'limit']) chain[method] = filter(method);
    chain.insert = (values: Record<string, unknown>) => {
      call.op = 'insert';
      call.values = values;
      return chain;
    };
    chain.update = (values: Record<string, unknown>) => {
      call.op = 'update';
      call.values = values;
      return chain;
    };
    chain.single = () => {
      call.terminal = 'single';
      return Promise.resolve(responder(call));
    };
    chain.maybeSingle = () => {
      call.terminal = 'maybeSingle';
      return Promise.resolve(responder(call));
    };
    chain.then = (resolve: (value: { data?: unknown; error?: { message: string } | null }) => unknown) =>
      resolve(responder(call));
    return chain;
  };
  return {
    client: { from } as unknown as SupabaseClient<Database>,
    calls,
    updates: (table: string) => calls.filter((c) => c.table === table && c.op === 'update'),
  };
}

const hasFilter = (call: RecordedCall, method: string, column: string, value?: unknown) =>
  call.filters.some(
    (f) => f.method === method && f.column === column && (value === undefined || f.value === value),
  );

describe('BranchRepository.updateBranch — paired location name and code sync', () => {
  it('syncs the branch name and code to their respective mirrored location fields', async () => {
    const mock = createClientMock((call) => {
      if (call.table === 'branches') {
        if (call.op === 'update') {
          return { data: { id: 'br-1', business_id: 'biz-1', name: 'Blantyre Main', code: 'BLM' }, error: null };
        }
        return { data: { business_id: 'biz-1', name: 'Blantyre Branch', code: 'BLT' }, error: null };
      }
      return { data: null, error: null };
    });
    const repository = new BranchRepository(mock.client);
    const updated = await repository.updateBranch('br-1', { name: 'Blantyre Main', code: 'BLM' });
    expect(updated.name).toBe('Blantyre Main');

    const locationUpdates = mock.updates('inventory_locations');
    expect(locationUpdates).toHaveLength(2);
    const nameUpdate = locationUpdates.find((call) => call.values?.name);
    const codeUpdate = locationUpdates.find((call) => call.values?.code);
    expect(nameUpdate?.values).toEqual({ name: 'Blantyre Main' });
    expect(codeUpdate?.values).toEqual({ code: 'BLM' });
    for (const call of locationUpdates) {
      expect(hasFilter(call, 'eq', 'business_id', 'biz-1')).toBe(true);
      expect(hasFilter(call, 'eq', 'branch_id', 'br-1')).toBe(true);
    }
    expect(hasFilter(nameUpdate!, 'eq', 'name', 'Blantyre Branch')).toBe(true);
    expect(hasFilter(codeUpdate!, 'eq', 'code', 'BLT')).toBe(true);
  });

  it('updates the fallback mirror code when an uncoded branch is renamed', async () => {
    const mock = createClientMock((call) => {
      if (call.table === 'branches') {
        if (call.op === 'update') {
          return { data: { id: 'br-1', business_id: 'biz-1', name: 'Main Site', code: null }, error: null };
        }
        return { data: { business_id: 'biz-1', name: 'Blantyre', code: null }, error: null };
      }
      return { data: null, error: null };
    });
    const repository = new BranchRepository(mock.client);
    await repository.updateBranch('br-1', { name: 'Main Site' });

    const codeUpdate = mock.updates('inventory_locations').find((call) => call.values?.code);
    expect(codeUpdate?.values).toEqual({ code: 'MAIN S' });
    expect(hasFilter(codeUpdate!, 'eq', 'code', 'BLANTY')).toBe(true);
  });

  it('performs no sync when the name is unchanged or absent from the dto', async () => {
    const mock = createClientMock((call) => {
      if (call.table === 'branches' && call.op === 'update') {
        return { data: { id: 'br-1', business_id: 'biz-1', name: 'Blantyre Branch', code: 'BLT' }, error: null };
      }
      if (call.table === 'branches') return { data: { business_id: 'biz-1', name: 'Blantyre Branch', code: 'BLT' }, error: null };
      return { data: null, error: null };
    });
    const repository = new BranchRepository(mock.client);
    // Same name: nothing to sync.
    await repository.updateBranch('br-1', { name: 'Blantyre Branch' });
    // No name at all (e.g. toggling is_active): nothing to sync, no pre-read.
    await repository.updateBranch('br-1', { location: 'Chichiri' });
    expect(mock.updates('inventory_locations')).toHaveLength(0);
    const preReads = mock.calls.filter(
      (c) => c.table === 'branches' && c.op === 'select' && c.terminal === 'maybeSingle',
    );
    expect(preReads).toHaveLength(1); // only the same-name call pre-read
  });
});

describe('WP-18 interim HEALTHCARE single-site branch guard', () => {
  it('allows creating the first branch for a HEALTHCARE org with zero existing branches', async () => {
    const mock = createClientMock((call) => {
      if (call.table === 'businesses') {
        return { data: { operating_models: ['HEALTHCARE'] }, error: null };
      }
      if (call.table === 'branches' && call.op === 'select') {
        return { data: [], error: null };
      }
      if (call.table === 'branches' && call.op === 'insert') {
        return { data: { id: 'br-1', business_id: 'biz-hc', name: 'Main Clinic', code: 'MAIN' }, error: null };
      }
      if (call.table === 'inventory_locations' && call.op === 'insert') {
        return { data: { id: 'loc-1', business_id: 'biz-hc', branch_id: 'br-1', name: 'Main Clinic' }, error: null };
      }
      return { data: null, error: null };
    });

    const repository = new BranchRepository(mock.client);
    const result = await repository.createWithLocation({
      business_id: 'biz-hc',
      name: 'Main Clinic',
      code: 'MAIN',
      is_active: true,
    });
    expect(result.branch.id).toBe('br-1');
  });

  it('rejects creating a 2nd branch for a HEALTHCARE org (and preserves existing multi-branch orgs without allowing new ones)', async () => {
    const mock = createClientMock((call) => {
      if (call.table === 'businesses') {
        return { data: { operating_models: ['PRODUCT_SALES', 'HEALTHCARE'] }, error: null };
      }
      if (call.table === 'branches' && call.op === 'select') {
        return { data: [{ id: 'br-existing-1' }], error: null };
      }
      return { data: null, error: null };
    });

    const repository = new BranchRepository(mock.client);
    await expect(
      repository.createWithLocation({
        business_id: 'biz-hc',
        name: 'Second Clinic',
        code: 'SEC',
        is_active: true,
      }),
    ).rejects.toThrow(/Multi-site clinics are not yet supported/i);

    await expect(
      repository.createBranch({
        business_id: 'biz-hc',
        name: 'Second Clinic',
        code: 'SEC',
        is_active: true,
      }),
    ).rejects.toThrow(/Multi-site clinics are not yet supported/i);

    expect(mock.calls.some((c) => c.table === 'branches' && c.op === 'insert')).toBe(false);
  });

  it('allows creating additional branches for non-HEALTHCARE businesses', async () => {
    const mock = createClientMock((call) => {
      if (call.table === 'businesses') {
        return { data: { operating_models: ['PRODUCT_SALES'] }, error: null };
      }
      if (call.table === 'branches' && call.op === 'insert') {
        return { data: { id: 'br-2', business_id: 'biz-retail', name: 'Lilongwe Branch', code: 'LLW' }, error: null };
      }
      return { data: null, error: null };
    });

    const repository = new BranchRepository(mock.client);
    const branch = await repository.createBranch({
      business_id: 'biz-retail',
      name: 'Lilongwe Branch',
      code: 'LLW',
      is_active: true,
    });
    expect(branch.id).toBe('br-2');
  });
});

