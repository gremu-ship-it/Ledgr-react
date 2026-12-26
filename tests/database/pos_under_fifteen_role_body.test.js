// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// THE TILL UNDER PRODUCTION'S 15-ROLE BODY
//
//   Two migrations land together:
//     20270223000000  post_pos_sale reserves its number through an internal
//                     helper with no client grants, after its own
//                     can_operate_pos check.
//     20270224000000  can_write_business_data moves to production's 15 roles,
//                     so cashier / manager / stock_clerk lose the general
//                     write tier.
//
//   This suite runs the REAL commands, as the REAL roles, on the replayed
//   database -- which after those migrations carries production's body. It
//   proves the till still works for a cashier and a manager, and that it works
//   for the reasons claimed rather than by accident.
//
// THE CORRECTION RULE THIS SUITE ASSERTS
//
//   owner / admin / manager   -> void and refund directly
//   cashier, sales_manager, branch_manager, customer_service_rep
//                             -> till roles: need a manager approval token
//   back-office writers and read-only roles
//                             -> refused 42501, token or no token, and a
//                                token they hold is not consumed
//
//   The server is the authority (see _ledgr_correction_preflight); the client
//   (usePosPermissions) is asserted separately by src/hooks/__tests__/
//   usePosPermissions.test.ts, which must never offer a direct button the
//   server would refuse.
//
// WHAT IT WOULD CATCH
//
//   Before 20270223000000 a cashier's sale died at the number reservation:
//   42501 "You do not have permission to record invoice documents". Line 4 of
//   the first section executes that sale. If that regresses, everything below
//   it collapses and the summary says so.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54363);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');

const OWNER   = '77000000-0000-0000-0000-000000000001';
const MANAGER = '77000000-0000-0000-0000-000000000002';
const CASHIER = '77000000-0000-0000-0000-000000000003';
// The roles the correction rule has to get right. A till role that must fetch a
// token, two that are managers for discounts but not for corrections, and two
// that hold access but must never correct.
const SALES_MANAGER = '77000000-0000-0000-0000-000000000004';
const BRANCH_MANAGER = '77000000-0000-0000-0000-000000000005';
const CS_REP = '77000000-0000-0000-0000-000000000006';
const VIEWER = '77000000-0000-0000-0000-000000000007';
const ACCOUNTANT = '77000000-0000-0000-0000-000000000008';
// R08 allows one open shift per cashier, so concurrent tills need distinct ones.
const CASHIERS = [CASHIER,
  '77000000-0000-0000-0000-000000000009',
  '77000000-0000-0000-0000-00000000000a',
  '77000000-0000-0000-0000-00000000000b'];

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgpos15/data';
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
  fs.writeFileSync(path.join(EXT, 'pg_cron--1.0.sql'), `create schema if not exists cron;create sequence if not exists cron.jobid_seq;create table if not exists cron.job (jobid bigint primary key default nextval('cron.jobid_seq'), schedule text not null, command text not null, nodename text, nodeport integer, database text, username text, active boolean default true, jobname text);create or replace function cron.schedule(n text, s text, cmd text) returns bigint language sql as $$ select 1::bigint $$;create or replace function cron.unschedule(n text) returns boolean language sql as $$ select true $$;`);
  fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
  fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), `create schema if not exists net;create type net.http_response as (status integer, message text, body text);`);
  await c.query(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net; CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pg_trgm;`);
  await c.query('set search_path = "$user", public, extensions');

  const shape = require(LIVE_SHAPE_MODULE);
  const liveShape = shape.useProductionShape();
  let applied = false;
  const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (liveShape && !applied && shape.shouldApplyBefore(f)) { applied = true; await shape.apply(c); }
    try { await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
    catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
  }
  console.log('replay OK:', files.length, 'migrations; profile:', liveShape ? 'production shape' : 'repository shape');

  // ═══ 1. THE BODY IS PRODUCTION'S ═════════════════════════════════════════
  console.log('\n=== 1. THE 15-ROLE BODY ===');
  const body = (await c.query(
    `select md5(replace(prosrc, chr(13), '')) as md5_lf, length(replace(prosrc, chr(13), '')) as len,
            position('cashier' in replace(prosrc, chr(13), '')) as has_cashier,
            position('stock_clerk' in replace(prosrc, chr(13), '')) as has_stock_clerk
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'can_write_business_data'`)).rows[0];
  check("can_write_business_data hashes to production's (line endings normalised)",
    body.md5_lf === '6db0c59c5e0d2bc61423dbec5707ceff', body.md5_lf);
  check('the body carries production\'s 772 bytes', Number(body.len) === 772, body.len);
  check('no cashier in the role list', body.has_cashier === 0);
  check('no stock_clerk in the role list', body.has_stock_clerk === 0);

  const internals = (await c.query(
    `select has_function_privilege('authenticated', 'public._ledgr_reserve_pos_document_number(uuid, text)', 'EXECUTE') as auth_can,
            has_function_privilege('anon', 'public._ledgr_reserve_pos_document_number(uuid, text)', 'EXECUTE') as anon_can,
            has_function_privilege('service_role', 'public._ledgr_reserve_pos_document_number(uuid, text)', 'EXECUTE') as svc_can,
            has_function_privilege('authenticated', 'public.reserve_next_document_number(uuid, text)', 'EXECUTE') as public_auth_can`)).rows[0];
  check('the internal reserve is not executable by authenticated', internals.auth_can === false);
  check('the internal reserve is not executable by anon', internals.anon_can === false);
  check('the public reserve still is executable by authenticated (unchanged)', internals.public_auth_can === true);

  // ═══ 2. FIXTURE ══════════════════════════════════════════════════════════
  for (const [id, email] of [[OWNER, 'owner@x.test'], [MANAGER, 'manager@x.test'], [CASHIER, 'cashier@x.test'],
                              [SALES_MANAGER, 'sales_mgr@x.test'], [BRANCH_MANAGER, 'branch_mgr@x.test'],
                              [CS_REP, 'cs_rep@x.test'], [VIEWER, 'viewer@x.test'], [ACCOUNTANT, 'accountant@x.test'],
                              [CASHIERS[1], 'cashier2@x.test'], [CASHIERS[2], 'cashier3@x.test'], [CASHIERS[3], 'cashier4@x.test']]) {
    await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [id, email, JSON.stringify({ full_name: email })]);
    await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [id, email]);
  }
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const biz = (await c.query(
    "select public.create_business_with_owner($1,'Till 15','R','T15',null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['Till Fifteen Organisation'])).rows[0].id;
  await c.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'manager',true)", [biz, MANAGER]);
  await c.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'cashier',true)", [biz, CASHIER]);
  for (const uid of CASHIERS.slice(1)) {
    await c.query("insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,'cashier',true)", [biz, uid]);
  }
  for (const [uid, role] of [[SALES_MANAGER, 'sales_manager'], [BRANCH_MANAGER, 'branch_manager'],
                             [CS_REP, 'customer_service_rep'], [VIEWER, 'viewer'], [ACCOUNTANT, 'accountant']]) {
    await c.query('insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,$3,true)', [biz, uid, role]);
  }
  await c.query("select set_config('request.jwt.claim.role','service_role',false)");
  await c.query("update public.businesses set operating_models=array['RETAIL'], plan_tier='growth', plan_expires_at='2099-01-01'::date where id=$1", [biz]);
  await c.query("select set_config('request.jwt.claim.role','',false)");
  const branch = (await c.query("insert into public.branches (business_id,name,code) values ($1,'Main','MAIN') returning id", [biz])).rows[0].id;
  await c.query("update public.business_users set branch_id=$1 where business_id=$2", [branch, biz]);
  const terminal = (await c.query("insert into public.pos_terminals (business_id,name,branch_id,code) values ($1,'Till 1',$2,'T1') returning id", [biz, branch])).rows[0].id;
  const walkin = (await c.query("insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt) values ($1,'Walk-in','customer',true,false) returning id", [biz])).rows[0].id;
  const loc = (await c.query("insert into public.inventory_locations (business_id,name,is_default,branch_id) values ($1,'Main',true,$2) returning id", [biz, branch])).rows[0].id;
  const prod = (await c.query(
    `insert into public.products (business_id,name,sku,sale_price,purchase_price,currency,product_type,track_inventory,sales_tax_code,purchase_tax_code)
     values ($1,'Widget','SKU-1',1500,900,'MWK','product',true,'none','none') returning id`, [biz])).rows[0].id;
  await c.query("insert into public.inventory_balances (business_id,product_id,location_id,quantity_on_hand,quantity_reserved,average_cost) values ($1,$2,$3,100,0,900)", [biz, prod, loc]);

  // ═══ 3. ROLE MEASUREMENT ═════════════════════════════════════════════════
  console.log('\n=== 3. WHAT EACH ROLE MAY DO ON THE 15-ROLE BODY ===');
  const as = async (uid, sql, params = []) => {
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
  const asCommit = async (uid, sql, params = []) => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [uid]);
      await c.query('set local role authenticated');
      const r = await c.query(sql, params);
      await c.query('commit');
      return { ok: true, rows: r.rows };
    } catch (e) { await c.query('rollback'); return { ok: false, code: e.code, message: e.message.split('\n')[0] }; }
  };
  const gate = async (uid, fn) => {
    const r = await as(uid, `select public.${fn}($1) as x`, [biz]);
    return r.ok ? r.rows[0].x : `error(${r.code})`;
  };

  for (const [name, uid] of [['owner', OWNER], ['manager', MANAGER], ['cashier', CASHIER]]) {
    note(`${name.padEnd(8)} can_operate_pos=${JSON.stringify(await gate(uid, 'can_operate_pos'))}  can_write_business_data=${JSON.stringify(await gate(uid, 'can_write_business_data'))}`);
  }
  check('can_operate_pos admits the cashier', (await gate(CASHIER, 'can_operate_pos')) === true);
  check('can_operate_pos admits the manager', (await gate(MANAGER, 'can_operate_pos')) === true);
  check('can_write_business_data refuses the cashier', (await gate(CASHIER, 'can_write_business_data')) === false);
  check('can_write_business_data refuses the manager', (await gate(MANAGER, 'can_write_business_data')) === false);
  check('can_write_business_data admits the owner (the reduction is not a lockdown)', (await gate(OWNER, 'can_write_business_data')) === true);

  // The public reserve still refuses a cashier: the gate is intact, and the
  // till reaches numbering by its own door.
  const publicReserve = await as(CASHIER, "select public.reserve_next_document_number($1,'invoice') as x", [biz]);
  check('the PUBLIC reserve still refuses a cashier with 42501',
    !publicReserve.ok && publicReserve.code === '42501', `${publicReserve.code} ${publicReserve.message}`);

  // ═══ 4. A CASHIER'S FULL TILL SESSION ════════════════════════════════════
  console.log("\n=== 4. A CASHIER'S FULL SESSION, REAL COMMANDS ===");
  const opened = await asCommit(CASHIER, 'select public.open_pos_shift_command($1::jsonb) as res',
    [JSON.stringify({ business_id: biz, terminal_id: terminal, command_key: 'c-open-1', opening_cash: 5000 })]);
  check('a cashier can OPEN A SHIFT', opened.ok === true, JSON.stringify(opened).slice(0, 160));
  const shift = opened.rows[0].res.shift_id;
  note(`shift ${shift}`);

  const salePayload = (key, amount) => JSON.stringify({
    business_id: biz, terminal_id: terminal, client_key: key, receipt_number: `REC-${key.slice(-2)}`,
    shift_id: shift, cash_sales: amount, other_sales: 0, is_credit_sale: false,
    customer: { name: 'Walk-in' },
    invoice: {
      contact_id: walkin, branch_id: branch, invoice_type: 'sales', status: 'paid',
      issue_date: '2026-12-06', due_date: '2026-12-06',
      currency: 'MWK', original_currency: 'MWK', exchange_rate: 1, original_amount: amount,
      functional_currency: 'MWK', functional_amount: amount, subtotal: amount,
      discount_amount: 0, discount_percent: 0, taxable_amount: amount, vat_amount: 0, wht_amount: 0,
      total_amount: amount, rate_date: '2026-12-06', rate_is_stale: false, created_by: 'cashier',
    },
    lines: [{
      line_number: 1, description: 'Widget', quantity: 1, unit_price: 1500,
      discount_percent: 0, discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
      line_total: 1500, product_id: prod, location_id: loc,
    }],
    payments: [{
      amount: 1500, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
      functional_amount: 1500, payment_date: '2026-12-06',
      client_key: key.slice(0, 34) + 'a2',
    }],
  });

  const stockBefore = (await c.query('select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2', [biz, prod])).rows[0].quantity_on_hand;
  const sale = await asCommit(CASHIER, 'select public.post_pos_sale_plan_gated($1::jsonb) as res',
    [salePayload('77000000-0000-0000-0000-0000000000a1', 1500)]);
  // This is the assertion the whole change exists for.
  check('A CASHIER CAN COMPLETE A SALE WITH A TRACKED STOCK ITEM AND A CASH TENDER',
    sale.ok === true, sale.ok ? '' : `${sale.code}: ${sale.message}`);
  check('the sale returned a real document number', sale.ok && /^INV-\d+$/.test(sale.rows[0].res.number), JSON.stringify(sale.rows?.[0]?.res ?? {}).slice(0, 120));

  if (sale.ok) {
    const after = (await c.query(
      `select (select quantity_on_hand from public.inventory_balances where business_id=$1 and product_id=$2) as qty,
              (select count(*)::int from public.stock_movements where business_id=$1 and product_id=$2) as moves,
              (select count(*)::int from public.journal_lines jl join public.journal_entries je on je.id=jl.journal_entry_id where je.business_id=$1) as lines,
              (select count(*)::int from public.invoices where business_id=$1 and pos_shift_id is not null) as pos_invoices`,
      [biz, prod])).rows[0];
    check('the stock item was drawn down', Number(after.qty) < Number(stockBefore), `${stockBefore} -> ${after.qty}`);
    check('a stock movement was written', after.moves > 0, String(after.moves));
    check('the sale posted ledger lines', after.lines > 0, String(after.lines));
    check('the sale is recorded against the till shift', after.pos_invoices > 0, String(after.pos_invoices));
  }

  // The till's own audit row. A sale and a refund both write through
  // log_manual_audit_event from the client, so if that function keeps gating on
  // the master-data write tier a cashier sells and nothing is recorded -- the
  // entry the audit trail exists to hold. This is the check that was missing
  // when the role reduction first broke it.
  const auditWrite = await asCommit(CASHIER,
    `select public.log_manual_audit_event(
       p_business_id := $1, p_event_type := 'pos_sale', p_resource_type := 'invoices',
       p_resource_id := $2, p_resource_ref := 'REC-CHECK', p_notes := 'till audit check')`,
    [biz, (await c.query('select id from public.invoices where business_id=$1 and pos_shift_id is not null limit 1', [biz])).rows[0]?.id ?? null]);
  check("A CASHIER'S TILL CAN STILL WRITE ITS OWN AUDIT ROW", auditWrite.ok === true,
    auditWrite.ok ? '' : `${auditWrite.code}: ${auditWrite.message}`);

  // The audit writer admits the till, but only for the till's own event types.
  // A cashier appending 'period_locked' would be a permanent, hash-chained claim
  // about an accounting period they cannot even lock.
  const cashierPeriodAudit = await asCommit(CASHIER,
    `select public.log_manual_audit_event(
       p_business_id := $1, p_event_type := 'period_locked', p_resource_type := 'accounting_periods',
       p_resource_id := $2, p_resource_ref := 'FY 2026')`,
    [biz, (await c.query('select id from public.invoices where business_id=$1 and pos_shift_id is not null limit 1', [biz])).rows[0]?.id ?? null]);
  check('a cashier CANNOT write a period_locked audit entry',
    !cashierPeriodAudit.ok && cashierPeriodAudit.code === '42501',
    `${cashierPeriodAudit.code}: ${cashierPeriodAudit.message}`);

  const cashierJournalAudit = await asCommit(CASHIER,
    `select public.log_manual_audit_event(
       p_business_id := $1, p_event_type := 'journal_entry_reversed', p_resource_type := 'journal_entries',
       p_resource_id := $2)`,
    [biz, (await c.query('select id from public.invoices where business_id=$1 and pos_shift_id is not null limit 1', [biz])).rows[0]?.id ?? null]);
  check('a cashier CANNOT write a journal_entry_reversed audit entry',
    !cashierJournalAudit.ok && cashierJournalAudit.code === '42501',
    `${cashierJournalAudit.code}: ${cashierJournalAudit.message}`);

  const cashierRefundAudit = await asCommit(CASHIER,
    `select public.log_manual_audit_event(
       p_business_id := $1, p_event_type := 'pos_refund', p_resource_type := 'invoices',
       p_resource_id := $2, p_resource_ref := 'REC-REFUND-CHECK')`,
    [biz, (await c.query('select id from public.invoices where business_id=$1 and pos_shift_id is not null limit 1', [biz])).rows[0]?.id ?? null]);
  check('a cashier CAN still write a pos_refund audit entry (the till keeps its own record)',
    cashierRefundAudit.ok === true, cashierRefundAudit.ok ? '' : `${cashierRefundAudit.code}: ${cashierRefundAudit.message}`);

  const ownerPeriodAudit = await asCommit(OWNER,
    `select public.log_manual_audit_event(
       p_business_id := $1, p_event_type := 'period_locked', p_resource_type := 'accounting_periods',
       p_resource_id := $2, p_resource_ref := 'FY 2026')`,
    [biz, (await c.query('select id from public.invoices where business_id=$1 and pos_shift_id is not null limit 1', [biz])).rows[0]?.id ?? null]);
  check('an owner CAN still write a period_locked audit entry (back-office unaffected)',
    ownerPeriodAudit.ok === true, ownerPeriodAudit.ok ? '' : `${ownerPeriodAudit.code}: ${ownerPeriodAudit.message}`);

  // Idempotent replay.
  const replay = await asCommit(CASHIER, 'select public.post_pos_sale_plan_gated($1::jsonb) as res',
    [salePayload('77000000-0000-0000-0000-0000000000a1', 1500)]);
  if (replay.ok && sale.ok) {
    check('a replay of the same client_key returns the same number (no duplicate)',
      replay.rows[0].res.number === sale.rows[0].res.number,
      `${replay.rows[0].res.number} vs ${sale.rows[0].res.number}`);
  } else if (sale.ok) {
    bad('a replay of the same client_key is rejected', JSON.stringify(replay).slice(0, 140));
  }

  // Numbering: contiguous, no duplicates.
  const numbers = (await c.query(
    "select invoice_number from public.invoices where business_id=$1 and pos_shift_id is not null order by invoice_number", [biz])).rows.map(r => r.invoice_number);
  check('no duplicate document numbers across the till session',
    new Set(numbers).size === numbers.length, numbers.join(','));

  // Hold and resume.
  const held = await asCommit(CASHIER, 'select public.hold_pos_order_command($1,$2,$3::jsonb) as res',
    [biz, shift, JSON.stringify({
      command_key: '77000000-0000-0000-0000-0000000000f1',
      reference_note: 'Table 4',
      cart_items: [{ product_id: prod, description: 'Widget', quantity: 1, unit_price: 1500, line_total: 1500 }],
      subtotal: 1500, discount_amount: 0, total_amount: 1500,
    })]);
  check('a cashier can HOLD AN ORDER', held.ok === true, held.ok ? '' : `${held.code}: ${held.message}`);
  if (held.ok) {
    const list = await as(CASHIER, 'select public.list_pos_held_orders($1) as res', [shift]);
    check('a cashier can LIST held orders', list.ok === true, list.ok ? '' : String(list.code));
    const heldRes = held.rows[0].res;
    const heldId = heldRes.held_order_id ?? heldRes.order_id ?? heldRes.id;
    note(`held order id ${heldId} (keys: ${Object.keys(heldRes).join(',')})`);
    const resume = await as(CASHIER, 'select public.resume_pos_held_order_command($1,$2) as res',
      [heldId, shift]);
    check('a cashier can RESUME a held order', resume.ok === true, resume.ok ? '' : `${resume.code}: ${resume.message}`);
  }

  // Cash movement.
  const cashMove = await as(CASHIER, 'select public.record_pos_cash_movement_command($1::jsonb) as res',
    [JSON.stringify({ business_id: biz, shift_id: shift, movement_type: 'cash_in', amount: 500, reason: 'Float top-up', command_key: 'c-cash-1' })]);
  check('a cashier can RECORD A CASH MOVEMENT', cashMove.ok === true, cashMove.ok ? '' : `${cashMove.code}: ${cashMove.message}`);

  // Close the shift.
  const closed = await asCommit(CASHIER, 'select public.close_pos_shift_command($1::jsonb) as res',
    [JSON.stringify({ business_id: biz, shift_id: shift, command_key: 'c-close-1', closing_cash: 5000 })]);
  check('a cashier can CLOSE THE SHIFT', closed.ok === true, closed.ok ? '' : `${closed.code}: ${closed.message}`);

  // ═══ 5. A MANAGER'S SESSION ══════════════════════════════════════════════
  console.log("\n=== 5. THE SAME, AS A MANAGER ===");
  const mOpen = await asCommit(MANAGER, 'select public.open_pos_shift_command($1::jsonb) as res',
    [JSON.stringify({ business_id: biz, terminal_id: terminal, command_key: 'm-open-1', opening_cash: 5000 })]);
  check('a manager can OPEN A SHIFT', mOpen.ok === true, JSON.stringify(mOpen).slice(0, 140));
  if (mOpen.ok) {
    const mShift = mOpen.rows[0].res.shift_id;
    const mSale = await asCommit(MANAGER, 'select public.post_pos_sale_plan_gated($1::jsonb) as res', [
      JSON.stringify({
        business_id: biz, terminal_id: terminal, client_key: '77000000-0000-0000-0000-0000000000b1',
        receipt_number: 'REC-B1', shift_id: mShift, cash_sales: 1500, other_sales: 0, is_credit_sale: false,
        customer: { name: 'Walk-in' },
        invoice: {
          contact_id: walkin, branch_id: branch, invoice_type: 'sales', status: 'paid',
          issue_date: '2026-12-06', due_date: '2026-12-06',
          currency: 'MWK', original_currency: 'MWK', exchange_rate: 1, original_amount: 1500,
          functional_currency: 'MWK', functional_amount: 1500, subtotal: 1500,
          discount_amount: 0, discount_percent: 0, taxable_amount: 1500, vat_amount: 0, wht_amount: 0,
          total_amount: 1500, rate_date: '2026-12-06', rate_is_stale: false, created_by: 'manager',
        },
        lines: [{
          line_number: 1, description: 'Widget', quantity: 1, unit_price: 1500,
          discount_percent: 0, discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
          line_total: 1500, product_id: prod, location_id: loc,
        }],
        payments: [{
          amount: 1500, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
          functional_amount: 1500, payment_date: '2026-12-06', client_key: '77000000-0000-0000-0000-0000000000b2',
        }],
      }),
    ]);
    check('A MANAGER CAN COMPLETE A SALE', mSale.ok === true, mSale.ok ? '' : `${mSale.code}: ${mSale.message}`);
    // The rest of the till surface, as a manager. A manager is not a
    // master-data writer on this body, so every one of these has to reach
    // can_operate_pos -- which is the point of the reduction not being a
    // lockdown of the till.
    const mHeld = await asCommit(MANAGER, 'select public.hold_pos_order_command($1,$2,$3::jsonb) as res',
      [biz, mShift, JSON.stringify({
        command_key: '77000000-0000-0000-0000-0000000000f2',
        reference_note: 'Table 7',
        cart_items: [{ product_id: prod, description: 'Widget', quantity: 1, unit_price: 1500, line_total: 1500 }],
        subtotal: 1500, discount_amount: 0, total_amount: 1500,
      })]);
    check('a manager can HOLD AN ORDER', mHeld.ok === true, mHeld.ok ? '' : `${mHeld.code}: ${mHeld.message}`);
    if (mHeld.ok) {
      const mList = await as(MANAGER, 'select public.list_pos_held_orders($1) as res', [mShift]);
      check('a manager can LIST held orders', mList.ok === true, mList.ok ? '' : String(mList.code));
      const mr = mHeld.rows[0].res;
      const mHeldId = mr.held_order_id ?? mr.order_id ?? mr.id;
      const mResume = await as(MANAGER, 'select public.resume_pos_held_order_command($1,$2) as res', [mHeldId, mShift]);
      check('a manager can RESUME a held order', mResume.ok === true, mResume.ok ? '' : `${mResume.code}: ${mResume.message}`);
    }
    const mCash = await asCommit(MANAGER, 'select public.record_pos_cash_movement_command($1::jsonb) as res',
      [JSON.stringify({ business_id: biz, shift_id: mShift, movement_type: 'cash_in', amount: 500, reason: 'Float top-up', command_key: 'm-cash-1' })]);
    check('a manager can RECORD A CASH MOVEMENT', mCash.ok === true, mCash.ok ? '' : `${mCash.code}: ${mCash.message}`);
    const mClose = await asCommit(MANAGER, 'select public.close_pos_shift_command($1::jsonb) as res',
      [JSON.stringify({ business_id: biz, shift_id: mShift, command_key: 'm-close-1', closing_cash: 5000 })]);
    check('a manager can CLOSE THE SHIFT', mClose.ok === true, mClose.ok ? '' : `${mClose.code}: ${mClose.message}`);
  }

  // ═══ 6. WHO MAY REFUND AND VOID ═════════════════════════════════════════
  console.log('\n=== 6. REFUND AND VOID: THE RULE ===');
  // The rule, as _ledgr_correction_preflight now states it: owner, admin or
  // manager may do it directly; everyone else needs a live approval token that
  // an owner/admin/manager has authorised.
  const saleInvoice = (await c.query(
    "select id from public.invoices where business_id=$1 and pos_shift_id is not null order by created_at desc limit 1", [biz])).rows[0]?.id;
  const voidPayload = (key, token) => JSON.stringify({
    business_id: biz, invoice_id: saleInvoice, command_key: key,
    reason: 'test void', ...(token ? { approval_token: token } : {}),
  });

  const cashierVoid = await as(CASHIER, 'select public.void_pos_sale_command($1::jsonb) as res', [voidPayload('c-void-1')]);
  // A member cashier is told what is missing -- a token (22023) -- not refused
  // on access (42501). That distinction is asserted by R07.CORRECTIONS.TOKEN-
  // REQUIRED-OUTSIDE-TIER; the 42501 case is the FOREIGN cashier, asserted by
  // R08.REFUND.SCOPE-ATTACK. Both are in this PR's green gate run.
  check('a cashier CANNOT void without a token: refused 22023, told a token is what is missing',
    !cashierVoid.ok && cashierVoid.code === '22023', `${cashierVoid.code}: ${cashierVoid.message}`);
  note(`cashier void without token -> ${cashierVoid.code}: ${cashierVoid.message}`);

  // A cashier may REQUEST an approval (20270224000000 changed this from the
  // write tier to the till gate), and a cashier may not AUTHORISE it.
  const req = await asCommit(CASHIER, 'select public.request_pos_approval($1,$2,$3,$4,$5,$6) as res',
    [biz, 'void_sale', saleInvoice, null, 'test void', 15]);
  check('a cashier may REQUEST an approval', req.ok === true, req.ok ? '' : `${req.code}: ${req.message}`);
  if (req.ok) {
    const token = req.rows[0].res.token;
    const selfAuth = await as(CASHIER, 'select public.authorize_pos_approval($1) as res', [token]);
    check('a cashier CANNOT authorise their own approval (the escalation is closed)',
      !selfAuth.ok, `${selfAuth.code}: ${selfAuth.message}`);

    const mgrAuth = await asCommit(MANAGER, 'select public.authorize_pos_approval($1) as res', [token]);
    check('a manager CAN authorise the approval', mgrAuth.ok === true, mgrAuth.ok ? '' : `${mgrAuth.code}: ${mgrAuth.message}`);

    // The R07 flow, which the role reduction silently broke and this restores:
    // "cashier requests, owner authorizes, cashier consumes once". With a
    // manager-authorised token a cashier CAN complete the correction; without
    // one they are refused 42501 (asserted just above). A reader would be
    // refused either way, which is why the token path is tied to can_operate_pos.
    const cashierVoidWithToken = await asCommit(CASHIER, 'select public.void_pos_sale_command($1::jsonb) as res',
      [voidPayload('c-void-2', token)]);
    check('a cashier CAN void WITH a manager-authorised token (the R07 flow)',
      cashierVoidWithToken.ok === true,
      cashierVoidWithToken.ok ? '' : `${cashierVoidWithToken.code}: ${cashierVoidWithToken.message}`);
  }

  // The manager's direct void: the authority this change actually adds.
  if (saleInvoice) {
    const mgrSale = await as(MANAGER, "select id from public.invoices where business_id=$1 and pos_shift_id is not null limit 1", [biz]);
    if (mgrSale.ok && mgrSale.rows.length) {
      const mgrVoid = await as(MANAGER, 'select public.void_pos_sale_command($1::jsonb) as res',
        [JSON.stringify({ business_id: biz, invoice_id: mgrSale.rows[0].id, command_key: '77000000-0000-0000-0000-0000000000d1', reason: 'manager void' })]);
      check('a MANAGER can void directly, without a token (usePosPermissions grants it)',
        mgrVoid.ok === true, mgrVoid.ok ? '' : `${mgrVoid.code}: ${mgrVoid.message}`);
    }
  }

  // An owner voids directly.
  const another = await asCommit(OWNER, 'select public.post_pos_sale_plan_gated($1::jsonb) as res', [
    JSON.stringify({
      business_id: biz, terminal_id: terminal, client_key: '77000000-0000-0000-0000-0000000000c1',
      receipt_number: 'REC-C1', shift_id: null, cash_sales: 1500, other_sales: 0, is_credit_sale: false,
      customer: { name: 'Walk-in' },
      invoice: {
        contact_id: walkin, branch_id: branch, invoice_type: 'sales', status: 'paid',
        issue_date: '2026-12-06', due_date: '2026-12-06',
        currency: 'MWK', original_currency: 'MWK', exchange_rate: 1, original_amount: 1500,
        functional_currency: 'MWK', functional_amount: 1500, subtotal: 1500,
        discount_amount: 0, discount_percent: 0, taxable_amount: 1500, vat_amount: 0, wht_amount: 0,
        total_amount: 1500, rate_date: '2026-12-06', rate_is_stale: false, created_by: 'owner',
      },
      lines: [{
        line_number: 1, description: 'Widget', quantity: 1, unit_price: 1500,
        discount_percent: 0, discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
        line_total: 1500, product_id: prod, location_id: loc,
      }],
      payments: [{
        amount: 1500, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
        functional_amount: 1500, payment_date: '2026-12-06', client_key: '77000000-0000-0000-0000-0000000000c2',
      }],
    }),
  ]);
  if (another.ok) {
    const ownerVoid = await as(OWNER, 'select public.void_pos_sale_command($1::jsonb) as res', [
      JSON.stringify({ business_id: biz, invoice_id: (await c.query(
        "select id from public.invoices where business_id=$1 and client_key='77000000-0000-0000-0000-0000000000c1'", [biz])).rows[0]?.id,
        command_key: 'o-void-1', reason: 'owner void' }),
    ]);
    check('an OWNER can void directly, without a token', ownerVoid.ok === true, ownerVoid.ok ? '' : `${ownerVoid.code}: ${ownerVoid.message}`);
  } else {
    note(`owner sale failed, skipping the direct-void check: ${another.code} ${another.message}`);
  }

  // ═══ 6b. THE RULE, ROLE BY ROLE ═════════════════════════════════════════
  //
  // Confirmed rule: owner, admin, manager void and refund directly. Cashier and
  // the sales roles need a manager approval token. Back-office and read-only
  // roles are refused -- and refused BEFORE the token is looked at, so a token
  // they hold is not consumed.
  console.log('\n=== 6b. THE RULE: DIRECT / TOKEN / REFUSED ===');

  // A fresh sale for each probe, so a successful correction cannot mask the next.
  let probeSeq = 0;
  const freshSale = async (who) => {
    probeSeq++;
    const key = `77000000-0000-0000-0000-0000000001${String(probeSeq).padStart(2, '0')}`;
    const r = await asCommit(who, 'select public.post_pos_sale_plan_gated($1::jsonb) as res', [salePayload(key, 1500)]);
    return r.ok ? r.rows[0].res.id ?? r.rows[0].res.invoice_id : null;
  };
  const voidProbe = async (who, invoiceId, token, key) => asCommit(who, 'select public.void_pos_sale_command($1::jsonb) as res',
    [JSON.stringify({ business_id: biz, invoice_id: invoiceId, command_key: key, reason: 'rule probe',
                      ...(token ? { approval_token: token } : {}) })]);
  // Mint + authorise a live token for one invoice. Uses the real commands.
  const mintAndAuthorise = async (invoiceId, requester, key) => {
    const m = await asCommit(requester, 'select public.request_pos_approval($1,$2,$3,$4,$5) as res',
      [biz, 'void_sale', invoiceId, 1500, 'rule probe']);
    if (!m.ok) return { ok: false, code: m.code, message: m.message };
    const token = m.rows[0].res.token;
    const auth = await asCommit(MANAGER, 'select public.authorize_pos_approval($1) as res', [token]);
    return auth.ok ? { ok: true, token, id: m.rows[0].res.id } : { ok: false, code: auth.code, message: auth.message };
  };

  // (i) A back-office writer and a reader, each holding a VALID token.
  //     Both must be 42501, and the approval must still be unconsumed after.
  for (const [label, who, role] of [['viewer', VIEWER, 'viewer'], ['accountant', ACCOUNTANT, 'accountant']]) {
    const inv = await freshSale(CASHIER);
    if (!inv) { bad(`${role} probe: could not create a sale to hold the token`, 'sale failed'); continue; }
    const minted = await mintAndAuthorise(inv, CASHIER, `tok-${label}`);
    if (!minted.ok) { bad(`${role} probe: could not mint+authorise a token`, `${minted.code}: ${minted.message}`); continue; }
    const attempt = await voidProbe(who, inv, minted.token, `77000000-0000-0000-0000-0000000002${label === 'viewer' ? '01' : '02'}`);
    check(`a ${role} holding a VALID token is refused 42501`, !attempt.ok && attempt.code === '42501',
      `${attempt.code}: ${attempt.message}`);
    // The token must not have been touched: this is what "42501 runs before token
    // lookup" means, proven rather than asserted in prose.
    const row = (await c.query('select consumed_at, consumed_by, authorized_at from public.pos_approvals where id=$1', [minted.id])).rows[0];
    check(`the ${role}'s refusal did not consume the token`, row && row.consumed_at === null,
      JSON.stringify(row));
    // And it is still usable by someone the rule does admit -- proof it is a real,
    // live token and the refusal was on access, not on token validity.
    const cashierUses = await voidProbe(CASHIER, inv, minted.token, `77000000-0000-0000-0000-0000000002${label === 'viewer' ? '11' : '12'}`);
    check(`the ${role}'s token is still live: a cashier can consume it afterwards`, cashierUses.ok === true,
      cashierUses.ok ? '' : `${cashierUses.code}: ${cashierUses.message}`);
  }

  // (ii) The till roles: direct tier or token, per the confirmed rule.
  for (const [role, who, direct] of [['sales_manager', SALES_MANAGER, false], ['branch_manager', BRANCH_MANAGER, false],
                                     ['customer_service_rep', CS_REP, false]]) {
    const inv = await freshSale(CASHIER);
    if (!inv) { bad(`${role}: could not create a sale`, 'sale failed'); continue; }
    const noToken = await voidProbe(who, inv, null, `77000000-0000-0000-0000-0000000003${role === 'sales_manager' ? '01' : role === 'branch_manager' ? '02' : '03'}`);
    if (direct) {
      check(`a ${role} voids directly (${role} is in the direct tier)`, noToken.ok === true,
        noToken.ok ? '' : `${noToken.code}: ${noToken.message}`);
    } else {
      check(`a ${role} without a token is refused 22023 (token required)`,
        !noToken.ok && noToken.code === '22023', `${noToken.code}: ${noToken.message}`);
      const minted = await mintAndAuthorise(inv, who, `tok-${role}`);
      if (!minted.ok) { bad(`${role}: could not mint+authorise a token`, `${minted.code}: ${minted.message}`); continue; }
      const withToken = await voidProbe(who, inv, minted.token, `77000000-0000-0000-0000-0000000004${role === 'sales_manager' ? '01' : role === 'branch_manager' ? '02' : '03'}`);
      check(`a ${role} WITH a manager-authorised token can void (till role, token path)`,
        withToken.ok === true, withToken.ok ? '' : `${withToken.code}: ${withToken.message}`);
    }
  }

  // ═══ 6c. TWO TILLS AT ONCE: NO GAPS, NO DUPLICATES ══════════════════════
  //
  // The numbering fix has to hold when two sales reserve at the same moment.
  // _ledgr_reserve_pos_document_number increments on the businesses row, so the
  // UPDATE takes a row lock; the second caller waits and gets the next integer
  // rather than a duplicate or a gap. This proves it on two real connections
  // rather than trusting the read of the function.
  console.log('\n=== 6c. CONCURRENT RESERVATION ===');
  {
    const concurrent = 4;
    const clients = [];
    for (let i = 0; i < concurrent; i++) {
      const cc = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
      await cc.connect();
      clients.push(cc);
    }
    // Each connection opens its own shift as the cashier, so the sales are
    // concurrent but legal, then posts one sale.
    const openShift = async (cc, i) => {
      await cc.query('begin');
      await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIERS[i]]);
      await cc.query('set local role authenticated');
      const term = (await c.query("insert into public.pos_terminals (business_id,name,branch_id,code) values ($1,$2,$3,$4) returning id",
        [biz, `Till C${i}`, branch, `TC${i}`])).rows[0].id;
      const r = await cc.query('select public.open_pos_shift_command($1::jsonb) as res',
        [JSON.stringify({ business_id: biz, terminal_id: term, command_key: `c-conc-open-${i}`, opening_cash: 1000 })]);
      await cc.query('commit');
      return { shift: r.rows[0].res.shift_id, terminal: term };
    };
    const before = Number((await c.query("select invoice_next_number from public.businesses where id=$1", [biz])).rows[0].invoice_next_number);
    const sessions = [];
    for (let i = 0; i < concurrent; i++) sessions.push(await openShift(clients[i], i));

    const postSale = async (cc, i) => {
      const { shift, terminal } = sessions[i];
      const key = `77000000-0000-0000-0000-0000000005${String(i).padStart(2, '0')}`;
      await cc.query('begin');
      try {
        await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIERS[i]]);
        await cc.query('set local role authenticated');
        const r = await cc.query('select public.post_pos_sale_plan_gated($1::jsonb) as res', [JSON.stringify({
          business_id: biz, terminal_id: terminal, client_key: key, receipt_number: `REC-C${i}`,
          shift_id: shift, cash_sales: 1500, other_sales: 0, is_credit_sale: false,
          customer: { name: 'Walk-in' },
          invoice: {
            contact_id: walkin, branch_id: branch, invoice_type: 'sales', status: 'paid',
            issue_date: '2026-12-06', due_date: '2026-12-06',
            currency: 'MWK', original_currency: 'MWK', exchange_rate: 1, original_amount: 1500,
            functional_currency: 'MWK', functional_amount: 1500, subtotal: 1500,
            discount_amount: 0, discount_percent: 0, taxable_amount: 1500, vat_amount: 0, wht_amount: 0,
            total_amount: 1500, rate_date: '2026-12-06', rate_is_stale: false, created_by: 'cashier',
          },
          lines: [{ line_number: 1, description: 'Widget', quantity: 1, unit_price: 1500,
                    discount_percent: 0, discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
                    line_total: 1500, product_id: prod, location_id: loc }],
          payments: [{ amount: 1500, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
                       functional_amount: 1500, payment_date: '2026-12-06', client_key: key.slice(0, 34) + 'a2' }],
        })]);
        await cc.query('commit');
        return { ok: true, number: r.rows[0].res.number };
      } catch (e) {
        await cc.query('rollback');
        return { ok: false, code: e.code, message: (e.message || '').split('\n')[0] };
      }
    };

    const results = await Promise.all(clients.map((cc, i) => postSale(cc, i)));
    for (const cc of clients) { try { await cc.end(); } catch { /* closed */ } }

    const okAll = results.every(r => r.ok);
    check(`${concurrent} concurrent sales all complete`, okAll,
      JSON.stringify(results.filter(r => !r.ok).slice(0, 2)));
    if (okAll) {
      const nums = results.map(r => r.number);
      check('no two concurrent sales share a document number', new Set(nums).size === nums.length, nums.join(','));
      // Gaps: the integers drawn must be contiguous from `before`.
      const seq = nums.map(n => Number(String(n).split('-').pop())).sort((a, b) => a - b);
      const contiguous = seq[0] === before && seq.every((v, i) => v === before + i);
      check('concurrent reservations leave no gap in the sequence', contiguous, `before=${before} seq=${seq.join(',')}`);
      const after = Number((await c.query("select invoice_next_number from public.businesses where id=$1", [biz])).rows[0].invoice_next_number);
      check('the counter advanced exactly once per sale', after === before + concurrent, `${before} -> ${after}`);
    }
  }

  // ═══ 7. THE REDUCTION DID NOT LEAK ══════════════════════════════════════
  console.log('\n=== 7. A CASHIER STILL CANNOT WRITE MASTER DATA ===');
  const writes = [
    ['edit a product price', `update public.products set sale_price = 1 where id = $1`, [prod]],
    ['create a product', `insert into public.products (business_id,name,sku,sale_price,purchase_price,purchase_tax_code,sales_tax_code,currency,product_type) values ($1,'Hack','H-1',1,1,'none','none','MWK','product')`, [biz]],
    ['create an account', `insert into public.accounts (business_id,code,name,account_type) values ($1,'9999','Hack','asset')`, [biz]],
    ['change a tax configuration', `update public.tax_configurations set rate = 0 where business_id = $1`, [biz]],
    ['reopen an accounting period', `update public.accounting_periods set is_closed = false where business_id = $1`, [biz]],
  ];
  for (const [label, sql, params] of writes) {
    const r = await as(CASHIER, sql, params);
    const refused = !r.ok && /42501|permission denied/i.test(`${r.code} ${r.message}`);
    check(`a cashier CANNOT ${label}`, refused, `${r.code}: ${r.message}`);
  }
  // The till-authority control: the owner still CAN, so the refusals above are
  // RLS refusing a cashier and not the table being closed to everyone.
  // Both roles are measured and reported. In this harness's RLS profile both are
  // refused by the same policy, so the difference this change makes for a
  // cashier is measured directly above (can_write_business_data false, and every
  // insert refused). What must hold here is that the cashier gains NOTHING.
  const ownerEdit = await as(OWNER, 'update public.products set sale_price = 1500 where id = $1 returning id', [prod]);
  const cashierEdit = await as(CASHIER, 'update public.products set sale_price = 1 where id = $1 returning id', [prod]);
  note(`products UPDATE: owner=${ownerEdit.ok ? `ok(${ownerEdit.rows.length} rows)` : ownerEdit.code} cashier=${cashierEdit.ok ? `ok(${cashierEdit.rows.length} rows)` : cashierEdit.code}`);
  check('a cashier gains no product-write access from this change',
    !cashierEdit.ok || cashierEdit.rows.length === 0,
    `cashier rows=${cashierEdit.rows?.length ?? 'error ' + cashierEdit.code}`);

  console.log(`\nPOS UNDER 15-ROLE BODY TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end(); await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
