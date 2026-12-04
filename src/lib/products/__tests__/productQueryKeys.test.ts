import { describe, expect, it, vi } from 'vitest';
import { invalidateProductCaches } from '@/lib/products/productQueryKeys';

/**
 * The cache-key bug, pinned.
 *
 * React Query matches keys by *prefix*, and `['products_all', id]` is not
 * prefixed by `['products']` — the first element differs. Saving a product used
 * to invalidate only `['products']`, so the supplier-bill picker (which reads
 * `['products_all', id]`) kept serving its cached catalogue for up to five
 * minutes. A raw material added on the Products page was genuinely absent from
 * the bill's dropdown, which is precisely how the reported bug presented.
 */
function fakeQueryClient() {
  const invalidateQueries = vi.fn();
  return { client: { invalidateQueries } as never, invalidateQueries };
}

/** Every key the app reads product rows under. */
const PRODUCT_KEYS_READ = [
  ['products', 'business-1'],
  ['products', 'all', 'business-1'],            // Expenses + Income pickers
  ['products', 'mobile-expense', 'business-1'], // QuickExpenseMobile
  ['products', 'mobile-income', 'business-1'],  // QuickIncomeMobile
  ['products_all', 'business-1'],               // legacy key, still tolerated
  ['products_all_mobile_expense', 'business-1'],
  ['products_all_mobile_income', 'business-1'],
  ['products_trackable', 'business-1'],         // Warehouse / Transfers
  ['manufacturing', 'mrp-products', 'business-1'],
];

describe('invalidateProductCaches', () => {
  it('reaches the supplier-bill picker cache, not just the Products page', () => {
    const { client, invalidateQueries } = fakeQueryClient();
    invalidateProductCaches(client);

    const keys = invalidateQueries.mock.calls.map((call: unknown[]) => {
      const [arg] = call as [{ queryKey: unknown[] }];
      return arg.queryKey;
    });

    // `['products']` alone is the bug.
    expect(keys).toContainEqual(['products']);
    expect(keys.some((key: unknown[]) => key[0] === 'products_all')).toBe(true);
    expect(keys.some((key: unknown[]) => key[0] === 'products_trackable')).toBe(true);
  });

  it('covers every key the app reads products under', () => {
    const { client, invalidateQueries } = fakeQueryClient();
    invalidateProductCaches(client);

    const keys = invalidateQueries.mock.calls.map((call: unknown[]) => {
      const [arg] = call as [{ queryKey: unknown[] }];
      return arg.queryKey[0];
    });

    for (const readKey of PRODUCT_KEYS_READ) {
      // A key is reached either by the `products` prefix stem or by an
      // explicit invalidation.
      const reached =
        keys.includes('products') && readKey[0] === 'products'
          ? true
          : keys.includes(readKey[0]);
      expect(reached, `no invalidation reaches ${JSON.stringify(readKey)}`).toBe(true);
    }
  });

  it('also refreshes the MRP demand list, which reads the catalogue under its own stem', () => {
    const { client, invalidateQueries } = fakeQueryClient();
    invalidateProductCaches(client);

    const called = invalidateQueries.mock.calls.some((call: unknown[]) => {
      const [arg] = call as [{ queryKey: unknown[] }];
      return arg.queryKey[0] === 'manufacturing' && arg.queryKey[1] === 'mrp-products';
    });
    expect(called).toBe(true);
  });
});
