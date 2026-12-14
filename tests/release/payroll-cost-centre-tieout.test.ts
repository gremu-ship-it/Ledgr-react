/**
 * Real PostgreSQL tie-out for B-09 (`CostCentreReportPage` + `buildCostCentreReport`):
 *   1. Live `calculate_pay_run` -> `approve` -> `post_pay_run` across two branches
 *      with employer pension (`PENSION_ER`) ties out per account and per branch
 *      between `buildCostCentreReport` and `journal_lines`.
 *   2. A posted run with two branches plus one unassigned employee (`branch_id IS NULL`)
 *      ties out so that `branch1 + branch2 + Unassigned` equals the posted
 *      `journal_lines` per `(account_id, branch_id)` and in total per `account_id`.
 *   3. Branch-bound server-side narrowing (`!inner` employee join filter) returns
 *      only the bound branch's `pay_run_lines` and `pay_run_component_details`,
 *      while RLS allows `payroll_manager` and denies `supervisor`.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { hydrateLocalPlatformExtensionStubs } from './legacy-database-runner.mjs';
import { createDatabaseFixture } from './database.mjs';
import { evidenceSuite } from './evidence';
import { UNASSIGNED_BRANCH_ID, buildCostCentreReport } from '@/lib/payroll/costCentreReport';

const test = evidenceSuite('payroll-cost-centre-tieout');
const SOURCE = [
  'src/lib/payroll/costCentreReport.ts',
  'src/lib/repositories/payroll.repository.ts',
  'supabase/migrations/20270106000000_payroll_branch_attribution.sql',
  'supabase/migrations/20261208000001_payroll_permission_tiers.sql',
].join('; ');
const LAYER = 'isolated PostgreSQL 17 full migration replay; synthetic two-branch business + unassigned historical run; buildCostCentreReport vs posted journal_lines';

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let businessId: string;
let ownerId: string;
let payrollManagerId: string;
let supervisorId: string;
let branchA: string;
let branchB: string;
let deptA: string;
let deptB: string;
let liveRunId = '';
let mixedRunId = '';
let mixedJournalId = '';

const meta = (id: string, expected: string) => ({
  id,
  expected,
  source: SOURCE,
  remediation: 'B-09',
  layer: LAYER,
  productionVerificationRequired: true,
});

const q = (sql: string, values: unknown[] = []): Promise<{ rows: Record<string, unknown>[] }> =>
  db.client.query(sql, values);

/**
 * Queries the real PostgreSQL tables in the exact relational shape that
 * `PayrollRepository.getCostCentreReport` returns to `buildCostCentreReport`.
 */
async function loadRawCostCentreRun(payRunId: string, branchFilterId?: string) {
  const run = (await q(`select * from public.pay_runs where business_id=$1 and id=$2`, [businessId, payRunId])).rows[0];
  const linesSql = branchFilterId
    ? `select l.*,
              jsonb_build_object(
                'id', e.id,
                'branch_id', e.branch_id,
                'department_id', e.department_id,
                'branch', case when b.id is null then null else jsonb_build_object('id', b.id, 'name', b.name, 'code', b.code) end,
                'department', case when d.id is null then null else jsonb_build_object('id', d.id, 'name', d.name, 'cost_centre', d.cost_centre, 'code', d.code) end
              ) as employee
         from public.pay_run_lines l
         join public.employees e on e.id = l.employee_id
         left join public.branches b on b.id = e.branch_id
         left join public.departments d on d.id = e.department_id
        where l.business_id=$1 and l.pay_run_id=$2 and e.branch_id=$3
        order by l.id`
    : `select l.*,
              jsonb_build_object(
                'id', e.id,
                'branch_id', e.branch_id,
                'department_id', e.department_id,
                'branch', case when b.id is null then null else jsonb_build_object('id', b.id, 'name', b.name, 'code', b.code) end,
                'department', case when d.id is null then null else jsonb_build_object('id', d.id, 'name', d.name, 'cost_centre', d.cost_centre, 'code', d.code) end
              ) as employee
         from public.pay_run_lines l
         join public.employees e on e.id = l.employee_id
         left join public.branches b on b.id = e.branch_id
         left join public.departments d on d.id = e.department_id
        where l.business_id=$1 and l.pay_run_id=$2
        order by l.id`;
  const linesRows = (await q(linesSql, branchFilterId ? [businessId, payRunId, branchFilterId] : [businessId, payRunId])).rows;

  const detailsSql = branchFilterId
    ? `select d.*, jsonb_build_object('id', pc.id, 'code', pc.code, 'component_type', pc.component_type) as pay_component
         from public.pay_run_component_details d
         join public.pay_run_lines l on l.id = d.pay_run_line_id
         join public.employees e on e.id = l.employee_id
         join public.pay_components pc on pc.id = d.pay_component_id
        where d.business_id=$1 and l.pay_run_id=$2 and e.branch_id=$3
        order by d.id`
    : `select d.*, jsonb_build_object('id', pc.id, 'code', pc.code, 'component_type', pc.component_type) as pay_component
         from public.pay_run_component_details d
         join public.pay_run_lines l on l.id = d.pay_run_line_id
         join public.pay_components pc on pc.id = d.pay_component_id
        where d.business_id=$1 and l.pay_run_id=$2
        order by d.id`;
  const detailRows = (await q(detailsSql, branchFilterId ? [businessId, payRunId, branchFilterId] : [businessId, payRunId])).rows;

  const detailsByLine = new Map<string, Record<string, unknown>[]>();
  for (const d of detailRows) {
    const key = String(d.pay_run_line_id);
    const list = detailsByLine.get(key) ?? [];
    list.push(d);
    detailsByLine.set(key, list);
  }

  return {
    ...run,
    lines: linesRows.map((l) => ({
      ...l,
      components: detailsByLine.get(String(l.id)) ?? [],
    })),
  };
}

beforeAll(async () => {
  hydrateLocalPlatformExtensionStubs();
  db = await createDatabaseFixture();

  businessId = (await q(`insert into public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered)
     values ('B-09 Tieout Org','MWK','mw','1','1','1','01-01','Africa/Blantyre',true)
     returning id`)).rows[0].id as string;

  ownerId = (await q(`insert into auth.users (id, email)
    values (gen_random_uuid(), 'owner@b09tieout.invalid') returning id`)).rows[0].id as string;
  payrollManagerId = (await q(`insert into auth.users (id, email)
    values (gen_random_uuid(), 'pm@b09tieout.invalid') returning id`)).rows[0].id as string;
  supervisorId = (await q(`insert into auth.users (id, email)
    values (gen_random_uuid(), 'sup@b09tieout.invalid') returning id`)).rows[0].id as string;

  branchA = (await q(`insert into public.branches (business_id, name, code, is_active)
    values ($1,'Lilongwe HQ','LGW',true) returning id`, [businessId])).rows[0].id as string;
  branchB = (await q(`insert into public.branches (business_id, name, code, is_active)
    values ($1,'Blantyre Branch','BT',true) returning id`, [businessId])).rows[0].id as string;
  deptA = (await q(`insert into public.departments (business_id, name, cost_centre, is_active)
    values ($1,'Sales','CC-100',true) returning id`, [businessId])).rows[0].id as string;
  deptB = (await q(`insert into public.departments (business_id, name, cost_centre, is_active)
    values ($1,'Operations','CC-200',true) returning id`, [businessId])).rows[0].id as string;

  await q(`insert into public.business_users (business_id, user_id, role, branch_id, is_active) values
    ($1,$2,'owner',null,true),
    ($1,$3,'payroll_manager',$4,true),
    ($1,$5,'supervisor',null,true)`,
    [businessId, ownerId, payrollManagerId, branchA, supervisorId]);

  await q(`select public.seed_new_business(jsonb_build_object(
             'business_id', $1::text, 'coa_template', 'mw', 'base_currency', 'MWK'))`, [businessId]);

  await q(`insert into public.tax_bands
             (business_id, fiscal_year, band_number, lower_bound, upper_bound, rate, currency)
           values ($1,2025,1,0,170000,0,'MWK'), ($1,2025,2,170000,1570000,0.30,'MWK')
           on conflict do nothing`, [businessId]);
});

afterAll(async () => { await db?.cleanup?.(); });

test(meta(
  'COSTCENTRE.TIEOUT.LIVE-TWO-BRANCHES',
  'Live calculate -> approve -> post_pay_run across two branches ties out per branch and per account to posted journal_lines',
), async () => {
  const emp1 = (await q(
    `insert into public.employees
       (business_id, employee_number, first_name, last_name, job_title,
        gross_salary, currency, hire_date, start_date, status, is_active,
        employment_type, pay_frequency, payment_method, tax_exempt,
        branch_id, department_id)
     values ($1,'TIE-001','Grace','Banda','Manager',600000,'MWK','2026-01-01','2026-01-01',
             'active',true,'permanent','monthly','bank_transfer',false,$2,$3)
     returning id`,
    [businessId, branchA, deptA],
  )).rows[0].id as string;

  const emp2 = (await q(
    `insert into public.employees
       (business_id, employee_number, first_name, last_name, job_title,
        gross_salary, currency, hire_date, start_date, status, is_active,
        employment_type, pay_frequency, payment_method, tax_exempt,
        branch_id, department_id)
     values ($1,'TIE-002','Chisomo','Phiri','Supervisor',400000,'MWK','2026-01-01','2026-01-01',
             'active',true,'permanent','monthly','bank_transfer',false,$2,$3)
     returning id`,
    [businessId, branchB, deptB],
  )).rows[0].id as string;

  await q(`insert into public.employee_contracts
             (business_id, employee_id, effective_from, pay_frequency, gross_salary, currency, contract_type)
           values ($1,$2,'2026-01-01','monthly',600000,'MWK','permanent'),
                  ($1,$3,'2026-01-01','monthly',400000,'MWK','permanent')`,
    [businessId, emp1, emp2]);

  const calc = await db.commitAsRole('authenticated', ownerId,
    `select public.calculate_pay_run($1,'2026-03-01'::date,'2026-03-31'::date,'2026-03-31'::date)`,
    [businessId]);
  liveRunId = (calc.rows[0].calculate_pay_run as { payRunId: string }).payRunId;
  await db.commitAsRole('authenticated', ownerId,
    `update public.pay_runs set status='approved', approved_at=now() where id=$1`, [liveRunId]);
  const post = await db.commitAsRole('authenticated', ownerId,
    `select public.post_pay_run($1)`, [liveRunId]);
  const journalId = (post.rows[0].post_pay_run as { journalEntryId: string }).journalEntryId;

  const rawRun = await loadRawCostCentreRun(liveRunId);
  const report = buildCostCentreReport(rawRun);

  expect(report.branchRows).toHaveLength(2);
  expect(report.totals.employerPension).toBeGreaterThan(0);
  expect(report.totals.employerCost).toBeCloseTo(report.totals.gross + report.totals.employerPension, 2);

  // Sum journal_lines per (account_code, branch_id) for the posted pay run.
  const jlRows = (await q(
    `select a.code, jl.branch_id, jl.is_debit, sum(jl.amount_base)::numeric as total
       from public.journal_lines jl
       join public.accounts a on a.id = jl.account_id
      where jl.journal_entry_id = $1
      group by a.code, jl.branch_id, jl.is_debit`,
    [journalId],
  )).rows;

  const jlAmount = (code: string, bId: string, isDebit: boolean) =>
    jlRows
      .filter((r) => r.code === code && r.branch_id === bId && r.is_debit === isDebit)
      .reduce((s, r) => s + Number(r.total), 0);

  for (const row of report.branchRows) {
    // Salaries expense (6110, debit) == gross
    expect(jlAmount('6110', row.branchId, true)).toBeCloseTo(row.gross, 2);
    // Employer pension expense (6112, debit) == employerPension
    expect(jlAmount('6112', row.branchId, true)).toBeCloseTo(row.employerPension, 2);
    // PAYE payable (2122, credit) == paye
    expect(jlAmount('2122', row.branchId, false)).toBeCloseTo(row.paye, 2);
    // Pension payable (2132, credit) == employee pension + employer pension
    expect(jlAmount('2132', row.branchId, false)).toBeCloseTo(row.pension + row.employerPension, 2);
    // Net pay bank credit == net
    const branchBankCredit = jlRows
      .filter((r) => !['2122', '2132', '6110', '6112'].includes(String(r.code)) && r.branch_id === row.branchId && !r.is_debit)
      .reduce((s, r) => s + Number(r.total), 0);
    expect(branchBankCredit).toBeCloseTo(row.net, 2);
  }
});

test(meta(
  'COSTCENTRE.TIEOUT.TWO-BRANCHES-PLUS-UNASSIGNED',
  'Branch totals plus Unassigned equal the pay run posted journal lines per account across two branches and one unassigned employee',
), async () => {
  // Employee 3 has no branch (branch_id IS NULL), matching legacy pre-attribution runs.
  const empUnassigned = (await q(
    `insert into public.employees
       (business_id, employee_number, first_name, last_name, job_title,
        gross_salary, currency, hire_date, start_date, status, is_active,
        employment_type, pay_frequency, payment_method, tax_exempt,
        branch_id, department_id)
     values ($1,'TIE-UNASSIGNED','Tadala','Mwale','Consultant',300000,'MWK','2025-01-01','2025-01-01',
             'active',true,'permanent','monthly','bank_transfer',false,null,null)
     returning id`,
    [businessId],
  )).rows[0].id as string;

  const empRows = (await q(
    `select id, branch_id from public.employees
      where business_id=$1 and employee_number in ('TIE-001','TIE-002')
      order by employee_number`,
    [businessId],
  )).rows;
  const emp1 = empRows[0].id as string;
  const emp2 = empRows[1].id as string;

  const acctRows = (await q(
    `select id, code from public.accounts
      where business_id=$1 and code in ('6110','6112','2122','2132')`,
    [businessId],
  )).rows;
  const acctByCode = new Map<string, string>(acctRows.map((a) => [String(a.code), String(a.id)]));
  const bankAcctId = (await q(
    `select id from public.accounts
      where business_id=$1 and is_bank_account is true and is_active is true and is_group is false and deleted_at is null
      order by case when code in ('1121','1122','1123','1124') then 0 else 1 end, code limit 1`,
    [businessId],
  )).rows[0].id as string;

  const compRows = (await q(
    `select id, code from public.pay_components
      where business_id=$1 and code in ('BASIC','PAYE','PENSION_EE','PENSION_ER')`,
    [businessId],
  )).rows;
  const compByCode = new Map<string, string>(compRows.map((c) => [String(c.code), String(c.id)]));

  // Create pay_runs first (draft), then balanced journal_entries -> journal_lines -> posted, then link pay_runs.
  mixedRunId = (await q(
    `insert into public.pay_runs (
       business_id, period_start, period_end, pay_date, status,
       total_gross, total_deductions, total_net, total_employer_cost,
       employee_count, posted_at
     ) values ($1,'2026-04-01','2026-04-30','2026-04-30','posted',
               1300000,245000,1055000,1430000,3,now())
     returning id`,
    [businessId],
  )).rows[0].id as string;

  mixedJournalId = (await q(
    `insert into public.journal_entries (
       business_id, entry_number, entry_date, description, reference, source_type,
       source_id, currency, exchange_rate, status
     ) values ($1,'JE-MIXED-001','2026-04-30','Mixed branch + unassigned payroll','MIXED-1','payroll',$2,'MWK',1,'draft')
     returning id`,
    [businessId, mixedRunId],
  )).rows[0].id as string;

  const cohorts = [
    { empId: emp1, bId: branchA as string | null, deptId: deptA as string | null, gross: 600000, paye: 100000, pensionEe: 30000, pensionEr: 60000, net: 470000 },
    { empId: emp2, bId: branchB as string | null, deptId: deptB as string | null, gross: 400000, paye: 50000, pensionEe: 20000, pensionEr: 40000, net: 330000 },
    { empId: empUnassigned, bId: null as string | null, deptId: null as string | null, gross: 300000, paye: 30000, pensionEe: 15000, pensionEr: 30000, net: 255000 },
  ];

  let lineNo = 0;
  for (const c of cohorts) {
    const entries: [string, boolean, number][] = [
      [acctByCode.get('6110')!, true, c.gross],
      [acctByCode.get('6112')!, true, c.pensionEr],
      [acctByCode.get('2122')!, false, c.paye],
      [acctByCode.get('2132')!, false, c.pensionEe + c.pensionEr],
      [bankAcctId, false, c.net],
    ];
    for (const [accountId, isDebit, amount] of entries) {
      lineNo += 1;
      await q(
        `insert into public.journal_lines (
           business_id, journal_entry_id, line_number, account_id, description,
           is_debit, amount, amount_base, currency, exchange_rate, tax_code, tax_amount,
           reconciled, rate_is_stale, branch_id, department_id
         ) values ($1,$2,$3,$4,'Payroll mixed tie-out',$5,$6,$6,'MWK',1,'none',0,false,false,$7,$8)`,
        [businessId, mixedJournalId, lineNo, accountId, isDebit, amount, c.bId, c.deptId],
      );
    }
  }
  await q(`update public.journal_entries set status='posted', posted_at=now() where id=$1`, [mixedJournalId]);
  await q(`update public.pay_runs set journal_entry_id=$1 where id=$2`, [mixedJournalId, mixedRunId]);

  for (const c of cohorts) {
    const lineId = (await q(
      `insert into public.pay_run_lines (
         business_id, pay_run_id, employee_id, gross_pay, taxable_pay,
         total_deductions, net_pay, paye_amount, days_worked, status
       ) values ($1,$2,$3,$4,$4,$5,$6,$7,31,'included')
       returning id`,
      [businessId, mixedRunId, c.empId, c.gross, c.paye + c.pensionEe, c.net, c.paye],
    )).rows[0].id as string;

    await q(
      `insert into public.pay_run_component_details (business_id, pay_run_line_id, pay_component_id, amount, is_earning)
       values
         ($1,$2,$3,$4,true),
         ($1,$2,$5,$6,false),
         ($1,$2,$7,$8,false),
         ($1,$2,$9,$10,true)`,
      [
        businessId, lineId,
        compByCode.get('BASIC')!, c.gross,
        compByCode.get('PAYE')!, c.paye,
        compByCode.get('PENSION_EE')!, c.pensionEe,
        compByCode.get('PENSION_ER')!, c.pensionEr,
      ],
    );
  }

  const rawMixed = await loadRawCostCentreRun(mixedRunId);
  const report = buildCostCentreReport(rawMixed);

  expect(report.branchRows).toHaveLength(3);
  expect(report.branchRows.map((r) => r.branchId).sort()).toEqual(
    [branchA, branchB, UNASSIGNED_BRANCH_ID].sort(),
  );

  // Per-account, per-branch (including Unassigned) tie-out against posted journal_lines.
  const jlRows = (await q(
    `select jl.account_id, a.code, coalesce(jl.branch_id::text, $2) as branch_key,
            sum(case when jl.is_debit then jl.amount_base else 0 end)::numeric as debits,
            sum(case when not jl.is_debit then jl.amount_base else 0 end)::numeric as credits
       from public.journal_lines jl
       join public.accounts a on a.id = jl.account_id
      where jl.journal_entry_id = $1
      group by jl.account_id, a.code, coalesce(jl.branch_id::text, $2)`,
    [mixedJournalId, UNASSIGNED_BRANCH_ID],
  )).rows;

  const jlByCodeBranch = (code: string, branchKey: string, side: 'debits' | 'credits') =>
    jlRows
      .filter((r) => r.code === code && r.branch_key === branchKey)
      .reduce((s, r) => s + Number(r[side]), 0);

  for (const row of report.branchRows) {
    expect(jlByCodeBranch('6110', row.branchId, 'debits')).toBeCloseTo(row.gross, 2);
    expect(jlByCodeBranch('6112', row.branchId, 'debits')).toBeCloseTo(row.employerPension, 2);
    expect(jlByCodeBranch('2122', row.branchId, 'credits')).toBeCloseTo(row.paye, 2);
    expect(jlByCodeBranch('2132', row.branchId, 'credits')).toBeCloseTo(row.pension + row.employerPension, 2);
    expect(
      jlRows
        .filter((r) => r.account_id === bankAcctId && r.branch_key === row.branchId)
        .reduce((s, r) => s + Number(r.credits), 0),
    ).toBeCloseTo(row.net, 2);
  }

  // Sum of branch totals + Unassigned equals total posted journal_lines per account.
  const jlTotalByCode = (code: string, side: 'debits' | 'credits') =>
    jlRows.filter((r) => r.code === code).reduce((s, r) => s + Number(r[side]), 0);

  expect(jlTotalByCode('6110', 'debits')).toBeCloseTo(report.totals.gross, 2);
  expect(jlTotalByCode('6112', 'debits')).toBeCloseTo(report.totals.employerPension, 2);
  expect(jlTotalByCode('2122', 'credits')).toBeCloseTo(report.totals.paye, 2);
  expect(jlTotalByCode('2132', 'credits')).toBeCloseTo(report.totals.pension + report.totals.employerPension, 2);
  expect(
    jlRows.filter((r) => r.account_id === bankAcctId).reduce((s, r) => s + Number(r.credits), 0),
  ).toBeCloseTo(report.totals.net, 2);
});

test(meta(
  'COSTCENTRE.BRANCH-SCOPE.SERVER-SIDE-AND-RLS',
  'Server-side branch filter returns only the bound branch lines/details while RLS blocks non-payroll roles',
), async () => {
  if (!mixedRunId) throw new Error('mixedRunId missing');

  // Server-side branch-scoped query returns ONLY branchA rows (no branchB or Unassigned).
  const scopedRaw = await loadRawCostCentreRun(mixedRunId, branchA);
  const scopedReport = buildCostCentreReport(scopedRaw);
  expect(scopedReport.totals.headcount).toBe(1);
  expect(scopedReport.branchRows).toHaveLength(1);
  expect(scopedReport.branchRows[0].branchId).toBe(branchA);
  expect(scopedReport.totals.gross).toBe(600000);
  expect(scopedReport.totals.employerPension).toBe(60000);

  // Under RLS, payroll_manager can query the branch-scoped lines/details; supervisor sees 0 rows.
  const pmCount = await db.asRole(
    'authenticated',
    payrollManagerId,
    `select count(*)::int as n
       from public.pay_run_lines l
       join public.employees e on e.id = l.employee_id
      where l.business_id=$1 and l.pay_run_id=$2 and e.branch_id=$3`,
    [businessId, mixedRunId, branchA],
  );
  expect(pmCount.rows[0].n).toBe(1);

  const supRuns = await db.asRole(
    'authenticated',
    supervisorId,
    `select count(*)::int as n from public.pay_runs where business_id=$1`,
    [businessId],
  );
  expect(supRuns.rows[0].n).toBe(0);

  const supLines = await db.asRole(
    'authenticated',
    supervisorId,
    `select count(*)::int as n from public.pay_run_lines where business_id=$1`,
    [businessId],
  );
  expect(supLines.rows[0].n).toBe(0);

  const supDetails = await db.asRole(
    'authenticated',
    supervisorId,
    `select count(*)::int as n from public.pay_run_component_details where business_id=$1`,
    [businessId],
  );
  expect(supDetails.rows[0].n).toBe(0);
});
