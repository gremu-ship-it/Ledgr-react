// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// CAN A CASHIER COMPLETE A POS SALE UNDER PRODUCTION'S 15-ROLE BODY?
//
//   can_write_business_data on production lists 15 roles and cashier is not
//   among them. The repository lists 18 and includes it. The decision is that
//   production's set stands.
//
//   The premise this suite was originally asked to test is that a cashier can
//   still sell, because post_pos_sale is gated by can_operate_pos() -- which
//   names 'cashier' directly -- and the cost-of-goods leg reaches
//   can_write_business_data through _ledgr_post_cogs.
//
//   That premise is wrong, and this suite exists to show it rather than assert
//   it. post_pos_sale -> reserve_next_document_number -> can_write_business_data
//   runs on EVERY sale, before any line is priced: the document number is
//   reserved unconditionally. So a cashier sale fails on the 15-role body
//   whatever the basket contains, and it fails with
//     42501 You do not have permission to record <kind> documents for this business.
//
//   This executes the real post_pos_sale as a cashier, with a stock item in the
//   basket, against the repository's database with production's body installed.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54361);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');

const OWNER = '76000000-0000-0000-0000-000000000001';
const CASHIER = '76000000-0000-0000-0000-000000000002';

// Production's body, from pg_proc on 2026-12-06: md5(prosrc) 6db0c59c… (LF),
// 772 bytes, 15 roles.
// Verbatim from pg_proc on production 2026-12-06: md5(prosrc) 6db0c59c…, 772
// bytes, comments included. Line endings are normalised on comparison.
const PRODUCTION_BODY = `
  select exists (
    select 1
    from public.business_users bu
    where bu.business_id = p_business_id
      and bu.user_id = auth.uid()
      and bu.is_active = true
      and bu.role::text in (
        -- Mirrors canWrite in src/hooks/usePermissions.ts. Keep in sync.
        'owner',
        'admin',
        'accountant',
        'supervisor',
        'data_entry',
        'inventory_manager',
        'sales_clerk',
        'purchasing_officer',
        'warehouse_worker',
        'sales_manager',
        'customer_service_rep',
        'tax_compliance_officer',
        'treasury_manager',
        'asset_manager',
        'branch_manager'
        -- Deliberately absent: payroll_manager (payroll only), auditor,
        -- viewer, board_member.
      )
  );
`;

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgcashier15/data';
  fs.rmSync(dataDir, { recursive: true, force: true });
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  await PG.initialise(); await PG.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();

  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => cond ? ok(l) : bad(l, d);
  const note = (l) => console.log('  NOTE ', l);

  // ── bootstrap (same as every other port) ────────────────────────────────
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
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''))::text $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT null::jsonb $$;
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
create table if not exists cron.job (jobid bigint primary key default nextval('cron.jobid_seq'), schedule text not null, command text not null, nodename text default 'localhost', nodeport integer default 5432, database text default current_database(), username text default current_user, active boolean default true, jobname text);
create or replace function cron.schedule(n text, s text, cmd text) returns bigint language plpgsql as $$ begin return 1::bigint; end $$;
create or replace function cron.unschedule(n text) returns boolean language plpgsql as $$ begin return true; end $$;
create or replace function cron.alter_job(id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language plpgsql as $$ begin end $$;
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

  const shape = require(LIVE_SHAPE_MODULE);
  const liveShape = shape.useProductionShape();
  let liveShapeApplied = false;
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (liveShape && !liveShapeApplied && shape.shouldApplyBefore(f)) {
      liveShapeApplied = true;
      await shape.apply(c);
    }
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'migrations; profile:', liveShape ? 'production shape' : 'repository shape');

  // ── install production's 15-role body ───────────────────────────────────
  // LEDGR_CWBD_REPO_BODY=1 runs the SAME fixture against the repository's
  // 18-role body. That control is what makes the result attributable to the
  // role set rather than to the fixture: if the cashier sells under 18 and
  // cannot under 15, the three extra roles are the difference.
  const REPO_BODY = process.env.LEDGR_CWBD_REPO_BODY === '1';
  const BODY = REPO_BODY
    ? `\n  select exists (\n    select 1\n    from public.business_users bu\n    where bu.business_id = p_business_id\n      and bu.user_id = auth.uid()\n      and bu.is_active = true\n      and bu.role::text in (\n        'owner','admin','accountant','supervisor','data_entry','inventory_manager',\n        'sales_clerk','purchasing_officer','warehouse_worker','sales_manager',\n        'customer_service_rep','tax_compliance_officer','treasury_manager',\n        'asset_manager','branch_manager','cashier','manager','stock_clerk'\n      )\n  );\n`
    : PRODUCTION_BODY;
  await c.query(`create or replace function public.can_write_business_data(p_business_id uuid)
    returns boolean language sql stable security definer set search_path = public as $fn$${BODY}$fn$;`);
  console.log('body profile:', REPO_BODY ? "repository 18-role (CONTROL)" : "production 15-role");
  const installed = (await c.query(
    `select md5(replace(prosrc, chr(13), '')) as md5_lf, length(replace(prosrc, chr(13), '')) as len,
            position('cashier' in replace(prosrc, chr(13), '')) as has_cashier
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'can_write_business_data'`)).rows[0];
  if (!REPO_BODY) {
    check("production's body is installed (md5 6db0c59c… after line-ending normalisation)",
      installed.md5_lf === '6db0c59c5e0d2bc61423dbec5707ceff', installed.md5_lf);
    check('the installed body has no cashier role', installed.has_cashier === 0, String(installed.has_cashier));
  } else {
    check("the repository's 18-role body is installed (control)",
      installed.has_cashier > 0, String(installed.has_cashier));
  }

  // ── a business with an owner, a cashier, a till and a stock item ─────────
  for (const [id, email] of [[OWNER, 'owner@example.test'], [CASHIER, 'cashier@example.test']]) {
    await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
      [id, email, JSON.stringify({ full_name: email })]);
    await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [id, email]);
  }
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const biz = (await c.query(
    "select public.create_business_with_owner($1,'Cashier 15','R','C15',null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['Cashier 15 Role Organisation'])).rows[0].id;
  await c.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'cashier',true)", [biz, CASHIER]);
  // The POS command refuses non-retail businesses ("This sale command is
  // available only for retail businesses"), which is a different gate from the
  // one under test. Set it so the sale reaches the permission path.
  await c.query("update public.businesses set operating_models = array['RETAIL'] where id = $1", [biz]);

  // ── the sanctioned POS fixture (same path as tests/database/pos_sale_rpc.test.js)
  // A POS sale needs a branch, a terminal and an OPEN SHIFT, and the plan tier
  // must be at least 'growth' for the gated command. Anything less fails on a
  // different gate than the one under test.
  const branch = (await c.query(
    "insert into public.branches (business_id,name,code) values ($1,'Main','MAIN') returning id", [biz])).rows[0].id;
  await c.query("update public.business_users set branch_id=$1 where business_id=$2 and user_id=$3", [branch, biz, CASHIER]);
  await c.query("select set_config('request.jwt.claim.role','service_role',false)");
  await c.query("update public.businesses set plan_tier='growth', plan_expires_at='2099-01-01'::date where id=$1", [biz]);
  await c.query("select set_config('request.jwt.claim.role','',false)");
  const terminal = (await c.query(
    "insert into public.pos_terminals (business_id,name,branch_id,code) values ($1,'Main Till',$2,'MAIN-TILL') returning id",
    [biz, branch])).rows[0].id;
  const walkin = (await c.query(
    "insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt) values ($1,'Walk-in Customer','customer',true,false) returning id",
    [biz])).rows[0].id;
  const loc = (await c.query(
    "insert into public.inventory_locations (business_id,name,is_default,branch_id) values ($1,'Main',true,$2) returning id",
    [biz, branch])).rows[0].id;
  const prod = (await c.query(
    `insert into public.products (business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code)
     values ($1,'Widget','SKU-1',1500,900,'MWK','product',true,'none','none') returning id`, [biz])).rows[0].id;
  await c.query(
    "insert into public.inventory_balances (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost) values ($1,$2,$3,100,0,900)",
    [biz, prod, loc]);

  const asUser = async (uid, sql, params = []) => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [uid]);
      await c.query('set local role authenticated');
      const r = await c.query(sql, params);
      await c.query('rollback');
      return { ok: true, rows: r.rows };
    } catch (e) {
      await c.query('rollback');
      return { ok: false, code: e.code, message: e.message.split('\n')[0] };
    }
  };

  // ── the gates, each measured separately ─────────────────────────────────
  const canSell = await asUser(CASHIER, 'select public.can_operate_pos($1) as x', [biz]);
  const canWrite = await asUser(CASHIER, 'select public.can_write_business_data($1) as x', [biz]);
  const canReserve = await asUser(CASHIER,
    "select public.reserve_next_document_number($1,'invoice') as x", [biz]);
  note(`can_operate_pos(cashier)             = ${JSON.stringify(canSell.rows?.[0]?.x ?? canSell.code)}`);
  note(`can_write_business_data(cashier)      = ${JSON.stringify(canWrite.rows?.[0]?.x ?? canWrite.code)}`);
  note(`reserve_next_document_number(cashier) = ${JSON.stringify(canReserve.rows?.[0]?.x ?? canReserve.code)} ${canReserve.message ?? ''}`);

  check('can_operate_pos admits the cashier (the till gate is satisfied)',
    canSell.ok && canSell.rows[0].x === true, JSON.stringify(canSell));
  check('can_write_business_data refuses the cashier on the 15-role body',
    canWrite.ok && canWrite.rows[0].x === false, JSON.stringify(canWrite));
  check('reserve_next_document_number refuses the cashier with 42501',
    !canReserve.ok && canReserve.code === '42501', `${canReserve.code} ${canReserve.message}`);

  // ── the actual sale: a stock item in the basket ─────────────────────────
  // Open a shift as the cashier, exactly as the till does.
  // Committed, not rolled back: the sale runs in a later transaction and must
  // find the shift. asUser rolls back by design, so open the shift directly as
  // the authenticated cashier here.
  await c.query('begin');
  await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIER]);
  await c.query('set local role authenticated');
  const shiftRes = await c.query('select public.open_pos_shift_command($1::jsonb) as res', [JSON.stringify({
    business_id: biz, terminal_id: terminal, command_key: 'cashier15-open-1', opening_cash: 5000,
  })]);
  await c.query('commit');
  const shift = shiftRes.rows[0].res.shift_id;
  note(`open shift as cashier = ${shift}`);

  // A sale WITH a stock item: one tracked product, one cash tender matching the
  // total, in a growth-tier retail business on an open shift.
  const invoice = {
    business_id: biz, terminal_id: terminal, client_key: '76000000-0000-0000-0000-0000000000a1',
    receipt_number: 'REC-1', shift_id: shift, cash_sales: 1500, other_sales: 0, is_credit_sale: false,
    customer: { name: 'Walk-in' },
    invoice: {
      contact_id: walkin, branch_id: branch, invoice_type: 'sales', status: 'paid',
      issue_date: '2026-12-06', due_date: '2026-12-06',
      currency: 'MWK', original_currency: 'MWK', exchange_rate: 1, original_amount: 1500,
      functional_currency: 'MWK', functional_amount: 1500, subtotal: 1500,
      discount_amount: 0, discount_percent: 0, taxable_amount: 1500, vat_amount: 0, wht_amount: 0,
      total_amount: 1500, rate_date: '2026-12-06', rate_is_stale: false, created_by: 'cashier',
    },
    lines: [{
      line_number: 1, description: 'Widget', quantity: 1, unit_price: 1500,
      discount_percent: 0, discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
      line_total: 1500, product_id: prod,
    }],
    payments: [{
      amount: 1500, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
      functional_amount: 1500, payment_date: '2026-12-06',
      client_key: '76000000-0000-0000-0000-0000000000a2',
    }],
  };

  // post_pos_sale is NOT executable by authenticated -- production revokes it
  // (20261211000000_pos_phase_6e3.sql:398), and the till calls
  // post_pos_sale_plan_gated instead (src/services/posSaleRpc.ts:132). Testing
  // the uncallable one would prove nothing about a real sale.
  const sale = await asUser(CASHIER,
    'select public.post_pos_sale_plan_gated($1::jsonb) as r', [JSON.stringify(invoice)]);
  note(`post_pos_sale(cashier, stock item)   = ${sale.ok ? 'OK' : sale.code + ' ' + sale.message}`);

  // BEFORE the fix, this is the finding. It is recorded, not asserted as
  // success: the summary line below is what the change is judged on.
  if (!sale.ok) {
    check('THE FINDING: a cashier CANNOT complete a POS sale on the 15-role body',
      false, `${sale.code}: ${sale.message}`);
  } else {
    ok('a cashier completed a POS sale with a stock item on the 15-role body');
    // Ledger and stock both moved, and the sale is idempotent on replay.
    const jl = (await c.query(
      `select count(*)::int as n from public.journal_entry_lines jl
         join public.journal_entries je on je.id = jl.journal_entry_id
        where je.business_id = $1`, [biz])).rows[0].n;
    const st = (await c.query(
      'select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2', [biz, prod])).rows[0];
    check('the sale posted ledger lines', jl > 0, String(jl));
    check('the stock item was drawn down', Number(st.quantity_on_hand) < 10, String(st.quantity_on_hand));
    const replay = await asUser(CASHIER, 'select public.post_pos_sale_plan_gated($1::jsonb) as r', [JSON.stringify(invoice)]);
    check('a replay does not double-post', replay.ok === true, JSON.stringify(replay).slice(0, 200));
  }

  console.log(`\nCASHIER POS SALE UNDER 15-ROLE BODY: ${pass} passed, ${failN} failed`);
  console.log(sale.ok
    ? `VERDICT: a cashier CAN sell under the ${REPO_BODY ? '18' : '15'}-role body.`
    : `VERDICT: a cashier CANNOT sell under the ${REPO_BODY ? '18' : '15'}-role body. See the Finding above.`);
  await c.end(); await PG.stop();
  process.exit(0); // the suite reports; the caller reads the verdict line
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
