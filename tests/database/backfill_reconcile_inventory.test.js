import getEmbeddedPostgresPaths from '../release/embedded-postgres-paths.cjs';
// R13 legacy-port: configurable local fixture settings are supplied by tests/release/legacy-database-runner.mjs.
// Pre-deploy verification for
// 20270322000000_correct_inventory_backfill_reconciliation.sql.
//
// The Warehouse "Reconcile stock levels" tool calls
// backfill_and_recalculate_inventory(). The corrected RPC must preserve the
// canonical inventory ledger and must not manufacture opening stock or
// overwrite recorded balances to force historical reconciliation.
//
// This harness replays the migrations onto embedded Postgres in the
// production database shape and verifies that the RPC:
//
//   1. backfills eligible missing purchase movements;
//   2. backfills sales only where recorded on-hand quantity and positive,
//      same-location historical inbound cost evidence support the sale;
//   3. leaves unsupported sales unposted and visible in reconciliation;
//   4. never fabricates opening stock or rewrites inventory balances;
//   5. is idempotent and preserves canonical weighted-average costing;
//   6. enforces service-role-only execution and supports the NULL
//      all-businesses form for service_role.
//
// Run: node tests/database/backfill_reconcile_inventory.test.js
// (requires `embedded-postgres` + `pg`, e.g. npm i -D embedded-postgres pg)

import EPkg from 'embedded-postgres';
import { Client } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
// Test-only platform shim: installs production's auth.uid()/auth.role()/auth.jwt()
// bodies. 20270207000001's post-check refuses to run without them, and several
// of these historical suites carried a stub that did not match production.
const { installAuthHelpers, grantAuthAccess, authHelperMismatches } = createRequire(import.meta.url)(process.env.LEDGR_PLATFORM_SHIM);

const EP = EPkg.default ?? EPkg;
const requireFromHere = createRequire(import.meta.url);

/** Extension dir of the Postgres build this process will actually run. */
function extensionDir() {
  return getEmbeddedPostgresPaths().extensionDirectory;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR ?? path.resolve(__dirname, '../../supabase/migrations');
const TARGET = '20270322000000_correct_inventory_backfill_reconciliation.sql';
const ALL_MIGRATIONS = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
const BEFORE_TARGET = ALL_MIGRATIONS.filter((f) => f < TARGET);
const AFTER_TARGET = ALL_MIGRATIONS.filter((f) => f > TARGET);

let pass = 0;
let failures = 0;
const ok = (label) => {
  pass += 1;
  console.log('  PASS', label);
};
const fail = (label, err) => {
  failures += 1;
  console.log('  FAIL', label, '::', (err && (err.message || err)) || '');
};
const check = async (label, fn) => {
  try {
    await fn();
    ok(label);
  } catch (err) {
    fail(label, err);
  }
};
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function teardown(client, pg) {
  try {
    await client.end();
  } catch {
    /* already closed */
  }
  try {
    await pg.stop();
  } catch {
    /* already stopped */
  }
}

/** Boot an embedded Postgres that looks like Supabase (production shape:
 *  quantity_available STORED GENERATED) and replay every migration that ships
 *  before the target. */
async function bootScenario({ name, port, dataDir }) {
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  await PG.initialise();
  await PG.start();
  const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();
  c.on('error', () => {});

  await c.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOLOGIN; END IF;
  END $$; GRANT anon, authenticated, service_role TO authenticator;`);
  // Platform auth helpers come from the shared test-only shim, which installs
  // production's exact bodies. Only the auth.users shape is this suite's own.
  await installAuthHelpers(c);
  await c.query(`CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now());`);
  // The app roles must be able to reach auth from inside RLS policies.
  await grantAuthAccess(c);
  {
    const mismatches = await authHelperMismatches(c);
    if (mismatches.length) throw new Error('platform auth helpers are not production\'s: ' + mismatches.join('; '));
  }
  await c.query(`CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE IF NOT EXISTS storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ select string_to_array(name, '/') $$;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
    GRANT ALL ON storage.objects TO anon, authenticated, service_role;
    GRANT ALL ON storage.buckets TO anon, authenticated, service_role;`);
  const EXT = extensionDir();
  fs.writeFileSync(path.join(EXT, 'pg_cron.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_cron--1.0.sql'), "create schema if not exists cron;\ncreate sequence if not exists cron.jobid_seq;\ncreate table if not exists cron.job (\n  jobid bigint primary key default nextval('cron.jobid_seq'),\n  schedule text not null,\n  command text not null,\n  nodename text default 'localhost',\n  nodeport integer default 5432,\n  database text default current_database(),\n  username text default current_user,\n  active boolean default true,\n  jobname text\n);\ncreate unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;\ncreate or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$\ndeclare v bigint;\nbegin\n  select jobid into v from cron.job where jobname=$1 and username=current_user;\n  if v is null then\n    insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v;\n  else\n    update cron.job set schedule=$2, command=$3 where jobid=v;\n  end if;\n  return v;\nend $$;\ncreate or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$\n  update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1\n$$;\ncreate or replace function cron.unschedule(job_name text) returns boolean language plpgsql as $$ begin delete from cron.job where jobname=$1 and username=current_user; return found; end $$;\ncreate or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1; return found; end $$;\n");
  fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), "create schema if not exists net; create type net.http_response as (status integer, message text, body text); create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;\n");
  await c.query(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net; CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pg_trgm;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;`);
  await c.query('set search_path = "$user", public, extensions');

  // Production carries quantity_available as a STORED generated column; patch
  // the base schema DDL before replaying (same technique as
  // stock_movement_balance_trigger.test.js).
  const base = fs.readFileSync(path.join(MIG_DIR, BEFORE_TARGET[0]), 'utf8');
  const patchedBase = base.replace(
    /quantity_available numeric  -- \[CONVENTION\]/,
    'quantity_available numeric generated always as (quantity_on_hand - quantity_reserved) stored  -- [CONVENTION]',
  );
  assert(patchedBase !== base, 'could not patch the base schema quantity_available column');

  for (const f of BEFORE_TARGET) {
    const sql = f === BEFORE_TARGET[0] ? patchedBase : fs.readFileSync(path.join(MIG_DIR, f), 'utf8');
    try {
      await c.query(sql);
    } catch (err) {
      fail(`replay ${f}`, err.message.split('\n')[0]);
      await teardown(c, PG);
      throw err;
    }
  }
  console.log(`[${name}] replayed ${BEFORE_TARGET.length} migrations (target held back)`);

  const uid = '10000000-0000-0000-0000-000000000001';
  await c.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'owner@t.com','{}')`, [uid]);
  const asUser = async (sql, params) => {
    await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await c.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
    await c.query('set role authenticated');
    try {
      return await c.query(sql, params);
    } finally {
      await c.query('reset role');
    }
  };
  const asService = async (sql, params) => {
    await c.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await c.query(`select set_config('request.jwt.claim.role', 'service_role', false)`);
    await c.query('set role service_role');
    try {
      return await c.query(sql, params);
    } finally {
      await c.query('reset role');
    }
  };
  const biz = (
    await asUser(`select public.create_business_with_owner('Backfill Co','Owner',null,null,null,true,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'INV','EXP','PAY') as id`)
  ).rows[0].id;
  // Reuse the business's existing active default location when the
  // business-creation helper has already created one. Avoid introducing
  // competing default locations into this test fixture.
  let loc = (
    await asUser(
      `select id
         from public.inventory_locations
        where business_id = $1
          and is_active
          and is_default
        order by created_at, id
        limit 1`,
      [biz],
    )
  ).rows[0]?.id;

  if (!loc) {
    loc = (
      await asUser(
        `insert into public.inventory_locations
           (business_id, name, is_default, is_active)
         values ($1, 'Main Warehouse', true, true)
         returning id`,
        [biz],
      )
    ).rows[0].id;
  }

  const product = async (name, sku, purchasePrice, salePrice) =>
    (
      await asUser(
        `insert into public.products (business_id, name, sku, product_type, currency, purchase_price, purchase_tax_code, sale_price, sales_tax_code, track_inventory, is_active)
         values ($1,$2,$3,'goods','MWK',$4,'none',$5,'none',true,true) returning id`,
        [biz, name, sku, purchasePrice, salePrice],
      )
    ).rows[0].id;

  const balanceOf = async (productId) =>
    (
      await asUser(
        `select quantity_on_hand, quantity_available, quantity_reserved, average_cost from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3`,
        [biz, productId, loc],
      )
    ).rows[0];

  return { name, PG, c, asUser, asService, biz, loc, product, balanceOf };
}

(async () => {
  const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54353);

  console.log('\n=== Reconcile stock levels RPC on the production shape (quantity_available GENERATED, canonical delta trigger) ===');
  const s = await bootScenario({
    name: 'production',
    port: PORT,
    dataDir: process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/data-backfill-rpc',
  });

  // ── Fixtures ──────────────────────────────────────────────────────────────
  // W "Widget": an expense and an invoice recorded before tracking existed.
  //   purchase 5 @ 600, then sale 3 — sale must cost at 600 (WAC), NOT at
  //   the 1000 selling price.
  const widget = await s.product('Widget', 'W-1', 600, 1000);
  // G "Ghost": an invoice with NO purchase history anywhere — the sale's units
  //   were never received on the ledger. Must not drive the balance negative.
  const ghost = await s.product('Ghost', 'G-1', 1200, 5000);
  // L "Legacy": real on-hand stock that predates the ledger (10 units, set as
  //   a balance row; only the later sales are movements). The -3 incident row:
  //   rewriting its balance to sum(ledger) is exactly what blew up.
  const legacy = await s.product('Legacy', 'L-1', 600, 1500);
  // D "Done": expense and invoice that already have their movements.
  const done = await s.product('Done', 'D-1', 700, 1500);

  const contact = (
    await s.asUser(
      `insert into public.contacts (business_id, name, contact_type, is_active, wht_exempt) values ($1,'Customer A','customer',true,false) returning id`,
      [s.biz],
    )
  ).rows[0].id;

  const expense = async (number, date, productId, qty, unitPrice, branchId = null) => {
    const e = (
      await s.asUser(
        `insert into public.expenses (business_id, branch_id, expense_number, expense_type, expense_date, status, currency, exchange_rate, rate_is_stale,
           subtotal, discount_percent, total_amount, vat_amount, wht_amount, amount_paid)
         values ($1,$2,$3,'stock',$4,'paid','MWK',1,false,$5,0,$5,0,0,$5) returning id`,
        [s.biz, branchId, number, date, qty * unitPrice],
      )
    ).rows[0].id;
    await s.asUser(
      `insert into public.expense_lines (business_id, expense_id, line_number, description, product_id, quantity, unit_price, line_total, tax_code, tax_rate, tax_amount, discount_percent)
       values ($1,$2,1,'stock in',$3,$4,$5,$6,'none',0,0,0)`,
      [s.biz, e, productId, qty, unitPrice, qty * unitPrice],
    );
    return e;
  };
  const invoice = async (number, date, productId, qty, unitPrice, branchId = null) => {
    await s.c.query('begin');
    try {
      const i = (
        await s.asUser(
          `insert into public.invoices (business_id, branch_id, invoice_number, invoice_type, issue_date, status, contact_id, currency, exchange_rate, rate_is_stale,
             subtotal, discount_percent, discount_amount, taxable_amount, total_amount, vat_amount, wht_amount, amount_paid)
           values ($1,$2,$3,'standard',$4,'paid',$5,'MWK',1,false,$6,0,0,$6,$6,0,0,0) returning id`,
          [s.biz, branchId, number, date, contact, qty * unitPrice],
        )
      ).rows[0].id;
      await s.asUser(
        `insert into public.invoice_lines (business_id, invoice_id, line_number, description, product_id, quantity, unit_price, line_total, tax_code, tax_rate, tax_amount, discount_percent)
         values ($1,$2,1,'goods sold',$3,$4,$5,$6,'none',0,0,0)`,
        [s.biz, i, productId, qty, unitPrice, qty * unitPrice],
      );
      await s.c.query('commit');
      return i;
    } catch (error) {
      await s.c.query('rollback');
      throw error;
    }
  };

  const exp1 = await expense('EXP-1', '2026-07-01', widget, 5, 600); // missing purchase
  await invoice('INV-1', '2026-07-10', widget, 3, 1000); // missing sale
  await invoice('INV-2', '2026-07-15', ghost, 3, 5000); // missing sale, nothing ever received
  await invoice('INV-3', '2026-08-10', legacy, 4, 1500); // missing sale against pre-ledger stock
  const exp2 = await expense('EXP-2', '2026-07-05', done, 2, 700); // already has movements
  const inv4 = await invoice('INV-4', '2026-07-20', done, 1, 1500); // already has movements

  // Legacy product: its on-hand 10 predate the ledger; only the POS sale is a
  // movement (written before any trigger fires, like the -1829 row in the
  // 20260925000001 incident).
  await s.c.query('alter table public.stock_movements disable trigger user');
  await s.asUser(
    `insert into public.stock_movements (business_id, product_id, location_id, movement_type, movement_date, quantity, unit_cost, source_type, reference)
     values ($1,$2,$3,'sale','2026-08-01',-10,600,'pos','POS-HIST')`,
    [s.biz, legacy, s.loc],
  );
  await s.c.query('alter table public.stock_movements enable trigger user');
  // Owner-seeded (s.c): this pre-ledger balance row predates the ledger,
  // and since 20261230115936 authenticated is SELECT-only on
  // inventory_balances, so s.asUser here is permission-denied — and because
  // the throw escaped check(), it left the embedded server running until
  // the runner timeout instead of failing fast.
  await s.c.query(
    `insert into public.inventory_balances (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost, last_movement_at, updated_at)
     values ($1,$2,$3,10,0,600,'2026-08-01',now())`,
    [s.biz, legacy, s.loc],
  );

  // Done product: its movements exist (each applied by the canonical trigger,
  // which also creates the balance row: +2 @ 700, then -1), and the balance
  // already agrees with them.
  await s.asUser(
    `insert into public.stock_movements (business_id, product_id, location_id, movement_type, movement_date, quantity, unit_cost, source_type, source_id, reference)
     values ($1,$2,$3,'purchase','2026-07-05',2,700,'expense',$4,'EXP-2')`,
    [s.biz, done, s.loc, exp2],
  );
  await s.asUser(
    `insert into public.stock_movements (business_id, product_id, location_id, movement_type, movement_date, quantity, unit_cost, source_type, source_id, reference)
     values ($1,$2,$3,'sale','2026-07-20',-1,700,'invoice',$4,'INV-4')`,
    [s.biz, done, s.loc, inv4],
  );

  // Apply the migration under test.
  let applied = null;
  try {
    await s.c.query(fs.readFileSync(path.join(MIG_DIR, TARGET), 'utf8'));
  } catch (err) {
    applied = err;
  }
  await check('the migration applies on the production shape', async () => {
    assert(applied === null, applied && applied.message.split('\n')[0]);
  });
  if (applied !== null) {
    await teardown(s.c, s.PG);
    console.log(`\n${pass} passed, ${failures} failed`);
    process.exitCode = 1;
    return;
  }

  await check('the old rewrite would still violate chk_inventory_balances_on_hand_nonneg (why the RPC must not do it)', async () => {
    let code = null;
    try {
      await s.c.query(
        `update public.inventory_balances ib
            set quantity_on_hand = coalesce((select sum(sm.quantity) from public.stock_movements sm
                 where sm.business_id = ib.business_id and sm.product_id = ib.product_id and sm.location_id = ib.location_id), 0)
          where ib.product_id = $1`,
        [legacy],
      );
    } catch (err) {
      code = err.code;
    }
    assert(code === '23514', `expected SQLSTATE 23514, got ${code} (legacy ledger nets to -10)`);
  });

  // ── The reconcile run ─────────────────────────────────────────────────────
  let result = null;
  await check('the RPC completes through the service-role-only entry point', async () => {
    const { rows } = await s.asService(
      `select * from public.backfill_and_recalculate_inventory($1)`,
      [s.biz],
    );
    assert(rows.length === 1, `expected 1 row, got ${rows.length}`);
    result = rows[0];
  });
  if (result) {
    await check('counts: 1 supported sale + 1 purchase; no adjustments; 1 distinct balance touched', async () => {
      assert(Number(result.sales_backfilled) === 1, `sales=${result.sales_backfilled}`);
      assert(Number(result.purchases_backfilled) === 1, `purchases=${result.purchases_backfilled}`);
      assert(Number(result.adjustments_inserted) === 0, `adjustments=${result.adjustments_inserted}`);
      assert(Number(result.balances_updated) === 1, `balances=${result.balances_updated}`);
    });
  }
  await check('the missing purchase landed as a movement with the expense as its source', async () => {
    const { rows } = await s.asUser(
      `select movement_type, quantity, unit_cost, source_type from public.stock_movements where source_id = $1::text`,
      [exp1],
    );
    assert(rows.length === 1, `movements for EXP-1: ${rows.length}`);
    assert(rows[0].movement_type === 'purchase' && Number(rows[0].quantity) === 5 && Number(rows[0].unit_cost) === 600, JSON.stringify(rows[0]));
  });

  await check('the widget sale was costed at the weighted-average inbound cost (600), not the 1000 selling price', async () => {
    const { rows } = await s.asUser(
      `select quantity, unit_cost from public.stock_movements where source_type='invoice' and product_id=$1 and source_id in (select id::text from public.invoices where invoice_number='INV-1')`,
      [widget],
    );
    assert(rows.length === 1, `movements for INV-1: ${rows.length}`);
    assert(Number(rows[0].quantity) === -3 && Number(rows[0].unit_cost) === 600, JSON.stringify(rows[0]));
    const b = await s.balanceOf(widget);
    assert(Number(b.quantity_on_hand) === 2, `widget on_hand=${b.quantity_on_hand}`);
    assert(Number(b.quantity_available) === 2, `widget available=${b.quantity_available} (generated column in sync)`);
    assert(Number(b.average_cost) === 600, `widget avg=${b.average_cost}`);
  });

  await check('the ghost sale remains unposted; no opening stock is fabricated', async () => {
    const { rows } = await s.asUser(
      `select count(*)::int as n from public.stock_movements where product_id=$1`,
      [ghost],
    );
    assert(rows[0].n === 0, `ghost movements: ${rows[0].n}`);

    const balances = await s.asUser(
      `select count(*)::int as n from public.inventory_balances where business_id=$1 and product_id=$2`,
      [s.biz, ghost],
    );
    assert(balances.rows[0].n === 0, `ghost balance rows: ${balances.rows[0].n}`);
  });

  await check('the legacy balance remains 10 and its unsupported sale is not posted', async () => {
    const b = await s.balanceOf(legacy);
    assert(Number(b.quantity_on_hand) === 10, `legacy on_hand=${b.quantity_on_hand}`);
    assert(Number(b.quantity_available) === 10, `legacy available=${b.quantity_available}`);

    const { rows } = await s.asUser(
      `select quantity, unit_cost from public.stock_movements where source_type='invoice' and product_id=$1`,
      [legacy],
    );
    assert(rows.length === 0, `unexpected legacy invoice movement: ${JSON.stringify(rows)}`);
  });

  await check('reconciliation view classifies Ghost as insufficient stock and Legacy as missing historical cost', async () => {
    const { rows } = await s.asUser(
      `select product_id, quantity_on_hand, quantity_shortfall,
              historical_inbound_average_cost, reconciliation_status
         from public.v_inventory_backfill_reconciliation
        where business_id=$1`,
      [s.biz],
    );

    const ghostRow = rows.find((r) => r.product_id === ghost);
    const legacyRow = rows.find((r) => r.product_id === legacy);

    assert(ghostRow, 'Ghost missing from reconciliation view');
    assert(ghostRow.reconciliation_status === 'insufficient_recorded_stock',
      `Ghost status=${ghostRow.reconciliation_status}`);
    assert(Number(ghostRow.quantity_shortfall) === 3,
      `Ghost shortfall=${ghostRow.quantity_shortfall}`);

    assert(legacyRow, 'Legacy missing from reconciliation view');
    assert(legacyRow.reconciliation_status === 'missing_historical_cost',
      `Legacy status=${legacyRow.reconciliation_status}`);
    assert(Number(legacyRow.quantity_on_hand) === 10,
      `Legacy recorded on-hand=${legacyRow.quantity_on_hand}`);
    assert(Number(legacyRow.quantity_shortfall) === 0,
      `Legacy shortfall=${legacyRow.quantity_shortfall}`);
  });

  await check('the already-reconciled product was left completely untouched', async () => {
    const { rows } = await s.asUser(`select count(*)::int as n from public.stock_movements where product_id=$1`, [done]);
    assert(rows[0].n === 2, `done movements: ${rows[0].n}`);
    const b = await s.balanceOf(done);
    assert(Number(b.quantity_on_hand) === 1 && Number(b.average_cost) === 700, JSON.stringify(b));
  });

  await check('the two unsupported invoice lines remain visible in the missing-line diagnostic', async () => {
    const { rows } = await s.asUser(
      `select count(*)::int as n
         from public.invoices i
         join public.invoice_lines il on il.invoice_id = i.id
         join public.products p on p.id = il.product_id
        where i.business_id=$1
          and i.deleted_at is null
          and p.track_inventory
          and il.quantity > 0
          and not exists (
            select 1
              from public.stock_movements sm
             where sm.business_id=i.business_id
               and sm.source_id::text=i.id::text
               and sm.source_type='invoice'
               and sm.product_id=il.product_id
          )`,
      [s.biz],
    );
    assert(rows[0].n === 2, `still-missing sale lines: ${rows[0].n}`);
  });

  await check('the drift view lists only the legacy product (+20: recorded balance versus pre-ledger POS history), nothing else', async () => {
    // balance 10 − ledger (−10 POS-HIST) = +20. The unsupported invoice sale remains unposted.
    // That is the "leave it alone" shape documented for
    // v_inventory_balance_ledger_drift: history the ledger cannot vouch for.
    const { rows } = await s.asUser(
      `select product_id, difference from public.v_inventory_balance_ledger_drift where business_id=$1 order by difference`,
      [s.biz],
    );
    assert(rows.length === 1, `drift rows: ${JSON.stringify(rows)}`);
    assert(rows[0].product_id === legacy && Number(rows[0].difference) === 20, JSON.stringify(rows[0]));
  });


  // Test-only fault injection for the stock-movement insert exception path.
  // The aaa_ prefix makes this trigger run before production trg_ triggers.
  await s.c.query(`
    CREATE OR REPLACE FUNCTION public._test_backfill_injected_stock_movement_failure()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF NEW.source_type = 'expense'
         AND NEW.source_id::text = TG_ARGV[0] THEN
        RAISE EXCEPTION '%', TG_ARGV[2]
          USING ERRCODE = TG_ARGV[1];
      END IF;

      RETURN NEW;
    END;
    $$;
  `);

  const withInjectedStockMovementFailure = async (
    expenseId,
    sqlState,
    message,
    run,
  ) => {
    try {
      const { rows } = await s.c.query(
        `SELECT format(
           'CREATE TRIGGER aaa_test_backfill_injected_failure
            BEFORE INSERT ON public.stock_movements
            FOR EACH ROW
            EXECUTE FUNCTION public._test_backfill_injected_stock_movement_failure(%L, %L, %L)',
           $1::text, $2::text, $3::text
         ) AS ddl`,
        [expenseId, sqlState, message],
      );

      await s.c.query(rows[0].ddl);
      return await run();
    } finally {
      await s.c.query(
        'DROP TRIGGER IF EXISTS aaa_test_backfill_injected_failure ON public.stock_movements',
      );

      // Remove the test fixture even when trigger creation or the RPC fails.
      const { rows: fixtureRows } = await s.asUser(
        `SELECT product_id
           FROM public.expense_lines
          WHERE expense_id = $1
          LIMIT 1`,
        [expenseId],
      );

      await s.asUser(
        'DELETE FROM public.expense_lines WHERE expense_id = $1',
        [expenseId],
      );

      await s.asUser(
        'DELETE FROM public.expenses WHERE id = $1',
        [expenseId],
      );

      if (fixtureRows[0]?.product_id) {
        await s.asUser(
          'DELETE FROM public.products WHERE id = $1',
          [fixtureRows[0].product_id],
        );
      }
    }
  };

  await check('a second service-role run is a no-op (idempotent; no duplicate movements)', async () => {
    const before = await s.asUser(`select count(*)::int as n from public.stock_movements where business_id=$1`, [s.biz]);
    const { rows } = await s.asService(`select * from public.backfill_and_recalculate_inventory($1)`, [s.biz]);
    assert(Number(rows[0].sales_backfilled) === 0, `sales=${rows[0].sales_backfilled}`);
    assert(Number(rows[0].purchases_backfilled) === 0, `purchases=${rows[0].purchases_backfilled}`);
    assert(Number(rows[0].adjustments_inserted) === 0, `adjustments=${rows[0].adjustments_inserted}`);
    assert(Number(rows[0].balances_updated) === 0, `balances=${rows[0].balances_updated}`);
    const after = await s.asUser(`select count(*)::int as n from public.stock_movements where business_id=$1`, [s.biz]);
    assert(before.rows[0].n === after.rows[0].n, `movements ${before.rows[0].n} -> ${after.rows[0].n}`);
  });


  await check('period-closed 22023 during purchase insert is safely skipped without creating stock', async () => {
    const productId = await s.product(
      'Injected Period Close',
      'INJ-PERIOD',
      500,
      900,
    );

    const expenseId = await expense(
      'INJ-EXP-PERIOD',
      '2026-07-21',
      productId,
      4,
      500,
    );

    await withInjectedStockMovementFailure(
      expenseId,
      '22023',
      'period-closed: simulated concurrent close',
      async () => {
        const { rows } = await s.asService(
          'SELECT * FROM public.backfill_and_recalculate_inventory($1)',
          [s.biz],
        );

        assert(rows.length === 1, `expected one result row, got ${rows.length}`);
      },
    );

    const movements = await s.asUser(
      `SELECT count(*)::int AS n
         FROM public.stock_movements
        WHERE source_type = 'expense'
          AND source_id = $1::text`,
      [expenseId],
    );

    assert(
      movements.rows[0].n === 0,
      `period-closed expense unexpectedly created ${movements.rows[0].n} movements`,
    );

    const balances = await s.asUser(
      `SELECT count(*)::int AS n
         FROM public.inventory_balances
        WHERE business_id = $1 AND product_id = $2`,
      [s.biz, productId],
    );

    assert(
      balances.rows[0].n === 0,
      `period-closed expense unexpectedly created ${balances.rows[0].n} balance rows`,
    );
  });

  await check('unrelated 22023 during purchase insert propagates instead of being swallowed', async () => {
    const productId = await s.product(
      'Injected Unrelated Error',
      'INJ-22023',
      500,
      900,
    );

    const expenseId = await expense(
      'INJ-EXP-22023',
      '2026-07-22',
      productId,
      4,
      500,
    );

    await withInjectedStockMovementFailure(
      expenseId,
      '22023',
      'unrelated injected invalid parameter',
      async () => {
        let caught = null;

        try {
          await s.asService(
            'SELECT * FROM public.backfill_and_recalculate_inventory($1)',
            [s.biz],
          );
        } catch (err) {
          caught = err;
        }

        assert(caught, 'expected the RPC to propagate SQLSTATE 22023');
        assert(caught.code === '22023', `expected 22023, got ${caught.code}`);
        assert(
          caught.message.includes('unrelated injected invalid parameter'),
          `unexpected propagated message: ${caught.message}`,
        );
      },
    );
  });

  await check('23514 check violations during purchase insert propagate instead of being swallowed', async () => {
    const productId = await s.product(
      'Injected Check Violation',
      'INJ-23514',
      500,
      900,
    );

    const expenseId = await expense(
      'INJ-EXP-23514',
      '2026-07-23',
      productId,
      4,
      500,
    );

    await withInjectedStockMovementFailure(
      expenseId,
      '23514',
      'injected stock movement check violation',
      async () => {
        let caught = null;

        try {
          await s.asService(
            'SELECT * FROM public.backfill_and_recalculate_inventory($1)',
            [s.biz],
          );
        } catch (err) {
          caught = err;
        }

        assert(caught, 'expected the RPC to propagate SQLSTATE 23514');
        assert(caught.code === '23514', `expected 23514, got ${caught.code}`);
        assert(
          caught.message.includes('injected stock movement check violation'),
          `unexpected propagated message: ${caught.message}`,
        );
      },
    );
  });

  await s.c.query(
    'DROP FUNCTION IF EXISTS public._test_backfill_injected_stock_movement_failure()',
  );

  await check('branch backfill and reconciliation consistently select the oldest active branch location', async () => {
    const branch = (
      await s.asService(
        `insert into public.branches (business_id, name, code, is_active)
         values ($1, 'Resolver Test Branch', 'RESOLVER-TEST', true)
         returning id`,
        [s.biz],
      )
    ).rows[0].id;

    const locations = (
      await s.asService(
        `insert into public.inventory_locations
           (business_id, branch_id, code, created_at, is_active, is_default, name)
         values
           ($1,$2,'BR-INACTIVE','2026-01-01T00:00:00Z',false,false,'Inactive Branch Location'),
           ($1,$2,'BR-OLDEST','2026-01-02T00:00:00Z',true,false,'Oldest Active Branch Location'),
           ($1,$2,'BR-NEWER','2026-01-03T00:00:00Z',true,false,'Newer Active Branch Location')
         returning id, code`,
        [s.biz, branch],
      )
    ).rows;

    const oldestActive = locations.find((l) => l.code === 'BR-OLDEST')?.id;
    assert(oldestActive, 'oldest active branch location was not created');

    const branchWidget = await s.product('Branch Widget', 'BR-WIDGET', 600, 1000);
    const branchGhost = await s.product('Branch Ghost', 'BR-GHOST', 1200, 5000);

    const branchExpense = await expense(
      'BR-EXP-1', '2026-06-01', branchWidget, 5, 600, branch,
    );
    const branchInvoice = await invoice(
      'BR-INV-1', '2026-06-10', branchWidget, 3, 1000, branch,
    );
    const ghostInvoice = await invoice(
      'BR-INV-2', '2026-06-15', branchGhost, 3, 5000, branch,
    );

    const { rows: runRows } = await s.asService(
      `select * from public.backfill_and_recalculate_inventory($1)`,
      [s.biz],
    );
    assert(runRows.length === 1, `expected one business result, got ${runRows.length}`);
    assert(Number(runRows[0].purchases_backfilled) === 1, `purchases=${runRows[0].purchases_backfilled}`);
    assert(Number(runRows[0].sales_backfilled) === 1, `sales=${runRows[0].sales_backfilled}`);

    const { rows: movements } = await s.asUser(
      `select movement_type, quantity, unit_cost, location_id, source_type, source_id
         from public.stock_movements
        where business_id=$1
          and product_id=$2
          and source_id in ($3::text, $4::text)
        order by source_type`,
      [s.biz, branchWidget, branchExpense, branchInvoice],
    );

    assert(movements.length === 2, `expected two branch movements, got ${JSON.stringify(movements)}`);
    assert(
      movements.every((m) => m.location_id === oldestActive),
      `branch movements did not use the oldest active location: ${JSON.stringify(movements)}`,
    );
    assert(
      movements.some((m) => Number(m.quantity) === 5 && Number(m.unit_cost) === 600),
      `branch purchase movement is incorrect: ${JSON.stringify(movements)}`,
    );
    assert(
      movements.some((m) => Number(m.quantity) === -3 && Number(m.unit_cost) === 600),
      `branch sale movement is incorrect: ${JSON.stringify(movements)}`,
    );

    const { rows: ghostMovements } = await s.asUser(
      `select id
         from public.stock_movements
        where business_id=$1
          and source_type='invoice'
          and source_id=$2::text
          and product_id=$3`,
      [s.biz, ghostInvoice, branchGhost],
    );
    assert(ghostMovements.length === 0, 'branch ghost sale must not create unsupported stock');

    const { rows: reconciliation } = await s.asUser(
      `select branch_id, location_id
         from public.v_inventory_backfill_reconciliation
        where business_id=$1
          and invoice_id=$2
          and product_id=$3`,
      [s.biz, ghostInvoice, branchGhost],
    );
    assert(reconciliation.length === 1, `expected one ghost reconciliation row, got ${reconciliation.length}`);
    assert(reconciliation[0].branch_id === branch, 'reconciliation row has the wrong branch');
    assert(
      reconciliation[0].location_id === oldestActive,
      `reconciliation view selected ${reconciliation[0].location_id}, expected ${oldestActive}`,
    );
  });

  await check('authorization: authenticated callers cannot execute the RPC with NULL (42501)', async () => {
    let code = null;
    try {
      await s.asUser(`select * from public.backfill_and_recalculate_inventory(null)`, []);
    } catch (err) {
      code = err.code;
    }
    assert(code === '42501', `expected 42501, got ${code}`);
  });

  await check('authorization: authenticated callers cannot execute the RPC for a business (42501)', async () => {
    let code = null;
    try {
      await s.asUser(`select * from public.backfill_and_recalculate_inventory($1)`, ['00000000-0000-0000-0000-000000000000']);
    } catch (err) {
      code = err.code;
    }
    assert(code === '42501', `expected 42501, got ${code}`);
  });

  await check('service_role may run the all-businesses (NULL) form', async () => {
    const { rows } = await s.asService(`select * from public.backfill_and_recalculate_inventory(null)`, []);
    assert(rows.length >= 1, `expected at least 1 business row, got ${rows.length}`);
    const ours = rows.find((r) => r.out_business_id === s.biz);
    assert(ours, 'our business missing from the NULL form');
    assert(
      Number(ours.sales_backfilled) === 0 && Number(ours.purchases_backfilled) === 0 && Number(ours.adjustments_inserted) === 0,
      `expected a quiet no-op run, got ${JSON.stringify(ours)}`,
    );
  });

  await check(`the ${AFTER_TARGET.length} migration(s) after it still replay`, async () => {
    for (const f of AFTER_TARGET) {
      await s.c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
    }
  });

  await teardown(s.c, s.PG);
  console.log(`\n${pass} passed, ${failures} failed`);
  process.exitCode = failures ? 1 : 0;
})().catch(async (err) => {
  console.error('HARNESS ERROR', err);
  // Exit explicitly: with the embedded server/client still open, merely
  // setting exitCode leaves the event loop alive until the runner timeout
  // (the legacy runner stops the owned postgres itself in its finally).
  process.exit(2);
});
