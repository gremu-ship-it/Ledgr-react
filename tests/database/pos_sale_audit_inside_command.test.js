// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// THE SALE'S AUDIT ENTRY IS WRITTEN BY THE SALE (20270227000000)
//
// Before that migration, post_pos_sale wrote nothing to audit_log. The entry
// came from a separate client call, after the RPC had committed, and its
// failure was reported rather than thrown. Production showed the result: 7
// POS invoices (pos_shift_id not null) in one business, 0 pos_sale audit rows.
//
// WHAT IS ASSERTED
//
//   1. A completed sale writes exactly one 'pos_sale' row, naming the invoice
//      the command created and the number it reserved.
//   2. That row is hash-chained: prev_hash is the business's previous entry and
//      entry_hash links, so it verifies with the same rule as every other row.
//   3. Replaying the same clientKey writes NO second row.
//   4. A cashier writes it, through post_pos_sale_plan_gated, under the
//      15-role can_write_business_data body.
//   5. A sale that rolls back leaves no row; and an AUDIT FAILURE rolls the
//      whole sale back -- no invoice, no stock movement, no journal entry.
//   6. Four concurrent sales write four audit rows in one unbroken chain.
//   7. No client role can append such a row directly.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54374);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');

const OWNER = '89000000-0000-0000-0000-000000000001';
const CASHIER = '89000000-0000-0000-0000-000000000011';
const CASHIERS = [
  '89000000-0000-0000-0000-000000000021',
  '89000000-0000-0000-0000-000000000022',
  '89000000-0000-0000-0000-000000000023',
  '89000000-0000-0000-0000-000000000024',
];

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgauditsale/data';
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

  // ── Fixture ───────────────────────────────────────────────────────────────
  for (const [i, id] of [OWNER, CASHIER, ...CASHIERS].entries()) {
    await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
      [id, `u${i}@auditsale.test`, JSON.stringify({ full_name: `User ${i}` })]);
    await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing',
      [id, `User ${i}`]);
  }
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const biz = (await c.query(
    "select public.create_business_with_owner($1,'Audit Sale','R','AS',null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['Audit Sale Co'])).rows[0].id;
  const branch = (await c.query(
    "insert into public.branches (business_id,name,code,is_active) values ($1,'Main','MAIN',true) returning id",
    [biz])).rows[0].id;
  await c.query('insert into public.business_users(business_id,user_id,role,is_active,branch_id) values($1,$2,$3,true,$4)',
    [biz, CASHIER, 'cashier', branch]);
  for (const uid of CASHIERS) {
    await c.query('insert into public.business_users(business_id,user_id,role,is_active,branch_id) values($1,$2,$3,true,$4)',
      [biz, uid, 'cashier', branch]);
  }
  const loc = (await c.query(
    "insert into public.inventory_locations (business_id,name,is_active,is_default,branch_id) values ($1,'Main',true,true,$2) returning id",
    [biz, branch])).rows[0].id;
  const walkin = (await c.query(
    "insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt) values ($1,'Walk-in','customer',true,false) returning id",
    [biz])).rows[0].id;
  const prod = (await c.query(
    `insert into public.products (business_id, name, sku, product_type, track_inventory, is_active,
        purchase_price, sale_price, reorder_level, reorder_quantity, purchase_tax_code, sales_tax_code,
        currency, cogs_account_id, inventory_account_id, sales_account_id)
     select $1,'Widget','WID','product',true,true,500,750,5,10,'none','none','MWK',
            (select id from public.accounts where business_id=$1 and code='5100'),
            (select id from public.accounts where business_id=$1 and code='1141'),
            (select id from public.accounts where business_id=$1 and code='4110')
     returning id`, [biz])).rows[0].id;
  await c.query(`insert into public.inventory_balances
      (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, quantity_available, average_cost)
     values ($1,$2,$3,500,0,500,500)`, [biz, prod, loc]);
  await c.query("update public.businesses set operating_models=array['RETAIL'], plan_tier='growth', plan_expires_at='2099-01-01'::date where id=$1", [biz]);
  await c.query("select set_config('request.jwt.claim.role','',false)");

  // ── One open shift for the cashier ────────────────────────────────────────
  const cc = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await cc.connect();
  const terminal = (await c.query(
    'insert into public.pos_terminals (business_id,name,branch_id,code) values ($1,$2,$3,$4) returning id',
    [biz, 'Till A', branch, 'TA'])).rows[0].id;
  await cc.query('begin');
  await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIER]);
  await cc.query('set local role authenticated');
  const shift = (await cc.query('select public.open_pos_shift_command($1::jsonb) as res',
    [JSON.stringify({ business_id: biz, terminal_id: terminal, command_key: 'as-open-1', opening_cash: 1000 })])).rows[0].res.shift_id;
  await cc.query('commit');
  ok('cashier opened a shift');

  const saleBody = (key, shiftId = shift, terminalId = terminal) => ({
    business_id: biz, terminal_id: terminalId, client_key: key, receipt_number: `REC-${key.slice(0, 8)}`,
    shift_id: shiftId, cash_sales: 750, other_sales: 0, is_credit_sale: false,
    customer: { name: 'Walk-in' },
    invoice: {
      contact_id: walkin, branch_id: branch, invoice_type: 'sales', status: 'paid',
      issue_date: '2026-12-06', due_date: '2026-12-06',
      currency: 'MWK', original_currency: 'MWK', exchange_rate: 1, original_amount: 750,
      functional_currency: 'MWK', functional_amount: 750, subtotal: 750,
      discount_amount: 0, discount_percent: 0, taxable_amount: 750, vat_amount: 0, wht_amount: 0,
      total_amount: 750, rate_date: '2026-12-06', rate_is_stale: false, created_by: 'cashier',
    },
    lines: [{ line_number: 1, description: 'Widget', quantity: 1, unit_price: 750,
              discount_percent: 0, discount_amount: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0,
              line_total: 750, product_id: prod, location_id: loc }],
    payments: [{ amount: 750, payment_method: 'cash', currency: 'MWK', exchange_rate: 1,
                 functional_amount: 750, payment_date: '2026-12-06', client_key: key.slice(0, 34) + 'a2' }],
  });

  const postSale = async (key) => {
    await cc.query('begin');
    try {
      await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIER]);
      await cc.query('set local role authenticated');
      const r = await cc.query('select public.post_pos_sale_plan_gated($1::jsonb) as res', [JSON.stringify(saleBody(key))]);
      await cc.query('commit');
      return { ok: true, invoice: r.rows[0].res.id, number: r.rows[0].res.number };
    } catch (e) {
      await cc.query('rollback');
      return { ok: false, code: e.code, message: (e.message || '').split('\n')[0] };
    }
  };

  const auditRows = async (invoiceId) => (await c.query(
    `select id, event_type, resource_type, resource_id, resource_ref, user_id,
            prev_hash, entry_hash, new_values
       from public.audit_log
      where business_id = $1 and resource_id = $2 and event_type = 'pos_sale'
      order by id`, [biz, invoiceId])).rows;

  const allPosSaleRows = async () => (await c.query(
    "select count(*)::int as n from public.audit_log where business_id = $1 and event_type = 'pos_sale'",
    [biz])).rows[0].n;

  // ── How the chain is checked ──────────────────────────────────────────────
  // verify_audit_chain cannot be used: on production audit_log.resource_id is
  // uuid and verify_audit_chain passes it to audit_chain_hash's text parameter
  // with no cast (CORE-005). It also cannot validate log_table_change rows,
  // which use a different scheme (also CORE-005). What this migration promises
  // is narrower: the entry IT writes is an audit_chain_hash entry linked to
  // its predecessor. Recompute server-side (occurred_at is microsecond
  // precision; a JS Date would round to milliseconds).
  const entryChains = async (auditId) => {
    const r = (await c.query(
      `with target as (
         select al.*,
                (select prev.entry_hash
                   from public.audit_log prev
                  where prev.business_id = al.business_id and prev.id < al.id
                  order by prev.id desc limit 1) as actual_predecessor
           from public.audit_log al
          where al.id = $1
       )
       select
         entry_hash = public.audit_chain_hash(
           prev_hash, business_id, user_id, occurred_at, event_type, resource_type,
           resource_id::text, resource_ref, old_values, new_values, notes) as hash_ok,
         prev_hash is not distinct from actual_predecessor as link_ok
       from target`, [auditId])).rows[0];
    return r || { hash_ok: false, link_ok: false };
  };

  // ── 1. A sale writes exactly one entry, naming its own invoice ────────────
  const key1 = crypto.randomUUID();
  const sale1 = await postSale(key1);
  if (!sale1.ok) { bad('cashier posts a sale', `${sale1.code}: ${sale1.message}`); }
  else {
    ok('cashier posts a sale');
    const rows = await auditRows(sale1.invoice);
    check('the sale wrote exactly one pos_sale entry', rows.length === 1, `${rows.length} rows`);
    if (rows.length === 1) {
      const r = rows[0];
      check('it names the invoice the command created', r.resource_id === sale1.invoice);
      check('it records resource_type invoices', r.resource_type === 'invoices');
      check('the resource_ref is the number the command reserved', r.resource_ref === sale1.number,
        `${r.resource_ref} vs ${sale1.number}`);
      check('the actor is the cashier who posted it', r.user_id === CASHIER);
      check('the new_values name that same invoice',
        r.new_values && r.new_values.invoiceId === sale1.invoice,
        JSON.stringify(r.new_values));
      check('the new_values carry the reserved number',
        r.new_values && r.new_values.invoiceNumber === sale1.number);
    }
  }

  // ── 2. Replaying the clientKey appends nothing ────────────────────────────
  const beforeReplay = await allPosSaleRows();
  const replay = await postSale(key1);
  check('the replay succeeds', replay.ok, replay.message);
  if (replay.ok) {
    check('the replay returns the same invoice', replay.invoice === sale1.invoice);
    const afterReplay = await allPosSaleRows();
    check('the replay appends no second entry', afterReplay === beforeReplay,
      `${beforeReplay} -> ${afterReplay}`);
  }

  // ── 3. The entry is a real chain entry, linked to its predecessor ────────
  {
    const saleEntry = (await auditRows(sale1.invoice))[0];
    const chain = await entryChains(saleEntry.id);
    check('the entry hash recomputes from the row it was written for', chain.hash_ok === true);
    check('the entry links to the row that preceded it', chain.link_ok === true);
  }

  // ── 4. A rolled-back sale leaves no entry ─────────────────────────────────
  const beforeRollback = await allPosSaleRows();
  const key2 = crypto.randomUUID();
  await cc.query('begin');
  await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIER]);
  await cc.query('set local role authenticated');
  await cc.query('select public.post_pos_sale_plan_gated($1::jsonb) as res', [JSON.stringify(saleBody(key2))]);
  await cc.query('rollback');
  check('a rolled-back sale leaves no audit entry', (await allPosSaleRows()) === beforeRollback,
    `${beforeRollback} -> ${await allPosSaleRows()}`);

  // ── 5. It is written in the sale's transaction, not after it ──────────────
  const key3 = crypto.randomUUID();
  await cc.query('begin');
  await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIER]);
  await cc.query('set local role authenticated');
  const pending = (await cc.query('select public.post_pos_sale_plan_gated($1::jsonb) as res',
    [JSON.stringify(saleBody(key3))])).rows[0].res;
  const duringSale = await allPosSaleRows();
  await cc.query('commit');
  const afterCommit = await allPosSaleRows();
  check('the entry is not visible before the sale commits', duringSale === beforeRollback,
    `${duringSale} during vs ${beforeRollback} before`);
  check('the entry is visible once the sale commits', afterCommit === beforeRollback + 1,
    `${beforeRollback} -> ${afterCommit}`);
  check('the committed sale has exactly one entry', (await auditRows(pending.id)).length === 1);

  // ── 6. No client role can append one directly ────────────────────────────
  const canCall = (await c.query(
    `select has_function_privilege('authenticated',
       'public._ledgr_pos_audit_entry(uuid,text,uuid,text,jsonb,text)','EXECUTE') as a,
            has_function_privilege('anon',
       'public._ledgr_pos_audit_entry(uuid,text,uuid,text,jsonb,text)','EXECUTE') as b`)).rows[0];
  check('authenticated cannot call the writer', canCall.a === false);
  check('anon cannot call the writer', canCall.b === false);
  check('the writer is SECURITY DEFINER', (await c.query(
    `select prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='_ledgr_pos_audit_entry'`)).rows[0].prosecdef === true);
  const directInsert = (await c.query(
    `select has_table_privilege('authenticated','public.audit_log','INSERT') as ins,
            has_table_privilege('anon','public.audit_log','INSERT') as anon_ins`)).rows[0];
  check('authenticated cannot insert into audit_log', directInsert.ins === false);
  check('anon cannot insert into audit_log', directInsert.anon_ins === false);

  // ── 7. The audit failure rolls the whole sale back ────────────────────────
  // Make the audit insert itself raise, then post a sale: every effect of the
  // sale must be gone -- invoice, invoice lines, stock movement, journal --
  // because the audit write is inside the sale's transaction, not after it.
  const counts = async () => (await c.query(
    `select (select count(*) from public.invoices where business_id=$1)::int as invoices,
            (select count(*) from public.invoice_lines where business_id=$1)::int as lines,
            (select count(*) from public.stock_movements where business_id=$1)::int as moves,
            (select count(*) from public.journal_entries where business_id=$1)::int as journals,
            (select count(*) from public.audit_log where business_id=$1 and event_type='pos_sale')::int as audit`,
    [biz])).rows[0];
  await c.query(`create or replace function public._test_fail_audit_insert() returns trigger
                 language plpgsql as $$ begin raise exception 'forced audit failure'; end; $$`);
  await c.query(`create trigger zz_test_fail_audit before insert on public.audit_log
                 for each row execute function public._test_fail_audit_insert()`);
  const beforeFail = await counts();
  const key4 = crypto.randomUUID();
  let failedCode = null;
  try {
    await cc.query('begin');
    await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIER]);
    await cc.query('set local role authenticated');
    await cc.query('select public.post_pos_sale_plan_gated($1::jsonb) as res', [JSON.stringify(saleBody(key4))]);
    await cc.query('commit');
  } catch (e) {
    failedCode = e.code;
    await cc.query('rollback');
  }
  await c.query('drop trigger if exists zz_test_fail_audit on public.audit_log');
  await c.query('drop function if exists public._test_fail_audit_insert()');
  const afterFail = await counts();
  check('the sale fails when the audit write fails', failedCode !== null, String(failedCode));
  check('no invoice was left behind', afterFail.invoices === beforeFail.invoices,
    `${beforeFail.invoices} -> ${afterFail.invoices}`);
  check('no invoice line was left behind', afterFail.lines === beforeFail.lines,
    `${beforeFail.lines} -> ${afterFail.lines}`);
  check('no stock movement was left behind', afterFail.moves === beforeFail.moves,
    `${beforeFail.moves} -> ${afterFail.moves}`);
  check('no journal entry was left behind', afterFail.journals === beforeFail.journals,
    `${beforeFail.journals} -> ${afterFail.journals}`);
  check('no audit row was left behind', afterFail.audit === beforeFail.audit,
    `${beforeFail.audit} -> ${afterFail.audit}`);

  // ── 8. Four concurrent sales write four rows in one unbroken chain ────────
  const terms = [], shifts = [], conns = [];
  for (let i = 0; i < CASHIERS.length; i++) {
    const t = (await c.query(
      'insert into public.pos_terminals (business_id,name,branch_id,code) values ($1,$2,$3,$4) returning id',
      [biz, `Till C${i}`, branch, `TC${i}`])).rows[0].id;
    terms.push(t);
    conns.push(new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' }));
    await conns[i].connect();
    await conns[i].query('begin');
    await conns[i].query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIERS[i]]);
    await conns[i].query('set local role authenticated');
    const s = (await conns[i].query('select public.open_pos_shift_command($1::jsonb) as res',
      [JSON.stringify({ business_id: biz, terminal_id: t, command_key: `c-open-${i}`, opening_cash: 1000 })])).rows[0].res.shift_id;
    await conns[i].query('commit');
    shifts.push(s);
  }
  const beforeConc = await allPosSaleRows();
  const conc = await Promise.all(conns.map(async (conn, i) => {
    const key = crypto.randomUUID();
    await conn.query('begin');
    try {
      await conn.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIERS[i]]);
      await conn.query('set local role authenticated');
      const r = await conn.query('select public.post_pos_sale_plan_gated($1::jsonb) as res',
        [JSON.stringify(saleBody(key, shifts[i], terms[i]))]);
      await conn.query('commit');
      return { ok: true, invoice: r.rows[0].res.id, number: r.rows[0].res.number, i };
    } catch (e) {
      await conn.query('rollback');
      return { ok: false, code: e.code, message: (e.message || '').split('\n')[0], i };
    }
  }));
  const failedConc = conc.filter((r) => !r.ok);
  check('all four concurrent sales commit', failedConc.length === 0,
    JSON.stringify(failedConc.map((f) => `${f.code}:${f.message}`)));
  const afterConc = await allPosSaleRows();
  check('four concurrent sales write four audit rows', afterConc === beforeConc + 4,
    `${beforeConc} -> ${afterConc}`);
  {
    const rows = (await c.query(
      `select id, prev_hash, entry_hash from public.audit_log
        where business_id = $1 and event_type = 'pos_sale' order by id`, [biz])).rows;
    // The chain is business-wide and includes the trigger's INSERT/UPDATE rows
    // between the sales, so consecutive pos_sale rows do not link to each
    // other directly -- each links to whatever row actually preceded it. What
    // must hold: every pair is linked through audit_log (recomputed below),
    // and no pos_sale row's prev_hash points forward or at itself.
    let unbroken = true;
    for (const r of rows) {
      const pred = (await c.query(
        `select entry_hash from public.audit_log
          where business_id = $1 and id < $2 order by id desc limit 1`, [biz, r.id])).rows[0];
      if (r.prev_hash !== (pred ? pred.entry_hash : null)) unbroken = false;
    }
    check('each pos_sale entry links to the row that preceded it (one unbroken chain)', unbroken,
      JSON.stringify(rows.map((r) => `${r.id}:${(r.prev_hash || '').slice(0, 8)}->${(r.entry_hash || '').slice(0, 8)}`)));
    let allGood = true;
    for (const r of rows) {
      const ch = await entryChains(r.id);
      if (!ch.hash_ok) allGood = false;
    }
    check('every pos_sale entry hash recomputes', allGood);
  }
  for (const conn of conns) await conn.end();

  // ── 9. The cashier runs under the 15-role body through the plan-gated path ─
  {
    const role = (await c.query(
      "select role::text as r from public.business_users where business_id=$1 and user_id=$2",
      [biz, CASHIER])).rows[0].r;
    check('the posting actor is a cashier', role === 'cashier', role);
    check('the cashier had can_operate_pos', (await c.query(
      "select public.can_operate_pos($1) as ok", [biz])).rows[0].ok === true);
    const cwbd = (await c.query(
      `select prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='can_write_business_data'`)).rows[0].prosrc;
    check('the 15-role can_write_business_data is in force',
      cwbd.includes('sales_manager') && cwbd.includes('customer_service_rep'));
    // A cashier cannot write a non-till audit event; the sale still wrote its own.
    let refused = null;
    try {
      await cc.query('begin');
      await cc.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [CASHIER]);
      await cc.query('set local role authenticated');
      await cc.query("select public.log_manual_audit_event(p_business_id := $1, p_event_type := 'period_locked', p_resource_type := 'accounting_periods', p_resource_id := $2)",
        [biz, '0ea4b7c1-0000-4000-8000-000000000042']);
      await cc.query('rollback');
    } catch (e) { refused = e.code; await cc.query('rollback'); }
    check('a cashier still cannot write a non-till audit event', refused === '42501', String(refused));
    const rows = await auditRows(sale1.invoice);
    check('the cashier-posted sale carries its entry', rows.length === 1);
  }

  // ── 10. Every entry the sale wrote is a well-formed chain entry ──────────
  {
    const written = (await c.query(
      `select id from public.audit_log
        where business_id = $1 and event_type = 'pos_sale' order by id`, [biz])).rows;
    let allGood = written.length > 0;
    for (const row of written) {
      const chain = await entryChains(row.id);
      if (!chain.hash_ok || !chain.link_ok) allGood = false;
    }
    check(`all ${written.length} pos_sale entries hash and link correctly`, allGood);
  }
  note(`pos_sale entries for this business: ${await allPosSaleRows()}`);

  await cc.end();
  await c.end();

  console.log(`\nPOS SALE AUDIT TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
