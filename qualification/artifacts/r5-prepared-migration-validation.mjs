// Round-5 item-3 validation: the PREPARED hardening migration, exercised
// against a local embedded PostgreSQL 17.10 that reproduces the observed
// production shapes.  LOCAL ONLY — production and staging were not touched
// (principal's standing constraint: no prod/staging writes until approval).
//
// What it proves:
//   PRE   — the stubs really start in the prod shape (anon CAN execute
//           find_user_by_email; anon HAS DML on the 11 granted tables;
//           log_table_change is UNPINNED; the 4 PHI tables ARE published);
//   APPLY — the migration file runs clean as one transaction, and every
//           built-in post-check passes (they RAISE, so a clean run IS the
//           proof); independently re-asserted here after the run;
//   FUNC  — the pinned log_table_change body (extracted verbatim from the
//           migration file into the stub, then re-applied pinned by the
//           migration) still fires and writes audit_log rows on INSERT and
//           UPDATE, and its attached triggers survive CREATE OR REPLACE;
//   IDEM  — a second apply is a guarded no-op (all four ops NOTICE-skip);
//   RB    — the documented rollback statements restore the exact pre-state.
//
// Run: node qualification/artifacts/r5-prepared-migration-validation.mjs
// (requires `embedded-postgres` + `pg`, both devDependencies)

import EPkg from 'embedded-postgres';
import { Client } from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EP = EPkg.default ?? EPkg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIG_FILE = path.resolve(
  __dirname,
  '../prepared-migrations/20270128000000_round5_prod_hardening_prepared.sql',
);
const PORT = 54391;
const DATA_DIR = '/tmp/pgtest-r5-round5/data';

let pass = 0;
let failures = 0;
const notices = [];
const ok = (label) => {
  pass += 1;
  console.log('  PASS', label);
};
const fail = (label, err) => {
  failures += 1;
  console.log('  FAIL', label, '::', (err && (err.message || err)) || '');
};
const check = async (label, fn) => {
  try {
    await fn();
    ok(label);
  } catch (err) {
    fail(label, err);
  }
};
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const TABLES_GRANTED = [
  'boms', 'bom_versions', 'bom_components',
  'inpatient_admissions', 'inpatient_daily_rounds',
  'mrp_recommendations', 'mrp_runs',
  'production_runs', 'production_run_lines',
  'work_orders', 'work_order_lines',
];
const TABLES_UNGRANTED = ['audit_20260927_sent_to_paid', 'partner_staff', 'subscriptions', 'usage_counters'];
const ALL_TABLES = [...TABLES_GRANTED, ...TABLES_UNGRANTED];
const PHI_TABLES = ['patient_visits', 'prescriptions', 'lab_orders', 'radiology_orders'];
const OTHER_RT = ['patients', 'appointments', 'branches'];

function assertEq(actual, expected, label) {
  const norm = (v) => (v === true ? 't' : v === false ? 'f' : String(v));
  assert(norm(actual) === norm(expected), `${label}: expected ${expected}, got ${actual}`);
}

async function main() {
  const migSql = fs.readFileSync(MIG_FILE, 'utf8');

  // Extract the verbatim function body the migration pins (between the FIRST
  // `AS $fn$` and the following `$fn$;`) — used to create the UNPINNED stub.
  const asIdx = migSql.indexOf('AS $fn$');
  assert(asIdx !== -1, 'migration file: no `AS $fn$` found');
  const endIdx = migSql.indexOf('$fn$;', asIdx);
  assert(endIdx !== -1, 'migration file: no closing `$fn$;` found');
  const fnBody = migSql.slice(asIdx + 'AS $fn$'.length, endIdx);
  assert(fnBody.length > 1000, `body extraction looks too short (${fnBody.length} chars)`);
  assert(fnBody.includes('v_entry_hash'), 'extracted body is not the log_table_change body');

  const pg = new EP({ databaseDir: DATA_DIR, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  await pg.initialise();
  await pg.start();
  const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  c.on('notice', (n) => notices.push(n.message));
  await c.connect();

  try {
    // ── Supabase-flavoured bootstrap (same shape as tests/database/*) ──────
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;`);
    await c.query(`CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text);
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;`);
    await c.query(`CREATE SCHEMA IF NOT EXISTS extensions;`);
    try {
      await c.query(`CREATE EXTENSION pgcrypto SCHEMA extensions;`);
    } catch {
      await c.query(`CREATE OR REPLACE FUNCTION extensions.digest(data bytea, type text) RETURNS bytea
        LANGUAGE sql IMMUTABLE AS $$ SELECT decode(repeat('ab',32),'hex') $$;
        CREATE OR REPLACE FUNCTION extensions.digest(data text, type text) RETURNS bytea
        LANGUAGE sql IMMUTABLE AS $$ SELECT decode(repeat('ab',32),'hex') $$;`);
    }

    // ── Prod shape: find_user_by_email (SECURITY DEFINER; default ACL gives
    //    PUBLIC EXECUTE; anon/authenticated/service_role granted — mirrors the
    //    exact live ACL {=X,postgres,anon,authenticated,service_role}) ──────
    await c.query(`CREATE OR REPLACE FUNCTION public.find_user_by_email(p_email text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN RETURN (SELECT id FROM auth.users WHERE email = p_email); END; $$;
      GRANT EXECUTE ON FUNCTION public.find_user_by_email(text) TO anon, authenticated, service_role;`);

    // ── Prod shape: the 15 out-of-band tables (11 with anon+authenticated
    //    DML incl. TRIGGER, 4 without); RLS enabled as on prod ──────────────
    for (const t of ALL_TABLES) {
      await c.query(`CREATE TABLE public.${t} (
        id uuid primary key default gen_random_uuid(),
        business_id uuid,
        created_at timestamptz default now());
        ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      if (TABLES_GRANTED.includes(t)) {
        await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER
          ON TABLE public.${t} TO anon, authenticated;`);
      }
    }

    // ── Prod shape: audit_log + two stub business tables + the UNPINNED
    //    log_table_change (verbatim body from the migration file) with two
    //    attached triggers (one table doubled, as on prod) ──────────────────
    await c.query(`CREATE TABLE public.audit_log (
      id uuid primary key default gen_random_uuid(),
      business_id uuid, user_id uuid, event_type text, resource_type text,
      resource_id uuid, resource_ref text, old_values jsonb, new_values jsonb,
      changed_fields text[], occurred_at timestamptz default now(),
      entry_hash text, prev_hash text, ip_address inet, session_id text, user_agent text);`);
    await c.query(`CREATE TABLE public.expenses (
      id uuid primary key default gen_random_uuid(),
      business_id uuid, expense_number text, amount numeric default 0);
      CREATE TABLE public.invoices (
      id uuid primary key default gen_random_uuid(),
      business_id uuid, invoice_number text, total_amount numeric default 0);`);
    await c.query(
      'CREATE OR REPLACE FUNCTION public.log_table_change() ' +
      'RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $fn$' + fnBody + '$fn$;',
    );
    await c.query(`CREATE TRIGGER audit_expenses AFTER INSERT OR UPDATE OR DELETE ON public.expenses
      FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
      CREATE TRIGGER trg_audit_expenses AFTER INSERT OR UPDATE OR DELETE ON public.expenses
      FOR EACH ROW EXECUTE FUNCTION public.log_table_change();
      CREATE TRIGGER audit_invoices AFTER INSERT OR UPDATE OR DELETE ON public.invoices
      FOR EACH ROW EXECUTE FUNCTION public.log_table_change();`);

    // ── Prod shape: supabase_realtime publication (4 PHI + 3 other) ────────
    await c.query(`CREATE PUBLICATION supabase_realtime;`);
    for (const t of [...PHI_TABLES, ...OTHER_RT]) {
      await c.query(`CREATE TABLE public.${t} (id uuid primary key default gen_random_uuid());`);
      await c.query(`ALTER PUBLICATION supabase_realtime ADD TABLE public.${t};`);
    }

    // ── PRE-STATE assertions (the stubs really are in the prod shape) ──────
    await check('PRE: anon CAN execute find_user_by_email (prod shape)', async () => {
      const r = await c.query(`SELECT has_function_privilege('anon','public.find_user_by_email(text)','EXECUTE') AS a,
        has_function_privilege('authenticated','public.find_user_by_email(text)','EXECUTE') AS b,
        (SELECT bool_or(a::text LIKE '=%') FROM pg_proc p, unnest(p.proacl) a WHERE p.proname='find_user_by_email') AS pub`);
      assertEq(r.rows[0].a, 't', 'anon execute');
      assertEq(r.rows[0].b, 't', 'authenticated execute');
      assertEq(r.rows[0].pub, 't', 'PUBLIC in ACL');
    });
    await check('PRE: anon HAS DML on the 11 granted tables, none on the 4', async () => {
      const r = await c.query(`SELECT
        (SELECT bool_and(has_table_privilege('anon','public.'||t,'INSERT')) FROM unnest($1::text[]) t) AS g,
        (SELECT bool_and(NOT has_table_privilege('anon','public.'||t,'INSERT')) FROM unnest($2::text[]) t) AS u`,
        [TABLES_GRANTED, TABLES_UNGRANTED]);
      assertEq(r.rows[0].g, 't', 'granted set');
      assertEq(r.rows[0].u, 't', 'ungranted set');
    });
    await check('PRE: log_table_change is UNPINNED with 3 attached triggers', async () => {
      const r = await c.query(`SELECT
        (SELECT proconfig FROM pg_proc WHERE proname='log_table_change' AND pronamespace='public'::regnamespace) AS cfg,
        (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE NOT t.tgisinternal AND p.proname='log_table_change') AS trg`);
      assert(r.rows[0].cfg === null || !r.rows[0].cfg.some((x) => x.startsWith('search_path=')), 'already pinned?!');
      assertEq(r.rows[0].trg, 3, 'trigger count');
    });
    await check('PRE: all 7 tables published to supabase_realtime', async () => {
      const r = await c.query(`SELECT count(*)::int AS n FROM pg_publication_tables
        WHERE pubname='supabase_realtime' AND schemaname='public'`);
      assertEq(r.rows[0].n, 7, 'published count');
    });

    // ── APPLY the prepared migration (single simple query = one tx) ────────
    notices.length = 0;
    await c.query(migSql);
    ok('APPLY: migration ran clean (built-in post-checks all passed)');

    await check('POST OP-1: EXECUTE gone from PUBLIC/anon/authenticated; postgres+service_role kept', async () => {
      const r = await c.query(`SELECT
        has_function_privilege('anon','public.find_user_by_email(text)','EXECUTE') AS a,
        has_function_privilege('authenticated','public.find_user_by_email(text)','EXECUTE') AS b,
        has_function_privilege('postgres','public.find_user_by_email(text)','EXECUTE') AS p,
        has_function_privilege('service_role','public.find_user_by_email(text)','EXECUTE') AS s,
        (SELECT proacl::text FROM pg_proc WHERE proname='find_user_by_email') AS acl,
        (SELECT bool_or(x::text LIKE '=%') FROM pg_proc q, unnest(q.proacl) x WHERE q.proname='find_user_by_email') AS pub`);
      assertEq(r.rows[0].a, 'f', 'anon denied');
      assertEq(r.rows[0].b, 'f', 'authenticated denied');
      assertEq(r.rows[0].p, 't', 'postgres kept');
      assertEq(r.rows[0].s, 't', 'service_role kept');
      assertEq(r.rows[0].pub, 'f', 'no PUBLIC entry in ACL');
    });
    await check('POST OP-2: zero anon/authenticated privileges on all 15 tables', async () => {
      const r = await c.query(`SELECT count(*)::int AS n FROM unnest($1::text[]) t,
        unnest(ARRAY['anon','authenticated']) r,
        unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRIGGER','REFERENCES']) priv
        WHERE has_table_privilege(r, 'public.'||t, priv)`, [ALL_TABLES]);
      assertEq(r.rows[0].n, 0, 'surviving privileges');
      const own = await c.query(`SELECT bool_and(has_table_privilege('postgres','public.'||t,'SELECT')) AS o
        FROM unnest($1::text[]) t`, [ALL_TABLES]);
      assertEq(own.rows[0].o, 't', 'postgres ownership intact');
    });
    await check('POST OP-3: search_path pinned; triggers survived; still SECURITY DEFINER', async () => {
      const r = await c.query(`SELECT
        (SELECT proconfig FROM pg_proc WHERE proname='log_table_change' AND pronamespace='public'::regnamespace) AS cfg,
        (SELECT prosecdef FROM pg_proc WHERE proname='log_table_change' AND pronamespace='public'::regnamespace) AS sd,
        (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE NOT t.tgisinternal AND p.proname='log_table_change') AS trg`);
      assert(Array.isArray(r.rows[0].cfg) && r.rows[0].cfg.includes('search_path=public, pg_catalog'),
        `proconfig not pinned: ${JSON.stringify(r.rows[0].cfg)}`);
      assertEq(r.rows[0].sd, 't', 'still SECURITY DEFINER');
      assertEq(r.rows[0].trg, 3, 'trigger count after CREATE OR REPLACE');
    });
    await check('FUNC: pinned body still fires — INSERT then UPDATE write audit_log rows', async () => {
      await c.query(`INSERT INTO public.expenses (business_id, expense_number, amount)
        VALUES ('11111111-1111-1111-1111-111111111111','EXP-1',10)`);
      await c.query(`UPDATE public.expenses SET amount = 20
        WHERE business_id='11111111-1111-1111-1111-111111111111'`);
      const r = await c.query(`SELECT count(*)::int AS n,
        bool_and(entry_hash IS NOT NULL AND entry_hash <> '') AS hashed,
        bool_and(resource_type='expenses') AS rt
        FROM public.audit_log WHERE business_id='11111111-1111-1111-1111-111111111111'`);
      // expenses carries TWO triggers (prod doubling reproduced) → 2 rows per
      // event: INSERT (2) + UPDATE (2) = 4.
      assertEq(r.rows[0].n, 4, 'audit rows (doubled triggers)');
      assertEq(r.rows[0].hashed, 't', 'entry_hash populated');
      assertEq(r.rows[0].rt, 't', 'resource_type expenses');
    });
    await check('POST OP-4: 4 PHI tables unpublished; the other 3 still published', async () => {
      const r = await c.query(`SELECT
        (SELECT count(*)::int FROM pg_publication_tables WHERE pubname='supabase_realtime'
          AND tablename = ANY($1)) AS phi,
        (SELECT count(*)::int FROM pg_publication_tables WHERE pubname='supabase_realtime'
          AND tablename = ANY($2)) AS other`, [PHI_TABLES, OTHER_RT]);
      assertEq(r.rows[0].phi, 0, 'PHI published');
      assertEq(r.rows[0].other, 3, 'others published');
    });

    // ── IDEMPOTENCY: second apply must be a guarded no-op ──────────────────
    notices.length = 0;
    await c.query(migSql);
    ok('IDEM: second apply ran clean');
    await check('IDEM: all four ops took their guarded skip paths', async () => {
      const joined = notices.join('\n');
      for (const needle of ['op1: find_user_by_email already locked', 'op2:', 'op3: log_table_change already pinned', 'op4:']) {
        assert(joined.includes(needle), `missing guard notice ${needle}\nnotices:\n${joined}`);
      }
    });
    await check('FUNC after re-apply: pinned body still fires (audit rows grow)', async () => {
      await c.query(`INSERT INTO public.invoices (business_id, invoice_number, total_amount)
        VALUES ('22222222-2222-2222-2222-222222222222','INV-1',100)`);
      const r = await c.query(`SELECT count(*)::int AS n FROM public.audit_log
        WHERE business_id='22222222-2222-2222-2222-222222222222'`);
      assertEq(r.rows[0].n, 1, 'invoice audit rows');
    });

    // ── ROLLBACK: the documented rollback statements restore the pre-state ─
    await c.query(`GRANT EXECUTE ON FUNCTION public.find_user_by_email(text) TO PUBLIC, anon, authenticated;`);
    for (const t of TABLES_GRANTED) {
      await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.${t} TO anon, authenticated;`);
    }
    await c.query(
      'CREATE OR REPLACE FUNCTION public.log_table_change() ' +
      'RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $fn$' + fnBody + '$fn$;',
    );
    await c.query(`ALTER PUBLICATION supabase_realtime ADD TABLE public.patient_visits, public.prescriptions, public.lab_orders, public.radiology_orders;
      NOTIFY pgrst, 'reload schema';`);
    await check('RB: pre-state fully restored by the documented rollbacks', async () => {
      const r1 = await c.query(`SELECT has_function_privilege('anon','public.find_user_by_email(text)','EXECUTE') AS a`);
      assertEq(r1.rows[0].a, 't', 'anon execute restored');
      const r2 = await c.query(`SELECT bool_and(has_table_privilege('anon','public.'||t,'INSERT'))::int AS o
        FROM unnest($1::text[]) t`, [TABLES_GRANTED]);
      assertEq(r2.rows[0].o, 1, 'table grants restored');
      const r3 = await c.query(`SELECT (SELECT proconfig FROM pg_proc WHERE proname='log_table_change' AND pronamespace='public'::regnamespace) AS cfg`);
      assert(r3.rows[0].cfg === null || !r3.rows[0].cfg.some((x) => x.startsWith('search_path=')), 'pin removed');
      const r4 = await c.query(`SELECT count(*)::int AS n FROM pg_publication_tables
        WHERE pubname='supabase_realtime' AND tablename = ANY($1)`, [PHI_TABLES]);
      assertEq(r4.rows[0].n, 4, 'PHI republished');
    });

    console.log(`\nNotices captured on final apply run: ${notices.length}`);
    console.log(notices.slice(0, 6).map((n) => '  NOTICE ' + n).join('\n'));
  } finally {
    await c.end();
    await pg.stop();
  }

  console.log(`\nRESULT: ${pass} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('FATAL', err);
  process.exit(2);
});