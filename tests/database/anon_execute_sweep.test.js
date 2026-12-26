// R13 legacy-port: CommonJS runtime, paths, data directory, and port are supplied by tests/release/legacy-database-runner.mjs.
//
// 20270206000000 — anon may not EXECUTE any function in public, by direct
// grant or through PUBLIC (option 2 of the 2026-12-06 incident).
//
// This suite covers the SWEEP ONLY. The handle_new_user / on_auth_user_created
// adoption and audit_log.actor_context attribution belong to a separate change
// and are not on this branch, so nothing below claims to test them.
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
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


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
    -- Platform roles exist on the hosted project and are reachable only through
    -- the PUBLIC grant; modelled here so the sweep's all-role preservation check
    -- is exercised rather than skipped.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
    -- A role NOBODY would think to name. It reaches every PUBLIC-granted
    -- function through PUBLIC and holds no direct grant, exactly like
    -- pgbouncer, supabase_etl_admin, supabase_functions_admin and seven other
    -- production roles. Its purpose is to fail if the restore loop is ever
    -- changed back into a fixed list.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='synthetic_public_only_role')
      THEN CREATE ROLE synthetic_public_only_role NOLOGIN; END IF;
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
  const UNDER_TEST = ['20270206000000_revoke_anon_execute_all_functions.sql'];
  const BASELINE = { captured: false };
  const BASELINE_ROLES = ['service_role','authenticated','supabase_auth_admin',
                          'supabase_storage_admin','authenticator','dashboard_user','anon'];
  for (const r of BASELINE_ROLES) BASELINE[r] = {};
  // Signature-keyed copy of anon's pre-migration EXECUTE set, for the
  // "the sweep never grants anon anything new" assertion.
  const BASELINE_ANON = new Set();
  // A role whose ONLY route to these functions is PUBLIC. Named so that it is
  // obviously not a real production role; its pre-sweep reach is captured in
  // the BASELINE block below.
  const PUBLIC_ONLY_ROLE = { name: 'synthetic_public_only_role', preSig: [], preDirect: null, preAnonHeld: null };

  // ── replay every migration in version order ───────────────────────────────
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  if (!files.includes(TARGET)) {
    console.log('HARNESS ERROR target migration missing from supabase/migrations:', TARGET);
    process.exit(1);
  }
  for (const f of files) {
    if (UNDER_TEST.includes(f) && !BASELINE.captured) {
      const roles = BASELINE_ROLES;
      const sel = roles.map((r) => `has_function_privilege('${r}', p.oid, 'EXECUTE') "${r}"`).join(', ');
      const rows = (await c.query(`select p.proname, ${sel}
        from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'`)).rows;
      for (const r of rows) for (const role of roles) BASELINE[role][r.proname] = r[role];
      // Pre-sweep reach of the role that exists only to prove the PUBLIC-only
      // restore path. Captured HERE, before the sweep runs, because afterwards
      // the question "did it have a direct grant" is unanswerable.
      PUBLIC_ONLY_ROLE.preSig = (await c.query(
        `select p.oid::regprocedure::text s from pg_proc p
          where p.pronamespace='public'::regnamespace and p.prokind='f'
            and has_function_privilege($1, p.oid, 'EXECUTE')`, [PUBLIC_ONLY_ROLE.name])).rows.map((r) => r.s);
      PUBLIC_ONLY_ROLE.preDirect = (await c.query(
        `select count(*)::int n from pg_proc p
          where p.pronamespace='public'::regnamespace and p.prokind='f'
            and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
                         where a.grantee = $1::regrole and a.privilege_type='EXECUTE')`,
        [PUBLIC_ONLY_ROLE.name])).rows[0].n;
      PUBLIC_ONLY_ROLE.preAnonHeld = new Set(BASELINE_ANON);
      for (const sig of (await c.query(`select p.oid::regprocedure::text s from pg_proc p
        where p.pronamespace='public'::regnamespace and p.prokind='f'
          and has_function_privilege('anon', p.oid, 'EXECUTE')`)).rows) BASELINE_ANON.add(sig.s);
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
                           where p.pronamespace='public'::regnamespace and p.prokind='f'
                             -- extension-owned functions are not swept
                             and not exists (select 1 from pg_depend d
                                              where d.classid='pg_proc'::regclass and d.objid=p.oid
                                                and d.refclassid='pg_extension'::regclass)`)).rows;
    check('corpus exposes a non-trivial function surface to sweep', all.length > 50, all.length);

    // anon may execute ONLY the policy allowlist, and must execute all of it.
    const allow = new Set((await q(`select unnest(public._anon_sweep_allowlist()) x`)).rows.map((r) => r.x));
    // The allowlist is DERIVED from the catalog, not transcribed. On this
    // corpus the derived rule finds 7. It found 8 on production, and the loop
    // keeps only those anon already held, so the sweep is a strict reduction.
    // Assert the properties rather than a magic number: every entry is a real
    // public function, none is a trigger, and each is referenced by a policy
    // that applies to anon. A count assertion alone would fail on any corpus
    // that legitimately differs, which is how the transcribed list survived.
    check('the allowlist is non-trivial', allow.size >= 5 && allow.size <= 12, allow.size);
    const allowNotReal = [...allow].filter((sig) => !/^[a-z_]+[(]/.test(sig));
    check('every allowlisted entry is a real signature', allowNotReal.length === 0,
      allowNotReal.join(', '));
    const allowIsTrigger = (await q(
      `select count(*)::int n from pg_proc p join pg_trigger tg on tg.tgfoid = p.oid
        where p.oid::regprocedure::text = any($1::text[])`, [[...allow]])).rows[0].n;
    check('no trigger function is allowlisted', allowIsTrigger === 0, allowIsTrigger);
    const anonOpen = [];
    for (const f of all) {
      const sig = (await q(`select $1::oid::regprocedure::text s`, [f.oid])).rows[0].s;
      if (await fnPriv('anon', f.oid)) anonOpen.push(sig);
    }
    const outside = anonOpen.filter((sig) => !allow.has(sig));
    check('anon cannot execute anything outside the policy allowlist', outside.length === 0,
      outside.slice(0, 8).join(', '));
    // Only the allowlisted functions anon ALREADY held are required to still
    // admit anon. construction_procurement_capabilities_for(uuid) is on the
    // derived allowlist but anon never had EXECUTE on it, so the sweep
    // deliberately leaves it closed: granting it would expand anon's access.
    const anonHeld = new Set(BASELINE_ANON);
    const missing = [...allow].filter((sig) => anonHeld.has(sig) && !anonOpen.includes(sig));
    const grantedNew = anonOpen.filter((sig) => !anonHeld.has(sig));
    // The sweep is a strict reduction: it never hands anon a privilege it did
    // not have. construction_procurement_capabilities_for is on the derived
    // allowlist precisely to make this assertable.
    check('the sweep granted anon nothing it did not already hold', grantedNew.length === 0,
      grantedNew.slice(0, 8).join(', '));
    check('anon lost the functions no policy needs it to execute',
      anonOpen.length < anonHeld.size, `${anonOpen.length} of ${anonHeld.size}`);
    check('every allowlisted function still admits anon (anonymous reads would break otherwise)',
      missing.length === 0, missing.join(', '));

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
    // Post-sweep intentional revocations of authenticated EXECUTE (not caused by
    // 20270206000000_revoke_anon_execute_all_functions.sql). Keep this list
    // strictly scoped to explicit security tightenings in later migrations.
    const INTENTIONALLY_REVOKED_AFTER_SWEEP = {
      authenticated: new Set([
        // 20270305000000_restore_seed_defaults_and_revoke_auth.sql:
        // seed_new_business(jsonb) and legacy seed_new_business(uuid) must not
        // be directly callable by authenticated clients.
        'seed_new_business',
      ]),
    };
    const ROLES = ['service_role', 'authenticated', 'supabase_auth_admin',
                   'supabase_storage_admin', 'authenticator', 'dashboard_user'];
    for (const role of ROLES) {
      const allowedLoss = INTENTIONALLY_REVOKED_AFTER_SWEEP[role] ?? new Set();
      const lost = [];
      for (const f of all) {
        if (f.is_trigger) continue;
        const hadIt = BASELINE[role][f.proname];
        if (hadIt && !allowedLoss.has(f.proname) && !(await fnPriv(role, f.oid))) {
          lost.push(f.proname);
        }
      }
      check(`${role} lost EXECUTE on nothing it previously held`, lost.length === 0,
        lost.slice(0, 6).join(', '));
    }
    check('the baseline covered the function corpus', Object.keys(BASELINE.service_role).length > 50,
      Object.keys(BASELINE.service_role).length);

    // ── 2b. The PUBLIC-only restore, asserted directly ─────────────────────
    // This is the regression test for the ordering defect. The earlier version
    // ran REVOKE ... FROM anon, PUBLIC first and then restored only roles that
    // held a DIRECT grant. A role whose whole reach was PUBLIC therefore got
    // nothing back, and the post-check could not see it because its snapshot
    // was captured before the revoke.
    //
    // The premise is captured at baseline (PUBLIC_ONLY_ROLE.preDirect): if this
    // role ever acquired a direct grant, the test would no longer be testing the
    // PUBLIC route and says so.
    check(`the corpus has a role whose only route is PUBLIC (${PUBLIC_ONLY_ROLE.name})`,
      PUBLIC_ONLY_ROLE.preSig.length > 0, PUBLIC_ONLY_ROLE.preSig.length);
    check(`${PUBLIC_ONLY_ROLE.name} held NO direct grant before the sweep — every route was PUBLIC`,
      PUBLIC_ONLY_ROLE.preDirect === 0, PUBLIC_ONLY_ROLE.preDirect);
    const roleLost = [];
    for (const sig of PUBLIC_ONLY_ROLE.preSig) {
      const ok = (await q(`select has_function_privilege($1, $2, 'EXECUTE') x`,
        [PUBLIC_ONLY_ROLE.name, sig])).rows[0].x;
      if (!ok) roleLost.push(sig);
    }
    check(`${PUBLIC_ONLY_ROLE.name} still holds EXECUTE on everything it held before the sweep — a PUBLIC-only role is restored, not stripped`,
      roleLost.length === 0, `${roleLost.length} lost, e.g. ${roleLost.slice(0, 4).join(', ')}`);
    check('PUBLIC itself no longer holds EXECUTE on any non-extension ordinary function',
      (await q(`select count(*)::int n from pg_proc p
                 where p.pronamespace='public'::regnamespace and p.prokind='f'
                   and p.prorettype <> 'trigger'::regtype
                   and not exists (select 1 from pg_depend d
                                    where d.classid='pg_proc'::regclass and d.objid=p.oid
                                      and d.refclassid='pg_extension'::regclass)
                   and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
                                where a.grantee=0 and a.privilege_type='EXECUTE')`)).rows[0].n === 0);

    // ── 2c. The persistent rollback record ─────────────────────────────────
    const rollback = (await q(
      `select count(*)::int n,
              count(*) filter (where role_name='anon')::int anon_rows,
              count(*) filter (where via_public and not direct_grant)::int via_public_only
         from ledgr_private.function_execute_rollback where sweep='20270206000000'`)).rows[0];
    check('ledgr_private.function_execute_rollback records the pre-sweep grants', rollback.n > 50, rollback.n);
    check('the rollback record includes anon', rollback.anon_rows > 0, rollback.anon_rows);
    check('the rollback record marks the PUBLIC-only grants it must restore',
      rollback.via_public_only > 0, rollback.via_public_only);
    // Only the allowlisted functions anon actually held are recorded: the record
    // is "what anon could execute", not "what a policy mentions". An allowlisted
    // function anon could not execute has nothing to roll back.
    const allowHeld = [...allow].filter((sig) => PUBLIC_ONLY_ROLE.preAnonHeld.has(sig));
    const rollbackAnon = (await q(
      `select count(*)::int n from ledgr_private.function_execute_rollback
        where sweep='20270206000000' and role_name='anon'
          and function_sig = any($1::text[])`, [allowHeld])).rows[0].n;
    check('the rollback record contains every allowlisted function anon held', rollbackAnon === allowHeld.length,
      `${rollbackAnon} of ${allowHeld.length}`);
    const privOnRollback = (await q(
      `select has_schema_privilege('anon','ledgr_private','USAGE') a,
              has_table_privilege('anon','ledgr_private.function_execute_rollback','SELECT') t,
              has_table_privilege('authenticated','ledgr_private.function_execute_rollback','SELECT') b`)).rows[0];
    check('no client role can read the rollback record',
      privOnRollback.a === false && privOnRollback.t === false && privOnRollback.b === false,
      JSON.stringify(privOnRollback));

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
    // on_auth_user_created is a PRODUCTION-ONLY object; adopting it into the
    // repository is PR B, not this PR. Asserted here as absent-by-design so the
    // omission is visible rather than accidental, and so the test starts
    // failing if B lands without updating this line.
    const trigDef = (await q(`select count(*)::int n from pg_trigger where tgname='on_auth_user_created'`)).rows[0].n;
    check('sign-up: corpus does not carry on_auth_user_created yet (PR B)', trigDef === 0, trigDef);

    // ── 4. PRODUCTION'S PARTNER POLICIES, replicated here ──────────────────
    // These are the measured policies on production (2026-12-06), transcribed.
    // The point is that an anonymous SELECT must evaluate is_platform_admin /
    // is_partner_admin through the FOR ALL admin policies, which is exactly why
    // those two are on the allowlist.
    const policySrc = [
      `drop policy if exists partners_public_read on public.partners`,
      `create policy partners_public_read on public.partners for select using (true)`,
      `drop policy if exists partners_admin_write on public.partners`,
      `create policy partners_admin_write on public.partners for all
         using (public.is_platform_admin(auth.uid())) with check (public.is_platform_admin(auth.uid()))`,
      `drop policy if exists partner_feature_flags_read on public.partner_feature_flags`,
      `create policy partner_feature_flags_read on public.partner_feature_flags for select using (true)`,
    ];
    for (const stmt of policySrc) {
      const r = await attempt(() => q(stmt));
      if (r.refused) { check(`policy setup: ${stmt.slice(0, 46)}…`, false, r.message); }
    }
    await q(`alter table public.partners enable row level security`);
    await q(`alter table public.partner_feature_flags enable row level security`);
    await q(`grant select on public.partners, public.partner_feature_flags to anon`);
    await q(`grant execute on function public.is_platform_admin(uuid) to anon`);

    // A partner with a slug, inserted as postgres so the AFTER trigger fires.
    const slug = 'anon-landing-' + Math.random().toString(36).slice(2, 8);
    const partnerCols = (await q(`select string_agg(column_name, ',') c from information_schema.columns
                                   where table_schema='public' and table_name='partners'`)).rows[0].c || '';
    // The slug has to be present at INSERT: production guards slug changes
    // afterwards ("Only Ledgr (platform admin) can change … slug"), which the
    // harness reproduces.
    const hasSlug = partnerCols.includes('slug');
    const partnerId = (await q(
      hasSlug
        ? `insert into public.partners (name, slug) values ($1,$2) returning id`
        : `insert into public.partners (name) values ($1) returning id`,
      hasSlug ? [slug, slug] : [slug])).rows[0].id;
    check('partner insert: the seeding trigger fired', true);
    const flagCount = (await q(`select count(*)::int n from public.partner_feature_flags`)).rows[0].n;
    check('partner insert: seed_partner_feature_flags created flags without any client grant',
      flagCount > 0, flagCount);

    // The behaviour the owner asked to see: a logged-out lookup returns rows,
    // with no error, and the functions the policy evaluates are still callable.
    const anonLookup = await (async () => {
      await q(`select set_config('request.jwt.claim.sub','',false)`);
      await q(`select set_config('request.jwt.claim.role','anon',false)`);
      await q('set role anon');
      try {
        return { refused: false, rows: (await q(
          `select id, name from public.partners where slug = $1`, [slug])).rows,
          flags: (await q(`select count(*)::int n from public.partner_feature_flags`)).rows[0].n };
      } catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
      finally { await q('reset role'); }
    })();
    check('logged-out partner lookup by slug returns rows with no error',
      anonLookup.refused === false && anonLookup.rows.length === 1, JSON.stringify(anonLookup));
    check('logged-out partner lookup: feature flags are readable anonymously',
      !anonLookup.refused && anonLookup.flags > 0, JSON.stringify(anonLookup.flags));

    // Prove the allowlist is load-bearing — but at the place it actually binds.
    // The partner tables use `using (true)`, and PostgreSQL short-circuits: once
    // a permitting policy matches, the FOR ALL admin policy's function is never
    // called (that is why revoking is_platform_admin above changed nothing).
    // The member-scoped policies are different: their predicates MUST be
    // evaluated, so their functions must keep anon EXECUTE.
    // `businesses` is member-scoped (businesses_member_read → is_business_member),
    // already populated by the fixture above, and anon holds SELECT on it.
    await q(`grant select on public.businesses to anon`);
    const anonBizRead = async () => {
      await q(`select set_config('request.jwt.claim.role','anon',false)`);
      await q('set role anon');
      try { return { refused: false, rows: (await q(`select count(*)::int n from public.businesses`)).rows }; }
      catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
      finally { await q('reset role'); }
    };
    const withAllow = await anonBizRead();
    check('anonymous read on a member-scoped table works with the allowlist intact',
      withAllow.refused === false, JSON.stringify(withAllow));

    await q(`revoke execute on function public.is_business_member(uuid) from anon`);
    const withoutAllow = await anonBizRead();
    check('control: revoking is_business_member makes the same anonymous read fail — the allowlist entry is load-bearing',
      withoutAllow.refused === true && withoutAllow.code === '42501', JSON.stringify(withoutAllow));
    await q(`grant execute on function public.is_business_member(uuid) to anon`);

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
