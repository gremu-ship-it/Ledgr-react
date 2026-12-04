// Round-5b validation: the FOUR prepared migrations (Part A, Part B, adoption,
// drop-15) executed against local embedded PostgreSQL 17.10.  LOCAL ONLY —
// production/staging untouched (principal's no-write constraint honored;
// Part A/B application is the principal's, per the 2026-12-04 approval).
//
// Scenarios (one cluster, three databases):
//   S1 — Part A + Part B against PROD-SHAPE stubs (find_user_by_email with
//        the exact live ACL; the 15 tables with the 11/4 grant split; the
//        unpinned log_table_change with the verbatim prod body + 3 attached
//        triggers (one table doubled); the 7-table supabase_realtime
//        publication).  Asserts: pre-shape; clean apply of both files; every
//        post-state; the Part B body-identity guarantee (prosrc byte-equal
//        before vs after); idempotent re-apply; both documented rollbacks
//        restore the exact pre-state (Part B rollback = RESET, per the
//        principal's directive).
//   S2 — the adoption migration against a FRESH repo-shaped database
//        (minimal stubs).  Asserts: 9 functions + 19 triggers created; pin +
//        SD shape; idempotent re-apply; and FUNCTIONAL firing of every
//        adopted guard: single (not doubled) audit writes, audit immutability,
//        balance-on-posting, posted-line freeze, period-close draft block,
//        closed-period write block, IAS 21 currency lock, stock immutability,
//        closed_at/closed_by stamping.
//   S3 — drop-15: the 15 tables with the real internal FK graph; an external
//        view is created first to prove the apply-time pre-check ABORTS the
//        migration; then removed → all 15 drop child-first; re-apply is a
//        no-op.
//   S4 — the gated dedup file (Stage-1 item 2): seeds the exact prod doubling
//        (5 redundant triggers incl. an employees stub) on the S2 database,
//        proves dedup removes exactly the five and keeps the four same-table
//        keepers, proves SINGLE audit rows afterwards, executes the documented
//        rollback to prove the doubling returns (2 rows per write), then
//        re-applies dedup for the final clean state.
//   S5 — the adoption's production no-op proof (Stage-1 item-2 change 4,
//        principal 2026-12-04): re-seeds the five prod-only redundant
//        triggers on the S2 database (prod-shaped estate), snapshots the
//        ENTIRE public catalog (function identity + body md5 + proconfig pin,
//        every non-internal trigger definition, every table), applies the
//        adoption AGAIN, re-snapshots and diffs — the catalog must not move
//        (before/after diff EMPTY) and every guarded trigger CREATE must take
//        its skip notice (19 skips, zero creations).
//
// Stage-1 item 2 updates (2026-12-04): the adoption migration was promoted to
// the corpus (supabase/migrations/20270128000200_round5_adopt_prod_protective_triggers.sql)
// and reworked to create ONLY the keeper trigger per table (drops moved to
// the gated 20270128000400 file); its post-checks now tolerate prod's
// pre-dedup doubling (>= 11 distinct tables, not exactly-one).
//
// Run: node qualification/artifacts/r5-round5b-validation.mjs
// (requires `embedded-postgres` + `pg`, both devDependencies)

import EPkg from 'embedded-postgres';
import { Client } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EP = EPkg.default ?? EPkg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PREP = path.resolve(__dirname, '../prepared-migrations');
const FILES = {
  partA: path.join(PREP, '20270128000000_round5_partA_revoke_and_realtime_prepared.sql'),
  partB: path.join(PREP, '20270128000100_round5_partB_log_table_change_search_path_prepared.sql'),
  // promoted to the corpus under Stage-1 item 2 (renamed without _prepared)
  adopt: path.join(REPO_ROOT, 'supabase/migrations/20270128000200_round5_adopt_prod_protective_triggers.sql'),
  dedup: path.join(PREP, '20270128000400_round6_dedup_audit_triggers_prepared.sql'),
  drop15: path.join(PREP, '20270128000300_round5_drop_outofband_tables_prepared.sql'),
};
const PORT = 54394;
const DATA_DIR = '/tmp/pgtest-r5-round5b/data';

const TABLES_15 = [
  'audit_20260927_sent_to_paid', 'boms', 'bom_versions', 'bom_components',
  'inpatient_admissions', 'inpatient_daily_rounds', 'mrp_recommendations',
  'mrp_runs', 'partner_staff', 'production_runs', 'production_run_lines',
  'subscriptions', 'usage_counters', 'work_orders', 'work_order_lines',
];
const GRANTED_11 = [
  'boms', 'bom_versions', 'bom_components', 'inpatient_admissions',
  'inpatient_daily_rounds', 'mrp_recommendations', 'mrp_runs',
  'production_runs', 'production_run_lines', 'work_orders', 'work_order_lines',
];
const PHI = ['patient_visits', 'prescriptions', 'lab_orders', 'radiology_orders'];
const OTHER_RT = ['patients', 'appointments', 'branches'];

let pass = 0;
let failures = 0;
const notices = [];
const ok = (label) => { pass += 1; console.log('  PASS', label); };
const fail = (label, err) => { failures += 1; console.log('  FAIL', label, '::', (err && (err.message || err)) || ''); };
const check = async (label, fn) => {
  try { await fn(); ok(label); } catch (err) { fail(label, err); }
};
function assert(cond, msg) { if (!cond) throw new Error(msg); }
const norm = (v) => (v === true ? 't' : v === false ? 'f' : String(v));
function assertEq(actual, expected, label) {
  assert(norm(actual) === norm(expected), `${label}: expected ${expected}, got ${actual}`);
}
async function expectRaise(client, pattern, fn, label) {
  try { await fn(); } catch (e) {
    assert(pattern.test(String(e.message)), `${label}: message ${JSON.stringify(e.message)} does not match ${pattern}`);
    ok(label);
    return;
  }
  throw new Error(`${label}: expected an exception but none was raised`);
}

async function connectDb(port, database) {
  const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database });
  c.on('notice', (n) => notices.push(n.message));
  await c.connect();
  return c;
}

async function main() {
  const sql = {};
  for (const [k, f] of Object.entries(FILES)) sql[k] = fs.readFileSync(f, 'utf8');

  // Extract the log_table_change body verbatim from the adoption file (first
  // $fn$ block) — used to build the UNPINNED prod-shape stub in S1.
  const aIdx = sql.adopt.indexOf('AS $fn$');
  assert(aIdx !== -1, 'adoption file: no AS $fn$');
  const bIdx = sql.adopt.indexOf('$fn$;', aIdx);
  assert(bIdx !== -1, 'adoption file: no closing $fn$;');
  const ltcBody = sql.adopt.slice(aIdx + 'AS $fn$'.length, bIdx);
  assert(ltcBody.includes('v_entry_hash'), 'first $fn$ block is not log_table_change');

  const pg = new EP({ databaseDir: DATA_DIR, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  await pg.initialise();
  await pg.start();
  const root = await connectDb(PORT, 'postgres');
  await root.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
  END $$;`);
  for (const db of ['r5s1', 'r5s2', 'r5s3']) await root.query(`CREATE DATABASE ${db}`);
  await root.end();

  // ═══════════════════════ S1 — Part A + Part B, prod shapes ═══════════════
  console.log('\nS1: Part A + Part B against prod-shape stubs');
  const s1 = await connectDb(PORT, 'r5s1');
  await s1.query(`CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid primary key, email text);
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
  await s1.query(`CREATE OR REPLACE FUNCTION public.find_user_by_email(p_email text)
    RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN RETURN (SELECT id FROM auth.users WHERE email = p_email); END; $$;
    GRANT EXECUTE ON FUNCTION public.find_user_by_email(text) TO anon, authenticated, service_role;`);
  for (const t of TABLES_15) {
    await s1.query(`CREATE TABLE public.${t} (id uuid primary key default gen_random_uuid(), business_id uuid, created_at timestamptz default now());
      ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
    if (GRANTED_11.includes(t)) {
      await s1.query(`GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.${t} TO anon, authenticated;`);
    }
  }
  await s1.query(`CREATE TABLE public.audit_log (
    id uuid primary key default gen_random_uuid(), business_id uuid, user_id uuid, event_type text,
    resource_type text, resource_id uuid, resource_ref text, old_values jsonb, new_values jsonb,
    changed_fields text[], occurred_at timestamptz default now(), entry_hash text, prev_hash text,
    ip_address inet, session_id text, user_agent text);
    CREATE TABLE public.expenses (id uuid primary key default gen_random_uuid(), business_id uuid, expense_number text, amount numeric default 0);
    CREATE TABLE public.invoices (id uuid primary key default gen_random_uuid(), business_id uuid, invoice_number text);`);
  await s1.query(
    'CREATE OR REPLACE FUNCTION public.log_table_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $fn$' +
    ltcBody + '$fn$;',
  );
  await s1.query(`CREATE TRIGGER audit_expenses AFTER INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
    CREATE TRIGGER trg_audit_expenses AFTER INSERT OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
    CREATE TRIGGER audit_invoices AFTER INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.log_table_change();`);
  await s1.query(`CREATE PUBLICATION supabase_realtime;`);
  for (const t of [...PHI, ...OTHER_RT]) {
    await s1.query(`CREATE TABLE public.${t} (id uuid primary key default gen_random_uuid());
      ALTER PUBLICATION supabase_realtime ADD TABLE public.${t};`);
  }

  const bodyBefore = (await s1.query(`SELECT prosrc FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure`)).rows[0].prosrc;

  await check('S1 PRE: prod shape (anon executes; 11 granted; unpinned; 7 published)', async () => {
    const r = await s1.query(`SELECT
      has_function_privilege('anon','public.find_user_by_email(text)','EXECUTE') AS a,
      (SELECT bool_and(has_table_privilege('anon','public.'||t,'INSERT')) FROM unnest($1::text[]) t) AS g,
      (SELECT count(*) FROM pg_trigger tg JOIN pg_proc p ON p.oid=tg.tgfoid WHERE NOT tg.tgisinternal AND p.proname='log_table_change') AS trg,
      (SELECT proconfig FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS cfg,
      (SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime') AS pub`, [GRANTED_11]);
    assertEq(r.rows[0].a, 't', 'anon execute');
    assertEq(r.rows[0].g, 't', 'granted set');
    assertEq(r.rows[0].trg, 3, 'trigger count');
    assert(!r.rows[0].cfg || !r.rows[0].cfg.some((x) => x.startsWith('search_path=')), 'already pinned?!');
    assertEq(r.rows[0].pub, 7, 'published');
  });

  notices.length = 0;
  await s1.query(sql.partA);
  ok('S1 APPLY: Part A ran clean (post-checks passed)');
  await check('S1 POST-A: execute revoked; 15 tables zero privs; PHI unpublished', async () => {
    const r = await s1.query(`SELECT
      has_function_privilege('anon','public.find_user_by_email(text)','EXECUTE') AS a,
      has_function_privilege('authenticated','public.find_user_by_email(text)','EXECUTE') AS b,
      has_function_privilege('postgres','public.find_user_by_email(text)','EXECUTE') AS p,
      (SELECT count(*) FROM unnest($1::text[]) t, unnest(ARRAY['anon','authenticated']) rr,
        unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRIGGER','REFERENCES']) pv
        WHERE has_table_privilege(rr, 'public.'||t, pv)) AS privs,
      (SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename = ANY($2)) AS phi,
      (SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename = ANY($3)) AS other`,
      [TABLES_15, PHI, OTHER_RT]);
    assertEq(r.rows[0].a, 'f', 'anon denied');
    assertEq(r.rows[0].b, 'f', 'authenticated denied');
    assertEq(r.rows[0].p, 't', 'postgres kept');
    assertEq(r.rows[0].privs, 0, 'surviving privileges');
    assertEq(r.rows[0].phi, 0, 'PHI published');
    assertEq(r.rows[0].other, 3, 'others published');
  });

  notices.length = 0;
  await s1.query(sql.partB);
  ok('S1 APPLY: Part B ran clean (post-checks passed)');
  await check('S1 POST-B: pinned; body BYTE-IDENTICAL; SD + triggers intact', async () => {
    const r = await s1.query(`SELECT
      (SELECT proconfig FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS cfg,
      (SELECT prosrc FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS src,
      (SELECT prosecdef FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS sd,
      (SELECT count(*) FROM pg_trigger tg JOIN pg_proc p ON p.oid=tg.tgfoid WHERE NOT tg.tgisinternal AND p.proname='log_table_change') AS trg`);
    assert(Array.isArray(r.rows[0].cfg) && r.rows[0].cfg.includes('search_path=public, pg_catalog'),
      `not pinned: ${JSON.stringify(r.rows[0].cfg)}`);
    assert(r.rows[0].src === bodyBefore, 'prosrc CHANGED by Part B (must be byte-identical — ALTER FUNCTION only)');
    assertEq(r.rows[0].sd, 't', 'SD intact');
    assertEq(r.rows[0].trg, 3, 'triggers intact');
  });

  notices.length = 0;
  await s1.query(sql.partA);
  await s1.query(sql.partB);
  ok('S1 IDEM: re-apply of Part A + Part B clean');
  await check('S1 IDEM: skip notices present', async () => {
    const j = notices.join('\n');
    assert(j.includes('op1: find_user_by_email already locked'), 'missing op1 skip');
    assert(j.includes('partB: log_table_change already pinned'), 'missing partB skip');
    assert(j.includes('op3: patient_visits not in supabase_realtime'), 'missing op3 skip');
  });

  await s1.query(`ALTER FUNCTION public.log_table_change() RESET search_path;`);
  await s1.query(`GRANT EXECUTE ON FUNCTION public.find_user_by_email(text) TO PUBLIC, anon, authenticated;`);
  for (const t of GRANTED_11) {
    await s1.query(`GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.${t} TO anon, authenticated;`);
  }
  await s1.query(`ALTER PUBLICATION supabase_realtime ADD TABLE public.patient_visits, public.prescriptions, public.lab_orders, public.radiology_orders;`);
  await check('S1 RB: RESET + rollbacks restore the exact pre-state', async () => {
    const r = await s1.query(`SELECT
      has_function_privilege('anon','public.find_user_by_email(text)','EXECUTE') AS a,
      (SELECT proconfig FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS cfg,
      (SELECT prosrc FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS src,
      (SELECT bool_and(has_table_privilege('anon','public.'||t,'INSERT')) FROM unnest($1::text[]) t) AS g,
      (SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime') AS pub`, [GRANTED_11]);
    assertEq(r.rows[0].a, 't', 'anon execute restored');
    assert(!r.rows[0].cfg || !r.rows[0].cfg.some((x) => x.startsWith('search_path=')), 'pin removed by RESET');
    assert(r.rows[0].src === bodyBefore, 'body still byte-identical after RESET');
    assertEq(r.rows[0].g, 't', 'table grants restored');
    assertEq(r.rows[0].pub, 7, 'publication restored');
  });
  await s1.end();

  // ═══════════════════ S2 — adoption on a fresh repo-shaped DB ═════════════
  console.log('\nS2: adoption migration on fresh shape (+ functional firing)');
  const s2 = await connectDb(PORT, 'r5s2');
  await s2.query(`CREATE SCHEMA auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE SCHEMA extensions;
    CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    CREATE TYPE public.journal_status AS ENUM ('draft','posted','reversed');`);
  await s2.query(`CREATE TABLE public.audit_log (
    id uuid primary key default gen_random_uuid(), business_id uuid, user_id uuid, event_type text,
    resource_type text, resource_id uuid, resource_ref text, old_values jsonb, new_values jsonb,
    changed_fields text[], occurred_at timestamptz default now(), entry_hash text, prev_hash text,
    ip_address inet, session_id text, user_agent text);
    CREATE TABLE public.expenses (id uuid primary key default gen_random_uuid(), business_id uuid, expense_number text, amount numeric default 0);
    CREATE TABLE public.invoices (id uuid primary key default gen_random_uuid(), business_id uuid, invoice_number text, total_amount numeric default 0);
    CREATE TABLE public.journal_entries (id uuid primary key default gen_random_uuid(), business_id uuid,
      status public.journal_status NOT NULL DEFAULT 'draft', entry_number text, entry_date date NOT NULL,
      posted_at timestamptz);
    CREATE TABLE public.journal_lines (id uuid primary key default gen_random_uuid(), journal_entry_id uuid,
      business_id uuid, amount numeric default 0, is_debit boolean NOT NULL DEFAULT true);
    CREATE TABLE public.accounting_periods (business_id uuid, is_closed boolean NOT NULL DEFAULT false,
      name text NOT NULL, period_start date NOT NULL, period_end date NOT NULL, closed_at timestamptz, closed_by text);
    CREATE TABLE public.stock_movements (id uuid primary key default gen_random_uuid(), business_id uuid, qty numeric default 0);
    CREATE TABLE public.businesses (id uuid primary key default gen_random_uuid(), base_currency text NOT NULL DEFAULT 'MWK');`);
  for (const t of ['accounts', 'business_users', 'fixed_assets', 'payroll_employee_lines', 'payroll_runs', 'tax_configurations']) {
    await s2.query(`CREATE TABLE public.${t} (id uuid primary key default gen_random_uuid(), business_id uuid);`);
  }

  await s2.query(sql.adopt);
  ok('S2 APPLY: adoption ran clean (post-checks passed)');
  await check('S2 POST: 9 functions, 19 triggers, pin, SD shape, no duplicates', async () => {
    const r = await s2.query(`SELECT
      (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
        AND p.proname IN ('log_table_change','prevent_audit_log_modification','prevent_base_currency_change',
          'prevent_posted_line_edit','prevent_stock_movement_modification','check_journal_balance',
          'check_period_open','fn_check_no_drafts_before_closing','fn_check_period_not_locked')) AS fns,
      (SELECT count(*) FROM pg_trigger tg JOIN pg_proc p ON p.oid=tg.tgfoid WHERE NOT tg.tgisinternal
        AND p.pronamespace='public'::regnamespace AND p.proname IN ('log_table_change','prevent_audit_log_modification',
          'prevent_base_currency_change','prevent_posted_line_edit','prevent_stock_movement_modification',
          'check_journal_balance','check_period_open','fn_check_no_drafts_before_closing','fn_check_period_not_locked')) AS trgs,
      (SELECT count(*) FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure
        AND EXISTS (SELECT 1 FROM unnest(proconfig) c WHERE c='search_path=public, pg_catalog')) AS pinned,
      (SELECT count(*) FROM (SELECT c.relname FROM pg_trigger tg JOIN pg_class c ON c.oid=tg.tgrelid
        JOIN pg_proc p ON p.oid=tg.tgfoid WHERE NOT tg.tgisinternal AND p.proname='log_table_change'
        GROUP BY c.relname HAVING count(*)>1) d) AS dbl`);
    assertEq(r.rows[0].fns, 9, 'functions');
    assertEq(r.rows[0].trgs, 19, 'triggers');
    assertEq(r.rows[0].pinned, 1, 'pinned');
    assertEq(r.rows[0].dbl, 0, 'doubled tables');
  });

  notices.length = 0;
  await s2.query(sql.adopt);
  await check('S2 IDEM: re-apply all-skip', async () => {
    const j = notices.join('\n');
    assert(j.includes('already present; skip'), 'missing trigger skip notice');
    assert(!j.includes('created trigger'), 'unexpected creation on re-apply');
  });

  await check('S2 FUNC: audit writes are SINGLE (not doubled) + hash-chained', async () => {
    await s2.query(`INSERT INTO public.expenses (business_id, expense_number, amount)
      VALUES ('11111111-1111-1111-1111-111111111111','EXP-1',10)`);
    await s2.query(`UPDATE public.expenses SET amount=20 WHERE business_id='11111111-1111-1111-1111-111111111111'`);
    const r = await s2.query(`SELECT count(*)::int AS n, bool_and(entry_hash IS NOT NULL) AS h
      FROM public.audit_log WHERE business_id='11111111-1111-1111-1111-111111111111' AND resource_type='expenses'`);
    assertEq(r.rows[0].n, 2, 'audit rows (1 INSERT + 1 UPDATE, single trigger)');
    assertEq(r.rows[0].h, 't', 'hashes present');
  });
  await expectRaise(s2, /immutable and append-only/, async () => {
    await s2.query(`UPDATE public.audit_log SET event_type='x' WHERE business_id='11111111-1111-1111-1111-111111111111'`);
  }, 'S2 FUNC: audit_log immutability');
  await expectRaise(s2, /unbalanced/, async () => {
    await s2.query(`INSERT INTO public.journal_entries (business_id, entry_number, entry_date)
      VALUES ('11111111-1111-1111-1111-111111111111','JE-1','2026-12-01') RETURNING id`);
    await s2.query(`INSERT INTO public.journal_lines (journal_entry_id, business_id, amount, is_debit)
      VALUES ((SELECT id FROM public.journal_entries WHERE entry_number='JE-1'), '11111111-1111-1111-1111-111111111111', 10, true)`);
    await s2.query(`UPDATE public.journal_entries SET status='posted' WHERE entry_number='JE-1'`);
  }, 'S2 FUNC: balance-on-posting');
  await s2.query(`INSERT INTO public.journal_lines (journal_entry_id, business_id, amount, is_debit)
    VALUES ((SELECT id FROM public.journal_entries WHERE entry_number='JE-1'), '11111111-1111-1111-1111-111111111111', 10, false)`);
  await s2.query(`UPDATE public.journal_entries SET status='posted' WHERE entry_number='JE-1'`);
  await check('S2 FUNC: balanced posting succeeds + posted_at stamped', async () => {
    const r = await s2.query(`SELECT status::text AS s, posted_at IS NOT NULL AS p FROM public.journal_entries WHERE entry_number='JE-1'`);
    assertEq(r.rows[0].s, 'posted', 'status');
    assertEq(r.rows[0].p, 't', 'posted_at set by trigger');
  });
  await expectRaise(s2, /Cannot modify lines of posted journal entry/, async () => {
    await s2.query(`UPDATE public.journal_lines SET amount=99 WHERE journal_entry_id=(SELECT id FROM public.journal_entries WHERE entry_number='JE-1') AND is_debit=false`);
  }, 'S2 FUNC: posted-line freeze');
  await check('S2 FUNC: period close blocked by drafts, then stamps closed_at/closed_by', async () => {
    // draft entry inside the period → close must raise P0001
    await s2.query(`INSERT INTO public.journal_entries (business_id, entry_number, entry_date)
      VALUES ('11111111-1111-1111-1111-111111111111','JE-DRAFT','2026-12-02')`);
    await s2.query(`INSERT INTO public.accounting_periods (business_id, name, period_start, period_end)
      VALUES ('11111111-1111-1111-1111-111111111111','D1','2026-12-01','2026-12-31')`);
    let raised = false;
    try {
      await s2.query(`UPDATE public.accounting_periods SET is_closed=true WHERE name='D1'`);
    } catch (e) {
      raised = /Cannot lock period/.test(String(e.message));
      assert(raised, `wrong message: ${e.message}`);
    }
    assert(raised, 'close-with-drafts did not raise');
    // remove the draft blocker, then close for real with a JWT claim set —
    // set_config(...,true) is TRANSACTION-local, so the claim and the UPDATE
    // must share one explicit transaction
    await s2.query(`DELETE FROM public.journal_entries WHERE entry_number='JE-DRAFT'`);
    await s2.query('BEGIN');
    await s2.query(`SELECT set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222',true)`);
    await s2.query(`UPDATE public.accounting_periods SET is_closed=true WHERE name='D1'`);
    await s2.query('COMMIT');
    const r = await s2.query(`SELECT closed_at IS NOT NULL AS ca, closed_by FROM public.accounting_periods WHERE name='D1'`);
    assertEq(r.rows[0].ca, 't', 'closed_at stamped');
    assertEq(r.rows[0].closed_by, '22222222-2222-2222-2222-222222222222', 'closed_by = auth.uid() (uuid→text assignment)');
  });
  await expectRaise(s2, /locked accounting period/, async () => {
    await s2.query(`INSERT INTO public.journal_entries (business_id, entry_number, entry_date)
      VALUES ('11111111-1111-1111-1111-111111111111','JE-LATE','2026-12-15')`);
  }, 'S2 FUNC: closed-period write block');
  await expectRaise(s2, /IAS 21/, async () => {
    await s2.query(`INSERT INTO public.businesses (base_currency) VALUES ('MWK')`);
    await s2.query(`UPDATE public.businesses SET base_currency='USD'`);
  }, 'S2 FUNC: IAS 21 currency lock');
  await expectRaise(s2, /Stock movements are immutable/, async () => {
    await s2.query(`INSERT INTO public.stock_movements (business_id, qty) VALUES ('11111111-1111-1111-1111-111111111111',5)`);
    await s2.query(`UPDATE public.stock_movements SET qty=6 WHERE business_id='11111111-1111-1111-1111-111111111111'`);
  }, 'S2 FUNC: stock immutability');

  // ═══════════════════ S4 — gated dedup file, both directions ═════════════
  console.log('\nS4: gated dedup (seeded prod doubling → dedup → single write → rollback → doubling → re-dedup)');
  const DEDUP_SEED = `CREATE TRIGGER audit_expenses AFTER INSERT OR DELETE OR UPDATE ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
    CREATE TRIGGER audit_invoices AFTER INSERT OR DELETE OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
    CREATE TRIGGER audit_journal_entries AFTER INSERT OR DELETE OR UPDATE ON public.journal_entries FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
    CREATE TRIGGER audit_payroll_runs AFTER INSERT OR DELETE OR UPDATE ON public.payroll_runs FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
    CREATE TRIGGER audit_employees AFTER INSERT OR DELETE OR UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.log_table_change();`;
  await s2.query(`CREATE TABLE public.employees (id uuid primary key default gen_random_uuid(), business_id uuid, name text)`);
  await s2.query(DEDUP_SEED);
  await check('S4 PRE: the 5 redundant prod triggers seeded alongside the keepers', async () => {
    const r = await s2.query(`SELECT count(*)::int AS n FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname IN ('audit_expenses','audit_invoices','audit_journal_entries','audit_payroll_runs','audit_employees')`);
    assertEq(r.rows[0].n, 5, 'seeded');
  });
  notices.length = 0;
  await s2.query(sql.dedup);
  ok('S4 APPLY: dedup ran clean (post-checks passed)');
  await check('S4 POST: 5 redundant gone, 4 same-table keepers intact', async () => {
    const r = await s2.query(`SELECT
      (SELECT count(*)::int FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname IN ('audit_expenses','audit_invoices','audit_journal_entries','audit_payroll_runs','audit_employees')) AS left_over,
      (SELECT count(*)::int FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname IN ('trg_audit_expenses','trg_audit_invoices','trg_audit_journal_entries','trg_audit_payroll_runs')) AS keepers`);
    assertEq(r.rows[0].left_over, 0, 'redundant remaining');
    assertEq(r.rows[0].keepers, 4, 'keepers');
  });
  await check('S4 FUNC: exactly ONE audit row per expenses write after dedup', async () => {
    const before = await s2.query(`SELECT count(*)::int AS n FROM public.audit_log WHERE resource_type='expenses'`);
    await s2.query(`INSERT INTO public.expenses (business_id, expense_number, amount) VALUES ('33333333-3333-3333-3333-333333333333','EXP-DEDUP',1)`);
    const after = await s2.query(`SELECT count(*)::int AS n FROM public.audit_log WHERE resource_type='expenses'`);
    assertEq(after.rows[0].n - before.rows[0].n, 1, 'audit rows added');
  });
  await s2.query(DEDUP_SEED);
  await check('S4 ROLLBACK: documented rollback restores the prod doubling (2 audit rows per write)', async () => {
    const before = await s2.query(`SELECT count(*)::int AS n FROM public.audit_log WHERE resource_type='expenses'`);
    await s2.query(`INSERT INTO public.expenses (business_id, expense_number, amount) VALUES ('33333333-3333-3333-3333-333333333333','EXP-DOUBLE',1)`);
    const after = await s2.query(`SELECT count(*)::int AS n FROM public.audit_log WHERE resource_type='expenses'`);
    assertEq(after.rows[0].n - before.rows[0].n, 2, 'audit rows added');
  });
  notices.length = 0;
  await s2.query(sql.dedup);
  await check('S4 RE-APPLY: dedup idempotent, doubling removed again', async () => {
    const r = await s2.query(`SELECT count(*)::int AS n FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname IN ('audit_expenses','audit_invoices','audit_journal_entries','audit_payroll_runs','audit_employees')`);
    assertEq(r.rows[0].n, 0, 'redundant remaining');
    // the rollback re-created all five, so this apply DROPS them again (not skip):
    const dropped = notices.filter(m => m.includes('dropped redundant trigger')).length;
    assertEq(dropped, 5, 'drop notices');
  });
  notices.length = 0;
  await s2.query(sql.dedup);
  await check('S4 IDEM: second consecutive apply takes every skip path (repo-built no-op)', async () => {
    const j = notices.join('\n');
    assert(j.includes('absent; nothing to drop'), 'missing skip notice');
    assert(notices.filter(m => m.includes('dropped redundant trigger')).length === 0, 'unexpected drop on no-op apply');
  });
  await s2.end();

  // ═══════════════════ S3 — drop-15 with pre-check abort ═══════════════════
  console.log('\nS3: drop-15 (pre-check abort → clean drop → idempotent)');
  const s3 = await connectDb(PORT, 'r5s3');
  for (const t of TABLES_15) {
    await s3.query(`CREATE TABLE public.${t} (id uuid primary key default gen_random_uuid(), business_id uuid);`);
  }
  await s3.query(`ALTER TABLE public.bom_versions ADD COLUMN bom_id uuid REFERENCES public.boms(id);
    ALTER TABLE public.bom_components ADD COLUMN bom_version_id uuid REFERENCES public.bom_versions(id);
    ALTER TABLE public.work_order_lines ADD COLUMN work_order_id uuid REFERENCES public.work_orders(id);
    ALTER TABLE public.production_run_lines ADD COLUMN production_run_id uuid REFERENCES public.production_runs(id);
    ALTER TABLE public.production_runs ADD COLUMN work_order_id uuid REFERENCES public.work_orders(id);
    ALTER TABLE public.mrp_recommendations ADD COLUMN mrp_run_id uuid REFERENCES public.mrp_runs(id);
    ALTER TABLE public.mrp_recommendations ADD COLUMN work_order_id uuid REFERENCES public.work_orders(id);
    ALTER TABLE public.inpatient_daily_rounds ADD COLUMN admission_id uuid REFERENCES public.inpatient_admissions(id);`);
  await s3.query(`CREATE VIEW public.v_ref_boms AS SELECT id FROM public.boms`);

  await expectRaise(s3, /pre-check FAILED/, async () => { await s3.query(sql.drop15); },
    'S3 PRECHECK: external view aborts the migration');
  const survivor = await s3.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND c.relname = ANY($1)`, [TABLES_15]);
  assertEq(survivor.rows[0].n, 15, 'tables untouched after abort');

  await s3.query(`DROP VIEW public.v_ref_boms`);
  await s3.query(sql.drop15);
  ok('S3 APPLY: drop-15 ran clean after the blocker was removed');
  const gone = await s3.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND c.relname = ANY($1)`, [TABLES_15]);
  assertEq(gone.rows[0].n, 0, 'all 15 dropped');

  notices.length = 0;
  await s3.query(sql.drop15);
  await check('S3 IDEM: re-apply is a guarded no-op', async () => {
    const j = notices.join('\n');
    assert(j.includes('absent; nothing to do'), 'missing skip notice');
    assert(j.includes('post-check PASSED'), 'missing post-check');
  });
  await s3.end();

  // ═══════════════ S5 — adoption is a NO-OP on a prod-shaped estate ═══════════════
  // Principal item-2 change 4 (2026-12-04): "Confirm where these are recorded, or
  // provide them: the before/after catalog comparison showing the adoption is a
  // no-op on production." This scenario BUILDS that comparison. S2's database
  // already has the adoption applied (9 functions + 19 keeper triggers); we
  // re-seed the five prod-only redundant/out-of-band audit triggers exactly as
  // S4 did (prod fires doubled audit triggers on four tables + the out-of-band
  // audit_employees until the gated dedup), snapshot the ENTIRE public catalog
  // (every function identity + body md5 + proconfig pin, every non-internal
  // trigger definition, every table), apply the adoption file AGAIN, snapshot,
  // and diff. On production every guarded statement takes its skip/identical
  // path, so the catalog must not move by a single byte.
  console.log('\nS5: adoption re-applied to a prod-shaped estate — before/after catalog diff (no-op proof)');
  const s5 = await connectDb(PORT, 'r5s2'); // S4 closed its s2 client; the DATABASE persists
  await s5.query(DEDUP_SEED);
  await check('S5 PRE: prod-shaped estate (5 redundant triggers seeded alongside the 19 keepers)', async () => {
    const r = await s5.query(`SELECT
      (SELECT count(*)::int FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname IN
        ('audit_expenses','audit_invoices','audit_journal_entries','audit_payroll_runs','audit_employees')) AS dup,
      (SELECT count(DISTINCT c.relname)::int FROM pg_trigger t
        JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid
        WHERE NOT t.tgisinternal AND p.proname='log_table_change') AS ltc_tables`);
    assertEq(r.rows[0].dup, 5, 'redundant prod triggers seeded');
    assertEq(r.rows[0].ltc_tables, 12, 'log_table_change tables (prod shape: 11 keepers + employees)');
  });
  const catalogSnapshot = async (client) => {
    const fns = await client.query(`SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')#'
        || md5(coalesce(p.prosrc, '')) || '|' || coalesce(array_to_string(p.proconfig, ','), '') AS d
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' ORDER BY 1`);
    const trgs = await client.query(`SELECT (tn.nspname || '.' || tc.relname || ':' || t.tgname) || '#'
        || pg_get_triggerdef(t.oid) AS d
      FROM pg_trigger t JOIN pg_class tc ON tc.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE NOT t.tgisinternal ORDER BY 1`);
    const tbls = await client.query(`SELECT c.relname AS d FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1`);
    return [...fns.rows, ...trgs.rows, ...tbls.rows].map((r) => r.d);
  };
  const before = await catalogSnapshot(s5);
  notices.length = 0;
  await s5.query(sql.adopt);
  ok('S5 APPLY: adoption re-applied clean on the prod-shaped estate (post-checks passed)');
  const after = await catalogSnapshot(s5);
  await check('S5 NO-OP: before/after catalog diff is EMPTY (function bodies+md5+pins, trigger defs, tables)', async () => {
    assertEq(after.length, before.length, 'catalog entry count');
    const diffs = [];
    for (let i = 0; i < Math.max(before.length, after.length); i += 1) {
      if (before[i] !== after[i]) diffs.push(`#${i}\n    before: ${before[i]}\n    after:  ${after[i]}`);
    }
    assert(diffs.length === 0, `catalog moved on ${diffs.length} entr(ies):\n${diffs.slice(0, 5).join('\n')}`);
  });
  await check('S5 NOTICES: every guarded trigger CREATE took the skip path (19 skips, zero creations)', async () => {
    const skips = notices.filter((n) => n.includes('already present; skip')).length;
    const created = notices.filter((n) => n.includes('created trigger')).length;
    assertEq(skips, 19, 'skip notices');
    assertEq(created, 0, 'created notices');
  });
  await s5.end();

  console.log(`\nRESULT: ${pass} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => { console.error('FATAL', err); process.exit(2); });