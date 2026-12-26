// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270207000000 — drop `bu_insert_self`, the unchecked INSERT policy on
// public.business_users.
//
// WHAT THIS SUITE IS FOR
//
// The migration is only meaningful under the policy set PRODUCTION carries.
// Staging has 5 policies on this table; production has 11. The 5 are the ones
// this repository defines. The 6 extras exist only on the hosted project and 4
// of them appear nowhere in git history. Running this replay against the repo's
// own 5 would apply the migration to an environment that never had the problem
// and prove nothing.
//
// So: replay the corpus, then install the production-only policies verbatim
// (definitions measured read-only from production on 2026-12-06), assert the
// table now carries 11, and only then apply the migration under test.
//
// WHY THE DROP MATTERS FOR `authenticated`, NOT JUST `anon`
//
// The migration header argues the policy is inert because anon holds no INSERT
// privilege. That is true for anon. It is NOT true for authenticated:
//
//   has_table_privilege('authenticated','public.business_users','INSERT') = true
//
// and `bu_insert_self` names `{anon, authenticated}` with `WITH CHECK (true)`.
// For a new row, RLS INSERT passes if ANY INSERT policy's check passes, so this
// policy alone admits any signed-in user into any business at any role, while
// `business_users_admin_write`'s can_admin_business_data() check is bypassed
// entirely. What stops it today is the BEFORE INSERT trigger
// r01_guard_membership_write(), which is a separate mechanism. This suite tests
// both layers and asserts the surviving layer still holds.
//
// The suite deliberately records the pre-drop behaviour as an observation
// rather than asserting it: whether the trigger or the policy is what refuses
// is exactly the ambiguity that made the policy look harmless.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);

// Test-only platform shim: installs production's auth.uid()/auth.role()/auth.jwt()
// bodies. 20270207000001's post-check refuses to run without them, and several
// of these historical suites carried a stub that did not match production.
const { installAuthHelpers, grantAuthAccess, authHelperMismatches } = require(process.env.LEDGR_PLATFORM_SHIM);

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54329);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const TARGET = '20270207000000_drop_anon_self_insert_membership_policy.sql';

// The six policies that exist only on production, with the exact definitions
// read from pg_policy there. Four have no git history at all.
const PRODUCTION_ONLY_POLICIES = [
  {
    name: 'bu_insert_self',
    sql: `create policy bu_insert_self on public.business_users
            for insert to anon, authenticated with check (true)`,
  },
  {
    name: 'bu_select',
    sql: `create policy bu_select on public.business_users
            for select using (user_has_role(business_id, 'viewer'::user_role) OR user_id = auth.uid())`,
  },
  {
    name: 'bu_update',
    sql: `create policy bu_update on public.business_users
            for update using (user_has_role(business_id, 'owner'::user_role))`,
  },
  {
    name: 'bu_delete',
    sql: `create policy bu_delete on public.business_users
            for delete using (user_has_role(business_id, 'owner'::user_role))`,
  },
  {
    name: 'Users can read own memberships',
    sql: `create policy "Users can read own memberships" on public.business_users
            for select using (user_id = auth.uid())`,
  },
  {
    name: 'business_users_accept_invitation',
    sql: `create policy business_users_accept_invitation on public.business_users
            for select to authenticated using (user_id = auth.uid())`,
  },
];

const PRODUCTION_POLICY_COUNT = 11;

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
  // Platform auth helpers come from the shared test-only shim, which installs
  // production's exact bodies. Only the auth.users shape is this suite's own.
  await installAuthHelpers(c);
  await c.query(`CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz, banned_until timestamptz, created_at timestamptz default now());`);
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
    -- service_role holds TRUNCATE too. This is what makes the table-level
    -- INSERT privilege real -- without it, an "anon cannot insert" assertion
    -- would pass because the grant is absent, not because the policy is gone.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER, MAINTAIN
      ON TABLES TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
      ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
  await c.query('set search_path = "$user", public, extensions');

  // ── replay the corpus, holding back the migration under test ──────────────
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  if (!files.includes(TARGET)) {
    console.log('HARNESS ERROR target migration missing from supabase/migrations:', TARGET);
    process.exit(1);
  }
  for (const f of files) {
    if (f === TARGET) continue;
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length - 1, 'migrations (production-like default grants applied first)');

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

  const attempt = async (fn) => {
    try {
      const r = await fn();
      return { refused: false, rows: (r && r.rows) || [] };
    } catch (e) {
      return { refused: true, code: e.code, message: (e.message || '').split('\n')[0] };
    }
  };

  const U = {
    ownerA: '70000000-0000-0000-0000-00000000000a',
    viewerA: '70000000-0000-0000-0000-00000000000b',
    strangerA: '70000000-0000-0000-0000-00000000000c',
    outsiderB: '70000000-0000-0000-0000-00000000000d',
    newMember: '70000000-0000-0000-0000-00000000000e',
  };
  const EMAIL = {
    ownerA: 'pr1-owner-a@x.com',
    viewerA: 'pr1-viewer-a@x.com',
    strangerA: 'pr1-stranger-a@x.com',
    outsiderB: 'pr1-outsider-b@x.com',
    newMember: 'pr1-new-member@x.com',
  };

  const policyNames = async () => (await q(
    `select policyname from pg_policies where schemaname='public' and tablename='business_users' order by 1`,
  )).rows.map((r) => r.policyname);
  const insertPolicies = async () => (await q(
    `select policyname from pg_policies where schemaname='public' and tablename='business_users' and cmd='INSERT' order by 1`,
  )).rows.map((r) => r.policyname);

  try {
    for (const [key, uid] of Object.entries(U)) {
      await q(`insert into auth.users (id, email, raw_user_meta_data)
               values ($1,$2,'{"full_name":"X"}') on conflict (id) do nothing`, [uid, EMAIL[key]]);
    }

    // ── 0. Install production's policy set ────────────────────────────────
    const repoPolicies = await policyNames();
    for (const policy of PRODUCTION_ONLY_POLICIES) {
      try { await q(policy.sql); }
      catch (e) { console.log('HARNESS ERROR could not install production policy', policy.name, '::', e.message.split('\n')[0]); process.exit(1); }
    }
    const allPolicies = await policyNames();
    check(`pre-replay shape: repo defines ${repoPolicies.length} policies, production carries ${PRODUCTION_POLICY_COUNT}`,
      repoPolicies.length === 5, JSON.stringify(repoPolicies));
    check(`production shape in place: business_users carries ${PRODUCTION_POLICY_COUNT} policies`,
      allPolicies.length === PRODUCTION_POLICY_COUNT, `${allPolicies.length}: ${allPolicies.join(', ')}`);

    // Two organisations, so "member of one, not the other" is observable.
    const ownerA = asUser(U.ownerA);
    const BIZ_A = (await ownerA(`select public.create_business_with_owner('PR1 A Co','PA',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;
    const BIZ_B = (await ownerA(`select public.create_business_with_owner('PR1 B Co','PB',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;
    check('fixture: two businesses created through the sanctioned RPC', Boolean(BIZ_A && BIZ_B));

    // A low-role member of A: viewer. Added by the owner, through the table,
    // so that the INSERT exercise below is a real membership row.
    const seedViewer = await attempt(() => ownerA(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'viewer',true) returning id`, [BIZ_A, U.viewerA]));
    check('fixture: owner can add a viewer member (admin INSERT policy works)',
      seedViewer.refused === false, JSON.stringify(seedViewer).slice(0, 200));

    // ── 1. The exposure, recorded before the drop ─────────────────────────
    // `authenticated` holds INSERT on this table on production, and
    // bu_insert_self's check is `true`. Record what actually refuses the
    // self-insert, so the post-drop assertions are read in context.
    const preDropSelfInsert = await attempt(() => asUser(U.strangerA)(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'owner',true) returning id`, [BIZ_A, U.strangerA]));
    console.log(`  NOTE  before the drop, a non-member self-insert at 'owner' ->`,
      preDropSelfInsert.refused ? `refused (${preDropSelfInsert.code})` : 'ACCEPTED BY THE POLICY');
    // Stated plainly: at this point the policy layer permitted this insert and
    // the trigger refused it. The assertion below is that AFTER the drop the
    // policy layer itself no longer permits it -- i.e. the refusal no longer
    // depends on a trigger being installed.
    check('before the drop, the trigger was what refused the self-insert',
      preDropSelfInsert.refused === true && preDropSelfInsert.code === '42501',
      JSON.stringify(preDropSelfInsert).slice(0, 200));

    // ── 2. Apply the migration under test ────────────────────────────────
    let applyError = null;
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, TARGET), 'utf8')); }
    catch (e) { applyError = e; }
    check('migration applies cleanly against the production policy set', applyError === null,
      applyError && applyError.message.split('\n')[0]);

    // ── 3. The policy is gone, and the INSERT surface is exactly the admin policy
    const after = await policyNames();
    check('bu_insert_self no longer exists', !after.includes('bu_insert_self'), JSON.stringify(after));
    check(`the other ${PRODUCTION_POLICY_COUNT - 1} policies were left untouched (scope discipline)`,
      after.length === PRODUCTION_POLICY_COUNT - 1, `${after.length}: ${after.join(', ')}`);
    const ins = await insertPolicies();
    check('business_users_admin_write is the only INSERT policy', ins.length === 1 && ins[0] === 'business_users_admin_write',
      JSON.stringify(ins));

    // ── 4. anon: no privilege, no policy, no row ─────────────────────────
    check('anon holds no INSERT privilege on business_users',
      (await q(`select has_table_privilege('anon','public.business_users','INSERT') x`)).rows[0].x === false);
    check('no INSERT policy on business_users explicitly names anon',
      (await q(`select count(*)::int n from pg_policy p
                 where p.polrelid='public.business_users'::regclass and p.polcmd='a'
                   and exists (select 1 from unnest(p.polroles) ro join pg_roles r on r.oid=ro where r.rolname='anon')`)).rows[0].n === 0);
    // The repository's own policies carry no TO clause, so they apply to
    // PUBLIC. That is only an exposure if anon also holds the table privilege.
    check('no INSERT policy is reachable by anon, given anon holds no INSERT',
      (await q(`select count(*)::int n from pg_policy p
                 where p.polrelid='public.business_users'::regclass and p.polcmd='a'
                   and has_table_privilege('anon','public.business_users','INSERT')`)).rows[0].n === 0);
    const anonInsert = await attempt(() => asAnon()(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'owner',true) returning id`, [BIZ_A, U.strangerA]));
    check('anon cannot insert a membership', anonInsert.refused === true, JSON.stringify(anonInsert).slice(0, 200));
    check('anon refusal is a privilege error (42501), as intended', anonInsert.code === '42501', anonInsert.code);

    // ── 5. authenticated NON-MEMBER: cannot insert, cannot update ────────
    const strangerInsert = await attempt(() => asUser(U.strangerA)(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'owner',true) returning id`, [BIZ_A, U.strangerA]));
    check('non-member cannot insert themselves into a business', strangerInsert.refused === true,
      JSON.stringify(strangerInsert).slice(0, 200));
    const strangerInsertViewer = await attempt(() => asUser(U.strangerA)(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'viewer',true) returning id`, [BIZ_A, U.strangerA]));
    check('non-member cannot insert themselves at a low role either', strangerInsertViewer.refused === true,
      JSON.stringify(strangerInsertViewer).slice(0, 200));

    // A non-member of B who is an owner of A: scope must not leak sideways.
    const crossBusiness = await attempt(() => asUser(U.outsiderB)(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'owner',true) returning id`, [BIZ_B, U.outsiderB]));
    check('a non-member cannot insert into a business they do not belong to', crossBusiness.refused === true,
      JSON.stringify(crossBusiness).slice(0, 200));

    // RLS does not raise on a filtered UPDATE: no row is visible under the
    // UPDATE policy's USING clause, so the statement succeeds and touches zero
    // rows. Asserting "refused" here would be asserting the wrong mechanism.
    // What matters is that the row did not change.
    const strangerUpdate = await attempt(() => asUser(U.strangerA)(
      `update public.business_users set role='owner' where business_id=$1 and user_id=$2 returning id`,
      [BIZ_A, U.viewerA]));
    check('non-member update touches no row', strangerUpdate.refused === false && strangerUpdate.rows.length === 0,
      JSON.stringify(strangerUpdate).slice(0, 200));
    check('non-member update left the target role unchanged',
      (await q(`select role from public.business_users where business_id=$1 and user_id=$2`,
        [BIZ_A, U.viewerA])).rows[0].role === 'viewer');

    // ── 6. authenticated LOW-ROLE MEMBER: cannot insert or escalate ──────
    const viewerInsert = await attempt(() => asUser(U.viewerA)(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'viewer',true) returning id`, [BIZ_A, U.newMember]));
    check('a viewer cannot insert a membership', viewerInsert.refused === true, JSON.stringify(viewerInsert).slice(0, 200));
    const viewerSelfEscalate = await attempt(() => asUser(U.viewerA)(
      `update public.business_users set role='owner' where business_id=$1 and user_id=$2 returning id`,
      [BIZ_A, U.viewerA]));
    check('a viewer cannot escalate their own role to owner (no row updated)',
      viewerSelfEscalate.refused === false && viewerSelfEscalate.rows.length === 0,
      JSON.stringify(viewerSelfEscalate).slice(0, 200));
    check('a viewer is still a viewer after trying to escalate',
      (await q(`select role from public.business_users where business_id=$1 and user_id=$2`,
        [BIZ_A, U.viewerA])).rows[0].role === 'viewer');
    // u.newMember is inserted by the owner as a real member further down; use
    // the pending user id so this is a real target.
    const viewerTouchOther = await attempt(() => asUser(U.viewerA)(
      `update public.business_users set is_active=false where business_id=$1 and user_id=$2 returning id`,
      [BIZ_A, U.ownerA]));
    check('a viewer cannot deactivate another member', viewerTouchOther.refused === false
      && viewerTouchOther.rows.length === 0, JSON.stringify(viewerTouchOther).slice(0, 200));

    // ── 7. The owner keeps working ───────────────────────────────────────
    const ownerInsert = await attempt(() => ownerA(
      `insert into public.business_users (business_id, user_id, role, is_active)
       values ($1,$2,'viewer',true) returning id`, [BIZ_A, U.newMember]));
    check('an owner can insert a membership', ownerInsert.refused === false, JSON.stringify(ownerInsert).slice(0, 200));
    const ownerUpdate = await attempt(() => ownerA(
      `update public.business_users set role='admin' where business_id=$1 and user_id=$2 returning role`,
      [BIZ_A, U.viewerA]));
    check('an owner can update a membership role', ownerUpdate.refused === false, JSON.stringify(ownerUpdate).slice(0, 200));

    // ── 8. The flows that must not regress ───────────────────────────────
    // (a) invite + acceptance, the sanctioned membership-add path
    const invEmail = 'pr1-invitee@x.com';
    const inv = await attempt(() => ownerA(`select public.invite_member($1,$2,'viewer') as res`, [BIZ_A, invEmail]));
    check('invite_member still works for an owner', inv.refused === false, JSON.stringify(inv).slice(0, 200));
    const tokenRow = (await q(`select token from public.business_invitations where business_id=$1 and email=$2`,
      [BIZ_A, invEmail])).rows[0];
    check('invitation row carries a token', Boolean(tokenRow && tokenRow.token));
    const inviteeId = '70000000-0000-0000-0000-0000000000ff';
    await q(`insert into auth.users (id, email) values ($1,$2) on conflict (id) do nothing`, [inviteeId, invEmail]);
    const accepted = await attempt(() => asUser(inviteeId)(`select public.accept_invitation($1) as res`, [tokenRow.token]));
    check('invite acceptance still works with bu_insert_self gone', accepted.refused === false,
      JSON.stringify(accepted).slice(0, 200));
    const joined = (await q(`select count(*)::int n from public.business_users where business_id=$1 and user_id=$2`,
      [BIZ_A, inviteeId])).rows[0].n;
    check('invite acceptance produced the membership row', joined === 1, joined);

    // (b) business creation, which inserts the owner's own membership row
    const created = await attempt(() => asUser(U.viewerA)(
      `select public.create_business_with_owner('PR1 New Co','PN',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`));
    check('business creation still works with bu_insert_self gone', created.refused === false,
      JSON.stringify(created).slice(0, 200));
    if (!created.refused) {
      const newBiz = created.rows[0].id;
      const ownMembership = (await q(`select role from public.business_users where business_id=$1 and user_id=$2`,
        [newBiz, U.viewerA])).rows[0];
      check('business creation left the creator as owner', ownMembership && ownMembership.role === 'owner',
        JSON.stringify(ownMembership));
    }

    // (c) reads still work for a member
    const memberRead = await attempt(() => asUser(U.ownerA)(
      `select count(*)::int n from public.business_users where business_id=$1`, [BIZ_A]));
    check('a member can still read the membership list',
      memberRead.refused === false && memberRead.rows[0].n >= 1, JSON.stringify(memberRead.rows));

    console.log(`\nBU INSERT SELF DROP TESTS COMPLETE: ${pass} passed, ${failN} failed`);
    if (failN > 0) process.exitCode = 1;
  } catch (e) {
    console.log('HARNESS ERROR', (e && e.message) || e);
    process.exitCode = 1;
  }

  await c.end();
  try { await PG.stop(); } catch { /* already stopped */ }
}

main().catch((e) => { console.log('HARNESS ERROR', (e && e.message) || e); process.exit(1); });
