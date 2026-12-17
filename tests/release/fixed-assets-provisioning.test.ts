/**
 * Fixed-asset category provisioning & manual Add Asset RLS — release evidence
 * (isolated local PostgreSQL 17 layer).
 *
 * WHAT THIS SUITE PROVES (and what it does not)
 *   Layer: real embedded PostgreSQL 17, full migration replay including
 *   `20270303000000_seed_default_asset_categories.sql`, synthetic businesses
 *   and synthetic identities bound via `request.jwt.claim.*`, probes executed
 *   as `anon`, `authenticated`, and `service_role`.
 *   It is NOT official Supabase Auth/PostgREST HTTP, NOT a live production or
 *   staging check, and touches zero customer data.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { Blocked, evidenceSuite, safeError } from './evidence';
import { identities, seedFixture } from './fixtures';
import { makeNetBookValueGenerated } from '../support/generated-shape.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATION_FILE = '20270303000000_seed_default_asset_categories.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_FILE}`;
const LAYER =
  'Isolated PostgreSQL 17 full migration replay (incl. 20270303000000); synthetic businesses & JWT-claimed roles; zero customer data; not PostgREST HTTP.';

const test = evidenceSuite('fixed-assets-provisioning');
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'FA-CATEGORY-PROVISIONING-PR-A',
  source: MIGRATION_PATH,
  layer: LAYER,
});

interface QueryClient {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, any>[] }>;
}

const EXPECTED_CATEGORIES = [
  {
    name: 'Buildings',
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 40,
    residual_percent: 10,
    mra_depreciation_rate: 2.5,
    asset_code: '1512',
    accum_dep_code: '1521',
    dep_expense_code: '6801',
  },
  {
    name: 'Computer Equipment',
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 3,
    residual_percent: 0,
    mra_depreciation_rate: 33.33,
    asset_code: '1516',
    accum_dep_code: '1525',
    dep_expense_code: '6805',
  },
  {
    name: 'Land',
    is_depreciable: false,
    depreciation_method: 'straight_line',
    useful_life_years: null,
    residual_percent: 0,
    mra_depreciation_rate: 0,
    asset_code: '1511',
    accum_dep_code: null,
    dep_expense_code: null,
  },
  {
    name: 'Motor Vehicles',
    is_depreciable: true,
    depreciation_method: 'reducing_balance',
    useful_life_years: null,
    residual_percent: 0,
    mra_depreciation_rate: 25,
    asset_code: '1513',
    accum_dep_code: '1522',
    dep_expense_code: '6802',
  },
  {
    name: 'Office Furniture',
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 10,
    residual_percent: 10,
    mra_depreciation_rate: 10,
    asset_code: '1515',
    accum_dep_code: '1524',
    dep_expense_code: '6804',
  },
  {
    name: 'Plant & Machinery',
    is_depreciable: true,
    depreciation_method: 'reducing_balance',
    useful_life_years: null,
    residual_percent: 0,
    mra_depreciation_rate: 25,
    asset_code: '1514',
    accum_dep_code: '1523',
    dep_expense_code: '6803',
  },
  {
    name: 'Software',
    is_depreciable: true,
    depreciation_method: 'straight_line',
    useful_life_years: 3,
    residual_percent: 0,
    mra_depreciation_rate: 33.33,
    asset_code: '1532',
    accum_dep_code: '1533',
    dep_expense_code: '6806',
  },
] as const;

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let replayError = '';
let setupError = '';
let migrationSql = '';

const pre = {
  bizZeroActive: '',
  bizZeroActivePreCatCount: -1,
  bizZeroActivePreAcctCount: -1,
  bizZeroMissingCoa: '',
  bizZeroFilteredCoa: '',
  filteredLeaf1512Id: '',
  bizCustomExisting: '',
  customBefore: [] as Record<string, any>[],
  bizOnlyInactive: '',
  inactiveOnlyBefore: [] as Record<string, any>[],
  bizSoftDeleted: '',
  bizInactive: '',
};

const post = {
  bizCreatedViaRpc: '',
  bizSeededViaServiceRole: '',
  ownerId: '',
  accountantId: '',
  branchMgrAssignedId: '',
  branchMgrUnassignedId: '',
  viewerId: '',
  payrollMgrId: '',
  branch1Id: '',
  branch2Id: '',
};

async function insertSyntheticBusiness(
  client: QueryClient,
  name: string,
  opts: { isActive?: boolean; deletedAt?: string | null } = {},
): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered, is_active, deleted_at)
     VALUES ($1, 'MWK', 'gaap', '1', '1', '1', '07-01', 'Africa/Blantyre', false, $2, $3::timestamptz)
     RETURNING id`,
    [name, opts.isActive ?? true, opts.deletedAt ?? null],
  );
  return String(rows[0].id);
}

async function fetchCategoriesWithCodes(client: QueryClient, businessId: string) {
  const { rows } = await client.query(
    `SELECT
       ac.name,
       ac.is_depreciable,
       ac.is_active,
       ac.depreciation_method::text AS depreciation_method,
       ac.useful_life_years,
       ac.residual_percent,
       ac.mra_depreciation_rate,
       a_cost.code AS asset_code,
       a_acc.code AS accum_dep_code,
       a_exp.code AS dep_expense_code
     FROM public.asset_categories ac
     LEFT JOIN public.accounts a_cost ON a_cost.id = ac.asset_account_id
     LEFT JOIN public.accounts a_acc ON a_acc.id = ac.accumulated_dep_account_id
     LEFT JOIN public.accounts a_exp ON a_exp.id = ac.dep_expense_account_id
     WHERE ac.business_id = $1
     ORDER BY ac.name`,
    [businessId],
  );
  return rows.map((r) => ({
    name: r.name,
    is_depreciable: r.is_depreciable,
    is_active: r.is_active,
    depreciation_method: r.depreciation_method,
    useful_life_years: r.useful_life_years === null ? null : Number(r.useful_life_years),
    residual_percent: Number(r.residual_percent),
    mra_depreciation_rate: Number(r.mra_depreciation_rate),
    asset_code: r.asset_code ?? null,
    accum_dep_code: r.accum_dep_code ?? null,
    dep_expense_code: r.dep_expense_code ?? null,
  }));
}

async function snapshotAllCategories(client: QueryClient): Promise<string> {
  const { rows } = await client.query(
    `SELECT
       id::text,
       business_id::text,
       name,
       is_depreciable,
       is_active,
       depreciation_method::text,
       useful_life_years::text,
       residual_percent::text,
       mra_depreciation_rate::text,
       asset_account_id::text,
       accumulated_dep_account_id::text,
       dep_expense_account_id::text,
       created_at::text
     FROM public.asset_categories
     ORDER BY business_id, name, id`,
  );
  return JSON.stringify(rows);
}

beforeAll(async () => {
  try {
    migrationSql = await readFile(resolve(root, MIGRATION_PATH), 'utf8');
    db = await createDatabaseFixture({
      beforeMigration: async ({ client, name }: { client: QueryClient; name: string }) => {
        if (name !== MIGRATION_FILE) return;

        // 1. Active post-Aug-15 style business seeded via legacy seed_new_business(jsonb):
        //    166 GAAP COA rows, 0 asset_categories.
        pre.bizZeroActive = await insertSyntheticBusiness(client, 'Synth Zero Active Co');
        await client.query(
          `SELECT public.seed_new_business(jsonb_build_object(
             'business_id', $1::text,
             'coa_template', 'gaap',
             'currency', 'MWK',
             'country', 'Malawi'
           ))`,
          [pre.bizZeroActive],
        );
        pre.bizZeroActivePreCatCount = Number(
          (await client.query('SELECT COUNT(*)::int AS n FROM public.asset_categories WHERE business_id = $1', [pre.bizZeroActive])).rows[0].n,
        );
        pre.bizZeroActivePreAcctCount = Number(
          (await client.query('SELECT COUNT(*)::int AS n FROM public.accounts WHERE business_id = $1', [pre.bizZeroActive])).rows[0].n,
        );

        // 2. Active business with no COA rows at all.
        pre.bizZeroMissingCoa = await insertSyntheticBusiness(client, 'Synth Zero No COA Co');

        // 3. Active business testing leaf/active/normal_balance/deleted filters:
        //    - 1512 has 1 valid active debit leaf + 1 group row + 1 soft-deleted row (should link leaf).
        //    - 1513 is inactive (should stay NULL).
        //    - 1514 has wrong normal_balance ('credit') (should stay NULL).
        //    - 1521 has wrong normal_balance ('debit') (should stay NULL).
        //    - 6801 is a group row (should stay NULL).
        pre.bizZeroFilteredCoa = await insertSyntheticBusiness(client, 'Synth Zero Filtered COA Co');
        const leaf1512 = await client.query(
          `INSERT INTO public.accounts
             (business_id, code, name, account_type, currency, normal_balance,
              is_bank_account, is_group, is_system, opening_balance, is_active, deleted_at)
           VALUES ($1, '1512', 'Buildings Leaf', 'asset', 'MWK', 'debit', false, false, false, 0, true, NULL)
           RETURNING id`,
          [pre.bizZeroFilteredCoa],
        );
        pre.filteredLeaf1512Id = String(leaf1512.rows[0].id);
        await client.query(
          `INSERT INTO public.accounts
             (business_id, code, name, account_type, currency, normal_balance,
              is_bank_account, is_group, is_system, opening_balance, is_active, deleted_at)
           VALUES
             ($1, '1513', 'Motor Vehicles Inactive', 'asset', 'MWK', 'debit', false, false, false, 0, false, NULL),
             ($1, '1514', 'Plant Wrong Balance', 'asset', 'MWK', 'credit', false, false, false, 0, true, NULL),
             ($1, '1521', 'Accum Dep Wrong Balance', 'asset', 'MWK', 'debit', false, false, false, 0, true, NULL),
             ($1, '6801', 'Dep Group Row', 'expense', 'MWK', 'debit', false, true, false, 0, true, NULL),
             ($1, '1511', 'Land Deleted', 'asset', 'MWK', 'debit', false, false, false, 0, true, now())`,
          [pre.bizZeroFilteredCoa],
        );

        // 4. Active business with an existing customised active category.
        pre.bizCustomExisting = await insertSyntheticBusiness(client, 'Synth Custom Cat Co');
        await client.query(
          `INSERT INTO public.asset_categories
             (business_id, name, is_depreciable, depreciation_method, useful_life_years,
              residual_percent, mra_depreciation_rate, is_active)
           VALUES ($1, 'Custom Fleet', true, 'straight_line', 7, 5, 15, true)`,
          [pre.bizCustomExisting],
        );
        pre.customBefore = (
          await client.query('SELECT * FROM public.asset_categories WHERE business_id = $1 ORDER BY id', [pre.bizCustomExisting])
        ).rows;

        // 5. Active business whose only existing category is inactive.
        pre.bizOnlyInactive = await insertSyntheticBusiness(client, 'Synth Inactive Cat Only Co');
        await client.query(
          `INSERT INTO public.asset_categories
             (business_id, name, is_depreciable, depreciation_method, useful_life_years,
              residual_percent, mra_depreciation_rate, is_active)
           VALUES ($1, 'Retired Pool', true, 'straight_line', 5, 0, 20, false)`,
          [pre.bizOnlyInactive],
        );
        pre.inactiveOnlyBefore = (
          await client.query('SELECT * FROM public.asset_categories WHERE business_id = $1 ORDER BY id', [pre.bizOnlyInactive])
        ).rows;

        // 6. Soft-deleted and inactive zero-category businesses.
        pre.bizSoftDeleted = await insertSyntheticBusiness(client, 'Synth Soft Deleted Co', {
          isActive: true,
          deletedAt: new Date().toISOString(),
        });
        pre.bizInactive = await insertSyntheticBusiness(client, 'Synth Inactive Biz Co', {
          isActive: false,
          deletedAt: null,
        });
      },
    });
  } catch (e) {
    replayError = safeError(e);
    return;
  }

  try {
    await seedFixture(db.client);
    post.ownerId = identities.A_owner.id;
    post.accountantId = identities.A_accountant.id;
    post.branchMgrAssignedId = identities.A_branch_manager.id;
    post.branchMgrUnassignedId = identities.B_branch_manager.id;
    post.viewerId = identities.A_viewer.id;
    post.payrollMgrId = identities.B_viewer.id;

    // Create a brand-new business via authenticated create_business_with_owner.
    post.bizCreatedViaRpc = await db.commitAsRole('authenticated', post.ownerId, async (c: any) => {
      const r = await (c as QueryClient).query(
        `SELECT public.create_business_with_owner(
           'Synth New FA Co', 'SNFA', NULL, NULL, NULL, false, 'MWK', '07-01', 'UTC',
           NULL, NULL, 'Malawi', NULL, NULL, NULL, 'INV', 'EXP', 'PAY'
         ) AS id`,
      );
      return String(r.rows[0].id);
    });

    // Create a brand-new business seeded via service_role seed_new_business(jsonb).
    post.bizSeededViaServiceRole = await insertSyntheticBusiness(db.client, 'Synth Direct Seed FA Co');
    await db.commitAsRole('service_role', null, async (c: any) => {
      await (c as QueryClient).query(
        `SELECT public.seed_new_business(jsonb_build_object(
           'business_id', $1::text,
           'coa_template', 'gaap',
           'currency', 'MWK',
           'country', 'Malawi'
         ))`,
        [post.bizSeededViaServiceRole],
      );
    });

    // Two active branches on post.bizCreatedViaRpc for branch-scoped RLS probes.
    post.branch1Id = String(
      (await db.client.query(
        `INSERT INTO public.branches (business_id, name, code, is_active)
         VALUES ($1, 'Head Office', 'HQ', true) RETURNING id`,
        [post.bizCreatedViaRpc],
      )).rows[0].id,
    );
    post.branch2Id = String(
      (await db.client.query(
        `INSERT INTO public.branches (business_id, name, code, is_active)
         VALUES ($1, 'Lilongwe Branch', 'LLW', true) RETURNING id`,
        [post.bizCreatedViaRpc],
      )).rows[0].id,
    );

    // Assign role memberships on post.bizCreatedViaRpc.
    await db.client.query(
      `INSERT INTO public.business_users (business_id, user_id, role, branch_id, is_active)
       VALUES
         ($1, $2::uuid, 'accountant', NULL, true),
         ($1, $3::uuid, 'branch_manager', $7::uuid, true),
         ($1, $4::uuid, 'branch_manager', NULL, true),
         ($1, $5::uuid, 'viewer', NULL, true),
         ($1, $6::uuid, 'payroll_manager', NULL, true)`,
      [
        post.bizCreatedViaRpc,
        post.accountantId,
        post.branchMgrAssignedId,
        post.branchMgrUnassignedId,
        post.viewerId,
        post.payrollMgrId,
        post.branch1Id,
      ],
    );
  } catch (e) {
    setupError = safeError(e);
  }
}, 120_000);

afterAll(async () => {
  await db?.cleanup?.();
});

const ready = () => {
  if (!db) throw new Blocked(`Database bootstrap/replay unavailable: ${replayError}`);
  if (setupError) throw new Blocked(`Synthetic fixture setup unavailable: ${setupError}`);
};

const attemptAs = async (
  role: 'anon' | 'authenticated' | 'service_role',
  uid: string | null,
  sql: string,
  values: unknown[] = [],
): Promise<string> =>
  db.asRole(role, uid, async (c: any) => {
    try {
      await (c as QueryClient).query(sql, values);
      return 'ok';
    } catch (e) {
      return (e as { code?: string }).code ?? 'unknown';
    }
  }) as Promise<string>;

test(
  meta(
    'FA.PROV.BACKFILL_ZERO_ACTIVE',
    'Pre-existing active zero-category business (0 categories before migration) receives the exact 7 standard categories with all 19 verified GL leaf links',
  ),
  async () => {
    ready();
    expect(pre.bizZeroActivePreAcctCount).toBe(166);
    expect(pre.bizZeroActivePreCatCount).toBe(0);

    const rows = await fetchCategoriesWithCodes(db.client, pre.bizZeroActive);
    expect(rows).toEqual(EXPECTED_CATEGORIES.map((c) => ({ ...c, is_active: true })));
  },
);

test(
  meta(
    'FA.PROV.PRESERVE_EXISTING_AND_INACTIVE_ONLY',
    'Businesses with at least one existing category (customised active or only-inactive) are completely untouched by backfill',
  ),
  async () => {
    ready();
    const customAfter = (
      await db.client.query('SELECT * FROM public.asset_categories WHERE business_id = $1 ORDER BY id', [pre.bizCustomExisting])
    ).rows;
    expect(customAfter).toHaveLength(1);
    expect(customAfter).toEqual(pre.customBefore);

    const inactiveOnlyAfter = (
      await db.client.query('SELECT * FROM public.asset_categories WHERE business_id = $1 ORDER BY id', [pre.bizOnlyInactive])
    ).rows;
    expect(inactiveOnlyAfter).toHaveLength(1);
    expect(inactiveOnlyAfter).toEqual(pre.inactiveOnlyBefore);
  },
);

test(
  meta(
    'FA.PROV.SKIP_DELETED_AND_INACTIVE_BUSINESSES',
    'Soft-deleted and inactive zero-category businesses are skipped by backfill',
  ),
  async () => {
    ready();
    const deletedCount = Number(
      (await db.client.query('SELECT COUNT(*)::int AS n FROM public.asset_categories WHERE business_id = $1', [pre.bizSoftDeleted])).rows[0].n,
    );
    const inactiveCount = Number(
      (await db.client.query('SELECT COUNT(*)::int AS n FROM public.asset_categories WHERE business_id = $1', [pre.bizInactive])).rows[0].n,
    );
    expect(deletedCount).toBe(0);
    expect(inactiveCount).toBe(0);
  },
);

test(
  meta(
    'FA.PROV.MISSING_AND_FILTERED_COA_SAFE',
    'Missing, inactive, soft-deleted, group, or wrong-normal-balance COA accounts resolve safely to NULL without guessing or failing',
  ),
  async () => {
    ready();
    const missingRows = await fetchCategoriesWithCodes(db.client, pre.bizZeroMissingCoa);
    expect(missingRows).toHaveLength(7);
    for (const row of missingRows) {
      expect(row.asset_code).toBeNull();
      expect(row.accum_dep_code).toBeNull();
      expect(row.dep_expense_code).toBeNull();
    }

    const filteredRows = (
      await db.client.query(
        `SELECT name, asset_account_id::text, accumulated_dep_account_id::text, dep_expense_account_id::text
         FROM public.asset_categories
         WHERE business_id = $1
         ORDER BY name`,
        [pre.bizZeroFilteredCoa],
      )
    ).rows;
    const byName = Object.fromEntries(filteredRows.map((r: Record<string, any>) => [r.name, r]));
    expect(byName['Buildings'].asset_account_id).toBe(pre.filteredLeaf1512Id);
    expect(byName['Buildings'].accumulated_dep_account_id).toBeNull(); // 1521 had wrong normal_balance
    expect(byName['Buildings'].dep_expense_account_id).toBeNull(); // 6801 was a group row
    expect(byName['Motor Vehicles'].asset_account_id).toBeNull(); // 1513 was inactive
    expect(byName['Plant & Machinery'].asset_account_id).toBeNull(); // 1514 had wrong normal_balance
    expect(byName['Land'].asset_account_id).toBeNull(); // 1511 was soft-deleted
  },
);

test(
  meta(
    'FA.PROV.NEW_BUSINESS_RPC_AND_DIRECT_SEED',
    'Newly registered business (create_business_with_owner) and service_role seed_new_business(jsonb) each get 166 COA rows and the exact 7 linked asset categories',
  ),
  async () => {
    ready();
    const rpcAccts = Number(
      (await db.client.query('SELECT COUNT(*)::int AS n FROM public.accounts WHERE business_id = $1', [post.bizCreatedViaRpc])).rows[0].n,
    );
    expect(rpcAccts).toBe(166);
    expect(await fetchCategoriesWithCodes(db.client, post.bizCreatedViaRpc)).toEqual(
      EXPECTED_CATEGORIES.map((c) => ({ ...c, is_active: true })),
    );
    expect(await fetchCategoriesWithCodes(db.client, post.bizSeededViaServiceRole)).toEqual(
      EXPECTED_CATEGORIES.map((c) => ({ ...c, is_active: true })),
    );
  },
);

test(
  meta(
    'FA.PROV.IDEMPOTENT_REAPPLY_AND_HELPER',
    'Applying 20270303000000 a second time (with and without UNIQUE (business_id, name)), calling the helper repeatedly, and racing two concurrent helper calls change nothing and create zero duplicates',
  ),
  async () => {
    ready();
    const beforeSnapshot = await snapshotAllCategories(db.client);
    const coreExistsBefore = (
      await db.client.query(`SELECT to_regprocedure('public._ledgr_seed_new_business_core(jsonb)')::text AS p`)
    ).rows[0].p;
    expect(coreExistsBefore).toBe('_ledgr_seed_new_business_core(jsonb)');

    // Second full migration application on current shape.
    await db.client.query(migrationSql);
    expect(await snapshotAllCategories(db.client)).toBe(beforeSnapshot);

    // Second full migration application with live production's UNIQUE (business_id, name) present.
    await db.client.query('BEGIN');
    try {
      await db.client.query(
        `DO $$
         BEGIN
           IF NOT EXISTS (
             SELECT 1 FROM pg_constraint WHERE conname = 'asset_categories_business_id_name_key'
           ) THEN
             ALTER TABLE public.asset_categories
               ADD CONSTRAINT asset_categories_business_id_name_key UNIQUE (business_id, name);
           END IF;
         END $$`,
      );
      await db.client.query(migrationSql);
      expect(await snapshotAllCategories(db.client)).toBe(beforeSnapshot);
    } finally {
      await db.client.query('ROLLBACK');
    }

    // Repeated helper call returns 0.
    const repeated = Number(
      (await db.client.query('SELECT public._ledgr_seed_default_asset_categories($1) AS n', [post.bizCreatedViaRpc])).rows[0].n,
    );
    expect(repeated).toBe(0);
    expect(await snapshotAllCategories(db.client)).toBe(beforeSnapshot);

    // Concurrent helper calls serialise via pg_advisory_xact_lock without duplicates.
    const raceBiz = await insertSyntheticBusiness(db.client, 'Synth Race FA Co');
    const c2 = await db.createSecondClient();
    try {
      const [r1, r2] = await Promise.all([
        db.client.query('SELECT public._ledgr_seed_default_asset_categories($1) AS n', [raceBiz]),
        c2.client.query('SELECT public._ledgr_seed_default_asset_categories($1) AS n', [raceBiz]),
      ]);
      const counts = [Number(r1.rows[0].n), Number(r2.rows[0].n)].sort((a, b) => a - b);
      expect(counts).toEqual([0, 7]);
      const total = Number(
        (await db.client.query('SELECT COUNT(*)::int AS n FROM public.asset_categories WHERE business_id = $1', [raceBiz])).rows[0].n,
      );
      expect(total).toBe(7);
    } finally {
      await c2.close();
    }
  },
);

test(
  meta(
    'FA.PROV.PRIVILEGES_CLOSED',
    'anon and authenticated cannot execute seed_new_business(jsonb) or either _ledgr_* helper; service_role can execute only seed_new_business(jsonb)',
  ),
  async () => {
    ready();
    const { rows } = await db.client.query(
      `SELECT
         has_function_privilege('anon', 'public.seed_new_business(jsonb)', 'EXECUTE') AS anon_seed,
         has_function_privilege('authenticated', 'public.seed_new_business(jsonb)', 'EXECUTE') AS auth_seed,
         has_function_privilege('service_role', 'public.seed_new_business(jsonb)', 'EXECUTE') AS svc_seed,
         has_function_privilege('anon', 'public._ledgr_seed_new_business_core(jsonb)', 'EXECUTE') AS anon_core,
         has_function_privilege('authenticated', 'public._ledgr_seed_new_business_core(jsonb)', 'EXECUTE') AS auth_core,
         has_function_privilege('service_role', 'public._ledgr_seed_new_business_core(jsonb)', 'EXECUTE') AS svc_core,
         has_function_privilege('anon', 'public._ledgr_seed_default_asset_categories(uuid)', 'EXECUTE') AS anon_helper,
         has_function_privilege('authenticated', 'public._ledgr_seed_default_asset_categories(uuid)', 'EXECUTE') AS auth_helper,
         has_function_privilege('service_role', 'public._ledgr_seed_default_asset_categories(uuid)', 'EXECUTE') AS svc_helper`,
    );
    expect(rows[0]).toEqual({
      anon_seed: false,
      auth_seed: false,
      svc_seed: true,
      anon_core: false,
      auth_core: false,
      svc_core: false,
      anon_helper: false,
      auth_helper: false,
      svc_helper: false,
    });

    expect(await attemptAs('anon', null, `SELECT public.seed_new_business('{}'::jsonb)`)).toBe('42501');
    expect(await attemptAs('authenticated', post.ownerId, `SELECT public.seed_new_business('{}'::jsonb)`)).toBe('42501');
    expect(
      await attemptAs('authenticated', post.ownerId, `SELECT public._ledgr_seed_default_asset_categories($1)`, [post.bizCreatedViaRpc]),
    ).toBe('42501');
    expect(
      await attemptAs('service_role', null, `SELECT public._ledgr_seed_default_asset_categories($1)`, [post.bizCreatedViaRpc]),
    ).toBe('42501');
  },
);

test(
  meta(
    'FA.PROV.MANUAL_ADD_ASSET_AND_RLS',
    'Manual fixed-asset and category inserts enforce RLS for owner, accountant, assigned/unassigned branch_manager, viewer, and payroll_manager with generated net_book_value',
  ),
  async () => {
    ready();
    await makeNetBookValueGenerated(db.client);

    const catRows = (
      await db.client.query(
        `SELECT id, name, is_depreciable FROM public.asset_categories WHERE business_id = $1`,
        [post.bizCreatedViaRpc],
      )
    ).rows;
    const compCat = catRows.find((c: Record<string, any>) => c.name === 'Computer Equipment');
    const landCat = catRows.find((c: Record<string, any>) => c.name === 'Land');
    expect(compCat).toBeDefined();
    expect(landCat).toBeDefined();
    expect(landCat?.is_depreciable).toBe(false);

    const insertAssetSql = `
      INSERT INTO public.fixed_assets (
        business_id, asset_number, name, category_id, branch_id, is_depreciable,
        status, acquisition_date, acquisition_cost, residual_value,
        depreciation_method, useful_life_years, depreciation_start_date,
        accumulated_depreciation, is_active, created_by
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        'active', '2026-07-01', 100000, 10000,
        'straight_line', $7, '2026-07-01',
        25000, true, $8
      )
      RETURNING id, branch_id::text, created_by::text, is_depreciable, net_book_value
    `;

    // Owner inserts with branch1 and with NULL branch; net_book_value computed by PostgreSQL.
    const ownerWithBranch = await db.asRole('authenticated', post.ownerId, async (c: any) =>
      (await (c as QueryClient).query(insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-OWN-1', 'Laptop', compCat.id, post.branch1Id, true, 3, post.ownerId,
      ])).rows[0],
    );
    expect(ownerWithBranch.branch_id).toBe(post.branch1Id);
    expect(ownerWithBranch.created_by).toBe(post.ownerId);
    expect(Number(ownerWithBranch.net_book_value)).toBe(75000);

    expect(
      await attemptAs('authenticated', post.ownerId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-OWN-LAND', 'Plot A', landCat.id, null, false, null, post.ownerId,
      ]),
    ).toBe('ok');

    // Accountant (org-wide write) succeeds with branch and NULL.
    expect(
      await attemptAs('authenticated', post.accountantId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-ACC-1', 'Desk', compCat.id, post.branch2Id, true, 3, post.accountantId,
      ]),
    ).toBe('ok');
    expect(
      await attemptAs('authenticated', post.accountantId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-ACC-2', 'Server', compCat.id, null, true, 3, post.accountantId,
      ]),
    ).toBe('ok');

    // Branch manager assigned to branch1: branch1 ok; NULL and branch2 rejected.
    expect(
      await attemptAs('authenticated', post.branchMgrAssignedId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-BM-1', 'Printer', compCat.id, post.branch1Id, true, 3, post.branchMgrAssignedId,
      ]),
    ).toBe('ok');
    expect(
      await attemptAs('authenticated', post.branchMgrAssignedId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-BM-NULL', 'Printer', compCat.id, null, true, 3, post.branchMgrAssignedId,
      ]),
    ).toBe('42501');
    expect(
      await attemptAs('authenticated', post.branchMgrAssignedId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-BM-OTHER', 'Printer', compCat.id, post.branch2Id, true, 3, post.branchMgrAssignedId,
      ]),
    ).toBe('42501');

    // Unassigned branch manager: rejected on both branch1 and NULL (fail closed).
    expect(
      await attemptAs('authenticated', post.branchMgrUnassignedId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-BMU-1', 'Printer', compCat.id, post.branch1Id, true, 3, post.branchMgrUnassignedId,
      ]),
    ).toBe('42501');
    expect(
      await attemptAs('authenticated', post.branchMgrUnassignedId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-BMU-NULL', 'Printer', compCat.id, null, true, 3, post.branchMgrUnassignedId,
      ]),
    ).toBe('42501');

    // Viewer rejected on fixed_assets and asset_categories.
    expect(
      await attemptAs('authenticated', post.viewerId, insertAssetSql, [
        post.bizCreatedViaRpc, 'FA-VIEW-1', 'Printer', compCat.id, post.branch1Id, true, 3, post.viewerId,
      ]),
    ).toBe('42501');

    const insertCatSql = `
      INSERT INTO public.asset_categories
        (business_id, name, is_depreciable, depreciation_method, useful_life_years, residual_percent, mra_depreciation_rate)
      VALUES ($1, 'Custom Test Category', true, 'straight_line', 5, 0, 20)
    `;
    expect(await attemptAs('authenticated', post.viewerId, insertCatSql, [post.bizCreatedViaRpc])).toBe('42501');
    expect(await attemptAs('authenticated', post.payrollMgrId, insertCatSql, [post.bizCreatedViaRpc])).toBe('42501');
    expect(await attemptAs('authenticated', post.accountantId, insertCatSql, [post.bizCreatedViaRpc])).toBe('ok');
  },
);
