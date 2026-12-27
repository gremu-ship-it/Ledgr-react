import type { StatementOfProfitOrLoss } from '@/dal/repositories/FinancialStatementRepository';

export type DashboardProfitLossAmounts = Pick<
  StatementOfProfitOrLoss,
  | 'totalRevenue'
  | 'totalOtherIncome'
  | 'totalCostOfSales'
  | 'totalOperatingExpenses'
  | 'totalDepreciationAmortisation'
  | 'totalFinanceCosts'
  | 'totalTaxExpense'
>;

export interface DashboardIncomeExpenseTotals {
  income: number;
  expenses: number;
}

/**
 * Derive income and expense figures from one P&L report for P&L-based views.
 *
 * The monthly trend uses these totals so `income - expenses` reconciles to
 * the report's net profit. The expense KPI and cash-flow summary intentionally
 * use transaction totals instead; they represent the expense register rather
 * than COGS and inventory adjustment journals.
 */
export function getDashboardIncomeExpenseTotals(
  report: DashboardProfitLossAmounts,
): DashboardIncomeExpenseTotals {
  return {
    income: report.totalRevenue + report.totalOtherIncome,
    expenses:
      report.totalCostOfSales +
      report.totalOperatingExpenses +
      report.totalDepreciationAmortisation +
      report.totalFinanceCosts +
      report.totalTaxExpense,
  };
}
