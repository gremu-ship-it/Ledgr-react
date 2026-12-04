import type { QueryClient } from '@tanstack/react-query';

/**
 * Every query key that holds product catalogue data, in one place.
 *
 * The bug this fixes
 * ------------------
 * The catalogue is read under several different keys depending on the screen:
 *
 *   ['products', businessId]              Products page list
 *   ['products_all', businessId]          Expenses + Income pickers, Transfers
 *   ['products_all_mobile_expense', id]   mobile quick-expense picker
 *   ['products_all_mobile_income', id]    mobile quick-income picker
 *   ['products_trackable', businessId]    Warehouse / stock pickers
 *   ['manufacturing', 'mrp-products', id] MRP demand picker
 *
 * Saving a product invalidated only `['products']`. React Query matches keys by
 * *prefix*, and `'products_all'` is not prefixed by `'products'` — the first
 * array element differs. So the supplier-bill picker kept serving its cached
 * list for up to its 5-minute `staleTime` after a raw material was created,
 * and the new material genuinely was not in the dropdown.
 *
 * A user reads that as "direct materials don't appear on a supplier bill",
 * because the only way they ever saw the problem was right after adding one.
 *
 * All product caches now share the `products` *stem* so a single prefix
 * invalidation reaches every one of them, and the explicit list below keeps
 * callers honest for keys that live under a different stem.
 */

/** Stem shared by every product-catalogue query key. */
export const PRODUCTS_KEY = 'products' as const;

/**
 * Keys that carry catalogue rows but do not sit under the `products` stem.
 * Kept as data so `invalidateProductCaches` cannot silently miss one again when
 * a new picker is added — add the key here at the same time.
 */
const EXTRA_PRODUCT_KEYS = [
  'products_all',
  'products_all_mobile_expense',
  'products_all_mobile_income',
  'products_trackable',
] as const;

/** Keys for the pickers that read products for something other than stock. */
const CROSS_MODULE_PRODUCT_KEYS = [
  ['manufacturing', 'mrp-products'],
] as const;

/**
 * Invalidate every cached product list after the catalogue changes.
 *
 * Call this instead of `invalidateQueries({ queryKey: ['products'] })` whenever
 * a product is created, edited, soft-deleted, or imported. Restocking is not a
 * catalogue change and should use the inventory keys in `queryInvalidation.ts`
 * instead.
 */
export function invalidateProductCaches(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: [PRODUCTS_KEY] });
  for (const key of EXTRA_PRODUCT_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
  for (const key of CROSS_MODULE_PRODUCT_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [...key] });
  }
}
