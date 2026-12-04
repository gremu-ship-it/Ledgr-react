import { describe, expect, it } from 'vitest';
import {
  PRODUCT_TYPE_FILTER_ORDER,
  PRODUCT_TYPE_VALUES,
  canonicaliseProductType,
  compareProductsForPicker,
  groupProductsByType,
  isServiceType,
  productTypeLabel,
  productTypeSortIndex,
  toSelectableProductType,
} from '@/lib/products/productTypes';

/**
 * The `products_product_type_check` constraint is the contract these functions
 * exist to honour. It admits eight values; the app's UI used to know two.
 */
describe('product type vocabulary', () => {
  it('covers every value the database CHECK constraint admits', () => {
    // Keep this list in step with 20261103000000_manufacturing_foundation.sql.
    expect([...PRODUCT_TYPE_VALUES].sort()).toEqual(
      ['finished_good', 'goods', 'inventory', 'product', 'raw_material', 'service', 'trading_good', 'wip'].sort(),
    );
  });

  it('labels every admissible value, including the ones the app never writes', () => {
    for (const value of PRODUCT_TYPE_VALUES) {
      expect(productTypeLabel(value)).toBeTruthy();
      // A label is prose, never the raw column value.
      expect(productTypeLabel(value)).not.toBe(value);
    }
  });

  it('reads a raw material as a raw material rather than collapsing it to "Product"', () => {
    expect(productTypeLabel('raw_material')).toBe('Raw Material');
    expect(productTypeLabel('finished_good')).toBe('Finished Good');
    expect(productTypeLabel('wip')).toBe('Work in Progress');
  });

  it('folds the legacy aliases onto trading_good without losing the meaning', () => {
    for (const legacy of ['product', 'goods', 'inventory'] as const) {
      expect(canonicaliseProductType(legacy)).toBe('trading_good');
      expect(productTypeLabel(legacy)).toBe('Trading Good');
    }
  });

  it('leaves the canonical types alone', () => {
    for (const value of ['raw_material', 'finished_good', 'wip', 'trading_good', 'service'] as const) {
      expect(canonicaliseProductType(value)).toBe(value);
    }
  });

  it('falls back to trading_good for NULL and unknown values instead of throwing', () => {
    // A future migration could add a type this build has never heard of; a
    // picker must still render rather than crash the purchasing screen.
    expect(canonicaliseProductType(null)).toBe('trading_good');
    expect(canonicaliseProductType(undefined)).toBe('trading_good');
    expect(canonicaliseProductType('mystery_type')).toBe('trading_good');
  });

  it('does not mistake a raw material for a service', () => {
    // The purchase-side predicates all reduce to this question. If a raw
    // material were classed as a service it would be filtered off the bill.
    expect(isServiceType('raw_material')).toBe(false);
    expect(isServiceType('finished_good')).toBe(false);
    expect(isServiceType('trading_good')).toBe(false);
    expect(isServiceType('service')).toBe(true);
    expect(isServiceType(null)).toBe(false);
  });
});

describe('PRODUCT_TYPE_FILTER_ORDER', () => {
  it('offers exactly one chip per distinguishable type', () => {
    // Four column values all label "Trading Good", so a filter bar must not be
    // driven off the label map.
    const labels = PRODUCT_TYPE_FILTER_ORDER.map((type) => productTypeLabel(type));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('covers every canonical type a row can carry', () => {
    const canonical = new Set(PRODUCT_TYPE_VALUES.map(canonicaliseProductType));
    for (const type of canonical) {
      expect(PRODUCT_TYPE_FILTER_ORDER).toContain(type);
    }
  });

  it('lists raw materials first, then work in progress and finished goods', () => {
    expect(PRODUCT_TYPE_FILTER_ORDER[0]).toBe('raw_material');
    expect(PRODUCT_TYPE_FILTER_ORDER.indexOf('wip')).toBeLessThan(
      PRODUCT_TYPE_FILTER_ORDER.indexOf('finished_good'),
    );
  });
});

describe('toSelectableProductType', () => {
  it('preserves every type the form offers an option for', () => {
    for (const value of ['raw_material', 'finished_good', 'wip', 'trading_good', 'service'] as const) {
      expect(toSelectableProductType(value)).toBe(value);
    }
  });

  it('collapses a legacy alias to the option that represents it', () => {
    // `product` has no option of its own; without this the select would render
    // the wrong type while the form state still held "product".
    for (const legacy of ['product', 'goods', 'inventory'] as const) {
      expect(toSelectableProductType(legacy)).toBe('trading_good');
    }
  });

  it('always returns a value that has an option in the create form', () => {
    const offered = new Set(['trading_good', 'raw_material', 'finished_good', 'wip', 'service']);
    for (const value of [...PRODUCT_TYPE_VALUES, null, undefined, 'future_type']) {
      expect(offered.has(toSelectableProductType(value))).toBe(true);
    }
  });
});

describe('groupProductsByType', () => {
  it('buckets a mixed catalogue so raw materials are a visible heading', () => {
    const groups = groupProductsByType([
      { name: 'Cement 50kg', product_type: 'raw_material' },
      { name: 'Consulting', product_type: 'service' },
      { name: 'Concrete block', product_type: 'trading_good' },
      { name: 'Cement bulk', product_type: 'raw_material' },
    ]);

    expect(groups.map((g) => g.type)).toEqual(['raw_material', 'trading_good', 'service']);
    expect(groups[0]).toMatchObject({ label: 'Raw Material' });
    expect(groups[0].products.map((p) => p.name)).toEqual(['Cement 50kg', 'Cement bulk']);
  });

  it('omits empty groups so a business without services gets no dead heading', () => {
    const groups = groupProductsByType([
      { name: 'Cement', product_type: 'raw_material' },
      { name: 'Sand', product_type: 'raw_material' },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].type).toBe('raw_material');
  });

  it('merges legacy aliases into the trading-good group instead of splitting it', () => {
    const groups = groupProductsByType([
      { name: 'Old product row', product_type: 'product' },
      { name: 'New trading good', product_type: 'trading_good' },
      { name: 'Imported goods', product_type: 'goods' },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].products.map((p) => p.name).sort()).toEqual([
      'Imported goods',
      'New trading good',
      'Old product row',
    ]);
  });

  it('handles an empty catalogue', () => {
    expect(groupProductsByType([])).toEqual([]);
  });
});

describe('picker ordering', () => {
  it('lists physical stock before services', () => {
    const order = ['service', 'trading_good', 'raw_material']
      .map((type) => ({ type, index: productTypeSortIndex(type) }))
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.type);
    expect(order).toEqual(['raw_material', 'trading_good', 'service']);
  });

  it('sorts by type then name, so a raw material precedes a service regardless of name', () => {
    const sorted = [
      { name: 'Aardvark Consulting', product_type: 'service' },
      { name: 'Zinc sheeting', product_type: 'raw_material' },
    ].sort(compareProductsForPicker);

    expect(sorted.map((p) => p.name)).toEqual(['Zinc sheeting', 'Aardvark Consulting']);
  });

  it('keeps an unknown type out of the way rather than at the top', () => {
    const sorted = [
      { name: 'Future type', product_type: 'unheard_of' },
      { name: 'Cement', product_type: 'raw_material' },
    ].sort(compareProductsForPicker);

    expect(sorted.map((p) => p.name)).toEqual(['Cement', 'Future type']);
  });
});
