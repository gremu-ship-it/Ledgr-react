/**
 * Healthcare billing tax policy & exact minor-unit line-tax calculation (DEF-19).
 *
 * Malawi's Value Added Tax Act exempts core medical services and prescription
 * medicines by default (`healthcare_tax_mode = 'exempt'`, `vat_exempt` at 0%).
 * Clinics operating in non-exempt jurisdictions or selling taxable OTC / medical
 * device items alongside exempt clinical care configure `businesses.healthcare_tax_mode`
 * (`'product_tax_codes'` | `'standard_vat'`), `businesses.healthcare_taxable_categories`,
 * `products.sales_tax_code`, and effective-dated rates in `public.tax_configurations`.
 */

import { fromMinorUnits, roundMoney, sumMinorUnits, toMinorUnits } from '@/lib/healthcare/money';
import { resolveTaxRate, type TaxRatePeriod } from '@/lib/tax/taxConfiguration';

export type HealthcareTaxMode = 'exempt' | 'product_tax_codes' | 'standard_vat';

export interface HealthcareTaxPolicy {
  mode: HealthcareTaxMode;
  taxableCategories?: readonly string[];
  vatRegistered?: boolean;
  taxPeriods?: readonly TaxRatePeriod[];
  asOfDate?: string;
  /** Explicit decimal rate override (e.g. `0.175` for 17.5%) supplied by caller/test. */
  explicitRateFraction?: number | null;
}

export interface TaxableLineDescriptor {
  category: string;
  total: number;
  productTaxCode?: string | null;
}

export interface ResolvedLineTax {
  taxCode: string;
  taxRate: number;
  taxAmount: number;
  isTaxable: boolean;
}

export const DEFAULT_HEALTHCARE_TAX_POLICY: HealthcareTaxPolicy = {
  mode: 'exempt',
  taxableCategories: [],
  vatRegistered: true,
};

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function normaliseHealthcareTaxMode(value: unknown): HealthcareTaxMode {
  if (value === 'product_tax_codes' || value === 'standard_vat' || value === 'exempt') {
    return value;
  }
  return 'exempt';
}

/**
 * Resolve the effective decimal VAT fraction (`0.175` for 17.5%) for a
 * business from `tax_configurations` or the evidenced default schedule.
 */
export function resolveStandardVatFraction(policy: HealthcareTaxPolicy): number {
  if (typeof policy.explicitRateFraction === 'number' && Number.isFinite(policy.explicitRateFraction)) {
    return Math.max(0, policy.explicitRateFraction);
  }
  const asOf = policy.asOfDate || todayIsoDate();
  const resolution = resolveTaxRate(policy.taxPeriods ?? [], 'vat_standard', asOf);
  if (resolution.status === 'configured' || resolution.status === 'supported_default') {
    return Math.max(0, resolution.rateFraction);
  }
  if (resolution.status === 'ambiguous') {
    throw new Error(
      `Multiple active tax_configurations periods for vat_standard cover ${asOf}; resolve overlapping periods before invoicing.`,
    );
  }
  return 0;
}

/** Compute exact minor-unit tax for a single healthcare bill line. */
export function resolveBillLineTax(
  line: TaxableLineDescriptor,
  policy: HealthcareTaxPolicy = DEFAULT_HEALTHCARE_TAX_POLICY,
): ResolvedLineTax {
  const amountMinor = Math.max(0, toMinorUnits(line.total));
  if (amountMinor === 0) {
    return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
  }

  // Caller-supplied flat rate override (e.g. non-exempt jurisdiction preview).
  if (typeof policy.explicitRateFraction === 'number' && Number.isFinite(policy.explicitRateFraction)) {
    const rate = Math.max(0, policy.explicitRateFraction);
    if (rate === 0) {
      return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
    }
    const taxMinor = Math.round(amountMinor * rate);
    return {
      taxCode: 'vat_standard',
      taxRate: rate,
      taxAmount: fromMinorUnits(taxMinor),
      isTaxable: true,
    };
  }

  if (policy.mode === 'exempt') {
    return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
  }

  const productTaxCode = line.productTaxCode ?? null;
  const taxableCats = new Set((policy.taxableCategories ?? []).map((c) => c.toLowerCase()));
  const categoryTaxable = taxableCats.has(line.category.toLowerCase());

  if (policy.mode === 'product_tax_codes') {
    if (productTaxCode === 'vat_zero') {
      return { taxCode: 'vat_zero', taxRate: 0, taxAmount: 0, isTaxable: false };
    }
    if (productTaxCode === 'vat_exempt' || productTaxCode === 'none') {
      return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
    }
    const shouldTax = productTaxCode === 'vat_standard' || (productTaxCode == null && categoryTaxable);
    if (!shouldTax || policy.vatRegistered === false) {
      return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
    }
    const rate = resolveStandardVatFraction(policy);
    if (rate <= 0) {
      return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
    }
    const taxMinor = Math.round(amountMinor * rate);
    return {
      taxCode: 'vat_standard',
      taxRate: rate,
      taxAmount: fromMinorUnits(taxMinor),
      isTaxable: true,
    };
  }

  // mode === 'standard_vat'
  if (policy.vatRegistered === false) {
    return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
  }
  if (productTaxCode === 'vat_zero') {
    return { taxCode: 'vat_zero', taxRate: 0, taxAmount: 0, isTaxable: false };
  }
  if (productTaxCode === 'vat_exempt' || productTaxCode === 'none') {
    return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
  }
  if (taxableCats.size > 0 && !categoryTaxable) {
    return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
  }

  const rate = resolveStandardVatFraction(policy);
  if (rate <= 0) {
    return { taxCode: 'vat_exempt', taxRate: 0, taxAmount: 0, isTaxable: false };
  }
  const taxMinor = Math.round(amountMinor * rate);
  return {
    taxCode: 'vat_standard',
    taxRate: rate,
    taxAmount: fromMinorUnits(taxMinor),
    isTaxable: true,
  };
}

/** Annotate bill items with line tax fields and aggregate subtotal / tax / total. */
export function applyHealthcareBillTaxes<T extends TaxableLineDescriptor>(
  items: readonly T[],
  policy: HealthcareTaxPolicy = DEFAULT_HEALTHCARE_TAX_POLICY,
): {
  items: Array<T & { taxCode: string; taxRate: number; taxAmount: number }>;
  subtotal: number;
  taxableAmount: number;
  tax: number;
  total: number;
} {
  const subtotalMinors: number[] = [];
  const taxableMinors: number[] = [];
  const taxMinors: number[] = [];

  const annotated = items.map((item) => {
    const lineMinor = Math.max(0, toMinorUnits(item.total));
    subtotalMinors.push(lineMinor);

    const resolved = resolveBillLineTax(item, policy);
    const taxMinor = toMinorUnits(resolved.taxAmount);
    taxMinors.push(taxMinor);
    if (resolved.isTaxable) {
      taxableMinors.push(lineMinor);
    }

    return {
      ...item,
      taxCode: resolved.taxCode,
      taxRate: resolved.taxRate,
      taxAmount: resolved.taxAmount,
    };
  });

  const subtotalMinor = sumMinorUnits(subtotalMinors);
  const taxableMinor = sumMinorUnits(taxableMinors);
  const taxMinor = sumMinorUnits(taxMinors);

  return {
    items: annotated,
    subtotal: fromMinorUnits(subtotalMinor),
    taxableAmount: fromMinorUnits(taxableMinor),
    tax: fromMinorUnits(taxMinor),
    total: roundMoney(fromMinorUnits(subtotalMinor + taxMinor)),
  };
}
