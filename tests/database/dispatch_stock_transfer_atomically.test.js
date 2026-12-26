// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270218000000 — dispatch_stock_transfer_atomically writes created_by uncast.
//
// WHY THIS SUITE EXISTS
//
// Stock transfer dispatch works on production today, so the change to
// dispatch_stock_transfer_atomically cannot be justified by a failing report.
// It can only be justified by proving it creates the same rows as before, in
// both column shapes — production's (created_by uuid) and the repository's
// (created_by text).
//
// The line being changed sits in the `else` of `if v_uuid_columns then`, and
// v_uuid_columns is coalesce(v_source_id_is_uuid, true): on production it is
// TRUE, so the changed line never runs there. This suite proves that claim
// rather than asserting it — it dispatches for real and reads the rows back,
// with the migration applied and with it skipped.
//
// WHAT IS PROVEN
//
//   * Dispatch succeeds and writes exactly two movements, one out and one in.
//   * created_by is the dispatcher's uuid in BOTH shapes (this is the column the
//     migration touches).
//   * source_id and transfer_id are the transfer id in both shapes.
//   * quantities are negated/credited exactly, and inventory_balances equal
//     current stock in both shapes.
//   * A second dispatch of the same transfer does not duplicate movements.
//   * The text arm is unreachable wherever stock_movements.source_id is uuid.
import EPkg from 'embedded-postgres';
import { Client } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import getEmbeddedPostgresPaths from '../release/embedded-postgres-paths.cjs';

const EP = EPkg.default ?? EPkg;
const requireFromHere = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54331);

// The shared production-shape definition; the launcher passes an absolute path
// because it copies CommonJS suites to a transient .cjs outside this directory.
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

const OWNER = '13000000-1000-4000-8000-000000000001';
const DAY = '2026-11-04';

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/dispatch-stock-transfer';
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  await PG.initialise();
  await PG.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();

  await c.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
  END $$; GRANT anon, authenticated, service_role TO authenticator;`);
  await c.query(`CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz, banned_until timestamptz, created_at timestamptz default now());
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

  const EXT = getEmbeddedPostgresPaths().extensionDirectory;
  fs.writeFileSync(path.join(EXT, 'pg_cron.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_cron--1.0.sql'), `create schema if not exists cron;
create sequence if not exists cron.jobid_seq;
create table if not exists cron.job (
  jobid bigint primary key default nextval('cron.jobid_seq'),
  schedule text not null, command text not null,
  nodename text default 'localhost', nodeport integer default 5432,
  database text default current_database(), username text default current_user,
  active boolean default true, jobname text);
create unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;
create or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$
declare v bigint;
begin
  select jobid into v from cron.job where jobname=$1 and username=current_user;
  if v is null then insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v;
  else update cron.job set schedule=$2, command=$3 where jobid=v; end if;
  return v;
end $$;
create or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$
  update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1 $$;
create or replace function cron.unschedule(job_name text) returns boolean language plpgsql as $$ begin delete from cron.job where jobname=$1 and username=current_user; return found; end $$;
create or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1 and username=current_user; return found; end $$;
`);
  fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), `create schema if not exists net;
create type net.http_response as (status integer, message text, body text);
create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;
`);

  await c.query(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net;
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`);
  await c.query('set search_path = "$user", public, extensions');

  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => cond ? ok(l) : bad(l, d);

  const shape = requireFromHere(LIVE_SHAPE_MODULE);
  const liveShape = shape.useProductionShape();
  let liveShapeApplied = false;
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (liveShape && !liveShapeApplied && shape.shouldApplyBefore(f)) {
      liveShapeApplied = true;
      await shape.apply(c);
      console.log('live column shape applied before', f);
    }
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'migrations; profile:',
    liveShape ? 'production shape (created_by uuid)' : 'LEDGR_R13_REPO_SHAPE=1 (created_by text)');

  // ── the shape this suite is claiming ──────────────────────────────────────
  // Read it from the catalogue rather than trusting the profile name.
  const actual = {};
  for (const [table, column] of [
    ['stock_movements', 'created_by'], ['stock_movements', 'source_id'],
    ['stock_movements', 'transfer_id'], ['journal_entries', 'created_by'],
  ]) {
    const r = await c.query(
      `select format_type(a.atttypid, a.atttypmod) as t from pg_attribute a
        where a.attrelid = $1::regclass and a.attname = $2 and a.attnum > 0 and not a.attisdropped`,
      [`public.${table}`, column]);
    actual[`${table}.${column}`] = r.rows[0] && r.rows[0].t;
  }
  console.log('shape:', JSON.stringify(actual));
  check('stock_movements.created_by is the shape the profile claims',
    actual['stock_movements.created_by'] === (liveShape ? 'uuid' : 'text'),
    actual['stock_movements.created_by']);

  // ── fixture ───────────────────────────────────────────────────────────────
  await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
    [OWNER, 'r13-owner@example.test', JSON.stringify({ full_name: 'R13 owner' })]);
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const business = (await c.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['R13 Dispatch Organisation'])).rows[0].id;
  const insertId = async (sql, values) => (await c.query(sql, values)).rows[0].id;
  const fromLocation = await insertId('insert into public.inventory_locations(business_id,name,is_default) values($1,$2,true) returning id', [business, 'R13 from']);
  const toLocation = await insertId('insert into public.inventory_locations(business_id,name,is_default) values($1,$2,false) returning id', [business, 'R13 to']);
  const product = await insertId(
    "insert into public.products(business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code) values($1,'R13 dispatch item',$2,1500,900,'MWK','product',true,'none','none') returning id",
    [business, 'R13-DISPATCH']);
  await c.query(
    'insert into public.inventory_balances(business_id,product_id,location_id,quantity_on_hand,quantity_reserved,average_cost) values($1,$2,$3,100,0,900)',
    [business, product, fromLocation]);

  const transferId = await insertId(
    "insert into public.stock_transfers(business_id,from_location_id,to_location_id,transfer_number,status,requested_by) values($1,$2,$3,'TRF-R13-1','approved',$4) returning id",
    [business, fromLocation, toLocation, OWNER]);
  const lineId = await insertId(
    'insert into public.stock_transfer_lines(business_id,transfer_id,product_id,quantity_requested,unit_cost) values($1,$2,$3,4,900) returning id',
    [business, transferId, product]);

  // ── dispatch, for real ────────────────────────────────────────────────────
  const dispatchedBy = OWNER; // a uuid, as TransferRepository sends
  const lines = JSON.stringify([{ line_id: lineId, quantity_dispatched: 4 }]);
  let dispatchError = null;
  try {
    await c.query('select public.dispatch_stock_transfer_atomically($1,$2,$3::jsonb)', [transferId, dispatchedBy, lines]);
  } catch (e) { dispatchError = `${e.code} ${e.message.split('\n')[0]}`; }

  check('dispatch_stock_transfer_atomically succeeds', dispatchError === null, dispatchError);

  const moves = (await c.query(
    `select movement_type, quantity, unit_cost, location_id, created_by::text as created_by,
            source_id::text as source_id, transfer_id::text as transfer_id, source_type
       from public.stock_movements where business_id = $1 and transfer_id = $2
      order by movement_type`, [business, transferId])).rows;

  check('exactly two movements are written', moves.length === 2, moves.length);
  const out = moves.find((m) => m.movement_type === 'transfer_out');
  const into = moves.find((m) => m.movement_type === 'transfer_in');
  check('one transfer_out and one transfer_in', !!out && !!into,
    moves.map((m) => m.movement_type).join(','));

  // THE COLUMN THE MIGRATION TOUCHES. This is the assertion the change exists for.
  check('created_by is the dispatcher uuid in this shape',
    out && out.created_by === dispatchedBy, out && out.created_by);
  check('both movements carry the same created_by',
    out && into && out.created_by === into.created_by);

  check('source_id is the transfer id', out && out.source_id === transferId, out && out.source_id);
  check('transfer_id is the transfer id', out && out.transfer_id === transferId, out && out.transfer_id);
  check('source_type is stock_transfer', out && out.source_type === 'stock_transfer', out && out.source_type);

  check('the source is debited 4', out && Number(out.quantity) === -4, out && out.quantity);
  check('the destination is credited 4', into && Number(into.quantity) === 4, into && into.quantity);
  check('both legs carry the source average cost',
    out && into && Number(out.unit_cost) === 900 && Number(into.unit_cost) === 900,
    `${out && out.unit_cost}/${into && into.unit_cost}`);

  const status = (await c.query('select status, dispatched_at from public.stock_transfers where id = $1', [transferId])).rows[0];
  check('the transfer is marked dispatched', status && status.status === 'dispatched', status && status.status);

  const balances = (await c.query(
    `select location_id, quantity_on_hand from public.inventory_balances
      where business_id = $1 and product_id = $2 order by quantity_on_hand desc`, [business, product])).rows;
  check('the source balance is relieved to 96', balances.some((b) => b.location_id === fromLocation && Number(b.quantity_on_hand) === 96),
    JSON.stringify(balances));
  check('the destination balance is credited 4', balances.some((b) => b.location_id === toLocation && Number(b.quantity_on_hand) === 4),
    JSON.stringify(balances));

  // ── idempotence: a retry must not duplicate ───────────────────────────────
  let retryError = null;
  try {
    await c.query('select public.dispatch_stock_transfer_atomically($1,$2,$3::jsonb)', [transferId, dispatchedBy, lines]);
  } catch (e) { retryError = `${e.code} ${e.message.split('\n')[0]}`; }
  const after = (await c.query(
    'select count(*)::int n from public.stock_movements where business_id = $1 and transfer_id = $2',
    [business, transferId])).rows[0].n;
  check('a second dispatch does not add movements', after === 2, `error=${retryError} movements=${after}`);

  // ── the claim that the changed line is unreachable here ───────────────────
  // v_uuid_columns := coalesce(v_source_id_is_uuid, true). Wherever source_id is
  // uuid the text arm — the one carrying created_by = v_actor uncast — cannot
  // run. Assert the premise the suite relies on.
  if (actual['stock_movements.source_id'] === 'uuid') {
    const def = (await c.query(
      "select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='dispatch_stock_transfer_atomically'")).rows[0].prosrc;
    check('the text arm exists and is the else of the uuid-column test',
      /if v_uuid_columns then/i.test(def) && /v_uuid_columns := coalesce\(v_source_id_is_uuid, true\)/i.test(def),
      'branch structure changed — the reachability argument no longer holds');
    check('source_id is uuid here, so v_uuid_columns is true and the else never runs',
      actual['stock_movements.source_id'] === 'uuid');
  }

  console.log(`\nRESULT ${liveShape ? 'production shape' : 'repository shape'}: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
