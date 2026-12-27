import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../types/database';
import { InventoryRepository } from '../InventoryRepository';

describe('InventoryRepository.findInventoryAccountIds', () => {
  it('reads every product link without live-product filters and de-duplicates IDs', async () => {
    const rows = [
      { inventory_account_id: 'inventory-1', is_active: true, deleted_at: null },
      { inventory_account_id: 'inventory-2', is_active: false, deleted_at: '2026-01-01T00:00:00Z' },
      { inventory_account_id: 'inventory-1', is_active: false, deleted_at: null },
      { inventory_account_id: null, is_active: true, deleted_at: null },
    ];
    const eq = vi.fn(() => Promise.resolve({ data: rows, error: null }));
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ select }));
    const repository = new InventoryRepository({ from } as unknown as SupabaseClient<Database>);

    await expect(repository.findInventoryAccountIds('business-1')).resolves.toEqual([
      'inventory-1', 'inventory-2',
    ]);
    expect(from).toHaveBeenCalledWith('products');
    expect(select).toHaveBeenCalledWith('inventory_account_id');
    expect(eq).toHaveBeenCalledWith('business_id', 'business-1');
    expect(eq).toHaveBeenCalledTimes(1);
  });
});
