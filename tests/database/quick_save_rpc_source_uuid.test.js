import getEmbeddedPostgresPaths from '../release/embedded-postgres-paths.cjs';
// R13 legacy-port: configurable local data directory, extension root, and port for tests/release/legacy-database-runner.mjs.
// Current-contract regression: quick-save RPCs across TEXT and UUID source_id
// shapes. A historical reproduction held back
// 20260911000002_quick_save_rpc_source_id_uuid.sql and expected a 42804 on a
// UUID-shaped fixture. That conclusion is not stable on current PostgreSQL:
// reusing a session after ALTER TYPE exposes a cached PL/pgSQL plan mismatch,
// while reconnecting correctly replans the historical function and accepts the
// UUID value. This port therefore verifies the deployed/fixed migration set's
// observable contract instead: save_quick_expense and save_quick_sale succeed,
// atomically link their journals and stock movements, and remain correct after
// TEXT → UUID → TEXT round trips. Each shape change closes and reopens the
// client session before assertions so cached plans cannot masquerade as product
// behavior.
//
// Run: node tests/database/quick_save_rpc_source_uuid.test.js
// (requires `embedded-postgres` + `pg`, e.g. npm i -D embedded-postgres pg)
import EPkg from 'embedded-postgres';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// embedded-postgres ships CJS (`exports.default`) — normalize for both
// interop shapes so the import works under ESM and require alike.
const EP = EPkg.default ?? EPkg;

import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54332);
const DATA_DIR = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest-qsu/data';
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(__dirname, '../../supabase/migrations');

let pass = 0, failN = 0;
const ok = (l) => { pass++; console.log('  PASS', l); };
const fail = (l, e) => { failN++; console.log('  FAIL', l, '::', (e && (e.message || e)) || ''); };

async function main() {
  const PG = new EP({ databaseDir: DATA_DIR, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  await PG.initialise();
  await PG.start();
  const clientConfig = { host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' };
  let c = new Client(clientConfig);
  await c.connect();
  // PL/pgSQL caches plans per backend. This fixture deliberately changes the
  // `source_id` column type between phases, so each new shape must use a fresh
  // session rather than a plan compiled for the prior shape.
  const reconnectForCurrentShape = async () => {
    await c.end();
    c = new Client(clientConfig);
    await c.connect();
    await c.query('set search_path = "$user", public, extensions');
  };

  // ── Supabase-flavoured environment (roles, auth schema, extension stubs) ──
  await c.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOLOGIN; END IF;
  END $$; GRANT anon, authenticated, service_role TO authenticator;`);
  await c.query(`CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now());
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')::text $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role; GRANT SELECT ON auth.users TO anon, authenticated, service_role;`);
  await c.query(`CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE IF NOT EXISTS storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ select string_to_array(name, '/') $$;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
    GRANT ALL ON storage.objects TO anon, authenticated, service_role;
    GRANT ALL ON storage.buckets TO anon, authenticated, service_role;`);
  // pg_cron / pg_net stubs (platform extensions unavailable under embedded PG)
  const EXT = getEmbeddedPostgresPaths().extensionDirectory;
  fs.writeFileSync(path.join(EXT, 'pg_cron.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_cron--1.0.sql'), "create schema if not exists cron;\ncreate sequence if not exists cron.jobid_seq;\ncreate table if not exists cron.job (\n  jobid bigint primary key default nextval('cron.jobid_seq'),\n  schedule text not null,\n  command text not null,\n  nodename text default 'localhost',\n  nodeport integer default 5432,\n  database text default current_database(),\n  username text default current_user,\n  active boolean default true,\n  jobname text\n);\ncreate unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;\ncreate or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$\ndeclare v bigint;\nbegin\n  select jobid into v from cron.job where jobname=$1 and username=current_user;\n  if v is null then\n    insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v;\n  else\n    update cron.job set schedule=$2, command=$3 where jobid=v;\n  end if;\n  return v;\nend $$;\ncreate or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$\n  update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1\n$$;\ncreate or replace function cron.unschedule(job_name text) returns boolean language plpgsql as $$ begin delete from cron.job where jobname=$1 and username=current_user; return found; end $$;\ncreate or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1; return found; end $$;\n");
  fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), "create schema if not exists net;\ncreate type net.http_response as (status integer, message text, body text);\ncreate or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;\n");
  await c.query(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net; CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pg_trgm;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;`);
  await c.query('set search_path = "$user", public, extensions');

  // ── Replay the current migration set (including the UUID-shape fix) ───────
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { fail(`replay ${f}`, e.message.split('\n')[0]); await teardown(c, PG); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'current migrations');

  const q = (sql, params) => c.query(sql, params);

  // ── Seed: owner, business, chart, product, stock, customer ────────────────
  const ownerId = '10000000-0000-0000-0000-0000000000aa';
  await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'owner@x.com','{"full_name":"Owner"}')`, [ownerId]);
  const asUser = (uid) => async (sql, params) => {
    await q(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await q(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
    await q('set role authenticated');
    try { return await q(sql, params); } finally { await q('reset role'); }
  };
  const owner = await asUser(ownerId);
  const biz = (await owner(`select public.create_business_with_owner('Uuid Co','Uuid',null,null,null,true,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;
  const loc = (await owner(`insert into public.inventory_locations (business_id, name, is_active, is_default) values ($1,'Main',true,true) returning id`, [biz])).rows[0].id;
  const cust = (await owner(`insert into public.contacts (business_id, name, contact_type, is_active, wht_exempt) values ($1,'Customer A','customer',true,false) returning id`, [biz])).rows[0].id;
  const prod = (await owner(`insert into public.products (business_id, name, sku, product_type, track_inventory, is_active, purchase_price, sale_price, reorder_level, reorder_quantity, purchase_tax_code, sales_tax_code, currency, cogs_account_id, inventory_account_id, sales_account_id)
    select $1,'Widget','WID','product',true,true,500,750,5,10,'none','none','MWK', (select id from public.accounts where business_id=$1 and code='5100'), (select id from public.accounts where business_id=$1 and code='1141'), (select id from public.accounts where business_id=$1 and code='4110') returning id`, [biz])).rows[0].id;
  const acc = async (code) => (await q(`select id from public.accounts where business_id=$1 and code=$2`, [biz, code])).rows[0].id;
  const acc1141 = await acc('1141'), acc1131 = await acc('1131'), acc4110 = await acc('4110');
  // Opening stock so save_quick_sale can read an average cost. Seeded as
  // the owner connection: since 20261230115936 authenticated is SELECT-only
  // on inventory_balances, so seeding via `owner` (SET ROLE authenticated)
  // is permission-denied.
  await q(`insert into public.inventory_balances (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, quantity_available, average_cost)
    values ($1,$2,$3,10,0,10,500)`, [biz, prod, loc]);
  console.log('seed OK');

  // Client-shaped payloads (mirrors ExpensesPage/IncomePage buildPayload).
  const key = () => crypto.randomUUID();
  const expensePayload = () => ({
    business_id: biz,
    client_key: key(),
    expense: {
      business_id: biz, expense_type: 'receipt', status: 'paid', expense_date: '2026-09-01',
      currency: 'MWK', exchange_rate: 1, original_currency: 'MWK', original_amount: 1000,
      functional_currency: 'MWK', functional_amount: 1000, rate_date: '2026-09-01', rate_is_stale: false,
      subtotal: 1000, vat_amount: 0, wht_amount: 0, total_amount: 1000, amount_paid: 1000,
      reference: null, notes: null, branch_id: null, department_id: null, created_by: null,
    },
    lines: [{
      line_number: 1, description: 'Widgets for resale', quantity: 2, unit_price: 500,
      tax_code: 'none', tax_rate: 0, tax_amount: 0, line_total: 1000,
      account_id: acc1141, product_id: prod,
    }],
    allocations: [{ account_id: acc1141, amount: 1000, description: 'Widgets for resale' }],
    vat_amount: 0,
    stock_lines: [{ product_id: prod, quantity: 2, unit_cost: 500 }],
  });
  const salePayload = () => ({
    business_id: biz,
    client_key: key(),
    invoice: {
      business_id: biz, invoice_type: 'invoice', status: 'paid', contact_id: cust,
      issue_date: '2026-09-02', due_date: '2026-09-02', currency: 'MWK', exchange_rate: 1,
      original_currency: 'MWK', original_amount: 1500, functional_currency: 'MWK', functional_amount: 1500,
      rate_date: '2026-09-02', rate_is_stale: false, subtotal: 1500, discount_amount: 0,
      discount_percent: 0, taxable_amount: 1500, vat_amount: 0, wht_amount: 0,
      total_amount: 1500, amount_paid: 1500, ar_account_id: acc1131, notes: null,
      branch_id: null, department_id: null, created_by: null,
    },
    lines: [{
      line_number: 1, description: 'Widgets', quantity: 2, unit_price: 750, discount_percent: 0,
      tax_code: 'none', tax_rate: 0, tax_amount: 0, line_total: 1500,
      product_id: prod, account_id: acc4110,
    }],
    subtotal: 1500,
    vat_amount: 0,
    stock_lines: [{ product_id: prod, quantity: 2 }],
  });

  const callExpense = () => owner(`select public.save_quick_expense($1::jsonb) as r`, [JSON.stringify(expensePayload())]);
  const callSale = () => owner(`select public.save_quick_sale($1::jsonb) as r`, [JSON.stringify(salePayload())]);

  const verifySaved = async (label, r, kind) => {
    if (!r || !r.id) throw new Error(`${label}: no id returned (${JSON.stringify(r)})`);
    const docTable = kind === 'expense' ? 'expenses' : 'invoices';
    const docCol  = kind === 'expense' ? 'expense_number' : 'invoice_number';
    const doc = (await q(`select id, ${docCol} as number, journal_entry_id from public.${docTable} where id=$1`, [r.id])).rows[0];
    if (!doc) throw new Error(`${label}: document row missing`);
    if (!doc.journal_entry_id) throw new Error(`${label}: journal_entry_id not linked`);
    const je = (await q(`select source_type, source_id from public.journal_entries where id=$1`, [doc.journal_entry_id])).rows[0];
    if (!je || je.source_id !== r.id) throw new Error(`${label}: journal_entries.source_id ≠ document id (${je && JSON.stringify(je)})`);
    if (kind === 'expense' && je.source_type !== 'expense') throw new Error(`${label}: wrong source_type ${je.source_type}`);
    if (kind === 'sale' && je.source_type !== 'invoice') throw new Error(`${label}: wrong source_type ${je.source_type}`);
    const sm = (await q(`select source_id from public.stock_movements where source_id=$1 and business_id=$2 limit 1`, [r.id, biz])).rows[0];
    if (!sm) throw new Error(`${label}: stock_movements.source_id not recorded`);
    const bal = (await q(`select coalesce(sum(case when is_debit then amount_base else -amount_base end),0) as s from public.journal_lines where journal_entry_id=$1`, [doc.journal_entry_id])).rows[0];
    if (Math.abs(Number(bal.s)) > 0.005) throw new Error(`${label}: journal entry unbalanced (${bal.s})`);
    return doc;
  };

  try {
    // ── Phase A: current migration set on the repository TEXT shape ────────
    let r;
    try { r = (await callExpense()).rows[0].r; await verifySaved('A quick expense', r, 'expense'); ok('A (text columns): current save_quick_expense succeeds'); }
    catch (e) { fail('A (text columns): current save_quick_expense succeeds', e); }
    try { r = (await callSale()).rows[0].r; await verifySaved('A quick sale', r, 'sale'); ok('A (text columns): current save_quick_sale succeeds'); }
    catch (e) { fail('A (text columns): current save_quick_sale succeeds', e); }

    // ── Phase B: UUID shape after a fresh backend replan ────────────────────
    // The reconciliation view depends on stock_movements.source_id. Temporarily
    // remove it for the legacy type round-trip, then restore its exact current
    // definition, grants, and comment from the migration.
    const reconciliationMigrationPath = path.join(
      MIG_DIR,
      '20270322000000_correct_inventory_backfill_reconciliation.sql',
    );
    const reconciliationMigration = fs.readFileSync(
      reconciliationMigrationPath,
      'utf8',
    );
    const viewStart = reconciliationMigration.indexOf(
      'create or replace view public.v_inventory_backfill_reconciliation',
    );
    const viewComment = reconciliationMigration.indexOf(
      'comment on view public.v_inventory_backfill_reconciliation',
      viewStart,
    );
    const viewEnd = viewComment < 0
      ? -1
      : reconciliationMigration.indexOf(';', viewComment);

    if (viewStart < 0 || viewComment < 0 || viewEnd < 0) {
      throw new Error('Could not extract the reconciliation view definition from its migration');
    }

    const reconciliationViewSql = reconciliationMigration.slice(
      viewStart,
      viewEnd + 1,
    );

    await q('drop view public.v_inventory_backfill_reconciliation');
    await q(`alter table public.journal_entries alter column source_id type uuid using nullif(source_id, '')::uuid`);
    await q(`alter table public.stock_movements alter column source_id type uuid using nullif(source_id, '')::uuid`);
    await reconnectForCurrentShape();
    ok('B: columns altered to uuid and the client reconnected before execution');
    try { r = (await callExpense()).rows[0].r; await verifySaved('B quick expense', r, 'expense'); ok('B (uuid columns): current save_quick_expense succeeds'); }
    catch (e) { fail('B (uuid columns): current save_quick_expense succeeds', e); }
    try { r = (await callSale()).rows[0].r; await verifySaved('B quick sale', r, 'sale');
      if (!r.cogs_entry_id) throw new Error('COGS entry missing from RPC result');
      const cogs = (await q(`select source_id from public.journal_entries where id=$1`, [r.cogs_entry_id])).rows[0];
      if (!cogs || cogs.source_id !== r.id) throw new Error('COGS entry not linked to the invoice');
      ok('B (uuid columns): current save_quick_sale succeeds (journal + receipt + COGS + stock)');
    } catch (e) { fail('B (uuid columns): current save_quick_sale succeeds', e); }

    // ── Phase C: return to TEXT with another fresh backend replan ───────────
    await q(`alter table public.stock_movements alter column source_id type text using source_id::text`);
    await q(`alter table public.journal_entries alter column source_id type text using source_id::text`);
    await reconnectForCurrentShape();

    // Restore the current view definition and its migration-managed privileges.
    await q(reconciliationViewSql);

    try { r = (await callExpense()).rows[0].r; await verifySaved('C quick expense', r, 'expense'); ok('C (text columns): current save_quick_expense remains correct after round trip'); }
    catch (e) { fail('C (text columns): current save_quick_expense remains correct after round trip', e); }
    try { r = (await callSale()).rows[0].r; await verifySaved('C quick sale', r, 'sale'); ok('C (text columns): current save_quick_sale remains correct after round trip'); }
    catch (e) { fail('C (text columns): current save_quick_sale remains correct after round trip', e); }

    console.log(`\nQUICK-SAVE SOURCE_ID UUID TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  } catch (e) {
    fail('unexpected', e);
  }
  await teardown(c, PG);
  process.exit(failN > 0 ? 1 : 0);
}

async function teardown(c, PG) {
  try { await c.end(); } catch {}
  try { await PG.stop(); } catch {}
}

main().catch((e) => { console.error('HARNESS', e.message); process.exit(2); });
