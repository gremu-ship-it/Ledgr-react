import { describe, expect, it } from 'vitest';
import { isItemLocked, navItemForPath, visibleSectionsFor } from '@/components/layout/navConfig';

describe('payroll leave navigation', () => {
  it('places Leave after Pay Runs and Cost Centres after Leave, keeping PAYE configuration out of the Payroll sidebar group', () => {
    const payrollSection = visibleSectionsFor(() => true, 'owner', () => true).find((section) => section.labelKey === 'payroll.title');
    expect(payrollSection?.items.map((item) => item.path)).toEqual([
      '/payroll/employees', '/payroll/pay-runs', '/payroll/leave', '/payroll/cost-centres',
    ]);
    expect(navItemForPath('/payroll/tax-config')).toBeUndefined();
    expect(navItemForPath('/tax')?.path).toBe('/tax');
    expect(navItemForPath('/payroll/leave')).toMatchObject({
      labelKey: 'payroll.leave',
      minPlan: 'growth',
      requiresCapability: 'accounting_organisation',
      partnerFeature: 'payroll',
    });
    expect(navItemForPath('/payroll/cost-centres')).toMatchObject({
      labelKey: 'payroll.costCentres',
      minPlan: 'growth',
      requiresCapability: 'accounting_organisation',
      partnerFeature: 'payroll',
    });
    const leaveItem = navItemForPath('/payroll/leave');
    expect(leaveItem && isItemLocked(leaveItem, 'starter')).toBe(true);
    expect(leaveItem && isItemLocked(leaveItem, 'growth')).toBe(false);
  });
});
