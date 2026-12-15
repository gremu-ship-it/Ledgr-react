import { describe, expect, it } from 'vitest';
import {
  UNASSIGNED_BRANCH_ID,
  UNASSIGNED_DEPARTMENT_ID,
  UNASSIGNED_FILTER,
  buildCostCentreReport,
  costCentreFilterOptions,
} from '@/lib/payroll/costCentreReport';

const sampleRun = {
  id: 'run-1',
  lines: [
    {
      id: 'line-1',
      employee_id: 'emp-1',
      status: 'included',
      gross_pay: 500000,
      paye_amount: 100000,
      total_deductions: 125000,
      net_pay: 375000,
      employee: {
        id: 'emp-1',
        branch_id: 'branch-lgw',
        department_id: 'dept-sales',
        branch: { name: 'Lilongwe HQ', code: 'LGW' },
        department: { name: 'Sales', code: 'SLS', cost_centre: 'CC-100' },
      },
      components: [
        { amount: 500000, is_earning: true, pay_component: { code: 'BASIC' } },
        { amount: 25000, is_earning: false, pay_component: { code: 'PENSION_EE' } },
        { amount: 50000, is_earning: true, pay_component: { code: 'PENSION_ER' } },
      ],
    },
    {
      id: 'line-2',
      employee_id: 'emp-2',
      status: 'included',
      gross_pay: 300000,
      paye_amount: 45000,
      total_deductions: 60000,
      net_pay: 240000,
      employee: {
        id: 'emp-2',
        branch_id: 'branch-lgw',
        department_id: null,
        branch: { name: 'Lilongwe HQ', code: 'LGW' },
        department: null,
      },
      components: [],
    },
    {
      id: 'line-3',
      employee_id: 'emp-3',
      status: 'included',
      gross_pay: 200000,
      paye_amount: 20000,
      total_deductions: 30000,
      net_pay: 170000,
      employee: {
        id: 'emp-3',
        branch_id: 'branch-bt',
        department_id: 'dept-ops',
        branch: { name: 'Blantyre', code: 'BT' },
        department: { name: 'Operations', code: 'OPS', cost_centre: 'CC-200' },
      },
      components: [
        { amount: 10000, is_earning: false, pay_component: { code: 'PENSION_EE' } },
        { amount: 20000, is_earning: true, pay_component: { code: 'PENSION_ER' } },
      ],
    },
    {
      id: 'line-4',
      employee_id: 'emp-4',
      status: 'excluded',
      gross_pay: 999999,
      paye_amount: 0,
      total_deductions: 0,
      net_pay: 999999,
      employee: { id: 'emp-4', branch_id: 'branch-bt', department_id: 'dept-ops' },
      components: [],
    },
  ],
};

describe('buildCostCentreReport', () => {
  it('rolls up included lines by branch and department, keeping unassigned rows and flagging estimated pension', () => {
    const report = buildCostCentreReport(sampleRun);

    expect(report.totals).toEqual({
      headcount: 3,
      gross: 1000000,
      paye: 165000,
      pension: 50000,
      pensionEstimated: true,
      employerPension: 70000,
      employerCost: 1070000,
      totalDeductions: 215000,
      net: 785000,
    });
    expect(report.unitsInScope).toBe(5); // 2 branches + 3 department/unassigned groups

    expect(report.branchRows).toEqual([
      {
        branchId: 'branch-lgw',
        branchName: 'Lilongwe HQ',
        branchCode: 'LGW',
        costCentres: 2,
        headcount: 2,
        gross: 800000,
        paye: 145000,
        pension: 40000,
        pensionEstimated: true,
        employerPension: 50000,
        employerCost: 850000,
        net: 615000,
        share: 80,
      },
      {
        branchId: 'branch-bt',
        branchName: 'Blantyre',
        branchCode: 'BT',
        costCentres: 1,
        headcount: 1,
        gross: 200000,
        paye: 20000,
        pension: 10000,
        pensionEstimated: false,
        employerPension: 20000,
        employerCost: 220000,
        net: 170000,
        share: 20,
      },
    ]);

    expect(report.departmentRows.map((row) => [
      row.costCentre,
      row.departmentId,
      row.gross,
      row.employerCost,
      row.averagePay,
      row.pensionEstimated,
    ])).toEqual([
      ['CC-100', 'dept-sales', 500000, 550000, 500000, false],
      [null, UNASSIGNED_DEPARTMENT_ID, 300000, 300000, 300000, true],
      ['CC-200', 'dept-ops', 200000, 220000, 200000, false],
    ]);
  });

  it('supports filtering to unassigned rows and scoping branch-bound users', () => {
    const unassignedOnly = buildCostCentreReport(sampleRun, { departmentFilter: UNASSIGNED_FILTER });
    expect(unassignedOnly.totals.headcount).toBe(1);
    expect(unassignedOnly.totals.gross).toBe(300000);
    expect(unassignedOnly.totals.pensionEstimated).toBe(true);

    const branchScoped = buildCostCentreReport(sampleRun, { branchBoundId: 'branch-bt' });
    expect(branchScoped.totals).toEqual({
      headcount: 1,
      gross: 200000,
      paye: 20000,
      pension: 10000,
      pensionEstimated: false,
      employerPension: 20000,
      employerCost: 220000,
      totalDeductions: 30000,
      net: 170000,
    });
    expect(branchScoped.branchRows).toHaveLength(1);
    expect(branchScoped.branchRows[0].share).toBe(100);
  });

  it('derives filter options from in-scope lines only', () => {
    const options = costCentreFilterOptions(sampleRun, 'branch-lgw');
    expect(options.branches.map((b) => b.id)).toEqual(['branch-lgw']);
    expect(options.departments.map((d) => d.id)).toEqual(['dept-sales']);
    expect(options.hasUnassignedBranch).toBe(false);
    expect(options.hasUnassignedDepartment).toBe(true);
  });

  it('handles lines without branch or department cleanly', () => {
    const noBranch = {
      id: 'run-empty-branch',
      lines: [
        {
          id: 'l1',
          employee_id: 'e1',
          status: 'included',
          gross_pay: 100000,
          paye_amount: 0,
          total_deductions: 0,
          net_pay: 100000,
          employee: { id: 'e1', branch_id: null, department_id: null },
        },
      ],
    };
    const report = buildCostCentreReport(noBranch);
    expect(report.branchRows[0].branchId).toBe(UNASSIGNED_BRANCH_ID);
    expect(report.departmentRows[0].departmentId).toBe(UNASSIGNED_DEPARTMENT_ID);
    expect(report.totals.pensionEstimated).toBe(false);
    expect(report.totals.employerCost).toBe(100000);
  });
});
