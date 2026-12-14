import { asRow, asRows, numeric, text, type Row } from '@/pages/payroll/employeeUtils';

/**
 * Cost centre payroll report: a posted pay run rolled up by branch and by
 * department (cost centre). Pure aggregation over the raw run the repository
 * returns — the page owns the queries, this module owns the maths, so both
 * are testable without a database.
 *
 * A line belongs to the branch and department on its employee record
 * (`employees.branch_id` / `department_id`, resolved through the embeds).
 * `pay_run_lines` carries no branch or department of its own. An employee
 * with neither is reported under "Unassigned" rather than dropped, so the
 * report always ties back to the run's totals.
 */

export const UNASSIGNED_BRANCH_ID = '__unassigned_branch__';
export const UNASSIGNED_DEPARTMENT_ID = '__unassigned_department__';

/** Filter value meaning "every branch / department in scope". */
export const ALL_FILTER = 'all';
/** Filter value meaning "only the unassigned rows". */
export const UNASSIGNED_FILTER = 'unassigned';

export interface CostCentreLine {
  id: string;
  employeeId: string;
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  departmentId: string | null;
  departmentName: string | null;
  departmentCode: string | null;
  costCentre: string | null;
  gross: number;
  paye: number;
  pension: number;
  pensionEstimated: boolean;
  employerPension: number;
  employerCost: number;
  totalDeductions: number;
  net: number;
}

export interface BranchCostCentreRow {
  branchId: string;
  branchName: string | null;
  branchCode: string | null;
  /** Distinct cost centres with staff in this branch. */
  costCentres: number;
  headcount: number;
  gross: number;
  paye: number;
  pension: number;
  pensionEstimated: boolean;
  employerPension: number;
  employerCost: number;
  net: number;
  /** Share of the in-scope gross, percent. Null when there is no gross. */
  share: number | null;
}

export interface DepartmentCostCentreRow {
  departmentId: string;
  costCentre: string | null;
  departmentName: string | null;
  departmentCode: string | null;
  branchId: string;
  branchName: string | null;
  branchCode: string | null;
  headcount: number;
  gross: number;
  paye: number;
  pension: number;
  pensionEstimated: boolean;
  employerPension: number;
  employerCost: number;
  totalDeductions: number;
  net: number;
  /** Gross per head. Null when the row has no staff. */
  averagePay: number | null;
  /** Share of the in-scope gross, percent. Null when there is no gross. */
  share: number | null;
}

export interface CostCentreTotals {
  headcount: number;
  gross: number;
  paye: number;
  pension: number;
  pensionEstimated: boolean;
  employerPension: number;
  employerCost: number;
  totalDeductions: number;
  net: number;
}

export interface CostCentreReport {
  /** The lines the report is built from, after every filter. */
  lines: CostCentreLine[];
  branchRows: BranchCostCentreRow[];
  departmentRows: DepartmentCostCentreRow[];
  totals: CostCentreTotals;
  /** Branches plus distinct cost centres in scope. */
  unitsInScope: number;
}

export interface CostCentreFilterOptions {
  branches: { id: string; name: string | null; code: string | null }[];
  departments: { id: string; name: string | null; code: string | null; costCentre: string | null }[];
  hasUnassignedBranch: boolean;
  hasUnassignedDepartment: boolean;
}

export interface CostCentreReportOptions {
  /** `'all'`, `'unassigned'`, or a branch id. */
  branchFilter?: string;
  /** `'all'`, `'unassigned'`, or a department id. */
  departmentFilter?: string;
  /**
   * A user bound to one branch only ever sees that branch's cost centres.
   * Applied before the filters, so it also scopes the totals and the export.
   */
  branchBoundId?: string | null;
}

/**
 * Employee and employer pension on one line. Read from `PENSION_EE` and
 * `PENSION_ER` component details when details exist; otherwise the standard
 * catalogue deducts only PAYE and the employee pension, so the remainder of
 * the line's deductions is an estimate of employee pension (`pensionEstimated`).
 */
function pensionForLine(
  line: Row,
  totalDeductions: number,
  paye: number,
): { pension: number; employerPension: number; pensionEstimated: boolean } {
  const components = asRows(line.components);
  if (components.length > 0) {
    const pension = components
      .filter((component) => text(asRow(component.pay_component).code) === 'PENSION_EE')
      .reduce((sum, component) => sum + numeric(component.amount), 0);
    const employerPension = components
      .filter((component) => text(asRow(component.pay_component).code) === 'PENSION_ER')
      .reduce((sum, component) => sum + numeric(component.amount), 0);
    return { pension, employerPension, pensionEstimated: false };
  }
  const estimated = Math.max(0, totalDeductions - paye);
  return { pension: estimated, employerPension: 0, pensionEstimated: estimated > 0 };
}

/** Normalise one raw `pay_run_lines` row; excluded lines are not reported. */
function toCostCentreLine(line: Row): CostCentreLine | null {
  if (text(line.status) === 'excluded') return null;
  const employee = asRow(line.employee);
  const branch = asRow(employee.branch);
  const department = asRow(employee.department);
  const branchId = text(employee.branch_id) || text(branch.id) || null;
  const departmentId = text(employee.department_id) || text(department.id) || null;
  const gross = numeric(line.gross_pay);
  const paye = numeric(line.paye_amount);
  const totalDeductions = numeric(line.total_deductions);
  const { pension, employerPension, pensionEstimated } = pensionForLine(line, totalDeductions, paye);
  return {
    id: text(line.id),
    employeeId: text(line.employee_id) || text(employee.id),
    branchId,
    branchName: branchId ? text(branch.name) || null : null,
    branchCode: branchId ? text(branch.code) || null : null,
    departmentId,
    departmentName: departmentId ? text(department.name) || null : null,
    departmentCode: departmentId ? text(department.code) || null : null,
    costCentre: departmentId ? text(department.cost_centre) || null : null,
    gross,
    paye,
    pension,
    pensionEstimated,
    employerPension,
    employerCost: gross + employerPension,
    totalDeductions,
    net: numeric(line.net_pay),
  };
}

/** Every included line on the run, before any filter. */
function includedLines(run: Row | null | undefined): CostCentreLine[] {
  if (!run) return [];
  return asRows(run.lines)
    .map(toCostCentreLine)
    .filter((line): line is CostCentreLine => line !== null);
}

function applyBranchBound(lines: CostCentreLine[], branchBoundId?: string | null): CostCentreLine[] {
  if (!branchBoundId) return lines;
  return lines.filter((line) => line.branchId === branchBoundId);
}

function sum(
  lines: CostCentreLine[],
  field: 'gross' | 'paye' | 'pension' | 'employerPension' | 'employerCost' | 'totalDeductions' | 'net',
): number {
  return lines.reduce((total, line) => total + line[field], 0);
}

function totalsFor(lines: CostCentreLine[]): CostCentreTotals {
  return {
    headcount: lines.length,
    gross: sum(lines, 'gross'),
    paye: sum(lines, 'paye'),
    pension: sum(lines, 'pension'),
    pensionEstimated: lines.some((line) => line.pensionEstimated),
    employerPension: sum(lines, 'employerPension'),
    employerCost: sum(lines, 'employerCost'),
    totalDeductions: sum(lines, 'totalDeductions'),
    net: sum(lines, 'net'),
  };
}

/**
 * The branch and department choices the filters can offer: only the ones
 * with staff on this run, so a filter can never narrow the report to a row
 * that is not there.
 */
export function costCentreFilterOptions(
  run: Row | null | undefined,
  branchBoundId?: string | null,
): CostCentreFilterOptions {
  const lines = applyBranchBound(includedLines(run), branchBoundId);
  const branches = new Map<string, { id: string; name: string | null; code: string | null }>();
  const departments = new Map<string, { id: string; name: string | null; code: string | null; costCentre: string | null }>();
  for (const line of lines) {
    if (line.branchId && !branches.has(line.branchId)) {
      branches.set(line.branchId, { id: line.branchId, name: line.branchName, code: line.branchCode });
    }
    if (line.departmentId && !departments.has(line.departmentId)) {
      departments.set(line.departmentId, {
        id: line.departmentId,
        name: line.departmentName,
        code: line.departmentCode,
        costCentre: line.costCentre,
      });
    }
  }
  const byName = (a: { name: string | null }, b: { name: string | null }) =>
    (a.name ?? '').localeCompare(b.name ?? '');
  return {
    branches: [...branches.values()].sort(byName),
    departments: [...departments.values()].sort(byName),
    hasUnassignedBranch: lines.some((line) => !line.branchId),
    hasUnassignedDepartment: lines.some((line) => !line.departmentId),
  };
}

/**
 * Roll the run up by branch and by cost centre, after the branch-bound
 * scope and the branch/department filters. Rows sort by gross descending;
 * the totals are the sum of the rows, so the tables and the export agree.
 */
export function buildCostCentreReport(
  run: Row | null | undefined,
  options: CostCentreReportOptions = {},
): CostCentreReport {
  const branchFilter = options.branchFilter ?? ALL_FILTER;
  const departmentFilter = options.departmentFilter ?? ALL_FILTER;
  let lines = applyBranchBound(includedLines(run), options.branchBoundId);
  if (branchFilter !== ALL_FILTER) {
    lines = lines.filter((line) => (branchFilter === UNASSIGNED_FILTER ? !line.branchId : line.branchId === branchFilter));
  }
  if (departmentFilter !== ALL_FILTER) {
    lines = lines.filter((line) => (departmentFilter === UNASSIGNED_FILTER ? !line.departmentId : line.departmentId === departmentFilter));
  }

  const totals = totalsFor(lines);
  const totalGross = totals.gross;

  const branchGroups = new Map<string, CostCentreLine[]>();
  for (const line of lines) {
    const key = line.branchId ?? UNASSIGNED_BRANCH_ID;
    branchGroups.set(key, [...(branchGroups.get(key) ?? []), line]);
  }
  const branchRows: BranchCostCentreRow[] = [...branchGroups.entries()]
    .map(([branchId, group]) => {
      const gross = sum(group, 'gross');
      return {
        branchId,
        branchName: group[0].branchName,
        branchCode: group[0].branchCode,
        costCentres: new Set(group.map((line) => line.departmentId ?? UNASSIGNED_DEPARTMENT_ID)).size,
        headcount: group.length,
        gross,
        paye: sum(group, 'paye'),
        pension: sum(group, 'pension'),
        pensionEstimated: group.some((line) => line.pensionEstimated),
        employerPension: sum(group, 'employerPension'),
        employerCost: sum(group, 'employerCost'),
        net: sum(group, 'net'),
        share: totalGross ? (gross / totalGross) * 100 : null,
      };
    })
    .sort((a, b) => b.gross - a.gross);

  const departmentGroups = new Map<string, CostCentreLine[]>();
  for (const line of lines) {
    const key = `${line.departmentId ?? UNASSIGNED_DEPARTMENT_ID}|${line.branchId ?? UNASSIGNED_BRANCH_ID}`;
    departmentGroups.set(key, [...(departmentGroups.get(key) ?? []), line]);
  }
  const departmentRows: DepartmentCostCentreRow[] = [...departmentGroups.values()]
    .map((group) => {
      const gross = sum(group, 'gross');
      return {
        departmentId: group[0].departmentId ?? UNASSIGNED_DEPARTMENT_ID,
        costCentre: group[0].costCentre,
        departmentName: group[0].departmentName,
        departmentCode: group[0].departmentCode,
        branchId: group[0].branchId ?? UNASSIGNED_BRANCH_ID,
        branchName: group[0].branchName,
        branchCode: group[0].branchCode,
        headcount: group.length,
        gross,
        paye: sum(group, 'paye'),
        pension: sum(group, 'pension'),
        pensionEstimated: group.some((line) => line.pensionEstimated),
        employerPension: sum(group, 'employerPension'),
        employerCost: sum(group, 'employerCost'),
        totalDeductions: sum(group, 'totalDeductions'),
        net: sum(group, 'net'),
        averagePay: group.length ? gross / group.length : null,
        share: totalGross ? (gross / totalGross) * 100 : null,
      };
    })
    .sort((a, b) => b.gross - a.gross);

  return {
    lines,
    branchRows,
    departmentRows,
    totals,
    unitsInScope: branchRows.length + departmentRows.length,
  };
}
