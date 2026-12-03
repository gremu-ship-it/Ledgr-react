import type { AccountSubtype, Row } from '@/dal/types/database';
import type { DepartmentCentreType } from '@/types/healthcare';
import { asNormalBalance, toStatementSide } from './statementPresentation';
import type { AccountBreakdown, AccountRef } from './branchPerformance';

export const UNASSIGNED_DEPARTMENT_ID = '__unassigned__';
const TOLERANCE = 0.01;

export type DepartmentRef = Pick<
  Row<'departments'>,
  'id' | 'name' | 'code' | 'cost_centre' | 'branch_id' | 'is_active'
> & {
  centre_type?: DepartmentCentreType | string | null;
  parent_department_id?: string | null;
  linked_ward_names?: string[];
};

export type JournalLineForDepartmentReport = {
  department_id: string | null;
  is_debit: boolean;
  amount_base: number;
  accounts: AccountRef | null;
  journal_entries: {
    department_id: string | null;
    entry_date: string;
    status: string;
    reversal_of: string | null;
  } | null;
};

export type DepartmentPerformanceRow = {
  departmentId: string;
  departmentName: string;
  departmentCode: string | null;
  costCentre: string | null;
  centreType: DepartmentCentreType;
  parentDepartmentId: string | null;
  parentDepartmentName: string | null;
  depth: number;
  childCount: number;
  linkedWardNames: string[];
  isActive: boolean;
  revenue: number;
  otherIncome: number;
  costOfSales: number;
  operatingExpenses: number;
  depreciationAmortisation: number;
  financeCosts: number;
  taxExpense: number;
  grossProfit: number;
  operatingProfit: number;
  netProfit: number;
  grossMargin: number | null;
  netMargin: number | null;
  rolledUpRevenue: number;
  rolledUpOtherIncome: number;
  rolledUpCostOfSales: number;
  rolledUpOperatingExpenses: number;
  rolledUpDepreciationAmortisation: number;
  rolledUpFinanceCosts: number;
  rolledUpTaxExpense: number;
  rolledUpGrossProfit: number;
  rolledUpOperatingProfit: number;
  rolledUpNetProfit: number;
  rolledUpGrossMargin: number | null;
  rolledUpNetMargin: number | null;
  accountBreakdown: AccountBreakdown[];
};

const P_AND_L_SUBTYPES = new Set<AccountSubtype>([
  'revenue',
  'other_income',
  'cost_of_sales',
  'operating_expense',
  'depreciation_amortisation',
  'finance_cost',
  'tax_expense',
]);

export function normalizeCentreType(value: string | null | undefined): DepartmentCentreType {
  switch (value) {
    case 'ward':
    case 'clinical_unit':
    case 'diagnostic_unit':
    case 'support':
      return value;
    default:
      return 'department';
  }
}

export function wouldCreateDepartmentCycle(
  departments: ReadonlyArray<Pick<DepartmentRef, 'id' | 'parent_department_id'>>,
  departmentId: string,
  candidateParentId: string | null | undefined,
): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === departmentId) return true;

  const byId = new Map(departments.map((dept) => [dept.id, dept.parent_department_id ?? null]));
  const visited = new Set<string>([departmentId]);
  let cursor: string | null = candidateParentId;

  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = byId.get(cursor) ?? null;
  }

  return false;
}

function emptyDepartmentRow(dept: DepartmentRef): DepartmentPerformanceRow {
  return {
    departmentId: dept.id,
    departmentName: dept.name,
    departmentCode: dept.code,
    costCentre: dept.cost_centre,
    centreType: normalizeCentreType(dept.centre_type),
    parentDepartmentId: dept.parent_department_id ?? null,
    parentDepartmentName: null,
    depth: 0,
    childCount: 0,
    linkedWardNames: dept.linked_ward_names ?? [],
    isActive: dept.is_active,
    revenue: 0,
    otherIncome: 0,
    costOfSales: 0,
    operatingExpenses: 0,
    depreciationAmortisation: 0,
    financeCosts: 0,
    taxExpense: 0,
    grossProfit: 0,
    operatingProfit: 0,
    netProfit: 0,
    grossMargin: null,
    netMargin: null,
    rolledUpRevenue: 0,
    rolledUpOtherIncome: 0,
    rolledUpCostOfSales: 0,
    rolledUpOperatingExpenses: 0,
    rolledUpDepreciationAmortisation: 0,
    rolledUpFinanceCosts: 0,
    rolledUpTaxExpense: 0,
    rolledUpGrossProfit: 0,
    rolledUpOperatingProfit: 0,
    rolledUpNetProfit: 0,
    rolledUpGrossMargin: null,
    rolledUpNetMargin: null,
    accountBreakdown: [],
  };
}

function addAmountToRow(row: DepartmentPerformanceRow, subtype: AccountSubtype, amount: number): void {
  switch (subtype) {
    case 'revenue':
      row.revenue += amount;
      break;
    case 'other_income':
      row.otherIncome += amount;
      break;
    case 'cost_of_sales':
      row.costOfSales += amount;
      break;
    case 'operating_expense':
      row.operatingExpenses += amount;
      break;
    case 'depreciation_amortisation':
      row.depreciationAmortisation += amount;
      break;
    case 'finance_cost':
      row.financeCosts += amount;
      break;
    case 'tax_expense':
      row.taxExpense += amount;
      break;
    default:
      break;
  }
}

function finalizeDirectTotals(row: DepartmentPerformanceRow): DepartmentPerformanceRow {
  const grossProfit = row.revenue - row.costOfSales;
  const operatingProfit =
    grossProfit + row.otherIncome - row.operatingExpenses - row.depreciationAmortisation;
  const netProfit = operatingProfit - row.financeCosts - row.taxExpense;
  const totalIncome = row.revenue + row.otherIncome;

  return {
    ...row,
    grossProfit,
    operatingProfit,
    netProfit,
    grossMargin: Math.abs(row.revenue) > TOLERANCE ? (grossProfit / row.revenue) * 100 : null,
    netMargin: Math.abs(totalIncome) > TOLERANCE ? (netProfit / totalIncome) * 100 : null,
    rolledUpRevenue: row.revenue,
    rolledUpOtherIncome: row.otherIncome,
    rolledUpCostOfSales: row.costOfSales,
    rolledUpOperatingExpenses: row.operatingExpenses,
    rolledUpDepreciationAmortisation: row.depreciationAmortisation,
    rolledUpFinanceCosts: row.financeCosts,
    rolledUpTaxExpense: row.taxExpense,
    rolledUpGrossProfit: grossProfit,
    rolledUpOperatingProfit: operatingProfit,
    rolledUpNetProfit: netProfit,
    rolledUpGrossMargin:
      Math.abs(row.revenue) > TOLERANCE ? (grossProfit / row.revenue) * 100 : null,
    rolledUpNetMargin:
      Math.abs(totalIncome) > TOLERANCE ? (netProfit / totalIncome) * 100 : null,
    accountBreakdown: row.accountBreakdown
      .filter((line) => Math.abs(line.amount) > TOLERANCE)
      .sort((a, b) => a.code.localeCompare(b.code)),
  };
}

/**
 * Builds cost/revenue centre P&L rows from `journal_lines.department_id`
 * (falling back to `journal_entries.department_id`) with cycle-safe
 * parent-department roll-ups (e.g. Labour Ward rolling up into Nursing Department).
 */
export function buildDepartmentPerformance(
  departments: DepartmentRef[],
  lines: JournalLineForDepartmentReport[],
): DepartmentPerformanceRow[] {
  const rowMap = new Map<string, DepartmentPerformanceRow>();

  for (const dept of departments) {
    rowMap.set(dept.id, emptyDepartmentRow(dept));
  }

  const unassignedDept: DepartmentRef = {
    id: UNASSIGNED_DEPARTMENT_ID,
    name: 'Unassigned transactions',
    code: null,
    cost_centre: null,
    centre_type: 'support',
    parent_department_id: null,
    branch_id: null,
    is_active: true,
  };

  const ensureRow = (departmentId: string): DepartmentPerformanceRow => {
    const existing = rowMap.get(departmentId);
    if (existing) return existing;

    const dept =
      departmentId === UNASSIGNED_DEPARTMENT_ID
        ? unassignedDept
        : {
            id: departmentId,
            name: 'Unknown cost centre',
            code: null,
            cost_centre: null,
            centre_type: 'department',
            parent_department_id: null,
            branch_id: null,
            is_active: false,
          };
    const row = emptyDepartmentRow(dept);
    rowMap.set(departmentId, row);
    return row;
  };

  for (const line of lines) {
    const account = line.accounts;
    const subtype = account?.account_subtype;
    const entry = line.journal_entries;
    if (!entry || entry.status === 'reversed' || entry.reversal_of !== null) continue;
    if (!account || !subtype || !P_AND_L_SUBTYPES.has(subtype)) continue;

    const departmentId =
      line.department_id ?? line.journal_entries?.department_id ?? UNASSIGNED_DEPARTMENT_ID;
    const row = ensureRow(departmentId);
    const signedAmount = line.is_debit ? Number(line.amount_base) : -Number(line.amount_base);
    const accountNormalBalance = asNormalBalance(account.normal_balance);
    const naturalAmount = accountNormalBalance === 'debit' ? signedAmount : -signedAmount;
    const sectionNormalBalance =
      subtype === 'revenue' || subtype === 'other_income' ? 'credit' : 'debit';
    const statementAmount = toStatementSide(
      naturalAmount,
      accountNormalBalance,
      sectionNormalBalance,
    );

    addAmountToRow(row, subtype, statementAmount);

    const breakdownKey = `${account.id}:${subtype}`;
    const existing = row.accountBreakdown.find((item) => item.key === breakdownKey);
    if (existing) {
      existing.amount += statementAmount;
    } else {
      row.accountBreakdown.push({
        key: breakdownKey,
        code: account.code,
        name: account.name,
        subtype,
        amount: statementAmount,
      });
    }
  }

  const finalized = new Map<string, DepartmentPerformanceRow>();
  for (const [id, row] of rowMap.entries()) {
    if (id === UNASSIGNED_DEPARTMENT_ID && row.accountBreakdown.length === 0) continue;
    finalized.set(id, finalizeDirectTotals(row));
  }

  // Build parent -> child adjacency list (ignoring broken/self/cyclic parents).
  const childrenByParent = new Map<string, string[]>();
  const validParentById = new Map<string, string | null>();
  for (const [id, row] of finalized.entries()) {
    const candidate = row.parentDepartmentId;
    if (
      candidate &&
      candidate !== id &&
      finalized.has(candidate) &&
      !wouldCreateDepartmentCycle(
        Array.from(finalized.values()).map((item) => ({
          id: item.departmentId,
          parent_department_id: item.parentDepartmentId,
        })),
        id,
        candidate,
      )
    ) {
      validParentById.set(id, candidate);
      const bucket = childrenByParent.get(candidate) ?? [];
      bucket.push(id);
      childrenByParent.set(candidate, bucket);
    } else {
      validParentById.set(id, null);
    }
  }

  // Post-order rollup so multi-level hierarchies aggregate cleanly bottom-up.
  const visiting = new Set<string>();
  const computed = new Set<string>();
  const rollup = (id: string): DepartmentPerformanceRow => {
    const row = finalized.get(id)!;
    if (computed.has(id) || visiting.has(id)) return row;
    visiting.add(id);

    const children = childrenByParent.get(id) ?? [];
    let revenue = row.revenue;
    let otherIncome = row.otherIncome;
    let costOfSales = row.costOfSales;
    let operatingExpenses = row.operatingExpenses;
    let depreciationAmortisation = row.depreciationAmortisation;
    let financeCosts = row.financeCosts;
    let taxExpense = row.taxExpense;
    let childCount = 0;

    for (const childId of children) {
      const child = rollup(childId);
      revenue += child.rolledUpRevenue;
      otherIncome += child.rolledUpOtherIncome;
      costOfSales += child.rolledUpCostOfSales;
      operatingExpenses += child.rolledUpOperatingExpenses;
      depreciationAmortisation += child.rolledUpDepreciationAmortisation;
      financeCosts += child.rolledUpFinanceCosts;
      taxExpense += child.rolledUpTaxExpense;
      childCount += 1 + child.childCount;
    }

    const rolledUpGrossProfit = revenue - costOfSales;
    const rolledUpOperatingProfit =
      rolledUpGrossProfit + otherIncome - operatingExpenses - depreciationAmortisation;
    const rolledUpNetProfit = rolledUpOperatingProfit - financeCosts - taxExpense;
    const rolledUpIncome = revenue + otherIncome;
    const parentId = validParentById.get(id) ?? null;

    const updated: DepartmentPerformanceRow = {
      ...row,
      parentDepartmentId: parentId,
      parentDepartmentName: parentId ? finalized.get(parentId)?.departmentName ?? null : null,
      childCount,
      rolledUpRevenue: revenue,
      rolledUpOtherIncome: otherIncome,
      rolledUpCostOfSales: costOfSales,
      rolledUpOperatingExpenses: operatingExpenses,
      rolledUpDepreciationAmortisation: depreciationAmortisation,
      rolledUpFinanceCosts: financeCosts,
      rolledUpTaxExpense: taxExpense,
      rolledUpGrossProfit,
      rolledUpOperatingProfit,
      rolledUpNetProfit,
      rolledUpGrossMargin:
        Math.abs(revenue) > TOLERANCE ? (rolledUpGrossProfit / revenue) * 100 : null,
      rolledUpNetMargin:
        Math.abs(rolledUpIncome) > TOLERANCE ? (rolledUpNetProfit / rolledUpIncome) * 100 : null,
    };

    finalized.set(id, updated);
    visiting.delete(id);
    computed.add(id);
    return updated;
  };

  for (const id of finalized.keys()) {
    rollup(id);
  }

  // Emit rows in depth-first hierarchy order, sorted by rolledUpNetProfit desc
  // at each level, with Unassigned always last.
  const roots = Array.from(finalized.values())
    .filter((row) => row.parentDepartmentId === null && row.departmentId !== UNASSIGNED_DEPARTMENT_ID)
    .sort((a, b) => b.rolledUpNetProfit - a.rolledUpNetProfit || a.departmentName.localeCompare(b.departmentName));

  const ordered: DepartmentPerformanceRow[] = [];
  const emitted = new Set<string>();

  const emitTree = (row: DepartmentPerformanceRow, depth: number) => {
    if (emitted.has(row.departmentId)) return;
    emitted.add(row.departmentId);
    ordered.push({ ...row, depth });

    const childRows = (childrenByParent.get(row.departmentId) ?? [])
      .map((childId) => finalized.get(childId)!)
      .sort(
        (a, b) =>
          b.rolledUpNetProfit - a.rolledUpNetProfit || a.departmentName.localeCompare(b.departmentName),
      );
    for (const child of childRows) {
      emitTree(child, depth + 1);
    }
  };

  for (const root of roots) {
    emitTree(root, 0);
  }

  const unassigned = finalized.get(UNASSIGNED_DEPARTMENT_ID);
  if (unassigned) {
    ordered.push({ ...unassigned, depth: 0 });
  }

  return ordered;
}
