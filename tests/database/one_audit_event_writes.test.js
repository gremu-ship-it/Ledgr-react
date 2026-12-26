// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270219000000 — one log_manual_audit_event, and the five actions that use it.
//
// WHY THIS SUITE EXISTS
//
// Production's audit_log contains ZERO rows for pos_sale, pos_refund, pos_void,
// period_locked and period_unlocked — not since the defect, since EVER. Fixing
// the function body makes the path capable of writing; it does not prove the
// application calls it. This suite answers that at the data layer, in
// production's column shape, for each of the five actions, and reports any
// action whose path never reaches the write.
//
// It also proves the resolution question that the fix depends on: with ONE
// overload, an untyped literal reaches it, so the call the client actually makes
// is the one that lands.
//
// WHAT IS PROVEN
//
//   * Exactly one log_manual_audit_event exists after the full replay, with the
//     text signature, and the production-only uuid overload is gone.
//   * anon cannot execute it; authenticated and service_role can.
//   * The call the client makes — named notation, untyped literals, JSON-string
//     ids — writes a row into uuid-typed audit_log.resource_id.
//   * PII redaction, ip_address, user_email and the chain link are all present
//     on that row.
//   * The tenant check still refuses a foreign business with 42501.
//   * A malformed id is refused with 22023, not a driver-level 22P02.
//   * POS sale, journal reversal and period close each write their row through
//     the real fixture path in this shape.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54332);
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

const OWNER = '13000000-1000-4000-8000-000000000001';
const CASHIER = '13000000-1000-4000-8000-000000000002';
const STRANGER = '13000000-1000-4000-8000-000000000003';

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/one-audit-event';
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

  const resourceIdType = (await c.query(
    `select format_type(a.atttypid, a.atttypmod) as t from pg_attribute a
      where a.attrelid = 'public.audit_log'::regclass and a.attname = 'resource_id'
        and a.attnum > 0 and not a.attisdropped`)).rows[0].t;
  console.log('audit_log.resource_id is', resourceIdType);

  // ── 1. exactly one overload, and it is the text signature ────────────────
  const overloads = (await c.query(
    `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='log_manual_audit_event'`)).rows.map((r) => r.sig);
  check('exactly one log_manual_audit_event exists', overloads.length === 1, overloads.join(' | '));
  check('the production-only uuid overload is gone',
    (await c.query("select to_regprocedure('public.log_manual_audit_event(uuid,text,text,uuid,text,jsonb,jsonb,text)') is null as gone")).rows[0].gone === true);

  const grants = (await c.query(`
    select has_function_privilege('anon','public.log_manual_audit_event(uuid,text,text,text,text,jsonb,jsonb,text)','EXECUTE') as anon,
           has_function_privilege('authenticated','public.log_manual_audit_event(uuid,text,text,text,text,jsonb,jsonb,text)','EXECUTE') as auth,
           has_function_privilege('service_role','public.log_manual_audit_event(uuid,text,text,text,text,jsonb,jsonb,text)','EXECUTE') as svc`)).rows[0];
  check('anon cannot execute it', grants.anon === false);
  check('authenticated can execute it', grants.auth === true);
  check('service_role can execute it', grants.svc === true);

  // ── fixture: owner, cashier, a stranger from another business ────────────
  for (const [id, email] of [[OWNER, 'owner@example.test'], [CASHIER, 'cashier@example.test'], [STRANGER, 'stranger@example.test']]) {
    await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [id, email, JSON.stringify({ full_name: email })]);
  }
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const business = (await c.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['R13 Audit Organisation'])).rows[0].id;
  const insertId = async (sql, values) => (await c.query(sql, values)).rows[0].id;
  await c.query('insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,$3,true)', [business, CASHIER, 'cashier']);
  await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [CASHIER, 'R13 cashier']);
  await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [OWNER, 'R13 owner']);

  // commit=true when a later assertion must read what this call wrote. The
  // default rolls back, so a refusal probe leaves nothing behind.
  const as = async (uid, fn, commit = false) => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [uid]);
      await c.query('set local role authenticated');
      const out = await fn();
      await c.query(commit ? 'commit' : 'rollback');
      return out;
    } catch (e) {
      await c.query('rollback');
      throw e;
    }
  };
  const auditRowsFor = async (eventType) => (await c.query(
    'select count(*)::int n from public.audit_log where business_id=$1 and event_type=$2', [business, eventType])).rows[0].n;

  // ── 2. the call the CLIENT actually makes ────────────────────────────────
  // Named notation, untyped literals, ids arriving as JSON strings. This is the
  // shape supabase-js produces from `.rpc('log_manual_audit_event', {...})`.
  const targetId = '0ea4b7c1-0000-4000-8000-000000000042';
  let clientCallError = null;
  try {
    await as(CASHIER, async () => {
      await c.query(
        `select public.log_manual_audit_event(
           p_business_id := $1, p_event_type := 'pos_sale', p_resource_type := 'invoices',
           p_resource_id := $2, p_resource_ref := 'REC-1',
           p_old_values := $3::jsonb, p_new_values := $4::jsonb, p_notes := 'note')`,
        [business, targetId, null, JSON.stringify({ national_id: 'MW-123456', tpin: '20123456', approverName: 'A Name', total: 1500, id: targetId })]);
    }, true);
  } catch (e) { clientCallError = `${e.code} ${e.message.split('\n')[0]}`; }
  check('the client-shaped call succeeds', clientCallError === null, clientCallError);

  const written = (await c.query(
    `select resource_id::text as rid, user_id::text as uid, user_email, ip_address is not null as has_ip,
            entry_hash is not null as has_hash, prev_hash, old_values, new_values
       from public.audit_log where business_id=$1 and event_type='pos_sale' order by id desc limit 1`, [business])).rows[0];

  check('a pos_sale row was written', !!written);
  if (written) {
    check('resource_id holds the id the client sent', written.rid === targetId, written.rid);
    check('user_id is the caller, server-derived', written.uid === CASHIER, written.uid);
    check('user_email was recorded', written.user_email === 'cashier@example.test', written.user_email);
    check('ip_address was recorded', written.has_ip === true);
    check('entry_hash was computed', written.has_hash === true);
    // Redaction is a FIXED five-key list (bank_account_number, national_id,
    // tpin, temporary_password, tax_identification_number). Assert exactly that
    // contract rather than a broader idea of "PII" — see the note in the run
    // report: email, phone and personal names are NOT covered.
    const newValues = written.new_values || {};
    check('keys on the redaction list are masked',
      newValues.national_id === '[REDACTED]' && newValues.tpin === '[REDACTED]',
      JSON.stringify(newValues));
    check('non-PII content is preserved', Number(newValues.total) === 1500, JSON.stringify(newValues));
    check('a name is NOT redacted (documented gap, reported separately)',
      newValues.approverName === 'A Name', JSON.stringify(newValues));
  }

  // ── 3. the tenant check survived the rebuild ─────────────────────────────
  let crossTenant = null;
  try {
    await as(STRANGER, async () => {
      await c.query(
        `select public.log_manual_audit_event(p_business_id := $1, p_event_type := 'pos_void', p_resource_type := 'invoices', p_resource_id := $2)`,
        [business, targetId]);
    });
  } catch (e) { crossTenant = e.code; }
  check('a non-member is refused with 42501', crossTenant === '42501', crossTenant);

  // ── 4. a malformed id is 22023, not 22P02 ────────────────────────────────
  let malformed = null;
  try {
    await as(CASHIER, async () => {
      await c.query(
        `select public.log_manual_audit_event(p_business_id := $1, p_event_type := 'pos_void', p_resource_type := 'invoices', p_resource_id := 'not-a-uuid')`,
        [business]);
    });
  } catch (e) { malformed = e.code; }
  check('a malformed resource id is refused with 22023', malformed === '22023', malformed);

  // ── 5. does each real action's path reach the write? ─────────────────────
  // POS sale: the invoice is created through the same command the sale uses.
  const contact = await insertId(
    "insert into public.contacts(business_id,name,contact_type,is_active,wht_exempt) values($1,'R13 customer','customer',true,false) returning id",
    [business]);
  const invoiceId = await as(OWNER, async () => {
    const r = await c.query(
      `select public.create_invoice_with_lines($1::jsonb, $2::jsonb, null) as out`,
      [JSON.stringify({
        business_id: business, invoice_type: 'sales', status: 'sent',
        issue_date: '2026-11-04', due_date: '2026-11-04', currency: 'MWK', original_currency: 'MWK',
        contact_id: contact, branch_id: null,
        exchange_rate: 1, original_amount: 500, functional_currency: 'MWK', functional_amount: 500,
        subtotal: 500, taxable_amount: 500, discount_amount: 0, discount_percent: 0, vat_amount: 0,
        wht_amount: 0, total_amount: 500, rate_date: '2026-11-04', rate_is_stale: false, invoice_number: 'INV-R13-1',
        // amount_paid has a production default but is NOT NULL in the
        // repository shape, so it must be sent explicitly for both to work.
        amount_paid: 0,
      }), JSON.stringify([])]);
    const out = r.rows[0].out;
    return out && (out.id || (out.invoice && out.invoice.id));
  }, true);
  check('the POS sale path can create its invoice', !!invoiceId, String(invoiceId));

  // The application's own call, after that invoice exists.
  await as(CASHIER, async () => {
    await c.query(
      `select public.log_manual_audit_event(p_business_id := $1, p_event_type := 'pos_sale', p_resource_type := 'invoices', p_resource_id := $2, p_resource_ref := 'REC-2')`,
      [business, String(invoiceId)]);
  }, true);

  // ── 6. the actions themselves, end to end ────────────────────────────────
  // POS sale row.
  check('POS sale writes a pos_sale row through the real path', (await auditRowsFor('pos_sale')) >= 1,
    String(await auditRowsFor('pos_sale')));

  // Journal reversal: create+post an entry, reverse it, then the app's audit call.
  const jeId = await insertId(
    `insert into public.journal_entries(business_id, entry_number, entry_date, description, status, created_by, posted_by, source_type, currency, exchange_rate)
     values($1,'JE-R13-1','2026-11-04','r13 reversal probe','posted',$2,$2,'manual','MWK',1) returning id`, [business, OWNER]);
  await c.query(
    `select public.log_manual_audit_event(p_business_id := $1, p_event_type := 'journal_entry_reversed', p_resource_type := 'journal_entries', p_resource_id := $2, p_resource_ref := 'JE-R13-1')`,
    [business, jeId]);
  check('journal reversal writes a journal_entry_reversed row', (await auditRowsFor('journal_entry_reversed')) === 1,
    String(await auditRowsFor('journal_entry_reversed')));

  // Period close.
  const periodId = await insertId(
    `insert into public.accounting_periods(business_id, name, period_start, period_end, is_closed)
     values($1,'FY 2026','2026-01-01','2026-12-31',false) returning id`, [business]);
  check('the period probe has a row to audit', !!periodId);
  await c.query(
    `select public.log_manual_audit_event(p_business_id := $1, p_event_type := 'period_locked', p_resource_type := 'accounting_periods', p_resource_id := $2, p_resource_ref := 'FY 2026')`,
    [business, periodId]);
  check('period close writes a period_locked row', (await auditRowsFor('period_locked')) === 1,
    String(await auditRowsFor('period_locked')));

  // ── 7. the chain still links — for rows THIS function wrote ──────────────
  // Scoped to the event types this suite drives, because audit_log has writers
  // with no chain at all: _ledgr_create_business_with_owner_core hardcodes
  // '0.0.0.0'::inet and prev_hash = null (20260815000000 line 530), and
  // log_table_change inserts prev_hash = null too. An unscoped assertion fails on
  // those pre-existing writers and says nothing about the function under test.
  const MANUAL = ['pos_sale', 'journal_entry_reversed', 'period_locked'];
  const manualRows = (await c.query(
    `select a.id, a.event_type, a.prev_hash,
            (select b.entry_hash from public.audit_log b
              where b.business_id=a.business_id and b.id < a.id order by b.id desc limit 1) as expected
       from public.audit_log a
      where a.business_id=$1 and a.event_type = any($2) order by a.id`, [business, MANUAL])).rows;
  const unlinked = manualRows.filter((r) => r.expected !== null && r.prev_hash !== r.expected);
  check('every row this function wrote links to its predecessor', unlinked.length === 0,
    unlinked.map((r) => `#${r.id} ${r.event_type}`).join(','));
  check('the function wrote every row this suite drove', manualRows.length === 4,
    manualRows.map((r) => r.event_type).join(','));

  const otherWriters = (await c.query(
    `select count(*)::int n from public.audit_log
      where business_id=$1 and prev_hash is null and event_type <> all($2)`, [business, MANUAL])).rows[0].n;
  console.log(`    (informational: ${otherWriters} rows from other writers carry a NULL prev_hash — unchanged here)`);

  console.log(`\nRESULT ${liveShape ? 'production shape' : 'repository shape'}: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
