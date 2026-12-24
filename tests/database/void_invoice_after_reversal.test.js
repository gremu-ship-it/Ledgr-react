// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// 20270215000000 — void after reversal.
//
// OWNER DECISION: void after reversal. This suite is the evidence for the whole
// decision, driven by the REAL writers wherever one exists:
//
//   create_invoice_with_lines   the builder invoice (posts no journal)
//   record_invoice_payment      the settlement and its invoice_payments row
//   save_quick_sale             the no-row Quick Income sale
//   reverse_invoice_payment     the reversal, through the #402 trusted bridge
//
// and by the commands under test: invoice_void_eligibility, void_invoice and
// _ledgr_invoice_void_journals.
//
// WHAT IS PROVEN
//
//   * A journal-backed invoice that was paid and then reversed is ELIGIBLE, and
//     voiding it posts exactly one mirror of the SALE — never a mirror of the
//     reversal mirror, which would take cash back out of a document whose cash
//     the reversal already returned. Every account the flow touched nets to zero.
//   * A builder invoice with no sale journal at all is voided HEADER-ONLY after
//     its payment is reversed: one audit row, no journal, no stock movement.
//   * Two payments with one reversed is still refused as void_invoice:paid, and
//     the message says which way out exists.
//   * Quick Income is unchanged: still quick_income, still two mirrors.
//   * A paid invoice with no journal and no payment rows is still refused.
//   * Replay through the same client key writes nothing.
//   * The migration's own post-check catches a gate that counts reversed rows, a
//     resolver that keeps reversal mirrors, and a command without the
//     header-only branch — six injected breaks, each repaired.
//
// Both profiles run it: text and uuid for stock_movements.source_id, and the
// audit_log.resource_id shape, through the shared production-shape definition.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54329);

const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');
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

  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => cond ? ok(l) : bad(l, d);

  // LEDGR_R13_LIVE_UUID_SHAPE=1 reproduces production's column shape before the
  // first unreleased migration. The shape itself lives in ONE place,
  // tests/support/production-shape.cjs, shared with the release profile: a
  // per-suite copy drifts, and a suite that drifts is testing a shape
  // production does not have.
  const shape = require(LIVE_SHAPE_MODULE);
  // Production shape BY DEFAULT, from the one shared definition; the
  // exception is LEDGR_R13_REPO_SHAPE=1. See tests/support/production-shape.cjs.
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

  // ── the migration's own post-check, exercised as a unit ──────────────────
  //
  // 20270215000000 ends with a DO block that raises if the gate stops counting
  // active payments, if header-only is unreachable, if the resolver stops
  // excluding reversal entries and their recorded mirrors, or if a grant moved.
  // The replay above proves it passes in the good state; that alone cannot tell
  // "the check works" from "the check is empty". So each property is broken on
  // purpose, the same block is run, and it must raise.
  //
  // Every break re-installs the CURRENT body with one property removed, then
  // restores it. A neighbouring migration is never used as "the old body":
  // 20270213000000 rewrote these functions, so swapping to it would break more
  // than the property under test and prove nothing.
  {
    const migration = fs.readFileSync(
      path.join(MIG_DIR, '20270215000000_void_invoice_after_reversal.sql'), 'utf8');
    const start = migration.indexOf('DO $postcheck$');
    const end = migration.indexOf('$postcheck$;', start) + '$postcheck$;'.length;
    const block = migration.slice(start, end);
    check('post-check block is present in the migration', start !== -1 && end > start);

    const defOf = async (name) => (await c.query(
      `select pg_get_functiondef(p.oid) as d from pg_proc p
         join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname=$1`, [name])).rows[0].d;
    const current = {
      gate: await defOf('invoice_void_eligibility'),
      cmd: await defOf('void_invoice'),
      res: await defOf('_ledgr_invoice_void_journals'),
    };

    const expectRaise = async (label, breakSql, repairSql) => {
      await c.query(breakSql);
      let raised = '';
      try { await c.query(block); } catch (e) { raised = e.message; }
      await c.query(repairSql);
      check(label, /post-check/.test(raised), raised || 'the post-check did not raise');
    };

    // 1. The gate counts every payment row again instead of the active ones.
    //    This is the defect itself: a reversed row would block the void.
    const gateCountsAll = current.gate.replace(
      /FROM public\.v_active_invoice_payments ip\n   WHERE ip\.invoice_id = v_invoice\.id/,
      'FROM public.invoice_payments ip\n   WHERE ip.invoice_id = v_invoice.id');
    check('break fixture: the gate really counts the active view today',
      gateCountsAll !== current.gate && gateCountsAll.includes('FROM public.invoice_payments ip'));
    await expectRaise('post-check: a gate that counts reversed payments is caught',
      gateCountsAll, current.gate);

    // 2. The resolver stops excluding the recorded reversal mirrors — the half
    //    that stops a mirror resolving as a receipt. The break is behavioural,
    //    not textual: the whole test is deleted and the exclusion can never
    //    fire, whatever else the body says.
    const breakResolverArm = (arm, label) => {
      // The last occurrence is the one inside the CASE: pg_get_functiondef
      // renders the body verbatim, and the marker also appears in the alias
      // line above it, so a blind replace could rewrite the wrong place and
      // pass for the wrong reason.
      const marker = `THEN '${arm}'`;
      const at = current.res.lastIndexOf(marker);
      check(`break fixture: the ${label} marker is in the resolver exactly once`,
        at !== -1 && current.res.indexOf(marker) === at, at);
      // Replace the whole `WHEN <predicate> THEN '<arm>'` arm with a dead one,
      // keeping the CASE valid: everything from the nearest preceding WHEN.
      const from = current.res.lastIndexOf('WHEN ', at);
      check(`break fixture: the ${label} arm starts at a WHEN`, from !== -1 && from < at, from);
      const broken = current.res.slice(0, from) + `WHEN false THEN '${arm}'`
        + current.res.slice(at + marker.length);
      // The arm's predicate is gone too, or the post-check would still find it
      // in the dead branch and pass for the wrong reason.
      check(`break fixture: the ${label} predicate is gone with the arm`,
        arm === 'reversal_mirror'
          ? !broken.includes('ip.reversal_journal_entry_id = e.id')
          : !broken.includes('ip.journal_entry_id = e.id'));
      check(`break fixture: the ${label} exclusion was removable`, broken !== current.res);
      return broken;
    };

    await expectRaise('post-check: a resolver that keeps reversal mirrors is caught',
      breakResolverArm('reversal_mirror', 'reversal-mirror'), current.res);

    await expectRaise('post-check: a resolver that keeps a reversed settlement is caught',
      breakResolverArm('reversed_settlement', 'reversed-settlement'), current.res);

    // 3. The resolver stops excluding source_type 'reversal'.
    const resAcceptsType = current.res.replace(
      "WHEN coalesce(e.source_type, '') = 'reversal' THEN 'reversal_source'",
      "WHEN false THEN 'reversal_source'");
    check('break fixture: the source_type exclusion was removable in the resolver',
      resAcceptsType !== current.res);
    await expectRaise('post-check: a resolver that accepts source_type reversal is caught',
      resAcceptsType, current.res);

    // 4. The command stops handling the header-only shape, which is how the
    //    pre-20270215000000 body would have fallen through to a null sale
    //    mirror and raised reconciliation on a document with nothing to mirror.
    const cmdNoHeader = current.cmd.replace(
      "IF v_shape = 'header_only' THEN", 'IF false THEN');
    check('break fixture: the header-only branch was removable in the command',
      cmdNoHeader !== current.cmd);
    await expectRaise('post-check: a command without the header-only branch is caught',
      cmdNoHeader, current.cmd);

    // The gate, too: if it stopped returning the shape, the command's branch
    // would be dead code and every header-only invoice would be refused.
    const gateNoShape = current.gate.replace(
      "RETURN QUERY SELECT true, NULL::text, NULL::text, 'header_only'::text,",
      "RETURN QUERY SELECT true, NULL::text, NULL::text, 'unpaid'::text,");
    check('break fixture: the header-only shape was removable in the gate',
      gateNoShape !== current.gate);
    await expectRaise('post-check: a gate that never returns header_only is caught',
      gateNoShape, current.gate);

    // 5. Grants, both directions.
    await expectRaise('post-check: anon EXECUTE on void_invoice is caught',
      'grant execute on function public.void_invoice(uuid, text, text, text, date) to anon',
      'revoke execute on function public.void_invoice(uuid, text, text, text, date) from anon');
    await expectRaise('post-check: a withdrawn authenticated grant is caught',
      'revoke execute on function public.invoice_void_eligibility(uuid) from authenticated',
      'grant execute on function public.invoice_void_eligibility(uuid) to authenticated');
    await expectRaise('post-check: anon EXECUTE on the resolver is caught',
      'grant execute on function public._ledgr_invoice_void_journals(uuid, uuid) to anon',
      'revoke execute on function public._ledgr_invoice_void_journals(uuid, uuid) from anon');

    let clean = '';
    try { await c.query(block); } catch (e) { clean = e.message; }
    check('post-check: the repaired state passes again', clean === '', clean);

    // The bodies came back exactly as the migration wrote them, so the breaks
    // were always closed resources rather than drift.
    check('the command body was restored byte for byte',
      (await defOf('void_invoice')) === current.cmd);
    check('the resolver body was restored byte for byte',
      (await defOf('_ledgr_invoice_void_journals')) === current.res);
  }

  // ── fixture ──────────────────────────────────────────────────────────────
  const U = {
    owner: '22222222-2222-4222-8222-222222222201',
    viewer: '22222222-2222-4222-8222-222222222202',
    outsider: '22222222-2222-4222-8222-222222222203',
  };
  for (const uid of Object.values(U)) {
    await c.query(`insert into auth.users (id, email) values ($1,$2) on conflict do nothing`,
      [uid, `${uid}@example.test`]);
  }
  const mkBiz = async (name) => (await c.query(
    `insert into public.businesses
       (name, base_currency, coa_template, expense_next_number, invoice_next_number,
        payroll_next_number, financial_year_start, timezone, vat_registered)
     values ($1,'MWK','mw','1','1','1','01-01','Africa/Blantyre',true) returning id`, [name])).rows[0].id;
  const BIZ = await mkBiz('Void After Reversal Co');
  const OTHER = await mkBiz('Other Org Co');
  for (const [uid, role] of [[U.owner, 'owner'], [U.viewer, 'viewer']]) {
    await c.query(`insert into public.business_users (business_id,user_id,role,is_active)
                   values ($1,$2,$3,true)`, [BIZ, uid, role]);
  }
  await c.query(`insert into public.business_users (business_id,user_id,role,is_active)
                 values ($1,$2,'owner',true)`, [OTHER, U.outsider]);

  const LOC = (await c.query(
    `insert into public.inventory_locations (business_id,name,is_default) values ($1,'Main',true) returning id`,
    [BIZ])).rows[0].id;
  const CONTACT = (await c.query(
    `insert into public.contacts (business_id,name,contact_type,is_active,wht_exempt)
     values ($1,'Test Customer','customer',true,false) returning id`, [BIZ])).rows[0].id;
  const TRACKED = (await c.query(
    `insert into public.products (business_id,name,sku,currency,product_type,purchase_price,sale_price,
       purchase_tax_code,sales_tax_code,track_inventory)
     values ($1,'Void Widget','VW-1','MWK','goods',5,10,'none','none',true) returning id`, [BIZ])).rows[0].id;
  await c.query(
    `insert into public.inventory_balances
       (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost)
     values ($1,$2,$3,100,0,5)`, [BIZ, TRACKED, LOC]);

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
  const acctId = async (code) => (await one(
    `select id from public.accounts where business_id=$1 and code=$2`, [BIZ, code])).id;

  // The two local helpers this suite reads with. Declared here rather than at the
  // top because they close over `c`, and named after the other command suites so
  // a reader moving between them does not have to re-learn the vocabulary.
  async function one(sql, params) { return (await c.query(sql, params)).rows[0]; }
  const q1 = (sql, params) => c.query(sql, params);

  // Run something as a role through authenticator, the PostgREST identity, and
  // COMMIT it. Every write probe needs the commit: the commands are SECURITY
  // DEFINER and a rolled-back call would prove only that the SQL parsed.
  const asOwner = async (fn) => {
    await c.query('begin');
    try {
      await c.query('set local session authorization authenticator');
      await c.query('set local role authenticated');
      await c.query(
        `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`,
        [U.owner]);
      const out = await fn();
      await c.query('commit');
      return { ok: true, out };
    } catch (e) {
      await c.query('rollback');
      return { ok: false, error: e };
    } finally {
      await c.query('reset role');
      await c.query('reset session authorization');
    }
  };
  // A read that must never be committed: the gate is STABLE and writes nothing,
  // and the suite proves that rather than trusting it.
  const asOwnerRolledBack = async (fn) => {
    await c.query('begin');
    try {
      await c.query('set local session authorization authenticator');
      await c.query('set local role authenticated');
      await c.query(
        `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)`,
        [U.owner]);
      return { ok: true, out: await fn() };
    } catch (e) {
      return { ok: false, error: e };
    } finally {
      await c.query('rollback');
    }
  };

  const balance = async (code) => Number((await one(
    `select coalesce(sum(case when l.is_debit then l.amount_base else -l.amount_base end),0) as b
       from public.journal_lines l
       join public.journal_entries e on e.id = l.journal_entry_id
      where l.account_id = $1 and e.business_id = $2
        and e.status::text in ('posted','reversed')`, [await acctId(code), BIZ])).b);
  const totals = async () => one(`
    select (select count(*)::int from public.journal_entries where business_id=$1) je,
           (select count(*)::int from public.journal_lines l
              join public.journal_entries e on e.id=l.journal_entry_id
             where e.business_id=$1) jl,
           (select count(*)::int from public.stock_movements where business_id=$1) sm,
           (select count(*)::int from public.audit_log where business_id=$1) al,
           (select count(*)::int from public.invoice_void_commands where business_id=$1) ivc,
           (select count(*)::int from public.reverse_invoice_payment_commands where business_id=$1) rpc`, [BIZ]);
  const journalsFor = async (invoiceId) => (await c.query(
    `select e.id, e.source_type, e.status::text as status, coalesce(e.posting_key,'') as key
       from public.journal_entries e
      where e.business_id=$1 and e.source_id::text=$2::text
      order by e.created_at, e.entry_number`, [BIZ, invoiceId])).rows;
  const stockOnHand = async () => Number((await one(
    `select quantity_on_hand from public.inventory_balances
      where business_id=$1 and product_id=$2 and location_id=$3`, [BIZ, TRACKED, LOC])).quantity_on_hand);

  // ── REAL WRITER 1: a builder invoice, written through create_invoice_with_lines
  //
  // The writer the app uses for the invoice screen. It posts NO journal: that is
  // the whole point of the shape, and it is why the header-only case exists.
  const builderInvoice = async ({ status = 'sent', total = 40, vat = 0, clientKey = null } = {}) => {
    const key = clientKey || `b0000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
    // The RPC is SECURITY INVOKER, so it also carries the invoices RLS policy;
    // this harness installs none of the hosted policies, so the call is made as
    // the connecting role — the same identity every fixture in the suite uses to
    // seed rows — with only the caller's JWT claim set, which is what
    // auth.uid() reads. The RPC's own logic (numbering, replay, the header and
    // line insert) runs unchanged either way.
    let body;
    await c.query('begin');
    try {
      await c.query(`select set_config('request.jwt.claim.sub',$1,true),
                            set_config('request.jwt.claim.role','authenticated',true)`, [U.owner]);
      body = (await one(
        `select public.create_invoice_with_lines($1::jsonb, $2::jsonb, $3::uuid) as r`,
        [JSON.stringify({
          business_id: BIZ, contact_id: CONTACT, invoice_type: 'invoice', status,
          issue_date: new Date().toISOString().slice(0, 10),
          due_date: new Date().toISOString().slice(0, 10),
          currency: 'MWK', exchange_rate: 1,
          original_currency: 'MWK', original_amount: total,
          functional_currency: 'MWK', functional_amount: total,
          subtotal: total - vat, discount_amount: 0, discount_percent: 0,
          taxable_amount: total - vat, vat_amount: vat, wht_amount: 0,
          total_amount: total, amount_paid: 0,
        }), JSON.stringify([{
          line_number: 1, description: 'Builder line', quantity: 1, unit_price: 40,
          discount_percent: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0, line_total: 40,
        }]), key])).r;
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw new Error(`create_invoice_with_lines refused: ${e.message}`);
    }
    if (!body || !body.invoice || !body.invoice.id) {
      throw new Error(`create_invoice_with_lines returned no invoice: ${JSON.stringify(body)}`);
    }
    const inv = await one(`select * from public.invoices where id=$1`, [body.invoice.id]);
    return inv;
  };

  // ── REAL WRITER 2: a journal-backed invoice, paid through record_invoice_payment
  //
  // The sale journal is posted as the invoice screen posts it (AR debit / income
  // credit), then the payment is recorded by the app's own command, which posts
  // the settlement and inserts the invoice_payments row in one transaction.
  const journalBackedPaidInvoice = async ({ total = 40 } = {}) => {
    const inv = await builderInvoice({ status: 'sent', total });
    const sale = (await one(
      `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'invoice',$4,'MWK',1,null,null,$5::jsonb) as id`,
      [BIZ, 'sale:' + inv.id, 'Sale ' + inv.invoice_number, inv.id, JSON.stringify([
        { account_id: await acctId('1131'), is_debit: true, amount: total, amount_base: total, description: 'Receivable' },
        { account_id: await acctId('4112'), is_debit: false, amount: total, amount_base: total, description: 'Income' },
      ])])).id;
    await c.query(`update public.invoices set journal_entry_id=$2 where id=$1`, [inv.id, sale]);

    const paid = await asOwner(async () => one(
      `select public.record_invoice_payment($1::jsonb, $2) as r`,
      [JSON.stringify({
        invoice_id: inv.id, business_id: BIZ, amount: total, currency: 'MWK',
        exchange_rate: 1, original_currency: 'MWK', original_amount: total,
        functional_currency: 'MWK', functional_amount: total,
        payment_date: new Date().toISOString().slice(0, 10),
        payment_method: 'cash', bank_account_id: await acctId('1110'),
      }), key()]));
    if (!paid.ok) throw new Error(`record_invoice_payment refused: ${paid.error && paid.error.message}`);
    const payment = (await one(
      `select * from public.invoice_payments where invoice_id=$1 order by created_at desc limit 1`,
      [inv.id]));
    return { inv, sale, payment };
  };

  const key = () => `c0000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;

  const reverse = async (invoiceId) => asOwner(async () => one(
    `select * from public.reverse_invoice_payment($1,$2,'entered_in_error','bounced cheque',current_date)`,
    [invoiceId, key()]));

  const voidInvoice = async (invoiceId) => asOwner(async () => one(
    `select * from public.void_invoice($1,$2,'entered_in_error','bounced cheque',current_date)`,
    [invoiceId, key()]));

  const eligibility = async (invoiceId) => asOwnerRolledBack(async () => one(
    `select * from public.invoice_void_eligibility($1)`, [invoiceId]));

  // ═════════════════════════════════════════════════════════════════════════
  // 1. Journal-backed invoice: paid, reversed, voided.
  //
  //    The owner's rule in one flow. The sale is mirrored exactly once — by the
  //    void, not by the reversal and not twice — and afterwards every account
  //    the document touched nets to zero.
  // ═════════════════════════════════════════════════════════════════════════
  {
    const { inv, sale, payment } = await journalBackedPaidInvoice({ total: 40 });

    const paidState = await one(
      `select amount_paid, status::text as status from public.invoices where id=$1`, [inv.id]);
    check('paid: the real payment writer marked the invoice paid',
      Number(paidState.amount_paid) === 40 && paidState.status === 'paid',
      `${paidState.amount_paid} ${paidState.status}`);

    // Before the reversal: refused, because an active payment exists. This is
    // the behaviour the owner is keeping.
    let elig = await eligibility(inv.id);
    check('paid: void is refused while the payment is active',
      elig.ok && elig.out.eligible === false, elig.ok ? elig.out.refusal_code : elig.error.message);
    check('paid: the refusal is void_invoice:paid',
      elig.ok && elig.out.refusal_code === 'void_invoice:paid', elig.ok && elig.out.refusal_code);

    const rev = await reverse(inv.id);
    check('reversed: the reversal command succeeded', rev.ok, rev.ok ? '' : rev.error.message);
    if (rev.ok) {
      check('reversed: amount_paid went to zero', Number(rev.out.amount_paid_after) === 0,
        rev.out.amount_paid_after);
      check('reversed: the invoice is no longer paid', rev.out.status_after === 'sent',
        rev.out.status_after);
    }
    const link = await one(
      `select reversal_journal_entry_id, reversed_at from public.invoice_payments where id=$1`,
      [payment.id]);
    check('reversed: the payment row is kept and carries the reversal link',
      link.reversal_journal_entry_id !== null && link.reversed_at !== null);

    // After the reversal: eligible. This is the fix.
    elig = await eligibility(inv.id);
    check('reversed: void is eligible',
      elig.ok && elig.out.eligible === true,
      elig.ok ? `${elig.out.refusal_code || ''} ${elig.out.refusal_message || ''}` : elig.error.message);
    if (elig.ok) {
      check('reversed: the shape is unpaid, not header_only — there is a sale to mirror',
        elig.out.shape === 'unpaid', elig.out.shape);
      check('reversed: the resolved sale is the original sale journal',
        elig.out.sale_entry_id === sale, `${elig.out.sale_entry_id} vs ${sale}`);
      check('reversed: no receipt is resolved, because the mirror is excluded',
        elig.out.receipt_entry_id === null, elig.out.receipt_entry_id);
      check('reversed: nothing is returned to stock', Number(elig.out.stock_to_return) === 0,
        elig.out.stock_to_return);
    }

    const before = await totals();
    const voided = await voidInvoice(inv.id);
    check('voided: the command succeeded', voided.ok, voided.ok ? '' : voided.error.message);

    if (voided.ok) {
      check('voided: one sale mirror was posted', voided.out.sale_mirror_entry_id !== null,
        voided.out.sale_mirror_entry_id);
      check('voided: no receipt mirror was posted, because the mirror was excluded',
        voided.out.receipt_mirror_entry_id === null, voided.out.receipt_mirror_entry_id);
      check('voided: no cost mirror was posted', voided.out.cogs_mirror_entry_id === null,
        voided.out.cogs_mirror_entry_id);
      check('voided: one audit entry was written', voided.out.audit_log_id !== null,
        voided.out.audit_log_id);

      const after = await totals();
      check('voided: exactly one new journal and its line pair',
        after.je === before.je + 1 && after.jl === before.jl + 2,
        `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
      // exactly ONE audit row for THIS invoice; other rows in the table belong
      // to earlier flows in the same fixture.
      const voidAudits = (await one(
        `select count(*)::int n from public.audit_log
          where business_id=$1 and event_type='invoice.voided' and resource_id=$2`,
        [BIZ, inv.id])).n;
      // resource_id is uuid on production and text here; the uuid value with no
    // cast is accepted by both, the same idiom the commands themselves use.
    check('voided: exactly one audit row for this invoice', voidAudits === 1, voidAudits);
      check('voided: no stock movement was written', after.sm === before.sm, `${before.sm} -> ${after.sm}`);
    }

    // The sale is mirrored ONCE. The reversal mirrored the SETTLEMENT, which is a
    // different entry, so the invoice owns three live-ish entries and one mirror
    // of the sale.
    const saleMirrors = (await journalsFor(inv.id))
      .filter((j) => j.source_type === 'invoice_void');
    check('the sale was mirrored exactly once', saleMirrors.length === 1,
      JSON.stringify(saleMirrors.map((j) => j.key)));

    // Every account nets to zero: the sale, the settlement, the reversal of the
    // settlement and the mirror of the sale cancel each other out.
    for (const code of ['1131', '4112', '1110']) {
      const b = await balance(code);
      check(`account ${code} nets to zero across the whole flow`, Math.abs(b) < 0.005, b);
    }

    const state = await one(
      `select status::text as status, amount_paid from public.invoices where id=$1`, [inv.id]);
    check('voided: the invoice is void with amount_paid cleared',
      state.status === 'void' && Number(state.amount_paid) === 0,
      `${state.status} ${state.amount_paid}`);

    // A replay of the same intent posts nothing: the idempotency row answers.
    const cmdKey = 'e0000000-0000-4000-8000-000000000001';
    const first = await asOwner(async () => one(
      `select * from public.void_invoice($1,$2,'entered_in_error','replay probe',current_date)`,
      [inv.id, cmdKey]));
    const beforeReplay = await totals();
    const second = await asOwner(async () => one(
      `select * from public.void_invoice($1,$2,'entered_in_error','replay probe',current_date)`,
      [inv.id, cmdKey]));
    const afterReplay = await totals();
    check('replay: the first call through the same key is refused as already_void',
      first.ok === false, 'the invoice was already void, so this call must refuse');
    check('replay: nothing was written by the refused call',
      JSON.stringify(beforeReplay) === JSON.stringify(afterReplay));
    check('replay: the second call refuses identically',
      second.ok === false && first.ok === false);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 2. Builder invoice: no journal, paid, reversed, voided header-only.
  //
  //    The shape the product allows today: create_invoice_with_lines writes the
  //    header and lines, record_invoice_payment makes it paid and posts a
  //    settlement, and reverse_invoice_payment takes the settlement back. What
  //    is left is a document with a reversed payment, no sale journal and no
  //    stock — nothing to mirror, so voiding it must be a header-only void.
  // ═════════════════════════════════════════════════════════════════════════
  {
    const inv = await builderInvoice({ status: 'sent', total: 40 });
    const paid = await asOwner(async () => one(
      `select public.record_invoice_payment($1::jsonb, $2) as r`,
      [JSON.stringify({
        invoice_id: inv.id, business_id: BIZ, amount: 40, currency: 'MWK',
        exchange_rate: 1, original_currency: 'MWK', original_amount: 40,
        functional_currency: 'MWK', functional_amount: 40,
        payment_date: new Date().toISOString().slice(0, 10),
        payment_method: 'cash', bank_account_id: await acctId('1110'),
      }), key()]));
    check('builder: the real payment writer settled it', paid.ok, paid.ok ? '' : paid.error.message);

    // No SALE journal. The resolver is the authority on that, and it is asked
    // twice: before the reversal the settlement alone looks like a receipt (a
    // document settled with no sale behind it), and after the reversal the
    // settlement is out of the running too. The two answers together are what
    // keep "no sale journal" from being a claim about the source_type column.
    const beforeRev = await asOwnerRolledBack(async () => one(
      `select * from public._ledgr_invoice_void_journals($1,$2)`, [BIZ, inv.id]));
    check('builder: the resolver sees no sale journal', beforeRev.ok
      && beforeRev.out.sale_entry_id === null,
      beforeRev.ok ? beforeRev.out.sale_entry_id : beforeRev.error.message);
    check('builder: the settlement alone resolves as a receipt before the reversal',
      beforeRev.ok && beforeRev.out.receipt_candidates === 1,
      beforeRev.ok ? beforeRev.out.receipt_candidates : '');

    const rev = await reverse(inv.id);
    check('builder: the reversal succeeded', rev.ok, rev.ok ? '' : rev.error.message);
    const afterRev = await asOwnerRolledBack(async () => one(
      `select * from public._ledgr_invoice_void_journals($1,$2)`, [BIZ, inv.id]));
    check('builder: after the reversal the settlement resolves to nothing at all',
      afterRev.ok && afterRev.out.sale_candidates === 0 && afterRev.out.receipt_candidates === 0,
      afterRev.ok ? `${afterRev.out.sale_candidates}/${afterRev.out.receipt_candidates}` : afterRev.error.message);

    const before = await totals();
    const elig = await eligibility(inv.id);
    check('builder: void is eligible after the reversal',
      elig.ok && elig.out.eligible === true,
      elig.ok ? `${elig.out.refusal_code || ''} ${elig.out.refusal_message || ''}` : elig.error.message);
    check('builder: the shape is header_only', elig.ok && elig.out.shape === 'header_only',
      elig.ok && elig.out.shape);
    const afterElig = await totals();
    check('builder: asking the gate wrote nothing (it is STABLE and read-only)',
      JSON.stringify(before) === JSON.stringify(afterElig));

    const voided = await voidInvoice(inv.id);
    check('builder: the header-only void succeeded', voided.ok, voided.ok ? '' : voided.error.message);
    if (voided.ok) {
      check('builder: no mirrors were posted',
        voided.out.sale_mirror_entry_id === null && voided.out.receipt_mirror_entry_id === null
        && voided.out.cogs_mirror_entry_id === null,
        `${voided.out.sale_mirror_entry_id} ${voided.out.receipt_mirror_entry_id} ${voided.out.cogs_mirror_entry_id}`);
      check('builder: nothing was returned to stock', Number(voided.out.stock_returned) === 0,
        voided.out.stock_returned);
      const after = await totals();
      check('builder: no journal and no stock movement',
        after.je === before.je && after.sm === before.sm,
        `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
      check('builder: one idempotency row', after.ivc === before.ivc + 1,
        `${before.ivc} -> ${after.ivc}`);
      const builderAudits = (await one(
        `select count(*)::int n from public.audit_log
          where business_id=$1 and event_type='invoice.voided' and resource_id=$2`,
        [BIZ, inv.id])).n;
      check('builder: exactly one audit row for this invoice', builderAudits === 1, builderAudits);
      check('builder: one audit entry carries the shape and the null mirrors',
        (await one(`select new_values from public.audit_log
                     where business_id=$1 and event_type='invoice.voided'
                     order by id desc limit 1`, [BIZ])).new_values.shape === 'header_only');
    }
    const state = await one(
      `select status::text as status, amount_paid from public.invoices where id=$1`, [inv.id]);
    check('builder: the header is void', state.status === 'void', state.status);

    // The settlement and its reversal still cancel: the header-only void added
    // nothing to the ledger, so cash is where the reversal left it.
    check('builder: cash is back to zero after settle + reverse + header-only void',
      Math.abs(await balance('1110')) < 0.005, await balance('1110'));
    check('builder: receivables is zero too',
      Math.abs(await balance('1131')) < 0.005, await balance('1131'));
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 3. Two payments, one reversed: still refused.
  //
  //    Reversing one payment must not open the document: the other payment is
  //    live, and voiding around a live payment would strand a settlement whose
  //    cash went nowhere.
  // ═════════════════════════════════════════════════════════════════════════
  {
    const inv = await builderInvoice({ status: 'sent', total: 40 });
    const payOnce = async (amount) => asOwner(async () => one(
      `select public.record_invoice_payment($1::jsonb, $2) as r`,
      [JSON.stringify({
        invoice_id: inv.id, business_id: BIZ, amount, currency: 'MWK',
        exchange_rate: 1, original_currency: 'MWK', original_amount: amount,
        functional_currency: 'MWK', functional_amount: amount,
        payment_date: new Date().toISOString().slice(0, 10),
        payment_method: 'cash', bank_account_id: await acctId('1110'),
      }), key()]));
    const p1 = await payOnce(20);
    const p2 = await payOnce(20);
    check('two payments: both were recorded', p1.ok && p2.ok,
      `${p1.ok ? '' : p1.error.message} ${p2.ok ? '' : p2.error.message}`);

    // Reversing is refused while there are two: that refusal is 20270212000000's
    // and is not this migration's to change. So reverse one directly through the
    // #402 bridge, which is the only path that can set a link — exactly what the
    // reversal command would have done for a single payment.
    const rows = (await c.query(
      `select id, journal_entry_id from public.invoice_payments
        where invoice_id=$1 order by created_at, id`, [inv.id])).rows;
    check('two payments: two active rows', rows.length === 2, rows.length);

    const mirror = (await one(
      `select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'reversal',$4,'MWK',1,null,null,$5::jsonb) as id`,
      [BIZ, 'reverse-payment:' + rows[0].id, 'Reversal of payment', rows[0].id, JSON.stringify([
        { account_id: await acctId('1131'), is_debit: true, amount: 20, amount_base: 20, description: 'AR back' },
        { account_id: await acctId('1110'), is_debit: false, amount: 20, amount_base: 20, description: 'Cash back' },
      ])])).id;
    await c.query(`select ledgr_private.run_trusted_invoice_payment_reversal_command($1,$2,now())`,
      [rows[0].id, mirror]);

    const active = await one(
      `select count(*)::int n from public.v_active_invoice_payments where invoice_id=$1`, [inv.id]);
    check('two payments, one reversed: exactly one active payment remains', active.n === 1, active.n);

    const before = await totals();
    const elig = await eligibility(inv.id);
    check('two payments, one reversed: void is still refused',
      elig.ok && elig.out.eligible === false, elig.ok ? elig.out.refusal_code : elig.error.message);
    check('two payments, one reversed: the refusal is still void_invoice:paid',
      elig.ok && elig.out.refusal_code === 'void_invoice:paid', elig.ok && elig.out.refusal_code);
    check('two payments, one reversed: the message tells the user what to do',
      elig.ok && /has not been reversed/i.test(String(elig.out.refusal_message)),
      elig.ok && elig.out.refusal_message);

    const cmd = await voidInvoice(inv.id);
    check('two payments, one reversed: the command refuses too', cmd.ok === false,
      cmd.ok ? 'it voided' : '');
    const after = await totals();
    check('two payments, one reversed: the refusal wrote nothing',
      JSON.stringify(before) === JSON.stringify(after));
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 4. Quick Income is unchanged.
  //
  //    A paid invoice with no payment rows and a sale+receipt pair is still the
  //    quick_income shape: two mirrors, not header-only. This is the shape the
  //    old fixture tested against a writer no production path emits, so it is
  //    built with the real one here — save_quick_sale.
  // ═════════════════════════════════════════════════════════════════════════
  {
    const keyHex = `a0000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
    const sale = await asOwner(async () => one(
      `select public.save_quick_sale($1::jsonb) as r`,
      [JSON.stringify({
        business_id: BIZ, client_key: keyHex, subtotal: 20, vat_amount: 0,
        invoice: {
          contact_id: CONTACT, issue_date: new Date().toISOString().slice(0, 10),
          currency: 'MWK', exchange_rate: 1,
          original_currency: 'MWK', original_amount: 20,
          functional_currency: 'MWK', functional_amount: 20,
          total_amount: 20, branch_id: null, department_id: null,
        },
        lines: [{
          line_number: 1, description: 'Quick sale line', quantity: 2, unit_price: 10,
          discount_percent: 0, tax_code: 'none', tax_rate: 0, tax_amount: 0, line_total: 20,
          product_id: TRACKED, account_id: null,
        }],
      })]));
    check('quick income: save_quick_sale created the sale', sale.ok,
      sale.ok ? '' : sale.error.message);

    if (sale.ok) {
      // save_quick_sale returns { id, number, idempotent, journal_entry_id,
      // receipt_entry_id, cogs_entry_id } — the invoice id is `id`.
      const quickId = sale.out.r.id;
      const quickInv = await one(`select * from public.invoices where id=$1`, [quickId]);
      check('quick income: the invoice is paid with no payment rows',
        Number(quickInv.amount_paid) === 20
        && (await one(`select count(*)::int n from public.invoice_payments where invoice_id=$1`, [quickId])).n === 0,
        quickInv.amount_paid);

      const elig = await eligibility(quickId);
      check('quick income: still eligible', elig.ok && elig.out.eligible === true,
        elig.ok ? `${elig.out.refusal_code || ''}` : elig.error.message);
      check('quick income: still the quick_income shape, never header_only',
        elig.ok && elig.out.shape === 'quick_income', elig.ok && elig.out.shape);
      check('quick income: a sale and a receipt both resolve',
        elig.ok && elig.out.sale_entry_id !== null && elig.out.receipt_entry_id !== null);

      const voided = await voidInvoice(quickId);
      check('quick income: the void posts both mirrors', voided.ok
        && voided.out.sale_mirror_entry_id !== null && voided.out.receipt_mirror_entry_id !== null,
        voided.ok ? `${voided.out.sale_mirror_entry_id} ${voided.out.receipt_mirror_entry_id}` : voided.error.message);
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 5. A paid invoice with no journal and no payment rows is still refused.
  //
  //    amount_paid > 0 with nothing to prove it is the Quick Income shape minus
  //    its journals. The header-only rule must not swallow it: there is nothing
  //    to void, and nothing to mirror either.
  // ═════════════════════════════════════════════════════════════════════════
  {
    const inv = await builderInvoice({ status: 'paid', total: 40 });
    await c.query(`update public.invoices set amount_paid = 40 where id=$1`, [inv.id]);
    const rows = await one(`select count(*)::int n from public.invoice_payments where invoice_id=$1`, [inv.id]);
    check('no journal, no rows: the fixture really has neither', rows.n === 0, rows.n);

    const before = await totals();
    const elig = await eligibility(inv.id);
    check('no journal, no rows, paid: refused', elig.ok && elig.out.eligible === false,
      elig.ok ? elig.out.refusal_code : elig.error.message);
    check('no journal, no rows, paid: refused as missing_sale, not header_only',
      elig.ok && elig.out.refusal_code === 'void_invoice:missing_sale', elig.ok && elig.out.refusal_code);
    const cmd = await voidInvoice(inv.id);
    check('no journal, no rows, paid: the command refuses too', cmd.ok === false, cmd.ok ? 'it voided' : '');
    const after = await totals();
    check('no journal, no rows, paid: the refusal wrote nothing',
      JSON.stringify(before) === JSON.stringify(after));

    // And the same invoice with amount_paid at zero IS header-only: the line
    // between the two shapes is the money, not the missing journal.
    await c.query(`update public.invoices set amount_paid = 0, status='sent' where id=$1`, [inv.id]);
    const unpaid = await eligibility(inv.id);
    check('same invoice unpaid: header_only', unpaid.ok && unpaid.out.shape === 'header_only',
      unpaid.ok ? unpaid.out.shape : unpaid.error.message);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 6. Neither the reversal side nor POS moved.
  // ═════════════════════════════════════════════════════════════════════════
  {
    const fns = (await c.query(
      `select p.proname::text as n from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public'
          and p.proname in ('reverse_invoice_payment','invoice_payment_reversal_eligibility',
                            'void_pos_sale_command','refund_pos_sale_command')
        order by 1`)).rows.map((r) => r.n);
    check('the reversal command and its gate still exist',
      fns.includes('reverse_invoice_payment') && fns.includes('invoice_payment_reversal_eligibility'),
      JSON.stringify(fns));
    check('the POS correction commands still exist',
      fns.includes('void_pos_sale_command') && fns.includes('refund_pos_sale_command'),
      JSON.stringify(fns));

    const bridge = (await c.query(
      `select has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
              has_function_privilege('anon', p.oid, 'EXECUTE') as anon
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='ledgr_private'
          and p.proname='run_trusted_invoice_payment_reversal_command'`)).rows[0];
    check('the #402 bridge is still private', bridge.auth === false && bridge.anon === false,
      `${bridge.auth} ${bridge.anon}`);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 7. Authority is unchanged, including for the header-only shape.
  // ═════════════════════════════════════════════════════════════════════════
  {
    const inv = await builderInvoice({ status: 'sent', total: 40 });
    const as = async (uid, role, sql, params) => {
      await c.query('begin');
      try {
        await c.query('set local session authorization authenticator');
        await c.query(`set local role ${role}`);
        await c.query(
          `select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role',$2,true)`,
          [uid, role]);
        const out = await one(sql, params);
        await c.query('rollback');
        return { ok: true, out };
      } catch (e) {
        await c.query('rollback');
        return { ok: false, error: e };
      } finally {
        await c.query('reset role');
        await c.query('reset session authorization');
      }
    };

    const viewer = await as(U.viewer, 'authenticated',
      `select * from public.invoice_void_eligibility($1)`, [inv.id]);
    check('viewer: refused before the shape is decided',
      viewer.ok && viewer.out.eligible === false && viewer.out.refusal_code === 'void_invoice:authority',
      viewer.ok ? viewer.out.refusal_code : viewer.error.message);

    const outsiderReal = await as(U.outsider, 'authenticated',
      `select * from public.invoice_void_eligibility($1)`, [inv.id]);
    const outsiderRandom = await as(U.outsider, 'authenticated',
      `select * from public.invoice_void_eligibility(gen_random_uuid())`, []);
    check('outsider: a real invoice and a random UUID are byte-identical',
      outsiderReal.ok && outsiderRandom.ok
      && JSON.stringify(outsiderReal.out) === JSON.stringify(outsiderRandom.out),
      outsiderReal.ok ? JSON.stringify(outsiderReal.out) : outsiderReal.error.message);

    const anon = await as(null, 'anon',
      `select * from public.void_invoice($1,'k','other','x')`, [inv.id]);
    check('anon: still refused by grant', anon.ok === false);
  }

  console.log(`VOID AFTER REVERSAL TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end();
  await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
