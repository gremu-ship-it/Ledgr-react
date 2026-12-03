import { describe, expect, it } from 'vitest';
import {
  applyHealthcareBillTaxes,
  normaliseHealthcareTaxMode,
  resolveBillLineTax,
  type HealthcareTaxPolicy,
} from '../tax';
import type { TaxRatePeriod } from '@/lib/tax/taxConfiguration';

const PERIODS_16_PCT: TaxRatePeriod[] = [
  {
    id: 'cfg-1',
    tax_code: 'vat_standard',
    name: 'Standard VAT',
    rate: 16,
    is_active: true,
    effective_from: '2026-01-01',
    effective_to: null,
    mra_reference: 'Jurisdiction VAT Act',
  },
];

describe('healthcare tax policy & minor-unit calculator (DEF-19)', () => {
  it('defaults to statutory medical exemption (0% vat_exempt) under exempt mode', () => {
    const result = applyHealthcareBillTaxes([
      { category: 'consultation', total: 15_000 },
      { category: 'pharmacy', total: 5_000, productTaxCode: 'vat_standard' },
    ]);

    expect(result.subtotal).toBe(20_000);
    expect(result.taxableAmount).toBe(0);
    expect(result.tax).toBe(0);
    expect(result.total).toBe(20_000);
    expect(result.items.every((i) => i.taxCode === 'vat_exempt' && i.taxRate === 0 && i.taxAmount === 0)).toBe(true);
  });

  it('taxes only taxable product_tax_codes or configured categories in product_tax_codes mode', () => {
    const policy: HealthcareTaxPolicy = {
      mode: 'product_tax_codes',
      taxableCategories: ['procedure'],
      vatRegistered: true,
      taxPeriods: PERIODS_16_PCT,
      asOfDate: '2026-12-03',
    };

    const result = applyHealthcareBillTaxes(
      [
        { category: 'consultation', total: 15_000 },
        { category: 'pharmacy', total: 2_500, productTaxCode: 'vat_exempt' },
        { category: 'pharmacy', total: 10_000, productTaxCode: 'vat_standard' },
        { category: 'procedure', total: 5_000 },
      ],
      policy,
    );

    expect(result.subtotal).toBe(32_500);
    expect(result.taxableAmount).toBe(15_000);
    expect(result.tax).toBe(2_400); // 16% of (10,000 + 5,000)
    expect(result.total).toBe(34_900);
    expect(result.items.map((i) => i.taxCode)).toEqual([
      'vat_exempt',
      'vat_exempt',
      'vat_standard',
      'vat_standard',
    ]);
  });

  it('falls back to supported default standard VAT (17.5%) in standard_vat mode when vatRegistered=true', () => {
    const policy: HealthcareTaxPolicy = {
      mode: 'standard_vat',
      vatRegistered: true,
      taxPeriods: [],
      asOfDate: '2026-12-03',
    };

    const result = applyHealthcareBillTaxes(
      [
        { category: 'consultation', total: 10_000 },
        { category: 'laboratory', total: 5_000, productTaxCode: 'vat_zero' },
      ],
      policy,
    );

    expect(result.subtotal).toBe(15_000);
    expect(result.taxableAmount).toBe(10_000);
    expect(result.tax).toBe(1_750);
    expect(result.total).toBe(16_750);
    expect(result.items[1]).toMatchObject({ taxCode: 'vat_zero', taxRate: 0, taxAmount: 0 });
  });

  it('keeps non-VAT-registered businesses at 0% even under standard_vat mode', () => {
    const resolved = resolveBillLineTax(
      { category: 'consultation', total: 10_000 },
      { mode: 'standard_vat', vatRegistered: false, taxPeriods: PERIODS_16_PCT, asOfDate: '2026-12-03' },
    );
    expect(resolved).toEqual({ taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false });
  });

  it('normalises unknown tax modes safely to exempt', () => {
    expect(normaliseHealthcareTaxMode('unexpected')).toBe('exempt');
    expect(normaliseHealthcareTaxMode('product_tax_codes')).toBe('product_tax_codes');
    expect(normaliseHealthcareTaxMode('standard_vat')).toBe('standard_vat');
  });
});
