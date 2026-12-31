import { describe, expect, it } from 'vitest';
import { getDashboardExpenseBreakdown, getDashboardIncomeExpenseTotals } from '@/lib/dashboardTotals';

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

  it('breaks expenses into the sections that sum to the dashboard total', () => {
    const report = {
      totalRevenue: 120,
      totalOtherIncome: 5,
      totalCostOfSales: 20,
      totalOperatingExpenses: 15,
      totalDepreciationAmortisation: 5,
      totalFinanceCosts: 3,
      totalTaxExpense: 2,
    };

    const breakdown = getDashboardExpenseBreakdown(report);
    const parts = Object.values(breakdown).reduce((sum, value) => sum + value, 0);

    expect(breakdown).toEqual({
      costOfSales: 20,
      operatingExpenses: 15,
      depreciationAmortisation: 5,
      financeCosts: 3,
      taxExpense: 2,
    });
    expect(parts).toBe(getDashboardIncomeExpenseTotals(report).expenses);
  });
});
