// R13 legacy-port: CommonJS runtime, paths, data directory, and port are supplied by tests/release/legacy-database-runner.mjs.
//
// 20270204000000 — read-view isolation for business_members, v_asset_register
// and v_reorder_alerts.
//
// The migration only does something when the roles actually hold the grants it
// revokes, so this suite applies the hosted project's public-schema default
// privileges INSIDE THIS TEST ONLY before replaying the migration chain. That
// is deliberately the opposite of tests/release/bootstrap.sql (which models the
// current no-default-grants platform): without the production-like defaults the
// revoke under test would be a no-op and every assertion below would pass for
// the wrong reason.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54329);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const TARGET = '20270204000000_read_view_isolation.sql';
const VIEWS = ['business_members', 'v_asset_register', 'v_reorder_alerts'];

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

  const EXT = path.resolve(process.cwd(), 'node_modules/@embedded-postgres/linux-x64/native/share/postgresql/extension');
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
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

    -- ── PRODUCTION-LIKE PUBLIC-SCHEMA DEFAULT GRANTS (this test only) ───────
    -- Measured on the hosted project 2026-12-06: on CREATE in public,
    -- anon/authenticated hold every table privilege except TRUNCATE, and
    -- service_role holds TRUNCATE too. Modelling that here is what makes this
    -- migration's REVOKE observable below.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER, MAINTAIN
      ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
      ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;`);
  // Supabase runs migration sessions with `extensions` in the search_path.
  await c.query('set search_path = "$user", public, extensions');

  // ── replay every migration in version order ───────────────────────────────
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  if (!files.includes(TARGET)) {
    console.log('HARNESS ERROR target migration missing from supabase/migrations:', TARGET);
    process.exit(1);
  }
  for (const f of files) {
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'migrations (production-like default grants applied first)');

  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => cond ? ok(l) : bad(l, d);
  const q = (sql, params) => c.query(sql, params);

  const asRole = (role, uid) => async (sql, params) => {
    await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid === null ? '' : uid]);
    await c.query(`select set_config('request.jwt.claim.role', $1, false)`, [role]);
    await c.query(`set role ${role}`);
    try { return await c.query(sql, params); }
    finally { await c.query('reset role'); }
  };
  const asUser = (uid) => asRole('authenticated', uid);
  const asAnon = () => asRole('anon', null);

  /** Runs `fn`; reports whether PostgreSQL refused it and how many rows it touched. */
  const attempt = async (fn) => {
    try {
      const r = await fn();
      const rows = (r && r.rows) || [];
      return { refused: false, affected: rows.reduce((n, row) => n + Number(row.__n ?? 0), 0), rows };
    } catch (e) {
      return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] };
    }
  };

  const U = {
    ownerA: '30000000-0000-0000-0000-00000000000a',
    managerA: '30000000-0000-0000-0000-00000000000b',
    cashierA: '30000000-0000-0000-0000-00000000000c',
    branchMgrA: '30000000-0000-0000-0000-00000000000d',
    stockA: '30000000-0000-0000-0000-00000000000e',
    viewerA: '30000000-0000-0000-0000-00000000000f',
    spareA: '30000000-0000-0000-0000-000000000010',
    ownerB: '40000000-0000-0000-0000-00000000000a',
    cashierB: '40000000-0000-0000-0000-00000000000c',
  };

  // The invitation path is the sanctioned way to add a member, so each auth
  // user's e-mail has to match the address invited below.
  const EMAIL = {
    ownerA: 'owner-a@x.com',
    managerA: 'mgr-a@x.com',
    cashierA: 'cash-a@x.com',
    branchMgrA: 'bmgr-a@x.com',
    stockA: 'stock-a@x.com',
    viewerA: 'viewer-a@x.com',
    spareA: 'spare-a@x.com',
    ownerB: 'owner-b@x.com',
    cashierB: 'cash-b@x.com',
  };

  try {
    for (const [key, uid] of Object.entries(U)) {
      await q(`insert into auth.users (id, email, raw_user_meta_data)
               values ($1,$2,'{"full_name":"X"}') on conflict (id) do nothing`, [uid, EMAIL[key]]);
    }

    // Two organisations. ORG A has two branches so branch scope is observable.
    const ownerA = asUser(U.ownerA);
    const ownerB = asUser(U.ownerB);
    const BIZ_A = (await ownerA(`select public.create_business_with_owner('View A Co','VA',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;
    const BIZ_B = (await ownerB(`select public.create_business_with_owner('View B Co','VB',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;

    // ── 1. Privileges and reloptions after replay ───────────────────────────
    const priv = async (role, view) => (await q(`select
        has_table_privilege($1, $2, 'SELECT')   s,
        has_table_privilege($1, $2, 'INSERT')   i,
        has_table_privilege($1, $2, 'UPDATE')   u,
        has_table_privilege($1, $2, 'DELETE')   d,
        has_table_privilege($1, $2, 'TRUNCATE') t`, [role, `public.${view}`])).rows[0];

    for (const v of VIEWS) {
      const anon = await priv('anon', v);
      check(`anon holds no privilege on ${v}`,
        !anon.s && !anon.i && !anon.u && !anon.d && !anon.t, JSON.stringify(anon));
      const pub = await priv('public', v);
      check(`PUBLIC holds no privilege on ${v}`,
        !pub.s && !pub.i && !pub.u && !pub.d && !pub.t, JSON.stringify(pub));
      const auth = await priv('authenticated', v);
      check(`authenticated keeps SELECT on ${v}`, auth.s === true, JSON.stringify(auth));
      const inv = (await q(`select 'security_invoker=true' = any(coalesce(reloptions, array[]::text[])) inv
                              from pg_class where oid = $1::regclass`, [`public.${v}`])).rows[0];
      check(`${v} is security_invoker`, inv && inv.inv === true, JSON.stringify(inv));
    }
    const bmAuth = await priv('authenticated', 'business_members');
    check('authenticated holds no write privilege on business_members',
      bmAuth.s === true && !bmAuth.i && !bmAuth.u && !bmAuth.d && !bmAuth.t, JSON.stringify(bmAuth));

    // ── 2. Logged-out select is refused on each view ────────────────────────
    for (const v of VIEWS) {
      const r = await attempt(() => asAnon()(`select count(*)::int __n from public.${v}`));
      check(`logged-out SELECT on ${v} refused`, r.refused === true, JSON.stringify(r));
    }

    // ── 3. Login path: the signed-in caller reads their own memberships ─────
    const loginRead = await ownerA(`select business_id, role from public.business_users
                                    where user_id = $1 and is_active`, [U.ownerA]);
    check('login: owner reads own membership', loginRead.rows.length === 1 && loginRead.rows[0].business_id === BIZ_A,
      JSON.stringify(loginRead.rows));

    // ── seed ORG A team and ORG B team (via invitation, the sanctioned path) ─
    for (const [uid, key, role] of [
      [U.managerA, 'managerA', 'manager'],
      [U.cashierA, 'cashierA', 'cashier'],
      [U.branchMgrA, 'branchMgrA', 'branch_manager'],
      [U.stockA, 'stockA', 'stock_clerk'],
      [U.viewerA, 'viewerA', 'viewer'],
    ]) {
      const tok = await ownerA(`select public.invite_member($1,$2,$3) as t`, [BIZ_A, EMAIL[key], role]);
      await asUser(uid)(`select public.accept_invitation($1)`, [tok.rows[0].t]);
    }
    const tokB = await ownerB(`select public.invite_member($1,$2,$3) as t`, [BIZ_B, EMAIL.cashierB, 'cashier']);
    await asUser(U.cashierB)(`select public.accept_invitation($1)`, [tokB.rows[0].t]);

    const membersA = (await q(`select count(*)::int n from public.business_users where business_id=$1`, [BIZ_A])).rows[0];
    const membersAll = (await q(`select count(*)::int n from public.business_users`)).rows[0];
    check('fixture: 6 members in ORG A, 8 across both organisations',
      Number(membersA.n) === 6 && Number(membersAll.n) === 8, `A=${membersA.n} all=${membersAll.n}`);

    // ── 4. Signed-in INSERT / UPDATE / DELETE through business_members ──────
    // Each targets a REAL membership, so a surviving write path would show up
    // as a changed row rather than as a silent zero-row no-op.
    // Insert targets ORG A, where the caller IS an owner: the membership
    // guard would freely admit that write, so only the revoked privilege can
    // refuse it. (An INSERT into someone else's organisation would be refused
    // by the guard as well, which would hide a missing revoke.)
    const writeThrough = [
      ['INSERT', `with w as (insert into public.business_members (business_id, user_id, role)
                     values ($1,$2,'manager') returning 1) select count(*)::int __n from w`,
        [BIZ_A, U.spareA]],
      ['UPDATE', `with w as (update public.business_members set role='owner'
                     where business_id=$1 and user_id=$2 returning 1) select count(*)::int __n from w`,
        [BIZ_A, U.ownerA]],
      ['DELETE', `with w as (delete from public.business_members
                     where business_id=$1 and user_id=$2 returning 1) select count(*)::int __n from w`,
        [BIZ_A, U.managerA]],
    ];
    for (const [label, sql, params] of writeThrough) {
      const r = await attempt(() => ownerA(sql, params));
      check(`signed-in ${label} through business_members refused`, r.refused === true, JSON.stringify(r));
    }
    const managerRole = (await q(`select role::text r from public.business_users where business_id=$1 and user_id=$2`,
      [BIZ_A, U.managerA])).rows[0];
    const ownerRole = (await q(`select role::text r from public.business_users where business_id=$1 and user_id=$2`,
      [BIZ_A, U.ownerA])).rows[0];
    const afterWrites = (await q(`select count(*)::int n from public.business_users`)).rows[0];
    check('no membership row was created, changed or deleted through the view',
      managerRole.r === 'manager' && ownerRole.r === 'owner' && Number(afterWrites.n) === 8,
      JSON.stringify({ managerRole, ownerRole, afterWrites }));

    // ── 5. business_members shows only the caller's own organisation ────────
    const seenByManagerA = await asUser(U.managerA)(`select count(*)::int __n from public.business_members`);
    const seenByCashierB = await asUser(U.cashierB)(`select count(*)::int __n from public.business_members`);
    const seenByViewerA = await asUser(U.viewerA)(`select count(*)::int __n from public.business_members`);
    check('member sees only their own organisation in business_members',
      Number(seenByManagerA.rows[0].__n) === 6 && Number(seenByViewerA.rows[0].__n) === 6,
      `managerA=${seenByManagerA.rows[0].__n} viewerA=${seenByViewerA.rows[0].__n}`);
    check('member of another organisation sees none of ORG A',
      Number(seenByCashierB.rows[0].__n) === 2, `cashierB=${seenByCashierB.rows[0].__n}`);

    // ── 6. Branch-bound roles: v_asset_register ────────────────────────────
    const brMain = (await q(`insert into public.branches (business_id,name,is_active) values ($1,'Main',true) returning id`, [BIZ_A])).rows[0].id;
    const brUp = (await q(`insert into public.branches (business_id,name,is_active) values ($1,'Upcountry',true) returning id`, [BIZ_A])).rows[0].id;
    await q(`update public.business_users set branch_id=$1 where business_id=$2 and user_id = any($3::uuid[])`,
      [brMain, BIZ_A, [U.cashierA, U.branchMgrA, U.stockA]]);
    const locMain = (await q(`insert into public.inventory_locations (business_id,name,is_active,is_default,branch_id)
                              values ($1,'Main Store',true,true,$2) returning id`, [BIZ_A, brMain])).rows[0].id;
    const locUp = (await q(`insert into public.inventory_locations (business_id,name,is_active,is_default,branch_id)
                            values ($1,'Upcountry Store',true,false,$2) returning id`, [BIZ_A, brUp])).rows[0].id;
    const cat = (await q(`insert into public.asset_categories (business_id,name,is_active,depreciation_method,residual_percent)
                          values ($1,'Vehicles',true,'straight_line',10) returning id`, [BIZ_A])).rows[0].id;
    const dept = (await q(`insert into public.departments (business_id,name,is_active) values ($1,'Ops',true) returning id`, [BIZ_A])).rows[0].id;
    await q(`insert into public.fixed_assets (business_id, asset_number, name, category_id, branch_id, department_id,
               acquisition_cost, acquisition_date, residual_value, accumulated_depreciation, depreciation_method, status,
               is_active, is_depreciable, depreciation_start_date)
             values ($1,'AST-MAIN','Main Van',$2,$3,$4,20000,'2025-01-01',2000,5000,'straight_line','active',true,true,'2025-02-01'),
                    ($1,'AST-UP','Upcountry Van',$2,$5,$4,30000,'2025-01-01',3000,0,'straight_line','active',true,true,'2025-02-01')`,
      [BIZ_A, cat, brMain, dept, brUp]);

    const assetRows = async (uid) => (await asUser(uid)(
      `select asset_number from public.v_asset_register where business_id=$1 order by asset_number`, [BIZ_A]))
      .rows.map((r) => r.asset_number);
    const ownerAssets = await assetRows(U.ownerA);
    const managerAssets = await assetRows(U.managerA);
    const cashierAssets = await assetRows(U.cashierA);
    const stockAssets = await assetRows(U.stockA);
    check('org-wide roles see both branches in v_asset_register',
      ownerAssets.length === 2 && managerAssets.length === 2, `owner=${ownerAssets} manager=${managerAssets}`);
    check('branch-bound roles see only their branch in v_asset_register',
      cashierAssets.length === 1 && cashierAssets[0] === 'AST-MAIN'
      && stockAssets.length === 1 && stockAssets[0] === 'AST-MAIN',
      `cashier=${cashierAssets} stock=${stockAssets}`);
    const bAssets = await asUser(U.cashierB)(`select count(*)::int __n from public.v_asset_register`);
    check('another organisation sees no asset rows', Number(bAssets.rows[0].__n) === 0, JSON.stringify(bAssets.rows));

    // ── 7. Branch-bound roles: v_reorder_alerts ────────────────────────────
    const prodLow = (await q(`insert into public.products (business_id,name,sku,product_type,track_inventory,is_active,
                 purchase_price,sale_price,reorder_level,reorder_quantity,purchase_tax_code,sales_tax_code,currency)
               values ($1,'Widget','WID-1','product',true,true,100,150,10,25,'none','none','MWK') returning id`, [BIZ_A])).rows[0].id;
    await q(`insert into public.inventory_balances (business_id,product_id,location_id,quantity_on_hand,quantity_reserved,quantity_available,average_cost)
             values ($1,$2,$3,8,1,7,100), ($1,$2,$4,3,0,3,100)`, [BIZ_A, prodLow, locMain, locUp]);
    const alertRows = async (uid) => (await asUser(uid)(
      `select location_name from public.v_reorder_alerts where business_id=$1 order by location_name`, [BIZ_A]))
      .rows.map((r) => r.location_name);
    const ownerAlerts = await alertRows(U.ownerA);
    const cashierAlerts = await alertRows(U.cashierA);
    const stockAlerts = await alertRows(U.stockA);
    check('org-wide role sees both locations in v_reorder_alerts', ownerAlerts.length === 2, `owner=${ownerAlerts}`);
    check('branch-bound roles see only their location in v_reorder_alerts',
      cashierAlerts.length === 1 && cashierAlerts[0] === 'Main Store'
      && stockAlerts.length === 1 && stockAlerts[0] === 'Main Store',
      `cashier=${cashierAlerts} stock=${stockAlerts}`);
    const bAlerts = await asUser(U.cashierB)(`select count(*)::int __n from public.v_reorder_alerts`);
    check('another organisation sees no reorder alerts', Number(bAlerts.rows[0].__n) === 0, JSON.stringify(bAlerts.rows));

    // ── 8. The 12 business_members policies still gate manufacturing ───────
    const fin = (await q(`insert into public.products (business_id,name,sku,product_type,track_inventory,is_active,
               purchase_price,sale_price,purchase_tax_code,sales_tax_code,currency)
             values ($1,'Gadget','GAD-1','product',true,true,50,80,'none','none','MWK') returning id`, [BIZ_A])).rows[0].id;
    const comp = (await q(`insert into public.products (business_id,name,sku,product_type,track_inventory,is_active,
               purchase_price,sale_price,purchase_tax_code,sales_tax_code,currency)
             values ($1,'Bolt','BLT-1','product',true,true,5,8,'none','none','MWK') returning id`, [BIZ_A])).rows[0].id;
    // This is a valid synthetic BOM used by the membership-policy probes, so
    // provision Enterprise locally and create/activate it through the same
    // owner RPCs as the application. Deliberate direct BOM writes remain only
    // in tests that assert those writes are refused or seed historical invalid
    // rows before a migration.
    await q("select set_config('request.jwt.claim.role','service_role',false),set_config('request.jwt.claim.sub','',false)");
    await q("update public.businesses set plan_tier='enterprise',plan_expires_at='2099-01-01' where id=$1", [BIZ_A]);
    await q("select set_config('request.jwt.claim.role','',false),set_config('request.jwt.claim.sub','',false)");
    const savedBom = await ownerA(
      'select public.save_bom_version($1::uuid,null::uuid,$2::uuid,null::text,$3::jsonb) as id',
      [BIZ_A, fin, JSON.stringify([{
        component_product_id: comp,
        component_bom_id: null,
        quantity: 1,
        unit_of_measure: 'unit',
        scrap_pct: 0,
        notes: null,
      }])],
    );
    const bom = savedBom.rows[0].id;
    await ownerA('select public.manufacturing_bom_activate($1::uuid)', [bom]);

    const woOwner = await attempt(() => ownerA(`with w as (
        insert into public.manufacturing_work_orders (business_id, work_order_number, product_id, bom_id, planned_quantity, created_by)
        values ($1,'WO-A-001',$2,$3,10,$4) returning 1) select count(*)::int __n from w`,
      [BIZ_A, fin, bom, U.ownerA]));
    check('member (owner) can INSERT a work order', woOwner.refused === false && woOwner.affected === 1, JSON.stringify(woOwner));

    const woA = (await q(`select id from public.manufacturing_work_orders where business_id=$1 and work_order_number='WO-A-001'`, [BIZ_A])).rows[0].id;
    const manager = asUser(U.managerA);
    const lineOk = await attempt(() => manager(`with w as (
        insert into public.manufacturing_work_order_lines (work_order_id, component_product_id, planned_quantity)
        values ($1,$2,20) returning 1) select count(*)::int __n from w`, [woA, comp]));
    check('member (manager) can INSERT a work order line', lineOk.refused === false && lineOk.affected === 1, JSON.stringify(lineOk));

    const runOk = await attempt(() => manager(`with w as (
        insert into public.manufacturing_production_runs (work_order_id, run_number, output_quantity, created_by)
        values ($1,1,5,$2) returning id) select count(*)::int __n from w`, [woA, U.managerA]));
    check('member (manager) can INSERT a production run', runOk.refused === false && runOk.affected === 1, JSON.stringify(runOk));
    const runA = (await q(`select id from public.manufacturing_production_runs where work_order_id=$1`, [woA])).rows[0].id;

    const runLineOk = await attempt(() => manager(`with w as (
        insert into public.manufacturing_production_run_lines
          (production_run_id, business_id, component_product_id, quantity_consumed, quantity_expected)
        values ($1,$2,$3,5,5) returning 1) select count(*)::int __n from w`, [runA, BIZ_A, comp]));
    check('member (manager) can INSERT a production run line', runLineOk.refused === false && runLineOk.affected === 1, JSON.stringify(runLineOk));

    const matOk = await attempt(() => manager(`with w as (
        insert into public.manufacturing_material_transactions
          (work_order_id, component_product_id, quantity, transaction_type, recorded_by)
        values ($1,$2,5,'consume',$3) returning 1) select count(*)::int __n from w`, [woA, comp, U.managerA]));
    check('member (manager) can INSERT a material transaction', matOk.refused === false && matOk.affected === 1, JSON.stringify(matOk));

    const wcOk = await attempt(() => manager(`with w as (
        insert into public.work_centres (business_id, code, name)
        values ($1,'WC-1','Assembly') returning id) select count(*)::int __n from w`, [BIZ_A]));
    check('member (manager) can INSERT a work centre', wcOk.refused === false && wcOk.affected === 1, JSON.stringify(wcOk));
    const wcA = (await q(`select id from public.work_centres where business_id=$1 and code='WC-1'`, [BIZ_A])).rows[0].id;

    // A new routing must start as a draft (document-lifecycle guard), then a
    // manager may activate it — exercising both the INSERT and UPDATE policies.
    const rtOk = await attempt(() => manager(`insert into public.routings (business_id, product_id, code, name, status)
        values ($1,$2,'RT-1','Assembly route','draft') returning id`, [BIZ_A, fin]));
    check('member (manager) can INSERT a routing', rtOk.refused === false && rtOk.rows.length === 1, JSON.stringify(rtOk));
    const rtA = rtOk.refused ? null : rtOk.rows[0].id;

    const stepOk = await attempt(() => manager(`with w as (
        insert into public.routing_steps (routing_id, business_id, sequence, work_centre_id, operation_name)
        values ($1,$2,1,$3,'Assemble') returning 1) select count(*)::int __n from w`, [rtA, BIZ_A, wcA]));
    check('member (manager) can INSERT a routing step', stepOk.refused === false && stepOk.affected === 1, JSON.stringify(stepOk));

    // Activation is refused until a step exists, so it is exercised last.
    const rtActivate = rtA ? await attempt(() => manager(
      `with w as (update public.routings set status='active' where id=$1 returning 1)
       select count(*)::int __n from w`, [rtA])) : { refused: true };
    check('member (manager) can UPDATE a routing', rtActivate.refused === false && rtActivate.affected === 1, JSON.stringify(rtActivate));

    const rb = (await asUser(U.cashierA)(`select
        (select count(*)::int from public.manufacturing_work_orders where business_id=$1) wo,
        (select count(*)::int from public.manufacturing_production_runs) runs,
        (select count(*)::int from public.routings where business_id=$1) routings,
        (select count(*)::int from public.routing_steps) steps`, [BIZ_A])).rows[0];
    check('member (cashier) reads work orders, runs, routings and steps',
      Number(rb.wo) === 1 && Number(rb.runs) === 1 && Number(rb.routings) === 1 && Number(rb.steps) === 1, JSON.stringify(rb));

    const reader = asUser(U.cashierB);
    for (const [label, sql, params] of [
      ['work order INSERT', `with w as (insert into public.manufacturing_work_orders
          (business_id, work_order_number, product_id, bom_id, planned_quantity, created_by)
          values ($1,'WO-B-001',$2,$3,5,$4) returning 1) select count(*)::int __n from w`, [BIZ_A, fin, bom, U.cashierB]],
      ['routing INSERT', `with w as (insert into public.routings (business_id, product_id, code, name)
          values ($1,$2,'RT-B','Sneaky') returning 1) select count(*)::int __n from w`, [BIZ_A, fin]],
      ['work centre INSERT', `with w as (insert into public.work_centres (business_id, code, name)
          values ($1,'WC-B','Sneaky') returning 1) select count(*)::int __n from w`, [BIZ_A]],
      ['production run INSERT', `with w as (insert into public.manufacturing_production_runs
          (work_order_id, run_number, output_quantity, created_by) values ($1,99,1,$2) returning 1) select count(*)::int __n from w`,
        [woA, U.cashierB]],
    ]) {
      const r = await attempt(() => reader(sql, params));
      check(`non-member ${label} refused`, r.refused === true, JSON.stringify(r));
    }
    const nonMember = (await reader(`select
        (select count(*)::int from public.manufacturing_work_orders) wo,
        (select count(*)::int from public.routings) rt`)).rows[0];
    check('non-member reads zero work orders and routings',
      Number(nonMember.wo) === 0 && Number(nonMember.rt) === 0, JSON.stringify(nonMember));

    const viewerWrite = await attempt(() => asUser(U.viewerA)(`with w as (
        insert into public.manufacturing_work_orders (business_id, work_order_number, product_id, bom_id, planned_quantity, created_by)
        values ($1,'WO-V-001',$2,$3,1,$4) returning 1) select count(*)::int __n from w`, [BIZ_A, fin, bom, U.viewerA]));
    check('read-only member (viewer) cannot INSERT a work order', viewerWrite.refused === true, JSON.stringify(viewerWrite));

    // ── 9. POS sale still works end to end ─────────────────────────────────
    // Plan changes are service-role only; POS calls then run as the cashier.
    // Same sanctioned local fixture path the POS suite uses.
    await q(`select set_config('request.jwt.claim.role', 'service_role', false)`);
    await q(`update public.businesses set operating_models=ARRAY['RETAIL']::text[], plan_tier='growth',
             plan_expires_at='2099-01-01'::date where id=$1`, [BIZ_A]);
    await q(`select set_config('request.jwt.claim.role', '', false)`);
    const terminal = (await q(`insert into public.pos_terminals (business_id,name,branch_id,code)
                               values ($1,'Main Till',$2,'MAIN-TILL') returning id`, [BIZ_A, brMain])).rows[0].id;
    const walkin = (await q(`insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt)
                             values ($1,'Walk-in','customer',true,false) returning id`, [BIZ_A])).rows[0].id;
    const cashier = asUser(U.cashierA);
    const opened = await attempt(() => cashier(`select public.open_pos_shift_command($1::jsonb) as res`, [JSON.stringify({
      business_id: BIZ_A, terminal_id: terminal, command_key: 'view-isolation-open-1', opening_cash: 50000,
    })]));
    const shift = opened.refused ? null : opened.rows[0].res.shift_id;
    check('POS: cashier opened a shift', Boolean(shift), JSON.stringify(opened));

    if (shift) {
      const payload = {
        business_id: BIZ_A, terminal_id: terminal, client_key: crypto.randomUUID(), receipt_number: 'R-1', shift_id: shift,
        cash_sales: 150, other_sales: 0, is_credit_sale: false, customer: { name: 'Walk-in' },
        invoice: {
          contact_id: walkin, branch_id: brMain, invoice_type: 'sales', status: 'paid',
          issue_date: '2026-09-19', due_date: '2026-09-19', currency: 'MWK', original_currency: 'MWK',
          exchange_rate: 1, original_amount: 150, functional_currency: 'MWK', functional_amount: 150,
          subtotal: 150, discount_amount: 0, discount_percent: 0, taxable_amount: 150, vat_amount: 0,
          wht_amount: 0, total_amount: 150, rate_date: '2026-09-19', rate_is_stale: false, created_by: 'cashier',
        },
        lines: [{ line_number: 1, description: 'Widget', quantity: 1, unit_price: 150, discount_percent: 0,
                  discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0, line_total: 150, product_id: prodLow }],
        payments: [{ amount: 150, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
                     functional_amount: 150, payment_date: '2026-09-19', client_key: crypto.randomUUID() }],
      };
      const first = await attempt(() => cashier(`select public.post_pos_sale_plan_gated($1::jsonb) as res`, [JSON.stringify(payload)]));
      check('POS: sale posts without error', first.refused === false, JSON.stringify(first));
      if (!first.refused) {
        const replay = await attempt(() => cashier(`select public.post_pos_sale_plan_gated($1::jsonb) as res`, [JSON.stringify(payload)]));
        const legs = (await q(`select
            (select count(*)::int from public.invoices where business_id=$1 and client_key=$2::uuid) inv,
            (select count(*)::int from public.journal_entries where business_id=$1 and posting_key like 'invoice:%') je,
            (select count(*)::int from public.stock_movements where business_id=$1 and source_type='invoice') moves`,
          [BIZ_A, payload.client_key])).rows[0];
        check('POS: one invoice, ledger entry and stock movement; replay is idempotent',
          !replay.refused && replay.rows[0].res.idempotent === true
          && Number(legs.inv) === 1 && Number(legs.je) >= 1 && Number(legs.moves) === 1,
          JSON.stringify({ replay: replay.refused ? replay : replay.rows[0].res, legs }));
      }
    }

    // ── 10. Quick sale still works end to end ──────────────────────────────
    const arAccount = (await q(`select id from public.accounts where business_id=$1 and code='1131'`, [BIZ_A])).rows[0].id;
    const quickPayload = {
      business_id: BIZ_A,
      client_key: crypto.randomUUID(),
      invoice: {
        business_id: BIZ_A, invoice_type: 'invoice', status: 'paid', contact_id: walkin,
        issue_date: '2026-09-02', due_date: '2026-09-02', currency: 'MWK', exchange_rate: 1,
        original_currency: 'MWK', original_amount: 750, functional_currency: 'MWK', functional_amount: 750,
        rate_date: '2026-09-02', rate_is_stale: false, subtotal: 750, discount_amount: 0,
        discount_percent: 0, taxable_amount: 750, vat_amount: 0, wht_amount: 0,
        total_amount: 750, amount_paid: 750, ar_account_id: arAccount, notes: null,
        branch_id: null, department_id: null, created_by: null,
      },
      lines: [{ line_number: 1, description: 'Widget', quantity: 1, unit_price: 750,
                tax_code: 'none', tax_rate: 0, tax_amount: 0, line_total: 750, product_id: prodLow }],
      stock_lines: [],
      subtotal: 750,
      vat_amount: 0,
    };
    const quick = await attempt(() => ownerA(`select public.save_quick_sale($1::jsonb) as res`, [JSON.stringify(quickPayload)]));
    check('quick sale: saved without error', quick.refused === false, JSON.stringify(quick));
    if (!quick.refused) {
      const inv = (await q(`select id, journal_entry_id from public.invoices
                             where business_id=$1 and client_key=$2::uuid`,
        [BIZ_A, quickPayload.client_key])).rows[0];
      // save_quick_sale links its entries by source_type/source_id.
      const je = (await q(`select count(*)::int n from public.journal_entries
                            where business_id=$1 and source_type='invoice' and source_id=$2`,
        [BIZ_A, inv && inv.id])).rows[0];
      check('quick sale: invoice saved with its ledger entries',
        Boolean(inv) && Boolean(inv.journal_entry_id) && Number(je.n) >= 1, JSON.stringify({ inv, je }));
    }

    console.log(`\nVIEW ISOLATION TESTS COMPLETE: ${pass} passed, ${failN} failed`);
    if (failN > 0) process.exitCode = 1;
  } catch (e) {
    console.log('HARNESS ERROR', (e && e.message) || e);
    process.exitCode = 1;
  }

  await c.end();
  try { await PG.stop(); } catch { /* already stopped */ }
}

main().catch((e) => { console.log('HARNESS ERROR', (e && e.message) || e); process.exit(1); });
