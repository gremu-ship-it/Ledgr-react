import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../../types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import { InventoryRepository } from '../InventoryRepository';

function makeClient() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const query: Record<string, (...args: unknown[]) => unknown> = {};
  const chain = (method: string) => (...args: unknown[]) => {
    calls.push({ method, args });
    return query;
  };
  Object.assign(query, {
    select: chain('select'),
    eq: chain('eq'),
    is: chain('is'),
    order: chain('order'),
    then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(onFulfilled, onRejected),
  });
  return {
    client: { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>,
    calls,
  };
}

describe('InventoryRepository generic product scoping', () => {
  it('excludes healthcare catalogue rows from generic product pickers by default', async () => {
    const { client, calls } = makeClient();
    const repo = new InventoryRepository(client);

    await repo.findAllProducts('business-1');
    await repo.findTrackableProducts('business-1');

    expect(calls.filter((call) => call.method === 'is')).toContainEqual({
      method: 'is', args: ['healthcare_item_type', null],
    });
    expect(calls.filter((call) => call.method === 'is').filter((call) => call.args[0] === 'healthcare_item_type')).toHaveLength(2);
  });

  it('keeps healthcare rows available to explicit accounting/export and healthcare inventory reads', async () => {
    const { client, calls } = makeClient();
    const repo = new InventoryRepository(client);

    await repo.findAllProducts('business-1', true);
    await repo.findAllWithDetails('business-1');
    expect(calls.filter((call) => call.method === 'is' && String(call.args[0]).includes('healthcare_item_type'))).toEqual([]);

    await repo.findAllWithDetails('business-1', undefined, false);
    expect(calls.filter((call) => call.method === 'is')).toContainEqual({
      method: 'is', args: ['products.healthcare_item_type', null],
    });
  });
});
