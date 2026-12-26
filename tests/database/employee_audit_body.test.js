// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270220000000 — pin the employee audit trigger function to production's body.
//
// WHAT THIS SUITE PROVES
//
//   The task that produced this migration was to adopt production's
//   log_employee_audit_event body. The suite's first job is to record that there
//   is nothing to adopt: 20261222000000, the repository's file of record, already
//   installs a body that hashes to exactly production's md5. It asserts that by
//   RUNNING that file and hashing what PostgreSQL stored -- not by reading the
//   file and comparing strings, which is how the divergence was invented in the
//   first place.
//
//   The mechanism of that invented divergence is asserted too, because it is the
//   trap: $function$ is a dollar quote, not a format. Nothing is stripped. A
//   newline immediately after the opening tag is the body's first byte and is
//   part of prosrc. Extract the body as "everything after the tag" and the two
//   sides are the same byte string; extract it as "everything after the tag and
//   its newline" and the file looks one byte short of production. This suite
//   pins both numbers so the next reader cannot repeat the mistake silently.
//
//   The second job is to prove the pin is worth having. A check that never fires
//   is decoration, so the suite breaks the guard one way at a time and requires
//   each break to be refused with the specific message that names it:
//
//     CANARY 1  the installed body gains one byte      -> hash check fires
//     CANARY 2  the body loses its uuid resource id    -> type check fires
//               (with the expected hash updated to match, which is the only way
//                this check can fire on its own: a reviewer accepting a new body
//                and its new hash)
//     CANARY 3  the trigger is dropped                 -> attachment check fires
//
//   After each canary the state is restored and the pinned hash is re-asserted,
//   so a canary that failed to restore cannot pass silently.
//
//   The third job is behaviour: the trigger still fires for INSERT, UPDATE and
//   DELETE, still writes the row with the employee's uuid in the uuid-typed
//   audit_log.resource_id, still records the caller server-side, still redacts
//   the fixed five-key list (and nothing wider -- names are NOT redacted, and
//   this suite says so rather than implying otherwise), and still chains each
//   row to its predecessor.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);

const crypto = require('crypto');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54336);
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const TARGET = '20270220000000_pin_log_employee_audit_event_body.sql';
const FILE_OF_RECORD = '20261222000000_fix_employee_audit_resource_id_type.sql';

// md5(prosrc) / length(prosrc) measured read-only on production 2026-12-06.
const PRODUCTION_BODY_MD5 = 'dfbdf9e4397f8c213bc1157a04e99302';
const PRODUCTION_BODY_LEN = 1971;
// The same body measured with its first byte discarded -- the number that made
// it look like the repository had drifted.
const MINUS_FIRST_BYTE_MD5 = '97f723500d65bdd3a4a0ec92c1a39205';
const MINUS_FIRST_BYTE_LEN = 1970;
// What a double newline after the opening tag installs. The first draft of this
// migration shipped exactly this and the check below caught it.
const DOUBLED_NEWLINE_MD5 = '04b9443d06f3fdae3624802f693663cd';
const DOUBLED_NEWLINE_LEN = 1972;

const OWNER = '13000000-2000-4000-8000-000000000001';

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

// Everything after the opening dollar-quote tag, newline included, up to the
// closing tag. This is what PostgreSQL stores as prosrc.
function bodyAfterTag(sql, tag) {
  const open = sql.indexOf(tag);
  if (open === -1) throw new Error(`no ${tag} in the file`);
  const start = open + tag.length;
  const end = sql.indexOf('$function$;', start);
  if (end === -1) throw new Error(`unterminated ${tag} body`);
  return sql.slice(start, end);
}

const CREATE_TAG = "as $function$\n";
const CREATE_TAG_UPPER = 'AS $function$';

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/employee-audit-body';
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

  // ── 0. the two files, read as text (no database yet) ─────────────────────
  const pinSql = fs.readFileSync(path.join(MIG_DIR, TARGET), 'utf8');
  const recordSql = fs.readFileSync(path.join(MIG_DIR, FILE_OF_RECORD), 'utf8');

  check('the pin migration defines no function at all',
    !/create\s+(or\s+replace\s+)?function/i.test(pinSql));
  check('the pin migration asserts the production hash and length',
    pinSql.includes(`'${PRODUCTION_BODY_MD5}'`) && pinSql.includes('1971'));
  check('the pin migration never touches the trigger',
    !/drop\s+trigger|disable\s+trigger/i.test(pinSql));
  check('the pin migration sorts above the previous head',
    path.basename(TARGET).split('_')[0] > '20270219000000');

  // The measurement basis, both ways, from the file of record.
  const recordBody = bodyAfterTag(recordSql, CREATE_TAG_UPPER);
  check('the file of record\'s body, as PostgreSQL reads it, is production\'s bytes',
    recordBody.length === PRODUCTION_BODY_LEN && md5(recordBody) === PRODUCTION_BODY_MD5,
    `${recordBody.length} ${md5(recordBody)}`);
  check('the file of record\'s body begins with the newline after the tag',
    recordBody.startsWith('\nDECLARE'), JSON.stringify(recordBody.slice(0, 10)));
  check('dropping that first byte reproduces the number that looked like drift',
    recordBody.slice(1).length === MINUS_FIRST_BYTE_LEN
      && md5(recordBody.slice(1)) === MINUS_FIRST_BYTE_MD5,
    `${recordBody.slice(1).length} ${md5(recordBody.slice(1))}`);

  // ── 1. full replay, in production's column shape ─────────────────────────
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

  // ── 2. what the replay installed, and what the file of record installs ───
  const installed = async () => (await c.query(
    `select md5(p.prosrc) as md5, length(p.prosrc) as len, p.prosrc as src
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'log_employee_audit_event'`)).rows[0];

  let body = await installed();
  check('the replay installs production\'s body hash', body.md5 === PRODUCTION_BODY_MD5, body.md5);
  check('the replay installs production\'s body length', body.len === PRODUCTION_BODY_LEN, body.len);
  check('the installed body is the file of record\'s body, byte for byte',
    body.src === recordBody);

  const resourceIdType = (await c.query(
    `select format_type(a.atttypid, a.atttypmod) as t from pg_attribute a
      where a.attrelid = 'public.audit_log'::regclass and a.attname = 'resource_id'
        and a.attnum > 0 and not a.attisdropped`)).rows[0].t;
  console.log('audit_log.resource_id is', resourceIdType);
  check('the profile is the one these assertions claim it is',
    liveShape ? resourceIdType === 'uuid' : resourceIdType === 'text', resourceIdType);

  // ── 3. the guard fires. One canary at a time, restored afterwards. ───────
  // The pin's own DO block, reused verbatim, so the suite is testing the shipped
  // check rather than a paraphrase of it.
  const pinBlock = pinSql.slice(pinSql.indexOf('do $$'));
  const runPin = async (block) => {
    try { await c.query(block); return null; }
    catch (e) { return e.message.split('\n')[0]; }
  };
  const defineBody = async (prosrc) => {
    await c.query(`create or replace function public.log_employee_audit_event()
      returns trigger language plpgsql security definer set search_path to 'public'
      as $function$${prosrc}$function$;`);
  };
  const restore = async () => {
    await defineBody(recordBody);
    const back = await installed();
    check('restored: the pinned body is back',
      back.md5 === PRODUCTION_BODY_MD5 && back.len === PRODUCTION_BODY_LEN,
      `${back.md5} ${back.len}`);
  };

  check('the pin passes against the installed body', (await runPin(pinBlock)) === null);

  // CANARY 1: one extra byte.
  await defineBody('\n' + recordBody);
  const c1 = await installed();
  check('canary 1 installed the doubled-newline body', c1.md5 === DOUBLED_NEWLINE_MD5 && c1.len === DOUBLED_NEWLINE_LEN,
    `${c1.md5} ${c1.len}`);
  const c1msg = await runPin(pinBlock);
  check('canary 1: the hash check fires on a single extra byte',
    !!c1msg && c1msg.includes('expected ' + PRODUCTION_BODY_MD5), c1msg);
  await restore();

  // CANARY 2: the 42804 fix lost, with the hash updated to match -- the only
  // way this check can fire on its own.
  const broken = recordBody.replace('v_resource_id uuid;', 'v_resource_id text;');
  check('the canary-2 body actually differs', broken !== recordBody);
  await defineBody(broken);
  const c2 = await installed();
  const pinForBroken = pinBlock.replace(PRODUCTION_BODY_MD5, c2.md5).replace('1971', String(c2.len));
  const c2msg = await runPin(pinForBroken);
  check('canary 2: the type check fires once the hash is made to agree',
    !!c2msg && c2msg.includes('uuid-typed'), c2msg);
  await restore();

  // CANARY 3: the trigger removed, the function left intact.
  const triggerDef = (await c.query(
    `select pg_get_triggerdef(t.oid) as d from pg_trigger t
      where t.tgrelid = 'public.employees'::regclass and not t.tgisinternal
        and position('log_employee_audit_event' in pg_get_triggerdef(t.oid)) > 0`)).rows[0];
  check('the trigger that invokes this function exists', !!triggerDef);
  await c.query('drop trigger if exists trg_audit_employees on public.employees');
  const c3msg = await runPin(pinBlock);
  check('canary 3: the attachment check fires when the trigger is gone',
    !!c3msg && c3msg.includes('no trigger on public.employees'), c3msg);
  await c.query(triggerDef.d);
  check('restored: the trigger is back and the pin passes', (await runPin(pinBlock)) === null);

  // ── 4. the trigger fires and writes the row ──────────────────────────────
  await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
    [OWNER, 'owner@example.test', JSON.stringify({ full_name: 'R13 owner' })]);
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const business = (await c.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['R13 Employee Audit Organisation'])).rows[0].id;
  await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [OWNER, 'R13 owner']);

  const rowsFor = async (eventType) => (await c.query(
    `select resource_id::text as rid, resource_type, user_id::text as uid, user_email,
            old_values, new_values, entry_hash, prev_hash, ip_address
       from public.audit_log
      where business_id = $1 and event_type = $2 order by id desc limit 1`,
    [business, eventType])).rows[0];
  const countFor = async (eventType) => (await c.query(
    'select count(*)::int n from public.audit_log where business_id = $1 and event_type = $2',
    [business, eventType])).rows[0].n;

  const employee = (await c.query(
    `insert into public.employees (business_id, employee_number, first_name, last_name,
       employment_type, gross_salary, currency, is_active, payment_method, pay_frequency,
       start_date, tax_exempt, national_id, tpin, bank_account_number, email, phone)
     values ($1,'E-R13','Alice','A','full_time',100000,'MWK',true,'bank_transfer','monthly',
             '2025-01-01',false,'MW-NAT-1','20123456','0123456789','alice@example.test','+265999000000')
     returning id`, [business])).rows[0];

  const created = await rowsFor('employee_created');
  check('an employee INSERT writes exactly one employee_created row',
    !!created && (await countFor('employee_created')) === 1);
  if (created) {
    check('resource_id is the employee\'s uuid', created.rid === employee.id, created.rid);
    check('resource_type names the employees table', created.resource_type === 'employees', created.resource_type);
    check('user_id is the caller, server-derived', created.uid === OWNER, created.uid);
    check('user_email was recorded from auth.users', created.user_email === 'owner@example.test', created.user_email);
    check('entry_hash was computed', !!created.entry_hash);
    check('ip_address was recorded', created.ip_address !== null);
    const nv = created.new_values || {};
    check('the fixed redaction list is applied (national_id, tpin, bank_account_number)',
      nv.national_id === '[REDACTED]' && nv.tpin === '[REDACTED]' && nv.bank_account_number === '[REDACTED]',
      JSON.stringify({ n: nv.national_id, t: nv.tpin, b: nv.bank_account_number }));
    check('an INSERT carries no old_values', created.old_values === null, JSON.stringify(created.old_values));
    check('content not on the list survives the redaction',
      nv.employee_number === 'E-R13', JSON.stringify(nv).slice(0, 120));
    check('a name and an email are NOT redacted (documented gap, reported separately)',
      nv.first_name === 'Alice' && nv.email === 'alice@example.test');
  }

  await c.query("update public.employees set job_title = 'Clerk' where id = $1", [employee.id]);
  const updated = await rowsFor('employee_updated');
  check('an employee UPDATE writes exactly one employee_updated row',
    !!updated && (await countFor('employee_updated')) === 1);
  if (updated) {
    check('the update row holds both sides', !!updated.old_values && !!updated.new_values);
    check('the update row points at the employee', updated.rid === employee.id, updated.rid);
    check('the redaction is applied on the old side too',
      (updated.old_values || {}).national_id === '[REDACTED]', JSON.stringify((updated.old_values || {}).national_id));
    check('the changed field is visible in new_values',
      (updated.new_values || {}).job_title === 'Clerk', JSON.stringify((updated.new_values || {}).job_title));
  }

  await c.query('delete from public.employees where id = $1', [employee.id]);
  const deleted = await rowsFor('employee_deleted');
  check('an employee DELETE writes exactly one employee_deleted row',
    !!deleted && (await countFor('employee_deleted')) === 1);
  if (deleted) {
    check('the delete row keeps the id after the row is gone', deleted.rid === employee.id, deleted.rid);
    check('the delete row carries no new_values', deleted.new_values === null);
    check('the redaction is applied on the delete row',
      (deleted.old_values || {}).national_id === '[REDACTED]');
  }

  // ── 5. the chain ─────────────────────────────────────────────────────────
  const chain = (await c.query(
    `select a.id, a.event_type, a.prev_hash,
            (select b.entry_hash from public.audit_log b
              where b.business_id = a.business_id and b.id < a.id order by b.id desc limit 1) as expected
       from public.audit_log a
      where a.business_id = $1 and a.event_type in
            ('employee_created','employee_updated','employee_deleted')
      order by a.id`, [business])).rows;
  check('all three employee events were recorded', chain.length === 3, chain.map((r) => r.event_type).join(','));
  const unlinked = chain.filter((r) => r.expected !== null && r.prev_hash !== r.expected);
  check('each employee row links to its predecessor', unlinked.length === 0,
    unlinked.map((r) => `#${r.id} ${r.event_type}`).join(','));

  console.log(`\nEMPLOYEE AUDIT BODY TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
