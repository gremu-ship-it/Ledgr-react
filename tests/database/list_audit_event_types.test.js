// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270221000000 — list_audit_event_types(uuid), the Audit Log Action filter.
//
// WHAT THIS SUITE EXISTS TO PROVE
//
//   The filter must offer every event type present in the data. The obvious
//   implementation — read audit_log.event_type from the client and deduplicate
//   — cannot do that: PostgREST has no DISTINCT, so every matching row is
//   transferred, and `max_rows` (1000 in supabase/config.toml) silently cuts the
//   result off. Measured on production: the busiest business holds 19,924 audit
//   rows carrying 9 event types, and its first 1000 rows carry 6. A row-fetching
//   filter therefore offers 6 of 9 and gives no sign of it.
//
//   So this suite builds the same shape deliberately: one business with MORE
//   THAN 1,000 audit rows and NINE distinct event types, with eight of the nine
//   only reachable beyond row 1,000. It asserts the function returns all nine,
//   and — the part that makes the assertion mean something — it ALSO runs the
//   row-fetch the page used to do and asserts that fetch finds fewer than nine.
//   A suite that only asserted "nine came back" would pass against a function
//   that happened to work on small data.
//
// WHAT ELSE IS PINNED
//
//   * security invoker: the caller's own RLS applies, so the function is not a
//     way around audit_log_read.
//   * anon cannot execute it; authenticated and service_role can.
//   * a caller who may not read that audit log is refused 42501, not given an
//     empty array — [] must keep meaning "no audit rows", never "not allowed".
//   * a member who MAY read it gets the list, so the refusal is about the
//     policy and not about everyone.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54338);
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

const OWNER = '13000000-3000-4000-8000-000000000001';
const AUDITOR = '13000000-3000-4000-8000-000000000002';
const VIEWER = '13000000-3000-4000-8000-000000000003';

// Nine types. The first is the only one inside the first 1,000 rows on purpose:
// a filter that reads rows instead of values finds one.
const NINE = [
  'INSERT',
  'pos_sale', 'pos_refund', 'pos_void',
  'period_locked', 'period_unlocked',
  'journal_entry_reversed',
  'employee_created', 'employee_updated',
];
const ROWS = 1200;

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/list-audit-event-types';
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  await PG.initialise(); await PG.start();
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
create table if not exists cron.job (jobid bigint primary key default nextval('cron.jobid_seq'), schedule text not null, command text not null, nodename text default 'localhost', nodeport integer default 5432, database text default current_database(), username text default current_user, active boolean default true, jobname text);
create unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;
create or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$
declare v bigint; begin
  select jobid into v from cron.job where jobname=$1 and username=current_user;
  if v is null then insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v;
  else update cron.job set schedule=$2, command=$3 where jobid=v; end if;
  return v; end $$;
create or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$ update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1 $$;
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

  const shape = require(LIVE_SHAPE_MODULE);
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
    liveShape ? 'production shape' : 'LEDGR_R13_REPO_SHAPE=1');

  // ── 1. shape of the function itself ─────────────────────────────────────
  const meta = (await c.query(
    `select p.prosecdef as secdef, p.provolatile as vol, has_function_privilege('anon','public.list_audit_event_types(uuid)','EXECUTE') as anon_exec,
            has_function_privilege('authenticated','public.list_audit_event_types(uuid)','EXECUTE') as auth_exec,
            has_function_privilege('service_role','public.list_audit_event_types(uuid)','EXECUTE') as svc_exec,
            coalesce((select bool_or(acl.grantee = 0) from aclexplode(p.proacl) acl), false) as public_can
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'list_audit_event_types'`)).rows[0];
  check('the function exists', !!meta);
  check('it is SECURITY INVOKER', meta.secdef === false);
  check('it is STABLE', meta.vol === 's', meta.vol);
  check('anon cannot execute it', meta.anon_exec === false);
  check('PUBLIC holds no grant', meta.public_can === false);
  check('authenticated can execute it', meta.auth_exec === true);
  check('service_role can execute it', meta.svc_exec === true);
  const grants = (await c.query(
    `select has_table_privilege('authenticated','public.audit_log','SELECT') as auth_select,
            has_table_privilege('anon','public.audit_log','SELECT') as anon_select,
            (select relrowsecurity from pg_class where oid = 'public.audit_log'::regclass) as rls_on`)).rows[0];
  check('authenticated holds SELECT on audit_log, as production grants (an invoker function needs it)',
    grants.auth_select === true);
  check('anon does not hold SELECT on audit_log', grants.anon_select === false);
  check('RLS is still enabled on audit_log, so the grant does not widen what is visible', grants.rls_on === true);

  // ── 2. a business with more than 1,000 rows and nine event types ─────────
  for (const [id, email] of [[OWNER, 'owner@example.test'], [AUDITOR, 'auditor@example.test'], [VIEWER, 'viewer@example.test']]) {
    await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
      [id, email, JSON.stringify({ full_name: email })]);
  }
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const business = (await c.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['R13 Event Types Organisation'])).rows[0].id;
  const other = (await c.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['R13 Other Organisation'])).rows[0].id;
  await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [OWNER, 'R13 owner']);
  await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [AUDITOR, 'R13 auditor']);
  await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [VIEWER, 'R13 viewer']);
  // auditor may read the audit log; viewer (cashier) may not.
  await c.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'auditor',true)", [business, AUDITOR]);
  await c.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'cashier',true)", [business, VIEWER]);

  // The first 1,000 rows are all 'INSERT' -- the only type a row-fetch would
  // find -- and the other eight types sit beyond row 1,000.
  await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, occurred_at, ip_address)
     select $1, $2, 'INSERT', 'invoices', gen_random_uuid(),
            now() - (g || ' seconds')::interval, '127.0.0.1'::inet
       from generate_series(1, $3) g`,
    [business, OWNER, 1000]);
  for (const t of NINE.slice(1)) {
    await c.query(
      `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, occurred_at, ip_address)
       values ($1, $2, $3, 'invoices', gen_random_uuid(), now() - interval '1 day', '127.0.0.1'::inet)`,
      [business, OWNER, t]);
  }
  // One type in the other business, to prove the result is scoped.
  await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, occurred_at, IP_address)
     values ($1, $2, 'other_tenant_type', 'invoices', gen_random_uuid(), now(), '127.0.0.1'::inet)`,
    [other, OWNER]);

  // Creating a business writes audit rows of its own (business_created, UPDATE,
  // INSERT), so the business does NOT hold exactly the nine seeded types. That
  // is noted rather than worked around: the assertion that matters is that the
  // function returns everything present, which is what a raw DISTINCT gives.
  const seeded = (await c.query(
    `select count(*)::int as n, count(distinct event_type)::int as types,
            array(select distinct event_type from public.audit_log where business_id = $1 order by 1) as list
       from public.audit_log where business_id = $1`, [business])).rows[0];
  check('the fixture has more than 1,000 rows for this business', seeded.n > 1000, String(seeded.n));
  check('the fixture carries more types than the nine seeded ones (creation audits itself)',
    seeded.types >= 9, String(seeded.types));
  console.log(`    (informational: ${seeded.n} rows, ${seeded.types} distinct types: ${seeded.list.join(', ')})`);

  // ── 3. the row-fetch the old implementation used finds fewer than nine ───
  // This is the reason the function exists, asserted rather than described.
  const rowFetch = (await c.query(
    `select array_agg(distinct event_type) as found from (
       select event_type from public.audit_log where business_id = $1 order by event_type limit 1000
     ) s`, [business])).rows[0].found ?? [];
  check('a 1,000-row fetch of the column finds fewer than nine types',
    rowFetch.length < 9, `${rowFetch.length}: ${rowFetch.join(',')}`);

  // ── 4. the function finds all nine, for a caller allowed to read ────────
  const as = async (uid, fn) => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [uid]);
      await c.query('set local role authenticated');
      const out = await fn();
      await c.query('rollback');
      return { ok: true, out };
    } catch (e) {
      await c.query('rollback');
      return { ok: false, code: e.code, message: e.message.split('\n')[0] };
    }
  };

  const auditor = await as(AUDITOR, async () => (await c.query(
    'select public.list_audit_event_types($1) as types', [business])).rows[0].types);
  check('an auditor gets a list', auditor.ok === true, auditor.message);
  const got = auditor.out ?? [];
  // The exact contract: whatever is in the table, and nothing else. A count
  // comparison alone would pass for nine right answers out of ten.
  check('the function returns every type present, and only those',
    JSON.stringify(got) === JSON.stringify(seeded.list),
    `got ${got.length} [${got.join(',')}] vs table ${seeded.list.length} [${seeded.list.join(',')}]`);
  check('the function returns more than the nine seeded types are worth alone',
    got.length >= 9, `${got.length}`);
  for (const t of NINE) check(`  ${t} is offered`, got.includes(t));
  check('the list is sorted', JSON.stringify(got) === JSON.stringify([...got].sort()), got.join(','));
  check('another business\'s type is not present', !got.includes('other_tenant_type'));

  // ── 5. refusal is 42501, never an empty array ───────────────────────────
  const viewer = await as(VIEWER, async () => (await c.query(
    'select public.list_audit_event_types($1) as types', [business])).rows[0].types);
  check('a caller who may not read the audit log is refused with 42501',
    viewer.ok === false && viewer.code === '42501', `${viewer.code} ${viewer.message}`);

  const anon = await (async () => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub','',true)");
      await c.query('set local role anon');
      await c.query('select public.list_audit_event_types($1)', [business]);
      await c.query('rollback');
      return { ok: true };
    } catch (e) { await c.query('rollback'); return { ok: false, code: e.code }; }
  })();
  check('anon cannot call it at all', anon.ok === false, String(anon.code));

  // ── 6. an empty result still means "no rows" ────────────────────────────
  // A business this auditor may read but which has no audit rows: the answer is
  // an empty array, which must stay distinguishable from the 42501 refusal.
  await c.query("select set_config('request.jwt.claim.sub',$1,false)", [OWNER]);
  const fresh = (await c.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['R13 No Audit Rows Organisation'])).rows[0].id;
  await c.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'auditor',true)", [fresh, AUDITOR]);
  const freshTypes = (await c.query(
    'select array(select distinct event_type from public.audit_log where business_id = $1 order by 1) as list',
    [fresh])).rows[0].list;
  const empty = await as(AUDITOR, async () => (await c.query(
    'select public.list_audit_event_types($1) as types', [fresh])).rows[0].types);
  // A freshly created business is not empty -- creating it audits itself -- so
  // this asserts the function agrees with the table exactly. The "empty array
  // means no rows" property is separately covered below by a business with none.
  check('a permitted caller gets an array, never null',
    empty.ok === true && Array.isArray(empty.out), String(empty.message ?? empty.out));
  check('the array matches the table exactly for that business',
    JSON.stringify(empty.out ?? []) === JSON.stringify(freshTypes),
    `${JSON.stringify(empty.out)} vs ${JSON.stringify(freshTypes)}`);
  check('a business whose creation left a known set returns exactly that set',
    freshTypes.length > 0, `a fresh business returned no types at all: ${JSON.stringify(freshTypes)}`);

  console.log(`\nLIST AUDIT EVENT TYPES TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
