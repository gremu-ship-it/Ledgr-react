// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// CORE-005 / CORE-007: unified canonical audit chain & versioned verifier.
// Proves in both production (uuid) and repository (text) column shapes:
//   1. Global cutover watermark concurrency: holding an in-flight legacy write
//      (Conn 1) while 20270302000000 runs (Conn 2) and queuing a post-cutover
//      write (Conn 3). Verifies lock wait order, committed IDs vs legacy_max_id,
//      and 0 mislabeled pre-cutover rows.
//   2. Two-connection deterministic advisory-lock contention fork tests for every
//      callable audit_log writer concurrent with a canonical writer:
//      log_table_change, _ledgr_audit_append (log_manual_audit_event),
//      log_employee_audit_event (via trg_aa_audit_lock_employees), void_invoice,
//      void_supplier_bill, reverse_invoice_payment, update_business_operating_models,
//      log_healthcare_audit_event, and post_pos_sale_plan_gated.
//   3. Production-shaped historical 4-outcome verification reporting separate
//      counts (canonical_verified, legacy_verified, invalid, unclassifiable)
//      without rewriting or suppressing historical rows, plus strict
//      post-cutover rejection of Scheme 2 and payload tampering.
import EPkg from 'embedded-postgres';
import { Client } from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const EP = EPkg.default ?? EPkg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54391);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');

const OWNER = '99000000-0000-4000-8000-000000000001';
const STRANGER = '99000000-0000-4000-8000-000000000002';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntilBlockedBy(monitorClient, blockedPid, blockerPid, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await monitorClient.query(
      `select pg_blocking_pids($1)::int[] as blockers, wait_event_type, wait_event
         from pg_stat_activity where pid = $1`,
      [blockedPid]
    );
    const row = res.rows[0];
    if (row && Array.isArray(row.blockers) && row.blockers.includes(blockerPid) && row.wait_event_type === 'Lock') {
      return row;
    }
    await sleep(25);
  }
  const snap = await monitorClient.query(
    `select pid, state, wait_event_type, wait_event, pg_blocking_pids(pid)::int[] blockers, left(query, 80) q
       from pg_stat_activity where pid in ($1, $2)`,
    [blockedPid, blockerPid]
  );
  throw new Error(`pid ${blockedPid} was not blocked by ${blockerPid}: ${JSON.stringify(snap.rows)}`);
}

async function openAuthedClient(uid) {
  const client = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await client.connect();
  const pid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid;
  await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
  await client.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
  await client.query('set role authenticated');
  return { client, pid };
}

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
create or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1; return found; end $$;`);
  fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), `create schema if not exists net;
create type net.http_response as (status integer, message text, body text);
create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;
`);
  await c.query(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net; CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pg_trgm;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;`);
  await c.query('set search_path = "$user", public, extensions');

  const shape = require(LIVE_SHAPE_MODULE);
  const liveShape = shape.useProductionShape();
  const resParamExpr = liveShape ? '$3::uuid' : '$3::text';

  let shapeApplied = false;
  let cutoverBiz = null;
  let cutoverWatermarkEvidence = null;
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();

  for (const f of files) {
    if (liveShape && !shapeApplied && shape.shouldApplyBefore(f)) {
      shapeApplied = true;
      await shape.apply(c);
    }

    if (f === '20270302000000_align_audit_chain_core_005.sql') {
      // ── 0. Live Cutover Concurrency Proof (in-flight legacy write vs migration) ──
      await c.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'owner@example.com','{"full_name":"Owner"}'), ($2,'stranger@example.com','{"full_name":"Stranger"}')`, [OWNER, STRANGER]);
      const preSession = await openAuthedClient(OWNER);
      cutoverBiz = (await preSession.client.query(
        `select public.create_business_with_owner('Cutover Race Co','Cutover',null,null,null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'CR','CE','CP') as id`
      )).rows[0].id;
      await preSession.client.end();

      // Conn 1: holds an in-flight legacy audited write (old log_table_change Scheme 2)
      const conn1 = await openAuthedClient(OWNER);
      await conn1.client.query('BEGIN');
      const conn1Ins = await conn1.client.query(
        `insert into public.accounts (business_id, code, name, account_type, normal_balance, currency, is_active, is_bank_account, is_group, is_system, opening_balance)
         values ($1, '9001', 'In-flight Legacy Account', 'expense', 'debit', 'MWK', true, false, false, false, 0) returning id`,
        [cutoverBiz]
      );
      const conn1AccountId = conn1Ins.rows[0].id;
      const conn1AuditId = (await conn1.client.query(
        `select id from public.audit_log where business_id=$1 and resource_id::text=$2 order by id desc limit 1`,
        [cutoverBiz, conn1AccountId]
      )).rows[0].id;

      // Conn 2: runs the cutover migration (locks parent tables + audit_log EXCLUSIVE)
      const conn2 = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
      await conn2.connect();
      const conn2Pid = (await conn2.query('select pg_backend_pid() as pid')).rows[0].pid;
      const migPromise = conn2.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
      const wait2 = await waitUntilBlockedBy(c, conn2Pid, conn1.pid);

      // Conn 3: new audited write arriving while migration is waiting -> must queue behind Conn 2
      const conn3 = await openAuthedClient(OWNER);
      const conn3Promise = conn3.client.query(
        `insert into public.accounts (business_id, code, name, account_type, normal_balance, currency, is_active, is_bank_account, is_group, is_system, opening_balance)
         values ($1, '9002', 'Post-cutover Queued Account', 'expense', 'debit', 'MWK', true, false, false, false, 0) returning id`,
        [cutoverBiz]
      );
      const wait3 = await waitUntilBlockedBy(c, conn3.pid, conn2Pid);

      // Release Conn 1 -> Conn 2 finishes cutover -> Conn 3 executes new canonical log_table_change
      await conn1.client.query('COMMIT');
      await conn1.client.end();
      await migPromise;
      await conn2.end();
      const conn3Ins = await conn3Promise;
      const conn3AccountId = conn3Ins.rows[0].id;
      await conn3.client.end();

      const watermark = Number((await c.query(
        `select legacy_max_id from ledgr_private.audit_chain_cutovers where cutover_version='20270302000000'`
      )).rows[0].legacy_max_id);
      const conn3AuditId = Number((await c.query(
        `select id from public.audit_log where business_id=$1 and resource_id::text=$2 order by id desc limit 1`,
        [cutoverBiz, conn3AccountId]
      )).rows[0].id);

      cutoverWatermarkEvidence = {
        conn1AuditId: Number(conn1AuditId),
        watermark,
        conn3AuditId,
        wait2,
        wait3,
      };
      continue;
    }

    await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  }
  console.log(`replay OK: ${files.length} migrations; profile: ${liveShape ? 'production' : 'repository'} shape`);

  const asUser = (uid) => async (sql, params = []) => {
    await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await c.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
    await c.query('set role authenticated');
    try { return await c.query(sql, params); } finally { await c.query('reset role'); }
  };
  const owner = asUser(OWNER);
  const stranger = asUser(STRANGER);

  // Check cutover concurrency assertions after verify_audit_chain is installed
  const cutoverVerified = (await owner(`select * from public.verify_audit_chain($1)`, [cutoverBiz])).rows;

  const c1Verified = cutoverVerified.find((r) => Number(r.id) === cutoverWatermarkEvidence.conn1AuditId);
  const c3Verified = cutoverVerified.find((r) => Number(r.id) === cutoverWatermarkEvidence.conn3AuditId);
  check('cutover lock wait order: migration (Conn 2) blocked behind in-flight legacy write (Conn 1) and new write (Conn 3) queued behind Conn 2',
    cutoverWatermarkEvidence.wait2.wait_event_type === 'Lock' && cutoverWatermarkEvidence.wait3.wait_event_type === 'Lock',
    JSON.stringify(cutoverWatermarkEvidence));
  check('cutover watermark: in-flight legacy row <= legacy_max_id < queued post-cutover row',
    cutoverWatermarkEvidence.conn1AuditId <= cutoverWatermarkEvidence.watermark
      && cutoverWatermarkEvidence.conn3AuditId > cutoverWatermarkEvidence.watermark,
    JSON.stringify(cutoverWatermarkEvidence));
  check('cutover classification: Conn 1 is legacy_verified (never mislabeled post-cutover) and Conn 3 is canonical_verified',
    c1Verified && c1Verified.verification_status === 'legacy_verified'
      && c3Verified && c3Verified.verification_status === 'canonical_verified',
    JSON.stringify({ c1Verified, c3Verified }));

  const colType = (await c.query(
    `select data_type from information_schema.columns where table_schema='public' and table_name='audit_log' and column_name='resource_id'`
  )).rows[0].data_type;
  check('audit_log.resource_id column matches active shape', colType === (liveShape ? 'uuid' : 'text'), colType);

  const privAccess = (await c.query(`select has_table_privilege('anon','ledgr_private.audit_chain_cutovers','SELECT') a, has_table_privilege('authenticated','ledgr_private.audit_chain_cutovers','SELECT') b`)).rows[0];
  check('client roles cannot access ledgr_private.audit_chain_cutovers', !privAccess.a && !privAccess.b, JSON.stringify(privAccess));

  // ── 1. Fresh post-cutover business + trigger/RPC parity ─────────────────
  const biz = (await owner(
    `select public.create_business_with_owner('Core005 Co','Core005',null,'12345678',null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'INV','EXP','PAY') as id`
  )).rows[0].id;

  const acc = async (b, code) => (await c.query(`select id from public.accounts where business_id=$1 and code=$2`, [b, code])).rows[0].id;
  const arAcc = await acc(biz, '1131');
  const revAcc = await acc(biz, '4110');
  const cust = (await owner(`insert into public.contacts (business_id, name, contact_type, is_active, wht_exempt) values ($1,'Customer One','customer',true,false) returning id`, [biz])).rows[0].id;

  const inv = (await owner(
    `insert into public.invoices (business_id, contact_id, invoice_number, invoice_type, status, issue_date, due_date, currency, exchange_rate, total_amount, amount_paid, subtotal, vat_amount, wht_amount, taxable_amount, discount_amount, discount_percent, ar_account_id, revenue_account_id)
     values ($1,$2,'INV-0100','invoice','sent',current_date,current_date + 30,'MWK',1,500,0,500,0,0,500,0,0,$3,$4) returning id`,
    [biz, cust, arAcc, revAcc]
  )).rows[0].id;

  await owner(`select public.void_invoice($1, 'core005-void-1', 'entered_in_error', 'Corrected invoice void audit check', current_date)`, [inv]);
  await owner(`select public.log_manual_audit_event($1, 'custom_check', 'invoices', $2, 'INV-0100', null, '{"ok":true}'::jsonb, 'Manual check')`, [biz, inv]);

  const fullChain = (await owner(`select * from public.verify_audit_chain($1)`, [biz])).rows;
  check('fresh canonical chain verifies 100% as canonical_verified',
    fullChain.length >= 10 && fullChain.every((r) => r.chain_valid && r.verification_status === 'canonical_verified'),
    `${fullChain.filter((r) => r.verification_status !== 'canonical_verified').length}/${fullChain.length} non-canonical`);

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

  // ── 2. Strict post-cutover rejection of Scheme 2 & tampering ────────────
  const latest = (await c.query(`select entry_hash from public.audit_log where business_id=$1 order by id desc limit 1`, [biz])).rows[0].entry_hash;
  const fakeLegacyId = crypto.randomUUID();
  await c.query(
    `insert into public.audit_log (business_id, user_id, user_email, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'owner@example.com', 'INSERT', 'invoices', ${resParamExpr}, '{"legacy":true}'::jsonb, now(), $4,
       encode(extensions.digest(coalesce($4,'GENESIS') || '|' || $3::text || '|INSERT|' || ('{"legacy":true}'::jsonb)::text || '|' || (now() at time zone 'UTC')::text || '+00', 'sha256'), 'hex')
     ) returning id`,
    [biz, OWNER, fakeLegacyId, latest]
  );
  const afterLegacyPost = (await owner(`select * from public.verify_audit_chain($1)`, [biz])).rows;
  const lastRowPost = afterLegacyPost[afterLegacyPost.length - 1];
  check('post-cutover row using legacy Scheme 2 formula is strictly invalid',
    lastRowPost && lastRowPost.chain_valid === false && lastRowPost.verification_status === 'invalid',
    JSON.stringify(lastRowPost));

  // ── 3. Production-shaped historical 4-outcome verifier test ─────────────
  const histBiz = (await owner(
    `select public.create_business_with_owner('Hist Co','Hist',null,null,null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'HI','HE','HP') as id`
  )).rows[0].id;

  await c.query('alter table public.audit_log disable trigger trg_audit_log_immutable');
  await c.query('delete from public.audit_log where business_id = $1', [histBiz]);

  const r1Id = crypto.randomUUID();
  const r2Id = crypto.randomUUID();
  // Row 1: legacy Scheme 2 GENESIS
  const h1 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'INSERT', 'journal_entries', ${resParamExpr}, '{"step":1}'::jsonb, '2026-06-01T10:00:00Z'::timestamptz, null,
       encode(extensions.digest('GENESIS|' || $3::text || '|INSERT|{"step": 1}|2026-06-01 10:00:00+00', 'sha256'), 'hex')
     ) returning id, entry_hash`,
    [histBiz, OWNER, r1Id]
  )).rows[0];

  // Row 2: legacy Scheme 2 chained on resource_type='journal_entries'
  const h2 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'UPDATE', 'journal_entries', ${resParamExpr}, '{"step":2}'::jsonb, '2026-06-01T10:01:00Z'::timestamptz, $4,
       encode(extensions.digest($4 || '|' || $3::text || '|UPDATE|{"step": 2}|2026-06-01 10:01:00+00', 'sha256'), 'hex')
     ) returning id, entry_hash`,
    [histBiz, OWNER, r1Id, h1.entry_hash]
  )).rows[0];

  // Row 3: historical Scheme 1 row (update_business_operating_models)
  const h3 = (await c.query(
    `insert into public.audit_log (business_id, user_id, user_email, event_type, resource_type, resource_id, new_values, occurred_at, ip_address, prev_hash, entry_hash)
     values ($1::uuid, $2::uuid, 'owner@example.com', 'business_operating_models_updated', 'businesses', ${liveShape ? '$1::uuid' : '$1::text'}, '["RETAIL"]'::jsonb, '2026-06-01T10:02:00Z'::timestamptz, '0.0.0.0'::inet, $3::text,
       public.audit_chain_hash($3::text, $1::uuid, $2::uuid, '2026-06-01T10:02:00Z'::timestamptz, 'business_operating_models_updated', 'businesses', $1::text, null, null, '["RETAIL"]'::jsonb, null)
     ) returning id, entry_hash`,
    [histBiz, OWNER, h2.entry_hash]
  )).rows[0];

  // Row 4: legacy Scheme 2 whose per-resource predecessor is h2 (skipping h3)
  const h4 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'INSERT', 'journal_entries', ${resParamExpr}, '{"step":4}'::jsonb, '2026-06-01T10:03:00Z'::timestamptz, $4,
       encode(extensions.digest($4 || '|' || $3::text || '|INSERT|{"step": 4}|2026-06-01 10:03:00+00', 'sha256'), 'hex')
     ) returning id, entry_hash`,
    [histBiz, OWNER, r2Id, h2.entry_hash]
  )).rows[0];

  // Row 5: historical invalid row (pre-lock concurrent fork / broken prev_hash, valid Scheme 2 formula)
  const h5 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'INSERT', 'journal_entries', ${resParamExpr}, '{"step":5}'::jsonb, '2026-06-01T10:04:00Z'::timestamptz, $4,
       encode(extensions.digest($4 || '|' || $3::text || '|INSERT|{"step": 5}|2026-06-01 10:04:00+00', 'sha256'), 'hex')
     ) returning id, entry_hash`,
    [histBiz, OWNER, r2Id, h2.entry_hash]
  )).rows[0];

  // Row 6: historical unclassifiable row (20270215000000-style payload/hash mismatch)
  const h6 = (await c.query(
    `insert into public.audit_log (business_id, user_id, event_type, resource_type, resource_id, new_values, occurred_at, prev_hash, entry_hash)
     values ($1, $2, 'invoice.voided', 'invoices', ${resParamExpr}, '{"status":"void"}'::jsonb, '2026-06-01T10:05:00Z'::timestamptz, $4,
       repeat('a', 64)
     ) returning id, entry_hash`,
    [histBiz, OWNER, r2Id, h5.entry_hash]
  )).rows[0];

  const savedWatermark = cutoverWatermarkEvidence.watermark;
  await c.query(`update ledgr_private.audit_chain_cutovers set legacy_max_id = $1 where cutover_version = '20270302000000'`, [h6.id]);
  await c.query('alter table public.audit_log enable trigger trg_audit_log_immutable');

  // Row 7: post-cutover canonical event
  await owner(`select public.log_manual_audit_event($1, 'post_cutover_ok', 'journal_entries', $2, 'JE-1', null, '{"step":7}'::jsonb, 'Post cutover')`, [histBiz, r2Id]);

  const mixedChain = (await owner(`select * from public.verify_audit_chain($1)`, [histBiz])).rows;
  const countsByStatus = mixedChain.reduce((m, r) => {
    m[r.verification_status] = (m[r.verification_status] || 0) + 1;
    return m;
  }, {});
  check('production-shaped 4-outcome verifier reports exact counts without rewriting or suppressing old rows',
    mixedChain.length === 7
      && countsByStatus.canonical_verified === 2
      && countsByStatus.legacy_verified === 3
      && countsByStatus.invalid === 1
      && countsByStatus.unclassifiable === 1,
    JSON.stringify({ countsByStatus, rows: mixedChain.map((r) => ({ id: r.id, st: r.verification_status })) }));

  // Tamper pre-cutover row h2 -> turns into unclassifiable (hash mismatch)
  await c.query('alter table public.audit_log disable trigger trg_audit_log_immutable');
  await c.query(`update public.audit_log set new_values = '{"step":999}'::jsonb where id = $1`, [h2.id]);
  await c.query('alter table public.audit_log enable trigger trg_audit_log_immutable');

  const tamperedHist = (await owner(`select * from public.verify_audit_chain($1)`, [histBiz])).rows;
  const tamperedRow = tamperedHist.find((r) => String(r.id) === String(h2.id));
  check('tampering with pre-cutover Scheme 2 row is detected (unclassifiable, chain_valid = false)',
    tamperedRow && tamperedRow.chain_valid === false && tamperedRow.verification_status === 'unclassifiable',
    JSON.stringify(tamperedRow));

  await c.query(`update ledgr_private.audit_chain_cutovers set legacy_max_id = $1 where cutover_version = '20270302000000'`, [savedWatermark]);

  // ── 4. Two-connection deterministic fork test for EVERY callable writer ──
  const forkBiz = (await owner(
    `select public.create_business_with_owner('Fork Co','Fork',null,null,null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'FK','FE','FP') as id`
  )).rows[0].id;
  await c.query(`select set_config('request.jwt.claim.role', 'service_role', false)`);
  await c.query(`update public.businesses set operating_models = array['RETAIL','HEALTHCARE'], plan_tier='growth', plan_expires_at='2099-01-01'::date where id=$1`, [forkBiz]);
  await c.query(`select set_config('request.jwt.claim.role', '', false)`);
  const fBranch = (await c.query(`insert into public.branches (business_id, name, code, is_active) values ($1,'Main','MN',true) returning id`, [forkBiz])).rows[0].id;
  const fLoc = (await c.query(`insert into public.inventory_locations (business_id, name, is_active, is_default, branch_id) values ($1,'Main',true,true,$2) returning id`, [forkBiz, fBranch])).rows[0].id;
  const fCust = (await owner(`insert into public.contacts (business_id, name, contact_type, is_active, wht_exempt) values ($1,'Cust Fork','customer',true,false) returning id`, [forkBiz])).rows[0].id;
  const fSupp = (await owner(`insert into public.contacts (business_id, name, contact_type, is_active, wht_exempt) values ($1,'Supp Fork','supplier',true,false) returning id`, [forkBiz])).rows[0].id;

  const fCash = await acc(forkBiz, '1110');
  const fAr = await acc(forkBiz, '1131');
  const fInvAcc = await acc(forkBiz, '1141');
  const fAp = await acc(forkBiz, '2111');
  const fRev = await acc(forkBiz, '4110');
  const fCogs = await acc(forkBiz, '5100');
  const fSal = await acc(forkBiz, '5210').catch(async () => (await c.query(
    `insert into public.accounts (business_id, code, name, account_type, normal_balance, currency, is_active, is_bank_account, is_group, is_system, opening_balance)
     values ($1,'5210','Salaries','expense','debit','MWK',true,false,false,false,0) returning id`, [forkBiz]
  )).rows[0].id);

  const fProd = (await c.query(
    `insert into public.products (business_id, name, sku, product_type, track_inventory, is_active,
        purchase_price, sale_price, reorder_level, reorder_quantity, purchase_tax_code, sales_tax_code,
        currency, cogs_account_id, inventory_account_id, sales_account_id)
     values ($1,'Fork Widget','FW-1','product',true,true,50,100,1,5,'none','none','MWK',$2,$3,$4) returning id`,
    [forkBiz, fCogs, fInvAcc, fRev]
  )).rows[0].id;
  await c.query(
    `insert into public.inventory_balances (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, quantity_available, average_cost)
     values ($1,$2,$3,100,0,100,50)`, [forkBiz, fProd, fLoc]
  );

  // Fixture for void_invoice
  const invForVoid = (await owner(
    `insert into public.invoices (business_id, contact_id, invoice_number, invoice_type, status, issue_date, due_date, currency, exchange_rate, total_amount, amount_paid, subtotal, vat_amount, wht_amount, taxable_amount, discount_amount, discount_percent, ar_account_id, revenue_account_id)
     values ($1,$2,'INV-VOID-FK','invoice','sent',current_date,current_date + 30,'MWK',1,200,0,200,0,0,200,0,0,$3,$4) returning id`,
    [forkBiz, fCust, fAr, fRev]
  )).rows[0].id;

  // Fixture for void_supplier_bill
  const billForVoid = (await c.query(
    `insert into public.expenses (business_id, expense_number, expense_type, status, contact_id, expense_date, due_date, currency, exchange_rate, subtotal, vat_amount, wht_amount, total_amount, amount_paid, ap_account_id, notes, branch_id, client_key)
     values ($1,'BILL-FK-1','bill','approved',$2,current_date,current_date,'MWK',1,150,0,0,150,0,$3,'fork fixture',null,gen_random_uuid()) returning id`,
    [forkBiz, fSupp, fAp]
  )).rows[0].id;
  const billJe = (await c.query(
    `select public._ledgr_post_entry_keyed($1,$2,current_date,'Fork bill','expense',$3,'MWK',1,null,null,$4::jsonb) as id`,
    [forkBiz, 'fork-bill:' + billForVoid, billForVoid, JSON.stringify([
      { account_id: fInvAcc, is_debit: true, amount: 150, amount_base: 150, description: 'Inv' },
      { account_id: fAp, is_debit: false, amount: 150, amount_base: 150, description: 'AP' },
    ])]
  )).rows[0].id;
  await c.query(`update public.expenses set journal_entry_id=$2 where id=$1`, [billForVoid, billJe]);

  // Fixture for reverse_invoice_payment
  const invForRev = (await c.query(
    `insert into public.invoices (business_id, contact_id, invoice_number, invoice_type, status, issue_date, due_date, currency, exchange_rate, original_currency, original_amount, functional_currency, functional_amount, rate_date, rate_is_stale, subtotal, discount_amount, discount_percent, taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, ar_account_id, revenue_account_id, client_key)
     values ($1,$2,'INV-REV-FK','invoice','paid',current_date,current_date,'MWK',1,'MWK',300,'MWK',300,current_date,false,300,0,0,300,0,0,300,300,$3,$4,gen_random_uuid()) returning id`,
    [forkBiz, fCust, fAr, fRev]
  )).rows[0].id;
  await c.query(
    `select public._ledgr_post_entry_keyed($1,$2,current_date,'Sale rev','invoice',$3,'MWK',1,null,null,$4::jsonb)`,
    [forkBiz, 'fork-sale:' + invForRev, invForRev, JSON.stringify([
      { account_id: fAr, is_debit: true, amount: 300, amount_base: 300, description: 'AR' },
      { account_id: fRev, is_debit: false, amount: 300, amount_base: 300, description: 'Rev' },
    ])]
  );
  const settleJe = (await c.query(
    `select public._ledgr_post_entry_keyed($1,$2,current_date,'Settle rev','invoice_payment',$3,'MWK',1,null,null,$4::jsonb) as id`,
    [forkBiz, 'fork-settle:' + invForRev, invForRev, JSON.stringify([
      { account_id: fCash, is_debit: true, amount: 300, amount_base: 300, description: 'Cash' },
      { account_id: fAr, is_debit: false, amount: 300, amount_base: 300, description: 'AR' },
    ])]
  )).rows[0].id;
  await c.query(
    `insert into public.invoice_payments (business_id, invoice_id, amount, currency, exchange_rate, payment_date, payment_method, rate_is_stale, functional_amount, journal_entry_id)
     values ($1,$2,300,'MWK',1,current_date,'cash',false,300,$3)`,
    [forkBiz, invForRev, settleJe]
  );

  // Fixture for post_pos_sale_plan_gated
  const fTerm = (await c.query(`insert into public.pos_terminals (business_id, name, branch_id, code) values ($1,'Till Fork',$2,'TF') returning id`, [forkBiz, fBranch])).rows[0].id;
  const shiftRes = (await owner(`select public.open_pos_shift_command($1::jsonb) as res`, [
    JSON.stringify({ business_id: forkBiz, terminal_id: fTerm, command_key: 'fork-shift-1', opening_cash: 100 }),
  ])).rows[0].res;
  const fShift = shiftRes.shift_id;
  const posKey = crypto.randomUUID();
  const posBody = {
    business_id: forkBiz, terminal_id: fTerm, client_key: posKey, receipt_number: 'REC-FORK-1',
    shift_id: fShift, cash_sales: 100, other_sales: 0, is_credit_sale: false,
    customer: { name: 'Walk-in' },
    invoice: {
      contact_id: fCust, branch_id: fBranch, invoice_type: 'sales', status: 'paid',
      issue_date: '2026-12-06', due_date: '2026-12-06',
      currency: 'MWK', original_currency: 'MWK', exchange_rate: 1, original_amount: 100,
      functional_currency: 'MWK', functional_amount: 100, subtotal: 100,
      discount_amount: 0, discount_percent: 0, taxable_amount: 100, vat_amount: 0, wht_amount: 0,
      total_amount: 100, rate_date: '2026-12-06', rate_is_stale: false, created_by: 'owner',
    },
    lines: [{
      line_number: 1, description: 'Fork Widget', quantity: 1, unit_price: 100,
      discount_percent: 0, discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
      line_total: 100, product_id: fProd, location_id: fLoc,
    }],
    payments: [{
      amount: 100, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
      functional_amount: 100, payment_date: '2026-12-06', client_key: crypto.randomUUID(),
    }],
  };

  async function runTwoConnForkTest(label, writerSql, writerParams) {
    const connA = await openAuthedClient(OWNER);
    const connB = await openAuthedClient(OWNER);
    try {
      // Conn A opens transaction and writes via canonical log_manual_audit_event, holding per-business advisory lock
      await connA.client.query('BEGIN');
      await connA.client.query(
        `select public.log_manual_audit_event($1, 'fork_anchor', 'accounts', $2, 'ANCHOR', null, $3::jsonb, null)`,
        [forkBiz, crypto.randomUUID(), JSON.stringify({ test: label })]
      );

      // Conn B invokes the callable writer under test concurrently
      const bPromise = connB.client.query(writerSql, writerParams);
      const blockInfo = await waitUntilBlockedBy(c, connB.pid, connA.pid);

      // Commit Conn A so Conn B wakes up and chains onto Conn A's committed entry_hash
      await connA.client.query('COMMIT');
      await bPromise;

      const forks = (await c.query(
        `select prev_hash, count(*)::int n from public.audit_log where business_id=$1 and prev_hash is not null group by prev_hash having count(*) > 1`,
        [forkBiz]
      )).rows;
      const verified = (await owner(`select * from public.verify_audit_chain($1)`, [forkBiz])).rows;
      const nonCanonical = verified.filter((r) => !r.chain_valid || r.verification_status !== 'canonical_verified');
      check(`two-connection fork test [${label}] blocks on advisory lock and produces 0 chain forks`,
        blockInfo.wait_event_type === 'Lock' && forks.length === 0 && nonCanonical.length === 0,
        JSON.stringify({ wait: blockInfo, forks, nonCanonicalCount: nonCanonical.length }));
    } finally {
      await connA.client.end().catch(() => {});
      await connB.client.end().catch(() => {});
    }
  }

  await runTwoConnForkTest(
    'log_table_change (accounts INSERT)',
    `insert into public.accounts (business_id, code, name, account_type, normal_balance, currency, is_active, is_bank_account, is_group, is_system, opening_balance)
     values ($1, '9551', 'Fork Trigger Acct', 'expense', 'debit', 'MWK', true, false, false, false, 0)`,
    [forkBiz]
  );

  await runTwoConnForkTest(
    '_ledgr_audit_append (log_manual_audit_event)',
    `select public.log_manual_audit_event($1, 'fork_manual', 'accounts', $2, 'MAN', null, '{"ok":true}'::jsonb, null)`,
    [forkBiz, crypto.randomUUID()]
  );

  await runTwoConnForkTest(
    'log_employee_audit_event (via trg_aa_audit_lock_employees)',
    `insert into public.employees (business_id, employee_number, employment_type, first_name, last_name, currency, gross_salary, pay_frequency, payment_method, salary_account_id, start_date, tax_exempt)
     values ($1, 'EMP-FK-1', 'full_time', 'Ada', 'Lovelace', 'MWK', 100000, 'monthly', 'cash', $2, current_date, false)`,
    [forkBiz, fSal]
  );

  await runTwoConnForkTest(
    'void_invoice',
    `select public.void_invoice($1, 'fk-void-inv-1', 'entered_in_error', 'Fork test void invoice', current_date)`,
    [invForVoid]
  );

  await runTwoConnForkTest(
    'void_supplier_bill',
    `select public.void_supplier_bill($1, 'fk-void-bill-1', 'entered_in_error', 'Fork test void bill', current_date)`,
    [billForVoid]
  );

  await runTwoConnForkTest(
    'reverse_invoice_payment',
    `select public.reverse_invoice_payment($1, 'fk-rev-pay-1', 'entered_in_error', 'Fork test reverse payment', current_date)`,
    [invForRev]
  );

  await runTwoConnForkTest(
    'update_business_operating_models',
    `select public.update_business_operating_models($1, array['RETAIL','HEALTHCARE','SERVICE_SALES'])`,
    [forkBiz]
  );

  await runTwoConnForkTest(
    'log_healthcare_audit_event (patients INSERT)',
    `insert into public.patients (business_id, mrn, first_name, last_name) values ($1, 'PAT-FK-001', 'Grace', 'Hopper')`,
    [forkBiz]
  );

  await runTwoConnForkTest(
    'post_pos_sale_plan_gated',
    `select public.post_pos_sale_plan_gated($1::jsonb)`,
    [JSON.stringify(posBody)]
  );

  console.log(`\nCORE-005 AUDIT CHAIN ALIGNMENT COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('HARNESS', e.message);
  process.exit(2);
});
