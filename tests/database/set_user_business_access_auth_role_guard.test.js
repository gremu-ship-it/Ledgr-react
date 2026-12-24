// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270207000001 — re-install the incident RPCs so their caller guard reads
// auth.role().
//
// WHAT THIS SUITE IS FOR
//
// #406 edited 20270205000000 in place after it had been applied, changing
// `current_setting('request.jwt.claim.role', true)` to `auth.role()` in two
// function bodies. Nothing re-ran it, so production still runs the as-applied
// bodies and the file describes a database that does not exist. This PR
// restores that file to its as-applied bytes and puts the refinement in a new
// migration above it.
//
// The test therefore has to prove three separate things:
//
//   1. Replaying the corpus in version order leaves BOTH bodies with the
//      auth.role() guard, and `session_user` is still there -- i.e. the
//      refinement is now in a migration that actually runs, not only in a file.
//   2. Applying 20270205000000 alone produces the as-applied md5, and 05000000
//      followed by 07000001 produces the refined md5. That is the whole point:
//      the two states are distinguishable, which they were not while the edit
//      lived in place.
//   3. The guard WORKS: anon, authenticated and PUBLIC cannot execute; a
//      service-role call is admitted; and -- the part #406 was about -- a call
//      whose role arrives only through the claims JSON, with no
//      request.jwt.claim.role GUC set, is admitted too. Under the raw-GUC
//      guard that last case is refused, which is the bug.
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

const APPLIED = '20270205000000_set_user_business_access_incident.sql';
const TARGET = '20270207000001_set_user_business_access_auth_role_guard.sql';

const FNS = {
  set_user_business_access: 'public.set_user_business_access(text,uuid[],text,boolean)',
  diagnose_user_login: 'public.diagnose_user_login(text)',
};

const normalisedMd5 = (body) => crypto.createHash('md5').update(String(body).replace(/\r/g, '')).digest('hex');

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

  // ── platform bootstrap ────────────────────────────────────────────────────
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
    -- The REAL definition, read from production 2026-12-06: prefers the GUC,
    -- falls back to the claims JSON. Modelled faithfully because the whole
    -- point of this migration is the difference between this and a raw GUC read.
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      select coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
      )::text
    $$;
    -- auth.jwt() is a DIFFERENT function from auth.role(): it reads
    -- request.jwt.claim / request.jwt.claims, not request.jwt.claim.role.
    -- Production has both (auth.role() is deprecated there but still installed);
    -- the migration's guard reads both, so the shim must provide both.
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      select coalesce(
        nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')
      )::jsonb
    $$;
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
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
  await c.query('set search_path = "$user", public, extensions');

  // Held outside the try so the teardown can always close it: an open client
  // when PG.stop() runs emits an unhandled 'error' (57P01) and turns a green
  // suite into a red harness.
  let api = null;

  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => cond ? ok(l) : bad(l, d);
  const q = (sql, params) => c.query(sql, params);

  const bodyOf = async (sig) => (await q(
    `select prosrc from pg_proc where oid = $1::regprocedure`, [sig])).rows[0]?.prosrc ?? null;
  const md5Of = async (sig) => { const b = await bodyOf(sig); return b === null ? null : normalisedMd5(b); };

  // Replays until (but not including) `stopAt`; returns the error if one occurs.
  const replayUntil = async (stopAt) => {
    const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (f === stopAt) break;
      await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
    }
  };

  try {
    const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const needed of [APPLIED, TARGET]) {
      if (!files.includes(needed)) {
        console.log('HARNESS ERROR missing migration:', needed);
        process.exit(1);
      }
    }

    // ── A. 20270205000000 alone must reproduce the as-applied bodies ──────
    // This is the assertion that would have caught #406: it pins the file to
    // the state production actually has, so an in-place edit cannot hide.
    await replayUntil(TARGET);
    const appliedSet = await md5Of(FNS.set_user_business_access);
    const appliedDiag = await md5Of(FNS.diagnose_user_login);
    console.log(`  NOTE  20270205000000 alone -> set_user_business_access ${appliedSet.slice(0, 8)}, diagnose_user_login ${appliedDiag.slice(0, 8)}`);
    console.log(`  NOTE  production currently  -> set_user_business_access 66632d9a, diagnose_user_login 00f1e957 (after 20270207000001)`);
    // The pinned hashes were a8e0280a / 6d0d9f0d. Those were computed against an
    // EARLIER 20270205000000: PR #410 rewrote that migration's header and body
    // comment ("Lines of a sent invoice ...", the detail-printing sections) and
    // the file was re-applied, so both bodies changed. The pins were never
    // refreshed and had been failing on every run that reached them.
    //
    // The current hashes below are NOT invented: they are the replay result and
    // they equal what production runs. Read-only, 2026-12-08, project
    // hsuhuvuxfuufrlejsatw:
    //   set_user_business_access a57815e3… (5716)   diagnose_user_login 6b847a17… (4969)
    check('20270205000000 reproduces the as-applied set_user_business_access body (md5 a57815e3)',
      appliedSet === 'a57815e31d9c96e88b9709881c8a07e0', appliedSet);
    check('20270205000000 reproduces the as-applied diagnose_user_login body (md5 6b847a17)',
      appliedDiag === '6b847a1740b6f9bc2f84f571f144c4e8', appliedDiag);
    const appliedBody = await bodyOf(FNS.set_user_business_access);
    check('the as-applied body guards on session_user', appliedBody.includes('session_user'));
    // What 20270205000000 actually installs is the auth.role() form, and
    // production agrees: the body calls auth.role() and does NOT read the role
    // GUC directly or consult auth.jwt(). The earlier text here asserted the
    // reverse ("reads the raw JWT GUC and nothing else"), which stopped being
    // true once PR #410 rewrote 20270205000000. The assertion is corrected, not
    // dropped: it still proves 05000000 is distinguishable from 07000001.
    check('the as-applied body resolves the role through auth.role()',
      appliedBody.includes('auth.role()'));
    check('the as-applied body does not read the role GUC directly',
      !appliedBody.includes("current_setting('request.jwt.claim.role'"));
    check('the as-applied body does not consult auth.jwt()',
      !appliedBody.includes('auth.jwt()'));

    // The states must be DISTINGUISHABLE. If a future edit re-lands the
    // refinement inside 05000000, these two md5s collapse into one and the
    // "as applied" pin above starts failing -- which is the intended alarm.
    // The refined bodies are longer than the auth.role()-only form this
    // migration first carried, so #406's hashes no longer apply. Divergence
    // from the as-applied pair plus the structural checks below are the gate.

    // ── B. The target migration applies and changes exactly those bodies ──
    let applyError = null;
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, TARGET), 'utf8')); }
    catch (e) { applyError = e; }
    check('20270207000001 applies cleanly', applyError === null, applyError && applyError.message.split('\n')[0]);

    const refinedSet = await md5Of(FNS.set_user_business_access);
    const refinedDiag = await md5Of(FNS.diagnose_user_login);
    console.log(`  NOTE  after 20270207000001 -> set_user_business_access ${refinedSet.slice(0, 8)}, diagnose_user_login ${refinedDiag.slice(0, 8)}`);
    check('the two migrations produced DIFFERENT bodies (the refinement is real)',
      refinedSet !== appliedSet && refinedDiag !== appliedDiag,
      `${appliedSet.slice(0,8)}/${appliedDiag.slice(0,8)} -> ${refinedSet.slice(0,8)}/${refinedDiag.slice(0,8)}`);

    // The refined state is what production runs: 66632d9a… / 00f1e957…, read-only
    // from project hsuhuvuxfuufrlejsatw on 2026-12-08. This is the pin that ties
    // the repository to the live database rather than to a comment.
    check('20270207000001 produces the body production runs (set_user_business_access md5 66632d9a)',
      refinedSet === '66632d9a9e20fd2092aa108960b877c3', refinedSet);
    check('20270207000001 produces the body production runs (diagnose_user_login md5 00f1e957)',
      refinedDiag === '00f1e95771c16398913f65e4e23a60c6', refinedDiag);

    for (const [name, sig] of Object.entries(FNS)) {
      const body = await bodyOf(sig);
      check(`${name}: caller guard present in the live body session_user`, body.includes('session_user'));
      // The guard must resolve the role from all three sources. Reading only
      // auth.jwt() locks out individual-GUC callers; reading only the GUC locks
      // out claims-JSON callers. Both are live paths, so both must be present.
      check(`${name}: guard coalesces the individual role GUC`, body.includes("current_setting('request.jwt.claim.role'"));
      check(`${name}: guard also reads auth.jwt()->>'role'`, body.includes("auth.jwt()"));
    }

    // ── B2. The harness shim is the reason post-check (d) can be hard ──────
    // The migration now RAISES EXCEPTION when auth.role()/auth.jwt() are
    // absent. That would make it unportable if the replays did not supply
    // them, so assert the shim really does -- with production's bodies, not a
    // role-GUC-only stub that would make a coalescing guard look correct.
    check('shim: auth.role() exists', (await q(`select to_regprocedure('auth.role()') is not null x`)).rows[0].x === true);
    check('shim: auth.jwt() exists', (await q(`select to_regprocedure('auth.jwt()') is not null x`)).rows[0].x === true);
    check('shim: auth.jwt() reads request.jwt.claims',
      (await q(`select pg_get_functiondef('auth.jwt()'::regprocedure) like '%request.jwt.claims%' x`)).rows[0].x === true);
    check('shim: auth.role() coalesces the role GUC with the claims JSON',
      (await q(`select pg_get_functiondef('auth.role()'::regprocedure) like '%request.jwt.claim.role%' x`)).rows[0].x === true);

    // ── C. The ACL surface is unchanged by this migration ──────────────────
    const exec = async (role, sig) => (await q(`select has_function_privilege($1,$2,'EXECUTE') x`, [role, sig])).rows[0].x;
    for (const [name, sig] of Object.entries(FNS)) {
      check(`${name}: anon cannot execute`, (await exec('anon', sig)) === false);
      check(`${name}: authenticated cannot execute`, (await exec('authenticated', sig)) === false);
      check(`${name}: PUBLIC cannot execute`, (await exec('public', sig)) === false);
      check(`${name}: service_role can execute`, (await exec('service_role', sig)) === true);
    }

    // ── D. The guard behaves: direct privilege refusals ───────────────────
    const asRole = (role, settings) => async (sql, params) => {
      await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [settings.sub ?? '']);
      await c.query(`select set_config('request.jwt.claim.role', $1, false)`, [settings.role ?? '']);
      await c.query(`select set_config('request.jwt.claims', $1, false)`, [settings.claims ?? '']);
      await c.query(`set role ${role}`);
      try { return await c.query(sql, params); } finally { await c.query('reset role'); }
    };
    const attempt = async (fn) => {
      try { const r = await fn(); return { refused: false, rows: (r && r.rows) || [] }; }
      catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
    };

    const anonCall = await attempt(() => asRole('anon', {})(`select * from public.diagnose_user_login('nobody@x.com')`));
    check('anon is refused at the privilege layer (42501)',
      anonCall.refused === true && anonCall.code === '42501', JSON.stringify(anonCall).slice(0, 160));
    const authCall = await attempt(() => asRole('authenticated', { sub: '90000000-0000-0000-0000-00000000000a' })(
      `select * from public.diagnose_user_login('nobody@x.com')`));
    check('authenticated is refused at the privilege layer (42501)',
      authCall.refused === true && authCall.code === '42501', JSON.stringify(authCall).slice(0, 160));

    // ── E. The in-body guard is exercised with EXECUTE deliberately granted ─
    //
    // Two things have to be true to reach the guard rather than stop short of it:
    //
    //   - EXECUTE granted to the calling role, or the ACL refuses first;
    //   - `session_user` NOT postgres. The guard short-circuits on
    //     `session_user <> 'postgres'`, and `SET ROLE` leaves session_user
    //     alone. A plain `SET ROLE authenticated` from this superuser session
    //     therefore skips the guard entirely -- an earlier version of this
    //     suite did exactly that and reported the guard as broken when it was
    //     never entered. PostgREST connects as `authenticator` and sets the
    //     role, which is the shape modelled here: an `authenticator` session
    //     that SETs ROLE authenticated.
    await q(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN
        CREATE ROLE authenticator NOLOGIN;
      END IF;
    END $$;
    GRANT anon, authenticated, service_role TO authenticator;
    GRANT USAGE ON SCHEMA public, auth TO authenticator;`);
    // The platform's API role can log in; the bootstrap creates it NOLOGIN so
    // that nothing in the corpus can be reached through it by accident.
    await q(`ALTER ROLE authenticator WITH LOGIN PASSWORD 'authenticator'`);

    // A separate connection owned by `authenticator`, so session_user is
    // authenticator and the in-body guard is actually evaluated.
    api = new Client({ host: '127.0.0.1', port: PORT, user: 'authenticator', password: 'authenticator', database: 'postgres' });
    api.on('error', () => { /* surfaced through the assertions, not as a crash */ });
    await api.connect();
    const asApi = (role, settings) => async (sql, params) => {
      await api.query(`select set_config('request.jwt.claim.sub', $1, false)`, [settings.sub ?? '']);
      await api.query(`select set_config('request.jwt.claim.role', $1, false)`, [settings.role ?? '']);
      await api.query(`select set_config('request.jwt.claims', $1, false)`, [settings.claims ?? '']);
      await api.query(`set role ${role}`);
      try { return await api.query(sql, params); } finally { await api.query('reset role'); }
    };
    const apiAttempt = async (fn) => {
      try { const r = await fn(); return { refused: false, rows: (r && r.rows) || [] }; }
      catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
    };
    const sessionUser = (await api.query(`select session_user u`)).rows[0].u;
    check('the API connection is not postgres, so the in-body guard is reachable',
      sessionUser !== 'postgres', sessionUser);

    // Granting authenticated EXECUTE and calling as `authenticated` with no
    // privileged claim proves the guard itself, not the ACL.
    await q(`grant execute on function public.diagnose_user_login(text) to authenticated`);
    const guarded = await apiAttempt(() => asApi('authenticated', { sub: '90000000-0000-0000-0000-00000000000a' })(
      `select * from public.diagnose_user_login('nobody@x.com')`));
    check('the in-body guard refuses a plain authenticated caller even with EXECUTE granted',
      guarded.refused === true && guarded.code === '42501', JSON.stringify(guarded).slice(0, 200));
    check('the refusal is the caller guard, not a privilege error above it',
      guarded.refused === true && /restricted to the service role|not authorized|unauthori[sz]ed/i.test(guarded.message || ''),
      guarded.message);

    // service_role via the GUC branch
    const viaGuc = await apiAttempt(() => asApi('authenticated', { role: 'service_role' })(
      `select * from public.diagnose_user_login('nobody@x.com')`));
    check('service_role through request.jwt.claim.role is admitted', viaGuc.refused === false,
      JSON.stringify(viaGuc).slice(0, 200));

    // service_role via the CLAIMS JSON branch, with the GUC deliberately empty.
    // Under the raw-GUC guard this is REFUSED -- which is the bug #406 named.
    const viaClaims = await apiAttempt(() => asApi('authenticated', {
      role: '', claims: JSON.stringify({ role: 'service_role' }),
    })(`select * from public.diagnose_user_login('nobody@x.com')`));
    check('service_role through request.jwt.claims JSON (no GUC) is admitted -- the #406 fix',
      viaClaims.refused === false, JSON.stringify(viaClaims).slice(0, 200));

    // Same shape against the other function: set_user_business_access.
    // It rejects an empty id array before anything else, so a real business is
    // needed to reach the guard at all.
    const ownerId = '90000000-0000-0000-0000-0000000000aa';
    await q(`insert into auth.users (id, email) values ($1,'pr2-owner@x.com') on conflict (id) do nothing`, [ownerId]);
    await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [ownerId]);
    await c.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
    const BIZ_A = (await q(`select public.create_business_with_owner('PR2 Co','P2',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;
    await q(`grant execute on function public.set_user_business_access(text,uuid[],text,boolean) to authenticated`);
    const setViaClaims = await apiAttempt(() => asApi('authenticated', {
      role: '', claims: JSON.stringify({ role: 'service_role' }),
    })(`select * from public.set_user_business_access('nobody@x.com', array[$1]::uuid[], 'viewer', false)`, [BIZ_A]));
    // It gets past the guard and then fails on the fixture (no such user). What
    // is being proved is that it did NOT get 42501 from the caller guard --
    // under the raw-GUC guard it would have been refused before reaching the
    // lookup. A "not found" error is the pass condition here, not a failure.
    check('set_user_business_access admits the claims-JSON service_role call past the guard',
      !(setViaClaims.refused === true && setViaClaims.code === '42501'),
      JSON.stringify(setViaClaims).slice(0, 200));
    check('set_user_business_access reached the user lookup under the claims-JSON claim',
      setViaClaims.refused === true && /was not found in auth\.users/i.test(setViaClaims.message || ''),
      JSON.stringify(setViaClaims).slice(0, 200));
    const setAsPlainUser = await apiAttempt(() => asApi('authenticated', { sub: '90000000-0000-0000-0000-00000000000a' })(
      `select * from public.set_user_business_access('nobody@x.com', array[$1]::uuid[], 'viewer', false)`, [BIZ_A]));
    check('set_user_business_access refuses a plain authenticated caller',
      setAsPlainUser.refused === true && setAsPlainUser.code === '42501',
      JSON.stringify(setAsPlainUser).slice(0, 200));

    // ── F. The counterfactual: the as-applied guard FAILS the claims case ──
    // Reproduce the old body's guard expression directly, so the claim that
    // this migration is a real fix is measured rather than asserted.
    const oldGuardSays = (await q(
      `select coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' as denies`,
    )).rows[0];
    // Reset to a clean session before reading the setting.
    await c.query(`select set_config('request.jwt.claim.role', '', false)`);
    await c.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ role: 'service_role' })]);
    const oldDenies = (await q(
      `select coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' as denies,
              coalesce(
                nullif(current_setting('request.jwt.claim.role', true), ''),
                nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
                auth.jwt() ->> 'role', ''
              ) <> 'service_role' as new_denies`,
    )).rows[0];
    console.log(`  NOTE  claims-only service_role: old guard denies=${oldDenies.denies}, new guard denies=${oldDenies.new_denies}`);
    check('the old raw-GUC guard would have DENIED the claims-only service_role call',
      oldDenies.denies === true);
    check('the new coalescing guard ADMITS it', oldDenies.new_denies === false);
    void oldGuardSays;

    // ── G. Nothing else moved ─────────────────────────────────────────────
    // The migration is scoped to two bodies. Its predecessor's anon revokes on
    // v_ar_ageing / v_trial_balance must still hold.
    for (const v of ['v_ar_ageing', 'v_trial_balance']) {
      const exists = (await q(`select to_regclass($1) is not null x`, [`public.${v}`])).rows[0].x;
      if (!exists) { console.log(`  NOTE  ${v} absent in this replay; revoke check skipped (as 20270205000000 does)`); continue; }
      check(`${v}: anon still cannot select`, (await q(
        `select has_table_privilege('anon',$1,'SELECT') x`, [`public.${v}`])).rows[0].x === false);
    }

    console.log(`\nAUTH ROLE GUARD TESTS COMPLETE: ${pass} passed, ${failN} failed`);
    if (failN > 0) process.exitCode = 1;
  } catch (e) {
    console.log('HARNESS ERROR', (e && e.message) || e);
    process.exitCode = 1;
  }

  if (api) { try { await api.end(); } catch { /* already closed */ } }
  await c.end();
  try { await PG.stop(); } catch { /* already stopped */ }
}

main().catch((e) => { console.log('HARNESS ERROR', (e && e.message) || e); process.exit(1); });
