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
        // A row-backed payment that a reversal can act on carries the settlement
        // journal it settled with; without it there is nothing to mirror.
        const settle = (await q1(
          `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'invoice_payment',$4,'MWK',1,null,null,$5::jsonb) as id`,
          [BIZ, 'settle:' + inv.id, 'Settlement ' + inv.invoice_number, inv.id,
           JSON.stringify([
             { account_id: (await one(`select id from public.accounts where business_id=$1 and code='1110'`, [BIZ])).id, is_debit: true, amount: total, amount_base: total, description: 'Cash settled' },
             { account_id: (await one(`select id from public.accounts where business_id=$1 and code='1131'`, [BIZ])).id, is_debit: false, amount: total, amount_base: total, description: 'Receivable settled' },
           ])])).rows[0].id;
        inv.payment_journal_id = settle;
        await q1(`insert into public.invoice_payments
          (business_id, invoice_id, amount, currency, exchange_rate, payment_date, payment_method, rate_is_stale, functional_amount, journal_entry_id)
          values ($1,$2,$3,'MWK',1,current_date,'cash',false,$3,$4)`, [BIZ, inv.id, total, settle]);
        inv.settlement_entry_id = settle;
      }
    }

    if (paid && withPaymentRow) {
      inv.payment_id = (await one(
        `select id from public.invoice_payments where invoice_id=$1 order by created_at desc limit 1`,
        [inv.id])).id;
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

    return inv;
  };

  const voidedAudits = async () => Number((await one(
    `select count(*)::int n from public.audit_log
      where business_id=$1 and event_type='invoice.voided'`, [BIZ])).n);
  const counts = async () => (await one(`
    select (select count(*)::int from public.journal_entries where business_id=$1) je,
           (select count(*)::int from public.journal_lines jl join public.journal_entries e on e.id=jl.journal_entry_id where e.business_id=$1) jl,
           (select count(*)::int from public.stock_movements where business_id=$1) sm,
           (select count(*)::int from public.audit_log where business_id=$1) al,
           (select count(*)::int from public.invoice_void_commands where business_id=$1) ivc,
           (select count(*)::int from public.reverse_invoice_payment_commands where business_id=$1) cmd,
           (select count(*)::int from public.audit_log
             where business_id=$1 and event_type='invoice_payment.reversed') own_audit`, [BIZ]));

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
         and p.proname in ('reverse_invoice_payment','invoice_payment_reversal_eligibility')
       order by 1`);
    check('exactly two new functions installed', r.rows.length === 2, r.rows.length);
    for (const row of r.rows) {
      check(`${row.fn}: no PUBLIC execute`, row.pub === false, row.pub);
      check(`${row.fn}: no anon execute`, row.anon === false, row.anon);
      check(`${row.fn}: authenticated may execute`, row.auth === true, row.auth);
      check(`${row.fn}: service_role may execute`, row.svc === true, row.svc);
    }
    const tbl = await c.query(`
      select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as grantee,
             a.privilege_type
        from pg_class cl
        cross join lateral aclexplode(coalesce(cl.relacl, acldefault('r', cl.relowner))) a
       where cl.oid = 'public.reverse_invoice_payment_commands'::regclass`);
    const clientHolders = tbl.rows.filter((x) => ['PUBLIC','anon','authenticated','service_role'].includes(x.grantee));
    check('no client role holds any privilege on reverse_invoice_payment_commands',
      clientHolders.length === 0, clientHolders);
    const rls = await c.query(`select relrowsecurity from pg_class where oid='public.reverse_invoice_payment_commands'::regclass`);
    check('RLS is enabled on reverse_invoice_payment_commands', rls.rows[0].relrowsecurity === true);

    // #402 is untouched: the bridge is still private to the owner.
    const bridge = await c.query(`
      select has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
             has_function_privilege('anon', p.oid, 'EXECUTE') as anon
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='ledgr_private' and p.proname='run_trusted_invoice_payment_reversal_command'`);
    check('#402 bridge exists and is not client-executable',
      bridge.rows.length === 1 && bridge.rows[0].auth === false && bridge.rows[0].anon === false,
      bridge.rows[0]);
    const view = await c.query(`select 1 from pg_class where oid='public.v_active_invoice_payments'::regclass`);
    check('#402 v_active_invoice_payments is present', view.rows.length === 1);
  }

  // ── the migration's own post-check, exercised as a unit ──────────────────
  {
    const migration = fs.readFileSync(path.join(MIG_DIR, '20270212000000_reverse_invoice_payment.sql'), 'utf8');
    const start = migration.indexOf('DO $postcheck$');
    const end = migration.indexOf('$postcheck$;', start) + '$postcheck$;'.length;
    const block = migration.slice(start, end);
    check('post-check block is present in the migration', start !== -1 && end > start);

    const runBlock = async () => {
      try { await c.query(block); return ''; }
      catch (e) { return e.message; }
    };
    const expectRaise = async (label, breakSql, repairSql) => {
      await c.query(breakSql);
      let raised = '';
      try { raised = await runBlock(); } finally { await c.query(repairSql); }
      check(label, /post-check/.test(raised), raised || 'the post-check did not raise');
    };

    check('post-check: clean state passes', (await runBlock()) === '');

    await expectRaise('post-check: anon EXECUTE on the command is caught',
      'grant execute on function public.reverse_invoice_payment(uuid,text,text,text,date) to anon',
      'revoke execute on function public.reverse_invoice_payment(uuid,text,text,text,date) from anon');
    await expectRaise('post-check: anon EXECUTE on the gate is caught',
      'grant execute on function public.invoice_payment_reversal_eligibility(uuid) to anon',
      'revoke execute on function public.invoice_payment_reversal_eligibility(uuid) from anon');
    await expectRaise('post-check: a withdrawn authenticated grant is caught',
      'revoke execute on function public.invoice_payment_reversal_eligibility(uuid) from authenticated',
      'grant execute on function public.invoice_payment_reversal_eligibility(uuid) to authenticated');
    await expectRaise('post-check: a client SELECT on the idempotency table is caught',
      'grant select on public.reverse_invoice_payment_commands to authenticated',
      'revoke select on public.reverse_invoice_payment_commands from authenticated');
    await expectRaise('post-check: RLS switched off is caught',
      'alter table public.reverse_invoice_payment_commands disable row level security',
      'alter table public.reverse_invoice_payment_commands enable row level security');
    await expectRaise('post-check: the #402 bridge becoming client-executable is caught',
      'grant execute on function ledgr_private.run_trusted_invoice_payment_reversal_command(uuid,uuid,timestamptz) to authenticated',
      'revoke execute on function ledgr_private.run_trusted_invoice_payment_reversal_command(uuid,uuid,timestamptz) from authenticated');

    check('post-check: the repaired state passes again', (await runBlock()) === '');
  }

  // ── cross-organisation: same answer, never existence ─────────────────────
  {
    const inv = await mkInvoice({ paid: true, withPaymentRow: true });
    const real = await asRole('authenticated', U.outsider,
      () => one(`select * from public.invoice_payment_reversal_eligibility($1)`, [inv.id]));
    const random = await asRole('authenticated', U.outsider,
      () => one(`select * from public.invoice_payment_reversal_eligibility(gen_random_uuid())`));
    check('outsider: call succeeds (no error leaks existence)', real.ok && random.ok,
      real.ok ? random.error && random.error.message : real.error && real.error.message);
    const shape = (r) => JSON.stringify({ ...r.out, command_date: null });
    check('outsider: byte-identical to a random UUID', shape(real) === shape(random),
      `${shape(real)} vs ${shape(random)}`);
    check('outsider: refused as not_found',
      real.ok && real.out.refusal_code === 'reverse_invoice_payment:not_found',
      real.out && real.out.refusal_code);
  }

  // ── role authority ───────────────────────────────────────────────────────
  for (const [role, uid, allowed] of [
    ['owner', U.owner, true], ['admin', U.admin, true],
    ['accountant', U.accountant, true], ['viewer', U.viewer, false],
  ]) {
    const inv = await mkInvoice({ paid: true, withPaymentRow: true });
    const r = await asRole('authenticated', uid,
      () => one(`select * from public.invoice_payment_reversal_eligibility($1)`, [inv.id]));
    if (allowed) {
      check(`${role}: may reverse`, r.ok && r.out.eligible === true, r.out && r.out.refusal_code);
    } else {
      check(`${role}: refused on authority`,
        r.ok && r.out.refusal_code === 'reverse_invoice_payment:authority', r.out && r.out.refusal_code);
    }
  }

  // ── the success path ─────────────────────────────────────────────────────
  {
    const inv = await mkInvoice({ paid: true, withPaymentRow: true, vat: 5 });
    const before = await counts();

    const elig = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_payment_reversal_eligibility($1)`, [inv.id]));
    check('success: eligible', elig.ok && elig.out.eligible === true, elig.out && elig.out.refusal_code);
    check('success: shape is row_backed_paid', elig.ok && elig.out.shape === 'row_backed_paid',
      elig.out && elig.out.shape);
    check('success: reports the settlement journal',
      elig.ok && elig.out.settlement_entry_id === inv.settlement_entry_id,
      elig.out && elig.out.settlement_entry_id);
    check('success: amount after is zero', elig.ok && Number(elig.out.amount_paid_after) === 0,
      elig.out && elig.out.amount_paid_after);

    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.reverse_invoice_payment($1,'rev-key-1','bank_error','Wrong receipt',current_date)`, [inv.id]),
      true);
    check('success: command returned', r.ok, r.ok ? '' : r.error && r.error.message);
    if (r.ok) {
      check('success: one reversal journal posted', r.out.reversal_journal_entry_id !== null);
      check('success: amount reversed is the payment',
        Number(r.out.amount_reversed) === 45, r.out.amount_reversed);
      check('success: amount_paid recomputed to zero',
        Number(r.out.amount_paid_after) === 0, r.out.amount_paid_after);
      check('success: status back to sent', r.out.status_after === 'sent', r.out.status_after);

      // The mirror must tie out per account against the settlement journal.
      const tie = await c.query(`
        select a.code, sum(case when jl.is_debit then jl.amount else -jl.amount end) as net
          from public.journal_lines jl
          join public.accounts a on a.id = jl.account_id
         where jl.journal_entry_id in ($1,$2)
         group by a.code order by a.code`, [inv.settlement_entry_id, r.out.reversal_journal_entry_id]);
      const unbalanced = tie.rows.filter((row) => Math.abs(Number(row.net)) > 0.005);
      check('success: every account nets to zero across settlement and reversal',
        unbalanced.length === 0, JSON.stringify(unbalanced));
      const codes = tie.rows.map((row) => row.code).sort();
      check('success: the mirror reverses cash and receivable',
        codes.includes('1110') && codes.includes('1131'), codes.join(','));
    }

    const after = await counts();
    check('success: one journal, one audit, one command row',
      after.je === before.je + 1 && after.own_audit === before.own_audit + 1 && after.cmd === before.cmd + 1,
      `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

    // The payment row is KEPT and the #402 link is set.
    const pay = await one(`select reversal_journal_entry_id, reversed_at from public.invoice_payments where id=$1`, [inv.payment_id]);
    check('success: payment row kept', (await one(`select count(*)::int n from public.invoice_payments where invoice_id=$1`, [inv.id])).n === 1);
    check('success: #402 reversal link set', pay.reversal_journal_entry_id !== null, pay.reversal_journal_entry_id);
    check('success: #402 reversed_at set', pay.reversed_at !== null, pay.reversed_at);

    // v_active_invoice_payments no longer counts it.
    const active = await one(`select count(*)::int n from public.v_active_invoice_payments where invoice_id=$1`, [inv.id]);
    check('success: the active-payment reader stops counting it', active.n === 0, active.n);

    const doc = await one(`select amount_paid, amount_due, status::text from public.invoices where id=$1`, [inv.id]);
    check('success: amount_paid is zero', Number(doc.amount_paid) === 0, doc.amount_paid);
    check('success: amount_due is the total', Number(doc.amount_due) === 45, doc.amount_due);
    check('success: status is sent', doc.status === 'sent', doc.status);

    // Idempotency: same key replays, different key cannot double-post.
    const replay = await asRole('authenticated', U.owner,
      () => one(`select * from public.reverse_invoice_payment($1,'rev-key-1','bank_error','Wrong receipt',current_date)`, [inv.id]), true);
    check('success: replay returns already_processed',
      replay.ok && replay.out.already_processed === true,
      replay.ok ? replay.out.already_processed : replay.error && replay.error.message);
    check('success: replay wrote nothing', JSON.stringify(after) === JSON.stringify(await counts()));

    const second = await asRole('authenticated', U.owner,
      () => one(`select * from public.reverse_invoice_payment($1,'rev-key-2','bank_error','Again',current_date)`, [inv.id]), true);
    check('success: a second client key cannot reverse twice', second.ok === false,
      second.ok ? 'WROTE' : second.error.message);
    check('success: the second attempt wrote nothing',
      JSON.stringify(after) === JSON.stringify(await counts()));
  }

  // ── refusals write nothing ───────────────────────────────────────────────
  const refusalCase = async ({ label, build, code }) => {
    const inv = await build();
    const before = await counts();
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_payment_reversal_eligibility($1)`, [inv.id]));
    check(`${label}: refused`, r.ok && r.out.eligible === false, r.out && r.out.refusal_code);
    if (code) check(`${label}: refusal is ${code}`, r.ok && r.out.refusal_code === code, r.out && r.out.refusal_code);
    const cmd = await asRole('authenticated', U.owner,
      () => one(`select * from public.reverse_invoice_payment($1,$2,'other','x',current_date)`,
        [inv.id, 'refuse-' + Math.random().toString(36).slice(2, 8)]), true);
    check(`${label}: command refused`, cmd.ok === false, cmd.ok ? 'WROTE' : '');
    if (!cmd.ok && code) {
      check(`${label}: command refusal code matches`, String(cmd.error.message).includes(code), cmd.error.message);
    }
    const doc = await one(`select amount_paid, status::text from public.invoices where id=$1`, [inv.id]);
    check(`${label}: document unchanged`, Number(doc.amount_paid) === Number(inv.amount_paid) && doc.status !== 'void' || doc.status === inv.status,
      `${doc.amount_paid}/${doc.status}`);
    check(`${label}: writes nothing`, JSON.stringify(before) === JSON.stringify(await counts()));
  };

  await refusalCase({
    label: 'POS invoice',
    code: 'reverse_invoice_payment:is_pos',
    build: () => mkInvoice({ paid: true, withPaymentRow: true, pos: true }),
  });
  await refusalCase({
    label: 'unpaid invoice',
    code: 'reverse_invoice_payment:no_payment',
    build: () => mkInvoice({ paid: false }),
  });
  await refusalCase({
    label: 'void invoice',
    code: 'reverse_invoice_payment:already_void',
    build: async () => {
      const inv = await mkInvoice({ paid: true, withPaymentRow: true });
      await c.query(`update public.invoices set status='void' where id=$1`, [inv.id]);
      inv.status = 'void';
      return inv;
    },
  });
  await refusalCase({
    label: 'payment with no settlement journal',
    code: 'reverse_invoice_payment:missing_journal',
    build: async () => {
      const inv = await mkInvoice({ paid: true, withPaymentRow: true });
      await c.query(`update public.invoice_payments set journal_entry_id=null where id=$1`, [inv.payment_id]);
      return inv;
    },
  });
  await refusalCase({
    label: 'two active payments',
    code: 'reverse_invoice_payment:ambiguous',
    build: async () => {
      const inv = await mkInvoice({ paid: true, withPaymentRow: true });
      await c.query(`insert into public.invoice_payments
        (business_id, invoice_id, amount, currency, exchange_rate, payment_date, payment_method, rate_is_stale, functional_amount, journal_entry_id)
        values ($1,$2,45,'MWK',1,current_date,'cash',false,45,$3)`, [BIZ, inv.id, inv.settlement_entry_id]);
      await c.query(`update public.invoices set amount_paid=90 where id=$1`, [inv.id]);
      inv.amount_paid = 90;
      return inv;
    },
  });

  // bank-reconciled settlement
  {
    const inv = await mkInvoice({ paid: true, withPaymentRow: true });
    await c.query(`insert into public.bank_statements
        (business_id, account_id, statement_date, opening_balance, closing_balance, source)
      select $1, a.id, current_date, 0, 0, 'manual' from public.accounts a
       where a.business_id=$1 and a.code='1110' limit 1`, [BIZ]);
    await c.query(`insert into public.bank_statement_lines
        (statement_id, business_id, transaction_date, description, credit_amount, debit_amount, is_reconciled, journal_line_id)
      select s.id, $1, current_date, 'Imported', 45, 0, true, jl.id
        from public.bank_statements s
        join public.journal_lines jl on jl.journal_entry_id = $2
       where s.business_id = $1 order by s.created_at desc limit 1`, [BIZ, inv.settlement_entry_id]);

    const before = await counts();
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_payment_reversal_eligibility($1)`, [inv.id]));
    check('bank-reconciled payment: refused',
      r.ok && r.out.refusal_code === 'reverse_invoice_payment:bank_reconciled',
      r.out && r.out.refusal_code);
    check('bank-reconciled payment: writes nothing',
      JSON.stringify(before) === JSON.stringify(await counts()));
  }

  // amount_paid disagreeing with the payment rows
  await refusalCase({
    label: 'amount_paid disagrees with the payment rows',
    code: 'reverse_invoice_payment:reconciliation',
    build: async () => {
      const inv = await mkInvoice({ paid: true, withPaymentRow: true });
      await c.query(`update public.invoices set amount_paid=20 where id=$1`, [inv.id]);
      inv.amount_paid = 20;
      return inv;
    },
  });

  // closed period
  {
    const inv = await mkInvoice({ paid: true, withPaymentRow: true });
    await c.query(`insert into public.accounting_periods
        (business_id, name, period_start, period_end, is_closed, closed_at, closed_by)
      values ($1,'Closed month', date_trunc('month', current_date)::date,
             (date_trunc('month', current_date) + interval '1 month - 1 day')::date,
             true, now(), $2)`,
      [BIZ, U.owner]);
    const before = await counts();
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_payment_reversal_eligibility($1)`, [inv.id]));
    check('closed period: refused', r.ok && r.out.eligible === false, r.out && r.out.refusal_code);
    check('closed period: refusal is period_closed',
      r.ok && r.out.refusal_code === 'reverse_invoice_payment:period_closed',
      r.out && r.out.refusal_code);
    check('closed period: the message names the invoice period, not a trigger',
      r.ok && /period this invoice was recorded in is closed/i.test(r.out.refusal_message || ''),
      r.out && r.out.refusal_message);
    check('closed period: writes nothing', JSON.stringify(before) === JSON.stringify(await counts()));
    await c.query(`update public.accounting_periods set is_closed=false, closed_at=null, closed_by=null
        where business_id=$1 and name='Closed month'`, [BIZ]);
    const reopened = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_payment_reversal_eligibility($1)`, [inv.id]));
    check('closed period: eligible again once reopened',
      reopened.ok && reopened.out.eligible === true, reopened.out && reopened.out.refusal_code);
    await c.query(`delete from public.accounting_periods where business_id=$1 and name='Closed month'`, [BIZ]);
  }

  // ── injected failure rolls the whole command back ────────────────────────
  {
    const inv = await mkInvoice({ paid: true, withPaymentRow: true });
    const before = await counts();

    await c.query(`create or replace function public._test_break_reverse_payment() returns trigger
      language plpgsql as $$ begin raise exception 'injected failure'; end $$;`);
    await c.query(`create trigger trg_test_break_reverse_payment
      before insert on public.reverse_invoice_payment_commands
      for each row execute function public._test_break_reverse_payment()`);

    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.reverse_invoice_payment($1,'break-key','other','x',current_date)`, [inv.id]), true);
    check('injected failure: the command failed', r.ok === false, r.ok);
    check('injected failure: nothing written', JSON.stringify(before) === JSON.stringify(await counts()));

    const pay = await one(`select reversal_journal_entry_id, reversed_at from public.invoice_payments where id=$1`, [inv.payment_id]);
    check('injected failure: the #402 link was rolled back',
      pay.reversal_journal_entry_id === null && pay.reversed_at === null, pay);
    const doc = await one(`select amount_paid, status::text from public.invoices where id=$1`, [inv.id]);
    check('injected failure: the invoice is untouched',
      Number(doc.amount_paid) === Number(inv.amount_paid) && doc.status === 'paid',
      `${doc.amount_paid}/${doc.status} vs ${inv.amount_paid}/paid`);

    await c.query(`drop trigger trg_test_break_reverse_payment on public.reverse_invoice_payment_commands`);
    await c.query(`drop function public._test_break_reverse_payment()`);
  }

  // ── the existing invoice void still refuses a row-backed payment ─────────
  {
    const inv = await mkInvoice({ paid: true, withPaymentRow: true });
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.invoice_void_eligibility($1)`, [inv.id]));
    check('void_invoice still refuses a row-backed paid invoice',
      r.ok && r.out.refusal_code === 'void_invoice:paid', r.out && r.out.refusal_code);
  }

  console.log(`REVERSE INVOICE PAYMENT TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
