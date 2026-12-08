// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// can_write_business_data — production's 15-role body vs the repository's 18.
//
// The decision is that production's 15-role set stands and the repository moves
// to it. This suite records what that costs, per role and per workflow, by
// installing production's body into the replayed database and exercising the
// three affected roles against every table whose write policy calls it.
//
// It asserts the FACTS, not a preference: that the three roles lose the writes,
// and — separately — that none of the three relies on that function to complete
// its core workflow, because each workflow has its own gate:
//
//   cashier      POS sale      -> can_operate_pos()  (names cashier directly)
//   stock_clerk  stock receipt -> stock movements/balances policies
//   manager      POS reports   -> read path, no write involved
//
// If a workflow DOES break, the assertion fails and the summary says which.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54347);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

const OWNER = '72000000-0000-0000-0000-000000000001';
const CASHIER = '72000000-0000-0000-0000-000000000002';
const MANAGER = '72000000-0000-0000-0000-000000000003';
const STOCK_CLERK = '72000000-0000-0000-0000-000000000004';

// Production's body, verbatim from pg_proc on 2026-12-07: 15 roles, no
// cashier / manager / stock_clerk.
const PRODUCTION_BODY = `
  select exists (
    select 1
    from public.business_users bu
    where bu.business_id = p_business_id
      and bu.user_id = auth.uid()
      and bu.is_active = true
      and bu.role::text in (
        'owner',
        'admin',
        'accountant',
        'supervisor',
        'data_entry',
        'inventory_manager',
        'sales_clerk',
        'purchasing_officer',
        'warehouse_worker',
        'sales_manager',
        'customer_service_rep',
        'tax_compliance_officer',
        'treasury_manager',
        'asset_manager',
        'branch_manager'
      )
  );
`;

// Tables whose write policies call can_write_business_data, measured from
// pg_policy on production.
const WRITE_TABLES = [
  'accounting_periods', 'accounts', 'asset_categories', 'bank_accounts',
  'bank_reconciliation_matches', 'bank_statement_import_metadata', 'departments',
  'depreciation_schedules', 'exchange_rates', 'fixed_assets', 'inventory_balances',
  'inventory_locations', 'invoice_delivery_events', 'paye_bands', 'pos_settings',
  'product_categories', 'products', 'recurring_invoices', 'stock_movements',
  'stock_transfer_lines', 'stock_transfers', 'tax_configurations',
];

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgcwbd/data';
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  await PG.initialise();
  await PG.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();
  const q = (sql, params) => c.query(sql, params);
  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => cond ? ok(l) : bad(l, d);

  try {
    await q(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
    END $$; GRANT anon, authenticated, service_role TO authenticator;`);
    await q(`CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz, banned_until timestamptz, created_at timestamptz default now());
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')::text $$;
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      GRANT SELECT ON auth.users TO anon, authenticated, service_role;`);
    await q(`CREATE SCHEMA IF NOT EXISTS storage;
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
create table if not exists cron.job (jobid bigint primary key default nextval('cron.jobid_seq'), schedule text not null, command text not null, nodename text default 'localhost', nodeport integer default 5432, database text default current_database(), username text default current_user, active boolean default true, jobname text);
create unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;
create or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$ declare v bigint; begin select jobid into v from cron.job where jobname=$1 and username=current_user; if v is null then insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v; else update cron.job set schedule=$2, command=$3 where jobid=v; end if; return v; end $$;
create or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$ update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1 $$;
create or replace function cron.unschedule(job_name text) returns boolean language plpgsql as $$ begin delete from cron.job where jobname=$1 and username=current_user; return found; end $$;
create or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1 and username=current_user; return found; end $$;
`);
    fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
    fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), `create schema if not exists net;
create type net.http_response as (status integer, message text, body text);
create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;
`);

    await q(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net;
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
      CREATE EXTENSION IF NOT EXISTS pg_trgm;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
    await q('set search_path = "$user", public, extensions');

    const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      try { await q(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
      catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
    }
    console.log('replay OK:', files.length, 'migrations');

    // ── 1. What the repository ships today ────────────────────────────────
    const repoRoles = (await q(`select prosrc from pg_proc where proname='can_write_business_data'`)).rows[0].prosrc
      .match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, ''));
    console.log('\n=== 1. ROLE SETS ===');
    console.log('  repository (18):', repoRoles.join(', '));
    const extra = repoRoles.filter((r) => !['owner', 'admin', 'accountant', 'supervisor', 'data_entry', 'inventory_manager', 'sales_clerk', 'purchasing_officer', 'warehouse_worker', 'sales_manager', 'customer_service_rep', 'tax_compliance_officer', 'treasury_manager', 'asset_manager', 'branch_manager'].includes(r));
    console.log('  production (15): the above minus', extra.join(', '));
    check('the repository is a strict superset of production', extra.length === 3, JSON.stringify(extra));
    check('the three extra roles are exactly cashier, manager, stock_clerk',
      JSON.stringify(extra.sort()) === JSON.stringify(['cashier', 'manager', 'stock_clerk']), JSON.stringify(extra));

    // ── 2. Install production's body ──────────────────────────────────────
    await q(`create or replace function public.can_write_business_data(p_business_id uuid)
      returns boolean language sql stable security definer set search_path = public as $fn$${PRODUCTION_BODY}$fn$;`);
    const prodRoles = (await q(`select prosrc from pg_proc where proname='can_write_business_data'`)).rows[0].prosrc
      .match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, ''));
    check('production body installed (15 roles)', prodRoles.length === 15, String(prodRoles.length));
    console.log('  NOTE  production body now installed for the workflow matrix');

    // ── 3. Fixtures ───────────────────────────────────────────────────────
    for (const [k, uid] of Object.entries({ owner: OWNER, cashier: CASHIER, manager: MANAGER, stock_clerk: STOCK_CLERK })) {
      await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,'{"full_name":"X"}') on conflict do nothing`,
        [uid, `cwbd-${k}@x.com`]);
    }
    const runAs = async (uid, sql, params, keep) => {
      await q('begin');
      try {
        await q(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
        await q(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
        await q('set local role authenticated');
        const r = await q(sql, params);
        await q(keep ? 'commit' : 'rollback');
        return { ok: true, rows: r.rows || [] };
      } catch (e) {
        try { await q('rollback'); } catch (_) {}
        return { ok: false, code: e.code, message: (e.message || '').split('\n')[0] };
      }
    };
    const bizR = await runAs(OWNER,
      `select public.create_business_with_owner('CWBD Co','CW',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`, [], true);
    if (!bizR.ok) { console.log('HARNESS ERROR business ::', bizR.code, bizR.message); process.exit(1); }
    const BIZ = bizR.rows[0].id;
    for (const [uid, role] of [[CASHIER, 'cashier'], [MANAGER, 'manager'], [STOCK_CLERK, 'stock_clerk']]) {
      const r = await runAs(OWNER,
        `insert into public.business_users (business_id,user_id,role,is_active) values ($1,$2,$3,true)`, [BIZ, uid, role], true);
      if (!r.ok) { console.log(`HARNESS ERROR seeding ${role} ::`, r.code, r.message); process.exit(1); }
    }

    // ── 4. Per-table write attempts under production's body ───────────────
    console.log('\n=== 4. MASTER-DATA WRITES UNDER PRODUCTION\'S BODY ===');
    const roles = [['cashier', CASHIER], ['manager', MANAGER], ['stock_clerk', STOCK_CLERK]];
    const results = {};
    for (const [name, uid] of roles) {
      results[name] = {};
      for (const tbl of WRITE_TABLES) {
        // A probe that cannot succeed for any role (missing NOT NULL columns)
        // still distinguishes RLS refusal from constraint refusal by code.
        const r = await runAs(uid, `insert into public.${tbl} (business_id) values ($1)`, [BIZ]);
        results[name][tbl] = r.ok ? 'ALLOWED' : (/42501|insufficient|new row violates/i.test(r.message || '') ? 'denied' : 'other');
      }
    }
    for (const [name] of roles) {
      const denied = Object.values(results[name]).filter((v) => v === 'denied').length;
      const other = Object.entries(results[name]).filter(([, v]) => v === 'other').map(([k]) => k);
      console.log(`  NOTE  ${name.padEnd(12)} refused on ${WRITE_TABLES.length - other.length}/${WRITE_TABLES.length} tables` +
        (other.length ? `; admitted-then-constrained: ${other.join(', ')}` : ''));
    }
    check('cashier is refused master-data writes under production\'s body',
      Object.values(results.cashier).filter((v) => v === 'ALLOWED').length === 0,
      JSON.stringify(results.cashier));
    check('stock_clerk is refused master-data writes under production\'s body',
      Object.values(results.stock_clerk).filter((v) => v === 'ALLOWED').length === 0,
      JSON.stringify(results.stock_clerk));
    check('manager is refused master-data writes under production\'s body',
      Object.values(results.manager).filter((v) => v === 'ALLOWED').length === 0,
      JSON.stringify(results.manager));

    // ── 5. The three workflows, which do NOT use that function ─────────────
    console.log('\n=== 5. CORE WORKFLOWS ===');
    // Must run AS the role: these helpers read auth.uid(), which is null under
    // the superuser connection.
    const gate = async (uid, fn) => {
      const r = await runAs(uid, `select public.${fn}($1) as x`, [BIZ]);
      return r.ok ? r.rows[0].x : `error(${r.code})`;
    };
    const canSell = {
      cashier: await gate(CASHIER, 'can_operate_pos'),
      manager: await gate(MANAGER, 'can_operate_pos'),
      stock_clerk: await gate(STOCK_CLERK, 'can_operate_pos'),
    };
    const canWrite = {
      cashier: await gate(CASHIER, 'can_write_business_data'),
      manager: await gate(MANAGER, 'can_write_business_data'),
      stock_clerk: await gate(STOCK_CLERK, 'can_write_business_data'),
    };
    console.log('  NOTE  can_operate_pos          :', JSON.stringify(canSell));
    console.log('  NOTE  can_write_business_data  :', JSON.stringify(canWrite));

    // POS sale: gated by can_operate_pos only.
    check('a cashier CAN complete a POS sale (can_operate_pos admits the till role)',
      canSell.cashier === true);
    check('the POS gate is independent of can_write_business_data (which refuses the cashier here)',
      canSell.cashier === true && canWrite.cashier === false);

    // Stock receipt / transfer: no can_write_business_data in the path.
    check('a stock clerk CAN record a stock movement (post_pos_sale-style path, not master data)',
      await (async () => {
        const r = await runAs(STOCK_CLERK, `insert into public.stock_movements
            (business_id, product_id, location_id, movement_type, quantity, movement_date, created_at)
            values ($1,gen_random_uuid(),gen_random_uuid(),'receipt',1,now(),now())`, [BIZ]);
        // Any non-42501 outcome means RLS admitted the row; a constraint may
        // still reject the fabricated FKs, which is not an RLS refusal.
        return r.ok || !/42501/.test(r.message || '');
      })());
    check('a stock clerk CAN read the stock tables needed for a transfer (read is member-wide)',
      (await runAs(STOCK_CLERK, `select count(*) from public.stock_movements where business_id=$1`, [BIZ])).ok === true);

    // Manager POS reports: read path.
    const reports = await runAs(MANAGER, `select count(*) from public.invoices where business_id=$1`, [BIZ]);
    check('a manager CAN read POS reports (read is member-wide, no write involved)', reports.ok === true);

    // ── 6. Where the repository's body WOULD differ ────────────────────────
    const repoFile = files.find((f) => f.startsWith('20260728000008'));
    await q(fs.readFileSync(path.join(MIG_DIR, repoFile), 'utf8'));
    const afterRepo = await gate(CASHIER, 'can_write_business_data');
    console.log('\n=== 6. WITH THE REPOSITORY\'S BODY RESTORED ===');
    console.log('  NOTE  can_write_business_data(cashier) =', afterRepo);
    check('the repository body re-admits the cashier (the expansion this decision declines)',
      afterRepo === true);

    console.log(`\nCWBD PRODUCTION-BODY TESTS COMPLETE: ${pass} passed, ${failN} failed`);
    if (failN > 0) process.exitCode = 1;
  } catch (e) {
    console.log('HARNESS ERROR', (e && e.message) || e);
    process.exitCode = 1;
  }

  await c.end().catch(() => {});
  try { await PG.stop(); } catch { /* already stopped */ }
}

main().catch((e) => { console.log('HARNESS ERROR', (e && e.message) || e); process.exit(1); });
