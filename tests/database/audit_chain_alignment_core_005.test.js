// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// CORE-005 / CORE-007: unified canonical audit chain & versioned verifier.
// Proves in both production (uuid) and repository (text) column shapes:
//   1. log_table_change, _ledgr_create_business_with_owner_core, void_invoice,
//      and _ledgr_audit_append all write canonical business-wide audit_chain_hash
//      entries that verify_audit_chain validates with 0 failures.
//   2. Post-cutover (id > legacy_max_id) strictly rejects legacy Scheme 2 hashes
//      and any payload tampering.
//   3. Pre-cutover (id <= legacy_max_id) deterministically validates both
//      historical Scheme 1 and Scheme 2 rows while still flagging historical tampering.
//   4. Concurrent writers on the same business serialize via per-business advisory
//      locks without forking prev_hash.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54391);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');

const OWNER = '99000000-0000-4000-8000-000000000001';
const STRANGER = '99000000-0000-4000-8000-000000000002';

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/core-005-audit-chain';
  fs.rmSync(dataDir, { recursive: true, force: true });
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  await PG.initialise();
  await PG.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();

  let pass = 0;
  let failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => (cond ? ok(l) : bad(l, d));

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
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')::text $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT SELECT ON auth.users TO anon, authenticated, service_role;`);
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
create or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1; return found; end $$;`);
  fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), `create schema if not exists net;
create type net.http_response as (status integer, message text, body text);
create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;\n`);
  await c.query(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net; CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pg_trgm;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;`);
  await c.query('set search_path = "$user", public, extensions');

  const shape = require(LIVE_SHAPE_MODULE);
  const liveShape = shape.useProductionShape();

  let shapeApplied = false;
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (liveShape && !shapeApplied && shape.shouldApplyBefore(f)) {
      shapeApplied = true;
      await shape.apply(c);
    }
    await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  }
  console.log(`replay OK: ${files.length} migrations; profile: ${liveShape ? 'production' : 'repository'} shape`);

  const colType = (await c.query(
    `select data_type from information_schema.columns where table_schema='public' and table_name='audit_log' and column_name='resource_id'`
  )).rows[0].data_type;
  check('audit_log.resource_id column matches active shape', colType === (liveShape ? 'uuid' : 'text'), colType);

  await c.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'owner@example.com','{"full_name":"Owner"}'), ($2,'stranger@example.com','{"full_name":"Stranger"}')`, [OWNER, STRANGER]);

  const asUser = (uid) => async (sql, params = []) => {
    await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await c.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
    await c.query('set role authenticated');
    try { return await c.query(sql, params); } finally { await c.query('reset role'); }
  };
  const owner = asUser(OWNER);
  const stranger = asUser(STRANGER);

  // 1. Cutover table isolation and fresh DB watermark
  const cutover = (await c.query(`select cutover_version, legacy_max_id from ledgr_private.audit_chain_cutovers where cutover_version='20270302000000'`)).rows[0];
  check('fresh DB watermark is 0', cutover && Number(cutover.legacy_max_id) === 0, JSON.stringify(cutover));

  const privAccess = (await c.query(`select has_table_privilege('anon','ledgr_private.audit_chain_cutovers','SELECT') a, has_table_privilege('authenticated','ledgr_private.audit_chain_cutovers','SELECT') b`)).rows[0];
  check('client roles cannot access ledgr_private.audit_chain_cutovers', !privAccess.a && !privAccess.b, JSON.stringify(privAccess));

  // 2. Fresh business creation + financial DML + manual audit + void_invoice
  const biz = (await owner(
    `select public.create_business_with_owner('Core005 Co','Core005',null,'12345678',null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'INV','EXP','PAY') as id`
  )).rows[0].id;

  const acc = async (code) => (await c.query(`select id from public.accounts where business_id=$1 and code=$2`, [biz, code])).rows[0].id;
  const arAcc = await acc('1131');
  const revAcc = await acc('4110');
  const cust = (await owner(`insert into public.contacts (business_id, name, contact_type, is_active, wht_exempt) values ($1,'Customer One','customer',true,false) returning id`, [biz])).rows[0].id;

  const inv = (await owner(
    `insert into public.invoices (business_id, contact_id, invoice_number, invoice_type, status, issue_date, due_date, currency, exchange_rate, total_amount, amount_paid, subtotal, vat_amount, wht_amount, taxable_amount, discount_amount, discount_percent, ar_account_id, revenue_account_id)
     values ($1,$2,'INV-0100','invoice','sent',current_date,current_date + 30,'MWK',1,500,0,500,0,0,500,0,0,$3,$4) returning id`,
    [biz, cust, arAcc, revAcc]
  )).rows[0].id;

  await owner(`select public.void_invoice($1, 'core005-void-1', 'entered_in_error', 'Corrected invoice void audit check', current_date)`, [inv]);
  await owner(`select public.log_manual_audit_event($1, 'custom_check', 'invoices', $2, 'INV-0100', null, '{"ok":true}'::jsonb, 'Manual check')`, [biz, inv]);

  const fullChain = (await owner(`select * from public.verify_audit_chain($1)`, [biz])).rows;
  const invalidFresh = fullChain.filter((r) => !r.chain_valid);
  check('fresh canonical chain verifies 100% including create_business_with_owner, triggers, void_invoice, and manual event',
    fullChain.length >= 10 && invalidFresh.length === 0,
    `${invalidFresh.length}/${fullChain.length} invalid`);

  const bizRow = (await c.query(
    `select new_values, user_email, ip_address from public.audit_log where business_id=$1 and resource_type='businesses' and event_type='INSERT'`,
    [biz]
  )).rows[0];
  check('log_table_change redacts PII (tpin) and records user_email + ip_address',
    bizRow && bizRow.new_values && bizRow.new_values.tpin === '[REDACTED]' && bizRow.user_email === 'owner@example.com' && bizRow.ip_address !== null,
    JSON.stringify(bizRow));

  const filteredChain = (await owner(`select * from public.verify_audit_chain($1, 'invoices')`, [biz])).rows;
  check('filtered verify_audit_chain returns only matching resource_type and preserves valid links',
    filteredChain.length >= 3 && filteredChain.every((r) => r.resource_type === 'invoices' && r.chain_valid),
    JSON.stringify(filteredChain));

  let strangerDenied = false;
  try {
    await stranger(`select * from public.verify_audit_chain($1)`, [biz]);
  } catch (e) {
    strangerDenied = e.code === '42501';
  }
  check('verify_audit_chain rejects outsider with 42501', strangerDenied);

  // 3. Strict post-cutover rejection of legacy Scheme 2 hash
  const latest = (await c.query(`select entry_hash from public.audit_log where business_id=$1 order by id desc limit 1`, [biz])).rows[0].entry_hash;
  const fakeLegacyId = crypto.randomUUID();
  const resParamExpr = liveShape ? '$3::uuid' : '$3::text';
  await c.query(
    `insert into public.audit_log (business_id, user_id, user_email, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'owner@example.com', 'INSERT', 'invoices', ${resParamExpr}, '{"legacy":true}'::jsonb, now(), $4,
       encode(extensions.digest(coalesce($4,'GENESIS') || '|' || $3::text || '|INSERT|' || ('{"legacy":true}'::jsonb)::text || '|' || (now() at time zone 'UTC')::text || '+00', 'sha256'), 'hex')
     ) returning id`,
    [biz, OWNER, fakeLegacyId, latest]
  );
  const afterLegacyPost = (await owner(`select * from public.verify_audit_chain($1)`, [biz])).rows;
  const lastRowPost = afterLegacyPost[afterLegacyPost.length - 1];
  check('post-cutover row using legacy Scheme 2 formula is strictly rejected', lastRowPost && lastRowPost.chain_valid === false, JSON.stringify(lastRowPost));

  // 4. Pre-cutover historical dual-scheme compatibility & tamper detection (simulated existing prod DB)
  const histBiz = (await owner(
    `select public.create_business_with_owner('Hist Co','Hist',null,null,null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'HI','HE','HP') as id`
  )).rows[0].id;

  await c.query('alter table public.audit_log disable trigger trg_audit_log_immutable');
  await c.query('delete from public.audit_log where business_id = $1', [histBiz]);

  const r1Id = crypto.randomUUID();
  const r2Id = crypto.randomUUID();
  const h1 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'INSERT', 'journal_entries', ${resParamExpr}, '{"step":1}'::jsonb, '2026-06-01T10:00:00Z'::timestamptz, null,
       encode(extensions.digest('GENESIS|' || $3::text || '|INSERT|{"step": 1}|2026-06-01 10:00:00+00', 'sha256'), 'hex')
     ) returning id, entry_hash`,
    [histBiz, OWNER, r1Id]
  )).rows[0];

  const h2 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'UPDATE', 'journal_entries', ${resParamExpr}, '{"step":2}'::jsonb, '2026-06-01T10:01:00Z'::timestamptz, $4,
       encode(extensions.digest($4 || '|' || $3::text || '|UPDATE|{"step": 2}|2026-06-01 10:01:00+00', 'sha256'), 'hex')
     ) returning id, entry_hash`,
    [histBiz, OWNER, r1Id, h1.entry_hash]
  )).rows[0];

  const h3 = (await c.query(
    `insert into public.audit_log (business_id, user_id, user_email, event_type, resource_type, resource_id, new_values, occurred_at, ip_address, prev_hash, entry_hash)
     values ($1::uuid, $2::uuid, 'owner@example.com', 'business_operating_models_updated', 'businesses', ${liveShape ? '$1::uuid' : '$1::text'}, '["RETAIL"]'::jsonb, '2026-06-01T10:02:00Z'::timestamptz, '0.0.0.0'::inet, $3::text,
       public.audit_chain_hash($3::text, $1::uuid, $2::uuid, '2026-06-01T10:02:00Z'::timestamptz, 'business_operating_models_updated', 'businesses', $1::text, null, null, '["RETAIL"]'::jsonb, null)
     ) returning id, entry_hash`,
    [histBiz, OWNER, h2.entry_hash]
  )).rows[0];

  // Scheme 2 row whose per-resource predecessor is h2 (skipping h3 which had resource_type='businesses')
  const h4 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'INSERT', 'journal_entries', ${resParamExpr}, '{"step":4}'::jsonb, '2026-06-01T10:03:00Z'::timestamptz, $4,
       encode(extensions.digest($4 || '|' || $3::text || '|INSERT|{"step": 4}|2026-06-01 10:03:00+00', 'sha256'), 'hex')
     ) returning id, entry_hash`,
    [histBiz, OWNER, r2Id, h2.entry_hash]
  )).rows[0];

  await c.query(`update ledgr_private.audit_chain_cutovers set legacy_max_id = $1 where cutover_version = '20270302000000'`, [h4.id]);
  await c.query('alter table public.audit_log enable trigger trg_audit_log_immutable');

  // Now append row 5 post-cutover via live canonical RPC
  await owner(`select public.log_manual_audit_event($1, 'post_cutover_ok', 'journal_entries', $2, 'JE-1', null, '{"step":5}'::jsonb, 'Post cutover')`, [histBiz, r2Id]);

  const mixedChain = (await owner(`select * from public.verify_audit_chain($1)`, [histBiz])).rows;
  check('pre-cutover dual-scheme rows transition cleanly across cutover into strict post-cutover row',
    mixedChain.length === 5 && mixedChain.every((r) => r.chain_valid),
    JSON.stringify(mixedChain.map((r) => ({ id: r.id, ev: r.event_type, valid: r.chain_valid }))));

  // Tamper pre-cutover row h2 -> must fail verification
  await c.query('alter table public.audit_log disable trigger trg_audit_log_immutable');
  await c.query(`update public.audit_log set new_values = '{"step":999}'::jsonb where id = $1`, [h2.id]);
  await c.query('alter table public.audit_log enable trigger trg_audit_log_immutable');

  const tamperedHist = (await owner(`select * from public.verify_audit_chain($1)`, [histBiz])).rows;
  const tamperedRow = tamperedHist.find((r) => String(r.id) === String(h2.id));
  check('tampering with pre-cutover Scheme 2 row is detected (chain_valid = false)', tamperedRow && tamperedRow.chain_valid === false, JSON.stringify(tamperedRow));

  // 5. Concurrent multi-connection audit writes serialize without chain forks
  const concBiz = (await owner(
    `select public.create_business_with_owner('Conc Co','Conc',null,null,null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'CI','CE','CP') as id`
  )).rows[0].id;
  await c.query(`update ledgr_private.audit_chain_cutovers set legacy_max_id = 0 where cutover_version = '20270302000000'`);

  const workers = await Promise.all(Array.from({ length: 4 }, async (_, idx) => {
    const wc = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
    await wc.connect();
    await wc.query(`select set_config('request.jwt.claim.sub', $1, false)`, [OWNER]);
    await wc.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
    await wc.query('set role authenticated');
    return { wc, idx };
  }));

  await Promise.all(workers.map(async ({ wc, idx }) => {
    for (let j = 0; j < 3; j++) {
      if ((idx + j) % 2 === 0) {
        await wc.query(
          `select public.log_manual_audit_event($1, 'conc_manual', 'accounts', $2, 'REF', null, $3::jsonb, null)`,
          [concBiz, crypto.randomUUID(), JSON.stringify({ w: idx, j })]
        );
      } else {
        await wc.query(
          `insert into public.accounts (business_id, code, name, account_type, normal_balance, currency, is_active, is_bank_account, is_group, is_system, opening_balance) values ($1, $2, $3, 'expense', 'debit', 'MWK', true, false, false, false, 0)`,
          [concBiz, `9${idx}${j}0`, `Concurrent Expense ${idx}-${j}`]
        );
      }
    }
    await wc.end();
  }));

  const concChain = (await owner(`select * from public.verify_audit_chain($1)`, [concBiz])).rows;
  const concDupes = (await c.query(
    `select prev_hash, count(*)::int n from public.audit_log where business_id=$1 and prev_hash is not null group by prev_hash having count(*) > 1`,
    [concBiz]
  )).rows;
  check('concurrent mixed writers serialize without prev_hash forks and pass verify_audit_chain',
    concChain.length >= 10 && concChain.every((r) => r.chain_valid) && concDupes.length === 0,
    `rows=${concChain.length} invalid=${concChain.filter((r) => !r.chain_valid).length} dupes=${JSON.stringify(concDupes)}`);

  console.log(`\nCORE-005 AUDIT CHAIN ALIGNMENT COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('HARNESS', e.message);
  process.exit(2);
});
