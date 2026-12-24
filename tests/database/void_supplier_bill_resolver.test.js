// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270216000000 — the shared cash-account rule, and one live entry per role.
//
// WHAT IS PROVEN
//
//   * `ledgr_private._ledgr_is_cash_account` is the single cash-or-bank test:
//     an ASSET account that is flagged as a bank account or carries one of the
//     cash and mobile-money codes 1110/1115/1125/1126. Asserted account by
//     account, including the 11xx accounts the old `code LIKE '11%'` prefix
//     wrongly admitted (1100, 1120, 1131, 1132, 1140, 1150, 1160) and a flagged
//     EXPENSE account, which the invoice resolver's old "any asset that is not
//     AR or inventory" test also accepted.
//   * The helper is private: neither anon nor authenticated can execute it.
//   * A Quick Expense receipt whose single journal credits INVENTORY is refused
//     as receipt_no_settlement — the user-visible consequence of the rule — and
//     the same document crediting cash, Airtel Money or a flagged bank account
//     stays eligible. Both controls are present, so the refusal cannot pass for
//     a gate that refuses everything.
//   * A REVERSED original never resolves as the purchase: with a live entry and
//     a reversed one both on the document, the gate reports the live entry.
//     This is the LIMIT 1 defect, and the fixture dates the reversed entry so
//     the old code would have chosen it.
//   * Two live purchase journals, or two live settlements, are refused as
//     ambiguous_purchase / ambiguous_payment with the count in the message —
//     never silently reduced to the earlier one — and the refusal writes
//     nothing.
//   * One reversed settlement plus one live settlement resolves the live one
//     rather than refusing.
//   * The end-to-end Quick Expense void still posts exactly one mirror, and
//     every account in the pair nets to zero.
//   * Authority, cross-organisation identity and the replay path are unchanged.
//   * The migration's post-check block is present AND can fail: seven breaks are
//     injected and each must raise with the message naming its own defect, then
//     the repaired state must pass.
//
// The fixture accounts mirror production: 1110 Cash, 1115 Petty Cash, 1125
// Airtel Money, 1126 TNM Mpamba are cash; 1131 Trade Debtors, 1141 Inventory,
// 1150 Prepaid and 1160 Investments are not.

const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54331);

// The shared production-shape definition. The launcher copies CommonJS suites to
// a transient .cjs outside this directory, so a relative path would resolve from
// the wrong place: the launcher passes an absolute one, exactly as it does for
// LEDGR_PLATFORM_SHIM. A suite run directly (node tests/database/x.test.js) falls
// back to its own location.
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

let pass = 0;
let failN = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; return; }
  failN += 1;
  console.log(`FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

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
  // A second, independent connection. Concurrency cannot be tested on one
  // connection: transactions there are strictly sequential, so a "race" is two
  // calls taking turns and the lock is never contended.
  const c2 = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c2.connect();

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

  // LEDGR_R13_LIVE_UUID_SHAPE=1 reproduces production's column shape before the
  // first unreleased migration. The shape itself lives in ONE place,
  // tests/support/production-shape.cjs, shared with the release profile: a
  // per-suite copy drifts, and a suite that drifts is testing a shape
  // production does not have.
  const shape = require(LIVE_SHAPE_MODULE);
  // Production shape BY DEFAULT (LEDGR_R13_REPO_SHAPE=1 is the exception).
  const liveShape = shape.useProductionShape();
  const SRC_ID = liveShape ? '$6::uuid' : '$6';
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
  console.log('replay OK:', files.length, 'migrations; profile:', liveShape ? 'production shape' : 'repository shape');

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
         and p.proname in ('void_supplier_bill','supplier_bill_void_eligibility')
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
       where cl.oid = 'public.supplier_bill_void_commands'::regclass`);
    const clientHolders = tbl.rows.filter((x) => ['PUBLIC', 'anon', 'authenticated', 'service_role'].includes(x.grantee));
    check('no client role holds any privilege on supplier_bill_void_commands',
      clientHolders.length === 0, clientHolders);
    const rls = await c.query(`select relrowsecurity from pg_class where oid='public.supplier_bill_void_commands'::regclass`);
    check('RLS is enabled on supplier_bill_void_commands', rls.rows[0].relrowsecurity === true);
  }

  // ── the migration's own post-check, exercised as a unit ──────────────────
  {
    const migration = fs.readFileSync(path.join(MIG_DIR, '20270210000000_void_supplier_bill_command.sql'), 'utf8');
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

    await expectRaise('post-check: anon EXECUTE on void_supplier_bill is caught',
      'grant execute on function public.void_supplier_bill(uuid,text,text,text,date) to anon',
      'revoke execute on function public.void_supplier_bill(uuid,text,text,text,date) from anon');
    await expectRaise('post-check: anon EXECUTE on supplier_bill_void_eligibility is caught',
      'grant execute on function public.supplier_bill_void_eligibility(uuid) to anon',
      'revoke execute on function public.supplier_bill_void_eligibility(uuid) from anon');
    await expectRaise('post-check: a withdrawn authenticated grant is caught',
      'revoke execute on function public.supplier_bill_void_eligibility(uuid) from authenticated',
      'grant execute on function public.supplier_bill_void_eligibility(uuid) to authenticated');
    await expectRaise('post-check: a client SELECT on supplier_bill_void_commands is caught',
      'grant select on public.supplier_bill_void_commands to authenticated',
      'revoke select on public.supplier_bill_void_commands from authenticated');
    await expectRaise('post-check: RLS switched off is caught',
      'alter table public.supplier_bill_void_commands disable row level security',
      'alter table public.supplier_bill_void_commands enable row level security');

    check('post-check: the repaired state passes again', (await runBlock()) === '');
  }

  // ── fixture ──────────────────────────────────────────────────────────────
  const U = {
    owner: '22222222-2222-2222-2222-222222222201',
    admin: '22222222-2222-2222-2222-222222222202',
    accountant: '22222222-2222-2222-2222-222222222203',
    viewer: '22222222-2222-2222-2222-222222222204',
    outsider: '22222222-2222-2222-2222-222222222205',
  };
  for (const uid of Object.values(U)) {
    await c.query(`insert into auth.users (id, email) values ($1,$2) on conflict do nothing`, [uid, `${uid}@example.test`]);
  }
  const mkBiz = async (name) => (await c.query(
    `insert into public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered)
     values ($1,'MWK','mw','1','1','1','01-01','Africa/Blantyre',true) returning id`, [name])).rows[0].id;

  const BIZ = await mkBiz('Bill Void Test Co');
  const OTHER = await mkBiz('Bill Void Other Co');
  for (const [uid, role] of [[U.owner,'owner'],[U.admin,'admin'],[U.accountant,'accountant'],[U.viewer,'viewer']]) {
    await c.query(`insert into public.business_users (business_id,user_id,role,is_active) values ($1,$2,$3,true)`, [BIZ, uid, role]);
  }
  await c.query(`insert into public.business_users (business_id,user_id,role,is_active) values ($1,$2,'owner',true)`, [OTHER, U.outsider]);

  const LOC = (await c.query(`insert into public.inventory_locations (business_id,name,is_default) values ($1,'Main',true) returning id`, [BIZ])).rows[0].id;
  const LOC2 = (await c.query(`insert into public.inventory_locations (business_id,name,is_default) values ($1,'Second',false) returning id`, [BIZ])).rows[0].id;
  const SUPPLIER = (await c.query(
    `insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt) values ($1,'Test Supplier','supplier',true,false) returning id`, [BIZ])).rows[0].id;
  const mkProduct = async (name, sku, track) => (await c.query(
    `insert into public.products (business_id,name,sku,currency,product_type,purchase_price,sale_price,
       purchase_tax_code,sales_tax_code,track_inventory)
     values ($1,$2,$3,'MWK','goods',10,15,'none','none',$4) returning id`, [BIZ,name,sku,track])).rows[0].id;

  // Accounts the command mirrors: 1141 inventory, 2111 creditors, 1110 cash,
  // 1135 VAT input.
  const acct = async (code, name, type, normal) => (await c.query(
    `insert into public.accounts
       (business_id, code, name, account_type, currency, normal_balance,
        is_bank_account, is_group, is_system, opening_balance, is_active)
     values ($1,$2,$3,$4,'MWK',$5,false,false,false,0,true) returning id`,
    [BIZ, code, name, type, normal])).rows[0].id;
  for (const [code, name, type, normal] of [
    ['1141','Inventory','asset','debit'], ['2111','Trade Creditors','liability','credit'],
    ['1110','Cash','asset','debit'], ['1135','VAT Input','asset','debit'],
    ['5100','Cost of Sales','expense','debit'],
  ]) { await acct(code, name, type, normal); }

  const acctId = async (code) => (await c.query(
    `select id from public.accounts where business_id=$1 and code=$2`, [BIZ, code])).rows[0].id;

  const one = async (sql, params) => (await c.query(sql, params)).rows[0];

  /**
   * Build a supplier bill exactly as the app does: the purchase journal debits
   * inventory (and VAT input) and credits creditors, then a positive
   * source_type 'expense' stock movement brings the goods in.
   */
  const mkBill = async ({
    paid = false, withPaymentRow = false,
    type = 'bill', qty = 10, cost = 10, vat = 0,
    stock = true, consume = 0, transfer = false, stockShort = 0, noJournal = false,
  }) => {
    const subtotal = qty * cost;
    const total = subtotal + vat;
    const bill = (await c.query(
      `insert into public.expenses
         (business_id, expense_number, expense_type, status, contact_id, expense_date, due_date,
          currency, exchange_rate, subtotal, vat_amount, wht_amount, total_amount, amount_paid,
          ap_account_id, notes, branch_id, client_key)
       values ($1,$2,$3,$4,$5,current_date,current_date,'MWK',1,$6,$7,0,$8,$9,$10,'fixture',null,gen_random_uuid())
       returning *`,
      [BIZ, (type === 'receipt' ? 'RCT-' : 'BILL-') + Math.random().toString(36).slice(2, 8),
       type, (paid || type === 'receipt') ? 'paid' : 'approved',
       SUPPLIER, subtotal, vat, total, (paid || type === 'receipt') ? total : 0,
       await acctId('2111')])).rows[0];

    const lines = [
      { account_id: await acctId('1141'), is_debit: true, amount: subtotal, amount_base: subtotal, description: 'Inventory' },
    ];
    if (vat > 0.005) {
      lines.push({ account_id: await acctId('1135'), is_debit: true, amount: vat, amount_base: vat, description: 'VAT input' });
    }
    // A bill credits creditors and settles later. A receipt is cash spent at the
    // point of entry: its ONE journal credits cash, so mirroring it reverses the
    // spend and the cash in the same posting. That difference is the whole of
    // the Quick Expense shape.
    const isReceipt = type === 'receipt';
    lines.push({
      account_id: await acctId(isReceipt ? '1110' : '2111'),
      is_debit: false, amount: total, amount_base: total,
      description: isReceipt ? 'Cash paid' : 'Creditors',
    });

    const purchase = noJournal ? null : (await c.query(
      `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'expense',$4,'MWK',1,null,null,$5::jsonb) as id`,
      [BIZ, 'purchase:' + bill.id, 'Supplier bill ' + bill.expense_number, bill.id, JSON.stringify(lines)])).rows[0].id;

    if (purchase) {
      await c.query(`update public.expenses set journal_entry_id=$2 where id=$1`, [bill.id, purchase]);
      // Reflect the update on the returned row: callers link on this, and a null
      // here makes a link guard look absent.
      bill.journal_entry_id = purchase;
    }

    if (paid && type !== 'receipt') {
      await c.query(
        `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'expense_payment',$4,'MWK',1,null,null,$5::jsonb)`,
        [BIZ, 'billpay:' + bill.id, 'Payment ' + bill.expense_number, bill.id,
         JSON.stringify([
           { account_id: await acctId('2111'), is_debit: true, amount: total, amount_base: total, description: 'Creditors' },
           { account_id: await acctId('1110'), is_debit: false, amount: total, amount_base: total, description: 'Cash' },
         ])]);

      if (withPaymentRow) {
        await c.query(
          `insert into public.expense_payments
             (business_id, expense_id, payment_date, amount, currency, exchange_rate, payment_method,
              rate_is_stale, functional_amount, functional_currency)
           values ($1,$2,current_date,$3,'MWK',1,'cash',false,$3,'MWK')`,
          [BIZ, bill.id, total]);
      }
    }

    if (stock) {
      const product = await mkProduct('Bill Widget ' + Math.random().toString(36).slice(2, 6), 'BW-' + Math.random().toString(36).slice(2, 7), true);
      // Deliberately do NOT pre-seed inventory_balances: the stock movement
      // below fires trg_stock_movements_apply_inventory_balance, which creates
      // the row. Pre-seeding as well would double-count and would model a state
      // production never reaches -- which is how a fixture proves a rule that
      // does not hold.
      await c.query(
        `insert into public.stock_movements
           (business_id, product_id, location_id, movement_type, quantity, unit_cost, movement_date,
            source_type, source_id, reference)
         values ($1,$2,$3,'purchase',$4,$5,current_date,'expense',${SRC_ID},$7)`,
        [BIZ, product, LOC, qty, cost, bill.id, bill.id]);

      if (consume > 0) {
        await c.query(
          `insert into public.stock_movements
             (business_id, product_id, location_id, movement_type, quantity, unit_cost, movement_date,
              source_type, source_id, reference)
           values ($1,$2,$3,'sale',$4,$5,current_date,'invoice',${SRC_ID},'Sale drew on this stock')`,
          [BIZ, product, LOC, -consume, cost, bill.id]);
      }
      if (transfer) {
        // Dated after the receipt: a transfer that happened before the bill
        // arrived cannot have moved this bill's stock.
        await c.query(
          `insert into public.stock_movements
             (business_id, product_id, location_id, movement_type, quantity, unit_cost, movement_date,
              source_type, source_id, reference, created_at)
           values ($1,$2,$3,'transfer_out',$4,$5,current_date,'stock_transfer',${SRC_ID},'Moved out', now() + interval '1 second')`,
          [BIZ, product, LOC, -qty, cost, bill.id]);
      }
      if (stockShort > 0) {
        await c.query(
          `insert into public.inventory_balances
             (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost)
           values ($1,$2,$3,$4,0,$5)
           on conflict (business_id, product_id, location_id)
           do update set quantity_on_hand = public.inventory_balances.quantity_on_hand - $4`,
          [BIZ, product, LOC, stockShort, cost]).catch(() => {});
      }
      return { bill, purchase, product };
    }
    return { bill, purchase, product: null };
  };


  const counts = async () => one(`
    select (select count(*)::int from public.journal_entries where business_id=$1) je,
           (select count(*)::int from public.stock_movements where business_id=$1) sm,
           (select count(*)::int from public.audit_log where business_id=$1) al,
           (select count(*)::int from public.audit_log
             where business_id=$1 and event_type='supplier_bill.voided') own_audit,
           (select count(*)::int from public.supplier_bill_void_commands where business_id=$1) svc,
           (select count(*)::int from public.expenses where business_id=$1 and status='void') voided`, [BIZ]);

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

  // ═══════════════════════════════════════════════════════════════════════════
  // 20270216000000 — the shared cash rule, and one live entry per role.
  //
  // The gate used to answer three questions with `ORDER BY entry_date,
  // created_at LIMIT 1` over a filter that let status='reversed' through, and
  // it decided "is this cash?" with `is_bank_account OR code LIKE '11%'`.
  // Production carries BOTH a 'posted' entry and its 'reversed' original on
  // real documents, so the first defect is a live one, not a theoretical one.
  // ═══════════════════════════════════════════════════════════════════════════

  const eligOf = async (billId) => asRole('authenticated', U.owner,
    () => one(`select * from public.supplier_bill_void_eligibility($1)`, [billId]));

  /**
   * Reverse an entry the way the journal screen does.
   *
   * reverse_journal_entry(p_original_id, p_entry_number, p_reversal_date,
   * p_reason): it sets the ORIGINAL to 'reversed' and posts a mirror carrying
   * its own generated number. The mirror is tagged with the ORIGINAL's
   * source_type and source_id -- which is why a reversed expense document can
   * look like it has two 'expense' entries on it.
   */
  const reverseEntry = async (entryId) => (await c.query(
    `select public.reverse_journal_entry($1, $2, current_date, 'resolver fixture') as out`,
    [entryId, 'REV-' + String(entryId).slice(0, 8)])).rows[0].out.reversalJournalEntryId;

  // ── A. The cash rule itself ────────────────────────────────────────────────
  //
  // Asserted directly against the helper, account by account, because the
  // observable difference in the gate depends on which account a fixture
  // chooses, and a fixture can only ever prove one of them.
  {
    const acctRow = async (code) => one(
      `select * from public.accounts where business_id=$1 and code=$2`, [BIZ, code]);
    // The row is taken from the table rather than round-tripped as a parameter,
    // so the helper is called on exactly the stored representation.
    const isCash = async (code) => (await one(
      `select ledgr_private._ledgr_is_cash_account(a) as v
         from public.accounts a where a.business_id=$1 and a.code=$2`, [BIZ, code])).v;

    // The four cash and mobile-money codes, plus any flagged bank account.
    for (const [code, name, normal] of [
      ['1110', 'Cash on Hand', 'debit'],
      ['1115', 'Petty Cash', 'debit'],
      ['1125', 'Airtel Money', 'debit'],
      ['1126', 'TNM Mpamba', 'debit'],
    ]) {
      if (!(await acctRow(code))) await acct(code, name, 'asset', normal);
      check(`cash rule: ${code} is a cash account`, await isCash(code) === true, code);
    }

    // 11% covers all of these, and none of them is a tender. This is the defect.
    for (const [code, name, type, normal] of [
      ['1100', 'Current Assets', 'asset', 'debit'],
      ['1120', 'Bank Accounts', 'asset', 'debit'],
      ['1131', 'Trade Debtors', 'asset', 'debit'],
      ['1132', 'Other Debtors', 'asset', 'debit'],
      ['1141', 'Inventories', 'asset', 'debit'],
      ['1150', 'Prepaid Expenses', 'asset', 'debit'],
      ['1160', 'Short-term Investments', 'asset', 'debit'],
    ]) {
      if (!(await acctRow(code))) await acct(code, name, type, normal);
      check(`cash rule: ${code} is NOT a cash account (though it starts 11)`,
        await isCash(code) === false, code);
    }

    // 1135 and 1141 already exist in this fixture as VAT input and inventory.
    check('cash rule: 1135 VAT input is not a cash account', await isCash('1135') === false);
    check('cash rule: 1141 inventory is not a cash account', await isCash('1141') === false);
    check('cash rule: 2111 creditors is not a cash account', await isCash('2111') === false);
    check('cash rule: 5100 cost of sales is not a cash account', await isCash('5100') === false);

    // A flagged EXPENSE account. Production carries 5121/5122 this way; the old
    // flag-only test in the invoice resolver accepted them as a tender.
    const expenseBank = (await c.query(
      `insert into public.accounts
         (business_id, code, name, account_type, currency, normal_balance,
          is_bank_account, is_group, is_system, opening_balance, is_active)
       values ($1,'5121','Card Fees Clearing','expense','MWK','debit',true,false,false,0,true)
       returning *`, [BIZ])).rows[0];
    check('cash rule: a flagged EXPENSE account is not a cash account',
      (await one(`select ledgr_private._ledgr_is_cash_account(a) as v
                    from public.accounts a where a.id=$1`, [expenseBank.id])).v === false);

    // A business-added bank account is caught by the flag, not by its code.
    const ownBank = (await c.query(
      `insert into public.accounts
         (business_id, code, name, account_type, currency, normal_balance,
          is_bank_account, is_group, is_system, opening_balance, is_active)
       values ($1,'1129','First Merchant Bank','asset','MWK','debit',true,false,false,0,true)
       returning *`, [BIZ])).rows[0];
    check('cash rule: a flagged asset account with an unlisted code IS cash',
      (await one(`select ledgr_private._ledgr_is_cash_account(a) as v
                    from public.accounts a where a.id=$1`, [ownBank.id])).v === true);
  }

  // ── B. The helper is private ───────────────────────────────────────────────
  {
    const anon = await asRole('anon', null,
      () => one(`select ledgr_private._ledgr_is_cash_account(a) as v from public.accounts a limit 1`));
    check('cash helper: anon cannot execute it', anon.ok === false,
      anon.ok ? 'it ran' : '');
    const authed = await asRole('authenticated', U.owner,
      () => one(`select ledgr_private._ledgr_is_cash_account(a) as v from public.accounts a limit 1`));
    check('cash helper: authenticated cannot execute it directly either', authed.ok === false,
      authed.ok ? 'it ran' : '');
  }

  // ── C. A RECEIPT that credits non-cash is refused ──────────────────────────
  //
  // This is the user-visible consequence of the rule. The old prefix test
  // admitted 1141, so this document was voidable and the void mirrored a
  // "settlement" that settled nothing.
  {
    const bill = (await c.query(
      `insert into public.expenses
         (business_id, expense_number, expense_type, status, contact_id, expense_date, due_date,
          currency, exchange_rate, subtotal, vat_amount, wht_amount, total_amount, amount_paid,
          ap_account_id, notes, branch_id, client_key)
       values ($1,'RCT-NONCASH','receipt','paid',$2,current_date,current_date,'MWK',1,100,0,0,100,100,
               $3,'fixture',null,gen_random_uuid())
       returning *`, [BIZ, SUPPLIER, await acctId('2111')])).rows[0];

    // Debit the expense, credit INVENTORY. Nonsense as a settlement, and
    // exactly what `code LIKE '11%'` let through.
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'noncash:'||$2,current_date,'Non-cash receipt','expense',$3,'MWK',1,null,null,$4::jsonb)`,
      [BIZ, bill.id, bill.id, JSON.stringify([
        { account_id: await acctId('5100'), is_debit: true, amount: 100, amount_base: 100 },
        { account_id: await acctId('1141'), is_debit: false, amount: 100, amount_base: 100 },
      ])]);

    const before = await counts();
    const e = await eligOf(bill.id);
    check('receipt crediting inventory: refused', e.ok && e.out.eligible === false,
      e.ok ? e.out.refusal_code : e.error.message);
    check('receipt crediting inventory: refused as receipt_no_settlement',
      e.ok && e.out.shape === 'receipt_no_settlement', e.ok && e.out.shape);
    check('receipt crediting inventory: the message says what is wrong',
      e.ok && /cash or bank/.test(e.out.refusal_message || ''), e.ok && e.out.refusal_message);

    const cmd = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_supplier_bill($1,'noncash-key','entered_in_error','x',current_date)`, [bill.id]), true);
    check('receipt crediting inventory: the command refuses too', cmd.ok === false);
    check('receipt crediting inventory: the refusal wrote nothing',
      JSON.stringify(before) === JSON.stringify(await counts()));
  }

  // ── D. A RECEIPT that credits real cash is still eligible ─────────────────
  //
  // The control for C. Without it, C would pass for a gate that refuses
  // everything.
  {
    const bill = (await c.query(
      `insert into public.expenses
         (business_id, expense_number, expense_type, status, contact_id, expense_date, due_date,
          currency, exchange_rate, subtotal, vat_amount, wht_amount, total_amount, amount_paid,
          ap_account_id, notes, branch_id, client_key)
       values ($1,'RCT-CASH','receipt','paid',$2,current_date,current_date,'MWK',1,100,0,0,100,100,
               $3,'fixture',null,gen_random_uuid())
       returning *`, [BIZ, SUPPLIER, await acctId('2111')])).rows[0];
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'cash:'||$2,current_date,'Cash receipt','expense',$3,'MWK',1,null,null,$4::jsonb)`,
      [BIZ, bill.id, bill.id, JSON.stringify([
        { account_id: await acctId('5100'), is_debit: true, amount: 100, amount_base: 100 },
        { account_id: await acctId('1110'), is_debit: false, amount: 100, amount_base: 100 },
      ])]);
    const e = await eligOf(bill.id);
    check('receipt crediting cash: still eligible', e.ok && e.out.eligible === true,
      e.ok ? e.out.refusal_code : e.error.message);

    // And the same document settled through mobile money, a code the flag-only
    // rule in the invoice resolver used to reject.
    const mpesa = (await c.query(
      `insert into public.expenses
         (business_id, expense_number, expense_type, status, contact_id, expense_date, due_date,
          currency, exchange_rate, subtotal, vat_amount, wht_amount, total_amount, amount_paid,
          ap_account_id, notes, branch_id, client_key)
       values ($1,'RCT-AIRTEL','receipt','paid',$2,current_date,current_date,'MWK',1,100,0,0,100,100,
               $3,'fixture',null,gen_random_uuid())
       returning *`, [BIZ, SUPPLIER, await acctId('2111')])).rows[0];
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'airtel:'||$2,current_date,'Airtel receipt','expense',$3,'MWK',1,null,null,$4::jsonb)`,
      [BIZ, mpesa.id, mpesa.id, JSON.stringify([
        { account_id: await acctId('5100'), is_debit: true, amount: 100, amount_base: 100 },
        { account_id: await acctId('1125'), is_debit: false, amount: 100, amount_base: 100 },
      ])]);
    const em = await eligOf(mpesa.id);
    check('receipt crediting Airtel Money 1125: eligible', em.ok && em.out.eligible === true,
      em.ok ? em.out.refusal_code : em.error.message);
  }

  // ── E. A REVERSED original never resolves as the purchase ────────────────
  //
  // The defect in one fixture: a live purchase and its reversed original both
  // exist, dated so that the OLD code picked the reversed one (it ordered by
  // entry_date and did not exclude 'reversed'). The gate must now resolve the
  // live entry, and the void must mirror the live entry only.
  {
    const { bill, purchase } = await mkBill({ qty: 4, cost: 25, stock: false });

    // A SECOND entry on the same document, dated EARLIER than the live purchase
    // and already reversed. The old gate ordered by entry_date over
    // status IN ('posted','reversed'), so it picked exactly this row and would
    // have mirrored an entry that had already been mirrored. The live purchase
    // is the one the gate must report.
    const stale = (await c.query(
      `select public._ledgr_post_entry_keyed($1,'stale:'||$2,current_date - 5,'Stale purchase','expense',$3,'MWK',1,null,null,$4::jsonb) as id`,
      [BIZ, bill.id, bill.id, JSON.stringify([
        { account_id: await acctId('1141'), is_debit: true, amount: 100, amount_base: 100 },
        { account_id: await acctId('2111'), is_debit: false, amount: 100, amount_base: 100 },
      ])])).rows[0].id;
    await c.query(`update public.journal_entries set status='reversed' where id=$1`, [stale]);

    // A live settlement, so the only thing under test is the purchase choice.
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'paid:'||$2,current_date,'Payment','expense_payment',$3,'MWK',1,null,null,$4::jsonb)`,
      [BIZ, bill.id, bill.id, JSON.stringify([
        { account_id: await acctId('2111'), is_debit: true, amount: 100, amount_base: 100 },
        { account_id: await acctId('1110'), is_debit: false, amount: 100, amount_base: 100 },
      ])]);

    const e = await eligOf(bill.id);
    check('reversed purchase: the gate resolves the live purchase',
      e.ok && e.out.purchase_entry_id === purchase,
      e.ok ? `${e.out.purchase_entry_id} (live ${purchase} / reversed ${stale})` : e.error.message);
    check('reversed purchase: it does not resolve the reversed original',
      e.ok && e.out.purchase_entry_id !== stale, e.ok && e.out.purchase_entry_id);
    check('reversed purchase: one reversed + one live is not ambiguous',
      e.ok && e.out.shape !== 'ambiguous_purchase', e.ok && e.out.shape);
  }


  // ── F. Two live purchase journals are refused, not silently one ──────────
  {
    const { bill } = await mkBill({ qty: 2, cost: 10, stock: false });
    // A second live purchase-tagged entry on the same document.
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'second:'||$2,current_date,'Second purchase','expense',$3,'MWK',1,null,null,$4::jsonb)`,
      [BIZ, bill.id, bill.id, JSON.stringify([
        { account_id: await acctId('1141'), is_debit: true, amount: 20, amount_base: 20 },
        { account_id: await acctId('2111'), is_debit: false, amount: 20, amount_base: 20 },
      ])]);

    const before = await counts();
    const e = await eligOf(bill.id);
    check('two live purchases: refused', e.ok && e.out.eligible === false,
      e.ok ? e.out.refusal_code : e.error.message);
    check('two live purchases: refused as reconciliation/ambiguous_purchase',
      e.ok && e.out.refusal_code === 'void_supplier_bill:reconciliation'
        && e.out.shape === 'ambiguous_purchase',
      e.ok ? `${e.out.refusal_code}/${e.out.shape}` : '');
    check('two live purchases: the message counts them',
      e.ok && /\b2 live purchase journals\b/.test(e.out.refusal_message || ''),
      e.ok && e.out.refusal_message);

    const cmd = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_supplier_bill($1,'ambig-p-1','entered_in_error','x',current_date)`, [bill.id]), true);
    check('two live purchases: the command refuses too', cmd.ok === false);
    check('two live purchases: the refusal wrote nothing',
      JSON.stringify(before) === JSON.stringify(await counts()));
  }

  // ── G. Two live settlements are refused, not silently one ────────────────
  {
    const { bill } = await mkBill({ paid: true, qty: 3, cost: 10, stock: false });
    // mkBill already posted one 'expense_payment' settlement. Add a second.
    await c.query(
      `select public._ledgr_post_entry_keyed($1,'second-pay:'||$2,current_date,'Second payment','expense_payment',$3,'MWK',1,null,null,$4::jsonb)`,
      [BIZ, bill.id, bill.id, JSON.stringify([
        { account_id: await acctId('2111'), is_debit: true, amount: 30, amount_base: 30 },
        { account_id: await acctId('1110'), is_debit: false, amount: 30, amount_base: 30 },
      ])]);

    const e = await eligOf(bill.id);
    check('two live settlements: refused as ambiguous_payment',
      e.ok && e.out.refusal_code === 'void_supplier_bill:reconciliation'
        && e.out.shape === 'ambiguous_payment',
      e.ok ? `${e.out.refusal_code}/${e.out.shape}` : e.error.message);
    check('two live settlements: the message counts them',
      e.ok && /\b2 live payment journals\b/.test(e.out.refusal_message || ''),
      e.ok && e.out.refusal_message);
  }

  // ── H. A reversed settlement does not count as a live one ─────────────────
  //
  // The mirror image of F: a paid bill whose settlement was reversed, plus an
  // unreversed second settlement, must resolve the second one and not refuse.
  {
    const { bill } = await mkBill({ paid: true, qty: 5, cost: 10, stock: false });
    const first = one(`select id from public.journal_entries
                        where business_id=$1 and source_id::text=$2
                          and source_type='expense_payment' order by created_at limit 1`,
                       [BIZ, bill.id]);
    const f = await first;
    await c.query(`update public.journal_entries set status='reversed' where id=$1`, [f.id]);
    const second = (await c.query(
      `select public._ledgr_post_entry_keyed($1,'repay:'||$2,current_date + 1,'Replacement payment','expense_payment',$3,'MWK',1,null,null,$4::jsonb) as id`,
      [BIZ, bill.id, bill.id, JSON.stringify([
        { account_id: await acctId('2111'), is_debit: true, amount: 50, amount_base: 50 },
        { account_id: await acctId('1110'), is_debit: false, amount: 50, amount_base: 50 },
      ])])).rows[0].id;

    const e = await eligOf(bill.id);
    check('one reversed + one live settlement: eligible', e.ok && e.out.eligible === true,
      e.ok ? `${e.out.refusal_code}/${e.out.shape}` : e.error.message);
    check('one reversed + one live settlement: resolves the live one',
      e.ok && e.out.payment_entry_id === second, e.ok && e.out.payment_entry_id);
  }

  // ── I. The end-to-end shape still voids and nets to zero ──────────────────
  //
  // The resolver change must not break the flow it guards.
  {
    const { bill, purchase } = await mkBill({ type: 'receipt', qty: 2, cost: 10, stock: false });
    const before = await counts();
    const r = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_supplier_bill($1,'e2e-cash','entered_in_error','Wrong shop',current_date)`, [bill.id]), true);
    check('e2e receipt: the command succeeds', r.ok, r.ok ? '' : r.error && r.error.message);
    if (r.ok) {
      check('e2e receipt: one mirror', r.out.purchase_mirror_entry_id !== null);
      check('e2e receipt: no payment mirror', r.out.payment_mirror_entry_id === null);
      // The mirror is the exact opposite of the purchase, so every account in
      // the pair nets to zero across the two entries.
      const nets = await c.query(
        `select a.code, sum(case when jl.is_debit then jl.amount else -jl.amount end) as net
           from public.journal_lines jl
           join public.accounts a on a.id = jl.account_id
          where jl.journal_entry_id in ($1, $2)
          group by a.code having sum(case when jl.is_debit then jl.amount else -jl.amount end) <> 0`,
        [purchase, r.out.purchase_mirror_entry_id]);
      check('e2e receipt: every account nets to zero across purchase and mirror',
        nets.rows.length === 0, JSON.stringify(nets.rows));
      const after = await counts();
      check('e2e receipt: exactly one new journal', after.je === before.je + 1,
        `${before.je} -> ${after.je}`);
    }
  }

  // ── J. Authority and isolation are unchanged ─────────────────────────────
  {
    const { bill } = await mkBill({ stock: false });
    const outsider = await asRole('authenticated', U.outsider,
      () => one(`select * from public.supplier_bill_void_eligibility($1)`, [bill.id]));
    const random = await asRole('authenticated', U.outsider,
      () => one(`select * from public.supplier_bill_void_eligibility(gen_random_uuid())`));
    check('resolver: cross-organisation output stays byte-identical',
      outsider.ok && random.ok && JSON.stringify(outsider.out) === JSON.stringify(random.out),
      outsider.ok ? '' : outsider.error.message);

    const viewer = await asRole('authenticated', U.viewer,
      () => one(`select * from public.supplier_bill_void_eligibility($1)`, [bill.id]));
    check('resolver: a viewer is still refused by authority',
      viewer.ok && viewer.out.refusal_code === 'void_supplier_bill:authority',
      viewer.ok ? viewer.out.refusal_code : viewer.error.message);
  }

  // ── J2. already_void takes precedence over journal resolution ─────────────
  //
  // Measured on production, pinned here. A Quick Expense receipt on production
  // can end up with its journal at 'reversed' -- 69 such receipts exist -- and
  // the live-only resolver therefore finds ZERO live journals on them, where the
  // old `status IN ('posted','reversed')` filter found exactly one.
  //
  // All 68 of the affected documents are already 'void'. The difference is
  // invisible ONLY because the gate refuses `already_void` before it looks at
  // journals. If that ordering were ever reversed -- by a refactor, or by moving
  // the status check below the resolver -- those documents would start
  // reporting `missing_purchase` / a missing settlement, i.e. "contact support"
  // about a wrongly-diagnosed ledger, instead of the truth.
  //
  // The state is built directly rather than through reverse_journal_entry:
  // that RPC now refuses to reverse any expense-linked journal on its own
  // (is_journal_entry_document_controlled), so it can no longer produce this
  // shape. What is pinned here is the GATE's precedence, which is independent
  // of how the state arose.
  {
    const { bill, purchase } = await mkBill({ qty: 3, cost: 10, stock: false });

    // The production shape: no live journal left, document already void.
    await c.query(`update public.journal_entries set status='reversed' where id=$1`, [purchase]);
    await c.query(`update public.expenses set status='void' where id=$1`, [bill.id]);

    const liveCount = await one(
      `select count(*)::int as n from public.journal_entries je
        where je.business_id=$1 and je.source_id::text=$2
          and je.source_type='expense' and je.status::text='posted'
          and not exists (select 1 from public.supplier_bill_void_commands c
                           where c.business_id=$1 and c.expense_id=$2::uuid
                             and (c.purchase_mirror_entry_id=je.id
                                  or c.payment_mirror_entry_id=je.id))`,
      [BIZ, bill.id]);
    check('already_void precedence: the live-only rule finds NO live purchase journal',
      liveCount.n === 0, `found ${liveCount.n}`);
    check('already_void precedence: the old filter would have found one',
      (await one(`select count(*)::int as n from public.journal_entries
                   where business_id=$1 and source_id::text=$2
                     and source_type='expense' and status::text in ('posted','reversed')`,
        [BIZ, bill.id])).n === 1);

    // …and the gate still says already_void, with that message, not "missing".
    const e = await eligOf(bill.id);
    check('already_void precedence: refusal code is already_void',
      e.ok && e.out.refusal_code === 'void_supplier_bill:already_void',
      e.ok ? e.out.refusal_code : e.error.message);
    check('already_void precedence: NOT reported as a missing or ambiguous journal',
      e.ok && e.out.refusal_code !== 'void_supplier_bill:reconciliation',
      e.ok && e.out.refusal_code);
    check('already_void precedence: the message is the one the user sees',
      e.ok && e.out.refusal_message === 'This bill is already void.',
      e.ok && e.out.refusal_message);
    check('already_void precedence: no shape is reported',
      e.ok && e.out.shape === null, e.ok && e.out.shape);

    // The command agrees with the gate, and writes nothing.
    const beforeCmd = await one(`select count(*)::int as n from public.journal_entries where business_id=$1`, [BIZ]);
    const c2 = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_supplier_bill($1,'void-second','entered_in_error','x',current_date)`,
        [bill.id]), true);
    check('already_void precedence: the command refuses a fresh key', c2.ok === false);
    const afterCmd = await one(`select count(*)::int as n from public.journal_entries where business_id=$1`, [BIZ]);
    check('already_void precedence: the refused replay posted nothing',
      beforeCmd.n === afterCmd.n, `${beforeCmd.n} -> ${afterCmd.n}`);
  }



  // ── K. The post-check block, and six injected breaks that must raise ─────
  //
  // Matches on code rather than prose: comments are stripped before matching,
  // and each break rewrites a whole construct, so a marker surviving in a
  // comment or an alias cannot keep the check green.
  {
    // Bodies in this migration were reproduced from pg_get_functiondef, so they
    // are tagged $function$ rather than $$. The extractor matches whichever tag
    // closes the block, so a break cannot pass by failing to find its target.
    const bodyOf = (source, header) => {
      const i = source.indexOf(header);
      if (i < 0) return '';
      const open = source.indexOf('AS $', i);
      // The tag INCLUDES both dollars ($function$), and the body starts after it.
      const tag = source.slice(open + 3, source.indexOf('$', open + 4) + 1);
      const bodyStart = open + 3 + tag.length;
      const end = source.indexOf(tag, bodyStart);
      // The body's own terminator is the tag plus ';', which the slice keeps.
      return source.slice(i, end + tag.length) + ';';
    };

    const migPath = path.join(MIG_DIR, '20270216000000_void_supplier_bill_resolver.sql');
    const migSource = fs.readFileSync(migPath, 'utf8');
    check('post-check block is present in the migration',
      migSource.includes('DO $postcheck$') && migSource.includes('$postcheck$;'));

    const postcheck = migSource.slice(migSource.indexOf('DO $postcheck$'));
    const breakAndExpectRaise = async (label, transform, expectFragment) => {
      const broken = transform(postcheck);
      check(`${label}: the break changed the block`, broken !== postcheck);
      let raised = null;
      try { await c.query(broken); } catch (e) { raised = e.message; }
      check(`${label}: the post-check raises`, raised !== null, raised === null ? 'it did not raise' : '');
      if (raised) {
        check(`${label}: it names the right defect`, raised.includes(expectFragment),
          raised.slice(0, 120));
      }
    };

    // 1. The helper stops requiring an asset account.
    await breakAndExpectRaise('break: cash helper without the asset test',
      (b) => {
        const helperSql = fs.readFileSync(migPath, 'utf8');
        return bodyOf(helperSql, 'CREATE OR REPLACE FUNCTION ledgr_private._ledgr_is_cash_account')
          .replace("p_account.account_type::text = 'asset'", "true") + '\n' + b;
      },
      'the cash helper is not the documented rule');

    // 2. The invoice resolver goes back to the asset-shape receipt test.
    await breakAndExpectRaise('break: invoice resolver back to the asset-shape test',
      (b) => bodyOf(fs.readFileSync(migPath, 'utf8'),
        'CREATE OR REPLACE FUNCTION public._ledgr_invoice_void_journals')
        .replace('ledgr_private._ledgr_is_cash_account(a)',
          "a.account_type::text = 'asset' AND a.code NOT IN ('1131','1141')") + '\n' + b,
      'the invoice resolver does not use the shared cash rule');

    // 3. The gate goes back to the 11% prefix.
    await breakAndExpectRaise('break: gate back to the 11% prefix',
      (b) => {
        return bodyOf(fs.readFileSync(migPath, 'utf8'),
          'CREATE OR REPLACE FUNCTION public.supplier_bill_void_eligibility').replace('ledgr_private._ledgr_is_cash_account(a)',
          "(a.is_bank_account OR a.code LIKE '11%')") + '\n' + b;
      },
      'the supplier-bill gate does not use the shared cash rule');

    // 4. The gate picks a purchase with ORDER BY ... LIMIT 1 again.
    await breakAndExpectRaise('break: gate orders purchases and takes the first',
      (b) => {
        return bodyOf(fs.readFileSync(migPath, 'utf8'),
          'CREATE OR REPLACE FUNCTION public.supplier_bill_void_eligibility').replace(
          'SELECT count(*)::integer, (array_agg(id ORDER BY id))[1]\n    INTO v_purchase_n, v_purchase\n    FROM live;',
          "SELECT 1, e.id INTO v_purchase_n, v_purchase\n      FROM public.journal_entries e\n     WHERE e.business_id = v_bill.business_id\n     ORDER BY e.entry_date, e.created_at\n     LIMIT 1;",
        ) + '\n' + b;
      },
      'the gate still orders journal candidates and takes the first');

    // 5. The gate loses its ambiguity refusal for the purchase.
    await breakAndExpectRaise('break: gate cannot report an ambiguous purchase',
      (b) => {
        return bodyOf(fs.readFileSync(migPath, 'utf8'),
          'CREATE OR REPLACE FUNCTION public.supplier_bill_void_eligibility').replace("'ambiguous_purchase'::text", "'unpaid'::text") + '\n' + b;
      },
      'the gate cannot report more than one live purchase');

    // 6. The gate treats a reversed journal as live again.
    await breakAndExpectRaise('break: gate counts reversed entries as live',
      (b) => {
        return bodyOf(fs.readFileSync(migPath, 'utf8'),
          'CREATE OR REPLACE FUNCTION public.supplier_bill_void_eligibility').replace(
          "AND e.status::text = 'posted'\n     AND coalesce(e.source_type, '') <> 'reversal';",
          "AND e.status::text IN ('posted', 'reversed');",
        ).replace("WHEN e.status::text <> 'posted' THEN 'not_posted'",
          "WHEN e.status::text = 'nope' THEN 'not_posted'") + '\n' + b;
      },
      'the gate still treats a reversed journal as live');

    // 7. The private helper is granted to authenticated.
    {
      let raised = null;
      await c.query('begin');
      await c.query('grant execute on function ledgr_private._ledgr_is_cash_account(public.accounts) to authenticated');
      // On failure the transaction aborts, so the post-check must run INSIDE it.
      try { await c.query(postcheck); } catch (e) { raised = e.message; }
      await c.query('rollback');
      check('break: a granted private helper is caught',
        raised !== null && raised.includes('the private helper is reachable by authenticated'),
        raised === null ? 'it did not raise' : raised.slice(0, 120));
    }

    // 8. The repaired state passes.
    {
      let raised = null;
      try { await c.query(postcheck); } catch (e) { raised = e.message; }
      check('post-check: the repaired state passes', raised === null, raised || '');
    }
  }

  // ── L. The one-shot end-to-end void still works, and the replay is a no-op ─
  {
    const { bill } = await mkBill({ qty: 1, cost: 100, stock: false });
    const r1 = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_supplier_bill($1,'replay-key','entered_in_error','Same key',current_date)`, [bill.id]), true);
    const mid = await counts();
    const r2 = await asRole('authenticated', U.owner,
      () => one(`select * from public.void_supplier_bill($1,'replay-key','entered_in_error','Same key',current_date)`, [bill.id]), true);
    const end = await counts();
    check('replay: first call succeeds', r1.ok, r1.ok ? '' : r1.error && r1.error.message);
    check('replay: second call reports already_processed',
      r2.ok && r2.out.already_processed === true, r2.ok ? r2.out.already_processed : '');
    check('replay: nothing was written a second time',
      JSON.stringify(mid) === JSON.stringify(end), `${JSON.stringify(mid)} vs ${JSON.stringify(end)}`);
  }

  console.log(`VOID SUPPLIER BILL RESOLVER TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  // Both connections must be closed before the server is stopped. Leaving one
  // open makes pg_ctl's fast shutdown raise FATAL 57P01 at a still-connected
  // client, which aborts the process AFTER a full pass and reports the port as
  // a setup failure with every assertion behind it green.
  await c2.end();
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
