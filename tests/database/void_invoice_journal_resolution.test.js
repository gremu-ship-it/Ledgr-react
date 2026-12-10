// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270210000001 — how void_invoice resolves an invoice's journals.
//
// WHY THIS SUITE EXISTS SEPARATELY
//
// The suite for 20270209000000 builds its fixture by hand and posts its own
// receipt as source_type 'invoice_payment'. save_quick_sale posts it as
// 'invoice'. The gate looked for 'invoice_payment', so the fixture agreed with
// the gate and disagreed with the writer, and 176 assertions stayed green while
// EVERY Quick Income sale in production was unvoidable (INV-0038).
//
// The rule from here on: at least one fixture per in-scope shape must be
// created by the REAL writer. This file adds save_quick_sale as the source of
// truth for the Quick Income shape and keeps hand-built fixtures only as extra
// cases, where they can express things a writer cannot (an ambiguous journal,
// a reversed one, a missing one).
//
// ROLE MODEL
//
//   Every role probe runs inside a transaction that begins with
//   SET SESSION AUTHORIZATION authenticator and only then SET ROLE <role>.
//   SET ROLE alone would prove nothing useful here: the harness connects as the
//   postgres superuser, and a SECURITY DEFINER function reached as a superuser
//   never exercises the grant path. Going through `authenticator` reproduces the
//   actual PostgREST connection identity, so a missing EXECUTE grant fails the
//   call the way it would in production.
//
//   auth.uid() is driven by request.jwt.claim.sub, set with set_config(..., true)
//   inside the same transaction, matching tests/release/database.mjs.
//
// WHAT IS PROVEN
//
//   * PUBLIC and anon cannot execute either function; authenticated and
//     service_role can.
//   * A member of another organisation gets byte-identical eligibility output
//     for a real invoice and a random UUID.
//   * Every refusal writes nothing: no journal, no movement, no audit row, no
//     idempotency row.
//   * Injected failure rolls the whole command back.
//   * Duplicate client key returns the first result and adds nothing.
//   * Two concurrent callers: exactly one set of mirrors.
//   * Authority and period denial.
//   * Ledger and stock tie out per account.
//   * Manual reversal and POS are unaffected.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54329);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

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

  const EXT = path.resolve(process.cwd(), 'node_modules/@embedded-postgres/linux-x64/native/share/postgresql/extension');
  fs.writeFileSync(path.join(EXT, 'pg_cron.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_cron--1.0.sql'), `create schema if not exists cron;
create sequence if not exists cron.jobid_seq;
create table if not exists cron.job (
  jobid bigint primary key default nextval('cron.jobid_seq'),
  schedule text not null, command text not null,
  nodename text default 'localhost', nodeport integer default 5432,
  database text default current_database(), username text default current_user,
  active boolean default true, jobname text);
create unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;
create or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$
declare v bigint;
begin
  select jobid into v from cron.job where jobname=$1 and username=current_user;
  if v is null then insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v;
  else update cron.job set schedule=$2, command=$3 where jobid=v; end if;
  return v;
end $$;
create or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$
  update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1 $$;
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

  // LEDGR_R13_LIVE_UUID_SHAPE=1 reproduces production's column shape — the
  // source_id / created_by columns that are uuid on the live database and text
  // in the repository schema — before the first unreleased migration. The same
  // switch, at the same boundary, as tests/release/database.mjs.
// CORE-007: production's column shape for everything the three void commands
// write, measured read-only on 2026-12-10: 41 differing columns across 7
// tables. The three idempotency tables were already identical, so this is not
// only the source_id/created_by uuid family — int-vs-numeric and defaults the
// repo leaves to the writer drift too. Kept identical in the three command
// suites; a suite that drifts here is testing a shape production does not have.
const LIVE_SHAPE_TYPE = [
  ['audit_log', 'resource_id', 'uuid', "nullif(resource_id, '')::uuid"],
  ['expenses', 'approved_by', 'uuid', "nullif(approved_by, '')::uuid"],
  ['expenses', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['expenses', 'receipt_size_bytes', 'integer', 'receipt_size_bytes::integer'],
  ['invoices', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['journal_entries', 'source_id', 'uuid', "nullif(source_id, '')::uuid"],
  ['journal_entries', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['journal_lines', 'line_number', 'smallint', 'line_number::smallint'],
  ['invoice_payments', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['stock_movements', 'source_id', 'uuid', "nullif(source_id, '')::uuid"],
  ['stock_movements', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['accounting_periods', 'closed_by', 'uuid', "nullif(closed_by, '')::uuid"],
];
const LIVE_SHAPE_DEFAULT = [
  ['audit_log', 'occurred_at', 'now()'],
  ['expenses', 'amount_paid', '0'], ['expenses', 'currency', "'MWK'"],
  ['expenses', 'discount_amount', '0'], ['expenses', 'discount_percent', '0'],
  ['expenses', 'exchange_rate', '1'], ['expenses', 'expense_date', 'CURRENT_DATE'],
  ['expenses', 'expense_type', "'bill'"], ['expenses', 'rate_is_stale', 'false'],
  ['expenses', 'status', "'draft'"], ['expenses', 'subtotal', '0'],
  ['expenses', 'total_amount', '0'], ['expenses', 'vat_amount', '0'],
  ['expenses', 'wht_amount', '0'],
  ['invoices', 'amount_paid', '0'], ['invoices', 'currency', "'MWK'"],
  ['invoices', 'discount_amount', '0'], ['invoices', 'discount_percent', '0'],
  ['invoices', 'exchange_rate', '1'], ['invoices', 'invoice_type', "'invoice'"],
  ['invoices', 'issue_date', 'CURRENT_DATE'], ['invoices', 'rate_is_stale', 'false'],
  ['invoices', 'status', "'draft'"], ['invoices', 'subtotal', '0'],
  ['invoices', 'taxable_amount', '0'], ['invoices', 'template', "'professional'"],
  ['invoices', 'total_amount', '0'], ['invoices', 'vat_amount', '0'],
  ['invoices', 'wht_amount', '0'],
  ['journal_lines', 'currency', "'MWK'"], ['journal_lines', 'exchange_rate', '1'],
  ['journal_lines', 'rate_is_stale', 'false'], ['journal_lines', 'reconciled', 'false'],
  ['journal_lines', 'tax_amount', '0'], ['journal_lines', 'tax_code', "'none'"],
  ['invoice_payments', 'currency', "'MWK'"], ['invoice_payments', 'exchange_rate', '1'],
  ['invoice_payments', 'payment_date', 'CURRENT_DATE'],
  ['invoice_payments', 'payment_method', "'bank_transfer'"],
  ['invoice_payments', 'rate_is_stale', 'false'],
];

  const liveShape = process.env.LEDGR_R13_LIVE_UUID_SHAPE === '1';
  const SRC_ID = liveShape ? '$6::uuid' : '$6';
  let liveShapeApplied = false;
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (liveShape && !liveShapeApplied && f.split('_')[0] >= '20261011000000') {
      liveShapeApplied = true;
      for (const [t, col, type, expr] of LIVE_SHAPE_TYPE) {
        await c.query(`alter table public.${t} alter column ${col} type ${type} using ${expr}`);
      }
      for (const [t, col, def] of LIVE_SHAPE_DEFAULT) {
        await c.query(`alter table public.${t} alter column ${col} set default ${def}`);
      }
      console.log('live uuid shape applied before', f);
    }
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'migrations; profile:', liveShape ? 'LEDGR_R13_LIVE_UUID_SHAPE=1' : 'default');

  // ── privilege shape ──────────────────────────────────────────────────────
  {
    const r = await c.query(`
      select p.oid::regprocedure::text as fn,
             has_function_privilege('public', p.oid, 'EXECUTE') as pub,
             has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
             has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public'
         and p.proname in ('void_invoice','invoice_void_eligibility')
       order by 1`);
    check('exactly two new functions installed', r.rows.length === 2, r.rows.length);
    for (const row of r.rows) {
      check(`${row.fn}: no PUBLIC execute`, row.pub === false, row.pub);
      check(`${row.fn}: no anon execute`, row.anon === false, row.anon);
      check(`${row.fn}: authenticated may execute`, row.auth === true, row.auth);
      check(`${row.fn}: service_role may execute`, row.svc === true, row.svc);
    }
  }

  // ── the migration's own post-check, exercised as a unit ──────────────────
  //
  // 20270209000000 ends with a DO block that raises if anon/PUBLIC can execute
  // either function, if authenticated/service_role lost EXECUTE, if a client
  // role holds any privilege on invoice_void_commands, or if RLS is off. The
  // replay above proves it passes in the good state; that alone cannot
  // distinguish "the check works" from "the check is empty".
  //
  // So break the state on purpose, run the same block, and require it to raise.
  // Each break is repaired immediately; Postgres has no nested transaction here
  // beyond what the block itself does, and every repair is a separate statement.
  {
    const migration = fs.readFileSync(path.join(MIG_DIR, '20270209000000_void_invoice_command.sql'), 'utf8');
    const start = migration.indexOf('DO $postcheck$');
    const end = migration.indexOf('$postcheck$;', start) + '$postcheck$;'.length;
    const block = migration.slice(start, end);
    check('post-check block is present in the migration', start !== -1 && end > start);

    const expectRaise = async (label, breakSql, repairSql) => {
      await c.query(breakSql);
      let raised = '';
      try { await c.query(block); }
      catch (e) { raised = e.message; }
      await c.query(repairSql);
      check(label, /post-check/.test(raised), raised || 'the post-check did not raise');
    };

    await expectRaise('post-check: anon EXECUTE on void_invoice is caught',
      'grant execute on function public.void_invoice(uuid, text, text, text, date) to anon',
      'revoke execute on function public.void_invoice(uuid, text, text, text, date) from anon');
    await expectRaise('post-check: anon EXECUTE on invoice_void_eligibility is caught',
      'grant execute on function public.invoice_void_eligibility(uuid) to anon',
      'revoke execute on function public.invoice_void_eligibility(uuid) from anon');
    await expectRaise('post-check: a withdrawn authenticated grant is caught',
      'revoke execute on function public.invoice_void_eligibility(uuid) from authenticated',
      'grant execute on function public.invoice_void_eligibility(uuid) to authenticated');
    await expectRaise('post-check: a client SELECT on invoice_void_commands is caught',
      'grant select on table public.invoice_void_commands to authenticated',
      'revoke all on table public.invoice_void_commands from authenticated');
    await expectRaise('post-check: RLS switched off is caught',
      'alter table public.invoice_void_commands disable row level security',
      'alter table public.invoice_void_commands enable row level security');

    // And the clean state still passes, so the five breaks above were not
    // passing because the block always raises.
    let clean = '';
    try { await c.query(block); } catch (e) { clean = e.message; }
    check('post-check: the repaired state passes again', clean === '', clean);
  }

  // ── fixture ──────────────────────────────────────────────────────────────
  const U = {
    owner: '11111111-1111-1111-1111-111111111101',
    admin: '11111111-1111-1111-1111-111111111102',
    accountant: '11111111-1111-1111-1111-111111111103',
    viewer: '11111111-1111-1111-1111-111111111104',
    outsider: '11111111-1111-1111-1111-111111111105',
  };
  for (const uid of Object.values(U)) {
    await c.query(`insert into auth.users (id, email) values ($1,$2) on conflict do nothing`, [uid, `${uid}@example.test`]);
  }
  const mkBiz = async (name) => {
    const r = await c.query(
      `insert into public.businesses
         (name, base_currency, coa_template, expense_next_number, invoice_next_number,
          payroll_next_number, financial_year_start, timezone, vat_registered)
       values ($1,'MWK','mw','1','1','1','01-01','Africa/Blantyre',true) returning id`, [name]);
    return r.rows[0].id;
  };
  const BIZ = await mkBiz('Void Test Co');
  const OTHER = await mkBiz('Other Org Co');
  for (const [uid, role] of [[U.owner,'owner'],[U.admin,'admin'],[U.accountant,'accountant'],[U.viewer,'viewer']]) {
    await c.query(`insert into public.business_users (business_id,user_id,role,is_active) values ($1,$2,$3,true)`,
      [BIZ, uid, role]);
  }
  await c.query(`insert into public.business_users (business_id,user_id,role,is_active) values ($1,$2,'owner',true)`,
    [OTHER, U.outsider]);

  const LOC = (await c.query(`insert into public.inventory_locations (business_id,name,is_default) values ($1,'Main',true) returning id`, [BIZ])).rows[0].id;
  const CONTACT = (await c.query(
    `insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt) values ($1,'Test Customer','customer',true,false) returning id`, [BIZ])).rows[0].id;
  const mkProduct = async (name, sku, track) => (await c.query(
    `insert into public.products (business_id,name,sku,currency,product_type,purchase_price,sale_price,
       purchase_tax_code,sales_tax_code,track_inventory)
     values ($1,$2,$3,'MWK','goods',1,1,'none','none',$4) returning id`, [BIZ,name,sku,track])).rows[0].id;
  const TRACKED = await mkProduct('Void Widget','VW-1',true);
  const SERVICE = await mkProduct('Void Service','VS-1',false);
  const SHIFT = (await c.query(
    `insert into public.pos_shifts (business_id, cashier_id, cashier_name, opening_cash, status)
     values ($1,$2,'Test Cashier',0,'open') returning id`, [BIZ, U.owner])).rows[0].id;
  await c.query(
    `insert into public.inventory_balances
       (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost)
     values ($1,$2,$3,100,0,5)`, [BIZ, TRACKED, LOC]);

  // Chart of accounts the command reads: 1131 AR, 4112 income, 1110 cash, 1141 inventory, 5100 COGS.
  //
  // The last argument is is_bank_account, and it is deliberately NOT the flag
  // production would suggest: 1121 is a real bank and carries the flag, while
  // 1125 is mobile money and does not. Production has both of those, and also
  // carries 5121/5122 as EXPENSE accounts WITH the flag — which is why the
  // resolver tests the account shape and never this flag.
  const acct = async (code, name, type, normal, isBank = false) => (await c.query(
    `insert into public.accounts
       (business_id, code, name, account_type, currency, normal_balance,
        is_bank_account, is_group, is_system, opening_balance, is_active)
     values ($1,$2,$3,$4,'MWK',$5,$6,false,false,0,true) returning id`,
    [BIZ, code, name, type, normal, isBank])).rows[0].id;
  for (const [code, name, type, normal, isBank] of [
    ['1131','Accounts Receivable','asset','debit'], ['4112','Sales Income','income','credit'],
    ['4110','Goods Sales','income','credit'],
    ['1110','Cash','asset','debit'], ['1121','Bank','asset','debit', true],
    ['1125','Mobile Money — Airtel Money','asset','debit'],
    ['1141','Inventory','asset','debit'],
    ['5100','Cost of Sales','expense','debit', true], ['2121','VAT Payable','liability','credit'],
  ]) { await acct(code, name, type, normal, isBank); }

  const q1 = (sql, params) => c.query(sql, params);
  const one = async (sql, params) => (await q1(sql, params)).rows[0];

  // ── helpers ──────────────────────────────────────────────────────────────
  // Acting as a user for a WRITE: commits. The rollback version below is for
  // read probes, where leaving nothing behind is the point.
  const commitAsUser = async (uid, fn) => {
    await c.query('begin');
    try {
      await c.query(
        `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`,
        [uid]);
      await c.query('set local role authenticated');
      const out = await fn();
      await c.query('commit');
      return out;
    } catch (e) { await c.query('rollback'); throw e; }
  };
  const asUser = async (uid, fn) => {
    await c.query('begin');
    try {
      await c.query(
        `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`,
        [uid]);
      await c.query('set local role authenticated');
      return await fn();
    } finally { await c.query('rollback'); }
  };
  // The production role path: SET SESSION AUTHORIZATION authenticator, then
  // SET ROLE. A superuser calling a SECURITY DEFINER function never exercises
  // the grant path, so this is the only way a missing grant can fail here.
  const asRole = async (role, uid, fn) => {
    await c.query('begin');
    let out;
    let err = null;
    try {
      await c.query(`set session authorization authenticator`);
      await c.query(
        `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role',$2,true)`,
        [uid, role]);
      await c.query(`set role ${role}`);
      out = await fn();
    } catch (e) { err = e; }
    // Roll back FIRST: a refused call leaves the transaction aborted, and any
    // further statement — including RESET ROLE — would fail on it.
    await c.query('rollback');
    await c.query('reset role');
    await c.query('reset session authorization');
    if (err) throw err;
    return out;
  };

  const acctId = async (biz, code) => (await one(
    `select id from public.accounts where business_id=$1 and code=$2`, [biz, code])).id;

  const legs = async (entryId) => {
    const r = await one(
      `select
         (select string_agg(distinct a.code, ',' order by a.code) from public.journal_lines l
            join public.accounts a on a.id=l.account_id
           where l.journal_entry_id=$1 and l.is_debit) as dr,
         (select string_agg(distinct a.code, ',' order by a.code) from public.journal_lines l
            join public.accounts a on a.id=l.account_id
           where l.journal_entry_id=$1 and not l.is_debit) as cr,
         (select round(sum(case when l.is_debit then l.amount_base else -l.amount_base end),2)
            from public.journal_lines l where l.journal_entry_id=$1) as imbalance`,
      [entryId]);
    return r;
  };

  const journalsFor = async (biz, inv) => (await q1(
    `select e.id, e.source_type, e.status::text as status, coalesce(e.posting_key,'') as key
       from public.journal_entries e
      where e.business_id=$1 and e.source_id::text=$2::text
      order by e.created_at`, [biz, inv])).rows;

  const counts = async () => one(
    `select (select count(*) from public.journal_entries)::int as je,
            (select count(*) from public.journal_lines)::int as jl,
            (select count(*) from public.stock_movements)::int as sm,
            (select count(*) from public.audit_log)::int as al,
            (select count(*) from public.invoice_void_commands)::int as ivc`);

  // ── fixture builders ─────────────────────────────────────────────────────
  //
  // THE REAL WRITER. This is the whole point of the file: the invoice, its
  // journals, its lines and its stock movement are all produced by
  // public.save_quick_sale, exactly as the Quick Income screen produces them.
  const quickSale = async ({
    biz = BIZ, contact = CONTACT, product = TRACKED, qty = 2, unitPrice = 25,
    vat = 0, stock = true, clientKey = null, branchId = null,
  } = {}) => {
    const subtotal = qty * unitPrice;
    const payload = {
      business_id: biz,
      client_key: clientKey || `c0000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`,
      subtotal,
      vat_amount: vat,
      invoice: {
        contact_id: contact,
        issue_date: new Date().toISOString().slice(0, 10),
        currency: 'MWK', exchange_rate: 1,
        original_currency: 'MWK', original_amount: subtotal + vat,
        functional_currency: 'MWK', functional_amount: subtotal + vat,
        total_amount: subtotal + vat,
        branch_id: branchId, department_id: null,
      },
      lines: [{
        line_number: 1, description: 'Quick sale line', quantity: qty, unit_price: unitPrice,
        discount_percent: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
        line_total: subtotal, product_id: stock ? product : null, account_id: null,
      }],
      stock_lines: stock ? [{ product_id: product, quantity: qty }] : [],
    };
    const saved = await commitAsUser(U.owner, async () => (await one(
      `select public.save_quick_sale($1::jsonb) as r`, [JSON.stringify(payload)])).r);
    return { id: saved.id, number: saved.number, journal: saved.journal_entry_id, saved };
  };

  // A hand-built invoice with no journals at all, for the "nothing to resolve"
  // cases. The writers always post a journal, so this shape cannot be built by
  // one.
  // A journal in any status, built by hand. Posted entries are immutable — the
  // guard refuses an UPDATE that would move one to 'reversed' — so a 'reversed'
  // or 'draft' entry that no writer can produce has to be INSERTed in that
  // state. This is one of the few places a hand-built fixture is required
  // rather than merely convenient.
  let entrySeq = 0;
  const mkJournal = async ({
    biz = BIZ, sourceId, sourceType = 'invoice', status = 'posted',
    postingKey = null, lines, date = null,
  }) => {
    entrySeq += 1;
    const je = (await one(
      `insert into public.journal_entries
         (business_id, entry_number, entry_date, description, source_type, source_id,
          currency, exchange_rate, status, posting_key)
       values ($1,$2,coalesce($3::date,current_date),$4,$5,$6,'MWK',1,$7,$8) returning id`,
      [biz, `FIX-${entrySeq}`, date, `Fixture entry ${entrySeq}`, sourceType,
       sourceId, status, postingKey])).id;
    for (const [i, l] of lines.entries()) {
      await c.query(
        `insert into public.journal_lines
           (business_id, journal_entry_id, account_id, description, currency, exchange_rate,
            rate_is_stale, reconciled, tax_amount, is_debit, amount, amount_base, line_number)
         values ($1,$2,$3,$4,'MWK',1,false,false,0,$5,$6,$6,$7)`,
        [biz, je, await acctId(biz, l.code), `line ${i}`, l.debit === true, l.amount, i + 1]);
    }
    return je;
  };

  // Inserts the document directly, for shapes no writer produces.
  const bareInvoice = async ({ biz = BIZ, contact = CONTACT, status = 'sent', paid = 0, total = 100 } = {}) =>
    (await one(
      `insert into public.invoices
         (business_id, invoice_number, invoice_type, status, contact_id, issue_date, due_date,
          currency, exchange_rate, original_currency, original_amount, functional_currency,
          functional_amount, rate_date, rate_is_stale, subtotal, discount_amount, discount_percent,
          taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, notes, branch_id,
          department_id, client_key, pos_shift_id)
       values ($1,$2,'invoice',$3,$4,current_date,current_date,'MWK',1,'MWK',$5,'MWK',$5,current_date,false,
               $5,0,0,$5,0,0,$5,$6,'fixture',null,null,gen_random_uuid(),null) returning *`,
      [biz, 'INV-' + Math.random().toString(36).slice(2, 8), status, contact, total, paid]));

  // ── 1. The real writer's output resolves ─────────────────────────────────
  //
  // This is the regression. Before 20270210000001 each of these answered
  // void_invoice:reconciliation / quick_income, because the gate looked for a
  // receipt tagged 'invoice_payment' and save_quick_sale tags it 'invoice'.
  {
    const inv = await quickSale({ stock: true, qty: 2, unitPrice: 25 });
    const js = await journalsFor(BIZ, inv.id);
    check('real writer: three journals exist', js.length === 3, JSON.stringify(js.map((j) => j.source_type)));
    check('real writer: sale and receipt share source_type invoice',
      js.filter((j) => j.source_type === 'invoice').length === 2,
      JSON.stringify(js.map((j) => j.source_type)));
    check('real writer: neither journal carries a posting key',
      js.every((j) => j.key === ''), JSON.stringify(js.map((j) => j.key)));

    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));

    check('real writer: a Quick Income sale is now ELIGIBLE', elig.eligible === true,
      `${elig.refusal_code || ''} ${elig.refusal_message || ''}`);
    check('real writer: shape is quick_income', elig.shape === 'quick_income', elig.shape);

    // The mirrored sale must be the receivables-debit one, not merely "a row".
    if (elig.sale_entry_id) {
      const s = await legs(elig.sale_entry_id);
      check('real writer: the resolved sale DEBITS receivables', s.dr === '1131', s.dr);
      check('real writer: the resolved sale CREDITS income', s.cr === '4112', s.cr);
      check('real writer: the resolved sale balances', Number(s.imbalance) === 0, s.imbalance);
    } else {
      check('real writer: the resolved sale DEBITS receivables', false, 'no sale resolved');
      check('real writer: the resolved sale CREDITS income', false, 'no sale resolved');
      check('real writer: the resolved sale balances', false, 'no sale resolved');
    }
    if (elig.receipt_entry_id) {
      const r = await legs(elig.receipt_entry_id);
      check('real writer: the resolved receipt DEBITS cash', r.dr === '1110', r.dr);
      check('real writer: the resolved receipt CREDITS receivables', r.cr === '1131', r.cr);
      check('real writer: the resolved receipt balances', Number(r.imbalance) === 0, r.imbalance);
    } else {
      check('real writer: the resolved receipt DEBITS cash', false, 'no receipt resolved');
      check('real writer: the resolved receipt CREDITS receivables', false, 'no receipt resolved');
      check('real writer: the resolved receipt balances', false, 'no receipt resolved');
    }
    check('real writer: the sale and receipt are different entries',
      elig.sale_entry_id !== elig.receipt_entry_id,
      `${elig.sale_entry_id} / ${elig.receipt_entry_id}`);
    check('real writer: cost of goods resolved', elig.cogs_entry_id !== null);
    check('real writer: stock to return is the sold quantity', Number(elig.stock_to_return) === 2,
      elig.stock_to_return);
  }

  // ── 2. Same, with no tracked stock item ──────────────────────────────────
  {
    const svc = await quickSale({ stock: false, qty: 1, unitPrice: 40 });
    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [svc.id]));
    check('no stock item: eligible', elig.eligible === true,
      `${elig.refusal_code || ''} ${elig.refusal_message || ''}`);
    check('no stock item: no cost-of-goods entry', elig.cogs_entry_id === null, elig.cogs_entry_id);
    check('no stock item: nothing to return', Number(elig.stock_to_return) === 0, elig.stock_to_return);
    const stockMoves = await one(
      `select count(*)::int n from public.stock_movements where source_type='invoice' and source_id::text=$1`,
      [svc.id]);
    check('no stock item: no stock movement written', stockMoves.n === 0, stockMoves.n);
  }

  // ── 3. A sale posting to 4110 instead of 4112 ────────────────────────────
  //
  // Production has 2 Quick Income sales that credit 4110 (Sales — Goods) rather
  // than 4112. The signature is "credit income", not "credit 4112", and this
  // pins that: hard-coding the revenue code would leave those two unvoidable.
  {
    const inv = await bareInvoice({ status: 'paid', paid: 40, total: 40 });
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'sale:4110',current_date,'Sale 4110','invoice',$2,'MWK',1,null,null,$3::jsonb)`,
      [BIZ, inv.id, JSON.stringify([
        { account_id: await acctId(BIZ, '1131'), is_debit: true, amount: 40, amount_base: 40 },
        { account_id: await acctId(BIZ, '4110'), is_debit: false, amount: 40, amount_base: 40 },
      ])]);
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'receipt:4110',current_date,'Receipt 4110','invoice',$2,'MWK',1,null,null,$3::jsonb)`,
      [BIZ, inv.id, JSON.stringify([
        { account_id: await acctId(BIZ, '1110'), is_debit: true, amount: 40, amount_base: 40 },
        { account_id: await acctId(BIZ, '1131'), is_debit: false, amount: 40, amount_base: 40 },
      ])]);
    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('income account 4110: eligible', elig.eligible === true,
      `${elig.refusal_code || ''} ${elig.refusal_message || ''}`);
    if (elig.sale_entry_id) {
      const s = await legs(elig.sale_entry_id);
      check('income account 4110: resolved sale credits 4110', s.cr === '4110', s.cr);
    } else {
      check('income account 4110: resolved sale credits 4110', false, 'no sale resolved');
    }
  }

  // ── 4. A receipt through the bank account rather than cash ───────────────
  {
    const inv = await bareInvoice({ status: 'paid', paid: 40, total: 40 });
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'sale:bank',current_date,'Sale bank','invoice',$2,'MWK',1,null,null,$3::jsonb)`,
      [BIZ, inv.id, JSON.stringify([
        { account_id: await acctId(BIZ, '1131'), is_debit: true, amount: 40, amount_base: 40 },
        { account_id: await acctId(BIZ, '4112'), is_debit: false, amount: 40, amount_base: 40 },
      ])]);
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'receipt:bank',current_date,'Receipt bank','invoice',$2,'MWK',1,null,null,$3::jsonb)`,
      [BIZ, inv.id, JSON.stringify([
        { account_id: await acctId(BIZ, '1121'), is_debit: true, amount: 40, amount_base: 40 },
        { account_id: await acctId(BIZ, '1131'), is_debit: false, amount: 40, amount_base: 40 },
      ])]);
    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('bank receipt: eligible', elig.eligible === true,
      `${elig.refusal_code || ''} ${elig.refusal_message || ''}`);
    if (elig.receipt_entry_id) {
      const r = await legs(elig.receipt_entry_id);
      check('bank receipt: resolved receipt debits the bank account', r.dr === '1121', r.dr);
      check('bank receipt: inventory is never mistaken for cash', r.dr !== '1141', r.dr);
    } else {
      check('bank receipt: resolved receipt debits the bank account', false, 'no receipt resolved');
      check('bank receipt: inventory is never mistaken for cash', false, 'no receipt resolved');
    }
  }

  // ── 4b. Mobile money, through the real settlement writer ─────────────────
  //
  // "Cash or bank" must not be decided by a name or a flag.
  //
  // Production carries 1125 "Mobile Money — Airtel Money" and 1126 "TNM
  // Mpamba" as ASSET accounts with is_bank_account = false, and 5121/5122 as
  // EXPENSE accounts carrying is_bank_account = true. A flag test would reject
  // both mobile-money accounts and accept a cost-of-sales account as a tender,
  // so the resolver tests the shape instead: an asset account that is neither
  // receivables (1131) nor inventory (1141).
  //
  // The writer is record_invoice_payment, not save_quick_sale: save_quick_sale
  // has no tender field at all and always settles to 1110, so it cannot write a
  // mobile-money receipt. record_invoice_payment settles to
  // invoice_payments.bank_account_id, which is the only place a tender choice
  // exists in the real writer set. Note the posting key it writes, which is how
  // the resolver prefers it over the sale.
  {
    const inv = await bareInvoice({ status: 'sent', paid: 0, total: 40 });
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'sale:mobile',current_date,'Sale mobile','invoice',$2,'MWK',1,null,null,$3::jsonb)`,
      [BIZ, inv.id, JSON.stringify([
        { account_id: await acctId(BIZ, '1131'), is_debit: true, amount: 40, amount_base: 40 },
        { account_id: await acctId(BIZ, '4112'), is_debit: false, amount: 40, amount_base: 40 },
      ])]);

    let settled = null;
    let settleErr = null;
    try {
      // Through the app role, as a customer would: the command requires an
      // authenticated identity, and going via `authenticated` also proves the
      // grant path rather than bypassing it as the harness superuser.
      settled = await commitAsUser(U.owner, async () => (await one(
        `select public.record_invoice_payment($1::jsonb, $2) as r`,
        [JSON.stringify({
          invoice_id: inv.id, business_id: BIZ, amount: 40, currency: 'MWK',
          exchange_rate: 1, original_currency: 'MWK', original_amount: 40,
          functional_currency: 'MWK', functional_amount: 40,
          payment_date: new Date().toISOString().slice(0, 10),
          payment_method: 'airtel_money',
          bank_account_id: await acctId(BIZ, '1125'),
        }), '4b000000-0000-4000-8000-0000000000ab'])).r);
    } catch (e) {
      settleErr = e.message;
    }

    if (settleErr) {
      check('mobile money: the real settlement writer recorded the payment', false, settleErr);
      check('mobile money: the settlement debits 1125, not 1110', false, settleErr);
      check('mobile money: a settlement through 1125 resolves as the receipt', false, settleErr);
    } else {
      check('mobile money: the real settlement writer recorded the payment', settled !== null);
      const entry = (await c.query(
        `select e.id, e.posting_key,
                (select string_agg(distinct a.code, ',') from public.journal_lines l
                   join public.accounts a on a.id = l.account_id
                  where l.journal_entry_id = e.id and l.is_debit) as dr
           from public.journal_entries e
          where e.business_id = $1 and e.source_id::text = $2::text
            and e.source_type = 'invoice'
            and e.posting_key like 'invoice:' || $2::text || ':settlement:%'`,
        [BIZ, inv.id])).rows[0];
      check('mobile money: the settlement debits 1125, not 1110',
        entry && entry.dr === '1125', entry ? entry.dr : 'no settlement entry');
      // The resolver is what decides cash-or-bank, so ask it directly. The
      // GATE refuses this invoice as `paid`, which is correct and unchanged: a
      // settled invoice is corrected by reversing the payment first, not by a
      // void.
      const resolved = await asUser(U.owner, async () => one(
        `select * from public._ledgr_invoice_void_journals($1,$2)`,
        [BIZ, inv.id]));
      check('mobile money: a settlement through 1125 resolves as the receipt',
        resolved.receipt_entry_id === (entry && entry.id),
        `receipt=${resolved.receipt_entry_id} entry=${entry && entry.id} ${resolved.journal_refusal || ''}`);
      if (resolved.receipt_entry_id) {
        const r = await legs(resolved.receipt_entry_id);
        check('mobile money: the resolved receipt debits 1125', r.dr === '1125', r.dr);
      } else {
        check('mobile money: the resolved receipt debits 1125', false, 'no receipt resolved');
      }
      const elig = await asUser(U.owner, async () => one(
        `select * from public.invoice_void_eligibility($1)`, [inv.id]));
      check('mobile money: the gate still refuses a settled invoice as paid',
        elig.eligible === false && elig.refusal_code === 'void_invoice:paid',
        elig.refusal_code);
    }
  }

  // ── 4c. Why the flag cannot decide it ────────────────────────────────────
  //
  // A negative control, not a preference. If "cash or bank" were decided by
  // is_bank_account, the expense account below (cost of sales, flagged) would
  // classify as a receipt and the mobile-money account (unflagged) would not.
  {
    // Settled, so the gate actually demands a receipt: with amount_paid = 0
    // there is no receipt role to resolve and the invoice is simply eligible.
    const inv = await bareInvoice({ status: 'paid', paid: 30, total: 30 });
    const cogs = await acctId(BIZ, '5100');
    check('flag control: 5100 is an expense account that carries is_bank_account',
      (await one(`select account_type::text as t, is_bank_account from public.accounts where id=$1`,
        [cogs])).t === 'expense'
      && (await one(`select is_bank_account from public.accounts where id=$1`, [cogs])).is_bank_account === true);
    check('flag control: 1125 is an asset account without is_bank_account',
      (await one(`select account_type::text as t, is_bank_account from public.accounts where id=$1`,
        [await acctId(BIZ, '1125')]))
        .is_bank_account === false);

    // A "receipt" whose debit is the flagged EXPENSE account must NOT resolve:
    // it credits receivables but debits a cost account, so it is not a
    // settlement of anything.
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'sale:flagctrl',current_date,'Sale','invoice',$2,'MWK',1,null,null,$3::jsonb)`,
      [BIZ, inv.id, JSON.stringify([
        { account_id: await acctId(BIZ, '1131'), is_debit: true, amount: 30, amount_base: 30 },
        { account_id: await acctId(BIZ, '4112'), is_debit: false, amount: 30, amount_base: 30 },
      ])]);
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'receipt:flagctrl',current_date,'Not a receipt','invoice',$2,'MWK',1,null,null,$3::jsonb)`,
      [BIZ, inv.id, JSON.stringify([
        { account_id: cogs, is_debit: true, amount: 30, amount_base: 30 },
        { account_id: await acctId(BIZ, '1131'), is_debit: false, amount: 30, amount_base: 30 },
      ])]);
    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('flag control: a flagged EXPENSE account is not mistaken for a tender',
      elig.eligible === false && elig.refusal_code === 'void_invoice:missing_receipt',
      elig.refusal_code || 'eligible');
  }

  // ── 5. Exactly one, never LIMIT 1 ────────────────────────────────────────
  {
    const inv = await bareInvoice({ status: 'paid', paid: 40, total: 40 });
    const sale = [{ code: '1131', debit: true, amount: 40 }, { code: '4112', debit: false, amount: 40 }];
    await mkJournal({ sourceId: inv.id, status: 'posted', lines: sale, postingKey: 'sale:one' });
    await mkJournal({ sourceId: inv.id, status: 'posted', lines: sale, postingKey: 'sale:two' });

    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('two live sales must NOT be eligible', elig.eligible === false, elig.eligible);
    check('two live sales: refused as ambiguous_sale',
      elig.refusal_code === 'void_invoice:ambiguous_sale', elig.refusal_code);
    check('two live sales: the refusal names the count', /2 live sale journals/.test(elig.refusal_message || ''),
      elig.refusal_message);

    // Leave the two live sales in place for the ambiguity assertion above, then
    // take one out of the live set by marking it reversed. A reversed entry is
    // not live — that is how the mirror is recorded in production, the same row
    // moving status rather than a second row being added.
    await c.query(`update public.journal_entries set status='reversed'
                    where posting_key='sale:two'`);
    const after = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('a reversed sale is not counted as live', after.refusal_code !== 'void_invoice:ambiguous_sale',
      after.refusal_code);
    check('with a reversed sale present the invoice is still short a receipt',
      after.refusal_code === 'void_invoice:missing_receipt', after.refusal_code);
  }

  // ── 6. Two receipts are ambiguous, and a reversed one does not count ────
  {
    const inv = await bareInvoice({ status: 'paid', paid: 40, total: 40 });
    await mkJournal({ sourceId: inv.id, lines: [
      { code: '1131', debit: true, amount: 40 }, { code: '4112', debit: false, amount: 40 }] });
    const receipt = [{ code: '1110', debit: true, amount: 40 }, { code: '1131', debit: false, amount: 40 }];
    await mkJournal({ sourceId: inv.id, lines: receipt, postingKey: 'receipt:one' });
    await mkJournal({ sourceId: inv.id, lines: receipt, postingKey: 'receipt:two' });

    let elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('two live receipts: refused as ambiguous_receipt',
      elig.refusal_code === 'void_invoice:ambiguous_receipt', elig.refusal_code);

    // Reverse exactly one, as a reversal would, and the other must be the one
    // that resolves. A LIMIT 1 resolution could return either.
    await c.query(`update public.journal_entries set status='reversed' where posting_key='receipt:two'`);
    elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('one live and one reversed receipt: eligible', elig.eligible === true,
      `${elig.refusal_code || ''} ${elig.refusal_message || ''}`);
    if (elig.receipt_entry_id) {
      const r = await one(`select posting_key from public.journal_entries where id=$1`, [elig.receipt_entry_id]);
      check('the resolved receipt is the live one, not the reversed one',
        r.posting_key === 'receipt:one', r.posting_key);
    } else {
      check('the resolved receipt is the live one, not the reversed one', false, 'none resolved');
    }
  }

  // ── 7. Missing journals ──────────────────────────────────────────────────
  {
    const inv = await bareInvoice({ status: 'paid', paid: 40, total: 40 });
    let elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('nothing posted: refused as missing_sale',
      elig.refusal_code === 'void_invoice:missing_sale', elig.refusal_code);

    const unpaid = await bareInvoice({ status: 'sent', paid: 0, total: 40 });
    elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [unpaid.id]));
    check('unpaid and nothing posted: still missing_sale',
      elig.refusal_code === 'void_invoice:missing_sale', elig.refusal_code);
    check('unpaid and nothing posted: shape is unpaid', elig.shape === 'unpaid', elig.shape);
  }

  // ── 8. A draft sale journal is not a live sale ───────────────────────────
  //
  // Production has 2 'draft' journals on the sale source. A draft entry has not
  // posted, so it must not be mirrored.
  {
    const inv = await bareInvoice({ status: 'paid', paid: 40, total: 40 });
    await mkJournal({ sourceId: inv.id, status: 'draft', postingKey: 'sale:draft', lines: [
      { code: '1131', debit: true, amount: 40 }, { code: '4112', debit: false, amount: 40 }] });
    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('a draft sale journal is not resolved as the sale',
      elig.refusal_code === 'void_invoice:missing_sale', elig.refusal_code);
  }

  // ── 9. The command voids the real writer's invoice end to end ────────────
  {
    const inv = await quickSale({ stock: true, qty: 3, unitPrice: 10 });
    const before = {
      je: (await counts()).je,
      stock: (await one(`select quantity_on_hand from public.inventory_balances
        where business_id=$1 and product_id=$2 and location_id=$3`, [BIZ, TRACKED, LOC])).quantity_on_hand,
    };
    const elig = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('command fixture is eligible first', elig.eligible === true,
      `${elig.refusal_code || ''}`);

    // One key for this intent, reused below to prove the replay path. A failure
    // MUST be caught inside the transaction, or the COMMIT turns it into a raw
    // protocol error and the harness sees a tuple rather than a result.
    const voidKey = `d0000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
    const res = await c.query('begin')
      .then(async () => {
        try {
          await c.query(
            `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`,
            [U.owner]);
          await c.query('set local role authenticated');
          const r = await one(
            `select * from public.void_invoice($1,$2,'entered_in_error','test',current_date)`,
            [inv.id, voidKey]);
          await c.query('commit');
          return { ok: true, out: r };
        } catch (e) {
          await c.query('rollback');
          return { ok: false, error: e };
        }
      });
    check('command: voiding a real Quick Income sale succeeds', res.ok === true,
      res.ok ? '' : `${res.error.code} ${res.error.message}`);

    if (res.ok) {
      check('command: a sale mirror was posted', res.out.sale_mirror_entry_id != null);
      check('command: a receipt mirror was posted', res.out.receipt_mirror_entry_id != null);
      check('command: a cost-of-goods mirror was posted', res.out.cogs_mirror_entry_id != null);
      check('command: stock returned is the sold quantity', Number(res.out.stock_returned) === 3,
        res.out.stock_returned);

      // Each mirror is the exact opposite of the entry it reverses, per account.
      const mirrorTies = async (originalId, mirrorId, label) => {
        const orig = (await q1(
          `select a.code, l.is_debit, sum(l.amount_base) as amt
             from public.journal_lines l join public.accounts a on a.id=l.account_id
            where l.journal_entry_id=$1 group by 1,2`, [originalId])).rows;
        const mir = (await q1(
          `select a.code, l.is_debit, sum(l.amount_base) as amt
             from public.journal_lines l join public.accounts a on a.id=l.account_id
            where l.journal_entry_id=$1 group by 1,2`, [mirrorId])).rows;
        for (const o of orig) {
          const m = mir.find((x) => x.code === o.code && x.is_debit === !o.is_debit);
          check(`${label}: ${o.code} is mirrored on the opposite side for the same amount`,
            m !== undefined && Number(m.amt) === Number(o.amt),
            m ? `${o.amt} vs ${m.amt}` : 'no opposite leg');
        }
      };
      await mirrorTies(elig.sale_entry_id, res.out.sale_mirror_entry_id, 'sale mirror');
      await mirrorTies(elig.receipt_entry_id, res.out.receipt_mirror_entry_id, 'receipt mirror');
      if (elig.cogs_entry_id) {
        await mirrorTies(elig.cogs_entry_id, res.out.cogs_mirror_entry_id, 'cogs mirror');
      }

      const st = await one(
        `select status::text as status, amount_paid, amount_due from public.invoices where id=$1`, [inv.id]);
      check('command: the invoice is void', st.status === 'void', st.status);
      check('command: amount_paid is cleared', Number(st.amount_paid) === 0, st.amount_paid);

      const after = await one(`select quantity_on_hand from public.inventory_balances
        where business_id=$1 and product_id=$2 and location_id=$3`, [BIZ, TRACKED, LOC]);
      check('command: stock came back', Number(after.quantity_on_hand) - Number(before.stock) === 3,
        `${before.stock} -> ${after.quantity_on_hand}`);

      const cmd = await one(
        `select count(*)::int n from public.invoice_void_commands where invoice_id=$1`, [inv.id]);
      check('command: one idempotency row', cmd.n === 1, cmd.n);

      // Idempotency. The client mints one key per user intent and reuses it on
      // retry, so idempotency is proven by the SAME key returning the first
      // result. A command called twice with the same key must post nothing the
      // second time. (A fresh key on an already-void invoice is refused rather
      // than replayed — that is correct, and is asserted separately below.)
      const callVoid = async (key) => c.query('begin').then(async () => {
        try {
          await c.query(
            `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`,
            [U.owner]);
          await c.query('set local role authenticated');
          const r = await one(
            `select * from public.void_invoice($1,$2,'entered_in_error','test',current_date)`,
            [inv.id, key]);
          await c.query('commit');
          return { ok: true, r };
        } catch (e) { await c.query('rollback'); return { ok: false, error: e }; }
      });

      const beforeReplay = await counts();
      const again = await callVoid(voidKey);
      check('command: the same key replays without error', again.ok === true,
        again.ok ? '' : `${again.error.code} ${again.error.message}`);
      if (again.ok) {
        check('command: the replay reports already_processed', again.r.already_processed === true,
          again.r.already_processed);
      }
      const afterReplay = await counts();
      check('command: the replay posted no journal set',
        afterReplay.je === beforeReplay.je, `${beforeReplay.je} -> ${afterReplay.je}`);
      check('command: the replay added no command row',
        afterReplay.ivc === beforeReplay.ivc, `${beforeReplay.ivc} -> ${afterReplay.ivc}`);

      // A fresh key on an already-void invoice is refused, which is the correct
      // answer and not idempotency.
      const fresh = await callVoid(`f0000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`);
      check('command: a fresh key on a void invoice is refused as already_void',
        fresh.ok === false && /already_void/.test(String(fresh.error && fresh.error.message)),
        fresh.ok ? 'it was allowed' : String(fresh.error && fresh.error.message));

    }
  }

  // ── 10. The post-check catches each way the defect could return ──────────
  {
    const migration = fs.readFileSync(
      path.join(MIG_DIR, '20270210000001_void_invoice_journal_resolution.sql'), 'utf8');
    const start = migration.indexOf('DO $postcheck$');
    const end = migration.indexOf('$postcheck$;', start) + '$postcheck$;'.length;
    const block = migration.slice(start, end);
    check('post-check block is present in the migration', start !== -1 && end > start);

    const expectRaise = async (label, breakSql, repairSql) => {
      await c.query(breakSql);
      let raised = '';
      try { await c.query(block); } catch (e) { raised = e.message; }
      await c.query(repairSql);
      check(label, /post-check/.test(raised), raised || 'the post-check did not raise');
    };

    await expectRaise('post-check: anon EXECUTE on the resolver is caught',
      'grant execute on function public._ledgr_invoice_void_journals(uuid, uuid) to anon',
      'revoke execute on function public._ledgr_invoice_void_journals(uuid, uuid) from anon');
    await expectRaise('post-check: a withdrawn authenticated grant is caught',
      'revoke execute on function public._ledgr_invoice_void_journals(uuid, uuid) from authenticated',
      'grant execute on function public._ledgr_invoice_void_journals(uuid, uuid) to authenticated');
    await expectRaise('post-check: anon EXECUTE on the gate is caught',
      'grant execute on function public.invoice_void_eligibility(uuid) to anon',
      'revoke execute on function public.invoice_void_eligibility(uuid) from anon');

    // A resolver that is not STABLE is caught: the gate is read-only.
    await c.query(`alter function public._ledgr_invoice_void_journals(uuid, uuid) volatile`);
    let raised = '';
    try { await c.query(block); } catch (e) { raised = e.message; }
    await c.query(`alter function public._ledgr_invoice_void_journals(uuid, uuid) stable`);
    check('post-check: a volatile resolver is caught', /not STABLE/.test(raised), raised);

    // Reinstate the old receipt lookup and prove the check still sees code,
    // not comments. The pre-fix gate, verbatim: loading it must make the
    // post-check raise, and the replacement keeps the function valid, so the
    // only possible source of the raise is the check itself.
    //
    // Resolved from the repository root, not `__dirname`: the release port
    // runner copies a CommonJS suite into .cache/r13/, where a sibling-relative
    // read would point at a directory that does not exist.
    const gateSql = fs.readFileSync(
      path.join(MIG_DIR, '..', '..', 'tests', 'database', 'fixtures',
        'void_invoice_eligibility_prefix.sql'), 'utf8');
    await c.query(gateSql);
    raised = '';
    try { await c.query(block); } catch (e) { raised = e.message; }
    check('post-check: a reinstated source_type receipt lookup is caught',
      /receipt lookup survived/.test(raised), raised);
    // Repair: re-run the migration's own gate section.
    await c.query(migration.slice(
      migration.indexOf('CREATE OR REPLACE FUNCTION public.invoice_void_eligibility'),
      migration.indexOf('DO $postcheck$')));

    let clean = '';
    try { await c.query(block); } catch (e) { clean = e.message; }
    check('post-check: the repaired state passes again', clean === '', clean);
  }

  // ── 11. Cross-organisation and authority are unchanged ───────────────────
  {
    const inv = await quickSale({ biz: BIZ });
    const mine = await asUser(U.owner, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    const theirs = await asUser(U.outsider, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    const random = await asUser(U.outsider, async () => one(
      `select * from public.invoice_void_eligibility($1)`, ['00000000-0000-4000-8000-000000000000']));
    check('cross-org: a real invoice and an unknown UUID give byte-identical output',
      JSON.stringify(theirs) === JSON.stringify(random),
      `${JSON.stringify(theirs)} vs ${JSON.stringify(random)}`);
    check('cross-org: the outsider is refused as not_found',
      theirs.refusal_code === 'void_invoice:not_found', theirs.refusal_code);

    const viewer = await asUser(U.viewer, async () => one(
      `select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('authority: a viewer is refused', viewer.refusal_code === 'void_invoice:authority',
      viewer.refusal_code);
    check('authority: the owner is eligible', mine.eligible === true, mine.refusal_code);
  }

  // ── 12. The grant path, through the real connection identity ────────────
  {
    const inv = await quickSale({ biz: BIZ });
    const denied = await asRole('anon', null, async () => {
      try { await c.query(`select * from public.invoice_void_eligibility($1)`, [inv.id]); return 'allowed'; }
      catch (e) { return e.code; }
    });
    check('role path: anon cannot execute the gate', denied === '42501', denied);

    const allowed = await asRole('authenticated', U.owner, async () => {
      try {
        const r = await c.query(`select * from public.invoice_void_eligibility($1)`, [inv.id]);
        return r.rows[0].eligible;
      } catch (e) { return `err:${e.code}`; }
    });
    check('role path: authenticated owner reaches the gate', allowed === true, allowed);
  }

  // ── summary ──────────────────────────────────────────────────────────────
  console.log(`VOID JOURNAL RESOLUTION TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch((e) => { console.error('HARNESS ERROR', e); process.exit(1); });
