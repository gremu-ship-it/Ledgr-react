import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  isFinancialRestResource,
  isAllowlistedCacheableRestResource,
  FINANCIAL_REST_PATH_SOURCE,
  SAFE_REFERENCE_REST_PATH_SOURCE,
} from '../swApiCachePolicy';

/** IC 2026-09-25 P8 & WP-03 (DEF-05) — financial + PHI REST reads are never served from the SW cache. */
describe('service-worker API cache policy (IC P8 + WP-03 allowlist)', () => {
  it.each([
    'invoices?select=*', 'invoice_lines?x=1', 'invoice_payments', 'expenses', 'expense_payments',
    'journal_entries', 'journal_lines', 'accounts', 'inventory_balances', 'stock_movements',
    'stock_transfers', 'bank_statements', 'payroll_runs', 'pos_shifts', 'tax_returns',
    'v_trial_balance', 'v_ar_ageing', 'rpc/ai_context', 'loans', 'fixed_assets', 'budgets',
    'exchange_rates', 'recurring_invoices', 'accounting_periods', 'audit_log',
    'contacts?select=*', 'patients?select=*', 'patient_visits', 'clinical_consultations',
    'lab_orders', 'lab_order_items', 'lab_specimens', 'prescriptions', 'dispensation_records',
    'insurance_claims', 'patient_admissions',
  ])('%s is financial or PHI → NetworkOnly', (path) => {
    expect(isFinancialRestResource(path)).toBe(true);
    expect(isAllowlistedCacheableRestResource(path)).toBe(false);
  });

  it.each(['products?select=id', 'branches', 'businesses', 'product_categories', 'departments', 'profiles', 'healthcare_service_catalogue'])(
    '%s is non-PHI reference data → allowlisted for NetworkFirst cache',
    (path) => {
      expect(isFinancialRestResource(path)).toBe(false);
      expect(isAllowlistedCacheableRestResource(path)).toBe(true);
    },
  );

  it('fails closed (not allowlisted) for unknown REST tables', () => {
    expect(isAllowlistedCacheableRestResource('unknown_future_phi_table?select=*')).toBe(false);
  });

  it('vite.config registers the NetworkOnly route and allowlist BEFORE the generic /rest/v1/ NetworkOnly fallback', () => {
    const src = readFileSync('vite.config.ts', 'utf8');
    const financial = src.indexOf('supabaseUrlPattern(`/rest/v1/${FINANCIAL_REST_PATH_SOURCE}`)');
    const allowlist = src.indexOf('supabaseUrlPattern(`/rest/v1/${SAFE_REFERENCE_REST_PATH_SOURCE}`)');
    const generic = src.indexOf("supabaseUrlPattern('/rest/v1/')");
    expect(financial).toBeGreaterThan(0);
    expect(allowlist).toBeGreaterThan(financial);
    expect(generic).toBeGreaterThan(allowlist);
    expect(src.slice(financial, allowlist)).toContain("handler: 'NetworkOnly'");
    expect(src.slice(generic, generic + 120)).toContain("handler: 'NetworkOnly'");
  });

  it('the RegExp sources are valid and anchor on resource prefixes', () => {
    expect(() => new RegExp(FINANCIAL_REST_PATH_SOURCE)).not.toThrow();
    expect(() => new RegExp(SAFE_REFERENCE_REST_PATH_SOURCE)).not.toThrow();
    expect(isFinancialRestResource('xinvoices')).toBe(false);
    expect(isAllowlistedCacheableRestResource('products_secret')).toBe(false);
  });
});
