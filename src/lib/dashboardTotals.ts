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
 * Derive income and expense figures from one P&L report.
 *
 * This is the single basis for every dashboard money figure: the Net Profit
 * hero, the Income and Expenses KPIs, the Income vs Expenses chart, and the
 * Net Result summary all read from the same P&L totals, so
 * `income - expenses` always reconciles to net profit.
 *
 * `expenses` is deliberately broader than the expense register: alongside
 * operating expenses it includes cost of sales (COGS / inventory adjustment
 * journals), depreciation & amortisation, finance costs, and tax expense.
 * Register-only totals (`useMonthlyExpenses`) therefore run lower whenever
 * those GL-only items exist — mixing the two bases on one screen was the
 * cause of the conflicting expense amounts users saw.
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

export interface DashboardExpenseBreakdown {
  costOfSales: number;
  operatingExpenses: number;
  depreciationAmortisation: number;
  financeCosts: number;
  taxExpense: number;
}

/** The P&L expense sections behind `DashboardIncomeExpenseTotals.expenses`. */
export function getDashboardExpenseBreakdown(
  report: DashboardProfitLossAmounts,
): DashboardExpenseBreakdown {
  return {
    costOfSales: report.totalCostOfSales,
    operatingExpenses: report.totalOperatingExpenses,
    depreciationAmortisation: report.totalDepreciationAmortisation,
    financeCosts: report.totalFinanceCosts,
    taxExpense: report.totalTaxExpense,
  };
}
