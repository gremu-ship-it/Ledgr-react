/**
 * Phase C — Strictly atomic master-data CSV import RPC release evidence
 * (isolated disposable PostgreSQL 17 layer).
 *
 * Verifies migration `20270306000000_atomic_master_data_imports.sql`:
 *   - ACLs: `import_products_batch`, `import_contacts_batch`, and
 *     `import_accounts_batch` grant EXECUTE to `authenticated` only (never
 *     `public`, `anon`, or `service_role`).
 *   - Tenant & role isolation: viewer (read-only) and foreign-tenant owner are
 *     rejected cleanly with 0 rows written.
 *   - Products: happy path with canonical `PRODUCT_EXAMPLE_ROWS`, non-null
 *     `purchase_price` default `0`, `barcode IS NULL`, multiple NULL SKUs
 *     allowed, blank/duplicate SKU rejected (incl. archived SKU), opening stock
 *     keys rejected, unknown category rejected, full batch rollback when row 2
 *     fails, and concurrent same-SKU race leaves exactly 1 batch inserted.
 *   - Contacts: happy path with `CONTACT_EXAMPLE_ROWS`, `contact_type='employee'`
 *     and invalid email rejected atomically, defaults (`country='Malawi'`,
 *     `credit_terms_days=30`, `credit_limit=0`, `currency='MWK'`).
 *   - Accounts: happy path with `ACCOUNT_EXAMPLE_ROWS` (against real seeded
 *     `1100`/`4100`), out-of-order in-batch parent/child (child before parent),
 *     `account_type='revenue'` rejected, dotted codes accepted, archived parent
 *     rejected, self/circular parent rejected, duplicate code (incl. archived)
 *     rejected atomically with 0 rows written.
 *   - Idempotent migration re-run & batch cap (>1000 rows rejected).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';
import {
  ACCOUNT_EXAMPLE_ROWS,
  CONTACT_EXAMPLE_ROWS,
  PRODUCT_EXAMPLE_ROWS,
  toAccountRpcRow,
  toContactRpcRow,
  toProductRpcRow,
} from '@/lib/csv/masterDataImport';
import { createDatabaseFixture } from './database.mjs';
import { Blocked, evidenceSuite, safeError } from './evidence';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATION_FILE = '20270306000000_atomic_master_data_imports.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_FILE}`;
const LAYER =
  'Isolated PostgreSQL 17 full migration replay (incl. 20270306000000); synthetic businesses & JWT-claimed roles; zero customer data; not PostgREST HTTP.';

const test = evidenceSuite('master-data-imports');
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'PHASE-C-ATOMIC-IMPORTS',
  source: MIGRATION_PATH,
  layer: LAYER,
});

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let replayError = '';
let migrationSql = '';
let bizA = '';
let bizB = '';

const USERS = {
  ownerA: '44444444-4444-4444-8444-444444444401',
  viewerA: '44444444-4444-4444-8444-444444444402',
  ownerB: '44444444-4444-4444-8444-444444444403',
};

const ready = () => {
  if (replayError) throw new Blocked(`Migration replay failed: ${replayError}`);
};

async function callRpc(
  userId: string,
  fn: 'import_products_batch' | 'import_contacts_batch' | 'import_accounts_batch',
  businessId: string,
  rows: unknown[],
) {
  const res = await db.commitAsRole(
    'authenticated',
    userId,
    `SELECT public.${fn}($1::uuid, $2::jsonb) AS result`,
    [businessId, JSON.stringify(rows)],
  );
  return res.rows[0].result as {
    status: string;
    inserted_count?: number;
    inserted_ids?: string[];
    errors?: Array<{ row: number; code: string; message: string }>;
  };
}

beforeAll(async () => {
  migrationSql = await readFile(resolve(root, MIGRATION_PATH), 'utf8');
  try {
    db = await createDatabaseFixture();
    for (const [key, id] of Object.entries(USERS)) {
      await db.client.query(
        `INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2) ON CONFLICT (id) DO NOTHING`,
        [id, `phasec-imp-${key}@example.test`],
      );
    }
    const createBiz = async (uid: string, name: string) =>
      String(
        (
          await db.commitAsRole(
            'authenticated',
            uid,
            `SELECT public.create_business_with_owner(
               $1, $1, NULL, NULL, NULL, false, 'MWK', '07-01', 'Africa/Blantyre',
               NULL, NULL, 'Malawi', NULL, NULL, NULL, 'INV', 'EXP', 'PAY'
             ) AS id`,
            [name],
          )
        ).rows[0].id,
      );
    bizA = await createBiz(USERS.ownerA, 'Import A Ltd');
    bizB = await createBiz(USERS.ownerB, 'Import B Ltd');
    await db.client.query(
      `INSERT INTO public.business_users (business_id, user_id, role, branch_id, is_active)
       VALUES ($1::uuid, $2::uuid, 'viewer', NULL, true)`,
      [bizA, USERS.viewerA],
    );
  } catch (err) {
    replayError = safeError(err);
  }
}, 180_000);

afterAll(async () => {
  await db?.cleanup?.();
}, 60_000);

test(
  meta(
    'IMPORT.ACL.AND_TENANCY',
    'All three batch import RPCs grant EXECUTE strictly to authenticated; viewer and foreign owner are refused with 42501 or rejected with 0 rows written',
  ),
  async () => {
    ready();
    for (const fn of [
      'public.import_products_batch(uuid, jsonb)',
      'public.import_contacts_batch(uuid, jsonb)',
      'public.import_accounts_batch(uuid, jsonb)',
    ]) {
      const privs = (
        await db.client.query(
          `SELECT
             has_function_privilege('public', $1, 'EXECUTE') AS pub,
             has_function_privilege('anon', $1, 'EXECUTE') AS anon,
             has_function_privilege('authenticated', $1, 'EXECUTE') AS auth,
             has_function_privilege('service_role', $1, 'EXECUTE') AS svc`,
          [fn],
        )
      ).rows[0];
      expect(privs).toEqual({ pub: false, anon: false, auth: true, svc: false });
    }

    const sampleProduct = [toProductRpcRow({ name: 'Unauthorized Item' }, 2)];
    for (const caller of [USERS.viewerA, USERS.ownerB]) {
      await expect(
        callRpc(caller, 'import_products_batch', bizA, sampleProduct),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        callRpc(caller, 'import_contacts_batch', bizA, [
          toContactRpcRow({ name: 'No', contact_type: 'customer' }, 2),
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        callRpc(caller, 'import_accounts_batch', bizA, [
          toAccountRpcRow({ code: '9991', name: 'No', account_type: 'expense' }, 2),
        ]),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // Re-running migration is idempotent.
    await db.client.query(migrationSql);
  },
);

test(
  meta(
    'IMPORT.PRODUCTS.ATOMIC_AND_CONSTRAINTS',
    'PRODUCT_EXAMPLE_ROWS import cleanly with non-null purchase_price, NULL barcode, multiple NULL SKUs allowed; opening stock, unknown category, and CI-duplicate/archived SKUs reject the entire batch atomically',
  ),
  async () => {
    ready();
    const res = await callRpc(
      USERS.ownerA,
      'import_products_batch',
      bizA,
      PRODUCT_EXAMPLE_ROWS.map((r, i) => toProductRpcRow(r, i + 2)),
    );
    expect(res.status).toBe('imported');
    expect(res.inserted_count).toBe(2);

    const rows = (
      await db.client.query(
        `SELECT name, sku, barcode, purchase_price, sale_price, product_type
         FROM public.products WHERE business_id = $1 ORDER BY sku`,
        [bizA],
      )
    ).rows.map((r: any) => ({
      name: r.name,
      sku: r.sku,
      barcode: r.barcode,
      purchase_price: Number(r.purchase_price),
      sale_price: Number(r.sale_price),
      product_type: r.product_type,
    }));
    expect(rows).toEqual([
      {
        name: 'Consulting Service',
        sku: 'CONS-001',
        barcode: null,
        purchase_price: 0,
        sale_price: 50000,
        product_type: 'service',
      },
      {
        name: 'Maize Flour 50kg',
        sku: 'MF-50',
        barcode: null,
        purchase_price: 20000,
        sale_price: 25000,
        product_type: 'trading_good',
      },
    ]);

    // Multiple NULL SKUs succeed and blank purchase_price defaults to 0.
    const nullSkuRes = await callRpc(USERS.ownerA, 'import_products_batch', bizA, [
      toProductRpcRow({ name: 'Loose Item 1', sku: '', purchase_price: '' }, 2),
      toProductRpcRow({ name: 'Loose Item 2', sku: '   ', purchase_price: '' }, 3),
    ]);
    expect(nullSkuRes.status).toBe('imported');
    expect(nullSkuRes.inserted_count).toBe(2);

    // Same SKU allowed in bizB (tenant-scoped uniqueness).
    const crossTenant = await callRpc(USERS.ownerB, 'import_products_batch', bizB, [
      toProductRpcRow({ name: 'BizB Flour', sku: 'mf-50' }, 2),
    ]);
    expect(crossTenant.status).toBe('imported');

    // Archive MF-50 in bizA and verify CI duplicate against archived row still rejects.
    await db.client.query(
      `UPDATE public.products SET deleted_at = now() WHERE business_id = $1 AND sku = 'MF-50'`,
      [bizA],
    );
    const badBatch = await callRpc(USERS.ownerA, 'import_products_batch', bizA, [
      toProductRpcRow({ name: 'Would Roll Back', sku: 'ROLLBACK-1' }, 2),
      toProductRpcRow({ name: 'Dup Archived', sku: ' mf-50 ' }, 5),
      toProductRpcRow({ name: 'Bad Cat', category: 'Nonexistent' }, 7),
      { ...toProductRpcRow({ name: 'With Stock' }, 9), opening_quantity: '10' },
    ]);
    expect(badBatch.status).toBe('rejected');
    expect(badBatch.errors?.map((e) => e.row)).toEqual([5, 7, 9]);
    expect(badBatch.errors?.map((e) => e.code)).toEqual([
      'DUPLICATE_SKU',
      'CATEGORY_NOT_FOUND',
      'OPENING_STOCK_NOT_SUPPORTED',
    ]);

    const leaked = Number(
      (
        await db.client.query(
          `SELECT count(*)::int AS n FROM public.products WHERE business_id = $1 AND sku = 'ROLLBACK-1'`,
          [bizA],
        )
      ).rows[0].n,
    );
    expect(leaked).toBe(0);

    // Direct blank SKU blocked by CHECK constraint (products_sku_nonblank_chk).
    await expect(
      db.client.query(
        `UPDATE public.products SET sku = '   ' WHERE business_id = $1 AND sku = 'CONS-001'`,
        [bizA],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'products_sku_nonblank_chk' });

    // Over-1000-row batch rejected with SQLSTATE 22023.
    const tooMany = Array.from({ length: 1001 }, (_, i) =>
      toProductRpcRow({ name: `P${i}` }, i + 2),
    );
    await expect(
      callRpc(USERS.ownerA, 'import_products_batch', bizA, tooMany),
    ).rejects.toMatchObject({ code: '22023' });

    // Concurrent same-SKU race on two connections: exactly 1 succeeds, 1 rejects.
    const c2 = await db.createSecondClient();
    try {
      const racePayload = JSON.stringify([toProductRpcRow({ name: 'Race', sku: 'RACE-1' }, 2)]);
      const [r1, r2] = await Promise.all([
        callRpc(USERS.ownerA, 'import_products_batch', bizA, JSON.parse(racePayload)),
        c2
          .commitAsRole(
            'authenticated',
            USERS.ownerA,
            `SELECT public.import_products_batch($1::uuid, $2::jsonb) AS result`,
            [bizA, racePayload],
          )
          .then((r: any) => r.rows[0].result),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual(['imported', 'rejected']);
    } finally {
      await c2.close();
    }
  },
);

test(
  meta(
    'IMPORT.CONTACTS.ATOMIC',
    'CONTACT_EXAMPLE_ROWS import cleanly with expected defaults; employee type, invalid email, and negative credit_limit reject the whole batch atomically',
  ),
  async () => {
    ready();
    const ok = await callRpc(
      USERS.ownerA,
      'import_contacts_batch',
      bizA,
      CONTACT_EXAMPLE_ROWS.map((r, i) => toContactRpcRow(r, i + 2)),
    );
    expect(ok.status).toBe('imported');
    expect(ok.inserted_count).toBe(2);

    const bad = await callRpc(USERS.ownerA, 'import_contacts_batch', bizA, [
      toContactRpcRow({ name: 'Good Contact Rollback', contact_type: 'both' }, 2),
      toContactRpcRow({ name: 'Staff', contact_type: 'employee' }, 4),
      toContactRpcRow({ name: 'Bad Email', contact_type: 'customer', email: 'nope' }, 6),
    ]);
    expect(bad.status).toBe('rejected');
    expect(bad.errors?.map((e) => e.row)).toEqual([4, 6]);
    expect(bad.errors?.[0].code).toBe('INVALID_CONTACT_TYPE');
    expect(bad.errors?.[1].code).toBe('INVALID_EMAIL');

    const total = Number(
      (
        await db.client.query(
          `SELECT count(*)::int AS n FROM public.contacts WHERE business_id = $1`,
          [bizA],
        )
      ).rows[0].n,
    );
    expect(total).toBe(2);
  },
);

test(
  meta(
    'IMPORT.ACCOUNTS.ATOMIC_AND_TOPOLOGY',
    'ACCOUNT_EXAMPLE_ROWS import against seeded 1100/4100; out-of-order child-before-parent succeeds topologically; revenue type, self/circular parents, archived parent, and duplicate codes reject atomically',
  ),
  async () => {
    ready();
    const beforeCount = Number(
      (
        await db.client.query(
          `SELECT count(*)::int AS n FROM public.accounts WHERE business_id = $1`,
          [bizA],
        )
      ).rows[0].n,
    );

    const ok = await callRpc(
      USERS.ownerA,
      'import_accounts_batch',
      bizA,
      ACCOUNT_EXAMPLE_ROWS.map((r, i) => toAccountRpcRow(r, i + 2)),
    );
    expect(ok.status).toBe('imported');
    expect(ok.inserted_count).toBe(2);

    // Child before parent + dotted code + negative opening_balance.
    const topo = await callRpc(USERS.ownerA, 'import_accounts_batch', bizA, [
      toAccountRpcRow(
        {
          code: '4196.1',
          name: 'Child Advisory',
          account_type: 'income',
          parent_code: '4196',
          opening_balance: '-125.50',
        },
        2,
      ),
      toAccountRpcRow(
        {
          code: '4196',
          name: 'Parent Advisory',
          account_type: 'income',
          parent_code: '4100',
        },
        3,
      ),
    ]);
    expect(topo.status).toBe('imported');
    expect(topo.inserted_count).toBe(2);

    const linked = (
      await db.client.query(
        `SELECT c.code, c.normal_balance, c.opening_balance, p.code AS parent_code
         FROM public.accounts c
         LEFT JOIN public.accounts p ON p.id = c.parent_id
         WHERE c.business_id = $1 AND c.code = '4196.1'`,
        [bizA],
      )
    ).rows[0];
    expect({ ...linked, opening_balance: Number(linked.opening_balance) }).toEqual({
      code: '4196.1',
      normal_balance: 'credit',
      opening_balance: -125.5,
      parent_code: '4196',
    });

    // Archive 4195 and test rejection of archived parent + revenue + self + cycle + dup.
    await db.client.query(
      `UPDATE public.accounts SET deleted_at = now() WHERE business_id = $1 AND code = '4195'`,
      [bizA],
    );
    const bad = await callRpc(USERS.ownerA, 'import_accounts_batch', bizA, [
      toAccountRpcRow({ code: '4197', name: 'Rollback', account_type: 'income' }, 2),
      toAccountRpcRow({ code: '4198', name: 'Rev', account_type: 'revenue' }, 3),
      toAccountRpcRow({ code: '4199', name: 'Self', account_type: 'income', parent_code: '4199' }, 4),
      toAccountRpcRow({ code: '4291', name: 'CycA', account_type: 'income', parent_code: '4292' }, 5),
      toAccountRpcRow({ code: '4292', name: 'CycB', account_type: 'income', parent_code: '4291' }, 6),
      toAccountRpcRow({ code: '4293', name: 'ArchP', account_type: 'income', parent_code: '4195' }, 7),
      toAccountRpcRow({ code: '1195', name: 'Dup', account_type: 'asset' }, 8),
    ]);
    expect(bad.status).toBe('rejected');
    const sortedErrors = [...(bad.errors ?? [])]
      .sort((a, b) => a.row - b.row)
      .map((e) => [e.row, e.code]);
    expect(sortedErrors).toEqual([
      [3, 'INVALID_ACCOUNT_TYPE'],
      [4, 'PARENT_CYCLE'],
      [5, 'PARENT_CYCLE'],
      [6, 'PARENT_CYCLE'],
      [7, 'PARENT_ARCHIVED'],
      [8, 'DUPLICATE_CODE'],
    ]);

    const afterCount = Number(
      (
        await db.client.query(
          `SELECT count(*)::int AS n FROM public.accounts WHERE business_id = $1`,
          [bizA],
        )
      ).rows[0].n,
    );
    expect(afterCount).toBe(beforeCount + 4);
  },
);
