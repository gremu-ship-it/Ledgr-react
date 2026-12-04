import { useMemo, useState, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import type { Row } from '@/dal/types/database';
import {
  compareProductsForPicker,
  groupProductsByType,
  isServiceType,
  productTypeLabel,
  type ProductTypeValue,
} from '@/lib/products/productTypes';

/**
 * A searchable, type-grouped product picker shared by every purchase-side and
 * sale-side line item table.
 *
 * Why not a `<select>` of every product
 * ------------------------------------
 * The screens this replaces rendered every product into one flat `<select>`.
 * For a business with more than a handful of catalogue entries that is
 * unusable: there is no way to search, and the only signal of what kind of item
 * you are looking at was the name. Worse, the picker offered the same flat list
 * on a supplier bill — where a raw material is the *expected* purchase — and on
 * a sales invoice, with no hint that the two needs differ.
 *
 * This picker searches by name, SKU and description, and groups options by
 * product type so "Raw Material" is a visible heading rather than a column
 * value the user has to know to look for.
 *
 * It is a native `<select>` under the hood, which keeps keyboard navigation,
 * mobile behaviour and the existing tests working; the search box simply filters
 * what the select contains.
 */
export function ProductPicker({
  value,
  onChange,
  products,
  placeholder = 'Select product…',
  searchPlaceholder = 'Search by name, SKU or description…',
  className,
  ariaLabel,
  emptyOptionLabel,
  disabled = false,
  emptyMessage,
}: {
  value: string;
  onChange: (productId: string) => void;
  products: readonly Row<'products'>[];
  placeholder?: string;
  searchPlaceholder?: string;
  className?: string;
  ariaLabel?: string;
  /** Label for the "clear" row. Defaults to the placeholder. */
  emptyOptionLabel?: string;
  disabled?: boolean;
  /** Copy shown when the catalogue itself is empty. */
  emptyMessage?: ReactNode;
}) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matching = needle
      ? products.filter((product) =>
          product.name.toLowerCase().includes(needle) ||
          (product.sku ?? '').toLowerCase().includes(needle) ||
          (product.description ?? '').toLowerCase().includes(needle) ||
          productTypeLabel(product.product_type).toLowerCase().includes(needle),
        )
      : products;
    return [...matching].sort(compareProductsForPicker);
  }, [products, query]);

  /**
   * A grouped list, except when a search is active: with a dozen hits the
   * headings just add vertical noise, and the user is looking at a short list
   * they already narrowed themselves.
   */
  const groups = useMemo(
    () => (query.trim() ? null : groupProductsByType(filtered)),
    [filtered, query],
  );

  // The selected product may have been filtered out of the visible options by
  // the current search. Keep it in the list, otherwise the browser silently
  // resets the select to the placeholder and the user loses their choice.
  const selected = useMemo(
    () => products.find((product) => product.id === value) ?? null,
    [products, value],
  );
  const selectedIsFilteredOut = Boolean(selected) && !filtered.some((p) => p.id === selected!.id);

  const noMatches = filtered.length === 0 && products.length > 0;

  return (
    <div className="min-w-0 space-y-1">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchPlaceholder}
          aria-label={ariaLabel ? `${ariaLabel} — search` : 'Search products'}
          disabled={disabled}
          className="w-full rounded border border-gray-200 bg-white py-1 pl-7 pr-6 text-xs text-gray-700 placeholder:text-gray-400 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-gray-50"
        />
        {query ? (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Clear product search"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-400 hover:text-gray-600"
          >
            <X className="h-3 w-3" />
          </button>
        ) : null}
      </div>

      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={ariaLabel ?? 'Product'}
        disabled={disabled}
        className={className ?? 'w-full rounded bg-transparent px-1 py-0.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500'}
      >
        <option value="">{emptyOptionLabel ?? placeholder}</option>

        {selectedIsFilteredOut && selected ? (
          <option value={selected.id}>
            {selected.name}{selected.sku ? ` — ${selected.sku}` : ''}
          </option>
        ) : null}

        {groups
          ? groups.map((group) => (
              <optgroup key={group.type} label={group.label}>
                {group.products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {optionLabel(product)}
                  </option>
                ))}
              </optgroup>
            ))
          : filtered.map((product) => (
              <option key={product.id} value={product.id}>
                {optionLabel(product)}
              </option>
            ))}
      </select>

      {selected ? (
        <p className="flex flex-wrap items-center gap-x-2 text-[11px] text-gray-500">
          <span
            className={`rounded px-1.5 py-0.5 font-medium ${productTypeBadgeClass(selected.product_type)}`}
          >
            {productTypeLabel(selected.product_type)}
          </span>
          {selected.unit_of_measure ? <span>per {selected.unit_of_measure}</span> : null}
          {isServiceType(selected.product_type)
            ? <span>not stocked</span>
            : selected.track_inventory
              ? <span>stock-tracked</span>
              : <span>expensed on purchase</span>}
        </p>
      ) : null}

      {noMatches ? (
        <p className="text-[11px] text-gray-500">
          No product matches “{query}”. Clear the search to see all {products.length}.
        </p>
      ) : null}

      {/* An empty catalogue is the most confusable state in the whole bill form:
          the dropdown looks identical to a broken one. Several live tenants have
          no product rows at all, so say what is wrong and where to fix it rather
          than leaving a bare placeholder. */}
      {products.length === 0 ? (
        <p className="text-[11px] text-amber-700">
          {emptyMessage ?? (
            <>
              No items in your catalogue yet. Add them under{' '}
              <span className="font-medium">Products &amp; Inventory</span> — raw materials are
              ordinary catalogue items and will appear here once created.
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Option text: the product name, plus the SKU when one exists.
 *
 * The unit of measure is deliberately *not* appended here. Callers (and their
 * tests) treat an option's text as the item's name — "Cement 50kg" is the item,
 * "BAG" is how you buy it — and folding the unit in makes every option longer
 * than the column showing it. It is surfaced in the hint below the select
 * instead, where it is read next to the quantity the user is about to type.
 */
function optionLabel(product: Row<'products'>): string {
  return product.sku ? `${product.name} — ${product.sku}` : product.name;
}

/** Same colour language as the Products page, so a type looks the same everywhere. */
function productTypeBadgeClass(productType: string | null | undefined): string {
  switch (productType) {
    case 'raw_material':
      return 'bg-amber-50 text-amber-700';
    case 'finished_good':
      return 'bg-emerald-50 text-emerald-700';
    case 'wip':
      return 'bg-orange-50 text-orange-700';
    case 'service':
      return 'bg-purple-50 text-purple-700';
    default:
      return 'bg-blue-50 text-blue-700';
  }
}

export type { ProductTypeValue };
