import { describe, expect, it } from 'vitest';
import { getDashboardIncomeExpenseTotals } from '@/lib/dashboardTotals';

describe('dashboard P&L totals', () => {
  it('includes every income and expense section and reconciles to net profit', () => {
    const report = {
      totalRevenue: 120,
      totalOtherIncome: 5,
      totalCostOfSales: 20,
      totalOperatingExpenses: 15,
      totalDepreciationAmortisation: 5,
      totalFinanceCosts: 3,
      totalTaxExpense: 2,
      netProfit: 80,
    };

    const totals = getDashboardIncomeExpenseTotals(report);

    expect(totals).toEqual({ income: 125, expenses: 45 });
    expect(totals.income - totals.expenses).toBe(report.netProfit);
  });
});
