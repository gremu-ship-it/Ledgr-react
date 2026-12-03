import { describe, expect, it } from 'vitest';
import { isFinancialRestResource } from '@/lib/swApiCachePolicy';

describe('DEF-05: Workbox API cache policy must exclude healthcare PHI REST endpoints', () => {
  it('excludes clinical and patient PHI REST paths from browser Cache Storage', () => {
    // FAILS against current code: swApiCachePolicy.ts only excludes financial tables,
    // so Workbox NetworkFirst caches PHI in ledgr-api-cache for 24h.
    expect(isFinancialRestResource('patients?select=*')).toBe(true);
    expect(isFinancialRestResource('clinical_consultations?select=*')).toBe(true);
    expect(isFinancialRestResource('lab_order_items?select=*')).toBe(true);
    expect(isFinancialRestResource('prescriptions?select=*')).toBe(true);
  });
});
