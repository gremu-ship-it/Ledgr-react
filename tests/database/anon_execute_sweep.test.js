// R13 legacy-port: CommonJS runtime, paths, data directory, and port are supplied by tests/release/legacy-database-runner.mjs.
//
// 20270206000000 — anon may not EXECUTE any function in public, by direct
// grant or through PUBLIC (option 2 of the 2026-12-06 incident). Also covers
// 20270206000001 (production drift for on_auth_user_created, and the new
// audit_log.actor_context attribution).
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
const TARGET = '20270206000000_revoke_anon_execute_all_functions.sql';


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
    CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz, banned_until timestamptz, created_at timestamptz default now());
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;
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
  await c.query(`-- PRODUCTION-LIKE FUNCTION DEFAULTS (this test only). Measured on the
    -- hosted project 2026-12-06: functions created in public get EXECUTE for
    -- anon, authenticated and service_role from the platform default ACLs.
    -- Without modelling that, section 1 of the migration would be a no-op and
    -- every "refused" assertion would be satisfied by the absence of the
    -- grant rather than by the revoke.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
  // Supabase runs migration sessions with `extensions` in the search_path.
  await c.query('set search_path = "$user", public, extensions');

  // ── BASELINE: grants captured in this same replay, immediately before the
  // two migrations under test execute. Replaying the corpus twice is not an
  // option — the migrations are not idempotent (e.g. CREATE TYPE tax_return_status).
  const UNDER_TEST = ['20270206000000_revoke_anon_execute_all_functions.sql',
                      '20270206000001_governance_audit_attribution_and_legacy_drift.sql'];
  const BASELINE = { svc: {}, auth: {}, captured: false };

  // ── replay every migration in version order ───────────────────────────────
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  if (!files.includes(TARGET)) {
    console.log('HARNESS ERROR target migration missing from supabase/migrations:', TARGET);
    process.exit(1);
  }
  for (const f of files) {
    if (UNDER_TEST.includes(f) && !BASELINE.captured) {
      const rows = (await c.query(`select p.proname,
          has_function_privilege('service_role', p.oid, 'EXECUTE') svc,
          has_function_privilege('authenticated', p.oid, 'EXECUTE') auth
        from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'`)).rows;
      for (const r of rows) { BASELINE.svc[r.proname] = r.svc; BASELINE.auth[r.proname] = r.auth; }
      BASELINE.captured = true;
      console.log('baseline grants captured for', rows.length, 'functions before', f);
    }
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



    const svcCall = async (sql, params) => {
      await q(`select set_config('request.jwt.claim.sub','',false)`);
      await q(`select set_config('request.jwt.claim.role','service_role',false)`);
      await q('set role service_role');
      try { return { refused: false, rows: (await q(sql, params)).rows }; }
      catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
      finally { await q('reset role'); }
    };
    const anonCallCtx = async (sql, params) => {
      await q(`select set_config('request.jwt.claim.sub','',false)`);
      await q(`select set_config('request.jwt.claim.role','anon',false)`);
      await q('set role anon');
      try { return { refused: false, rows: (await q(sql, params)).rows }; }
      catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
      finally { await q('reset role'); }
    };

    // ── 1. The sweep: anon and PUBLIC hold nothing on ANY function ──────────
    const fnPriv = async (role, oid) =>
      (await q(`select has_function_privilege($1, $2::oid, 'EXECUTE') x`, [role, oid])).rows[0].x;

    const all = (await q(`select p.oid, p.proname,
                                 pg_get_function_identity_arguments(p.oid) args,
                                 p.prorettype = 'trigger'::regtype is_trigger
                            from pg_proc p
                           where p.pronamespace='public'::regnamespace and p.prokind='f'`)).rows;
    check('corpus exposes a non-trivial function surface to sweep', all.length > 50, all.length);

    const anonOpen = [];
    for (const f of all) if (await fnPriv('anon', f.oid)) anonOpen.push(`${f.proname}(${f.args})`);
    check('anon cannot execute ANY function in public', anonOpen.length === 0,
      anonOpen.slice(0, 8).join(', '));

    const publicOpen = [];
    for (const f of all) {
      if (f.is_trigger) continue;
      const direct = (await q(`select exists (select 1 from aclexplode(
          coalesce((select proacl from pg_proc where oid=$1::oid), acldefault('f',(select proowner from pg_proc where oid=$1::oid))))
          a where a.grantee=0 and a.privilege_type='EXECUTE') x`, [f.oid])).rows[0].x;
      if (direct) publicOpen.push(f.proname);
    }
    check('PUBLIC holds no EXECUTE on any ordinary function', publicOpen.length === 0,
      publicOpen.slice(0, 8).join(', '));

    // ── 2. Every role except anon keeps its effective access ────────────────
    // Recorded before the sweep from the corpus itself is impossible here
    // (the sweep already ran), so the property asserted is the one that
    // matters operationally: the two client roles that call RPCs still reach
    // the RPCs, and no ordinary function lost service_role.
    // Baseline measured from an independent replay of the corpus WITHOUT the
    // two migrations under test, written by the harness before they ran.
    const svcLost = [];
    for (const f of all) {
      if (f.is_trigger) continue;
      const hadIt = BASELINE.svc[f.proname];
      const hasIt = await fnPriv('service_role', f.oid);
      if (hadIt && !hasIt) svcLost.push(f.proname);
    }
    check('service_role lost EXECUTE on nothing it previously held', svcLost.length === 0,
      svcLost.slice(0, 8).join(', '));
    check('the baseline covered the function corpus', Object.keys(BASELINE.svc).length > 50,
      Object.keys(BASELINE.svc).length);

    const authHas = async (name) => (await q(
      `select has_function_privilege('authenticated', p.oid, 'EXECUTE') x from pg_proc p
        where p.pronamespace='public'::regnamespace and p.proname=$1 and p.prokind='f' limit 1`,
      [name])).rows[0].x;
    check('authenticated keeps EXECUTE on the app-called RPC create_business_with_owner',
      (await authHas('create_business_with_owner')) === true);
    check('authenticated keeps EXECUTE on manufacturing_wo_create', (await authHas('manufacturing_wo_create')) === true);
    check('authenticated keeps EXECUTE on save_quick_sale', (await authHas('save_quick_sale')) === true);

    // ── 3. Trigger functions: no client grants, and they still fire ─────────
    // PostgreSQL does not check EXECUTE when a trigger fires, which is the
    // whole reason trigger functions can be closed to every client role.
    const trigFns = all.filter((f) => f.is_trigger);
    check('the corpus has trigger functions to test', trigFns.length >= 2, trigFns.length);
    const trigOpen = [];
    for (const f of trigFns) {
      for (const role of ['anon', 'authenticated']) {
        if (await fnPriv(role, f.oid)) trigOpen.push(`${role}:${f.proname}`);
      }
    }
    check('trigger functions grant EXECUTE to no client role', trigOpen.length === 0, trigOpen.join(', '));

    // sign-up: the AFTER INSERT on auth.users still provisions user_profiles.
    const newUser = '50000000-0000-0000-0000-00000000000a';
    const signup = await attempt(() => q(
      `insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,'{"full_name":"Trigger Signup"}')`,
      [newUser, 'trigger-signup@x.com']));
    check('sign-up: auth.users insert succeeds', signup.refused === false, JSON.stringify(signup));
    const prof = (await q(`select count(*)::int n from public.user_profiles where id=$1`, [newUser])).rows[0].n;
    check('sign-up: on_auth_user_created fired and provisioned the profile', prof === 1, prof);
    const trigDef = (await q(`select count(*)::int n from pg_trigger where tgname='on_auth_user_created'`)).rows[0].n;
    check('sign-up: the trigger is created by the migration corpus (production drift closed)', trigDef === 1, trigDef);

    // partner insert: the AFTER INSERT on partners still seeds feature flags.
    const BIZ_A2 = (await asUser(U.ownerA)(`select public.create_business_with_owner('Trigger Co','TC',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;
    check('app RPC: create_business_with_owner still works for a signed-in user', Boolean(BIZ_A2));
    const partnerCols = (await q(`select string_agg(column_name, ',') c from information_schema.columns
                                   where table_schema='public' and table_name='partners'`)).rows[0].c || '';
    if (partnerCols.includes('name')) {
      const pname = 'Trigger Partner ' + Math.random().toString(36).slice(2, 8);
      const pIns = await attempt(() => q(`insert into public.partners (name) values ($1) returning id`, [pname]));
      check('partner insert: succeeds anonymously-shaped (service path), trigger fires',
        pIns.refused === false, JSON.stringify(pIns));
      const seeded = (await q(`select count(*)::int n from public.partner_feature_flags`)).rows[0].n;
      check('partner insert: seed_partner_feature_flags fired (rows exist)', seeded > 0, seeded);
    } else {
      check('partner insert: partners column shape unexpected, trigger test skipped explicitly', false, partnerCols);
    }

    // ── 4. 20270206000001: audit attribution ───────────────────────────────
    const col = (await q(`select count(*)::int n from information_schema.columns
                           where table_schema='public' and table_name='audit_log'
                             and column_name='actor_context'`)).rows[0].n;
    check('audit_log.actor_context column added', col === 1, col);
    const ctxRole = await svcCall(`select public.audit_actor_context() c`);
    check('audit_actor_context reports the service-role request path',
      !ctxRole.refused && /jwt=service_role/.test(ctxRole.rows[0].c), JSON.stringify(ctxRole.rows));
    const ctxAnon = await anonCallCtx(`select public.audit_actor_context() c`);
    check('audit_actor_context is not callable by anon', ctxAnon.refused === true, JSON.stringify(ctxAnon));

    // ── 5. The two incident functions remain closed ────────────────────────
    for (const fn of ['public.set_user_business_access(text,uuid[],text,boolean)',
                      'public.diagnose_user_login(text)']) {
      check(`${fn}: anon refused`, (await q(`select has_function_privilege('anon',$1,'EXECUTE') x`, [fn])).rows[0].x === false);
      check(`${fn}: service_role allowed`, (await q(`select has_function_privilege('service_role',$1,'EXECUTE') x`, [fn])).rows[0].x === true);
    }

    console.log(`\nANON EXECUTE SWEEP TESTS COMPLETE: ${pass} passed, ${failN} failed`);
    if (failN > 0) process.exitCode = 1;
  } catch (e) {
    console.log('HARNESS ERROR', (e && e.message) || e);
    process.exitCode = 1;
  }

  await c.end();
  try { await PG.stop(); } catch { /* already stopped */ }
}

main().catch((e) => { console.log('HARNESS ERROR', (e && e.message) || e); process.exit(1); });
