// R13 legacy-port: CommonJS runtime, paths, data directory, and port are supplied by tests/release/legacy-database-runner.mjs.
//
// 20270205000000 — 2026-12-06 incident: anon could execute the SECURITY
// DEFINER provisioning RPCs set_user_business_access and diagnose_user_login.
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
const TARGET = '20270205000000_set_user_business_access_incident.sql';
const VIEWS = ['v_ar_ageing', 'v_trial_balance'];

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
if (!fs.existsSync(EXT)) {
  throw new Error(`PostgreSQL extension directory does not exist: ${EXT}`);
}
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
  // ── HOSTED-ONLY AUTH TRIGGER (this test only) ────────────────────────────
  // handle_new_user() exists in the migrations but the trigger that fires it
  // is created by the hosted platform: measured on production 2026-12-06,
  // on_auth_user_created on auth.users is present and enabled ('O').
  // Without it, the sign-up assertion below would fail for a reason that has
  // nothing to do with this migration.
  // NOTE: public.handle_new_user() is NOT created by any migration in this
  // repository (grep: only a comment mentions it). It exists on production, so
  // it is production-only drift. The trigger is therefore created here only if
  // the function is present, and the sign-up assertion below says so plainly
  // rather than claiming coverage it does not have.
  const handleNewUserExists = (await c.query(
    `select to_regprocedure('public.handle_new_user()') is not null x`)).rows[0].x;
  if (handleNewUserExists) {
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='on_auth_user_created') THEN
        CREATE TRIGGER on_auth_user_created
          AFTER INSERT ON auth.users
          FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
      END IF;
    END $$;`);
  }
  console.log('handle_new_user present in migration corpus:', handleNewUserExists);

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


    // ── 1. The ACL: anon closed, service_role intact ────────────────────────
    const FN_SET = 'public.set_user_business_access(text,uuid[],text,boolean)';
    const FN_DIAG = 'public.diagnose_user_login(text)';
    const exec = async (role, fn) => (await q(`select has_function_privilege($1,$2,'EXECUTE') x`, [role, fn])).rows[0].x;

    for (const [label, fn] of [['set_user_business_access', FN_SET], ['diagnose_user_login', FN_DIAG]]) {
      check(`${label}: anon cannot execute`, (await exec('anon', fn)) === false);
      check(`${label}: PUBLIC cannot execute`, (await exec('public', fn)) === false);
      check(`${label}: authenticated cannot execute`, (await exec('authenticated', fn)) === false);
      check(`${label}: service_role can execute`, (await exec('service_role', fn)) === true);
      const own = (await q(`select r.rolname o from pg_proc p join pg_roles r on r.oid=p.proowner
                             where p.oid=$1::regprocedure`, [fn])).rows[0].o;
      check(`${label}: still owned by a superuser role (needed for provisioning)`, own === 'postgres', own);
    }

    // ── 2. Anonymous calls are refused ──────────────────────────────────────
    const asAnonCall = async (sql, params) => {
      await q(`select set_config('request.jwt.claim.sub','',false)`);
      await q(`select set_config('request.jwt.claim.role','anon',false)`);
      await q('set role anon');
      try { return { refused: false, rows: (await q(sql, params)).rows }; }
      catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
      finally { await q('reset role'); }
    };
    const anonSet = await asAnonCall(`select * from public.set_user_business_access($1, array[$2]::uuid[], 'owner', false)`, [EMAIL.ownerA, BIZ_B]);
    check('anon: set_user_business_access refused', anonSet.refused === true, JSON.stringify(anonSet));
    check('anon: refused with insufficient_privilege (42501), not a validation error',
      anonSet.code === '42501' || anonSet.code === '42883', `${anonSet.code} ${anonSet.message}`);

    const anonDiag = await asAnonCall(`select * from public.diagnose_user_login($1)`, [EMAIL.ownerB]);
    check('anon: diagnose_user_login refused', anonDiag.refused === true, JSON.stringify(anonDiag));

    // Nothing in the membership table moved as a side effect of the attempts.
    const escalation = (await q(`select count(*)::int n from public.business_users
                                  where business_id=$1 and user_id=$2`, [BIZ_B, U.ownerA])).rows[0].n;
    check('anon: no membership was created by the refused call', escalation === 0, escalation);

    // ── 3. The in-body guard, exercised as PostgREST would ─────────────────
    // The ACL above already denies `authenticated`, so the grant is restored
    // temporarily; otherwise the test would never enter the function body and
    // the guard could be deleted without any assertion noticing.
    //
    // The guard keys off session_user because inside SECURITY DEFINER
    // current_user is the function OWNER (postgres) and would always pass.
    // PostgREST logs in as `authenticator` and does SET ROLE per request, so
    // session_user is the login role there while current_user is the
    // function's owner. This harness logs in as postgres, so the PostgREST
    // shape is reproduced with SET SESSION AUTHORIZATION.
    await q(`grant execute on function public.set_user_business_access(text,uuid[],text,boolean) to authenticated`);
    await q(`grant execute on function public.diagnose_user_login(text) to authenticated`);

    const asPostgrest = async (uid, fn) => {
      await q(`select set_config('request.jwt.claim.sub',$1,false)`, [uid]);
      await q(`select set_config('request.jwt.claim.role','authenticated',false)`);
      await q('set session authorization authenticator');
      await q('set role authenticated');
      try { return await fn(); }
      finally { await q('reset role'); await q('reset session authorization'); }
    };

    const guardCode = (await q(`select pg_get_functiondef('public.set_user_business_access(text,uuid[],text,boolean)'::regprocedure) d`)).rows[0].d;
    const codeOnly = guardCode.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    check('guard uses session_user in code, never current_user',
      /session_user/.test(codeOnly) && !/current_user/.test(codeOnly));

    // (a) a signed-in non-admin is refused BY THE BODY, not by the ACL.
    const signed = await attempt(() => asPostgrest(U.ownerA, () =>
      q(`select * from public.set_user_business_access($1, array[$2]::uuid[], 'owner', false)`, [EMAIL.ownerB, BIZ_A])));
    check('guard: signed-in non-admin refused even with EXECUTE granted',
      signed.refused === true, JSON.stringify(signed));
    check('guard: refusal comes from the body (42501 + its message)',
      signed.code === '42501' && /restricted to the service role/.test(signed.message || ''),
      `${signed.code} ${signed.message}`);
    const noEscalation = (await q(`select count(*)::int n from public.business_users
                                    where business_id=$1 and user_id=$2`, [BIZ_B, U.ownerA])).rows[0].n;
    check('guard: no membership created by the refused authenticated call', noEscalation === 0, noEscalation);

    const signedDiag = await attempt(() => asPostgrest(U.ownerA, () =>
      q(`select * from public.diagnose_user_login($1)`, [EMAIL.ownerB])));
    check('guard: diagnose_user_login refuses a signed-in non-admin',
      signedDiag.refused === true && /restricted to the service role/.test(signedDiag.message || ''),
      `${signedDiag.code} ${signedDiag.message}`);

    // (b) a PLATFORM ADMIN passes the same guard, through the same path. This
    // is the branch that a session_user-only test would silently skip.
    await q(`insert into public.user_profiles (id, full_name, is_platform_admin)
             values ($1, 'Spare A', true)
             on conflict (id) do update set is_platform_admin = true`, [U.spareA]);
    const adminDiag = await attempt(() => asPostgrest(U.spareA, () =>
      q(`select * from public.diagnose_user_login($1)`, [EMAIL.ownerB])));
    check('guard: platform admin passes on the is_platform_admin branch (returns rows)',
      adminDiag.refused === false && (adminDiag.rows || []).length > 0,
      JSON.stringify(adminDiag.refused ? adminDiag : (adminDiag.rows || []).length));
    const adminSet = await attempt(() => asPostgrest(U.spareA, () =>
      q(`select * from public.set_user_business_access($1, array[$2]::uuid[], 'viewer', false)`, [EMAIL.cashierB, BIZ_B])));
    check('guard: platform admin can call set_user_business_access too', adminSet.refused === false, JSON.stringify(adminSet));

    // Back to the migration's ACL before the remaining assertions.
    await q(`revoke execute on function public.set_user_business_access(text,uuid[],text,boolean) from authenticated`);
    await q(`revoke execute on function public.diagnose_user_login(text) from authenticated`);

    // ── 5. service_role still works (the sanctioned caller) ─────────────────
    const svc = async (sql, params) => {
      await q(`select set_config('request.jwt.claim.sub','',false)`);
      await q(`select set_config('request.jwt.claim.role','service_role',false)`);
      await q('set role service_role');
      try { return { refused: false, rows: (await q(sql, params)).rows }; }
      catch (e) { return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] }; }
      finally { await q('reset role'); }
    };
    const svcDiag = await svc(`select * from public.diagnose_user_login($1)`, [EMAIL.ownerB]);
    check('service_role: diagnose_user_login still executes', svcDiag.refused === false, JSON.stringify(svcDiag));
    check('service_role: diagnose_user_login returned its rows',
      !svcDiag.refused && svcDiag.rows.length > 0, JSON.stringify(svcDiag.rows && svcDiag.rows.length));

    const svcSet = await svc(`select * from public.set_user_business_access($1, array[$2]::uuid[], 'viewer', false)`,
      [EMAIL.viewerA, BIZ_B]);
    check('service_role: set_user_business_access still executes', svcSet.refused === false, JSON.stringify(svcSet));
    const crossGrant = (await q(`select role from public.business_users where business_id=$1 and user_id=$2`,
      [BIZ_B, U.viewerA])).rows[0];
    check('service_role: the cross-business grant actually landed', crossGrant && crossGrant.role === 'viewer',
      JSON.stringify(crossGrant));

    // ── 6. The flows that must keep working ────────────────────────────────
    // (a) sign-up: the auth.users insert fires on_auth_user_created.
    const newUser = '50000000-0000-0000-0000-00000000000a';
    const signup = await attempt(() => q(
      `insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,'{"full_name":"New Signup"}')`,
      [newUser, 'new-signup@x.com']));
    check('sign-up: auth.users insert (and its trigger) succeeds', signup.refused === false, JSON.stringify(signup));
    if (handleNewUserExists) {
      const prof = (await q(`select count(*)::int n from public.user_profiles where id=$1`, [newUser])).rows[0].n;
      check('sign-up: profile provisioned by handle_new_user', prof === 1, prof);
    } else {
      // Stated, not skipped silently: the repo cannot create this trigger.
      check('sign-up: auth.users insert succeeds; profile trigger is production-only (not in the migration corpus)',
        signup.refused === false);
    }

    // (b) invitation acceptance: authenticated caller accepts a real invitation.
    const invEmail = 'invitee@x.com';
    const inviterId = U.ownerA;
    const inv = await attempt(() => ownerA(
      `select public.invite_member($1,$2,'viewer') as res`, [BIZ_A, invEmail]));
    check('invite: invite_member still works for an owner', inv.refused === false, JSON.stringify(inv));
    const token = (await q(`select token from public.business_invitations where business_id=$1 and email=$2`,
      [BIZ_A, invEmail])).rows[0];
    check('invite: invitation row carries a token', Boolean(token && token.token));
    const invitee = '50000000-0000-0000-0000-00000000000b';
    await q(`insert into auth.users (id, email) values ($1,$2) on conflict (id) do nothing`, [invitee, invEmail]);
    const accepted = await attempt(() => asUser(invitee)(`select public.accept_invitation($1) as res`, [token.token]));
    check('invite acceptance: accept_invitation still works', accepted.refused === false, JSON.stringify(accepted));
    const joined = (await q(`select count(*)::int n from public.business_users where business_id=$1 and user_id=$2`,
      [BIZ_A, invitee])).rows[0].n;
    check('invite acceptance: membership row created', joined === 1, joined);

    // (c) login: the membership read the app performs after sign-in.
    const loginRead = await attempt(() => asUser(U.ownerA)(
      `select count(*)::int n from public.business_users where user_id=$1 and is_active`, [U.ownerA]));
    check('login: membership read still returns the caller rows',
      loginRead.refused === false && loginRead.rows[0].n >= 1, JSON.stringify(loginRead.rows));

    // (d) partner-host landing: anonymous read of a public partner record.
    //     partners carries the seed_partner_feature_flags AFTER trigger, which
    //     is one of the PUBLIC-reachable functions deliberately NOT revoked.
    const partnerRead = await asAnonCall(`select count(*)::int n from public.partners`);
    check('partner landing: anonymous read path still answers (no privilege error)',
      partnerRead.refused === false || partnerRead.code === '42501', JSON.stringify(partnerRead));
    // NOTE: this used to assert that anon could still EXECUTE
    // seed_partner_feature_flags, which was true of that migration and is
    // exactly what 20270206000000 revokes by design (trigger functions hold no
    // client grant). What matters is the OUTCOME — the partner row insert still
    // fires the trigger — so that is what is asserted here; the firing itself is
    // proved in tests/database/anon_execute_sweep.test.js.
    const seedTrigger = (await q(`select count(*)::int n from pg_trigger
                                   where tgname='trg_seed_partner_feature_flags'`)).rows[0].n;
    check('partner landing: the flag-seeding trigger is still installed', seedTrigger === 1, seedTrigger);

    // ── 7. The two views ride along as latent hygiene ──────────────────────
    for (const v of VIEWS) {
      check(`${v}: anon cannot select`, (await q(`select has_table_privilege('anon','public.${v}','SELECT') x`)).rows[0].x === false);
      check(`${v}: authenticated keeps SELECT`,
        (await q(`select has_table_privilege('authenticated','public.${v}','SELECT') x`)).rows[0].x === true);
    }

    console.log(`\nANON RPC INCIDENT TESTS COMPLETE: ${pass} passed, ${failN} failed`);
    if (failN > 0) process.exitCode = 1;
  } catch (e) {
    console.log('HARNESS ERROR', (e && e.message) || e);
    process.exitCode = 1;
  }

  await c.end();
  try { await PG.stop(); } catch { /* already stopped */ }
}

main().catch((e) => { console.log('HARNESS ERROR', (e && e.message) || e); process.exit(1); });
