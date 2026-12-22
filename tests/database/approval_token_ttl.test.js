// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// APPROVAL TOKENS LAST 30 MINUTES AT MOST, 15 BY DEFAULT
//
//   20270226000000 replaces the 240-minute ceiling on both token-minting
//   functions with a 30-minute maximum, and keeps the 15-minute default.
//
//   The interesting part is not the number. It is that a request ABOVE the
//   ceiling is REFUSED rather than silently shortened: the caller is handed
//   expires_at back and shows it in the UI, so a silent clamp puts a time on a
//   supervisor's screen that no one agreed to. Four hours of that is how the
//   original defect stayed invisible.
//
// WHAT IS ASSERTED
//
//   1. The default (no argument, and explicit null) is 15 minutes.
//   2. 1..30 are accepted and honoured exactly -- the stored expires_at really
//      is that many minutes out, not just the returned JSON.
//   3. 31 and 240 are REFUSED with 22023 -- not clamped to 30, not clamped to
//      240. The old window cannot be reached any more.
//   4. 0 and negatives are refused with 22023.
//   5. Both minting functions behave identically, because they share
//      _ledgr_approval_ttl_minutes.
//   6. No token row is written when a request is refused.
//   7. The gates, grants and definer rights are unchanged: a cashier may still
//      ask, a viewer may not, anon may not.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54365);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');

const OWNER   = '99000000-0000-0000-0000-000000000001';
const MANAGER = '99000000-0000-0000-0000-000000000002';
const CASHIER = '99000000-0000-0000-0000-000000000003';
const VIEWER  = '99000000-0000-0000-0000-000000000004';

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgttl/data';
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
  const EXT = process.env.LEDGR_LEGACY_EXTENSION_DIR || path.resolve(
  process.cwd(),
  'node_modules',
  '@embedded-postgres',
  `${process.platform}-${process.arch}`,
  'native/share/postgresql/extension',
);
if (!fs.existsSync(EXT)) {
  throw new Error(`PostgreSQL extension directory does not exist: ${EXT}`);
}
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
  for (const [id, email, role] of [
    [OWNER, 'o@ttl.test', 'owner'], [MANAGER, 'm@ttl.test', 'manager'],
    [CASHIER, 'c@ttl.test', 'cashier'], [VIEWER, 'v@ttl.test', 'viewer'],
  ]) {
    await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
      [id, email, JSON.stringify({ full_name: email })]);
    await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [id, email]);
    void role;
  }
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const biz = (await c.query(
    "select public.create_business_with_owner($1,'TTL Co','R','TT',null,false,'MWK','07-01','Africa/Blantyre',null,'Blantyre','Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['TTL Co'])).rows[0].id;
  const branch = (await c.query(
    "insert into public.branches (business_id,name,code,is_active) values ($1,'Main','MAIN',true) returning id", [biz])).rows[0].id;
  for (const [uid, role] of [[MANAGER, 'manager'], [CASHIER, 'cashier'], [VIEWER, 'viewer']]) {
    await c.query('insert into public.business_users(business_id,user_id,role,is_active,branch_id) values($1,$2,$3,true,$4)',
      [biz, uid, role, branch]);
  }
  const cust = (await c.query(
    "insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt) values ($1,'Customer','customer',true,false) returning id",
    [biz])).rows[0].id;
  // A paid sale to hang the approvals on.
  const inv = (await c.query(
    `insert into public.invoices (business_id, invoice_number, invoice_type, status, contact_id,
        issue_date, due_date, currency, exchange_rate, original_currency, original_amount,
        functional_currency, functional_amount, rate_date, rate_is_stale, subtotal, discount_amount,
        discount_percent, taxable_amount, vat_amount, wht_amount, total_amount, amount_paid, branch_id)
     values ($1,'TTL-0001','sales','paid',$2,'2026-12-06','2026-12-06','MWK',1,'MWK',750,
        'MWK',750,'2026-12-06',false,750,0,0,750,0,0,750,750,$3) returning id`,
    [biz, cust, branch])).rows[0].id;
  const prod = (await c.query(
    `insert into public.products (business_id, name, sku, product_type, track_inventory, is_active,
        purchase_price, sale_price, reorder_level, reorder_quantity, purchase_tax_code, sales_tax_code,
        currency, cogs_account_id, inventory_account_id, sales_account_id)
     select $1,'Widget','WID','product',false,true,500,750,5,10,'none','none','MWK',
            (select id from public.accounts where business_id=$1 and code='5100'),
            (select id from public.accounts where business_id=$1 and code='1141'),
            (select id from public.accounts where business_id=$1 and code='4110')
     returning id`, [biz])).rows[0].id;
  // request_pos_price_override is gated on the retail operating model, exactly
  // as the till is.
  await c.query("update public.businesses set operating_models=array['RETAIL'], plan_tier='growth', plan_expires_at='2099-01-01'::date where id=$1", [biz]);
  await c.query("select set_config('request.jwt.claim.role','',false)");
  note(`business ${biz}`);

  const as = async (uid, sql, params = []) => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [uid]);
      await c.query('set local role authenticated');
      const r = await c.query(sql, params);
      await c.query('commit');
      return { ok: true, rows: r.rows };
    } catch (e) {
      await c.query('rollback');
      return { ok: false, code: e.code, message: (e.message || '').split('\n')[0] };
    }
  };

  // approve/refund/void: request_pos_approval
  const requestApproval = (uid, ttl) => as(uid,
    ttl === undefined
      ? 'select public.request_pos_approval($1,$2,$3) as r'
      : 'select public.request_pos_approval($1,$2,$3,null,null,$4) as r',
    ttl === undefined ? [biz, 'refund_sale', inv] : [biz, 'refund_sale', inv, ttl]);

  // price overrides: request_pos_price_override
  const requestOverride = (uid, ttl) => as(uid,
    ttl === undefined
      ? 'select public.request_pos_price_override($1,$2,$3,$4) as r'
      : 'select public.request_pos_price_override($1,$2,$3,$4,null,null,$5) as r',
    ttl === undefined ? [biz, 'price', prod, 800] : [biz, 'price', prod, 800, ttl]);

  const minutesOut = async (table, token) => {
    const r = await c.query(
      `select round(extract(epoch from (expires_at - now())) / 60) as m from public.${table} where token = $1`, [token]);
    return r.rows[0] ? Number(r.rows[0].m) : null;
  };
  const tokenCount = async (table) => Number((await c.query(`select count(*)::int n from public.${table}`)).rows[0].n);

  // ═══ 1. THE POLICY FUNCTION ITSELF ═══════════════════════════════════════
  console.log('\n=== 1. THE TTL POLICY ===');
  const policy = async (v) => (await c.query('select public._ledgr_approval_ttl_minutes($1) as m', [v])).rows[0].m;
  check('no argument defaults to 15 minutes', Number(await policy(null)) === 15, await policy(null));
  check('1 minute is accepted', Number(await policy(1)) === 1);
  check('15 minutes is accepted unchanged', Number(await policy(15)) === 15);
  check('30 minutes (the maximum) is accepted', Number(await policy(30)) === 30);

  for (const [label, v] of [['31', 31], ['45', 45], ['240 (the old window)', 240], ['1440', 1440]]) {
    const r = await c.query('select public._ledgr_approval_ttl_minutes($1) as m', [v]).catch((e) => ({ code: e.code }));
    check(`${label} minutes is REFUSED with 22023, not clamped`, r.code === '22023', `got ${JSON.stringify(r.rows || r.code)}`);
  }
  for (const [label, v] of [['0', 0], ['-5', -5]]) {
    const r = await c.query('select public._ledgr_approval_ttl_minutes($1) as m', [v]).catch((e) => ({ code: e.code }));
    check(`${label} minutes is refused with 22023`, r.code === '22023');
  }

  // ═══ 2. request_pos_approval ═════════════════════════════════════════════
  console.log('\n=== 2. request_pos_approval ===');
  const before = await tokenCount('pos_approvals');
  const def = await requestApproval(CASHIER);
  check('a cashier may still request an approval', def.ok, def.ok ? '' : `${def.code}: ${def.message}`);
  if (def.ok) {
    const m = await minutesOut('pos_approvals', def.rows[0].r.token);
    check('the default token expires in 15 minutes (read from the row, not the JSON)',
      m === 15, `${m} minutes`);
  }

  const thirty = await requestApproval(CASHIER, 30);
  check('a 30-minute request is honoured', thirty.ok, thirty.ok ? '' : `${thirty.code}: ${thirty.message}`);
  if (thirty.ok) {
    const m = await minutesOut('pos_approvals', thirty.rows[0].r.token);
    check('the stored expiry really is 30 minutes out', m === 30, `${m} minutes`);
  }

  const one = await requestApproval(CASHIER, 1);
  check('a 1-minute request is honoured', one.ok && (await minutesOut('pos_approvals', one.rows[0].r.token)) === 1);

  const countBefore31 = await tokenCount('pos_approvals');
  const thirtyOne = await requestApproval(CASHIER, 31);
  check('a 31-minute request is REFUSED with 22023', thirtyOne.ok === false && thirtyOne.code === '22023',
    `${thirtyOne.code}: ${thirtyOne.message}`);
  check('no token row is written for a refused request',
    (await tokenCount('pos_approvals')) === countBefore31,
    `${countBefore31} -> ${await tokenCount('pos_approvals')}`);

  const fourHours = await requestApproval(CASHIER, 240);
  check('the old 240-minute window can no longer be minted (22023)',
    fourHours.ok === false && fourHours.code === '22023', `${fourHours.code}: ${fourHours.message}`);
  check('and it is a refusal, not a silent clamp to 30',
    fourHours.ok === false, 'a clamped request would have returned a token');

  const zero = await requestApproval(CASHIER, 0);
  check('a zero-minute request is refused with 22023', zero.ok === false && zero.code === '22023');

  // ═══ 3. request_pos_price_override ═══════════════════════════════════════
  console.log('\n=== 3. request_pos_price_override ===');
  const pDef = await requestOverride(CASHIER);
  check('a cashier may still request a price override', pDef.ok, pDef.ok ? '' : `${pDef.code}: ${pDef.message}`);
  if (pDef.ok) {
    const m = await minutesOut('pos_price_overrides', pDef.rows[0].r.token);
    check('the override default is also 15 minutes', m === 15, `${m} minutes`);
  }
  const pThirty = await requestOverride(CASHIER, 30);
  check('a 30-minute override request is honoured',
    pThirty.ok && (await minutesOut('pos_price_overrides', pThirty.rows[0].r.token)) === 30);
  const pTooLong = await requestOverride(CASHIER, 31);
  check('a 31-minute override request is refused with 22023',
    pTooLong.ok === false && pTooLong.code === '22023', `${pTooLong.code}: ${pTooLong.message}`);
  const pOld = await requestOverride(CASHIER, 240);
  check('the old 240-minute override window is refused too',
    pOld.ok === false && pOld.code === '22023', `${pOld.code}: ${pOld.message}`);

  // ═══ 4. THE GATES ARE UNCHANGED ══════════════════════════════════════════
  console.log('\n=== 4. GATES AND GRANTS UNCHANGED ===');
  const viewer = await requestApproval(VIEWER);
  check('a viewer still cannot request an approval (42501)',
    viewer.ok === false && viewer.code === '42501', `${viewer.code}: ${viewer.message}`);

  const anon = (await c.query(
    "select has_function_privilege('anon', 'public.request_pos_approval(uuid,text,uuid,numeric,text,integer)', 'EXECUTE') as can")).rows[0];
  check('anon still cannot execute request_pos_approval', anon.can === false);
  const auth = (await c.query(
    `select has_function_privilege('authenticated', p.oid, 'EXECUTE') as can
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname in ('request_pos_approval','request_pos_price_override','_ledgr_approval_ttl_minutes')`)).rows;
  check('authenticated can execute all three functions', auth.every((r) => r.can === true) && auth.length === 3);
  const definers = (await c.query(
    `select count(*)::int n from pg_proc p join pg_namespace n2 on n2.oid = p.pronamespace
      where n2.nspname='public' and p.proname in ('request_pos_approval','request_pos_price_override') and p.prosecdef`)).rows[0];
  check('both minting functions are still SECURITY DEFINER', Number(definers.n) === 2);

  // ═══ 5. THE OLD CEILING IS GONE FROM THE SOURCE ══════════════════════════
  console.log('\n=== 5. NO SURVIVING 240-MINUTE CLAMP ===');
  const clamps = (await c.query(
    `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.proname in ('request_pos_approval','request_pos_price_override')
        and p.prosrc ~* 'least\\s*\\([^)]*240'`)).rows;
  check('neither minting function computes its own 240-minute ceiling', clamps.length === 0,
    clamps.map((r) => r.proname).join(','));

  note(`tokens minted during this run: ${before} -> ${await tokenCount('pos_approvals')}`);
  console.log(`\nAPPROVAL TOKEN TTL TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end(); await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
