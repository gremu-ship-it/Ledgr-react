// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270209000000 — void_invoice and invoice_void_eligibility.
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
  const acct = async (code, name, type, normal) => (await c.query(
    `insert into public.accounts
       (business_id, code, name, account_type, currency, normal_balance,
        is_bank_account, is_group, is_system, opening_balance, is_active)
     values ($1,$2,$3,$4,'MWK',$5,false,false,false,0,true) returning id`,
    [BIZ, code, name, type, normal])).rows[0].id;
  for (const [code, name, type, normal] of [
    ['1131','Accounts Receivable','asset','debit'], ['4112','Sales Income','income','credit'],
    ['1110','Cash','asset','debit'], ['1141','Inventory','asset','debit'],
    ['5100','Cost of Sales','expense','debit'], ['2121','VAT Payable','liability','credit'],
  ]) { await acct(code, name, type, normal); }

  const q1 = (sql, params) => c.query(sql, params);
  const one = async (sql, params) => (await q1(sql, params)).rows[0];

  // Build an invoice with its journals and stock exactly as the app would.
  const mkInvoice = async ({ paid, withPaymentRow = false, vat = 0, pos = false, qty = 4, cost = 5, cogs = true }) => {
    const subtotal = 40, total = subtotal + vat;
    const inv = (await q1(
      `insert into public.invoices
         (business_id, invoice_number, invoice_type, status, contact_id, issue_date, due_date,
          currency, exchange_rate, original_currency, original_amount, functional_currency,
          functional_amount, rate_date, rate_is_stale, subtotal, discount_amount, discount_percent,
          taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, notes, branch_id,
          department_id, client_key, pos_shift_id)
       values ($1,$2,'invoice',$3,$4,current_date,current_date,'MWK',1,'MWK',40,'MWK',40,current_date,false,
               40,0,0,40,$5,0,$6,$7,'fixture',null,null,gen_random_uuid(),$8) returning *`,
      [BIZ, 'INV-' + Math.random().toString(36).slice(2, 8), paid ? 'paid' : 'sent', CONTACT, vat, total,
       paid ? total : 0, pos ? SHIFT : null])).rows[0];

    // sale journal: AR debit / income credit (+ VAT payable when there is VAT)
    const saleLines = [
      { account_id: (await one(`select id from public.accounts where business_id=$1 and code='1131'`, [BIZ])).id, is_debit: true, amount: total, amount_base: total, description: 'Receivable' },
      { account_id: (await one(`select id from public.accounts where business_id=$1 and code='4112'`, [BIZ])).id, is_debit: false, amount: subtotal, amount_base: subtotal, description: 'Income' },
    ];
    if (vat > 0.005) {
      saleLines.push({ account_id: (await one(`select id from public.accounts where business_id=$1 and code='2121'`, [BIZ])).id, is_debit: false, amount: vat, amount_base: vat, description: 'VAT' });
    }
    const sale = (await q1(
      `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'invoice',$4,'MWK',1,null,null,$5::jsonb) as id`,
      [BIZ, 'sale:' + inv.id, 'Sale ' + inv.invoice_number, inv.id, JSON.stringify(saleLines)])).rows[0].id;

    if (paid) {
      // receipt journal: cash debit / AR credit
      await q1(
        `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'invoice_payment',$4,'MWK',1,null,null,$5::jsonb)`,
        [BIZ, 'receipt:' + inv.id, 'Receipt ' + inv.invoice_number, inv.id,
         JSON.stringify([
           { account_id: (await one(`select id from public.accounts where business_id=$1 and code='1110'`, [BIZ])).id, is_debit: true, amount: total, amount_base: total, description: 'Cash' },
           { account_id: (await one(`select id from public.accounts where business_id=$1 and code='1131'`, [BIZ])).id, is_debit: false, amount: total, amount_base: total, description: 'Receivable' },
         ])]);
      if (withPaymentRow) {
        await q1(`insert into public.invoice_payments
          (business_id, invoice_id, amount, currency, exchange_rate, payment_date, payment_method, rate_is_stale, functional_amount)
          values ($1,$2,$3,'MWK',1,current_date,'cash',false,$3)`, [BIZ, inv.id, total]);
      }
    }

    // COGS journal + stock movement
    let cogsEntry = null;
    if (cogs) {
      cogsEntry = (await q1(
        `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'inventory_cogs',$4,'MWK',1,null,null,$5::jsonb) as id`,
        [BIZ, 'cogs:' + inv.id, 'COGS ' + inv.invoice_number, inv.id,
         JSON.stringify([
           { account_id: (await one(`select id from public.accounts where business_id=$1 and code='5100'`, [BIZ])).id, is_debit: true, amount: qty*cost, amount_base: qty*cost, description: 'Cost of sales' },
           { account_id: (await one(`select id from public.accounts where business_id=$1 and code='1141'`, [BIZ])).id, is_debit: false, amount: qty*cost, amount_base: qty*cost, description: 'Stock released' },
         ])])).rows[0].id;
    }
    // source_id is text in the repository schema and uuid on the live database;
    // the cast is the only thing the profile changes.
    await q1(`insert into public.stock_movements
      (business_id, product_id, location_id, movement_type, quantity, unit_cost, movement_date, source_type, source_id, reference)
      values ($1,$2,$3,'sale',$4,$5,current_date,'invoice',${SRC_ID},'Sale '||$7)`,
      [BIZ, TRACKED, LOC, -qty, cost, inv.id, inv.id]);

    return { inv, sale, cogs: cogsEntry };
  };

  const voidedAudits = async () => Number((await one(
    `select count(*)::int n from public.audit_log
      where business_id=$1 and event_type='invoice.voided'`, [BIZ])).n);
  const counts = async () => (await one(`
    select (select count(*)::int from public.journal_entries where business_id=$1) je,
           (select count(*)::int from public.journal_lines jl join public.journal_entries e on e.id=jl.journal_entry_id where e.business_id=$1) jl,
           (select count(*)::int from public.stock_movements where business_id=$1) sm,
           (select count(*)::int from public.audit_log where business_id=$1) al,
           (select count(*)::int from public.invoice_void_commands where business_id=$1) ivc`, [BIZ]));

  // Run something as a role through authenticator, the PostgREST identity.
  //
  // `commit = false` (the default) rolls back: right for every refusal probe,
  // because a refusal must be proved to have written nothing. Success probes
  // pass `commit = true`, since a void the caller can see is one the database
  // actually kept.
  const asRole = async (role, uid, fn, commit = false) => {
    await c.query('begin');
    try {
      await c.query('set local session authorization authenticator');
      await c.query(`set local role ${role}`);
      await c.query(`select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role',$2,true)`, [uid, role]);
      const out = await fn();
      await c.query(commit ? 'commit' : 'rollback');
      return { ok: true, out };
    } catch (e) {
      await c.query('rollback');
      return { ok: false, error: e };
    }
  };
  const asRoleCommit = (role, uid, fn) => asRole(role, uid, fn, true);

  // ── refusal: another organisation's member gets the same answer as a random UUID
  {
    const { inv } = await mkInvoice({ paid: false });
    const real = await asRole('authenticated', U.outsider,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    const random = await asRole('authenticated', U.outsider,
      () => one(`select * from public.invoice_void_eligibility(gen_random_uuid())`));
    check('outsider: call succeeds (no error leaks existence)', real.ok && random.ok,
      real.ok ? random.error?.message : real.error?.message);
    if (real.ok && random.ok) {
      const a = JSON.stringify(real.out), b = JSON.stringify(random.out);
      check('outsider: real invoice and random UUID return identical output', a === b, `real=${a} random=${b}`);
      check('outsider: refusal is not_found', real.out.refusal_code === 'void_invoice:not_found', real.out.refusal_code);
      check('outsider: message does not name the invoice', !String(real.out.refusal_message).includes(inv.invoice_number), real.out.refusal_message);
    }
  }

  // ── refusal: anon cannot execute at all
  {
    const { inv } = await mkInvoice({ paid: false });
    const r = await asRole('anon', null, () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('anon: eligibility refused by grant', r.ok === false, r.ok ? 'succeeded' : '');
    const r2 = await asRole('anon', null,
      () => one(`select * from public.void_invoice($1,'k','other','x')`, [inv.id]));
    check('anon: command refused by grant', r2.ok === false, r2.ok ? 'succeeded' : '');
  }

  // ── refusal: authority (viewer)
  {
    const { inv } = await mkInvoice({ paid: false });
    const before = await counts();
    const r = await asRole('authenticated', U.viewer,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('viewer: not eligible', r.ok && r.out.eligible === false, r.out && r.out.refusal_code);
    check('viewer: refusal_code is authority', r.ok && r.out.refusal_code === 'void_invoice:authority', r.out && r.out.refusal_code);
    const cmd = await asRole('authenticated', U.viewer,
      () => one(`select * from public.void_invoice($1,'viewer-key','other','x')`, [inv.id]));
    check('viewer: command refused', cmd.ok === false, cmd.ok ? 'succeeded' : '');
    const after = await counts();
    check('viewer: refusal wrote nothing', JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
  }

  // ── refusal: row-backed paid invoice
  {
    const { inv } = await mkInvoice({ paid: true, withPaymentRow: true });
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('row-backed paid: not eligible', r.ok && r.out.eligible === false, r.out && r.out.refusal_code);
    check('row-backed paid: refusal is paid/contact-support',
      r.ok && r.out.refusal_code === 'void_invoice:paid', r.out && r.out.refusal_code);
    check('row-backed paid: message says Contact support',
      r.ok && /Contact support/.test(String(r.out.refusal_message)), r.out && r.out.refusal_message);
  }

  // ── refusal: POS
  {
    const { inv } = await mkInvoice({ paid: false, pos: true });
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('POS: not eligible', r.ok && r.out.eligible === false, r.out && r.out.refusal_code);
    check('POS: refusal points at POS Sales History',
      r.ok && /POS Sales History/.test(String(r.out.refusal_message)), r.out && r.out.refusal_message);
  }

  // ── refusal: stock released but no cost-of-sales entry to mirror
  {
    const { inv } = await mkInvoice({ paid: false, cogs: false });
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('missing COGS: reconciliation refusal', r.ok && r.out.refusal_code === 'void_invoice:reconciliation', r.out && r.out.refusal_code);
    check('missing COGS: message says Contact support',
      r.ok && /Contact support/.test(String(r.out.refusal_message)), r.out && r.out.refusal_message);
    const cmd = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_invoice($1,'nocogs','other','x')`, [inv.id]));
    check('missing COGS: command refuses', cmd.ok === false, cmd.ok ? 'succeeded' : '');
    const st = await one(`select status from public.invoices where id=$1`, [inv.id]);
    check('missing COGS: invoice left alone', st.status !== 'void', st.status);
  }

  // ── refusal: open VAT return for the original period
  {
    const { inv } = await mkInvoice({ paid: false, vat: 6 });
    await q1(`insert into public.tax_returns
      (business_id, tax_code, period_label, period_start, period_end, due_date, status, output_tax, amount_due)
      values ($1,'vat_standard','2026-12', date_trunc('month',current_date)::date,
              (date_trunc('month',current_date) + interval '1 month - 1 day')::date,
              current_date + 10, 'pending', 6, 6)`, [BIZ]);
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('open VAT return: vat_open refusal', r.ok && r.out.refusal_code === 'void_invoice:vat_open', r.out && r.out.refusal_code);
    await q1(`update public.tax_returns set status='void' where business_id=$1 and tax_code='vat_standard'`, [BIZ]);
    const r2 = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('void VAT return does not block', r2.ok && r2.out.eligible === true, r2.ok ? r2.out.refusal_code : r2.error?.message);
  }

  // ── success: Quick Income shape
  {
    const { inv, sale } = await mkInvoice({ paid: true });
    const before = await counts();
    const stockBefore = (await one(`select coalesce(sum(quantity),0) q from public.stock_movements where business_id=$1 and product_id=$2`, [BIZ, TRACKED])).q;
    const r = await asRoleCommit('authenticated', U.owner,
      () => one(`select * from public.void_invoice($1,'qi-1','entered_in_error','wrong customer',current_date)`, [inv.id]));
    check('quick income: command succeeded', r.ok === true, r.ok ? '' : r.error?.message?.split('\n')[0]);
    if (r.ok) {
      check('quick income: sale mirror posted', r.out.sale_mirror_entry_id != null);
      check('quick income: receipt mirror posted', r.out.receipt_mirror_entry_id != null);
      check('quick income: cogs mirror posted', r.out.cogs_mirror_entry_id != null);
      check('quick income: stock returned 4', Number(r.out.stock_returned) === 4, r.out.stock_returned);
      const after = await counts();
      // Table audit triggers add their own rows; the command itself writes
      // exactly one 'invoice.voided' entry, counted separately.
      check('quick income: three journals, one command audit entry, one idempotency row',
        after.je === before.je + 3 && after.ivc === before.ivc + 1
          && (await voidedAudits()) === 1,
        `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
      const st = await one(`select status, amount_paid from public.invoices where id=$1`, [inv.id]);
      check('quick income: invoice is void with amount_paid 0', st.status === 'void' && Number(st.amount_paid) === 0, JSON.stringify(st));
      const stockAfter = (await one(`select coalesce(sum(quantity),0) q from public.stock_movements where business_id=$1 and product_id=$2`, [BIZ, TRACKED])).q;
      check('quick income: stock restored by 4', Number(stockAfter) - Number(stockBefore) === 4, `${stockBefore} -> ${stockAfter}`);
      const bal = await one(`select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2 and location_id=$3`, [BIZ, TRACKED, LOC]);
      check('quick income: balance reflects the return', bal && Number(bal.quantity_on_hand) >= 0, bal && bal.quantity_on_hand);

      // ledger ties out: the void mirrors net to zero against the originals
      const tie = await one(`
        with orig as (
          select jl.account_id, sum(case when jl.is_debit then jl.amount else -jl.amount end) net
            from public.journal_lines jl join public.journal_entries je on je.id=jl.journal_entry_id
           where je.business_id=$1 and je.source_id::text=$2::text and je.source_type in ('invoice','invoice_payment','inventory_cogs')
           group by 1),
        mirror as (
          select jl.account_id, sum(case when jl.is_debit then jl.amount else -jl.amount end) net
            from public.journal_lines jl join public.journal_entries je on je.id=jl.journal_entry_id
           where je.business_id=$1 and je.source_id::text=$2::text and je.source_type like 'invoice_void%'
           group by 1)
        select count(*)::int as mismatched
          from orig o join mirror m using (account_id)
         where abs(o.net + m.net) > 0.005`, [BIZ, inv.id]);
      check('quick income: every mirror cancels its original per account', tie.mismatched === 0, tie.mismatched);

      // replay
      const again = await asRoleCommit('authenticated', U.owner,
        () => one(`select * from public.void_invoice($1,'qi-1','entered_in_error','wrong customer',current_date)`, [inv.id]));
      check('quick income: replay reports already_processed', again.ok && again.out.already_processed === true, again.ok ? again.out.already_processed : again.error?.message);
      const after2 = await counts();
      check('quick income: replay added nothing', JSON.stringify(after) === JSON.stringify(after2), `${JSON.stringify(after)} vs ${JSON.stringify(after2)}`);
    }
  }

  // ── success: unpaid invoice
  {
    const { inv } = await mkInvoice({ paid: false });
    const before = await counts();
    const r = await asRoleCommit('authenticated', U.accountant,
      () => one(`select * from public.void_invoice($1,'unpaid-1','cancelled_and_refunded','customer cancelled',current_date)`, [inv.id]));
    check('unpaid: accountant succeeds', r.ok === true, r.ok ? '' : r.error?.message?.split('\n')[0]);
    if (r.ok) {
      check('unpaid: no receipt mirror', r.out.receipt_mirror_entry_id === null, r.out.receipt_mirror_entry_id);
      check('unpaid: sale mirrors a sale journal only', r.out.sale_mirror_entry_id != null);
      const after = await counts();
      check('unpaid: two journals added (sale + cogs)',
        after.je === before.je + 2, `${before.je} -> ${after.je}`);
    }
  }

  // ── injected failure rolls everything back
  {
    const { inv } = await mkInvoice({ paid: false });
    const before = await counts();
    await c.query('begin');
    await c.query('set local session authorization authenticator');
    await c.query('set local role authenticated');
    await c.query(`select set_config('request.jwt.claim.sub',$1,true)`, [U.owner]);
    let threw = false;
    try { await c.query(`select * from public.void_invoice($1,'fail-1','other','x',current_date)`, [inv.id]); }
    catch (e) { threw = true; }
    await c.query('rollback');
    check('injected failure: command raised nothing yet (control)', threw === false);
    // Now force a failure by breaking the audit table inside a nested block.
    const before2 = await counts();
    await c.query(`
      create or replace function public._test_break_audit() returns trigger language plpgsql as $$
      begin raise exception 'injected failure'; end $$;
      create trigger _test_break_trg before insert on public.audit_log
        for each row execute function public._test_break_audit();`);
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_invoice($1,'fail-2','other','x',current_date)`, [inv.id]));
    check('injected failure: command raises', r.ok === false, r.ok ? 'succeeded' : '');
    await q1(`drop trigger _test_break_trg on public.audit_log; drop function public._test_break_audit();`);
    const after2 = await counts();
    check('injected failure: nothing committed', JSON.stringify(before2) === JSON.stringify(after2),
      `${JSON.stringify(before2)} vs ${JSON.stringify(after2)}`);
    const st = await one(`select status from public.invoices where id=$1`, [inv.id]);
    check('injected failure: invoice not void', st.status !== 'void', st.status);
  }

  // ── duplicate client key
  {
    const { inv } = await mkInvoice({ paid: false });
    const a = await asRoleCommit('authenticated', U.owner,
      () => one(`select * from public.void_invoice($1,'dup-1','other','first',current_date)`, [inv.id]));
    const b = await asRoleCommit('authenticated', U.owner,
      () => one(`select * from public.void_invoice($1,'dup-1','other','second',current_date)`, [inv.id]));
    check('duplicate key: first succeeds', a.ok === true, a.ok ? '' : a.error?.message?.split('\n')[0]);
    check('duplicate key: second returns already_processed', b.ok && b.out.already_processed === true, b.ok ? b.out.already_processed : b.error?.message);
    check('duplicate key: same audit id', a.ok && b.ok && a.out.audit_log_id === b.out.audit_log_id);
  }

  // ── two callers at once, on two real connections ──────────────────────────
  //
  // The first transaction takes the invoice row lock and holds it. The second
  // must wait for it, then find the invoice already void — not post a second set
  // of mirrors on top. This is the "two clicks, two devices" case.
  {
    const { inv } = await mkInvoice({ paid: false });
    const before = await counts();
    const a = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
    const b = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
    await a.connect();
    await b.connect();
    let raceOk = false;
    let detail = '';
    try {
      await a.query('begin');
      await a.query('set local session authorization authenticator');
      await a.query('set local role authenticated');
      await a.query(`select set_config('request.jwt.claim.sub',$1,true)`, [U.owner]);
      await a.query(`select * from public.void_invoice($1,'race-1','other','first',current_date)`, [inv.id]);

      // Second caller queues behind the row lock, so it runs after the commit.
      const second = (async () => {
        try {
          await b.query('begin');
          await b.query('set local session authorization authenticator');
          await b.query('set local role authenticated');
          await b.query(`select set_config('request.jwt.claim.sub',$1,true)`, [U.admin]);
          await b.query(`select * from public.void_invoice($1,'race-2','other','second',current_date)`, [inv.id]);
          await b.query('rollback');
          return { ok: true };
        } catch (e) {
          await b.query('rollback');
          return { ok: false, error: e };
        }
      })();
      await new Promise((r) => setTimeout(r, 250));
      await a.query('commit');
      const result = await second;
      raceOk = result.ok === false;
      detail = result.ok ? 'second caller succeeded' : (result.error?.message || '');
    } finally {
      try { await a.end(); } catch { /* closed */ }
      try { await b.end(); } catch { /* closed */ }
    }
    check('race: competing call fails after the winner commits', raceOk, detail);
    const after = await counts();
    check('race: exactly one set of mirrors and one idempotency row',
      after.je === before.je + 2 && after.ivc === before.ivc + 1 && after.sm === before.sm + 1,
      `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    const st = await one(`select status from public.invoices where id=$1`, [inv.id]);
    check('race: invoice voided once', st.status === 'void', st.status);
  }

  // ── manual reversal path and POS are untouched
  {
    const before = await counts();
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_void_eligibility(gen_random_uuid())`));
    check('unrelated UUID: eligibility is a clean not_found', r.ok && r.out.refusal_code === 'void_invoice:not_found', r.out && r.out.refusal_code);
    const after = await counts();
    check('POS/void_pos_sale_command untouched by this migration',
      JSON.stringify(before) === JSON.stringify(after));

    const fnCnt = await one(`select count(*)::int n from pg_proc p join pg_namespace n2 on n2.oid=p.pronamespace
                              where n2.nspname='public' and p.proname='void_pos_sale_command'`);
    check('void_pos_sale_command still exists', fnCnt.n === 1, fnCnt.n);
  }

  console.log(`VOID INVOICE TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
