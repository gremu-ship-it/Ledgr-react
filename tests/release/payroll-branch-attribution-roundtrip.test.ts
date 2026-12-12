/**
 * CORE-010, end to end: an employee created the way the page now creates one
 * — with a branch, through the same columns the repository writes — can be
 * calculated and posted, and its payroll journal carries that branch.
 *
 * This is the assertion the production defect failed twice over:
 *   1. the create path wrote `branch_id = NULL`, and `calculate_pay_run`
 *      refused it with 23502; and
 *   2. `post_pay_run` derived the journal header with MIN() over a uuid column,
 *      which PostgreSQL has no aggregate for, so posting raised 42883 for every
 *      run regardless of attribution. 20270217000000 replaces that expression.
 *
 * Nothing here asserts on the browser; the page test covers that, and this
 * covers the ledger consequence. Synthetic rows only, full local migration
 * replay, never production equivalence.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import { hydrateLocalPlatformExtensionStubs } from './legacy-database-runner.mjs';
import { createDatabaseFixture } from './database.mjs';
import { evidenceSuite } from './evidence';

const test = evidenceSuite('payroll-branch-attribution-roundtrip');
const SOURCE = [
  'supabase/migrations/20270106000000_payroll_branch_attribution.sql',
  'supabase/migrations/20270217000000_fix_post_pay_run_min_uuid.sql',
  'src/lib/repositories/payroll.repository.ts',
].join('; ');
const LAYER = 'isolated PostgreSQL 17 full migration replay; synthetic one-branch business; authenticated role/JWT simulation; committed synthetic run for calculate→approve→post';

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let businessId: string;
let ownerId: string;
let branchId: string;
let departmentId: string;
let employeeNumber: string;
let runId: string | undefined;

const meta = (id: string, expected: string) => ({
  id, expected, source: SOURCE, remediation: 'CORE-010', layer: LAYER,
  productionVerificationRequired: true,
});
const q = (sql: string, values: unknown[] = []) => db.client.query(sql, values);

beforeAll(async () => {
  hydrateLocalPlatformExtensionStubs();
  db = await createDatabaseFixture();
  employeeNumber = `EMP-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

  businessId = (await q(`insert into public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered)
     values ('CORE-010 Round Trip','MWK','mw','1','1','1','01-01','Africa/Blantyre',true)
     returning id`)).rows[0].id;

  ownerId = (await q(`insert into auth.users (id, email)
    values (gen_random_uuid(), 'owner@core010.invalid') returning id`)).rows[0].id;
  await q(`insert into public.business_users (business_id, user_id, role, is_active)
           values ($1,$2,'owner',true)`, [businessId, ownerId]);

  branchId = (await q(`insert into public.branches (business_id, name, code, is_active)
    values ($1,'Head Office','HO',true) returning id`, [businessId])).rows[0].id;
  departmentId = (await q(`insert into public.departments (business_id, name, is_active)
    values ($1,'Finance',true) returning id`, [businessId])).rows[0].id;

  // The chart of accounts (and the payroll GL links) comes from the same RPC the
  // app calls when it creates a business; there is no trigger that does it.
  await q(`select public.seed_new_business(jsonb_build_object(
             'business_id', $1::text, 'coa_template', 'mw', 'base_currency', 'MWK'))`, [businessId]);

  // The business trigger seeds bands for the current fiscal year only; a March
  // 2026 run is fiscal year 2025.
  await q(`insert into public.tax_bands
             (business_id, fiscal_year, band_number, lower_bound, upper_bound, rate, currency)
           values ($1,2025,1,0,170000,0,'MWK'), ($1,2025,2,170000,1570000,0.30,'MWK')
           on conflict do nothing`, [businessId]);
});

afterAll(async () => { await db?.cleanup?.(); });

test(meta('PAYROLL.ATTRIBUTION.CREATE-WRITES-DIMENSIONS',
  'A page-shaped insert persists branch_id and department_id on the employee row'), async () => {
  // The columns createEmployee now writes, in the shape the page produces.
  const inserted = await q(
    `insert into public.employees
       (business_id, employee_number, first_name, last_name, job_title,
        gross_salary, currency, hire_date, start_date, status, is_active,
        employment_type, pay_frequency, payment_method, tax_exempt,
        branch_id, department_id)
     values ($1,$2,'Page','Created','Accountant',900000,'MWK','2026-01-01','2026-01-01',
             'active',true,'permanent','monthly','bank_transfer',false,$3,$4)
     returning id, branch_id, department_id`,
    [businessId, employeeNumber, branchId, departmentId],
  );
  expect(inserted.rows[0].branch_id).toBe(branchId);
  expect(inserted.rows[0].department_id).toBe(departmentId);

  await q(`insert into public.employee_contracts
             (business_id, employee_id, effective_from, pay_frequency, gross_salary, currency, contract_type)
           select $1, id, '2026-01-01', 'monthly', 900000, 'MWK', 'permanent'
             from public.employees where business_id=$1 and employee_number=$2`,
    [businessId, employeeNumber]);

  const banks = await q(`select count(*)::int n from public.accounts
                          where business_id=$1 and is_bank_account and is_active
                            and not is_group and deleted_at is null`, [businessId]);
  expect(banks.rows[0].n).toBeGreaterThan(0);
});

test(meta('PAYROLL.ATTRIBUTION.CALCULATE-SUCCEEDS',
  'calculate_pay_run accepts the attributed employee and produces one line'), async () => {
  // commitAsRole: the run must survive for the posting step below.
  const result = await db.commitAsRole('authenticated', ownerId,
    `select public.calculate_pay_run($1,'2026-03-01'::date,'2026-03-31'::date,'2026-03-31'::date)`,
    [businessId]);
  const payload = result.rows[0].calculate_pay_run as {
    payRunId?: string; employeeCount?: number; lines?: { employee_id: string }[];
  };
  expect(payload).toBeTruthy();
  expect(payload.employeeCount).toBe(1);
  runId = payload.payRunId;
  expect(runId).toBeTruthy();

  const line = await q(
    `select e.branch_id, e.department_id
       from public.pay_run_lines l
       join public.pay_runs r on r.id = l.pay_run_id
       join public.employees e on e.id = l.employee_id
      where r.business_id=$1 and r.id=$2`, [businessId, runId]);
  // pay_run_lines carries no branch column of its own; the dimension lives on
  // the employee and post_pay_run joins it.
  expect(line.rows.length).toBe(1);
  expect(line.rows[0].branch_id).toBe(branchId);
  expect(line.rows[0].department_id).toBe(departmentId);
});

test(meta('PAYROLL.ATTRIBUTION.POST-PRODUCES-ATTRIBUTED-JOURNAL',
  'post_pay_run completes (no min(uuid) 42883) and every journal line carries the branch and department'), async () => {
  if (!runId) throw new Error('calculate step did not produce a run');
  await db.commitAsRole('authenticated', ownerId,
    `update public.pay_runs set status='approved', approved_at=now() where id=$1`, [runId]);
  const posted = await db.commitAsRole('authenticated', ownerId,
    `select public.post_pay_run($1)`, [runId]);
  const journalId = (posted.rows[0].post_pay_run as { journalEntryId?: string }).journalEntryId;
  expect(journalId).toBeTruthy();

  const entry = await q(
    `select source_type, source_id, branch_id, department_id
       from public.journal_entries where id=$1`, [journalId]);
  expect(entry.rows.length).toBe(1);
  expect(entry.rows[0].source_type).toBe('payroll');
  expect(entry.rows[0].source_id).toBe(runId);
  // A single-branch run gets header dimensions.
  expect(entry.rows[0].branch_id).toBe(branchId);
  expect(entry.rows[0].department_id).toBe(departmentId);

  const lines = await q(
    `select branch_id, department_id from public.journal_lines
      where journal_entry_id=$1`, [journalId]);
  expect(lines.rows.length).toBeGreaterThan(0);
  for (const row of lines.rows) {
    expect(row.branch_id).toBe(branchId);
    expect(row.department_id).toBe(departmentId);
  }
});

/**
 * The third leg of the round trip, and the one this suite did not have.
 *
 * `reverse_pay_run` inserts its mirror journal entry the same way `post_pay_run`
 * does — and wrote `p_pay_run_id::text` into `journal_entries.source_id`, which
 * is uuid on production. No reversal had ever been run on production, so the
 * defect had no caller to fail for; the same was true of the post until a demo
 * pay run was actually posted.
 *
 * Running the reverse here, after a real post, is what makes "calculate, post
 * and reverse are covered in production's shape" a fact rather than a claim.
 */
test(meta('PAYROLL.ATTRIBUTION.REVERSE-COMPLETES',
  'reverse_pay_run completes on the same run (no source_id cast defect) and its mirror entry is attributed'), async () => {
  if (!runId) throw new Error('post step did not produce a run');

  const reversed = await db.commitAsRole('authenticated', ownerId,
    `select public.reverse_pay_run($1)`, [runId]);
  const payload = reversed.rows[0].reverse_pay_run as {
    reversalJournalEntryId?: string; status?: string;
  };
  expect(payload.status).toBe('reversed');
  expect(payload.reversalJournalEntryId).toBeTruthy();

  const mirror = await q(
    `select source_type, source_id, status::text, reversal_of, created_by, branch_id
       from public.journal_entries where id=$1`, [payload.reversalJournalEntryId]);
  expect(mirror.rows.length).toBe(1);
  expect(mirror.rows[0].source_type).toBe('payroll');
  // A uuid on production, text in this repository: the value must be the id
  // itself, not its text rendering, or the cast fails in one shape and the
  // comparison fails in the other.
  expect(mirror.rows[0].source_id).toBe(runId);
  expect(mirror.rows[0].status).toBe('posted');
  expect(mirror.rows[0].created_by).toBe(ownerId);
  expect(mirror.rows[0].branch_id).toBe(branchId);

  // The original is marked reversed, and `reversed_by` on a journal entry is
  // the ID OF THE REVERSAL ENTRY, not an actor — worth asserting exactly,
  // because reading it as an actor is the mistake this comment prevents.
  const original = await q(
    `select status::text, reversed_by from public.journal_entries
      where id = (select journal_entry_id from public.pay_runs where id=$1)`, [runId]);
  expect(original.rows[0].status).toBe('reversed');
  expect(original.rows[0].reversed_by).toBe(payload.reversalJournalEntryId);
  expect(mirror.rows[0].reversal_of).toBe(
    (await q(`select journal_entry_id from public.pay_runs where id=$1`, [runId])).rows[0].journal_entry_id);

  // The run itself is reversed and linked to the mirror, not still posted.
  const run = await q(
    `select status::text, reversal_journal_entry_id from public.pay_runs where id=$1`, [runId]);
  expect(run.rows[0].status).toBe('reversed');
  expect(run.rows[0].reversal_journal_entry_id).toBe(payload.reversalJournalEntryId);
});

test(meta('PAYROLL.STATUS.SUSPENDED-EXCLUDED',
  'A suspended employee is excluded from calculate_pay_run while an active colleague is included'), async () => {
  // calculate_pay_run selects on BOTH status and is_active:
  //   status IN ('active','terminated')
  //   AND (is_active IS TRUE OR terminated-date-in-period)
  // A suspended employee with is_active wrongly saved as true is still excluded
  // by status, but the flag is what the list, the blocker query and the pay-run
  // screen read — so the two must agree. This pins the database's half.
  const suspendedNumber = `SUSP-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const suspendedId = (await q(
    `insert into public.employees
       (business_id, employee_number, first_name, last_name, gross_salary, currency,
        hire_date, start_date, status, is_active, employment_type, pay_frequency,
        payment_method, tax_exempt, branch_id)
     values ($1,$2,'Sus','Pended',500000,'MWK','2026-05-01','2026-05-01','suspended',false,
             'permanent','monthly','cash',false,$3)
     returning id`,
    [businessId, suspendedNumber, branchId])).rows[0].id;

  const result = await db.commitAsRole('authenticated', ownerId,
    `select public.calculate_pay_run($1,'2026-06-01'::date,'2026-06-30'::date,'2026-06-30'::date)`,
    [businessId]);
  const payload = result.rows[0].calculate_pay_run as {
    payRunId?: string; employeeCount?: number; lines?: { employee_id: string }[];
  };
  expect(payload.employeeCount).toBe(1);
  const employeeIds = (payload.lines ?? []).map((line) => line.employee_id);
  expect(employeeIds).not.toContain(suspendedId);

  // And the stored flag agrees with the status, which is what the UI reads.
  const stored = await q(`select status, is_active from public.employees where id=$1`, [suspendedId]);
  expect(stored.rows[0].status).toBe('suspended');
  expect(stored.rows[0].is_active).toBe(false);
});
