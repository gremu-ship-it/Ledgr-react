import { describe, expect, it } from 'vitest';
import {
  buildDepartmentPerformance,
  UNASSIGNED_DEPARTMENT_ID,
  wouldCreateDepartmentCycle,
  type DepartmentRef,
  type JournalLineForDepartmentReport,
} from '@/lib/departmentPerformance';
import type { AccountRef } from '@/lib/branchPerformance';

const nursingDept: DepartmentRef = {
  id: 'dept-nursing',
  name: 'Nursing Department',
  code: 'NURS',
  cost_centre: 'CC-NURS',
  centre_type: 'department',
  parent_department_id: null,
  branch_id: null,
  is_active: true,
};

const labourWard: DepartmentRef = {
  id: 'dept-labour',
  name: 'Labour Ward',
  code: 'LABOUR',
  cost_centre: 'CC-LABOUR',
  centre_type: 'ward',
  parent_department_id: 'dept-nursing',
  branch_id: null,
  is_active: true,
  linked_ward_names: ['Labour Ward'],
};

const maternityWard: DepartmentRef = {
  id: 'dept-maternity',
  name: 'Maternity Ward',
  code: 'MAT',
  cost_centre: 'CC-MAT',
  centre_type: 'ward',
  parent_department_id: 'dept-nursing',
  branch_id: null,
  is_active: true,
};

const pharmacyDept: DepartmentRef = {
  id: 'dept-pharmacy',
  name: 'Pharmacy',
  code: 'PHARM',
  cost_centre: 'CC-PHARM',
  centre_type: 'clinical_unit',
  parent_department_id: null,
  branch_id: null,
  is_active: true,
};

function account(
  id: string,
  code: string,
  name: string,
  subtype: NonNullable<AccountRef['account_subtype']>,
  normalBalance: AccountRef['normal_balance'],
): AccountRef {
  return {
    id,
    code,
    name,
    account_subtype: subtype,
    normal_balance: normalBalance,
  };
}

function journalLine(
  departmentId: string | null,
  amount: number,
  isDebit: boolean,
  lineAccount: AccountRef,
  entryOverrides: Partial<NonNullable<JournalLineForDepartmentReport['journal_entries']>> = {},
): JournalLineForDepartmentReport {
  return {
    department_id: departmentId,
    is_debit: isDebit,
    amount_base: amount,
    accounts: lineAccount,
    journal_entries: {
      department_id: departmentId,
      entry_date: '2026-12-01',
      status: 'posted',
      reversal_of: null,
      ...entryOverrides,
    },
  };
}

describe('buildDepartmentPerformance', () => {
  it('computes standalone ward P&L and rolls child wards up into the parent department', () => {
    const rev = account('rev', '4112', 'Clinical Service Revenue', 'revenue', 'credit');
    const cogs = account('cogs', '5100', 'Medical Supplies Used', 'cost_of_sales', 'debit');
    const payroll = account('pay', '6110', 'Nursing Salaries', 'operating_expense', 'debit');

    const rows = buildDepartmentPerformance(
      [nursingDept, labourWard, maternityWard, pharmacyDept],
      [
        // Labour Ward: 500,000 revenue, 100,000 supplies, 150,000 payroll -> 250,000 net
        journalLine(labourWard.id, 500_000, false, rev),
        journalLine(labourWard.id, 100_000, true, cogs),
        journalLine(labourWard.id, 150_000, true, payroll),
        // Maternity Ward: 300,000 revenue, 100,000 payroll -> 200,000 net
        journalLine(maternityWard.id, 300_000, false, rev),
        journalLine(maternityWard.id, 100_000, true, payroll),
        // Nursing Dept direct admin cost: 50,000 payroll -> -50,000 direct, +400,000 rolled-up
        journalLine(nursingDept.id, 50_000, true, payroll),
        // Pharmacy: 200,000 revenue, 80,000 supplies -> 120,000 net
        journalLine(pharmacyDept.id, 200_000, false, rev),
        journalLine(pharmacyDept.id, 80_000, true, cogs),
      ],
    );

    // Hierarchy order: Nursing (rolledUp 400k) -> Labour (250k) -> Maternity (200k), then Pharmacy (120k)
    expect(rows.map((r) => [r.departmentId, r.depth])).toEqual([
      [nursingDept.id, 0],
      [labourWard.id, 1],
      [maternityWard.id, 1],
      [pharmacyDept.id, 0],
    ]);

    const nursingRow = rows[0]!;
    expect(nursingRow.revenue).toBe(0);
    expect(nursingRow.operatingExpenses).toBe(50_000);
    expect(nursingRow.netProfit).toBe(-50_000);
    expect(nursingRow.childCount).toBe(2);
    expect(nursingRow.rolledUpRevenue).toBe(800_000);
    expect(nursingRow.rolledUpCostOfSales).toBe(100_000);
    expect(nursingRow.rolledUpOperatingExpenses).toBe(300_000);
    expect(nursingRow.rolledUpNetProfit).toBe(400_000);

    const labourRow = rows[1]!;
    expect(labourRow.parentDepartmentName).toBe('Nursing Department');
    expect(labourRow.linkedWardNames).toEqual(['Labour Ward']);
    expect(labourRow.netProfit).toBe(250_000);
    expect(labourRow.rolledUpNetProfit).toBe(250_000);
  });

  it('excludes reversed entries and places unassigned postings last', () => {
    const rev = account('rev', '4112', 'Clinical Service Revenue', 'revenue', 'credit');
    const rows = buildDepartmentPerformance(
      [labourWard],
      [
        journalLine(labourWard.id, 900_000, false, rev, { status: 'reversed' }),
        journalLine(labourWard.id, 900_000, true, rev, { reversal_of: 'orig-1' }),
        journalLine(labourWard.id, 120_000, false, rev),
        journalLine(null, 30_000, false, rev),
      ],
    );

    expect(rows).toHaveLength(2);
    expect(rows[0]!.departmentId).toBe(labourWard.id);
    expect(rows[0]!.rolledUpRevenue).toBe(120_000);
    expect(rows[1]!.departmentId).toBe(UNASSIGNED_DEPARTMENT_ID);
    expect(rows[1]!.rolledUpRevenue).toBe(30_000);
  });

  it('prevents circular department hierarchies', () => {
    const depts = [
      { id: 'a', parent_department_id: null },
      { id: 'b', parent_department_id: 'a' },
      { id: 'c', parent_department_id: 'b' },
    ];
    expect(wouldCreateDepartmentCycle(depts, 'a', 'a')).toBe(true);
    expect(wouldCreateDepartmentCycle(depts, 'a', 'c')).toBe(true);
    expect(wouldCreateDepartmentCycle(depts, 'c', 'a')).toBe(false);
  });
});
