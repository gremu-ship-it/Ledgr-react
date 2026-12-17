/**
 * Phase C — Default onboarding provisioning & `seed_new_business` ACL release
 * evidence (isolated disposable PostgreSQL 17 layer).
 *
 * Verifies migration `20270305000000_restore_seed_defaults_and_revoke_auth.sql`:
 *   1. New standard (`GENERAL`) business gets 10 MRA `tax_configurations`,
 *      4 FY `2026/27` `paye_bands`, 1 default `Main Warehouse` (`MAIN`), and
 *      7 standard `asset_categories` inside `create_business_with_owner`.
 *   2. New `MANUFACTURING` and `CONSTRUCTION` businesses defer `Main Warehouse`
 *      during `create_business_with_owner` (so their dedicated provisioning RPCs
 *      create their own single default location with zero conflicts).
 *   3. Idempotent re-run of `20270305000000` backfills zero-row active
 *      businesses without duplicating, preserves customized businesses, and
 *      skips soft-deleted businesses.
 *   4. `seed_new_business(jsonb)` (and a synthetic legacy `seed_new_business(uuid)`
 *      overload matching production) revokes EXECUTE from `PUBLIC`, `anon`, and
 *      `authenticated` while preserving `service_role`; private `_ledgr_seed_*`
 *      helpers grant EXECUTE to neither `PUBLIC`, `anon`, `authenticated`, nor
 *      `service_role`.
 *   5. `verify_audit_chain` remains valid for every newly provisioned business.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect } from 'vitest';
import { createDatabaseFixture } from './database.mjs';
import { Blocked, evidenceSuite, safeError } from './evidence';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATION_FILE = '20270305000000_restore_seed_defaults_and_revoke_auth.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_FILE}`;
const LAYER =
  'Isolated PostgreSQL 17 full migration replay (incl. 20270305000000); synthetic businesses & JWT-claimed roles; zero customer data; not PostgREST HTTP.';

const test = evidenceSuite('seed-defaults-provisioning');
const meta = (id: string, expected: string) => ({
  id,
  expected,
  remediation: 'PHASE-C-SEED-DEFAULTS',
  source: MIGRATION_PATH,
  layer: LAYER,
});

let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
let replayError = '';
let migrationSql = '';

const USERS = {
  general: '33333333-3333-4333-8333-333333333301',
  mfg: '33333333-3333-4333-8333-333333333302',
  const_: '33333333-3333-4333-8333-333333333303',
  custom: '33333333-3333-4333-8333-333333333304',
  deleted: '33333333-3333-4333-8333-333333333305',
};

const ready = () => {
  if (replayError) throw new Blocked(`Migration replay failed: ${replayError}`);
};

async function createUser(id: string, email: string) {
  await db.client.query(
    `INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2) ON CONFLICT (id) DO NOTHING`,
    [id, email],
  );
}

async function createBiz(userId: string, name: string, operatingModels: string[] = []): Promise<string> {
  const res = await db.commitAsRole(
    'authenticated',
    userId,
    `SELECT public.create_business_with_owner(
       $1, $1, NULL, NULL, NULL, false, 'MWK', '07-01', 'Africa/Blantyre',
       NULL, NULL, 'Malawi', NULL, NULL, NULL, 'INV', 'EXP', 'PAY',
       'FOR_PROFIT', $2::text[]
     ) AS id`,
    [name, operatingModels],
  );
  return String(res.rows[0].id);
}

beforeAll(async () => {
  migrationSql = await readFile(resolve(root, MIGRATION_PATH), 'utf8');
  try {
    db = await createDatabaseFixture();
    await createUser(USERS.general, 'phasec-gen@example.test');
    await createUser(USERS.mfg, 'phasec-mfg@example.test');
    await createUser(USERS.const_, 'phasec-const@example.test');
    await createUser(USERS.custom, 'phasec-custom@example.test');
    await createUser(USERS.deleted, 'phasec-del@example.test');
  } catch (err) {
    replayError = safeError(err);
  }
}, 180_000);

afterAll(async () => {
  await db?.cleanup?.();
}, 60_000);

test(
  meta(
    'SEED.ACL.REVOCATION',
    'seed_new_business(jsonb) and a legacy seed_new_business(uuid) overload deny EXECUTE to public/anon/authenticated while preserving service_role; private _ledgr_seed_* helpers deny all four roles',
  ),
  async () => {
    ready();
    const checkPrivs = async (sig: string) =>
      (
        await db.client.query(
          `SELECT
             has_function_privilege('public', $1, 'EXECUTE') AS pub,
             has_function_privilege('anon', $1, 'EXECUTE') AS anon,
             has_function_privilege('authenticated', $1, 'EXECUTE') AS auth,
             has_function_privilege('service_role', $1, 'EXECUTE') AS svc`,
          [sig],
        )
      ).rows[0];

    expect(await checkPrivs('public.seed_new_business(jsonb)')).toEqual({
      pub: false,
      anon: false,
      auth: false,
      svc: true,
    });

    for (const helper of [
      'public._ledgr_seed_default_tax_configurations(uuid)',
      'public._ledgr_seed_default_paye_bands(uuid)',
      'public._ledgr_seed_default_inventory_location(uuid)',
      'public._ledgr_seed_default_asset_categories(uuid)',
    ]) {
      expect(await checkPrivs(helper)).toEqual({
        pub: false,
        anon: false,
        auth: false,
        svc: false,
      });
    }

    // Authenticated user calling seed_new_business(jsonb) directly fails 42501.
    await expect(
      db.asRole(
        'authenticated',
        USERS.general,
        `SELECT public.seed_new_business('{"business_id":"00000000-0000-0000-0000-000000000001"}'::jsonb)`,
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // Simulate production-only legacy seed_new_business(uuid) overload and
    // re-apply the migration inside a rolled-back transaction.
    await db.client.query('BEGIN');
    try {
      await db.client.query(`
        CREATE OR REPLACE FUNCTION public.seed_new_business(p_business_id uuid)
        RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
        AS $$ BEGIN PERFORM 1; END; $$;
        GRANT EXECUTE ON FUNCTION public.seed_new_business(uuid) TO PUBLIC, anon, authenticated, service_role;
      `);
      await db.client.query(migrationSql);
      expect(await checkPrivs('public.seed_new_business(uuid)')).toEqual({
        pub: false,
        anon: false,
        auth: false,
        svc: true,
      });
    } finally {
      await db.client.query('ROLLBACK');
    }
  },
);

test(
  meta(
    'SEED.SIGNUP.GENERAL',
    'create_business_with_owner for a GENERAL business seeds 10 tax_configurations, 4 FY 2026/27 paye_bands, 1 default Main Warehouse, 7 asset_categories, and keeps audit chain valid',
  ),
  async () => {
    ready();
    const bizId = await createBiz(USERS.general, 'Phase C General Ltd');

    const taxRows = (
      await db.client.query(
        `SELECT tax_code::text AS tax_code, rate::text AS rate,
                employer_rate::text AS employer_rate, employee_rate::text AS employee_rate,
                effective_from::text AS effective_from, is_active
         FROM public.tax_configurations
         WHERE business_id = $1
         ORDER BY tax_code::text`,
        [bizId],
      )
    ).rows;
    expect(taxRows).toHaveLength(10);
    const vatStd = taxRows.find((r: any) => r.tax_code === 'vat_standard');
    expect(Number(vatStd.rate)).toBe(17.5);
    expect(vatStd.effective_from).toBe('2026-01-01');
    expect(vatStd.is_active).toBe(true);
    const tpr = taxRows.find((r: any) => r.tax_code === 'tpr_pension');
    expect(Number(tpr.rate)).toBe(0);
    expect(Number(tpr.employer_rate)).toBe(10);
    expect(Number(tpr.employee_rate)).toBe(5);
    expect(tpr.effective_from).toBe('2011-01-01');
    expect(tpr.is_active).toBe(true);

    const payeRows = (
      await db.client.query(
        `SELECT band_from::text, band_to::text, rate::text, band_label, fiscal_year, effective_from::text
         FROM public.paye_bands
         WHERE business_id = $1
         ORDER BY paye_bands.band_from`,
        [bizId],
      )
    ).rows;
    expect(payeRows).toHaveLength(4);
    expect(payeRows.map((r: any) => Number(r.rate))).toEqual([0, 30, 35, 40]);
    expect(payeRows.every((r: any) => r.fiscal_year === '2026/27')).toBe(true);
    expect(payeRows.every((r: any) => r.effective_from === '2025-12-30')).toBe(true);

    const locRows = (
      await db.client.query(
        `SELECT name, code, is_default, is_active FROM public.inventory_locations WHERE business_id = $1`,
        [bizId],
      )
    ).rows;
    expect(locRows).toEqual([
      { name: 'Main Warehouse', code: 'MAIN', is_default: true, is_active: true },
    ]);

    const catCount = Number(
      (
        await db.client.query(
          `SELECT count(*)::int AS n FROM public.asset_categories WHERE business_id = $1`,
          [bizId],
        )
      ).rows[0].n,
    );
    expect(catCount).toBe(7);

    const auditRows = (
      await db.asRole(
        'authenticated',
        USERS.general,
        `SELECT chain_valid FROM public.verify_audit_chain($1::uuid)`,
        [bizId],
      )
    ).rows;
    expect(auditRows.every((r: any) => r.chain_valid === true)).toBe(true);
  },
);

test(
  meta(
    'SEED.SIGNUP.DEFER_WAREHOUSE',
    'MANUFACTURING and CONSTRUCTION businesses receive tax_configurations and paye_bands on signup while deferring Main Warehouse so their provisioning RPCs own the single default location',
  ),
  async () => {
    ready();
    const mfgBiz = await createBiz(USERS.mfg, 'Phase C Mfg Ltd', ['MANUFACTURING']);
    const constBiz = await createBiz(USERS.const_, 'Phase C Build Ltd', ['CONSTRUCTION']);

    for (const bizId of [mfgBiz, constBiz]) {
      const counts = (
        await db.client.query(
          `SELECT
             (SELECT count(*)::int FROM public.tax_configurations WHERE business_id = $1) AS tc,
             (SELECT count(*)::int FROM public.paye_bands WHERE business_id = $1) AS pb,
             (SELECT count(*)::int FROM public.inventory_locations WHERE business_id = $1) AS il,
             (SELECT count(*)::int FROM public.asset_categories WHERE business_id = $1) AS ac`,
          [bizId],
        )
      ).rows[0];
      expect(counts).toEqual({ tc: 10, pb: 4, il: 0, ac: 7 });
    }

    // GUC must be reset to 'off' after the call so subsequent invocations inside
    // the same session are unaffected.
    const guc = (
      await db.client.query(
        `SELECT current_setting('ledgr.defer_default_warehouse', true) AS v`,
      )
    ).rows[0].v;
    expect(guc).not.toBe('on');
  },
);

test(
  meta(
    'SEED.BACKFILL.IDEMPOTENT_AND_NON_DESTRUCTIVE',
    'Re-running 20270305000000 fills zero-row active businesses, preserves customized businesses, and skips soft-deleted businesses without creating duplicates',
  ),
  async () => {
    ready();
    const customBiz = await createBiz(USERS.custom, 'Phase C Custom Ltd');
    const zeroBiz = await createBiz(USERS.custom, 'Phase C Zero Ltd');
    const deletedBiz = await createBiz(USERS.deleted, 'Phase C Deleted Ltd');

    // Strip zeroBiz and deletedBiz down to 0 rows; leave customBiz with 1 custom row each.
    await db.client.query(
      `DELETE FROM public.tax_configurations WHERE business_id = ANY($1::uuid[])`,
      [[customBiz, zeroBiz, deletedBiz]],
    );
    await db.client.query(
      `DELETE FROM public.paye_bands WHERE business_id = ANY($1::uuid[])`,
      [[customBiz, zeroBiz, deletedBiz]],
    );
    await db.client.query(
      `DELETE FROM public.inventory_locations WHERE business_id = ANY($1::uuid[])`,
      [[customBiz, zeroBiz, deletedBiz]],
    );

    await db.client.query(
      `INSERT INTO public.tax_configurations (business_id, tax_code, name, rate, mra_reference, effective_from, is_active)
       VALUES ($1, 'vat_zero'::tax_code, 'Custom Zero', 0, 'Custom ref', '2025-01-01', true)`,
      [customBiz],
    );
    await db.client.query(
      `INSERT INTO public.paye_bands (business_id, band_from, band_to, band_label, rate, fiscal_year, effective_from)
       VALUES ($1, 0, NULL, 'Custom', 15, '2026/27', '2026-01-01')`,
      [customBiz],
    );
    await db.client.query(
      `INSERT INTO public.inventory_locations (business_id, name, code, is_default, is_active)
       VALUES ($1, 'Custom Yard', 'YARD', true, true)`,
      [customBiz],
    );
    await db.client.query(`UPDATE public.businesses SET deleted_at = now() WHERE id = $1`, [
      deletedBiz,
    ]);

    // Re-run migration twice to verify idempotency.
    await db.client.query(migrationSql);
    await db.client.query(migrationSql);

    const tally = async (bizId: string) =>
      (
        await db.client.query(
          `SELECT
             (SELECT count(*)::int FROM public.tax_configurations WHERE business_id = $1) AS tc,
             (SELECT count(*)::int FROM public.paye_bands WHERE business_id = $1) AS pb,
             (SELECT count(*)::int FROM public.inventory_locations WHERE business_id = $1) AS il`,
          [bizId],
        )
      ).rows[0];

    expect(await tally(zeroBiz)).toEqual({ tc: 10, pb: 4, il: 1 });
    expect(await tally(customBiz)).toEqual({ tc: 1, pb: 1, il: 1 });
    expect(await tally(deletedBiz)).toEqual({ tc: 0, pb: 0, il: 0 });
  },
);
