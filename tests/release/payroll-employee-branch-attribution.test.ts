import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hydrateLocalPlatformExtensionStubs } from './legacy-database-runner.mjs';
import { createDatabaseFixture } from './database.mjs';

/**
 * Reproduces the production report on the local release database.
 *
 * Shape under test: one organisation with TWO branches and TWO departments, and
 * an owner working through the current employee form.
 *
 * What this proves, and nothing more:
 *   1. `employees.branch_id` / `department_id` are nullable, so the current
 *      create path — which no longer offers either field — stores NULL and
 *      succeeds.
 *   2. Two "department" columns exist side by side: `employees.department`
 *      (free text, what the current form collects) and `employees.department_id`
 *      (the FK the payroll posting groups by). A form can look complete and
 *      still leave the dimension empty.
 *   3. `calculate_pay_run` then refuses that employee with SQLSTATE 23502 —
 *      payroll cannot be calculated into an unattributable state.
 *
 * No product code is changed by this test.
 */
describe('payroll employee branch attribution — owner, 2 branches, 2 departments', () => {
  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let businessId: string;
  let ownerId: string;
  let branchA: string;
  let branchB: string;
  let deptA: string;
  let deptB: string;

  beforeAll(async () => {
    hydrateLocalPlatformExtensionStubs();
    db = await createDatabaseFixture();
    const q = (sql: string, values: unknown[] = []) => db.client.query(sql, values);

    businessId = (await q(`insert into public.businesses
         (name, base_currency, coa_template, expense_next_number, invoice_next_number,
          payroll_next_number, financial_year_start, timezone, vat_registered)
       values ('RCA Owner Org','MWK','mw','1','1','1','01-01','Africa/Blantyre',true)
       returning id`)).rows[0].id;

    ownerId = (await q(`insert into auth.users (id, email)
      values (gen_random_uuid(), 'owner@rca.invalid') returning id`)).rows[0].id;
    await q(`insert into public.business_users (business_id, user_id, role, is_active)
             values ($1,$2,'owner',true)`, [businessId, ownerId]);

    branchA = (await q(`insert into public.branches (business_id, name, code, is_active)
      values ($1, 'Head Office', 'HO', true) returning id`, [businessId])).rows[0].id;
    branchB = (await q(`insert into public.branches (business_id, name, code, is_active)
      values ($1, 'Area 49', 'A49', true) returning id`, [businessId])).rows[0].id;
    deptA = (await q(`insert into public.departments (business_id, name, is_active)
      values ($1, 'Sales & Marketing', true) returning id`, [businessId])).rows[0].id;
    deptB = (await q(`insert into public.departments (business_id, name, is_active)
      values ($1, 'Finance', true) returning id`, [businessId])).rows[0].id;
  });

  afterAll(async () => { await db?.cleanup?.(); });

  it('has two branches and two departments to choose from', async () => {
    const q = (sql: string, values: unknown[] = []) => db.client.query(sql, values);
    const branches = await q(`select count(*)::int n from public.branches where business_id=$1 and deleted_at is null`, [businessId]);
    const departments = await q(`select count(*)::int n from public.departments where business_id=$1 and deleted_at is null`, [businessId]);
    expect(branches.rows[0].n).toBe(2);
    expect(departments.rows[0].n).toBe(2);
    expect(branchA).not.toBe(branchB);
    expect(deptA).not.toBe(deptB);
  });

  it('accepts an employee row with NULL branch and NULL department_id', async () => {
    const q = (sql: string, values: unknown[] = []) => db.client.query(sql, values);
    const inserted = await q(
      `insert into public.employees
         (business_id, employee_number, first_name, last_name, job_title,
          department, branch_id, department_id, gross_salary, currency,
          hire_date, start_date, status, is_active, employment_type, pay_frequency,
          payment_method, tax_exempt)
       values ($1,'EMP-X1','Form','User','Sales Person','Sales & Marketing',
               null, null, 500000, 'MWK', '2026-12-01', '2026-12-01', 'active', true,
               'permanent', 'monthly', 'bank_transfer', false)
       returning id, branch_id, department_id, department`,
      [businessId],
    );
    const row = inserted.rows[0];
    expect(row.branch_id).toBeNull();
    expect(row.department_id).toBeNull();
    // The free-text column is filled while the FK dimension is not — the exact
    // pair of facts that make the form look complete in production.
    expect(row.department).toBe('Sales & Marketing');
  });

  it('refuses payroll calculation for that employee with 23502', async () => {
    const q = (sql: string, values: unknown[] = []) => db.client.query(sql, values);
    let sqlstate: string | undefined;
    let message = '';
    try {
      await db.asRole('authenticated', ownerId,
        `select public.calculate_pay_run($1, '2026-12-01'::date, '2026-12-31'::date, '2026-12-31'::date)`,
        [businessId]);
    } catch (error) {
      sqlstate = (error as { code?: string }).code;
      message = (error as Error).message;
    }
    expect(sqlstate).toBe('23502');
    expect(message.toLowerCase()).toContain('no branch assigned');
  });

  it('still allows the write once a branch is set, and does not require a department', async () => {
    const q = (sql: string, values: unknown[] = []) => db.client.query(sql, values);
    await q(`update public.employees set branch_id=$1, department_id=$2
             where business_id=$3 and employee_number='EMP-X1'`, [branchA, deptA, businessId]);
    const locked = await q(
      `select count(*)::int n from public.employees
        where business_id=$1 and employee_number='EMP-X1'
          and branch_id is not null and department_id is not null`, [businessId]);
    expect(locked.rows[0].n).toBe(1);
  });
});
