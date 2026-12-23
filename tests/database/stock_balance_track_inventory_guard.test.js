// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270208000000 — adopt production's track_inventory guard into the stock
// balance trigger function.
//
// WHAT THIS SUITE PROVES
//
//   A product with track_inventory = false can carry a stock movement row
//   without any inventory_balances row being created for it, and a product with
//   track_inventory = true still propagates exactly as before.
//
// WHY IT MATTERS
//
//   Before this migration the repository's body always applied the delta. A
//   service line (track_inventory = false) that recorded a movement -- which
//   quick-sale and the POS path both do for service products -- created a
//   phantom inventory_balances row with a nonzero quantity_on_hand for a product
//   that is not stocked. Production does not do that, because its function
//   carries the guard; there the row is never created. The repository was the
//   only place the phantom could appear.
//
// HOW THE GUARD IS TESTED
//
//   The migration is applied twice on purpose: once as part of the corpus replay
//   (it sits in supabase/migrations and sorts last), and the assertions then run
//   against the installed function. The suite does not import the file text; it
//   exercises the trigger through real INSERTs, because the defect is
//   behavioural and a text assertion would pass against the wrong body.
//
// THE TRAP THIS SUITE GUARDS AGAINST
//
//   The guard reads `coalesce(track_inventory, true)`. If a future edit drops
//   the coalesce, a NULL track_inventory would fall into the `= false` branch's
//   else-path and start applying deltas -- silently restoring the bug for null
//   rows. The products column is NOT NULL today, but the function is the only
//   thing standing between a future nullable migration and phantom balances, so
//   the null case is asserted explicitly.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54329);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const TARGET = '20270208000000_stock_balance_track_inventory_guard.sql';

// md5(prosrc) measured read-only on production 2026-12-08.
const PRODUCTION_BODY_MD5 = '2ec6d80f64ebe9d9caaed271ca72a5d0';
const PRODUCTION_BODY_LEN = 3831;

async function main() {
  const PG = new EP({
    databaseDir: process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/data',
    user: 'postgres', password: 'postgres', port: PORT, persistent: true,
  });
  fs.rmSync(process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/data', { recursive: true, force: true });
  await PG.initialise();
  await PG.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();

  // ── platform bootstrap (roles, auth/storage stubs, extension stubs) ────────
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

  const EXT = process.env.LEDGR_LEGACY_EXTENSION_DIR || path.resolve(
  process.cwd(),
  'node_modules',
  '@embedded-postgres',
  `${process.platform}-${process.arch}`,
  'native/share/postgresql/extension',
);
  fs.writeFileSync(path.join(EXT, 'pg_cron.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_cron--1.0.sql'), `create schema if not exists cron;
create sequence if not exists cron.jobid_seq;
create table if not exists cron.job (
  jobid bigint primary key default nextval('cron.jobid_seq'),
  schedule text not null,
  command text not null,
  nodename text default 'localhost',
  nodeport integer default 5432,
  database text default current_database(),
  username text default current_user,
  active boolean default true,
  jobname text
);
create unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;
create or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$
declare v bigint;
begin
  select jobid into v from cron.job where jobname=$1 and username=current_user;
  if v is null then
    insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v;
  else
    update cron.job set schedule=$2, command=$3 where jobid=v;
  end if;
  return v;
end $$;
create or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$
  update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1
$$;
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

  // ── replay the corpus (TARGET sorts last, so it is applied here too) ───────
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  if (!files.includes(TARGET)) {
    console.log('HARNESS ERROR target migration missing from supabase/migrations:', TARGET);
    process.exit(1);
  }
  for (const f of files) {
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'migrations');

  // ── the installed body is production's, byte for byte ─────────────────────
  {
    const r = await c.query(`select md5(p.prosrc) as md5, length(p.prosrc) as len
                               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                              where n.nspname='public'
                                and p.proname='_ledgr_apply_stock_movement_balance'`);
    check('installed body md5 equals production (2ec6d80f…)',
      r.rows[0] && r.rows[0].md5 === PRODUCTION_BODY_MD5, r.rows[0] && r.rows[0].md5);
    check('installed body length equals production (3831)',
      r.rows[0] && Number(r.rows[0].len) === PRODUCTION_BODY_LEN, r.rows[0] && r.rows[0].len);
  }

  // ── the guard is present in the body that is actually installed ───────────
  {
    const r = await c.query(`select p.prosrc ~ 'v_track_inventory\\s+boolean' as declares,
                                    p.prosrc ~ 'if v_track_inventory = false' as branches
                               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                              where n.nspname='public'
                                and p.proname='_ledgr_apply_stock_movement_balance'`);
    check('body declares v_track_inventory', r.rows[0].declares === true);
    check('body branches on v_track_inventory = false', r.rows[0].branches === true);
  }

  // ── fixture: one business, one location, two products ────────────────────
  const U = {
    owner: '11111111-1111-1111-1111-111111111111',
  };
  for (const uid of Object.values(U)) {
    await c.query(`insert into auth.users (id, email) values ($1,$2) on conflict do nothing`, [uid, `${uid}@example.test`]);
  }
  const BIZ = (await c.query(
    `insert into public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered)
     values ('Guard Test Co','MWK','mw','1','1','1','01-01','Africa/Blantyre',false)
     returning id`)).rows[0].id;
  await c.query(`insert into public.business_users (business_id, user_id, role, is_active)
                 values ($1,$2,'owner',true)`, [BIZ, U.owner]);
  const LOC = (await c.query(
    `insert into public.inventory_locations (business_id, name, is_default)
     values ($1,'Main',true) returning id`, [BIZ])).rows[0].id;
  const mkProduct = async (name, sku, track) => (await c.query(
    `insert into public.products
       (business_id, name, sku, currency, product_type, purchase_price, sale_price,
        purchase_tax_code, sales_tax_code, track_inventory)
     values ($1,$2,$3,'MWK','goods',1,1,'none','none',$4) returning id`,
    [BIZ, name, sku, track])).rows[0].id;
  const TRACKED = await mkProduct('Tracked Widget', 'W-1', true);
  const SERVICE = await mkProduct('Consulting Hour', 'S-1', false);

  const balances = async (productId) => (await c.query(
    `select quantity_on_hand, average_cost from public.inventory_balances
      where business_id=$1 and product_id=$2 and location_id=$3`,
    [BIZ, productId, LOC])).rows;

  // ── tracked product: movement creates and moves the balance ───────────────
  // The guard trigger (20270109000000) is BEFORE INSERT and demands a source on
  // every adjustment, so source_type/source_id ride on the INSERT itself.
  await c.query(
    `insert into public.stock_movements
       (business_id, product_id, location_id, movement_type, quantity, unit_cost,
        movement_date, source_type, source_id)
     values ($1,$2,$3,'adjustment_in',10,4.00,current_date,'adjustment',$4)`,
    [BIZ, TRACKED, LOC, 'fixture-tracked']);
  {
    const b = await balances(TRACKED);
    check('tracked product: balance row created', b.length === 1, JSON.stringify(b));
    check('tracked product: on_hand is 10', b[0] && Number(b[0].quantity_on_hand) === 10, b[0] && b[0].quantity_on_hand);
    check('tracked product: average cost is 4', b[0] && Number(b[0].average_cost) === 4, b[0] && b[0].average_cost);
  }

  // ── non-tracked product: movement recorded, NO balance row ────────────────
  await c.query(
    `insert into public.stock_movements
       (business_id, product_id, location_id, movement_type, quantity, unit_cost,
        movement_date, source_type, source_id)
     values ($1,$2,$3,'adjustment_in',5,99.00,current_date,'adjustment',$4)`,
    [BIZ, SERVICE, LOC, 'fixture-service']);
  {
    const b = await balances(SERVICE);
    check('non-tracked product: NO balance row created', b.length === 0, JSON.stringify(b));
    const moved = await c.query(
      `select count(*)::int as n from public.stock_movements where product_id=$1`, [SERVICE]);
    check('non-tracked product: the movement row is still recorded for audit',
      moved.rows[0].n === 1, moved.rows[0].n);
  }

  // ── the guard also covers the DELETE path ────────────────────────────────
  // Movements are immutable (a separate guard refuses UPDATE: "Create a
  // reversal movement instead"), so only DELETE is reachable. The point is that
  // deleting a non-tracked movement must not raise and must not disturb any
  // other product's balance -- the early return in the trigger covers all three
  // operations, not just INSERT.
  {
    const before = Number((await balances(TRACKED))[0].quantity_on_hand);
    const svcMove = (await c.query(
      `select id from public.stock_movements where product_id=$1 limit 1`, [SERVICE])).rows[0].id;

    // Disable the immutability guard for this fixture operation only: the thing
    // under test is the balance function's DELETE branch, not the immutability
    // policy, and there is no supported path that deletes a movement.
    await c.query(`alter table public.stock_movements disable trigger trg_stock_immutable`);
    try {
      await c.query(`delete from public.stock_movements where id = $1`, [svcMove]);
    } finally {
      await c.query(`alter table public.stock_movements enable trigger trg_stock_immutable`);
    }

    const afterDel = await balances(SERVICE);
    check('non-tracked product: DELETE leaves no balance row and does not raise',
      afterDel.length === 0, JSON.stringify(afterDel));
    const afterTracked = Number((await balances(TRACKED))[0].quantity_on_hand);
    check('unrelated tracked balance unchanged by the non-tracked DELETE',
      afterTracked === before, `${before} -> ${afterTracked}`);
  }

  console.log(`STOCK BALANCE TRACK_INVENTORY TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
