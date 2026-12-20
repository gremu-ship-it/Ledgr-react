import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { identities, seedFixture } from './fixtures';
import { Blocked, evidenceSuite, safeError } from './evidence';

const test = evidenceSuite('budget-rls');
const MIGRATION = 'supabase/migrations/20270321000000_budget_reader_role_scope.sql';
const LAYER = 'Disposable PostgreSQL 17 full migration replay; synthetic identities; authenticated-role RLS probes; every write probe rolls back; no live data.';
const meta = (id: string, expected: string) => ({
  id: `TARGET1C.${id}`,
  expected,
  source: MIGRATION,
  remediation: 'TARGET-1C-BUDGET-RLS',
  layer: LAYER,
});

type QueryResult = { rows: Record<string, unknown>[] };
type QueryClient = { query: (sql: string, values?: unknown[]) => Promise<QueryResult> };

const PAYROLL_MANAGER_ID = '13000000-0000-4000-8000-000000000091';
const BOARD_MEMBER_ID = '13000000-0000-4000-8000-000000000092';
const PLATFORM_ADMIN_ID = '13000000-0000-4000-8000-000000000093';
const WRITE_ROLES = [
  ['owner', identities.A_owner.id],
  ['admin', identities.A_admin.id],
  ['accountant', identities.A_accountant.id],
] as const;

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let orgs: Awaited<ReturnType<typeof seedFixture>>;
let setupError = '';
let accountA = '';
let accountB = '';
let budgetA = '';
let budgetB = '';
let emptyBudgetA = '';
let lineA = '';
let lineA2 = '';

const MONTH_FIELDS = [
  'm01_amount', 'm02_amount', 'm03_amount', 'm04_amount',
  'm05_amount', 'm06_amount', 'm07_amount', 'm08_amount',
  'm09_amount', 'm10_amount', 'm11_amount', 'm12_amount',
];
const LINE_INSERT = `
  INSERT INTO public.budget_lines
    (business_id, budget_id, account_id, branch_id, ${MONTH_FIELDS.join(', ')}, annual_total, notes)
  VALUES ($1, $2, $3, $4, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 'R13 synthetic line')
  RETURNING id`;

async function insertBudget(client: QueryClient, businessId: string, name: string, createdBy: string) {
  const result = await client.query(
    `INSERT INTO public.budgets
       (business_id, name, fiscal_year, period_start, period_end, status, is_active, notes, created_by)
     VALUES ($1, $2, '2026', '2026-01-01', '2026-12-31', 'draft', false, 'R13 synthetic fixture', $3)
     RETURNING id`,
    [businessId, name, createdBy],
  );
  return String(result.rows[0].id);
}

async function insertLine(
  client: QueryClient,
  businessId: string,
  budgetId: string,
  accountId: string,
  branchId: string,
) {
  const result = await client.query(LINE_INSERT, [businessId, budgetId, accountId, branchId]);
  return String(result.rows[0].id);
}

async function countAs(uid: string, table: 'budgets' | 'budget_lines', businessId: string) {
  const result = await db.asRole(
    'authenticated',
    uid,
    `SELECT count(*)::int AS n FROM public.${table} WHERE business_id = $1`,
    [businessId],
  );
  return Number(result.rows[0].n);
}

async function denied(run: () => Promise<unknown>, allowedCodes: string[] = ['42501']) {
  let code: string | undefined;
  try {
    await run();
  } catch (error) {
    code = (error as { code?: string }).code;
  }
  expect(allowedCodes).toContain(code);
}

beforeAll(async () => {
  try {
    db = await createDatabaseFixture();
    orgs = await seedFixture(db.client);

    await db.client.query(
      `INSERT INTO auth.users (id, email, raw_user_meta_data)
       VALUES
         ($1, 'r13-budget-payroll@example.invalid', '{"full_name":"R13 payroll fixture"}'::jsonb),
         ($2, 'r13-budget-board@example.invalid', '{"full_name":"R13 board fixture"}'::jsonb),
         ($3, 'r13-budget-platform-admin@example.invalid', '{"full_name":"R13 platform-admin fixture"}'::jsonb)`,
      [PAYROLL_MANAGER_ID, BOARD_MEMBER_ID, PLATFORM_ADMIN_ID],
    );
    await db.client.query(
      `INSERT INTO public.business_users (business_id, user_id, role, is_active, branch_id)
       VALUES
         ($1, $2, 'payroll_manager', true, NULL),
         ($1, $3, 'board_member', true, $4),
         ($1, $5, 'payroll_manager', true, NULL)`,
      [orgs.A.business, PAYROLL_MANAGER_ID, BOARD_MEMBER_ID, orgs.A.branch, PLATFORM_ADMIN_ID],
    );
    await db.client.query(
      `INSERT INTO public.user_profiles (id, full_name, is_platform_admin)
       VALUES ($1, 'R13 platform-admin fixture', true)
       ON CONFLICT (id) DO UPDATE SET is_platform_admin = true`,
      [PLATFORM_ADMIN_ID],
    );

    const findAccount = async (businessId: string) => {
      const result = await db.client.query(
        `SELECT id FROM public.accounts
         WHERE business_id = $1 AND account_type::text IN ('income', 'expense')
         ORDER BY code LIMIT 1`,
        [businessId],
      );
      if (!result.rows[0]) throw new Error('Synthetic income/expense account was not provisioned.');
      return String(result.rows[0].id);
    };
    accountA = await findAccount(orgs.A.business);
    accountB = await findAccount(orgs.B.business);

    budgetA = await insertBudget(db.client, orgs.A.business, 'R13 synthetic budget A', 'R13 setup');
    emptyBudgetA = await insertBudget(db.client, orgs.A.business, 'R13 synthetic empty budget A', 'R13 setup');
    budgetB = await insertBudget(db.client, orgs.B.business, 'R13 synthetic budget B', 'R13 setup');
    lineA = await insertLine(db.client, orgs.A.business, budgetA, accountA, orgs.A.branch);
    lineA2 = await insertLine(db.client, orgs.A.business, budgetA, accountA, orgs.A.branch2);
    await insertLine(db.client, orgs.B.business, budgetB, accountB, orgs.B.branch);
  } catch (error) {
    setupError = safeError(error);
  }
});

afterAll(async () => {
  await db?.cleanup();
});

function ready() {
  if (!db) throw new Blocked(`Disposable PostgreSQL replay unavailable: ${setupError}`);
  if (!orgs || !budgetA || !budgetB || !lineA || !lineA2) {
    throw new Blocked(`Synthetic budget fixture unavailable: ${setupError || 'setup incomplete'}`);
  }
}

test(meta(
  'PAYROLL-MANAGER.SELECT-DENIED',
  'An authenticated payroll_manager receives no budget headers or budget_lines through the table API.',
), async () => {
  ready();
  expect(await countAs(PAYROLL_MANAGER_ID, 'budgets', orgs.A.business)).toBe(0);
  expect(await countAs(PAYROLL_MANAGER_ID, 'budget_lines', orgs.A.business)).toBe(0);
});

test(meta(
  'OWNER-ADMIN-ACCOUNTANT.SELECT-RETAINED',
  'Owner, admin and accountant retain SELECT on same-business budgets and their budget_lines.',
), async () => {
  ready();
  for (const [role, uid] of WRITE_ROLES) {
    expect(await countAs(uid, 'budgets', orgs.A.business), `${role} budget headers`).toBe(2);
    expect(await countAs(uid, 'budget_lines', orgs.A.business), `${role} budget lines`).toBe(2);
  }
});

test(meta(
  'PLATFORM-ADMIN.OVERRIDE',
  'The platform-admin exception still permits budget headers and budget_lines reads even when the user also has an active payroll_manager membership.',
), async () => {
  ready();
  expect(await countAs(PLATFORM_ADMIN_ID, 'budgets', orgs.A.business)).toBe(2);
  expect(await countAs(PLATFORM_ADMIN_ID, 'budget_lines', orgs.A.business)).toBe(2);
});

test(meta(
  'BOARD-MEMBER.BRANCH-SCOPE',
  'A UI-reachable board_member retains budget reads; line reads stay limited to the assigned branch while budget headers remain business-wide.',
), async () => {
  ready();
  expect(await countAs(BOARD_MEMBER_ID, 'budgets', orgs.A.business)).toBe(2);
  expect(await countAs(BOARD_MEMBER_ID, 'budget_lines', orgs.A.business)).toBe(1);
});

test(meta(
  'TENANT-ISOLATION',
  'An Org A owner reads Org A rows but cannot read Org B budget headers or lines.',
), async () => {
  ready();
  expect(await countAs(identities.A_owner.id, 'budgets', orgs.A.business)).toBe(2);
  expect(await countAs(identities.A_owner.id, 'budget_lines', orgs.A.business)).toBe(2);
  expect(await countAs(identities.A_owner.id, 'budgets', orgs.B.business)).toBe(0);
  expect(await countAs(identities.A_owner.id, 'budget_lines', orgs.B.business)).toBe(0);
});

test(meta(
  'WRITE-POLICIES-UNCHANGED',
  'Owner, admin and accountant retain their existing budget and budget_lines insert/update/delete authority after the SELECT-only migration.',
), async () => {
  ready();
  for (const [role, uid] of WRITE_ROLES) {
    const budgetInsert = await db.asRole(
      'authenticated',
      uid,
      `INSERT INTO public.budgets
         (business_id, name, fiscal_year, period_start, period_end, status, is_active, created_by)
       VALUES ($1, 'R13 ${role} write probe', '2026', '2026-01-01', '2026-12-31', 'draft', false, $2)
       RETURNING id`,
      [orgs.A.business, uid],
    );
    expect(budgetInsert.rows).toHaveLength(1);

    const lineInsert = await db.asRole(
      'authenticated', uid, LINE_INSERT,
      [orgs.A.business, budgetA, accountA, orgs.A.branch],
    );
    expect(lineInsert.rows).toHaveLength(1);

    const budgetUpdate = await db.asRole(
      'authenticated', uid,
      "UPDATE public.budgets SET notes = 'R13 write probe' WHERE id = $1 RETURNING id",
      [budgetA],
    );
    expect(budgetUpdate.rows).toHaveLength(1);

    const lineUpdate = await db.asRole(
      'authenticated', uid,
      "UPDATE public.budget_lines SET notes = 'R13 write probe' WHERE id = $1 RETURNING id",
      [lineA],
    );
    expect(lineUpdate.rows).toHaveLength(1);

    const lineDelete = await db.asRole(
      'authenticated', uid,
      'DELETE FROM public.budget_lines WHERE id = $1 RETURNING id',
      [lineA],
    );
    expect(lineDelete.rows).toHaveLength(1);

    const budgetDelete = await db.asRole(
      'authenticated', uid,
      'DELETE FROM public.budgets WHERE id = $1 RETURNING id',
      [emptyBudgetA],
    );
    expect(budgetDelete.rows).toHaveLength(1);
  }
});

test(meta(
  'PAYROLL-MANAGER.WRITE-STAYS-DENIED',
  'The SELECT correction does not widen payroll_manager write authority on either budget table.',
), async () => {
  ready();
  await denied(() => db.asRole(
    'authenticated',
    PAYROLL_MANAGER_ID,
    `INSERT INTO public.budgets
       (business_id, name, fiscal_year, period_start, period_end, status, is_active, created_by)
     VALUES ($1, 'R13 payroll write probe', '2026', '2026-01-01', '2026-12-31', 'draft', false, 'R13')
     RETURNING id`,
    [orgs.A.business],
  ));
  // The draft-line trigger reads its parent as the caller. With the payroll
  // manager's SELECT blocked, it fails closed as 23503 before the unchanged
  // INSERT policy can admit a row; other RLS denials use 42501.
  await denied(() => db.asRole(
    'authenticated', PAYROLL_MANAGER_ID, LINE_INSERT,
    [orgs.A.business, budgetA, accountA, orgs.A.branch],
  ), ['42501', '23503']);

  const budgetUpdate = await db.asRole(
    'authenticated', PAYROLL_MANAGER_ID,
    "UPDATE public.budgets SET notes = 'R13 forbidden update' WHERE id = $1 RETURNING id",
    [budgetA],
  );
  expect(budgetUpdate.rows).toHaveLength(0);
  const lineUpdate = await db.asRole(
    'authenticated', PAYROLL_MANAGER_ID,
    "UPDATE public.budget_lines SET notes = 'R13 forbidden update' WHERE id = $1 RETURNING id",
    [lineA],
  );
  expect(lineUpdate.rows).toHaveLength(0);
  const budgetDelete = await db.asRole(
    'authenticated', PAYROLL_MANAGER_ID,
    'DELETE FROM public.budgets WHERE id = $1 RETURNING id',
    [emptyBudgetA],
  );
  expect(budgetDelete.rows).toHaveLength(0);
  const lineDelete = await db.asRole(
    'authenticated', PAYROLL_MANAGER_ID,
    'DELETE FROM public.budget_lines WHERE id = $1 RETURNING id',
    [lineA],
  );
  expect(lineDelete.rows).toHaveLength(0);
});
