/**
 * The product-type vocabulary, in one place.
 *
 * `products.product_type` is a TEXT column constrained (migration
 * 20261103000000_manufacturing_foundation §2) to the union of two vocabularies:
 *
 *   Manufacturing  raw_material · wip · finished_good · trading_good
 *   Legacy app     product · service · goods · inventory
 *
 * The legacy values are still accepted because the shipped UI wrote them; the
 * manufacturing four are authoritative for new data. Nothing in the database
 * reclassifies an existing row, so *every read path must tolerate all eight*.
 *
 * Why this module exists
 * ---------------------
 * The Products page used to model the column as `'product' | 'service'`. Three
 * consequences, all visible to a user raising a supplier bill:
 *
 *   1. A `raw_material` / `finished_good` / `trading_good` row could not be
 *      created or reclassified, and editing one silently rewrote it to
 *      `'product'` or `'service'` because the form's `<select>` had no option
 *      for the stored value.
 *   2. Inventory tracking was gated on `product_type === 'product'`, so the
 *      accounting block (inventory + cost-of-sales accounts) never appeared for
 *      a raw material or a trading good — precisely the items whose purchase
 *      should capitalise onto the balance sheet.
 *   3. The list printed the raw column value, so a user saw "RAW_MATERIAL"
 *      rather than "Raw Material".
 *
 * Keep this module free of React so the pickers, the Products page, the DAL and
 * the tests can all share it.
 */

/** Every value the `products_product_type_check` constraint admits. */
export const PRODUCT_TYPE_VALUES = [
  'raw_material',
  'wip',
  'finished_good',
  'trading_good',
  'product',
  'service',
  'goods',
  'inventory',
] as const;

export type ProductTypeValue = (typeof PRODUCT_TYPE_VALUES)[number];

/**
 * The four types a user may *choose* when creating or editing a product.
 *
 * `wip` is deliberately absent: work in progress is produced by a production
 * run, never typed in by hand, and `service` is handled separately because it
 * is plan-gated. `goods` and `inventory` are legacy aliases that normalise to
 * `trading_good` — offering them again would just re-fragment the vocabulary.
 */
export const SELECTABLE_PRODUCT_TYPES = ['trading_good', 'raw_material', 'finished_good'] as const;

export type SelectableProductType = (typeof SELECTABLE_PRODUCT_TYPES)[number];

/** Legacy marketing/service value, kept because the constraint and POS rely on it. */
export const SERVICE_PRODUCT_TYPE = 'service';

/** Labels shown to a user. Deliberately plain language, not the column value. */
export const PRODUCT_TYPE_LABELS: Record<ProductTypeValue, string> = {
  raw_material: 'Raw Material',
  wip: 'Work in Progress',
  finished_good: 'Finished Good',
  trading_good: 'Trading Good',
  // `product` was the old "physical product" value. It is a trading good in
  // every accounting sense, so it reads as one.
  product: 'Trading Good',
  service: 'Service',
  goods: 'Trading Good',
  inventory: 'Trading Good',
};

/**
 * Legacy primary values that predate the manufacturing vocabulary. Used only to
 * decide whether the stored value should be *upgraded* the next time the row is
 * saved — see `canonicaliseProductType`.
 */
const LEGACY_TYPES: ReadonlySet<string> = new Set(['product', 'goods', 'inventory']);

/** True when the stored value is one this app can still read. */
export function isKnownProductType(value: string | null | undefined): value is ProductTypeValue {
  return typeof value === 'string' && (PRODUCT_TYPE_VALUES as readonly string[]).includes(value);
}

/**
 * The value to persist. Unknown/legacy values collapse onto a canonical type so
 * that saving an old row upgrades it instead of preserving the drift.
 */
export function canonicaliseProductType(value: string | null | undefined): ProductTypeValue {
  if (isKnownProductType(value)) {
    if (LEGACY_TYPES.has(value)) return 'trading_good';
    return value;
  }
  // A NULL is only possible on rows written before the DEFAULT existed; the
  // constraint's backfill already repaired those to trading_good.
  return 'trading_good';
}

/**
 * The value to *show* in an edit form's type `<select>`.
 *
 * Unlike `canonicaliseProductType` this only guarantees the result has a
 * matching `<option>`: legacy aliases collapse to `trading_good` (a strict
 * synonym, so nothing is lost), and a genuine `raw_material` / `finished_good`
 * / `wip` is returned untouched so opening the modal cannot reclassify it.
 *
 * This matters because a `<select>` whose value matches no option silently
 * renders the first option while the form state still holds the old value — the
 * user sees "Trading Good" for a raw material and only finds out when the bill
 * of materials stops resolving.
 */
export function toSelectableProductType(
  value: string | null | undefined,
): ProductTypeValue {
  return canonicaliseProductType(value);
}

/**
 * True for the one type that is *not* a physical thing you hold in stock.
 *
 * Every other predicate in the app ("does this line move stock?", "should this
 * appear in a bill line?", "can POS sell it?") is really this question.
 */
export function isServiceType(value: string | null | undefined): boolean {
  return value === SERVICE_PRODUCT_TYPE;
}

/**
 * True when a product may legitimately appear on a **purchase** document
 * (supplier bill, expense line, purchase order, goods receipt).
 *
 * That is every physical type — raw materials, WIP, finished goods and trading
 * goods alike. A service can be purchased too (a subcontractor, a haulier), so
 * it is not excluded here; callers that want to hide services from a stock
 * picker must filter on `track_inventory` instead of guessing from the type.
 */
export function isPurchasableType(value: string | null | undefined): boolean {
  return isKnownProductType(value) || value === null || value === undefined;
}

/** True when buying this type should capitalise onto the balance sheet. */
export function capitalisesOnPurchase(product: {
  product_type: string | null;
  track_inventory: boolean;
}): boolean {
  return product.track_inventory && !isServiceType(product.product_type);
}

/** Display label with a safe fallback for a value the constraint has not seen. */
export function productTypeLabel(value: string | null | undefined): string {
  if (isKnownProductType(value)) return PRODUCT_TYPE_LABELS[value];
  if (!value) return 'Trading Good';
  // A future type the UI does not know yet: show it rather than lie about it.
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * The distinct types a filter UI should offer, in display order.
 *
 * Distinct from `PRODUCT_TYPE_LABELS`, which has an entry per *column value*:
 * four of them (`product`, `goods`, `inventory`, `trading_good`) all read
 * "Trading Good". Iterate this list — not the label map — when rendering one
 * control per type, so a future alias added for a migration does not silently
 * grow the filter bar.
 */
export const PRODUCT_TYPE_FILTER_ORDER: readonly ProductTypeValue[] = [
  'raw_material',
  'wip',
  'finished_good',
  'trading_good',
  'service',
];

/**
 * Ordering for grouped pickers. Raw materials first, because a supplier bill is
 * most often a materials purchase, then services, then everything held for
 * resale — which is how the Products page groups them too.
 */
const TYPE_ORDER: readonly ProductTypeValue[] = [
  'raw_material',
  'wip',
  'finished_good',
  'trading_good',
  'product',
  'goods',
  'inventory',
  'service',
];

export function productTypeSortIndex(value: string | null | undefined): number {
  const index = isKnownProductType(value) ? TYPE_ORDER.indexOf(value) : TYPE_ORDER.length;
  return index === -1 ? TYPE_ORDER.length : index;
}

/**
 * Stable, human-readable ordering for any product list shown in a picker:
 * physical items before services, raw materials before finished goods, then
 * alphabetical within a type.
 */
export function compareProductsForPicker(
  a: { name: string; product_type?: string | null },
  b: { name: string; product_type?: string | null },
): number {
  const byType = productTypeSortIndex(a.product_type) - productTypeSortIndex(b.product_type);
  if (byType !== 0) return byType;
  return a.name.localeCompare(b.name);
}

export interface ProductTypeGroup<T> {
  type: ProductTypeValue;
  label: string;
  products: T[];
}

/**
 * Group a flat product list into `<optgroup>`-ready buckets.
 *
 * The supplier-bill picker used to render every row into one flat `<select>`
 * with the literal option text "Select product / service…". A business with 40
 * catalogue entries therefore gave the user no way to tell a bag of cement from
 * a consultancy package — and no indication that the raw material they had just
 * created was anywhere in the list. Grouping by type fixes the scanning problem
 * without hiding anything from anyone.
 *
 * Empty groups are dropped so a business with no services does not get an empty
 * heading.
 */
export function groupProductsByType<T extends { product_type?: string | null }>(
  products: readonly T[],
): ProductTypeGroup<T>[] {
  const buckets = new Map<ProductTypeValue, T[]>();
  for (const product of products) {
    const type = canonicaliseProductType(product.product_type);
    const bucket = buckets.get(type);
    if (bucket) bucket.push(product);
    else buckets.set(type, [product]);
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => productTypeSortIndex(a) - productTypeSortIndex(b))
    .map(([type, items]) => ({
      type,
      label: PRODUCT_TYPE_LABELS[type],
      products: [...items].sort((a, b) => {
        const left = (a as { name?: string }).name;
        const right = (b as { name?: string }).name;
        return left && right ? left.localeCompare(right) : 0;
      }),
    }));
}
