/**
 * IC 2026-09-25 P8 & WP-03 (DEF-05) — which Supabase REST reads the service
 * worker may ever answer from its runtime cache.
 *
 * Policy (ALLOWLIST, fail-closed):
 *   1. Financial, healthcare PHI, and patient/customer-identifying endpoints
 *      (`contacts`, all clinical/patient/lab/pharmacy/inpatient/insurance tables,
 *      financial/ledger/stock/RPCs/views) are ALWAYS `NetworkOnly`.
 *   2. ONLY the explicit non-PHI reference allowlist
 *      (`SAFE_REFERENCE_REST_RESOURCE_PREFIXES`) may use `NetworkFirst`
 *      (`ledgr-api-cache`).
 *   3. Every other `/rest/v1/*` path defaults to `NetworkOnly` in `vite.config.ts`.
 *
 * Kept as plain string data so `vite.config.ts` can embed it in a RegExp
 * source (workbox serialises `urlPattern` with `toString()`).
 */
export const FINANCIAL_REST_RESOURCE_PREFIXES: readonly string[] = [
  'rpc/', 'v_',
  'accounting_periods', 'accounts', 'bank_', 'budget', 'depreciation_schedules',
  'employee_', 'employees', 'exchange_rates', 'expense', 'fixed_assets', 'fx_revaluations',
  'inventory_', 'invoice', 'journal_', 'loan', 'partner_invoices', 'paye_bands',
  'payroll_', 'pos_', 'recurring_invoices', 'share_transactions', 'stock_',
  'subscription_payments', 'tax_', 'audit_log',
];

export const PHI_REST_RESOURCE_PREFIXES: readonly string[] = [
  'bed_allocations',
  'clinical_',
  'contacts',
  'dispensation_records',
  'doctor_fee_',
  'healthcare_appointments',
  'hospital_',
  'inpatient_',
  'insurance_',
  'lab_',
  'medication_',
  'patient',
  'prescription',
  'radiology_',
];

export const SAFE_REFERENCE_REST_RESOURCE_PREFIXES: readonly string[] = [
  'branches',
  'businesses',
  'departments',
  'healthcare_service_catalogue',
  'inventory_locations',
  'product_categories',
  'products',
  'profiles',
];

const escapePrefix = (p: string) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** RegExp source for the path part AFTER `/rest/v1/` that is strictly NetworkOnly. */
export const FINANCIAL_REST_PATH_SOURCE = `(?:${[
  ...FINANCIAL_REST_RESOURCE_PREFIXES,
  ...PHI_REST_RESOURCE_PREFIXES,
]
  .map(escapePrefix)
  .join('|')})`;

/** RegExp source for allowlisted non-PHI reference paths AFTER `/rest/v1/`. */
export const SAFE_REFERENCE_REST_PATH_SOURCE = `(?:${SAFE_REFERENCE_REST_RESOURCE_PREFIXES
  .map(escapePrefix)
  .join('|')})(?:[/?]|$)`;

/** True when a REST resource path (after /rest/v1/) is financial or PHI and must never be SW-cached. */
export function isFinancialRestResource(resourcePath: string): boolean {
  return new RegExp(`^${FINANCIAL_REST_PATH_SOURCE}`).test(resourcePath);
}

/** True ONLY when a REST resource path (after /rest/v1/) is on the non-PHI reference allowlist. */
export function isAllowlistedCacheableRestResource(resourcePath: string): boolean {
  return (
    !isFinancialRestResource(resourcePath) &&
    new RegExp(`^${SAFE_REFERENCE_REST_PATH_SOURCE}`).test(resourcePath)
  );
}
