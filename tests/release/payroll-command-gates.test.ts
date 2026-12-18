/**
 * B-15 — role gates for the six payroll and leave command RPCs
 * (20270228000001_employee_branch_command_gates.sql).
 *
 * Proves the matrix behaviourally on the full migration replay:
 *
 *   calculate_pay_run / accrue_leave      owner, admin, accountant, unbranched payroll_manager
 *   post_pay_run / reverse_pay_run        owner, admin, accountant only
 *   submit_leave_request / approve_leave_request
 *                                         owner, admin, accountant, or payroll_manager inside branch scope
 *
 * Refusals are SQLSTATE P0001 raised before any target row is read or written:
 * a forbidden caller and a missing id answer identically for the three
 * id-only commands, and a refused command commits nothing.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { hydrateLocalPlatformExtensionStubs } from './legacy-database-runner.mjs';
import { createDatabaseFixture } from './database.mjs';
import { evidenceSuite } from './evidence';
import { operatorMessage } from '../../src/dal/errors/RepositoryError';

const test = evidenceSuite('payroll-command-gates');
const SOURCE = [
  'supabase/migrations/20270307000000_command_gate_operator_refusals.sql',
  'supabase/migrations/20270228000001_employee_branch_command_gates.sql',
  'supabase/migrations/20270228000000_employee_branch_isolation_rls.sql',
].join('; ');
const LAYER = 'isolated PostgreSQL 17 full migration replay; synthetic business with two branches and role-distinct memberships; authenticated role/JWT simulation';
const meta = (id: string, expected: string) => ({
  id, expected, source: SOURCE, remediation: 'B-15', layer: LAYER,
  productionVerificationRequired: true,
});

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let businessId: string;
let branchA: string;
let branchB: string;
let ownerId: string;
let adminId: string;
let accountantId: string;
let unbranchedPmId: string;
let pmAId: string;
let pmBId: string;
let supervisorId: string;
let viewerId: string;
let cashierId: string;
let empA: string;
let empB: string;
let leaveTypeId: string;
let postedRunId = '';
const MISSING = '00000000-0000-4000-8000-000000000000';

const q = (sql: string, values: unknown[] = []): Promise<{ rows: Record<string, unknown>[] }> =>
  db.client.query(sql, values);

async function failure(run: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await run();
    return { code: '', message: '' };
  } catch (error) {
    return { code: (error as { code?: string }).code ?? 'error', message: (error as Error).message ?? '' };
  }
}

function assertOperatorRefusal(refused: { code: string; message: string }, message: string) {
  expect(refused).toEqual({ code: 'P0001', message });
  expect(operatorMessage(Object.assign(new Error(refused.message), { code: refused.code })))
    .toEqual({ kind: 'refusal', message });
}

const call = (uid: string, sql: string, values: readonly unknown[] = []) =>
  db.asRole('authenticated', uid, sql, [...values]);

const calculate = (uid: string, start: string, end: string, commit = false) => {
  const sql = `select public.calculate_pay_run($1,$2::date,$3::date,$3::date) result`;
  return commit
    ? db.commitAsRole('authenticated', uid, sql, [businessId, start, end])
    : call(uid, sql, [businessId, start, end]);
};

beforeAll(async () => {
  hydrateLocalPlatformExtensionStubs();
  db = await createDatabaseFixture();

  businessId = (await q(`insert into public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered)
     values ('B-15 Command Gates','MWK','mw','1','1','1','01-01','Africa/Blantyre',true)
     returning id`)).rows[0].id as string;

  const user = async (email: string) => (await q(
    `insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id`, [email],
  )).rows[0].id as string;
  ownerId = await user('owner@gates.invalid');
  adminId = await user('admin@gates.invalid');
  accountantId = await user('accountant@gates.invalid');
  unbranchedPmId = await user('pm-unbranched@gates.invalid');
  pmAId = await user('pm-a@gates.invalid');
  pmBId = await user('pm-b@gates.invalid');
  supervisorId = await user('supervisor@gates.invalid');
  viewerId = await user('viewer@gates.invalid');
  cashierId = await user('cashier@gates.invalid');

  branchA = (await q(`insert into public.branches (business_id, name, code, is_active)
    values ($1,'Lilongwe HQ','LGW',true) returning id`, [businessId])).rows[0].id as string;
  branchB = (await q(`insert into public.branches (business_id, name, code, is_active)
    values ($1,'Blantyre Branch','BT',true) returning id`, [businessId])).rows[0].id as string;

  await q(`insert into public.business_users (business_id, user_id, role, branch_id, is_active) values
    ($1,$2,'owner',null,true),
    ($1,$3,'admin',null,true),
    ($1,$4,'accountant',null,true),
    ($1,$5,'payroll_manager',null,true),
    ($1,$6,'payroll_manager',$10,true),
    ($1,$7,'payroll_manager',$11,true),
    ($1,$8,'supervisor',null,true),
    ($1,$9,'viewer',null,true),
    ($1,$12,'cashier',$10,true)`,
    [businessId, ownerId, adminId, accountantId, unbranchedPmId, pmAId, pmBId,
      supervisorId, viewerId, branchA, branchB, cashierId]);

  const employee = async (number: string, branch: string, salary: number) => {
    const id = (await q(`insert into public.employees
         (business_id, employee_number, first_name, last_name, employment_type, pay_frequency,
          gross_salary, currency, payment_method, tax_exempt, start_date, hire_date,
          status, is_active, branch_id)
       values ($1,$2,'Gate','Emp','permanent','monthly',$3,'MWK','bank_transfer',false,
               '2025-01-01','2025-01-01','active',true,$4)
       returning id`, [businessId, number, salary, branch])).rows[0].id as string;
    await q(`insert into public.employee_contracts
               (business_id, employee_id, effective_from, pay_frequency, gross_salary, currency, contract_type)
             values ($1,$2,'2025-01-01','monthly',$3,'MWK','permanent')`, [businessId, id, salary]);
    return id;
  };
  empA = await employee('GATE-A', branchA, 600000);
  empB = await employee('GATE-B', branchB, 400000);

  await q(`select public.seed_new_business(jsonb_build_object(
             'business_id', $1::text, 'coa_template', 'mw', 'base_currency', 'MWK'))`, [businessId]);
  // A March–June 2026 pay date falls in fiscal year 2025; the business trigger
  // seeds only the current fiscal year.
  await q(`insert into public.tax_bands
             (business_id, fiscal_year, band_number, lower_bound, upper_bound, rate, currency)
           values ($1,2025,1,0,170000,0,'MWK'), ($1,2025,2,170000,1570000,0.30,'MWK')
           on conflict do nothing`, [businessId]);

  leaveTypeId = (await q(
    `select id from public.leave_types where business_id=$1 and code='ANNUAL'`, [businessId],
  )).rows[0].id as string;
  await q(`insert into public.leave_balances
             (business_id, employee_id, leave_type_id, year, entitled_days, used_days, carried_forward)
           values ($1,$2,$3,2027,21,0,0), ($1,$4,$3,2027,21,0,0)`,
    [businessId, empA, leaveTypeId, empB]);
});

afterAll(async () => { await db?.cleanup?.(); });

test(meta(
  'PAYROLL.GATES.CALCULATE-ROLES',
  'calculate_pay_run succeeds for owner, admin, accountant and an unbranched payroll_manager; a branch-bound payroll_manager, supervisor, viewer and cashier are refused P0001 and create no run',
), async () => {
  for (const [uid, label] of [[ownerId, 'owner'], [adminId, 'admin'], [accountantId, 'accountant']] as const) {
    const result = await calculate(uid, '2026-03-01', '2026-03-31', true);
    const payload = result.rows[0].result as { payRunId?: string; employeeCount?: number };
    expect(payload.payRunId, `${label} calculates`).toBeTruthy();
    expect(payload.employeeCount, `${label} sees both employees`).toBe(2);
  }
  const unbranched = await calculate(unbranchedPmId, '2026-04-01', '2026-04-30', true);
  expect((unbranched.rows[0].result as { payRunId?: string }).payRunId, 'unbranched payroll_manager calculates').toBeTruthy();

  for (const [uid, label] of [
    [pmAId, 'branch-bound payroll_manager'],
    [pmBId, 'other-branch payroll_manager'],
    [supervisorId, 'supervisor'],
    [viewerId, 'viewer'],
    [cashierId, 'cashier'],
  ] as const) {
    const refused = await failure(() => calculate(uid, '2026-05-01', '2026-05-31', true));
    expect(refused.code, `${label} refused`).toBe('P0001');
    assertOperatorRefusal(refused, 'You do not have permission to calculate payroll for this business.');
  }
  const runs = await q(`select count(*)::int n from public.pay_runs where business_id=$1
                           and period_start='2026-05-01' and period_end='2026-05-31'`, [businessId]);
  expect(runs.rows[0].n, 'refused calculations wrote nothing').toBe(0);
});

test(meta(
  'PAYROLL.GATES.ACCRUE-ROLES',
  'accrue_leave succeeds for owner, admin, accountant and an unbranched payroll_manager; a branch-bound payroll_manager, supervisor and viewer are refused P0001 and change no balance',
), async () => {
  for (const [uid, label] of [
    [ownerId, 'owner'], [adminId, 'admin'], [accountantId, 'accountant'], [unbranchedPmId, 'unbranched payroll_manager'],
  ] as const) {
    const result = await call(uid, `select public.accrue_leave($1,2027,2) result`, [businessId]);
    const payload = result.rows[0].result as { employeesProcessed?: number };
    expect(payload.employeesProcessed, `${label} accrues`).toBe(2);
  }
  const balances = () => q(`select employee_id, entitled_days, used_days, last_accrued_month
                               from public.leave_balances where business_id=$1 and year=2027
                              order by employee_id`, [businessId]);
  const before = (await balances()).rows;
  for (const [uid, label] of [
    [pmAId, 'branch-A payroll_manager'], [pmBId, 'branch-B payroll_manager'],
    [supervisorId, 'supervisor'], [viewerId, 'viewer'],
  ] as const) {
    const refused = await failure(() => call(uid, `select public.accrue_leave($1,2027,2) result`, [businessId]));
    expect(refused.code, `${label} refused`).toBe('P0001');
    assertOperatorRefusal(refused, 'You do not have permission to accrue leave for this business.');
  }
  expect((await balances()).rows, 'refusals and rolled-back accruals left the balances untouched').toEqual(before);
});

test(meta(
  'PAYROLL.GATES.POST-REVERSE-ROLES',
  'post_pay_run and reverse_pay_run admit only owner, admin and accountant: an already-posted run returns idempotently for those roles, owner can reverse it, and an unbranched or branch-bound payroll_manager, supervisor, viewer and cashier are refused P0001 without changing the run',
), async () => {
  // Build one posted run as owner in a period of its own.
  const calc = await calculate(ownerId, '2026-08-01', '2026-08-31', true);
  const runId = (calc.rows[0].result as { payRunId: string }).payRunId;
  await db.commitAsRole('authenticated', ownerId,
    `update public.pay_runs set status='approved', approved_at=now() where business_id=$1 and id=$2`,
    [businessId, runId]);
  const posted = await db.commitAsRole('authenticated', ownerId,
    `select public.post_pay_run($1) result`, [runId]);
  expect((posted.rows[0].result as { status?: string }).status).toBe('posted');
  postedRunId = runId;

  // Authorized roles pass the gate: posting an already-posted run is idempotent.
  for (const [uid, label] of [[ownerId, 'owner'], [adminId, 'admin'], [accountantId, 'accountant']] as const) {
    const again = await call(uid, `select public.post_pay_run($1) result`, [runId]);
    expect((again.rows[0].result as { journalEntryId?: string }).journalEntryId, `${label} posts`).toBeTruthy();
  }

  const snapshot = (await q(`select status::text status, journal_entry_id, reversal_journal_entry_id
                               from public.pay_runs where id=$1`, [runId])).rows[0];
  for (const [uid, label] of [
    [unbranchedPmId, 'unbranched payroll_manager'], [pmAId, 'branch-A payroll_manager'],
    [pmBId, 'branch-B payroll_manager'], [supervisorId, 'supervisor'],
    [viewerId, 'viewer'], [cashierId, 'cashier'],
  ] as const) {
    const postRefused = await failure(() => call(uid, `select public.post_pay_run($1) result`, [runId]));
    expect(postRefused.code, `${label} cannot post`).toBe('P0001');
    assertOperatorRefusal(postRefused, 'You do not have permission to post payroll for this business.');
    const reverseRefused = await failure(() => call(uid, `select public.reverse_pay_run($1) result`, [runId]));
    expect(reverseRefused.code, `${label} cannot reverse`).toBe('P0001');
    assertOperatorRefusal(reverseRefused, 'You do not have permission to reverse payroll for this business.');
  }
  expect((await q(`select status::text status, journal_entry_id, reversal_journal_entry_id
                     from public.pay_runs where id=$1`, [runId])).rows[0],
    'refused commands did not touch the run').toEqual(snapshot);

  // Owner reverses; the linked journal reverses with it.
  const reversed = await db.commitAsRole('authenticated', ownerId,
    `select public.reverse_pay_run($1) result`, [runId]);
  expect((reversed.rows[0].result as { status?: string }).status).toBe('reversed');
  // A second reversal by the same authorized caller reaches the body's own
  // state refusal (55000), not the role gate.
  const second = await failure(() => call(ownerId, `select public.reverse_pay_run($1) result`, [runId]));
  expect(second.code).toBe('55000');
});

test(meta(
  'PAYROLL.GATES.LEAVE-ROLES',
  'submit_leave_request and approve_leave_request admit owner, admin, accountant and a payroll_manager only for employees in their branch; out-of-branch, unbranched-scope failures and non-payroll roles are refused P0001 and change no leave row or balance',
), async () => {
  const submit = (uid: string, employeeId: string, start: string, end: string) =>
    call(uid, `select public.submit_leave_request($1,$2,$3,$4::date,$5::date,2,'gate') result`,
      [businessId, employeeId, leaveTypeId, start, end]);

  // Allowed submissions (rolled back): owner for either, branch-A manager for A,
  // branch-B manager for B, unbranched manager for either.
  for (const [uid, employeeId, label] of [
    [ownerId, empA, 'owner/empA'], [accountantId, empB, 'accountant/empB'],
    [pmAId, empA, 'pmA/empA'], [pmBId, empB, 'pmB/empB'],
    [unbranchedPmId, empB, 'unbranched/empB'],
  ] as const) {
    const ok = await submit(uid, employeeId, '2027-03-01', '2027-03-02');
    expect((ok.rows[0].result as { status?: string }).status, `${label} submits`).toBe('pending');
  }
  // Refused submissions, committed attempts that must not persist.
  for (const [uid, employeeId, label] of [
    [pmAId, empB, 'pmA/empB'], [pmBId, empA, 'pmB/empA'],
    [supervisorId, empA, 'supervisor/empA'], [viewerId, empA, 'viewer/empA'],
  ] as const) {
    const refused = await failure(() => db.commitAsRole('authenticated', uid,
      `select public.submit_leave_request($1,$2,$3,'2027-03-01'::date,'2027-03-02'::date,2,'gate') result`,
      [businessId, employeeId, leaveTypeId]));
    expect(refused.code, `${label} refused`).toBe('P0001');
    assertOperatorRefusal(refused, 'Permission denied.');
  }
  // For a bound manager an unknown employee is refused the same way P0001.
  const unknown = await failure(() => submit(pmAId, MISSING, '2027-03-01', '2027-03-02'));
  expect(unknown.code, 'pmA/unknown employee refused').toBe('P0001');
  expect((await q(`select count(*)::int n from public.leave_requests
                     where business_id=$1 and reason='gate'`, [businessId])).rows[0].n,
    'refused submissions wrote nothing').toBe(0);

  // Pending decisions.
  const pending = async (employeeId: string) => (await q(
    `insert into public.leave_requests
       (business_id, employee_id, leave_type_id, start_date, end_date, total_days, reason, status)
     values ($1,$2,$3,'2027-04-05','2027-04-06',2,'decision','pending') returning id`,
    [businessId, employeeId, leaveTypeId])).rows[0].id as string;
  const reqA = await pending(empA);
  const reqB = await pending(empB);
  const balancesBefore = (await q(`select sum(used_days)::numeric total from public.leave_balances
                                     where business_id=$1 and year=2027`, [businessId])).rows[0];

  for (const [uid, requestId, label] of [
    [pmAId, reqB, 'pmA on branch-B request'],
    [pmBId, reqA, 'pmB on branch-A request'],
    [supervisorId, reqA, 'supervisor on request'],
    [viewerId, reqB, 'viewer on request'],
    [cashierId, reqB, 'cashier on request'],
  ] as const) {
    const refused = await failure(() => db.commitAsRole('authenticated', uid,
      `select public.approve_leave_request($1,true) result`, [requestId]));
    expect(refused.code, `${label} refused`).toBe('P0001');
    assertOperatorRefusal(refused, 'Permission denied.');
  }
  const missingApproval = await failure(() => call(pmAId, `select public.approve_leave_request($1,true) result`, [MISSING]));
  const forbiddenApproval = await failure(() => call(pmAId, `select public.approve_leave_request($1,true) result`, [reqB]));
  expect(forbiddenApproval).toEqual(missingApproval);
  expect((await q(`select count(*)::int n from public.leave_requests
                     where business_id=$1 and status <> 'pending'`, [businessId])).rows[0].n,
    'refused approvals changed no request').toBe(0);
  expect((await q(`select sum(used_days)::numeric total from public.leave_balances
                     where business_id=$1 and year=2027`, [businessId])).rows[0],
    'refused approvals changed no balance').toEqual(balancesBefore);

  // In-scope manager approves their branch's request; it commits.
  const approved = await db.commitAsRole('authenticated', pmAId,
    `select public.approve_leave_request($1,true) result`, [reqA]);
  expect((approved.rows[0].result as { status?: string }).status).toBe('approved');
  // Out-of-scope manager cannot approve the other branch's request afterwards.
  const stillRefused = await failure(() => db.commitAsRole('authenticated', pmAId,
    `select public.approve_leave_request($1,false) result`, [reqB]));
  expect(stillRefused.code).toBe('P0001');
  expect((await q(`select status::text status from public.leave_requests where id=$1`, [reqB])).rows[0].status)
    .toBe('pending');
  // An unbranched payroll_manager has org-wide branch scope (DEC-03), so it can
  // approve a request in any branch — the branch predicate passes for it.
  const unbranched = await db.commitAsRole('authenticated', unbranchedPmId,
    `select public.approve_leave_request($1,false) result`, [reqB]);
  expect((unbranched.rows[0].result as { status?: string }).status).toBe('rejected');
});

test(meta(
  'PAYROLL.GATES.NOT-FOUND-NO-ORACLE',
  'For the three id-only commands the authority gate joins the target row before it is read, so an unknown id answers P0001 for every role (owner included) and a forbidden caller sees byte-identical P0001 for an existing and a missing id — no P0002 enumeration oracle exists',
), async () => {
  const sqlOf = (fn: string) =>
    `select public.${fn}($1${fn === 'approve_leave_request' ? ',$2::boolean' : ''}) result`;
  for (const [fn, args] of [
    ['post_pay_run', [MISSING]],
    ['reverse_pay_run', [MISSING]],
    ['approve_leave_request', [MISSING, 'true']],
  ] as const) {
    for (const [uid, label] of [
      [ownerId, 'owner'], [adminId, 'admin'], [accountantId, 'accountant'],
      [unbranchedPmId, 'unbranched payroll_manager'], [pmAId, 'branch-A payroll_manager'],
      [supervisorId, 'supervisor'], [viewerId, 'viewer'],
    ] as const) {
      const missing = await failure(() => call(uid, sqlOf(fn), args));
      expect(missing.code, `${label} ${fn} on an unknown id`).toBe('P0001');
    }
  }
  // Existing target vs missing target: the forbidden caller sees the same refusal.
  for (const [fn, existingArgs, missingArgs] of [
    ['post_pay_run', [postedRunId], [MISSING]],
    ['reverse_pay_run', [postedRunId], [MISSING]],
  ] as const) {
    const existing = await failure(() => call(pmAId, sqlOf(fn), existingArgs));
    const missing = await failure(() => call(pmAId, sqlOf(fn), missingArgs));
    expect(existing, `${fn} existing vs missing for a forbidden caller`).toEqual(missing);
  }
  // And an authorized caller never sees P0002 for an unknown id either: the
  // gate is closed before the lock, so the answer is the same P0001.
  const authorizedMissing = await failure(() => call(ownerId, sqlOf('post_pay_run'), [MISSING]));
  expect(authorizedMissing.code).toBe('P0001');
});

test(meta(
  'PAYROLL.GATES.PRIVILEGES-AND-TIER',
  'The six commands stay closed to anon/PUBLIC and open to authenticated and service_role; can_write_business_data itself is unchanged and still excludes payroll_manager',
), async () => {
  const priv = await q(`select p.proname,
      has_function_privilege('anon', p.oid, 'EXECUTE') anon_exec,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') auth_exec,
      has_function_privilege('service_role', p.oid, 'EXECUTE') svc_exec,
      exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
               where a.grantee = 0 and a.privilege_type = 'EXECUTE') public_exec
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('calculate_pay_run','post_pay_run','reverse_pay_run',
                       'submit_leave_request','approve_leave_request','accrue_leave')
   order by p.proname`);
  expect(priv.rows).toHaveLength(6);
  for (const row of priv.rows) {
    expect(row.anon_exec, `${row.proname} anon`).toBe(false);
    expect(row.public_exec, `${row.proname} PUBLIC`).toBe(false);
    expect(row.auth_exec, `${row.proname} authenticated`).toBe(true);
    expect(row.svc_exec, `${row.proname} service_role`).toBe(true);
  }

  const tier = (await q(`select pg_get_functiondef('public.can_write_business_data(uuid)'::regprocedure) d`)).rows[0].d as string;
  expect(tier).not.toContain("'payroll_manager'");
  for (const role of ['owner', 'admin', 'accountant']) expect(tier).toContain(`'${role}'`);
});
