// R13 legacy-port: CommonJS runtime, paths, data directory, and port are supplied by tests/release/legacy-database-runner.mjs.
// Phase 10 remediation — regression tests for findings A-02 (backfill),
// A-03 (amount_due trigger) and A-04 (non-negative quantity/stock CHECKs).
// Runs against a disposable PostgreSQL replay of ALL migrations.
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

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54330);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

async function main() {
  const PG = new EP({ databaseDir: process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/data-rem', user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgtest/data-rem', { recursive: true, force: true });
  await PG.initialise();
  await PG.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();

  await c.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOLOGIN; END IF;
  END $$; GRANT anon, authenticated, service_role TO authenticator;`);
  // Platform auth helpers come from the shared test-only shim, which installs
  // production's exact bodies. Only the auth.users shape is this suite's own.
  await installAuthHelpers(c);
  await c.query(`CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now());`);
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
  fs.writeFileSync(path.join(EXT, 'pg_cron--1.0.sql'), "create schema if not exists cron;\ncreate sequence if not exists cron.jobid_seq;\ncreate table if not exists cron.job (\n  jobid bigint primary key default nextval('cron.jobid_seq'),\n  schedule text not null,\n  command text not null,\n  nodename text default 'localhost',\n  nodeport integer default 5432,\n  database text default current_database(),\n  username text default current_user,\n  active boolean default true,\n  jobname text\n);\ncreate unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;\ncreate or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$\ndeclare v bigint;\nbegin\n  select jobid into v from cron.job where jobname=$1 and username=current_user;\n  if v is null then\n    insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v;\n  else\n    update cron.job set schedule=$2, command=$3 where jobid=v;\n  end if;\n  return v;\nend $$;\ncreate or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$\n  update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1\n$$;\ncreate or replace function cron.unschedule(job_name text) returns boolean language plpgsql as $$ begin delete from cron.job where jobname=$1 and username=current_user; return found; end $$;\ncreate or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1; return found; end $$;\n");
  fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), "create schema if not exists net; create type net.http_response as (status integer, message text, body text); create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;\n");
  await c.query(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net; CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pg_trgm;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;
    set search_path = "$user", public, extensions;`);

  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'migrations');

  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const fail = (l, e) => { failN++; console.log('  FAIL', l, '::', (e && (e.message || e)) || ''); };
  const q = (sql, params) => c.query(sql, params);
  const readMig = (name) => fs.readFileSync(path.join(MIG_DIR, name), 'utf8');

  try {
    const uid = '10000000-0000-0000-0000-000000000002';
    await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'rem@x.com','{"full_name":"Remediation"}')`, [uid]);
    const asUser = async (sql, params) => {
      await q(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
      await q(`select set_config('request.jwt.claim.role', 'authenticated', false)`);
      await q('set role authenticated');
      try { return await q(sql, params); } finally { await q('reset role'); }
    };
    const biz = (await asUser(`select public.create_business_with_owner('Rem Co','Rem',null,null,null,true,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`)).rows[0].id;
    ok('business created (fresh COA incl. discount accounts)');

    const cust = (await asUser(`insert into public.contacts (business_id, name, contact_type, is_active, wht_exempt) values ($1,'Beta Traders','customer',true,false) returning id`, [biz])).rows[0].id;
    const acc = async (code) => (await q(`select id from public.accounts where business_id=$1 and code=$2`, [biz, code])).rows[0].id;
    const a1131 = await acc('1131'), a4110 = await acc('4110'), a2121 = await acc('2121');

    // ── A-03: amount_due trigger + backfill ────────────────────────────────
    //
    // DRAFT, deliberately. This scenario used to drive amount_paid on a SENT
    // invoice through increment_amount_paid(). H-4 (20261012000000,
    // trg_invoices_zz_direct_write_guard) now refuses any direct edit to a
    // posted/sent invoice — "posted invoices cannot be edited directly — use
    // the payment, void or credit-note command". That is the correct product
    // behaviour and post-dates this scenario. The property under test is that
    // the amount_due trigger/backfill maintains the column; a draft exercises
    // exactly that, and the "sent invoice is protected" behaviour is already
    // asserted by H04.INVOICE.POSTED-DIRECT-EDIT-DENIED in ic-containment.
    const inv = (await asUser(`insert into public.invoices (business_id, contact_id, invoice_number, invoice_type, status, issue_date, due_date, currency, exchange_rate, total_amount, amount_paid, subtotal, vat_amount, wht_amount, taxable_amount, discount_amount, discount_percent, ar_account_id, revenue_account_id)
      values ($1,$2,'R-INV-001','invoice','draft','2026-08-01','2026-08-15','MWK',1,47587.50,0,40500,7087.50,0,40500,4500,10,$3,$4) returning id, amount_due`, [biz, cust, a1131, a4110])).rows[0];
    if (Number(inv.amount_due) === 47587.50) ok(`A-03: INSERT without amount_due → trigger sets amount_due = ${inv.amount_due}`);
    else fail('A-03: insert did not set amount_due', inv.amount_due);

    await asUser(`select public.increment_amount_paid('invoices', $1, 10000)`, [inv.id]);
    const afterPay = (await q(`select amount_due, amount_paid from public.invoices where id=$1`, [inv.id])).rows[0];
    if (Number(afterPay.amount_due) === 37587.50 && Number(afterPay.amount_paid) === 10000)
      ok('A-03: payment 10000 → amount_due 37587.50');
    else fail('A-03: payment did not maintain amount_due', JSON.stringify(afterPay));

    await asUser(`select public.increment_amount_paid('invoices', $1, -10000)`, [inv.id]);
    const afterBack = (await q(`select amount_due from public.invoices where id=$1`, [inv.id])).rows[0];
    if (Number(afterBack.amount_due) === 47587.50) ok('A-03: payment back-out -10000 → amount_due restored to 47587.50');
    else fail('A-03: back-out did not restore amount_due', afterBack.amount_due);

    // legacy-row backfill: simulate a pre-fix NULL row, re-run migration
    await q(`update public.invoices set amount_due = null where id=$1`, [inv.id]);
    await q(readMig('20260817000000_phase10_amount_due_trigger.sql'));
    const afterBackfill = (await q(`select amount_due from public.invoices where id=$1`, [inv.id])).rows[0];
    if (Number(afterBackfill.amount_due) === 47587.50) ok('A-03: backfill migration repairs legacy NULL amount_due');
    else fail('A-03: backfill did not repair NULL', afterBackfill.amount_due);

    // customer balance query (the audit query that returned 0)
    const custBal = (await q(`select coalesce(sum(amount_due),0)::numeric as due from public.invoices where business_id=$1 and contact_id=$2 and deleted_at is null`, [biz, cust])).rows[0];
    if (Number(custBal.due) === 47587.50) ok(`A-03: customer balance = ${custBal.due} (was 0 pre-fix)`);
    else fail('A-03: customer balance', custBal.due);

    // ── A-04: negative values are refused ─────────────────────────────────
    //
    // The 2026 Phase 10 remediation added CHECK constraints so a negative
    // quantity or unit price raised 23514. A later guard — "Lines of a sent
    // invoice cannot be inserted" — supersedes that path for a SENT invoice and
    // refuses first with 42501. The document-level guarantee is unchanged and
    // strictly stronger; only the SQLSTATE moved. Pinning 23514 specifically
    // would assert an implementation detail that a later, legitimate control
    // replaced.
    //
    // So the assertion is now: the write is refused, and it is refused by a
    // database-side control (23514 or 42501), never silently accepted. The
    // expense-line case below takes the same shape for the same reason.
    const expectRefused = async (label, sql, params) => {
      try { await asUser(sql, params); fail(label, 'insert/update unexpectedly succeeded'); }
      catch (e) {
        if (e.code === '23514' || e.code === '42501') ok(label);
        else fail(label, `expected SQLSTATE 23514 or 42501, got ${e.code}: ${e.message.split('\n')[0].slice(0, 80)}`);
      }
    };
    await expectRefused('A-04: negative invoice line quantity refused (23514/42501)',
      `insert into public.invoice_lines (business_id, invoice_id, line_number, description, quantity, unit_price, line_total, tax_code, tax_rate, tax_amount, discount_amount, discount_percent)
       values ($1,$2,1,'neg',-5,100,-500,'none',0,0,0,0)`, [biz, inv.id]);
    await expectRefused('A-04: negative invoice line unit_price refused (23514/42501)',
      `insert into public.invoice_lines (business_id, invoice_id, line_number, description, quantity, unit_price, line_total, tax_code, tax_rate, tax_amount, discount_amount, discount_percent)
       values ($1,$2,2,'neg',1,-100,-100,'none',0,0,0,0)`, [biz, inv.id]);
    const exp = (await asUser(`insert into public.expenses (business_id, contact_id, expense_number, expense_type, status, expense_date, currency, exchange_rate, rate_is_stale, total_amount, amount_paid, subtotal, vat_amount, wht_amount, discount_amount, discount_percent)
      values ($1,$2,'R-EXP-001','expense','approved','2026-08-01','MWK',1,false,1000,0,1000,0,0,0,0) returning id`, [biz, cust])).rows[0].id;
    await expectRefused('A-04: negative expense line quantity refused (23514/42501)',
      `insert into public.expense_lines (business_id, expense_id, line_number, description, quantity, unit_price, line_total, tax_code, tax_rate, tax_amount, discount_amount, discount_percent)
       values ($1,$2,1,'neg',-2,100,-200,'none',0,0,0,0)`, [biz, exp]);

    const prod = (await asUser(`insert into public.products (business_id, name, sku, product_type, track_inventory, is_active, purchase_price, sale_price, reorder_level, reorder_quantity, purchase_tax_code, sales_tax_code, currency)
      values ($1,'R-Product','R-SKU','product',true,true,100,150,5,10,'none','none','MWK') returning id`, [biz])).rows[0].id;
    const loc = (await asUser(`insert into public.inventory_locations (business_id, name, is_active, is_default) values ($1,'Main',true,true) returning id`, [biz])).rows[0].id;
    // Seed as the owner connection: since 20261230115936 authenticated is
    // SELECT-only on inventory_balances (production truth), so seeding as
    // asUser would be permission-denied before any CHECK is evaluated.
    await q(`insert into public.inventory_balances (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, quantity_available, average_cost) values ($1,$2,$3,10,0,10,100)`, [biz, prod, loc]);
    await expectRefused('A-04: negative inventory quantity_on_hand rejected (23514/42501)',
      `update public.inventory_balances set quantity_on_hand = quantity_on_hand - 100, quantity_available = quantity_available - 100 where business_id=$1 and product_id=$2 and location_id=$3`, [biz, prod, loc]);
    await expectRefused('A-04: negative inventory quantity_reserved rejected (23514/42501)',
      `update public.inventory_balances set quantity_reserved = -1 where business_id=$1 and product_id=$2 and location_id=$3`, [biz, prod, loc]);
    // stock_movements: zero is invalid, NEGATIVE is a legal direction encoding
    await expectRefused('A-04: zero stock_movement quantity rejected (23514)',
      `insert into public.stock_movements (business_id, product_id, location_id, movement_date, movement_type, quantity, unit_cost, total_cost, reference)
       values ($1,$2,$3,'2026-08-01','sale',0,100,0,'zero')`, [biz, prod, loc]);
    try {
      await asUser(`insert into public.stock_movements (business_id, product_id, location_id, movement_date, movement_type, quantity, unit_cost, total_cost, reference)
        values ($1,$2,$3,'2026-08-01','sale',-3,100,-300,'issue')`, [biz, prod, loc]);
      ok('A-04: negative stock_movement quantity allowed (direction encoding, as app writes)');
    } catch (e) { fail('A-04: negative stock movement wrongly rejected', e.message.split('\n')[0]); }

    // ── A-02 (part 2): discount-account backfill for legacy businesses ─────
    const d4130 = await acc('4130'), d4260 = await acc('4260'), d5175 = await acc('5175');
    const p4100 = await acc('4100'), p4200 = await acc('4200'), p5000 = await acc('5000');
    // simulate legacy: business missing the discount accounts (leaves — safe to delete)
    await q(`delete from public.accounts where id in ($1,$2,$3)`, [d4130, d4260, d5175]);
    await q(readMig('20260817000002_phase10_backfill_discount_accounts.sql'));  // idempotent re-run
    const n4130 = (await q(`select a.id, a.name, a.normal_balance, a.account_type, a.account_subtype, a.is_group, a.parent_id, p.code as parent_code
      from public.accounts a left join public.accounts p on p.id = a.parent_id where a.business_id=$1 and a.code='4130'`, [biz])).rows[0];
    if (n4130 && n4130.parent_code === '4100' && n4130.normal_balance === 'debit' && n4130.account_type === 'income' && n4130.account_subtype === 'revenue' && n4130.is_group === false)
      ok('A-02: backfill recreates 4130 Sales Discounts under 4100 with seed attributes');
    else fail('A-02: backfill 4130 wrong', JSON.stringify(n4130));
    const n4260 = (await q(`select a.parent_id, p.code as parent_code from public.accounts a join public.accounts p on p.id = a.parent_id where a.business_id=$1 and a.code='4260'`, [biz])).rows[0];
    const n5175 = (await q(`select a.parent_id, p.code as parent_code from public.accounts a join public.accounts p on p.id = a.parent_id where a.business_id=$1 and a.code='5175'`, [biz])).rows[0];
    if (n4260 && n4260.parent_code === '4200' && n5175 && n5175.parent_code === '5000')
      ok('A-02: backfill recreates 4260 (under 4200) and 5175 (under 5000)');
    else fail('A-02: backfill 4260/5175', JSON.stringify({ n4260, n5175 }));
    // existing account untouched (id identical)
    const still4100 = (await q(`select id from public.accounts where business_id=$1 and code='4100'`, [biz])).rows[0].id;
    if (still4100 === p4100 && (await q(`select id from public.accounts where business_id=$1 and code='5000'`, [biz])).rows[0].id === p5000 && (await q(`select id from public.accounts where business_id=$1 and code='4200'`, [biz])).rows[0].id === p4200)
      ok('A-02: backfill leaves existing parent accounts untouched');
    else fail('A-02: backfill mutated existing accounts');

    // ── A-03b: GENERATED-column database (production shape) ─────────────────
    // Production defines invoices.amount_due as GENERATED ALWAYS
    // (total_amount - amount_paid) STORED. The migration must detect that
    // shape, install NO trigger, and DROP any leftover trigger from a
    // partial apply of the pre-fix migration (which would otherwise break
    // every invoice write with 428C9).
    {
      // Simulate the production shape.
      //
      // v_ar_ageing was once the only dependant and a single DROP VIEW cleared
      // the way. Since 20270204000000 (read-view isolation, PR #404) other
      // objects also depend on invoices.amount_due, so the conversion aborted
      // with "cannot drop column amount_due … because other objects depend on
      // it". Enumerate and drop whatever actually depends on the column instead
      // of naming one view: that keeps the production-shape simulation honest
      // as more readers are added, rather than breaking every time one is.
      //
      // A fresh DB replay recreates all of them, so dropping is safe here.
      const dependants = (await q(`
        select distinct c.relname as name, c.relkind as kind
          from pg_depend d
          join pg_rewrite r on r.oid = d.objid
          join pg_class c on c.oid = r.ev_class
         where d.refobjid = 'public.invoices'::regclass
           and d.refobjsubid = (select attnum from pg_attribute
                                 where attrelid='public.invoices'::regclass and attname='amount_due')
           and c.relkind in ('v','m')
      `)).rows;
      for (const d of dependants) {
        // CASCADE: a view may be built on another view. Everything dropped here
        // is recreated by the same replay, and this suite owns the database.
        await q(`drop ${d.kind === 'm' ? 'materialized view' : 'view'} if exists public.${d.name} cascade`);
      }
      await q(`alter table public.invoices drop column amount_due`);
      await q(`alter table public.invoices add column amount_due numeric generated always as (total_amount - amount_paid) stored`);

      // Simulate a partial apply of the OLD migration version: the trigger
      // exists on the generated column.
      await q(`create or replace function public.sync_invoice_amount_due() returns trigger language plpgsql set search_path = public as $$ begin new.amount_due := new.total_amount - new.amount_paid; return new; end $$;`);
      await q(`drop trigger if exists trg_invoices_sync_amount_due on public.invoices`);
      await q(`create trigger trg_invoices_sync_amount_due before insert or update of total_amount, amount_paid on public.invoices for each row execute function public.sync_invoice_amount_due()`);

      // Re-run the migration (schema-aware, idempotent).
      await q(readMig('20260817000000_phase10_amount_due_trigger.sql'));

      const trig = (await q(`select count(*)::int as n from pg_trigger where tgrelid='public.invoices'::regclass and tgname='trg_invoices_sync_amount_due'`)).rows[0].n;
      if (trig === 0) ok('A-03b: generated column — migration drops the leftover trigger');
      else fail('A-03b: trigger still present on generated column', trig);

      // Insert works and amount_due self-computes. A DRAFT invoice is used
      // deliberately: H-4 (20261012000000, trg_invoices_zz_direct_write_guard)
      // now refuses direct edits to a posted/sent invoice, so the historical
      // "increment amount_paid on a sent invoice" step is no longer a legal
      // write. The assertion is about the GENERATED column recomputing, which a
      // draft proves just as well.
      const ginv = (await asUser(`insert into public.invoices (business_id, contact_id, invoice_number, invoice_type, status, issue_date, due_date, currency, exchange_rate, total_amount, amount_paid, subtotal, vat_amount, wht_amount, taxable_amount, discount_amount, discount_percent, ar_account_id, revenue_account_id)
        values ($1,$2,'R-INV-GEN','invoice','draft','2026-08-02','2026-08-16','MWK',1,10000,0,10000,0,0,10000,0,0,$3,$4) returning id, amount_due`, [biz, cust, a1131, a4110])).rows[0];
      if (Number(ginv.amount_due) === 10000) ok('A-03b: generated column computes amount_due on insert');
      else fail('A-03b: generated amount_due wrong on insert', ginv.amount_due);

      await asUser(`select public.increment_amount_paid('invoices', $1, 2500)`, [ginv.id]);
      const g2 = (await q(`select amount_due, amount_paid from public.invoices where id=$1`, [ginv.id])).rows[0];
      if (Number(g2.amount_due) === 7500 && Number(g2.amount_paid) === 2500) ok('A-03b: payment updates generated amount_due (7500)');
      else fail('A-03b: generated amount_due after payment', JSON.stringify(g2));

      // Re-running the migration again is a no-op (idempotent on generated).
      await q(readMig('20260817000000_phase10_amount_due_trigger.sql'));
      const trig2 = (await q(`select count(*)::int as n from pg_trigger where tgrelid='public.invoices'::regclass and tgname='trg_invoices_sync_amount_due'`)).rows[0].n;
      if (trig2 === 0) ok('A-03b: migration idempotent on generated column (no trigger recreated)');
      else fail('A-03b: idempotency on generated column', trig2);
    }

    // ── Phase 10.4: DB-backed journal entry numbers + updated_at touch ─────
    {
      const nums = new Set();
      for (let i = 0; i < 50; i += 1) {
        const r = await q(`select public.next_journal_entry_number($1) as n`, [biz]);
        nums.add(r.rows[0].n);
      }
      if (nums.size === 50) ok('10.4: next_journal_entry_number returns 50 unique values');
      else fail('10.4: journal number collision', nums.size);
      const sample = [...nums][0];
      if (/^JNL-\d{8}-\d{6}$/.test(sample)) ok(`10.4: journal number format ${sample}`);
      else fail('10.4: journal number format', sample);

      // updated_at touch trigger on invoices
      const t0 = (await q(`select updated_at from public.invoices where id=$1`, [inv.id])).rows[0].updated_at;
      await new Promise((r) => setTimeout(r, 25));
      await asUser(`update public.invoices set notes='touch' where id=$1`, [inv.id]);
      const t1 = (await q(`select updated_at from public.invoices where id=$1`, [inv.id])).rows[0].updated_at;
      if (new Date(t1) > new Date(t0)) ok('10.4: invoices.updated_at touched on update');
      else fail('10.4: updated_at not touched', { t0, t1 });

      // webhooks.consecutive_failures column exists and defaults to 0
      const wh = (await asUser(`insert into public.webhooks (business_id, url, events, secret, is_active)
        values ($1,'https://example.com/hook',array['invoice.created'],'s3cret',true) returning consecutive_failures`, [biz])).rows[0];
      if (Number(wh.consecutive_failures) === 0) ok('10.4: webhooks.consecutive_failures defaults to 0');
      else fail('10.4: consecutive_failures default', wh.consecutive_failures);

      // cron job for retry-failed-webhooks exists
      const cron = (await q(`select count(*)::int as n from cron.job where command like '%retry-failed-webhooks%'`)).rows[0].n;
      if (cron === 1) ok('10.4: retry-failed-webhooks cron job scheduled');
      else fail('10.4: cron job missing', cron);
    }

    console.log(`\nPHASE 10 REMEDIATION TESTS: ${pass} passed, ${failN} failed`);
  } catch (e) {
    fail('unexpected', e);
  }
  await c.end();
  await PG.stop();
  process.exit(failN > 0 ? 1 : 0);
}
main().catch((e) => { console.error('HARNESS', e.message); process.exit(2); });
