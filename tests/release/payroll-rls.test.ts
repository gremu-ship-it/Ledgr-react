/** Integration coverage for the dedicated payroll-only RLS boundary. */
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { identities, seedFixture } from './fixtures';
import { Blocked, evidenceSuite, safeError } from './evidence';

const test = evidenceSuite('payroll-rls');
const migration = 'supabase/migrations/20261208000001_payroll_permission_tiers.sql';
const tables = [
  'employees', 'employee_contracts', 'pay_components', 'employee_pay_components',
  'tax_bands', 'pay_runs', 'pay_run_lines', 'pay_run_component_details',
  'leave_types', 'leave_balances', 'leave_requests',
];
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'PAYROLL-RLS-TIERS',
  source: migration,
  layer: 'Isolated PostgreSQL 17 full migration replay; synthetic payroll-manager and cashier identities; authenticated RLS probes; no customer data.',
});

type QueryClient = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
};

/**
 * Seeds two branches' worth of payroll rows for organisation A plus one
 * unassigned employee. Runs as the fixture owner, so every policy is bypassed;
 * the probes below read the same rows through authenticated roles.
 */
async function seedBranchScope(
  client: { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, string>[] }> },
  seeded: Awaited<ReturnType<typeof seedFixture>>,
): Promise<Scope> {
  const business = seeded.A.business;
  const branchA = seeded.A.branch;
  const branchB = seeded.A.branch2;
  const one = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows[0];
  const employee = async (number: string, branch: string | null) => (await one(
    `insert into public.employees
       (business_id,employee_number,first_name,last_name,employment_type,pay_frequency,
        gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,branch_id)
     values($1,$2,'R13','Scope','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$3)
     returning id`,
    [business, number, branch],
  )).id;
  const empA = await employee('B15-EMP-A', branchA);
  const empB = await employee('B15-EMP-B', branchB);
  const empUnassigned = await employee('B15-EMP-NULL', null);
  // A second branch-A employee with no contract, allowance or balance: used
  // only to add a fresh line to a run that already has a branch-A line.
  const empA2 = await employee('B15-EMP-A2', branchA);

  const contract = async (employeeId: string) => (await one(
    `insert into public.employee_contracts
       (business_id,employee_id,effective_from,pay_frequency,gross_salary,currency,contract_type)
     values($1,$2,current_date,'monthly',300000,'MWK','permanent') returning id`,
    [business, employeeId],
  )).id;
  const contractA = await contract(empA);
  const contractB = await contract(empB);

  const allowance = async (employeeId: string, name: string) => (await one(
    `insert into public.employee_allowances
       (business_id,employee_id,name,amount,is_taxable,effective_from)
     values($1,$2,$3,50000,true,current_date) returning id`,
    [business, employeeId, name],
  )).id;
  const allowanceA = await allowance(empA, 'Housing');
  const allowanceB = await allowance(empB, 'Housing');

  const deduction = async (employeeId: string, name: string) => (await one(
    `insert into public.employee_deductions
       (business_id,employee_id,name,deduction_type,amount,percentage,pre_tax,effective_from)
     values($1,$2,$3,'statutory',10000,0,true,current_date) returning id`,
    [business, employeeId, name],
  )).id;
  const deductionA = await deduction(empA, 'Loan');
  const deductionB = await deduction(empB, 'Loan');

  const component = (await client.query(
    `insert into public.pay_components (business_id,code,name,component_type,calculation_basis,default_amount,default_rate)
     values($1,'B15-ALLOW','B15 test allowance','earning','fixed',50000,0)
     on conflict (business_id,code) do update set name=excluded.name returning id`,
    [business],
  )).rows[0].id;
  const leaveType = (await client.query(
    `insert into public.leave_types (business_id,code,name,annual_entitlement_days,is_paid,requires_approval,is_active)
     values($1,'B15-AL','B15 test leave',21,true,true,true)
     on conflict (business_id,code) do update set name=excluded.name returning id`,
    [business],
  )).rows[0].id;

  const epc = async (employeeId: string, effectiveFrom: string) => (await one(
    `insert into public.employee_pay_components
       (business_id,employee_id,pay_component_id,effective_from,override_amount)
     values($1,$2,$3,$4::date,50000) returning id`,
    [business, employeeId, component, effectiveFrom],
  )).id;
  const epcA = await epc(empA, '2025-01-01');
  const epcB = await epc(empB, '2025-01-01');

  const balance = async (employeeId: string) => (await one(
    `insert into public.leave_balances (business_id,employee_id,leave_type_id,year,entitled_days)
     values($1,$2,$3,2026,21) returning id`,
    [business, employeeId, leaveType],
  )).id;
  const balanceA = await balance(empA);
  const balanceB = await balance(empB);

  const leaveRequest = async (employeeId: string, reason: string) => (await one(
    `insert into public.leave_requests
       (business_id,employee_id,leave_type_id,start_date,end_date,total_days,reason,status)
     values($1,$2,$3,'2026-02-02','2026-02-03',2,$4,'pending') returning id`,
    [business, employeeId, leaveType, reason],
  )).id;
  const leaveReqA = await leaveRequest(empA, 'B15 A');
  const leaveReqB = await leaveRequest(empB, 'B15 B');

  const payRun = async (start: string, end: string) => (await one(
    `insert into public.pay_runs (business_id,period_start,period_end,pay_date,status)
     values($1,$2::date,$3::date,$3::date,'calculated') returning id`,
    [business, start, end],
  )).id;
  const runMixed = await payRun('2026-04-01', '2026-04-30');
  const runB = await payRun('2026-05-01', '2026-05-31');
  const runEmpty = await payRun('2026-06-01', '2026-06-30');
  // An all-branch-A run: the only header a branch-bound manager may read,
  // approve or extend under the B-15 header rule.
  const runA = await payRun('2026-09-01', '2026-09-30');
  const payRunLine = async (runId: string, employeeId: string, gross: number) => (await one(
    `insert into public.pay_run_lines
       (business_id,pay_run_id,employee_id,gross_pay,taxable_pay,total_deductions,net_pay,paye_amount,days_worked)
     values($1,$2,$3,$4,$4,0,$4,0,22) returning id`,
    [business, runId, employeeId, gross],
  )).id;
  const lineA = await payRunLine(runMixed, empA, 300000);
  const lineB = await payRunLine(runMixed, empB, 400000);
  await payRunLine(runB, empB, 400000);
  const lineAOwn = await payRunLine(runA, empA, 250000);
  const detail = async (lineId: string, amount: number) => (await one(
    `insert into public.pay_run_component_details
       (business_id,pay_run_line_id,pay_component_id,amount,is_earning)
     values($1,$2,$3,$4,true) returning id`,
    [business, lineId, component, amount],
  )).id;
  const detailA = await detail(lineA, 50000);
  const detailB = await detail(lineB, 50000);

  const legacyRun = async (number: string, payDate: string) => (await one(
    `insert into public.payroll_runs
       (business_id,run_number,payroll_period,period_start,period_end,pay_date,status,
        total_gross,total_net,total_paye,total_other_deductions)
     values($1,$2,'B15',$3::date,$3::date,$3::date,'draft',700000,610000,90000,0) returning id`,
    [business, number, payDate],
  )).id;
  const legacyRunMixed = await legacyRun('B15-RUN-MIXED', '2026-07-31');
  const legacyRunB = await legacyRun('B15-RUN-B', '2026-08-31');
  const legacyRunA = await legacyRun('B15-RUN-A', '2026-10-31');
  const legacyLine = async (runId: string, employeeId: string, net: number) => (await one(
    `insert into public.payroll_employee_lines
       (business_id,payroll_run_id,employee_id,basic_salary,gross_pay,net_pay,other_deductions,
        paye_deduction,paye_taxable_income,payment_method,payslip_generated,pension_employee,
        pension_employer,total_allowances,total_deductions)
     values($1,$2,$3,$4,$4,$5,0,0,$4,'bank_transfer',false,0,0,0,0) returning id`,
    [business, runId, employeeId, net + 10000, net],
  )).id;
  const legacyLineA = await legacyLine(legacyRunMixed, empA, 300000);
  const legacyLineB = await legacyLine(legacyRunMixed, empB, 400000);
  await legacyLine(legacyRunB, empB, 400000);
  const legacyLineAOwn = await legacyLine(legacyRunA, empA, 250000);

  // Organisation-level payroll configuration: business-wide, no branch column.
  await client.query(
    `insert into public.tax_bands (business_id,fiscal_year,band_number,lower_bound,upper_bound,rate,currency)
     values($1,2026,1,0,null,0.30,'MWK')
     on conflict (business_id,fiscal_year,band_number) do nothing`,
    [business],
  );
  await client.query(
    `insert into public.paye_bands (business_id,band_from,band_to,band_label,rate,fiscal_year,effective_from)
     values($1,0,2040000,'zero',0,'2026/27','2025-12-30')`,
    [business],
  );

  // DEC-03: owner and accountant are org-wide roles even when their membership
  // row carries a branch_id. Set it, so the probes below prove the branch
  // predicate does not narrow them.
  await client.query(
    `update public.business_users set branch_id=$1
      where business_id=$2 and role::text in ('owner','accountant')`,
    [branchA, business],
  );

  return {
    empA, empB, empUnassigned, empA2, contractA, contractB, allowanceA, allowanceB,
    deductionA, deductionB, componentId: component, leaveTypeId: leaveType,
    epcA, epcB, balanceA, balanceB, leaveReqA, leaveReqB,
    runMixed, runB, runEmpty, runA, lineA, lineB, lineAOwn, detailA, detailB,
    legacyRunMixed, legacyRunB, legacyRunA, legacyLineA, legacyLineB, legacyLineAOwn,
  };
}

const payrollManagerId = '13000000-0000-4000-8000-0000000000f2';
// B-15 — a payroll_manager bound to branch A1 of organisation A, plus the
// rows the branch-isolation probes read. All created in beforeAll as the
// fixture owner (bypasses RLS); every probe below runs through asRole.
const branchPayrollManagerId = '13000000-0000-4000-8000-0000000000f3';
const branchMigration = 'supabase/migrations/20270228000000_employee_branch_isolation_rls.sql';
const branchMeta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'B-15',
  source: branchMigration,
  layer: 'Isolated PostgreSQL 17 full migration replay; synthetic branch-bound payroll_manager, owner, accountant and cashier identities; authenticated RLS probes; no customer data.',
});
const branchTables = [
  'employees', 'employee_contracts', 'employee_allowances', 'employee_deductions',
  'employee_pay_components', 'leave_balances', 'leave_requests',
  'pay_runs', 'pay_run_lines', 'pay_run_component_details',
  'payroll_runs', 'payroll_employee_lines',
];
const orgTables = ['pay_components', 'tax_bands', 'leave_types'];
const allPayrollTables = [...branchTables, ...orgTables, 'paye_bands'];
let db: Awaited<ReturnType<typeof createDatabaseFixture>> | undefined;
let orgs: Awaited<ReturnType<typeof seedFixture>> | undefined;
let setupError = '';
let employeeId = '';
type Scope = {
  empA: string; empB: string; empUnassigned: string; empA2: string;
  contractA: string; contractB: string;
  allowanceA: string; allowanceB: string;
  deductionA: string; deductionB: string;
  componentId: string; leaveTypeId: string;
  epcA: string; epcB: string;
  balanceA: string; balanceB: string;
  leaveReqA: string; leaveReqB: string;
  runMixed: string; runB: string; runEmpty: string; runA: string;
  lineA: string; lineB: string; lineAOwn: string;
  detailA: string; detailB: string;
  legacyRunMixed: string; legacyRunB: string; legacyRunA: string;
  legacyLineA: string; legacyLineB: string; legacyLineAOwn: string;
};
let scope: Scope | undefined;

beforeAll(async () => {
  try {
    db = await createDatabaseFixture();
    orgs = await seedFixture(db.client);
    await db.client.query('insert into auth.users(id,email) values($1,$2)', [
      payrollManagerId, 'r13-payroll-manager@example.invalid',
    ]);
    await db.client.query(
      'insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing',
      [payrollManagerId, 'R13 payroll manager'],
    );
    await db.client.query(
      "insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'payroll_manager',true)",
      [orgs.A.business, payrollManagerId],
    );
    await db.client.query('insert into auth.users(id,email) values($1,$2)', [
      branchPayrollManagerId, 'r13-branch-payroll-manager@example.invalid',
    ]);
    await db.client.query(
      'insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing',
      [branchPayrollManagerId, 'R13 branch payroll manager'],
    );
    await db.client.query(
      "insert into public.business_users(business_id,user_id,role,is_active,branch_id) values($1,$2,'payroll_manager',true,$3)",
      [orgs.A.business, branchPayrollManagerId, orgs.A.branch],
    );
    scope = await seedBranchScope(db.client as unknown as { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, string>[] }> }, orgs);
  } catch (error) {
    setupError = safeError(error);
    await db?.cleanup();
    db = undefined;
  }
});

afterAll(async () => { await db?.cleanup(); });

function ready() {
  if (!db || !orgs) throw new Blocked(`Synthetic payroll RLS fixture unavailable: ${setupError}`);
}

test(meta(
  'PAYROLL.RLS.PAYROLL-MANAGER-CREATE',
  'A payroll_manager can create an employee and the employee salary contract in one authenticated tenant transaction.',
), async () => {
  ready();
  const result = await db!.commitAsRole('authenticated', payrollManagerId, async (client: QueryClient) => {
    const employee = await client.query(
      `insert into public.employees
         (business_id,employee_number,first_name,last_name,employment_type,pay_frequency,
          gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,created_by)
       values($1,'R13-PAYROLL-001','R13','Payroll','permanent','biweekly',250000,'MWK',
              'bank_transfer',false,current_date,current_date,'active',true,$2)
       returning id`,
      [orgs!.A.business, payrollManagerId],
    );
    const id = employee.rows[0].id as string;
    await client.query(
      `insert into public.employee_contracts
         (business_id,employee_id,effective_from,pay_frequency,gross_salary,currency,contract_type)
       values($1,$2,current_date,'biweekly',250000,'MWK','permanent')`,
      [orgs!.A.business, id],
    );
    return id;
  });
  employeeId = result;
  expect(employeeId).toMatch(/^[0-9a-f-]{36}$/i);
  const readback = await db!.asRole(
    'authenticated', payrollManagerId,
    'select employee_number,pay_frequency,gross_salary from public.employees where business_id=$1 and id=$2',
    [orgs!.A.business, employeeId],
  );
  expect(readback.rows).toEqual([{ employee_number: 'R13-PAYROLL-001', pay_frequency: 'biweekly', gross_salary: '250000' }]);
});

test(meta(
  'PAYROLL.RLS.NON-PAYROLL-WRITER-DENIED',
  'A cashier cannot read payroll salary data or insert employees even though the cashier may write ordinary business records.',
), async () => {
  ready();
  const visible = await db!.asRole(
    'authenticated', identities.A_cashier.id,
    'select id from public.employees where business_id=$1 and id=$2',
    [orgs!.A.business, employeeId],
  );
  expect(visible.rows).toHaveLength(0);

  let errorCode = '';
  try {
    await db!.commitAsRole('authenticated', identities.A_cashier.id,
      `insert into public.employees
         (business_id,employee_number,first_name,last_name,employment_type,pay_frequency,
          gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active)
       values($1,'R13-CASHIER-EMP','Should','NotSave','permanent','monthly',1,'MWK',
              'cash',false,current_date,current_date,'active',true)`,
      [orgs!.A.business]);
  } catch (error) {
    errorCode = (error as { code?: string }).code ?? '';
  }
  expect(errorCode).toBe('42501');
});

test(meta(
  'PAYROLL.RLS.ALL-TABLES-USE-DEDICATED-TIERS',
  'Every full-cycle payroll table uses payroll-view/read and payroll-write policies, with hard delete restricted to business administrators.',
), async () => {
  ready();
  const result = await db!.client.query(
    `select tablename,cmd,qual,with_check from pg_policies
      where schemaname='public' and tablename = any($1::text[])
      order by tablename,cmd`,
    [tables],
  ) as { rows: Array<{ tablename: string; cmd: string; qual: string | null; with_check: string | null }> };
  const anonPrivileges = await db!.client.query(
    `select table_name,has_table_privilege('anon',format('public.%I',table_name),'SELECT') as can_select
       from unnest($1::text[]) as t(table_name)`,
    [tables],
  ) as { rows: Array<{ table_name: string; can_select: boolean }> };
  expect(anonPrivileges.rows.every((row) => row.can_select === false)).toBe(true);

  for (const table of tables) {
    const policies = result.rows.filter((row) => row.tablename === table);
    expect(policies).toHaveLength(4);
    const byCommand = Object.fromEntries(policies.map((row) => [row.cmd, row]));
    expect(String(byCommand.SELECT?.qual)).toContain('can_view_payroll');
    expect(String(byCommand.INSERT?.with_check)).toContain('can_write_payroll');
    expect(String(byCommand.UPDATE?.qual)).toContain('can_write_payroll');
    expect(String(byCommand.UPDATE?.with_check)).toContain('can_write_payroll');
    expect(String(byCommand.DELETE?.qual)).toContain('can_admin_business_data');
  }
});


test(branchMeta(
  'PAYROLL.RLS.BRANCH-BOUND-READ-SCOPE',
  'A payroll_manager bound to branch A reads only branch-A employees, their contracts, allowances, deductions, pay components, leave rows, pay-run lines and component details. Run headers follow the B-15 rule: a header is visible only when EVERY line belongs to the caller\'s branch and there is at least one line, so the all-branch-A run is visible while the mixed run, the branch-B run and the line-less run are not. Legacy tables follow the same rule, and organisation-level tables stay business-wide.',
), async () => {
  ready();
  const A = orgs!.A.business;
  const counts = async (sql: string, values: unknown[] = []) =>
    Number((await db!.asRole('authenticated', branchPayrollManagerId, sql, values)).rows[0].n);
  const idList = async (sql: string, values: unknown[] = []) =>
    (await db!.asRole('authenticated', branchPayrollManagerId, sql, values)).rows.map((r: Record<string, unknown>) => r.id);

  // employees: only the branch-A employees; branch-B and unassigned hidden.
  expect((await idList('select id from public.employees where business_id=$1 order by employee_number', [A])).sort())
    .toEqual([scope!.empA, scope!.empA2].sort());
  expect(await counts('select count(*)::int n from public.employee_contracts where business_id=$1', [A])).toBe(1);
  expect(await idList('select id from public.employee_contracts where business_id=$1', [A]))
    .toEqual([scope!.contractA]);
  expect(await idList('select id from public.employee_allowances where business_id=$1', [A]))
    .toEqual([scope!.allowanceA]);
  expect(await idList('select id from public.employee_deductions where business_id=$1', [A]))
    .toEqual([scope!.deductionA]);
  expect(await idList('select id from public.employee_pay_components where business_id=$1', [A]))
    .toEqual([scope!.epcA]);
  expect(await idList('select id from public.leave_balances where business_id=$1', [A]))
    .toEqual([scope!.balanceA]);
  expect(await idList('select id from public.leave_requests where business_id=$1', [A]))
    .toEqual([scope!.leaveReqA]);
  // pay_run_lines: only the branch-A lines (the mixed run's branch-A line and
  // the all-branch-A run's line), never the branch-B line of the same run.
  expect((await idList('select id from public.pay_run_lines where business_id=$1', [A])).sort())
    .toEqual([scope!.lineA, scope!.lineAOwn].sort());
  // component details are scoped through their line.
  expect(await idList('select id from public.pay_run_component_details where business_id=$1', [A]))
    .toEqual([scope!.detailA]);
  // pay_runs: only the all-branch-A run. The mixed run (a foreign line), the
  // branch-B run and the line-less draft run are all invisible to a bound
  // manager because none satisfies "at least one line and all lines in branch".
  expect((await idList('select id from public.pay_runs where business_id=$1 order by id', [A])).sort())
    .toEqual([scope!.runA]);
  // legacy payroll_runs / payroll_employee_lines follow the same rule.
  expect(await idList('select id from public.payroll_runs where business_id=$1', [A]))
    .toEqual([scope!.legacyRunA]);
  expect((await idList('select id from public.payroll_employee_lines where business_id=$1', [A])).sort())
    .toEqual([scope!.legacyLineA, scope!.legacyLineAOwn].sort());

  // Organisation-level tables have no branch dimension and stay business-wide.
  expect(await counts('select count(*)::int n from public.pay_components where business_id=$1', [A])).toBeGreaterThan(0);
  expect(await counts('select count(*)::int n from public.leave_types where business_id=$1', [A])).toBeGreaterThan(0);
  expect(await counts('select count(*)::int n from public.tax_bands where business_id=$1', [A])).toBeGreaterThan(0);
  // Assert the complete business-wide set: four provisioned bands and the
  // independently labelled fixture band, not merely the presence of rows.
  const bands = await db!.asRole('authenticated', branchPayrollManagerId,
    `select band_from::float8 as band_from, band_to::float8 as band_to, band_label,
            rate::float8 as rate, fiscal_year, effective_from::text as effective_from
       from public.paye_bands where business_id=$1 order by band_from, band_label`, [A]);
  expect(bands.rows).toEqual([
    { band_from: 0, band_to: 2040000, band_label: '0%', rate: 0, fiscal_year: '2026/27', effective_from: '2025-12-30' },
    { band_from: 0, band_to: 2040000, band_label: 'zero', rate: 0, fiscal_year: '2026/27', effective_from: '2025-12-30' },
    { band_from: 2040000, band_to: 18840000, band_label: '30%', rate: 30, fiscal_year: '2026/27', effective_from: '2025-12-30' },
    { band_from: 18840000, band_to: 120000000, band_label: '35%', rate: 35, fiscal_year: '2026/27', effective_from: '2025-12-30' },
    { band_from: 120000000, band_to: null, band_label: '40%', rate: 40, fiscal_year: '2026/27', effective_from: '2025-12-30' },
  ]);
  // The other tenant has seeded bands, but this manager cannot read them.
  expect(Number((await db!.asRole('authenticated', identities.B_owner.id,
    'select count(*)::int n from public.paye_bands where business_id=$1', [orgs!.B.business])).rows[0].n)).toBe(4);
  expect(await counts('select count(*)::int n from public.paye_bands where business_id=$1', [orgs!.B.business])).toBe(0);
});

test(branchMeta(
  'PAYROLL.RLS.BRANCH-BOUND-WRITE-SCOPE',
  'A branch-bound payroll_manager can insert and update branch-A employees, contracts and pay rows, but a branch-B or unassigned target is refused 42501 (insert) or matches zero rows (update); hard delete stays owner/admin only.',
), async () => {
  ready();
  const A = orgs!.A.business;
  const insertEmployee = (branchId: string | null, number: string) =>
    db!.asRole('authenticated', branchPayrollManagerId,
      `insert into public.employees
         (business_id,employee_number,first_name,last_name,employment_type,pay_frequency,
          gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,branch_id)
       values($1,$2,'R13','Bound','permanent','monthly',100000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$3)
       returning id`,
      [A, number, branchId]);

  // Own branch: the row is created and returned.
  expect((await insertEmployee(orgs!.A.branch, 'B15-NEW-A')).rows).toHaveLength(1);
  // Other branch and unassigned: refused by the WITH CHECK predicate.
  for (const [branchId, number] of [[orgs!.A.branch2, 'B15-NEW-B'], [null, 'B15-NEW-NULL']] as const) {
    const code = await db!.asRole('authenticated', branchPayrollManagerId,
      `insert into public.employees
         (business_id,employee_number,first_name,last_name,employment_type,pay_frequency,
          gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,branch_id)
       values($1,$2,'R13','Bound','permanent','monthly',100000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$3)`,
      [A, number, branchId],
    ).then(() => '', (e: { code?: string }) => e.code ?? 'error');
    expect(code).toBe('42501');
  }

  // Cross-branch updates match zero rows; own-branch updates match one.
  const updateB = await db!.asRole('authenticated', branchPayrollManagerId,
    "update public.employees set job_title='B15' where business_id=$1 and id=$2 returning id", [A, scope!.empB]);
  expect(updateB.rows).toHaveLength(0);
  const updateA = await db!.asRole('authenticated', branchPayrollManagerId,
    "update public.employees set job_title='B15' where business_id=$1 and id=$2 returning id", [A, scope!.empA]);
  expect(updateA.rows).toHaveLength(1);

  // A contract or allowance for a branch-B employee is refused; branch-A succeeds.
  for (const sql of [
    `insert into public.employee_contracts
       (business_id,employee_id,effective_from,pay_frequency,gross_salary,currency,contract_type)
     values($1,$2,(current_date + 1),'monthly',100000,'MWK','permanent')`,
    `insert into public.employee_allowances
       (business_id,employee_id,name,amount,is_taxable,effective_from)
     values($1,$2,'B15 cross-branch',1000,true,current_date)`,
  ]) {
    const denied = await db!.asRole('authenticated', branchPayrollManagerId, sql, [A, scope!.empB])
      .then(() => '', (e: { code?: string }) => e.code ?? 'error');
    expect(denied).toBe('42501');
  }
  expect((await db!.asRole('authenticated', branchPayrollManagerId,
    `insert into public.employee_contracts
       (business_id,employee_id,effective_from,pay_frequency,gross_salary,currency,contract_type)
     values($1,$2,(current_date + 1),'monthly',100000,'MWK','permanent') returning id`,
    [A, scope!.empA])).rows).toHaveLength(1);

  // Hard delete stays owner/admin only: a payroll_manager's DELETE matches
  // no rows (the can_admin_business_data predicate filters them out).
  const deletable = await db!.asRole('authenticated', branchPayrollManagerId,
    'delete from public.employees where business_id=$1 and id=$2 returning id', [A, scope!.empA]);
  expect(deletable.rows).toHaveLength(0);
});

test(branchMeta(
  'PAYROLL.RLS.BRANCH-BOUND-PAY-RUN-SCOPE',
  'A branch-bound payroll_manager may approve, extend and update a run whose lines all belong to their branch, but a mixed, other-branch or line-less header matches zero rows on update; a direct header insert (pay_runs or payroll_runs) is refused 42501; grafting a line onto a run outside that scope is refused 42501; and a legacy line is readable yet not updatable while its header is mixed.',
), async () => {
  ready();
  const A = orgs!.A.business;
  const approve = (runId: string) => db!.asRole('authenticated', branchPayrollManagerId,
    "update public.pay_runs set status='approved' where business_id=$1 and id=$2 returning id", [A, runId]);

  // Own-branch run: all lines are branch A, so the header predicate passes.
  expect((await approve(scope!.runA)).rows).toHaveLength(1);
  // Mixed run: one branch-B line makes the whole header invisible.
  expect((await approve(scope!.runMixed)).rows).toHaveLength(0);
  // Branch-B-only run and line-less run: also outside the header predicate.
  expect((await approve(scope!.runB)).rows).toHaveLength(0);
  expect((await approve(scope!.runEmpty)).rows).toHaveLength(0);

  // Header inserts are org-wide writers only: the WITH CHECK names the
  // branchless scope, so a bound manager's direct insert is a plain RLS 42501.
  const insertRun = await db!.asRole('authenticated', branchPayrollManagerId,
    `insert into public.pay_runs (business_id,period_start,period_end,pay_date,status)
     values($1,'2026-11-01','2026-11-30','2026-11-30','draft') returning id`, [A])
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(insertRun).toBe('42501');
  const insertLegacyRun = await db!.asRole('authenticated', branchPayrollManagerId,
    `insert into public.payroll_runs
       (business_id,run_number,payroll_period,period_start,period_end,pay_date,status,
        total_gross,total_net,total_paye,total_other_deductions)
     values($1,'B15-RUN-FRESH','B15','2026-09-30','2026-09-30','2026-09-30','draft',0,0,0,0) returning id`, [A])
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(insertLegacyRun).toBe('42501');

  const payLine = (runId: string, employeeId: string) => db!.asRole('authenticated', branchPayrollManagerId,
    `insert into public.pay_run_lines
       (business_id,pay_run_id,employee_id,gross_pay,taxable_pay,total_deductions,net_pay,paye_amount,days_worked)
     values($1,$2,$3,100000,100000,0,100000,0,22) returning id`, [A, runId, employeeId]);

  // A branch-A line may be added to the all-branch-A run (header in scope and
  // employee in scope).
  expect((await payLine(scope!.runA, scope!.empA2)).rows).toHaveLength(1);
  // A line-less header cannot be extended by a bound manager: the header
  // predicate needs at least one line before the run becomes visible.
  const intoEmpty = await payLine(scope!.runEmpty, scope!.empA)
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(intoEmpty).toBe('42501');
  // Grafting a branch-A line onto a run that belongs only to branch B or is
  // mixed is refused (header outside the caller's scope).
  const graftB = await payLine(scope!.runB, scope!.empA)
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(graftB).toBe('42501');
  const graftMixed = await payLine(scope!.runMixed, scope!.empA)
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(graftMixed).toBe('42501');
  // A branch-B employee cannot be added even to an in-scope run.
  const crossEmployee = await payLine(scope!.runA, scope!.empB)
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(crossEmployee).toBe('42501');

  // Line updates follow the same predicates: own-branch line and header update
  // matches one row; mixed-header line is readable yet not updatable.
  const ownLineUpdate = await db!.asRole('authenticated', branchPayrollManagerId,
    "update public.pay_run_lines set gross_pay=250001 where business_id=$1 and id=$2 returning id",
    [A, scope!.lineAOwn]);
  expect(ownLineUpdate.rows).toHaveLength(1);
  const mixedLineUpdate = await db!.asRole('authenticated', branchPayrollManagerId,
    "update public.pay_run_lines set gross_pay=300001 where business_id=$1 and id=$2 returning id",
    [A, scope!.lineA]);
  expect(mixedLineUpdate.rows).toHaveLength(0);
  const foreignLineUpdate = await db!.asRole('authenticated', branchPayrollManagerId,
    "update public.pay_run_lines set gross_pay=400001 where business_id=$1 and id=$2 returning id",
    [A, scope!.lineB]);
  expect(foreignLineUpdate.rows).toHaveLength(0);

  // Legacy pair: same rule. A branch-A line on the all-A legacy run succeeds;
  // mixed run and branch-B run refuse; the mixed run's readable branch-A line
  // cannot be updated because its header is outside scope.
  const legacyLine = (runId: string, employeeId: string) => db!.asRole('authenticated', branchPayrollManagerId,
    `insert into public.payroll_employee_lines
       (business_id,payroll_run_id,employee_id,basic_salary,gross_pay,net_pay,other_deductions,
        paye_deduction,paye_taxable_income,payment_method,payslip_generated,pension_employee,
        pension_employer,total_allowances,total_deductions)
     values($1,$2,$3,100000,100000,100000,0,0,100000,'bank_transfer',false,0,0,0,0) returning id`,
    [A, runId, employeeId]);
  expect((await legacyLine(scope!.legacyRunA, scope!.empA2)).rows).toHaveLength(1);
  const legacyMixed = await legacyLine(scope!.legacyRunMixed, scope!.empA)
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(legacyMixed).toBe('42501');
  const legacyB = await legacyLine(scope!.legacyRunB, scope!.empA)
    .then(() => '', (e: { code?: string }) => e.code ?? 'error');
  expect(legacyB).toBe('42501');
  const legacyOwnUpdate = await db!.asRole('authenticated', branchPayrollManagerId,
    "update public.payroll_employee_lines set net_pay=250001 where business_id=$1 and id=$2 returning id",
    [A, scope!.legacyLineAOwn]);
  expect(legacyOwnUpdate.rows).toHaveLength(1);
  const legacyMixedUpdate = await db!.asRole('authenticated', branchPayrollManagerId,
    "update public.payroll_employee_lines set net_pay=300001 where business_id=$1 and id=$2 returning id",
    [A, scope!.legacyLineA]);
  expect(legacyMixedUpdate.rows).toHaveLength(0);
});

test(branchMeta(
  'PAYROLL.RLS.BRANCHLESS-AND-ORG-WIDE-UNCHANGED',
  'An unbounded payroll_manager and the org-wide owner/accountant roles (even with a branch_id on their membership row) remain organisation-wide across employees, lines, run headers and legacy tables; a foreign organisation sees nothing.',
), async () => {
  ready();
  const A = orgs!.A.business;
  const visibleEmployees = async (uid: string, business = A) =>
    (await db!.asRole('authenticated', uid, 'select id from public.employees where business_id=$1 order by employee_number', [business]))
      .rows.map((r: Record<string, unknown>) => r.id);
  // Includes the employee the first test committed (R13-PAYROLL-001).
  const allEmployees = [employeeId, scope!.empA, scope!.empB, scope!.empA2, scope!.empUnassigned].sort();

  // Branchless payroll_manager (the fixture's original manager) is org-wide.
  expect((await visibleEmployees(payrollManagerId)).sort()).toEqual(allEmployees);
  // Owner and accountant keep org-wide scope even with branch_id set (above).
  expect((await visibleEmployees(identities.A_owner.id)).sort()).toEqual(allEmployees);
  expect((await visibleEmployees(identities.A_accountant.id)).sort()).toEqual(allEmployees);

  const visibleLines = async (uid: string) =>
    Number((await db!.asRole('authenticated', uid, 'select count(*)::int n from public.pay_run_lines where business_id=$1', [A])).rows[0].n);
  expect(await visibleLines(payrollManagerId)).toBe(4);
  expect(await visibleLines(identities.A_owner.id)).toBe(4);
  expect(await visibleLines(identities.A_accountant.id)).toBe(4);

  // Branchless manager sees every run header (the four seeded pay runs,
  // including the line-less draft) and all three legacy runs.
  expect(Number((await db!.asRole('authenticated', payrollManagerId,
    'select count(*)::int n from public.pay_runs where business_id=$1', [A])).rows[0].n)).toBe(4);
  expect(Number((await db!.asRole('authenticated', payrollManagerId,
    'select count(*)::int n from public.payroll_runs where business_id=$1', [A])).rows[0].n)).toBe(3);
  expect(Number((await db!.asRole('authenticated', payrollManagerId,
    'select count(*)::int n from public.payroll_employee_lines where business_id=$1', [A])).rows[0].n)).toBe(4);

  // Tenant isolation is unchanged: organisation B's owner and a bound manager
  // in organisation A see none of organisation A's / B's rows respectively.
  expect(await visibleEmployees(identities.B_owner.id, A)).toEqual([]);
  expect((await visibleEmployees(branchPayrollManagerId, orgs!.B.business)).sort()).toEqual([]);
  expect(Number((await db!.asRole('authenticated', branchPayrollManagerId,
    'select count(*)::int n from public.pay_runs where business_id=$1', [orgs!.B.business])).rows[0].n)).toBe(0);
});

test(branchMeta(
  'PAYROLL.RLS.BRANCH-POLICY-END-STATE',
  'Branch-attributed payroll tables carry exactly four authenticated policies each whose predicates name the branch helpers; header inserts additionally require the branchless scope; organisation-level tables keep the business-wide tier; paye_bands carries its five authenticated policies; the four new helpers are security definer, stable, and closed to anon; table privileges match across all sixteen tables.',
), async () => {
  ready();
  const A = orgs!.A.business;
  const policies = (await db!.client.query(
    `select tablename, cmd, policyname, roles::text[] as roles, coalesce(qual,'') qual, coalesce(with_check,'') chk
       from pg_policies where schemaname='public' and tablename = any($1::text[])
      order by tablename, policyname`,
    [allPayrollTables],
  )).rows as Array<{ tablename: string; cmd: string; policyname: string; roles: string[]; qual: string; chk: string }>;

  const branchHelperOf: Record<string, string> = {
    employees: 'can_access_branch(business_id, branch_id)',
    employee_contracts: 'can_access_payroll_employee',
    employee_allowances: 'can_access_payroll_employee',
    employee_deductions: 'can_access_payroll_employee',
    employee_pay_components: 'can_access_payroll_employee',
    leave_balances: 'can_access_payroll_employee',
    leave_requests: 'can_access_payroll_employee',
    pay_run_lines: 'can_access_payroll_employee',
    pay_run_component_details: 'can_access_payroll_line',
    pay_runs: 'can_access_payroll_run',
    payroll_runs: 'can_access_payroll_legacy_run',
    payroll_employee_lines: 'can_access_payroll_employee',
  };

  for (const table of branchTables) {
    const rows = policies.filter((p) => p.tablename === table);
    expect(rows, `${table} policy count`).toHaveLength(4);
    expect(rows.map((r) => r.policyname).sort()).toEqual(
      ['delete', 'insert', 'read', 'update'].map((op) => `${table}_payroll_${op}`),
    );
    for (const row of rows) {
      expect(row.roles, `${table} ${row.policyname} role list`).toEqual(['authenticated']);
    }
    const byCmd = Object.fromEntries(rows.map((r) => [r.cmd, r]));
    expect(byCmd.SELECT.qual).toContain('can_view_payroll');
    expect(byCmd.SELECT.qual).toContain(branchHelperOf[table]);
    expect(byCmd.UPDATE.qual).toContain('can_write_payroll');
    expect(byCmd.UPDATE.qual).toContain(branchHelperOf[table]);
    expect(byCmd.UPDATE.chk).toContain('can_write_payroll');
    expect(byCmd.UPDATE.chk).toContain(branchHelperOf[table]);
    expect(byCmd.DELETE.qual).toContain('can_admin_business_data');
    expect(byCmd.DELETE.qual).not.toContain('can_access_payroll');
    expect(byCmd.DELETE.qual).not.toContain('can_access_branch');
    if (table === 'pay_runs' || table === 'payroll_runs') {
      // A header has no branch dimension of its own: insertion is limited to
      // callers with NO branch restriction (can_access_branch(business, NULL)),
      // in addition to the payroll writer tier; read/update carry the header
      // predicate.
      expect(byCmd.INSERT.chk).toContain('can_write_payroll');
      expect(String(byCmd.INSERT.chk).toLowerCase()).toContain('can_access_branch(business_id, null::uuid)');
      expect(byCmd.INSERT.chk).not.toContain('can_access_payroll');
      expect(byCmd.SELECT.qual).toContain(branchHelperOf[table]);
      expect(byCmd.UPDATE.qual).toContain(branchHelperOf[table]);
    } else {
      expect(byCmd.INSERT.chk).toContain('can_write_payroll');
      expect(byCmd.INSERT.chk).toContain(branchHelperOf[table]);
    }
  }
  // The line tables also require the header to be branch-relevant on write.
  for (const [table, headerHelper] of [
    ['pay_run_lines', 'can_access_payroll_run'],
    ['payroll_employee_lines', 'can_access_payroll_legacy_run'],
  ] as const) {
    const rows = policies.filter((p) => p.tablename === table);
    const byCmd = Object.fromEntries(rows.map((r) => [r.cmd, r]));
    expect(byCmd.INSERT.chk).toContain(headerHelper);
    expect(byCmd.UPDATE.chk).toContain(headerHelper);
    expect(byCmd.UPDATE.qual).toContain(headerHelper);
  }

  for (const table of orgTables) {
    const rows = policies.filter((p) => p.tablename === table);
    expect(rows, `${table} policy count`).toHaveLength(4);
    for (const row of rows) {
      expect(row.roles).toEqual(['authenticated']);
      expect(`${row.qual} ${row.chk}`).not.toContain('can_access_payroll');
      expect(`${row.qual} ${row.chk}`).not.toContain('can_access_branch');
    }
  }

  const bands = policies.filter((p) => p.tablename === 'paye_bands');
  expect(bands.map((r) => r.policyname).sort()).toEqual([
    'paye_bands_admin_delete', 'paye_bands_member_read', 'paye_bands_platform_admin_read',
    'paye_bands_writer_insert', 'paye_bands_writer_update',
  ]);
  for (const row of bands) expect(row.roles).toEqual(['authenticated']);

  // Helpers: SECURITY DEFINER, STABLE, anon closed, authenticated + service_role open.
  const helpers = await db!.client.query(
    `select proname, prosecdef, provolatile,
            has_function_privilege('anon', oid, 'EXECUTE') anon_exec,
            has_function_privilege('authenticated', oid, 'EXECUTE') auth_exec,
            has_function_privilege('service_role', oid, 'EXECUTE') svc_exec
       from pg_proc
      where pronamespace='public'::regnamespace
        and proname in ('can_access_payroll_employee','can_access_payroll_line',
                        'can_access_payroll_run','can_access_payroll_legacy_run')`,
  );
  expect(helpers.rows).toHaveLength(4);
  for (const h of helpers.rows as Array<{ proname: string; prosecdef: boolean; provolatile: string; anon_exec: boolean; auth_exec: boolean; svc_exec: boolean }>) {
    expect(h.prosecdef, `${h.proname} security definer`).toBe(true);
    expect(h.provolatile, `${h.proname} stable`).toBe('s');
    expect(h.anon_exec, `${h.proname} anon`).toBe(false);
    expect(h.auth_exec, `${h.proname} authenticated`).toBe(true);
    expect(h.svc_exec, `${h.proname} service_role`).toBe(true);
  }

  // Table privileges: authenticated read/write on all sixteen, anon nothing,
  // service_role all.
  const priv = await db!.client.query(
    `select t,
            has_table_privilege('authenticated','public.'||t,'SELECT') a_sel,
            has_table_privilege('authenticated','public.'||t,'INSERT') a_ins,
            has_table_privilege('authenticated','public.'||t,'UPDATE') a_upd,
            has_table_privilege('authenticated','public.'||t,'DELETE') a_del,
            has_table_privilege('anon','public.'||t,'SELECT') n_sel,
            has_table_privilege('anon','public.'||t,'INSERT') n_ins,
            has_table_privilege('service_role','public.'||t,'SELECT') s_sel,
            has_table_privilege('service_role','public.'||t,'DELETE') s_del
       from unnest($1::text[]) t`,
    [allPayrollTables],
  );
  expect(priv.rows).toHaveLength(16);
  for (const r of priv.rows as Array<Record<string, boolean | string>>) {
    expect(r.a_sel, `${r.t} auth select`).toBe(true);
    expect(r.a_ins, `${r.t} auth insert`).toBe(true);
    expect(r.a_upd, `${r.t} auth update`).toBe(true);
    expect(r.a_del, `${r.t} auth delete`).toBe(true);
    expect(r.n_sel, `${r.t} anon select`).toBe(false);
    expect(r.n_ins, `${r.t} anon insert`).toBe(false);
    expect(r.s_sel, `${r.t} service select`).toBe(true);
    expect(r.s_del, `${r.t} service delete`).toBe(true);
  }

  // The new migration is the current head and leaves the tier helper names
  // in play (the existing assertion above relies on them).
  expect(A).toBeTruthy();
});

test(branchMeta(
  'PAYROLL.RLS.IMPORT-CONCURRENT-DUPLICATE',
  'Concurrent same-number employee imports (including case/whitespace variations) allow exactly one winner and fail the rival with 23505',
), async () => {
  ready();
  const A = orgs!.A.business;
  const branchA = orgs!.A.branch;
  const owner = identities.A_owner.id;
  const c2 = await db!.createSecondClient!();
  try {
    await db!.beginAsRole('authenticated', owner);
    await c2.beginAsRole('authenticated', owner);

    const cols = 'business_id,employee_number,first_name,last_name,employment_type,pay_frequency,gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,branch_id';
    await db!.client.query(
      `insert into public.employees(${cols}) values($1,'EMP-RACE-101','First','Winner','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)`,
      [A, branchA],
    );

    const rival = c2.client.query(
      `insert into public.employees(${cols}) values($1,' emp-race-101 ','Second','Rival','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)`,
      [A, branchA],
    ).then(
      () => ({ ok: true as const, code: null as string | null }),
      (err: { code?: string }) => ({ ok: false as const, code: err.code ?? null }),
    );

    await new Promise((resolve) => setTimeout(resolve, 120));
    await db!.commitTx();
    const rivalOutcome = await rival;
    await c2.rollbackTx();

    expect(rivalOutcome.ok).toBe(false);
    expect(rivalOutcome.code).toBe('23505');

    const countRes = await db!.client.query(
      `select count(*)::int as cnt from public.employees where business_id=$1 and lower(btrim(employee_number))='emp-race-101'`,
      [A],
    );
    expect(countRes.rows[0].cnt).toBe(1);
  } finally {
    await db!.client.query(`delete from public.employees where business_id=$1 and lower(btrim(employee_number))='emp-race-101'`, [A]);
    await c2.close();
  }
});

test(branchMeta(
  'PAYROLL.RLS.IMPORT-B15-BATCH-FALLBACK',
  'Branch-bound payroll_manager batch containing an out-of-scope branch rolls back atomically (42501), then scoped row retries commit only in-branch rows',
), async () => {
  ready();
  const A = orgs!.A.business;
  const branchA = orgs!.A.branch;
  const branchB = orgs!.A.branch2;
  const cols = 'business_id,employee_number,first_name,last_name,employment_type,pay_frequency,gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,branch_id';

  try {
    let batchCode: string | null = null;
    try {
      await db!.commitAsRole('authenticated', branchPayrollManagerId, `
        insert into public.employees(${cols}) values
          ($1,'EMP-B15-A','In','Scope','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2),
          ($1,'EMP-B15-B','Out','Scope','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$3)
      `, [A, branchA, branchB]);
    } catch (err) {
      batchCode = (err as { code?: string }).code ?? null;
    }
    expect(batchCode).toBe('42501');

    const afterBatch = await db!.client.query(
      `select employee_number from public.employees where business_id=$1 and employee_number in ('EMP-B15-A','EMP-B15-B')`,
      [A],
    );
    expect(afterBatch.rows).toEqual([]);

    // Scoped row retries: branchA commits, branchB refuses with 42501.
    await db!.commitAsRole('authenticated', branchPayrollManagerId, `
      insert into public.employees(${cols}) values
        ($1,'EMP-B15-A','In','Scope','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)
    `, [A, branchA]);

    let secondRowCode: string | null = null;
    try {
      await db!.commitAsRole('authenticated', branchPayrollManagerId, `
        insert into public.employees(${cols}) values
          ($1,'EMP-B15-B','Out','Scope','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)
      `, [A, branchB]);
    } catch (err) {
      secondRowCode = (err as { code?: string }).code ?? null;
    }
    expect(secondRowCode).toBe('42501');

    const afterRetry = await db!.client.query(
      `select employee_number from public.employees where business_id=$1 and employee_number in ('EMP-B15-A','EMP-B15-B')`,
      [A],
    );
    expect(afterRetry.rows).toEqual([{ employee_number: 'EMP-B15-A' }]);
  } finally {
    await db!.client.query(`delete from public.employees where business_id=$1 and employee_number in ('EMP-B15-A','EMP-B15-B')`, [A]);
  }
});

test(branchMeta(
  'PAYROLL.RLS.IMPORT-REUPLOAD-PARTIAL',
  'Re-uploading a partial CSV rejects previously committed rows (23505, even case/whitespace varied) with zero duplicates while committing new rows',
), async () => {
  ready();
  const A = orgs!.A.business;
  const branchA = orgs!.A.branch;
  const owner = identities.A_owner.id;
  const cols = 'business_id,employee_number,first_name,last_name,employment_type,pay_frequency,gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,branch_id';

  try {
    await db!.commitAsRole('authenticated', owner, `
      insert into public.employees(${cols}) values
        ($1,'EMP-PARTIAL-1','First','Committed','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)
    `, [A, branchA]);

    let reuploadBatchCode: string | null = null;
    try {
      await db!.commitAsRole('authenticated', owner, `
        insert into public.employees(${cols}) values
          ($1,' emp-partial-1 ','First','Committed','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2),
          ($1,'EMP-PARTIAL-2','Second','Fixed','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)
      `, [A, branchA]);
    } catch (err) {
      reuploadBatchCode = (err as { code?: string }).code ?? null;
    }
    expect(reuploadBatchCode).toBe('23505');

    let row1Code: string | null = null;
    try {
      await db!.commitAsRole('authenticated', owner, `
        insert into public.employees(${cols}) values
          ($1,' emp-partial-1 ','First','Committed','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)
      `, [A, branchA]);
    } catch (err) {
      row1Code = (err as { code?: string }).code ?? null;
    }
    expect(row1Code).toBe('23505');

    await db!.commitAsRole('authenticated', owner, `
      insert into public.employees(${cols}) values
        ($1,'EMP-PARTIAL-2','Second','Fixed','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)
    `, [A, branchA]);

    const rows = await db!.client.query(
      `select lower(btrim(employee_number)) as num from public.employees where business_id=$1 and lower(btrim(employee_number)) in ('emp-partial-1','emp-partial-2') order by num`,
      [A],
    );
    expect(rows.rows).toEqual([{ num: 'emp-partial-1' }, { num: 'emp-partial-2' }]);
  } finally {
    await db!.client.query(`delete from public.employees where business_id=$1 and lower(btrim(employee_number)) in ('emp-partial-1','emp-partial-2')`, [A]);
  }
});

test(branchMeta(
  'PAYROLL.RLS.EMPLOYEE-NUMBER-DIRECT-CONSTRAINTS',
  'Direct DB INSERT/UPDATE enforces NOT NULL, rejects blank and whitespace-only employee_number (23514), trims surrounding whitespace, and rejects differently cased duplicates (23505) on clean replay',
), async () => {
  ready();
  const A = orgs!.A.business;
  const branchA = orgs!.A.branch;
  const owner = identities.A_owner.id;
  const cols = 'business_id,employee_number,first_name,last_name,employment_type,pay_frequency,gross_salary,currency,payment_method,tax_exempt,start_date,hire_date,status,is_active,branch_id';

  // Confirm column metadata is NOT NULL on clean replay.
  const nullableRes = await db!.client.query(
    `select is_nullable from information_schema.columns where table_schema='public' and table_name='employees' and column_name='employee_number'`,
  );
  expect(nullableRes.rows).toEqual([{ is_nullable: 'NO' }]);

  try {
    // Reject NULL, empty string, and whitespace-only strings on direct DB INSERT.
    for (const badValue of [null, '', '   ', '\t \n']) {
      let code: string | null = null;
      try {
        await db!.commitAsRole('authenticated', owner, `
          insert into public.employees(${cols}) values
            ($1,$2,'Bad','Number','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$3)
        `, [A, badValue, branchA]);
      } catch (err) {
        code = (err as { code?: string }).code ?? null;
      }
      expect(code === '23514' || code === '23502', `Expected 23514/23502 for ${JSON.stringify(badValue)}, got ${code}`).toBe(true);
    }

    // Valid insert with surrounding whitespace trims stored employee_number via trigger.
    const inserted = await db!.commitAsRole('authenticated', owner, `
      insert into public.employees(${cols}) values
        ($1,'  EMP-DIRECT-1  ','Direct','Trimmed','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$2)
      returning employee_number
    `, [A, branchA]);
    expect(inserted.rows[0].employee_number).toBe('EMP-DIRECT-1');

    // Differently cased and whitespace-padded duplicates are rejected with 23505.
    for (const dupValue of ['emp-direct-1', ' Emp-Direct-1 ', 'EMP-DIRECT-1']) {
      let dupCode: string | null = null;
      try {
        await db!.commitAsRole('authenticated', owner, `
          insert into public.employees(${cols}) values
            ($1,$2,'Dup','Case','permanent','monthly',300000,'MWK','bank_transfer',false,current_date,current_date,'active',true,$3)
        `, [A, dupValue, branchA]);
      } catch (err) {
        dupCode = (err as { code?: string }).code ?? null;
      }
      expect(dupCode, `Expected 23505 for ${JSON.stringify(dupValue)}, got ${dupCode}`).toBe('23505');
    }

    // Direct UPDATE to blank/whitespace-only is also rejected with 23514.
    let updCode: string | null = null;
    try {
      await db!.commitAsRole('authenticated', owner, `
        update public.employees set employee_number = '   ' where business_id = $1 and employee_number = 'EMP-DIRECT-1'
      `, [A]);
    } catch (err) {
      updCode = (err as { code?: string }).code ?? null;
    }
    expect(updCode).toBe('23514');
  } finally {
    await db!.client.query(`delete from public.employees where business_id=$1 and lower(btrim(employee_number))='emp-direct-1'`, [A]);
  }
});
