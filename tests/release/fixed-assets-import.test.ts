/**
 * Phase B (PR B) — Unified, strictly atomic fixed-asset CSV import release
 * evidence (isolated disposable PostgreSQL 17 layer).
 *
 * WHAT THIS SUITE PROVES (and what it does not)
 *   Layer: real embedded PostgreSQL 17, full migration replay including
 *   `20270304000000_atomic_fixed_asset_import.sql`, exercised against:
 *     1. Repository/staging `fixed_assets` column shape (when invoked under
 *        `LEDGR_R13_REPO_SHAPE=1` and before the in-suite production rebuild), and
 *     2. Production `fixed_assets` column shape (`net_book_value` and
 *        `depreciable_amount` rebuilt as `GENERATED ALWAYS STORED`, `created_by`
 *        `uuid` FK `auth.users(id)`, `depreciation_start_date` `date`,
 *        `useful_life_years` / `useful_life_months` `integer`, plus
 *        `production-shape.cjs` applied by `createDatabaseFixture()`).
 *   Drives the REAL `FIXED_ASSET_IMPORT_HEADERS` template header through the
 *   REAL `parseFixedAssetCsv` + `validateFixedAssetCsv` and invokes
 *   `public.import_fixed_assets_batch(uuid, jsonb)` as `anon`, `authenticated`,
 *   and `service_role` with synthetic JWT claims and synthetic businesses.
 *   Also probes real multi-connection concurrent submissions via
 *   `db.createSecondClient()`, synthetic DB constraint rollback, tenant/branch
 *   isolation, idempotent migration re-run, and audit-chain integrity.
 *   It is NOT official Supabase Auth/PostgREST HTTP, NOT a live production or
 *   staging write, and touches zero customer data.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';
import {
  FIXED_ASSET_EXAMPLE_ROWS,
  FIXED_ASSET_IMPORT_HEADERS,
  parseFixedAssetCsv,
  validateFixedAssetCsv,
  type FixedAssetBranchRef,
  type FixedAssetCategoryRef,
  type FixedAssetRpcRow,
} from '@/lib/csv/fixedAssetImport';
import { createDatabaseFixture } from './database.mjs';
import { Blocked, evidenceSuite, safeError } from './evidence';
import { makeNetBookValueGenerated } from '../support/generated-shape.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATION_FILE = '20270304000000_atomic_fixed_asset_import.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_FILE}`;
const LAYER =
  'Isolated PostgreSQL 17 full migration replay (incl. 20270304000000); synthetic businesses & JWT-claimed roles; zero customer data; not PostgREST HTTP.';

const test = evidenceSuite('fixed-assets-import');
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'FA-ATOMIC-IMPORT-PR-B',
  source: MIGRATION_PATH,
  layer: LAYER,
});

interface QueryClient {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, any>[] }>;
}

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let replayError = '';
let setupError = '';
let migrationSql = '';

const fx = {
  bizA: '',
  bizB: '',
  ownerA: '11111111-1111-4111-8111-111111111101',
  accountantA: '11111111-1111-4111-8111-111111111102',
  branchMgrHqA: '11111111-1111-4111-8111-111111111103',
  branchMgrUnassignedA: '11111111-1111-4111-8111-111111111104',
  viewerA: '11111111-1111-4111-8111-111111111105',
  payrollMgrA: '11111111-1111-4111-8111-111111111106',
  cashierA: '11111111-1111-4111-8111-111111111107',
  assetMgrUnassignedA: '11111111-1111-4111-8111-111111111108',
  assetMgrHqA: '11111111-1111-4111-8111-111111111109',
  branchMgrInactiveA: '11111111-1111-4111-8111-111111111110',
  ownerB: '22222222-2222-4222-8222-222222222201',
  branchHqA: '',
  branchLlwA: '',
  branchInactiveA: '',
  branchDeletedA: '',
  branchHqB: '',
  catUnlinkedId: '',
  catCrossTenantAcctId: '',
  catInactiveId: '',
};

/** Exact CSV output produced by `downloadTemplate('fixed_assets')`. */
function downloadedTemplateHeader(): string {
  const csvContent = [
    FIXED_ASSET_IMPORT_HEADERS.join(','),
    ...FIXED_ASSET_EXAMPLE_ROWS.map((row) =>
      FIXED_ASSET_IMPORT_HEADERS.map((h) => `"${String(row[h] ?? '').replace(/"/g, '""')}"`).join(','),
    ),
  ].join('\n');
  return csvContent.split('\n')[0];
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function csvRow(values: Record<string, string>): string {
  return FIXED_ASSET_IMPORT_HEADERS.map((h) => csvCell(values[h] ?? '')).join(',');
}

async function seedAuthUser(client: QueryClient, id: string, email: string) {
  await client.query(
    `INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2) ON CONFLICT (id) DO NOTHING`,
    [id, email],
  );
}

async function createSeededBusiness(client: QueryClient, name: string, ownerId: string): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered, is_active)
     VALUES ($1, 'MWK', 'gaap', '1', '1', '1', '07-01', 'Africa/Blantyre', false, true)
     RETURNING id`,
    [name],
  );
  const bizId = String(rows[0].id);
  await client.query(
    `INSERT INTO public.business_users (business_id, user_id, role, branch_id, is_active)
     VALUES ($1::uuid, $2::uuid, 'owner', NULL, true)`,
    [bizId, ownerId],
  );
  await db.commitAsRole('service_role', null, async (c: any) => {
    await (c as QueryClient).query(
      `SELECT public.seed_new_business(jsonb_build_object(
         'business_id', $1::text,
         'coa_template', 'gaap',
         'currency', 'MWK',
         'country', 'Malawi'
       ))`,
      [bizId],
    );
  });
  return bizId;
}

async function countAssets(client: QueryClient, bizId?: string): Promise<number> {
  const res = bizId
    ? await client.query(`SELECT count(*)::int AS n FROM public.fixed_assets WHERE business_id = $1::uuid`, [bizId])
    : await client.query(`SELECT count(*)::int AS n FROM public.fixed_assets`);
  return Number(res.rows[0].n);
}

async function countAudit(client: QueryClient, bizId: string): Promise<number> {
  const res = await client.query(
    `SELECT count(*)::int AS n FROM public.audit_log WHERE business_id = $1::uuid`,
    [bizId],
  );
  return Number(res.rows[0].n);
}

async function callImport(
  uid: string,
  bizId: string,
  rows: unknown,
  opts: { commit?: boolean; role?: 'anon' | 'authenticated' | 'service_role' } = {},
) {
  const runner = opts.commit ? db.commitAsRole : db.asRole;
  const role = opts.role ?? 'authenticated';
  const res = await runner(
    role,
    uid,
    `SELECT public.import_fixed_assets_batch($1::uuid, $2::jsonb) AS result`,
    [bizId, JSON.stringify(rows)],
  );
  return res.rows[0].result as {
    status: 'imported' | 'rejected';
    inserted_count: number;
    inserted_ids?: string[];
    errors: Array<{ row: number; code: string; message: string }>;
  };
}

async function attemptImportCode(
  role: 'anon' | 'authenticated' | 'service_role',
  uid: string | null,
  bizId: string,
  rows: unknown,
): Promise<{ code: string | null; message: string }> {
  try {
    await db.asRole(
      role,
      uid,
      `SELECT public.import_fixed_assets_batch($1::uuid, $2::jsonb)`,
      [bizId, JSON.stringify(rows)],
    );
    return { code: null, message: '' };
  } catch (e: any) {
    return { code: String(e?.code ?? 'unknown'), message: String(e?.message ?? '') };
  }
}

async function rebuildFixedAssetsToProductionShape(client: QueryClient) {
  // Rebuild net_book_value as GENERATED ALWAYS via the shared helper (handles v_asset_register).
  await makeNetBookValueGenerated(client);
  const viewDefRow = (
    await client.query(`SELECT pg_get_viewdef('public.v_asset_register'::regclass, true) AS def`)
  ).rows[0];
  await client.query('BEGIN');
  try {
    if (viewDefRow?.def) {
      await client.query('DROP VIEW IF EXISTS public.v_asset_register CASCADE');
    }
    await client.query('ALTER TABLE public.fixed_assets DROP COLUMN IF EXISTS depreciable_amount');
    await client.query(
      'ALTER TABLE public.fixed_assets ADD COLUMN depreciable_amount numeric GENERATED ALWAYS AS (acquisition_cost - residual_value) STORED',
    );
    await client.query(
      'ALTER TABLE public.fixed_assets ALTER COLUMN useful_life_years TYPE integer USING useful_life_years::integer',
    );
    await client.query(
      'ALTER TABLE public.fixed_assets ALTER COLUMN useful_life_months TYPE integer USING useful_life_months::integer',
    );
    await client.query(
      'ALTER TABLE public.fixed_assets ALTER COLUMN depreciation_start_date TYPE date USING depreciation_start_date::date',
    );
    await client.query(
      "ALTER TABLE public.fixed_assets ALTER COLUMN created_by TYPE uuid USING nullif(created_by, '')::uuid",
    );
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'public.fixed_assets'::regclass
            AND conname = 'fixed_assets_created_by_fkey'
        ) THEN
          ALTER TABLE public.fixed_assets
            ADD CONSTRAINT fixed_assets_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'public.fixed_assets'::regclass
            AND conname = 'fixed_assets_business_id_asset_number_key'
        ) THEN
          ALTER TABLE public.fixed_assets
            ADD CONSTRAINT fixed_assets_business_id_asset_number_key UNIQUE (business_id, asset_number);
        END IF;
      END $$;
    `);
    if (viewDefRow?.def) {
      const body = String(viewDefRow.def).trim().replace(/;$/, '');
      await client.query(`CREATE VIEW public.v_asset_register WITH (security_invoker = true) AS ${body}`);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

beforeAll(async () => {
  try {
    migrationSql = await readFile(resolve(root, MIGRATION_PATH), 'utf8');
    db = await createDatabaseFixture();
  } catch (e) {
    replayError = safeError(e);
    return;
  }

  try {
    const users: Array<[string, string]> = [
      [fx.ownerA, 'owner-a@synth.invalid'],
      [fx.accountantA, 'acct-a@synth.invalid'],
      [fx.branchMgrHqA, 'bm-hq-a@synth.invalid'],
      [fx.branchMgrUnassignedA, 'bm-none-a@synth.invalid'],
      [fx.viewerA, 'viewer-a@synth.invalid'],
      [fx.payrollMgrA, 'pm-a@synth.invalid'],
      [fx.cashierA, 'cashier-a@synth.invalid'],
      [fx.assetMgrUnassignedA, 'am-none-a@synth.invalid'],
      [fx.assetMgrHqA, 'am-hq-a@synth.invalid'],
      [fx.branchMgrInactiveA, 'bm-inact-a@synth.invalid'],
      [fx.ownerB, 'owner-b@synth.invalid'],
    ];
    for (const [id, email] of users) {
      await seedAuthUser(db.client, id, email);
    }

    fx.bizA = await createSeededBusiness(db.client, 'Synth Tenant A', fx.ownerA);
    fx.bizB = await createSeededBusiness(db.client, 'Synth Tenant B', fx.ownerB);

    const insertBranch = async (
      bizId: string,
      name: string,
      code: string,
      isActive = true,
      deletedAt: string | null = null,
    ) =>
      String(
        (
          await db.client.query(
            `INSERT INTO public.branches (business_id, name, code, is_active, deleted_at)
             VALUES ($1::uuid, $2, $3, $4, $5::timestamptz) RETURNING id`,
            [bizId, name, code, isActive, deletedAt],
          )
        ).rows[0].id,
      );

    fx.branchHqA = await insertBranch(fx.bizA, 'Head Office', 'HQ');
    fx.branchLlwA = await insertBranch(fx.bizA, 'Lilongwe Branch', 'LLW');
    fx.branchInactiveA = await insertBranch(fx.bizA, 'Old Branch', 'OLD', false);
    fx.branchDeletedA = await insertBranch(fx.bizA, 'Deleted Branch', 'DEL', true, '2026-01-01T00:00:00Z');
    fx.branchHqB = await insertBranch(fx.bizB, 'Tenant B Branch', 'TBB');

    await db.client.query(
      `INSERT INTO public.business_users (business_id, user_id, role, branch_id, is_active)
       VALUES
         ($1::uuid, $2::uuid, 'accountant', NULL, true),
         ($1::uuid, $3::uuid, 'branch_manager', $10::uuid, true),
         ($1::uuid, $4::uuid, 'branch_manager', NULL, true),
         ($1::uuid, $5::uuid, 'viewer', NULL, true),
         ($1::uuid, $6::uuid, 'payroll_manager', NULL, true),
         ($1::uuid, $7::uuid, 'cashier', $10::uuid, true),
         ($1::uuid, $8::uuid, 'asset_manager', NULL, true),
         ($1::uuid, $9::uuid, 'asset_manager', $10::uuid, true),
         ($1::uuid, $11::uuid, 'branch_manager', $12::uuid, true)`,
      [
        fx.bizA,
        fx.accountantA,
        fx.branchMgrHqA,
        fx.branchMgrUnassignedA,
        fx.viewerA,
        fx.payrollMgrA,
        fx.cashierA,
        fx.assetMgrUnassignedA,
        fx.assetMgrHqA,
        fx.branchHqA,
        fx.branchMgrInactiveA,
        fx.branchInactiveA,
      ],
    );

    // Extra edge-case categories in Tenant A: missing GL link, cross-tenant GL link, inactive.
    const acctA1516 = String(
      (await db.client.query(`SELECT id FROM public.accounts WHERE business_id=$1 AND code='1516' LIMIT 1`, [fx.bizA])).rows[0].id,
    );
    const acctA1525 = String(
      (await db.client.query(`SELECT id FROM public.accounts WHERE business_id=$1 AND code='1525' LIMIT 1`, [fx.bizA])).rows[0].id,
    );
    const acctB6805 = String(
      (await db.client.query(`SELECT id FROM public.accounts WHERE business_id=$1 AND code='6805' LIMIT 1`, [fx.bizB])).rows[0].id,
    );

    fx.catUnlinkedId = String(
      (await db.client.query(
        `INSERT INTO public.asset_categories
           (business_id, name, is_active, is_depreciable, depreciation_method, useful_life_years, residual_percent,
            asset_account_id, accumulated_dep_account_id, dep_expense_account_id)
         VALUES ($1, 'Unlinked Equipment', true, true, 'straight_line', 5, 0, $2, $3, NULL) RETURNING id`,
        [fx.bizA, acctA1516, acctA1525],
      )).rows[0].id,
    );
    fx.catCrossTenantAcctId = String(
      (await db.client.query(
        `INSERT INTO public.asset_categories
           (business_id, name, is_active, is_depreciable, depreciation_method, useful_life_years, residual_percent,
            asset_account_id, accumulated_dep_account_id, dep_expense_account_id)
         VALUES ($1, 'Cross Tenant GL Cat', true, true, 'straight_line', 5, 0, $2, $3, $4) RETURNING id`,
        [fx.bizA, acctA1516, acctA1525, acctB6805],
      )).rows[0].id,
    );
    fx.catInactiveId = String(
      (await db.client.query(
        `INSERT INTO public.asset_categories
           (business_id, name, is_active, is_depreciable, depreciation_method, useful_life_years, residual_percent,
            asset_account_id, accumulated_dep_account_id, dep_expense_account_id)
         VALUES ($1, 'Retired Category', false, true, 'straight_line', 5, 0, $2, $3, $4) RETURNING id`,
        [fx.bizA, acctA1516, acctA1525, acctB6805],
      )).rows[0].id,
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

test(
  meta(
    'FA.IMP.PRIVILEGES_AND_IDEMPOTENCY',
    'Only authenticated may execute import_fixed_assets_batch (not PUBLIC, anon, or service_role); migration is idempotent',
  ),
  async () => {
    ready();
    const { rows } = await db.client.query(
      `SELECT
         p.prosecdef,
         EXISTS (
           SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
           WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
         ) AS public_exec,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_exec
       FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.import_fixed_assets_batch(uuid,jsonb)')`,
    );
    expect(rows[0]).toEqual({
      prosecdef: true,
      public_exec: false,
      anon_exec: false,
      auth_exec: true,
      svc_exec: false,
    });

    const sampleRow: FixedAssetRpcRow[] = [
      {
        row_number: 2,
        asset_number: 'PRIV-1',
        name: 'Denied',
        category: 'Computer Equipment',
        branch: 'HQ',
        acquisition_date: '2025-01-01',
        acquisition_cost: '100',
        residual_value: '',
        useful_life_years: '',
        depreciation_method: '',
        accumulated_depreciation: '',
        location: '',
        serial_number: '',
      },
    ];
    expect((await attemptImportCode('anon', null, fx.bizA, sampleRow)).code).toBe('42501');
    expect((await attemptImportCode('service_role', null, fx.bizA, sampleRow)).code).toBe('42501');
    expect((await attemptImportCode('authenticated', null, fx.bizA, sampleRow)).code).toBe('42501');

    // Re-applying 20270304000000 is idempotent.
    await db.client.query(migrationSql);
    expect(await countAssets(db.client)).toBe(0);
  },
);

test(
  meta(
    'FA.IMP.REPO_SHAPE_AND_PROD_SHAPE',
    'Round-trips the actual downloaded template (1 valid asset) on BOTH repository fixed_assets shape and production fixed_assets shape (GENERATED ALWAYS net_book_value & depreciable_amount, uuid created_by, date depreciation_start_date, int4 useful_life_years)',
  ),
  async () => {
    ready();
    const header = downloadedTemplateHeader();
    const parsed = parseFixedAssetCsv(
      [
        header,
        csvRow({
          asset_number: 'SHAPE-1',
          name: 'Shape Laptop',
          category: 'Computer Equipment',
          branch: 'Head Office',
          acquisition_date: '2025-06-15',
          acquisition_cost: '1,250,000.50',
          residual_value: '50,000.00',
          useful_life_years: '4',
          depreciation_method: 'straight_line',
          accumulated_depreciation: '200,000.50',
          location: 'Desk 4',
          serial_number: 'SN-SH-4',
        }),
      ].join('\n'),
    );
    const rpcRows: FixedAssetRpcRow[] = parsed.rows.map((r) => ({
      row_number: r.rowNumber,
      asset_number: r.data.asset_number ?? '',
      name: r.data.name ?? '',
      category: r.data.category ?? '',
      branch: r.data.branch ?? '',
      acquisition_date: r.data.acquisition_date ?? '',
      acquisition_cost: r.data.acquisition_cost ?? '',
      residual_value: r.data.residual_value ?? '',
      useful_life_years: r.data.useful_life_years ?? '',
      depreciation_method: r.data.depreciation_method ?? '',
      accumulated_depreciation: r.data.accumulated_depreciation ?? '',
      location: r.data.location ?? '',
      serial_number: r.data.serial_number ?? '',
    }));

    // 1. Repository/staging fixed_assets column shape (rolled back via asRole).
    const repoRes = await callImport(fx.accountantA, fx.bizA, rpcRows, { commit: false });
    expect(repoRes.status).toBe('imported');
    expect(repoRes.inserted_count).toBe(1);
    expect(await countAssets(db.client, fx.bizA)).toBe(0);

    // 2. Rebuild fixed_assets to exact production column shape for all remaining probes.
    await rebuildFixedAssetsToProductionShape(db.client);
    const genCheck = (
      await db.client.query(
        `SELECT column_name, udt_name, is_generated
         FROM information_schema.columns
         WHERE table_schema='public' AND table_name='fixed_assets'
           AND column_name IN ('net_book_value','depreciable_amount','created_by','depreciation_start_date','useful_life_years')
         ORDER BY column_name`,
      )
    ).rows;
    expect(genCheck).toEqual([
      { column_name: 'created_by', udt_name: 'uuid', is_generated: 'NEVER' },
      { column_name: 'depreciable_amount', udt_name: 'numeric', is_generated: 'ALWAYS' },
      { column_name: 'depreciation_start_date', udt_name: 'date', is_generated: 'NEVER' },
      { column_name: 'net_book_value', udt_name: 'numeric', is_generated: 'ALWAYS' },
      { column_name: 'useful_life_years', udt_name: 'int4', is_generated: 'NEVER' },
    ]);

    const prodRes = await callImport(fx.accountantA, fx.bizA, rpcRows, { commit: true });
    expect(prodRes.status).toBe('imported');
    expect(prodRes.inserted_count).toBe(1);
    expect(prodRes.inserted_ids).toHaveLength(1);

    const saved = (
      await db.client.query(
        `SELECT fa.*, fa.acquisition_date::date::text AS acq_date_iso,
                fa.depreciation_start_date::date::text AS dep_start_iso,
                ac.name AS cat_name, a_cost.code AS cost_code, a_acc.code AS acc_code, a_exp.code AS exp_code
         FROM public.fixed_assets fa
         JOIN public.asset_categories ac ON ac.id = fa.category_id
         LEFT JOIN public.accounts a_cost ON a_cost.id = fa.asset_account_id
         LEFT JOIN public.accounts a_acc ON a_acc.id = fa.accumulated_dep_account_id
         LEFT JOIN public.accounts a_exp ON a_exp.id = fa.dep_expense_account_id
         WHERE fa.id = $1::uuid`,
        [prodRes.inserted_ids![0]],
      )
    ).rows[0];

    expect(saved.asset_number).toBe('SHAPE-1');
    expect(saved.name).toBe('Shape Laptop');
    expect(saved.cat_name).toBe('Computer Equipment');
    expect(saved.branch_id).toBe(fx.branchHqA);
    expect(saved.is_depreciable).toBe(true);
    expect(saved.status).toBe('active');
    expect(saved.acq_date_iso).toBe('2025-06-15');
    expect(saved.dep_start_iso).toBe('2025-06-15');
    expect(Number(saved.acquisition_cost)).toBe(1250000.5);
    expect(Number(saved.residual_value)).toBe(50000);
    expect(Number(saved.accumulated_depreciation)).toBe(200000.5);
    expect(Number(saved.net_book_value)).toBe(1050000);
    expect(Number(saved.depreciable_amount)).toBe(1200000.5);
    expect(saved.depreciation_method).toBe('straight_line');
    expect(Number(saved.useful_life_years)).toBe(4);
    expect(saved.location).toBe('Desk 4');
    expect(saved.serial_number).toBe('SN-SH-4');
    expect(saved.created_by).toBe(fx.accountantA);
    expect(saved.cost_code).toBe('1516');
    expect(saved.acc_code).toBe('1525');
    expect(saved.exp_code).toBe('6805');

    // Audit chain remains valid after import (verify_audit_chain requires authenticated caller).
    const chain = (
      await db.asRole(
        'authenticated',
        fx.ownerA,
        `SELECT chain_valid, verification_status FROM public.verify_audit_chain($1::uuid, NULL)`,
        [fx.bizA],
      )
    ).rows;
    if (chain.length > 0) {
      expect(chain.every((r: any) => r.chain_valid === true)).toBe(true);
    }

    // Tenant B can still import the exact same asset_number SHAPE-1 (tenant isolation).
    const tenantBRes = await callImport(
      fx.ownerB,
      fx.bizB,
      rpcRows.map((r) => ({ ...r, branch: 'Tenant B Branch' })),
      { commit: true },
    );
    expect(tenantBRes.status).toBe('imported');
    expect(tenantBRes.inserted_count).toBe(1);
    expect(await countAssets(db.client, fx.bizA)).toBe(1);
    expect(await countAssets(db.client, fx.bizB)).toBe(1);
  },
);

test(
  meta(
    'FA.IMP.BATCH_21_AND_LAND_AND_COMMA_MWK',
    'Imports 21 valid synthetic assets through real template parser+validator+RPC, including Land (non-depreciable, NULL accum/exp GL links), reducing_balance with NULL life and 25% category rate, blank lines, and comma-formatted MWK',
  ),
  async () => {
    ready();
    const cats = (
      await db.client.query(`SELECT * FROM public.asset_categories WHERE business_id=$1 AND is_active=true`, [fx.bizA])
    ).rows.map((r: any) => ({
      ...r,
      // node-postgres returns PG numeric as string; PostgREST returns JSON numbers.
      useful_life_years: r.useful_life_years == null ? null : Number(r.useful_life_years),
      mra_depreciation_rate: r.mra_depreciation_rate == null ? null : Number(r.mra_depreciation_rate),
      residual_percent: r.residual_percent == null ? null : Number(r.residual_percent),
    })) as FixedAssetCategoryRef[];
    const branches = (
      await db.client.query(`SELECT * FROM public.branches WHERE business_id=$1 AND is_active=true AND deleted_at IS NULL`, [fx.bizA])
    ).rows as FixedAssetBranchRef[];

    const header = downloadedTemplateHeader();
    const cycle = ['Buildings', 'Plant & Machinery', 'Motor Vehicles', 'Office Furniture', 'Computer Equipment', 'Software'];
    const lines = [header];
    for (let i = 0; i < 21; i++) {
      if (i === 5) lines.push(''); // blank line at row 7
      const num = `B21-${String(i + 1).padStart(3, '0')}`;
      if (i === 20) {
        lines.push(
          csvRow({
            asset_number: num,
            name: 'Freehold Parcel 21',
            category: 'Land',
            branch: 'HQ',
            acquisition_date: '2024-03-01',
            acquisition_cost: 'MWK 98,765,432,109.75',
            residual_value: '0',
            useful_life_years: '',
            depreciation_method: '',
            accumulated_depreciation: '0',
            location: 'Area 10',
            serial_number: 'TITLE-21',
          }),
        );
      } else {
        const cat = cycle[i % cycle.length];
        lines.push(
          csvRow({
            asset_number: num,
            name: `Asset Item ${i + 1}`,
            category: cat,
            branch: i % 3 === 0 ? 'Head Office' : i % 3 === 1 ? 'LLW' : '',
            acquisition_date: '2025-01-15',
            acquisition_cost: '1,234,567.89',
            residual_value: '34,567.89',
            useful_life_years: '',
            depreciation_method: '',
            accumulated_depreciation: '100,000.00',
            location: `Loc ${i + 1}`,
            serial_number: `SN-${i + 1}`,
          }),
        );
      }
    }

    const parsed = parseFixedAssetCsv(`\uFEFF${lines.join('\r\n')}`);
    const validated = validateFixedAssetCsv(parsed, {
      categories: cats,
      branches,
      role: 'accountant',
      membershipBranchId: null,
      existingAssetNumbers: ['SHAPE-1'],
    });
    expect(validated.canImport).toBe(true);
    expect(validated.validRows).toHaveLength(21);
    expect(validated.validRows[5].rowNumber).toBe(8); // blank line at 7 preserved

    const before = await countAssets(db.client, fx.bizA);
    const res = await callImport(
      fx.accountantA,
      fx.bizA,
      validated.validRows.map((r) => r.rpcRow),
      { commit: true },
    );
    expect(res.status).toBe('imported');
    expect(res.inserted_count).toBe(21);
    expect(await countAssets(db.client, fx.bizA)).toBe(before + 21);

    // Check Land row
    const land = (
      await db.client.query(
        `SELECT fa.is_depreciable, fa.useful_life_years, fa.depreciation_rate, fa.acquisition_cost,
                fa.accumulated_depreciation, fa.net_book_value, fa.accumulated_dep_account_id,
                fa.dep_expense_account_id, a.code AS asset_code
         FROM public.fixed_assets fa
         JOIN public.accounts a ON a.id = fa.asset_account_id
         WHERE fa.business_id=$1 AND fa.asset_number='B21-021'`,
        [fx.bizA],
      )
    ).rows[0];
    expect(land).toMatchObject({
      is_depreciable: false,
      useful_life_years: null,
      depreciation_rate: null,
      accumulated_dep_account_id: null,
      dep_expense_account_id: null,
      asset_code: '1511',
    });
    expect(String(land.acquisition_cost)).toBe('98765432109.75');
    expect(Number(land.accumulated_depreciation)).toBe(0);
    expect(String(land.net_book_value)).toBe('98765432109.75');

    // Check Motor Vehicles (reducing_balance, NULL useful_life_years, 25% mra_depreciation_rate, GL 1513/1522/6802)
    const mv = (
      await db.client.query(
        `SELECT fa.depreciation_method::text, fa.useful_life_years, fa.depreciation_rate, fa.branch_id,
                a1.code AS c1, a2.code AS c2, a3.code AS c3
         FROM public.fixed_assets fa
         JOIN public.accounts a1 ON a1.id = fa.asset_account_id
         JOIN public.accounts a2 ON a2.id = fa.accumulated_dep_account_id
         JOIN public.accounts a3 ON a3.id = fa.dep_expense_account_id
         WHERE fa.business_id=$1 AND fa.asset_number='B21-003'`,
        [fx.bizA],
      )
    ).rows[0];
    expect(mv.depreciation_method).toBe('reducing_balance');
    expect(mv.useful_life_years).toBeNull();
    expect(Number(mv.depreciation_rate)).toBe(25);
    expect(mv.branch_id).toBeNull(); // blank branch -> org-wide NULL
    expect([mv.c1, mv.c2, mv.c3]).toEqual(['1513', '1522', '6802']);
  },
);

test(
  meta(
    'FA.IMP.MIXED_INVALID_ZERO_WRITES',
    'Mixed invalid batch (bypassing client validation directly into RPC) returns all exact row numbers, inserts zero rows, creates zero categories, and appends zero audit_log entries',
  ),
  async () => {
    ready();
    const assetsBefore = await countAssets(db.client, fx.bizA);
    const auditBefore = await countAudit(db.client, fx.bizA);
    const catsBefore = Number(
      (await db.client.query(`SELECT count(*)::int AS n FROM public.asset_categories WHERE business_id=$1`, [fx.bizA])).rows[0].n,
    );

    const rows: FixedAssetRpcRow[] = [
      { row_number: 2, asset_number: 'MIX-OK', name: 'Valid One', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '500,000', residual_value: '0', useful_life_years: '3', depreciation_method: 'straight_line', accumulated_depreciation: '0', location: '', serial_number: '' },
      { row_number: 4, asset_number: '', name: 'No Num', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 6, asset_number: 'MIX-DATE', name: 'Bad Date', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-02-30', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 8, asset_number: 'MIX-COST', name: 'Bad Cost', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '1,23', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 10, asset_number: 'MIX-CAT', name: 'No Cat', category: 'Invented', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 12, asset_number: 'MIX-INACT-CAT', name: 'Inactive Cat', category: 'Retired Category', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 14, asset_number: 'MIX-NOGL', name: 'Missing GL', category: 'Unlinked Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 16, asset_number: 'MIX-XGL', name: 'Cross-Tenant GL', category: 'Cross Tenant GL Cat', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 18, asset_number: 'MIX-BR', name: 'Unknown Branch', category: 'Computer Equipment', branch: 'Mars', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 20, asset_number: 'MIX-INACT-BR', name: 'Inactive Branch', category: 'Computer Equipment', branch: 'OLD', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 22, asset_number: 'MIX-DEL-BR', name: 'Deleted Branch', category: 'Computer Equipment', branch: 'DEL', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 24, asset_number: 'MIX-XBR', name: 'Tenant B Branch', category: 'Computer Equipment', branch: 'TBB', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 26, asset_number: ' mix-ok ', name: 'In-file Dup', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 28, asset_number: ' shape-1 ', name: 'Existing Dup', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '100', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 30, asset_number: 'MIX-LAND', name: 'Land Bad', category: 'Land', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '1000', residual_value: '', useful_life_years: '5', depreciation_method: 'reducing_balance', accumulated_depreciation: '10', location: '', serial_number: '' },
      { row_number: 32, asset_number: 'MIX-LIFE', name: 'Fractional Life', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '1000', residual_value: '', useful_life_years: '3.5', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
      { row_number: 34, asset_number: 'MIX-ACC', name: 'Excess Accum Dep', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '1000', residual_value: '200', useful_life_years: '3', depreciation_method: '', accumulated_depreciation: '900', location: '', serial_number: '' },
    ];

    const res = await callImport(fx.accountantA, fx.bizA, rows, { commit: true });
    expect(res.status).toBe('rejected');
    expect(res.inserted_count).toBe(0);
    const errorRows = new Set(res.errors.map((e) => e.row));
    for (const expectedRow of [4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34]) {
      expect(errorRows.has(expectedRow), `missing error for row ${expectedRow}`).toBe(true);
    }
    expect(res.errors.some((e) => e.row === 26 && e.message.includes('row 2'))).toBe(true);
    expect(res.errors.some((e) => e.row === 16 && e.code === 'CATEGORY_GL_LINKS_MISSING')).toBe(true);

    // Zero writes, zero invented categories, zero audit entries!
    expect(await countAssets(db.client, fx.bizA)).toBe(assetsBefore);
    expect(await countAudit(db.client, fx.bizA)).toBe(auditBefore);
    const catsAfter = Number(
      (await db.client.query(`SELECT count(*)::int AS n FROM public.asset_categories WHERE business_id=$1`, [fx.bizA])).rows[0].n,
    );
    expect(catsAfter).toBe(catsBefore);
  },
);

test(
  meta(
    'FA.IMP.DB_CONSTRAINT_ROLLBACK',
    'When a database constraint/trigger rejects row 2 of a 2-row batch during INSERT, row 1 and all audit_log entries roll back completely with a safe message',
  ),
  async () => {
    ready();
    const assetsBefore = await countAssets(db.client, fx.bizA);
    const auditBefore = await countAudit(db.client, fx.bizA);

    await db.client.query(`
      CREATE OR REPLACE FUNCTION public._tmp_fail_second_asset()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.name = 'FORCE_CONSTRAINT_FAIL' THEN
          RAISE EXCEPTION 'raw secret internal constraint name_xyz' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER trg_tmp_fail_second_asset
      BEFORE INSERT ON public.fixed_assets
      FOR EACH ROW EXECUTE FUNCTION public._tmp_fail_second_asset();
    `);

    try {
      const attempt = await attemptImportCode('authenticated', fx.accountantA, fx.bizA, [
        { row_number: 2, asset_number: 'RB-1', name: 'Should Roll Back', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '500000', residual_value: '0', useful_life_years: '3', depreciation_method: 'straight_line', accumulated_depreciation: '0', location: '', serial_number: '' },
        { row_number: 3, asset_number: 'RB-2', name: 'FORCE_CONSTRAINT_FAIL', category: 'Computer Equipment', branch: 'HQ', acquisition_date: '2025-05-01', acquisition_cost: '500000', residual_value: '0', useful_life_years: '3', depreciation_method: 'straight_line', accumulated_depreciation: '0', location: '', serial_number: '' },
      ]);
      expect(attempt.code).toBe('23514');
      expect(attempt.message).not.toContain('name_xyz');
      expect(attempt.message).not.toContain('secret');
    } finally {
      await db.client.query(`
        DROP TRIGGER IF EXISTS trg_tmp_fail_second_asset ON public.fixed_assets;
        DROP FUNCTION IF EXISTS public._tmp_fail_second_asset();
      `);
    }

    expect(await countAssets(db.client, fx.bizA)).toBe(assetsBefore);
    expect(await countAudit(db.client, fx.bizA)).toBe(auditBefore);
  },
);

test(
  meta(
    'FA.IMP.TENANT_ROLE_AND_BRANCH_ISOLATION',
    'Enforces 42501 for non-writers, cross-tenant callers, and unassigned branch_manager; enforces DEC-03 branch scoping with no branch-existence oracle',
  ),
  async () => {
    ready();
    const assetsBefore = await countAssets(db.client, fx.bizA);
    const makeRow = (num: string, branch: string): FixedAssetRpcRow[] => [
      { row_number: 2, asset_number: num, name: 'Scope Test', category: 'Computer Equipment', branch, acquisition_date: '2025-05-01', acquisition_cost: '100000', residual_value: '', useful_life_years: '', depreciation_method: '', accumulated_depreciation: '', location: '', serial_number: '' },
    ];

    // Non-writer / cross-tenant / missing-business / unassigned assigned-scope roles -> 42501.
    expect((await attemptImportCode('authenticated', fx.viewerA, fx.bizA, makeRow('S-1', 'HQ'))).code).toBe('42501');
    expect((await attemptImportCode('authenticated', fx.payrollMgrA, fx.bizA, makeRow('S-2', 'HQ'))).code).toBe('42501');
    expect((await attemptImportCode('authenticated', fx.cashierA, fx.bizA, makeRow('S-3', 'HQ'))).code).toBe('42501');
    expect((await attemptImportCode('authenticated', fx.ownerB, fx.bizA, makeRow('S-4', 'HQ'))).code).toBe('42501');
    expect((await attemptImportCode('authenticated', fx.ownerA, '99999999-9999-4999-8999-999999999999', makeRow('S-5', 'HQ'))).code).toBe('42501');
    expect((await attemptImportCode('authenticated', fx.branchMgrUnassignedA, fx.bizA, makeRow('S-6', 'HQ'))).code).toBe('42501');

    // Assigned branch_manager bound to HQ:
    // - blank branch rejected
    const blankRes = await callImport(fx.branchMgrHqA, fx.bizA, makeRow('S-7', ''), { commit: true });
    expect(blankRes.status).toBe('rejected');
    expect(blankRes.errors[0].code).toBe('BRANCH_REQUIRED');

    // - another branch in same org vs unknown branch vs cross-tenant branch -> identical refusal message template!
    const otherRes = await callImport(fx.branchMgrHqA, fx.bizA, makeRow('S-8', 'Lilongwe Branch'), { commit: true });
    const unknownRes = await callImport(fx.branchMgrHqA, fx.bizA, makeRow('S-9', 'NoSuchBranch'), { commit: true });
    const crossRes = await callImport(fx.branchMgrHqA, fx.bizA, makeRow('S-10', 'Tenant B Branch'), { commit: true });
    expect(otherRes.status).toBe('rejected');
    expect(unknownRes.status).toBe('rejected');
    expect(crossRes.status).toBe('rejected');
    expect(otherRes.errors[0].message.replace('Lilongwe Branch', 'X')).toBe(
      unknownRes.errors[0].message.replace('NoSuchBranch', 'X'),
    );
    expect(otherRes.errors[0].message.replace('Lilongwe Branch', 'X')).toBe(
      crossRes.errors[0].message.replace('Tenant B Branch', 'X'),
    );

    // - assigned branch inactive -> rejected with 0 writes
    const inactRes = await callImport(fx.branchMgrInactiveA, fx.bizA, makeRow('S-11', 'OLD'), { commit: true });
    expect(inactRes.status).toBe('rejected');
    expect(inactRes.inserted_count).toBe(0);

    expect(await countAssets(db.client, fx.bizA)).toBe(assetsBefore);

    // - own branch by code -> succeeds!
    const okBm = await callImport(fx.branchMgrHqA, fx.bizA, makeRow('S-12', 'hq'), { commit: true });
    expect(okBm.status).toBe('imported');
    expect(okBm.inserted_count).toBe(1);

    // Legacy role asset_manager: assigned -> bound to HQ; unassigned -> org-wide (can use NULL or LLW).
    const amBoundFail = await callImport(fx.assetMgrHqA, fx.bizA, makeRow('S-13', 'LLW'), { commit: true });
    expect(amBoundFail.status).toBe('rejected');
    const amUnassignedOk = await callImport(fx.assetMgrUnassignedA, fx.bizA, [
      ...makeRow('S-14', ''),
      { ...makeRow('S-15', 'LLW')[0], row_number: 3 },
    ], { commit: true });
    expect(amUnassignedOk.status).toBe('imported');
    expect(amUnassignedOk.inserted_count).toBe(2);
  },
);

test(
  meta(
    'FA.IMP.DUPLICATE_AND_CONCURRENT_SUBMISSION',
    'Sequential duplicate upload, concurrent overlapping RPC calls across two real PostgreSQL connections, and direct-INSERT-vs-RPC race never create duplicates and never commit partial batches',
  ),
  async () => {
    ready();
    const assetsBefore = await countAssets(db.client, fx.bizA);
    const makeRow = (num: string, rowNumber = 2): FixedAssetRpcRow => ({
      row_number: rowNumber,
      asset_number: num,
      name: `Asset ${num}`,
      category: 'Computer Equipment',
      branch: 'HQ',
      acquisition_date: '2025-05-01',
      acquisition_cost: '150,000',
      residual_value: '0',
      useful_life_years: '3',
      depreciation_method: 'straight_line',
      accumulated_depreciation: '0',
      location: '',
      serial_number: '',
    });

    // 1. Sequential duplicate upload (case + whitespace variation) -> 0 writes.
    const dupRes = await callImport(fx.accountantA, fx.bizA, [makeRow(' s-12 ', 2), makeRow('FRESH-1', 3)], { commit: true });
    expect(dupRes.status).toBe('rejected');
    expect(dupRes.inserted_count).toBe(0);
    expect(dupRes.errors).toEqual([
      expect.objectContaining({ row: 2, code: 'DUPLICATE_ASSET_NUMBER' }),
    ]);
    expect(await countAssets(db.client, fx.bizA)).toBe(assetsBefore);

    // 2. True concurrent overlapping RPC submissions over 2 separate PG connections.
    const c2 = await db.createSecondClient();
    const batch1 = [makeRow('RACE-A', 2), makeRow('RACE-SHARED', 3)];
    const batch2 = [makeRow('RACE-SHARED', 2), makeRow('RACE-B', 3)];
    try {
      await db.beginAsRole('authenticated', fx.ownerA);
      const r1 = (
        await db.client.query(`SELECT public.import_fixed_assets_batch($1::uuid, $2::jsonb) AS result`, [
          fx.bizA,
          JSON.stringify(batch1),
        ])
      ).rows[0].result;
      expect(r1.status).toBe('imported');

      // Start second overlapping call on c2 while tx1 holds the advisory lock.
      const r2Promise = c2.commitAsRole(
        'authenticated',
        fx.accountantA,
        `SELECT public.import_fixed_assets_batch($1::uuid, $2::jsonb) AS result`,
        [fx.bizA, JSON.stringify(batch2)],
      );

      // Commit tx1 so tx2 proceeds and sees RACE-SHARED.
      await new Promise((r) => setTimeout(r, 80));
      await db.commitTx();
      const r2 = (await r2Promise).rows[0].result;
      expect(r2.status).toBe('rejected');
      expect(r2.inserted_count).toBe(0);
      expect(r2.errors[0]).toMatchObject({ row: 2, code: 'DUPLICATE_ASSET_NUMBER' });

      // Exactly 2 rows committed (RACE-A and RACE-SHARED); RACE-B must NOT exist!
      const raceRows = (
        await db.client.query(
          `SELECT asset_number FROM public.fixed_assets WHERE business_id=$1 AND asset_number LIKE 'RACE-%' ORDER BY 1`,
          [fx.bizA],
        )
      ).rows.map((r: any) => r.asset_number);
      expect(raceRows).toEqual(['RACE-A', 'RACE-SHARED']);

      // 3. Direct INSERT (no advisory lock) holding uncommitted DIR-SHARED while RPC imports [DIR-NEW, DIR-SHARED].
      const compCatId = String(
        (await db.client.query(`SELECT id FROM public.asset_categories WHERE business_id=$1 AND name='Computer Equipment'`, [fx.bizA])).rows[0].id,
      );
      await db.beginAsRole('authenticated', fx.ownerA);
      await db.client.query(
        `INSERT INTO public.fixed_assets
           (business_id, asset_number, name, category_id, branch_id, is_depreciable, status,
            acquisition_date, acquisition_cost, residual_value, depreciation_method, useful_life_years,
            depreciation_start_date, accumulated_depreciation, is_active, created_by)
         VALUES ($1, 'DIR-SHARED', 'Direct', $2, $3, true, 'active', '2025-05-01', 100, 0,
                 'straight_line', 3, '2025-05-01', 0, true, $4)`,
        [fx.bizA, compCatId, fx.branchHqA, fx.ownerA],
      );

      const rpcRacePromise = c2
        .commitAsRole(
          'authenticated',
          fx.accountantA,
          `SELECT public.import_fixed_assets_batch($1::uuid, $2::jsonb) AS result`,
          [fx.bizA, JSON.stringify([makeRow('DIR-NEW', 2), makeRow('DIR-SHARED', 3)])],
        )
        .then(() => ({ code: null as string | null }))
        .catch((e: any) => ({ code: String(e?.code ?? 'unknown') }));

      await new Promise((r) => setTimeout(r, 80));
      await db.commitTx();
      const rpcRace = await rpcRacePromise;
      expect(rpcRace.code).toBe('23505');

      const dirRows = (
        await db.client.query(
          `SELECT asset_number FROM public.fixed_assets WHERE business_id=$1 AND asset_number LIKE 'DIR-%' ORDER BY 1`,
          [fx.bizA],
        )
      ).rows.map((r: any) => r.asset_number);
      expect(dirRows).toEqual(['DIR-SHARED']);
    } finally {
      await db.rollbackTx();
      await c2.close();
    }

    expect(await countAssets(db.client, fx.bizA)).toBe(assetsBefore + 3);
  },
);
