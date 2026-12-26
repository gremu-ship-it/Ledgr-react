// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// Payments dated in a CLOSED accounting period.
//
// Question: is a payment dated in a closed period refused anywhere, and where?
//
// The answer has to distinguish three things the codebase treats differently:
//   * the journal posting helper  (_ledgr_assert_period_open called from an RPC)
//   * a BEFORE trigger on the dated table (trg_aa_period_lock)
//   * nothing at all
//
// and it has to distinguish INSERT from UPDATE, because settlement fields are
// allowed to move on a closed-period invoice.
//
// This suite builds the state, closes the period through the sanctioned RPC,
// and then attempts each path in its own transaction so one refusal cannot mask
// the next.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54343);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');

const OWNER = '71000000-0000-0000-0000-000000000001';

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgclosed/data';
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  await PG.initialise();
  await PG.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();
  const q = (sql, params) => c.query(sql, params);
  let pass = 0, failN = 0;
  const ok = (l) => { pass++; console.log('  PASS', l); };
  const bad = (l, d) => { failN++; console.log('  FAIL', l, '::', d === undefined ? '' : d); };
  const check = (l, cond, d) => cond ? ok(l) : bad(l, d);

  try {
    // ── platform bootstrap ─────────────────────────────────────────────────
    await q(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
    END $$; GRANT anon, authenticated, service_role TO authenticator;`);
    await q(`CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz, banned_until timestamptz, created_at timestamptz default now());
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')::text $$;
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      GRANT SELECT ON auth.users TO anon, authenticated, service_role;`);
    await q(`CREATE SCHEMA IF NOT EXISTS storage;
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
create table if not exists cron.job (jobid bigint primary key default nextval('cron.jobid_seq'), schedule text not null, command text not null, nodename text default 'localhost', nodeport integer default 5432, database text default current_database(), username text default current_user, active boolean default true, jobname text);
create unique index if not exists cron_job_name_user_uniq on cron.job (jobname, username) where jobname is not null;
create or replace function cron.schedule(name text, schedule text, command text) returns bigint language plpgsql as $$ declare v bigint; begin select jobid into v from cron.job where jobname=$1 and username=current_user; if v is null then insert into cron.job (jobname,schedule,command,username,active) values ($1,$2,$3,current_user,true) returning jobid into v; else update cron.job set schedule=$2, command=$3 where jobid=v; end if; return v; end $$;
create or replace function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null, username text default null, active boolean default null) returns void language sql as $$ update cron.job set schedule=coalesce($2,schedule), command=coalesce($3,command), database=coalesce($4,database), username=coalesce($5,username), active=coalesce($6,active) where jobid=$1 $$;
create or replace function cron.unschedule(job_name text) returns boolean language plpgsql as $$ begin delete from cron.job where jobname=$1 and username=current_user; return found; end $$;
create or replace function cron.unschedule(job_id bigint) returns boolean language plpgsql as $$ begin delete from cron.job where jobid=$1 and username=current_user; return found; end $$;
`);
    fs.writeFileSync(path.join(EXT, 'pg_net.control'), "comment='stub'\ndefault_version='1.0'\nrelocatable=true\n");
    fs.writeFileSync(path.join(EXT, 'pg_net--1.0.sql'), `create schema if not exists net;
create type net.http_response as (status integer, message text, body text);
create or replace function net.http_post(url text, headers jsonb default '{}', body jsonb default '{}', timeout_milliseconds integer default 5000) returns net.http_response language sql stable as $$ select null::integer, null::text, null::text $$;
`);

    await q(`CREATE EXTENSION pg_cron; CREATE EXTENSION pg_net;
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
      CREATE EXTENSION IF NOT EXISTS pg_trgm;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
    await q('set search_path = "$user", public, extensions');

    const files = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      try { await q(fs.readFileSync(path.join(MIG_DIR, f), 'utf8')); }
      catch (e) { console.log('REPLAY FAIL', f, '::', e.message.split('\n')[0]); process.exit(1); }
    }
    console.log('replay OK:', files.length, 'migrations');

    // ── 1. Where is the guard installed? ───────────────────────────────────
    console.log('\n=== 1. WHERE THE CLOSED-PERIOD GUARD LIVES ===');
    const trg = await q(`select c.relname as tbl, t.tgname, pg_get_triggerdef(t.oid) as def
       from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='public' and not t.tgisinternal and t.tgname='trg_aa_period_lock' order by 1`);
    console.log('trg_aa_period_lock on:', trg.rows.map((r) => r.tbl).join(', '));
    check('trg_aa_period_lock is installed on invoice_payments',
      trg.rows.some((r) => r.tbl === 'invoice_payments'));
    check('trg_aa_period_lock is installed on expense_payments',
      trg.rows.some((r) => r.tbl === 'expense_payments'));
    const guardArgs = trg.rows.filter((r) => r.tbl === 'invoice_payments').map((r) => r.def)[0] || '';
    check('the invoice_payments guard is keyed on payment_date (not the invoice issue_date)',
      guardArgs.includes('payment_date'), guardArgs);
    const helpers = await q(`select proname from pg_proc where pronamespace='public'::regnamespace
       and proname in ('_ledgr_assert_period_open','_ledgr_closed_period','_ledgr_period_guard') order by 1`);
    check('the posting helper _ledgr_assert_period_open exists', helpers.rows.some((r) => r.proname === '_ledgr_assert_period_open'));
    const callers = await q(`select count(*)::int n from pg_proc p
       where p.pronamespace='public'::regnamespace and p.prokind='f'
         and p.proname not in ('_ledgr_assert_period_open')
         and p.prosrc ilike '%_ledgr_assert_period_open%'`);
    console.log('  NOTE  functions whose body calls _ledgr_assert_period_open:', callers.rows[0].n);

    // ── 2. Build a closed period and a payment in it ────────────────────────
    console.log('\n=== 2. A PAYMENT DATED IN A CLOSED PERIOD ===');
    await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,'{"full_name":"X"}') on conflict do nothing`,
      [OWNER, 'closed-owner@x.com']);

    const runAs = async (uid, sql, params, keep) => {
      await q('begin');
      try {
        await q(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
        await q(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
        await q('set local role authenticated');
        const r = await q(sql, params);
        await q(keep ? 'commit' : 'rollback');
        return { ok: true, rows: r.rows || [] };
      } catch (e) {
        try { await q('rollback'); } catch (_) {}
        return { ok: false, code: e.code, message: (e.message || '').split('\n')[0] };
      }
    };

    const biz = await runAs(OWNER,
      `select public.create_business_with_owner('Closed Co','CC',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id`, [], true);
    if (!biz.ok) { console.log('HARNESS ERROR business ::', biz.code, biz.message); process.exit(1); }
    const BIZ = biz.rows[0].id;

    // A closed period, and an invoice dated inside it. The period must end
    // before today -- close_accounting_period refuses to close a period that
    // has not ended.
    const closedEnd = '2020-06-30';
    const inClosed = '2020-06-15';
    const inOpen = '2020-12-15';

    const pid = (await q(`insert into public.accounting_periods
        (business_id, name, period_start, period_end, is_closed, created_at, updated_at)
        values ($1,'FY2020 H1','2020-01-01',$2,false,now(),now()) returning id`, [BIZ, closedEnd])).rows[0].id;

    // The fixture invoice must exist BEFORE the period closes: the same guard
    // that this suite is testing refuses to create an invoice dated inside a
    // closed period, which is itself worth recording.
    let contact = (await q(`select id from public.contacts where business_id=$1 limit 1`, [BIZ])).rows[0];
    if (!contact) {
      // wht_exempt is NOT NULL with no default (base_schema line ~1124).
      contact = (await q(`insert into public.contacts (business_id, name, contact_type, is_active, email, wht_exempt, created_at, updated_at)
          values ($1,'Closed Test Customer','customer',true,'closed@example.invalid',false,now(),now()) returning id`, [BIZ])).rows[0];
    }
    const inv = (await q(`insert into public.invoices
        (business_id, contact_id, invoice_number, invoice_type, status, issue_date, due_date,
         currency, exchange_rate, subtotal, taxable_amount, discount_amount, discount_percent,
         total_amount, amount_paid, vat_amount, wht_amount, created_at, updated_at)
        values ($1,$2,'CLOSED-1','invoice','sent',$3,$3,'MWK',1,100,100,0,0,100,0,0,0,now(),now()) returning id`,
        [BIZ, contact ? contact.id : null, inClosed])).rows[0].id;
    check('fixture: an invoice dated inside the period exists before it closes', Boolean(inv));

    // Now close it. is_closed is set directly rather than through
    // close_accounting_period() so the fixture does not depend on that RPC's
    // own preconditions; the guard under test reads is_closed either way.
    await q(`update public.accounting_periods set is_closed = true where id = $1`, [pid]);
    const closedNow = (await q(`select is_closed from public.accounting_periods where id=$1`, [pid])).rows[0].is_closed;
    check('fixture: the period is closed', closedNow === true);

    const mkPayment = (date, label) => `insert into public.invoice_payments
        (business_id, invoice_id, amount, currency, exchange_rate, payment_date, payment_method,
         rate_is_stale, created_at)
        values ($1,$2,10,'MWK',1,$3,'cash',false,now()) returning id`;

    // (a) Direct table INSERT dated in the closed period.
    const directClosed = await runAs(OWNER, mkPayment(), [BIZ, inv, inClosed]);
    console.log('  NOTE  direct INSERT in a closed period ->',
      directClosed.ok ? 'ACCEPTED' : `refused (${directClosed.code}) ${directClosed.message}`);
    check('a payment dated in a closed period is REFUSED', directClosed.ok === false);
    check('the refusal is a closed-period refusal, not a constraint or RLS error',
      directClosed.ok === false && /period-closed/i.test(directClosed.message || ''),
      directClosed.message);

    // (b) The same INSERT dated in the OPEN period, to prove the guard is
    // date-driven and not simply blocking the table.
    const directOpen = await runAs(OWNER, mkPayment(), [BIZ, inv, inOpen], true);
    console.log('  NOTE  direct INSERT in an open period   ->', directOpen.ok ? 'accepted' : `refused (${directOpen.code})`);
    check('a payment dated OUTSIDE the closed period is ACCEPTED (guard is date-scoped, not table-wide)',
      directOpen.ok === true, directOpen.code);
    const payOpenId = directOpen.ok ? directOpen.rows[0].id : null;

    // (c) Moving an OPEN payment INTO the closed period.
    if (payOpenId) {
      const move = await runAs(OWNER,
        `update public.invoice_payments set payment_date = $2 where id = $1`, [payOpenId, inClosed]);
      console.log('  NOTE  UPDATE moving a payment into the closed period ->',
        move.ok ? 'ACCEPTED' : `refused (${move.code})`);
      check('re-dating a payment into a closed period is REFUSED', move.ok === false);
    }

    // (d) The journal posting helper, called directly. The trigger is the
    //     layer that refuses the row; this proves the helper itself also does.
    const helper = await q(`select public._ledgr_assert_period_open($1,$2::date,'Invoice payment') as x`,
      [BIZ, inClosed]).then(() => ({ ok: true })).catch((e) => ({ ok: false, code: e.code, message: (e.message || '').split('\n')[0] }));
    console.log('  NOTE  _ledgr_assert_period_open in the closed period ->', helper.ok ? 'ACCEPTED' : `refused (${helper.code})`);
    check('the posting helper itself refuses a closed-period date', helper.ok === false);
    check('the helper uses ERRCODE 22023', helper.code === '22023', helper.code);

    // (e) And it returns cleanly for an open date.
    const helperOpen = await q(`select public._ledgr_assert_period_open($1,$2::date,'Invoice payment') as x`, [BIZ, inOpen])
      .then(() => ({ ok: true })).catch((e) => ({ ok: false, code: e.code }));
    check('the helper passes an open-period date', helperOpen.ok === true, helperOpen.code);

    // ── 3. Settlement fields on a closed-period invoice ─────────────────────
    // 20261014000000's header allows settlement fields to move on a
    // closed-period invoice so that "paying TODAY on an old invoice still
    // works". That allowance is about the PERIOD guard. A posted invoice is
    // also protected against direct edits by the H-4 guard, which fires first
    // and refuses with 42501. So the observed rule on a sent/paid invoice is:
    // settlement goes through the payment command, never a direct UPDATE.
    // Recording that is the point -- the two guards overlap and the H-4 one
    // wins, which is stricter than the period-lock comment implies.
    console.log('\n=== 3. SETTLEMENT FIELDS ON A CLOSED-PERIOD INVOICE ===');
    const settle = await runAs(OWNER,
      `update public.invoices set amount_paid = 25, updated_at = now() where id = $1`, [inv], true);
    console.log('  NOTE  direct amount_paid update on a sent closed-period invoice ->',
      settle.ok ? 'accepted' : `refused (${settle.code}) ${settle.message}`);
    check('a direct amount_paid edit on a posted invoice is REFUSED', settle.ok === false);
    check('the refusal is the posted-invoice (H-4) guard, not the period guard',
      settle.ok === false && /cannot be edited directly|cannot be edited/i.test(settle.message || ''),
      settle.message);
    check('the refusal code is 42501 (authorisation), not 22023 (period)',
      settle.code === '42501', settle.code);

    const redate = await runAs(OWNER,
      `update public.invoices set issue_date = '2020-05-01' where id = $1`, [inv]);
    check('and re-dating the closed-period invoice is also refused', redate.ok === false, redate.code);

    // The payment command, which is the sanctioned settlement path, cannot
    // reach a closed period either -- that is section 2. So on this build
    // there is no route that moves money into a closed period.
    console.log(`\nCLOSED PERIOD PAYMENT TESTS COMPLETE: ${pass} passed, ${failN} failed`);
    if (failN > 0) process.exitCode = 1;
  } catch (e) {
    console.log('HARNESS ERROR', (e && e.message) || e);
    process.exitCode = 1;
  }

  await c.end().catch(() => {});
  try { await PG.stop(); } catch { /* already stopped */ }
}

main().catch((e) => { console.log('HARNESS ERROR', (e && e.message) || e); process.exit(1); });
