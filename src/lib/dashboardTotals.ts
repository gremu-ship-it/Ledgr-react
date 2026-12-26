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
 * Derive the dashboard's income and expense figures from one P&L report.
 *
 * The KPI cards, cash-flow indicator, mobile summary, and monthly trend must
 * use the same accounting basis. In particular, total income includes other
 * income and total expenses includes every P&L expense section, so
 * `income - expenses` reconciles to the report's net profit.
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
