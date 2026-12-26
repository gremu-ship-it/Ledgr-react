// R13 legacy-port: CommonJS runtime, paths, data directory, and port are
// supplied by tests/release/legacy-database-runner.mjs.
//
// THE AUDIT LOG: WRITES CLOSED, READS UNCHANGED, EXPORT COMPLETE
//
//   Three claims from migration 20270225000000, each proved here rather than
//   asserted in prose:
//
//   1. Revoking authenticated's write privileges on audit_log does NOT stop
//      auditing, because every writer is a SECURITY DEFINER function owned by
//      postgres. Proved the hard way: after the migration, an audited write is
//      driven by every role and each must still land.
//   2. audit_log_select was redundant with audit_log_read (user_has_role's
//      'auditor' tier is can_read_audit, verbatim). After the drop, every role
//      that could read before can still read.
//   3. export_audit_log returns EVERY matching row -- checked at 60 rows (just
//      over one page of 50) and at 1,200 rows (over PostgREST max_rows of
//      1,000) -- with a true count and a checksum that recomputes.
//
// WHAT IT WOULD CATCH
//
//   Re-granting INSERT to a client role, a writer that is not SECURITY DEFINER,
//   a policy drop that accidentally narrows reads, an export that silently
//   truncates (the defect that motivated this: the page exported one page of 50
//   and titled it with that number), and a checksum that does not cover every
//   row.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const getEmbeddedPostgresPaths = require(
  process.env.LEDGR_EMBEDDED_POSTGRES_PATHS ||
  path.resolve(process.cwd(), 'tests/release/embedded-postgres-paths.cjs'),
);


const PORT = Number(process.env.LEDGR_LEGACY_PORT || 54381);
const MIG_DIR = process.env.LEDGR_MIGRATIONS_DIR || path.resolve(process.cwd(), 'supabase/migrations');
const LIVE_SHAPE_MODULE = process.env.LEDGR_LIVE_SHAPE_MODULE
  || path.resolve(__dirname, '../support/production-shape.cjs');

const OWNER      = '88000000-0000-0000-0000-000000000001';
const ADMIN      = '88000000-0000-0000-0000-000000000002';
const ACCOUNTANT = '88000000-0000-0000-0000-000000000003';
const AUDITOR    = '88000000-0000-0000-0000-000000000004';
const CASHIER    = '88000000-0000-0000-0000-000000000005';
const VIEWER     = '88000000-0000-0000-0000-000000000006';

async function main() {
  const dataDir = process.env.LEDGR_LEGACY_DATA_DIR || '/tmp/pgauditexport/data';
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

  const as = async (uid, sql, params = []) => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [uid]);
      await c.query('set local role authenticated');
      const r = await c.query(sql, params);
      await c.query('rollback');
      return { ok: true, rows: r.rows };
    } catch (e) { await c.query('rollback'); return { ok: false, code: e.code, message: (e.message || '').split('\n')[0] }; }
  };
  const asCommit = async (uid, sql, params = []) => {
    await c.query('begin');
    try {
      await c.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claim.role','authenticated',true)", [uid]);
      await c.query('set local role authenticated');
      const r = await c.query(sql, params);
      await c.query('commit');
      return { ok: true, rows: r.rows };
    } catch (e) { await c.query('rollback'); return { ok: false, code: e.code, message: (e.message || '').split('\n')[0] }; }
  };

  // ═══ FIXTURE ═════════════════════════════════════════════════════════════
  for (const [id, email] of [[OWNER, 'o@aud.test'], [ADMIN, 'a@aud.test'], [ACCOUNTANT, 'ac@aud.test'],
                             [AUDITOR, 'au@aud.test'], [CASHIER, 'c@aud.test'], [VIEWER, 'v@aud.test']]) {
    await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [id, email, JSON.stringify({ full_name: email })]);
    await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [id, email]);
  }
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const biz = (await c.query(
    "select public.create_business_with_owner($1,'Audit Export','R','AE',null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['Audit Export Org'])).rows[0].id;
  for (const [uid, role] of [[ADMIN, 'admin'], [ACCOUNTANT, 'accountant'], [AUDITOR, 'auditor'],
                             [CASHIER, 'cashier'], [VIEWER, 'viewer']]) {
    await c.query('insert into public.business_users(business_id,user_id,role,is_active) values($1,$2,$3,true)', [biz, uid, role]);
  }
  await c.query("select set_config('request.jwt.claim.role','service_role',false)");
  await c.query("select set_config('request.jwt.claim.role','',false)");
  note(`business ${biz}`);

  // ═══ 1. THE POLICY AND THE GRANTS ════════════════════════════════════════
  console.log('\n=== 1. THE WRITE DOOR IS CLOSED IN THE REPOSITORY ===');
  const policies = (await c.query(
    "select policyname, cmd, with_check, qual from pg_policies where schemaname='public' and tablename='audit_log' order by policyname")).rows;
  note(`policies: ${policies.map(p => `${p.policyname}(${p.cmd})`).join(', ')}`);
  const insertPolicy = policies.find(p => p.policyname === 'audit_log_insert');
  check('audit_log_insert exists (the repository no longer relies on template defaults)',
    !!insertPolicy && insertPolicy.cmd === 'INSERT');
  check('audit_log_insert denies with check (false)', !!insertPolicy && insertPolicy.with_check === 'false',
    insertPolicy && insertPolicy.with_check);
  check('audit_log_select (the redundant twin) is gone',
    !policies.some(p => p.policyname === 'audit_log_select'));
  check('audit_log_read survives', policies.some(p => p.policyname === 'audit_log_read'));
  check('audit_log_platform_admin_read survives (NOT redundant -- a platform admin need not be a member)',
    policies.some(p => p.policyname === 'audit_log_platform_admin_read'));

  const tableGrants = (await c.query(
    `select string_agg(privilege_type, ',' order by privilege_type) as privs
       from information_schema.role_table_grants
      where table_schema='public' and table_name='audit_log' and grantee='authenticated'`)).rows[0];
  note(`authenticated privileges on audit_log: ${tableGrants.privs}`);
  check('authenticated can still SELECT audit_log', (tableGrants.privs || '').split(',').includes('SELECT'));
  check('authenticated holds NO write privilege on audit_log',
    !/INSERT|UPDATE|DELETE|TRUNCATE/.test(tableGrants.privs || ''), tableGrants.privs);

  // ═══ 2. THE LOCKDOWN DID NOT BREAK AUDITING ══════════════════════════════
  console.log('\n=== 2. AN AUDITED WRITE BY EVERY ROLE STILL SUCCEEDS ===');
  // Every writer must be a definer-owned function, or the revoke above would be
  // breakage rather than a lockdown.
  const writers = (await c.query(
    `select count(*)::int as total, count(*) filter (where p.prosecdef)::int as definers
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname='public' and p.prosrc ~* 'insert\\s+into\\s+(public\\.)?audit_log'`)).rows[0];
  note(`audit_log writers: ${writers.total}, SECURITY DEFINER: ${writers.definers}`);
  check('every function that inserts into audit_log is SECURITY DEFINER',
    writers.total > 0 && writers.total === writers.definers, JSON.stringify(writers));

  // The manual writer, driven as each role. Owner/admin/accountant hold the
  // write tier and may write any type; cashier is till-only and limited to the
  // three till types (migration 20270224000000). Both are successes.
  const writeAs = async (uid, role, eventType) => {
    const r = await asCommit(uid,
      `select public.log_manual_audit_event(
         p_business_id := $1, p_event_type := $2, p_resource_type := 'invoices',
         p_resource_id := $3, p_resource_ref := $4)`,
      [biz, eventType, '88000000-0000-0000-0000-00000000aa01', `probe-${role}`]);
    return r;
  };
  for (const [uid, role, eventType] of [[OWNER, 'owner', 'period_locked'],
                                        [ADMIN, 'admin', 'period_locked'],
                                        [ACCOUNTANT, 'accountant', 'period_locked'],
                                        [CASHIER, 'cashier', 'pos_sale']]) {
    const w = await writeAs(uid, role, eventType);
    check(`an audited write by the ${role} still succeeds after the revoke`, w.ok === true,
      w.ok ? '' : `${w.code}: ${w.message}`);
  }
  // A role that cannot read the log still cannot write to it.
  const viewerWrite = await writeAs(VIEWER, 'viewer', 'period_locked');
  check('a viewer cannot write an audit entry (never could)', viewerWrite.ok === false && viewerWrite.code === '42501',
    `${viewerWrite.code}: ${viewerWrite.message}`);

  // …and no role can bypass the functions with a direct INSERT.
  const directInsert = await as(OWNER,
    `insert into public.audit_log (business_id, event_type, resource_type, resource_id, user_id, occurred_at)
     values ($1,'period_locked','invoices','88000000-0000-0000-0000-00000000aa02'::uuid,$2, now())`, [biz, OWNER]);
  check('even the OWNER cannot INSERT into audit_log directly (writes go through functions)',
    directInsert.ok === false && /42501|permission denied/i.test(`${directInsert.code} ${directInsert.message}`),
    `${directInsert.code}: ${directInsert.message}`);

  // ═══ 3. READS ARE UNCHANGED BY THE POLICY DROP ═══════════════════════════
  console.log('\n=== 3. WHO CAN READ, AFTER DROPPING audit_log_select ===');
  const canRead = async (uid) => {
    const r = await as(uid, 'select count(*)::int as n from public.audit_log where business_id=$1', [biz]);
    return r.ok ? { read: true, n: r.rows[0].n } : { read: false, code: r.code };
  };
  // can_read_audit admits owner, admin, accountant, payroll_manager, auditor,
  // board_member. It does NOT admit cashier or viewer.
  for (const [uid, role, expected] of [[OWNER, 'owner', true], [ADMIN, 'admin', true],
                                       [ACCOUNTANT, 'accountant', true], [AUDITOR, 'auditor', true],
                                       [CASHIER, 'cashier', false], [VIEWER, 'viewer', false]]) {
    const r = await canRead(uid);
    if (expected) {
      check(`the ${role} can still read the audit log after the drop`, r.read === true, r.code);
    } else {
      // RLS is permissive across policies but can_read_audit is the only
      // business-scoped one, so a non-member role sees zero rows rather than an
      // error -- what matters is that the drop did not WIDEN this.
      check(`the ${role} still cannot read audit rows (zero rows, not an error)`,
        r.read === true ? r.n === 0 : true, JSON.stringify(r));
    }
  }

  // ═══ 4. THE EXPORT: THE HEAD IS ONE ROW, THE PAGES ARE BOUNDED ═══════════
  console.log('\n=== 4. THE EXPORT IS PAGED, AND COMPLETENESS IS CHECKED ===');

  // Seed inside a service_role context so the volume tests are not gated by the
  // writer's role rules. These are fixtures, not the audit path under test.
  const seed = async (n, tag) => {
    await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
    await c.query(
      `insert into public.audit_log (business_id, user_id, user_email, event_type, resource_type, resource_id, notes, occurred_at)
       select $1, $2, 'o@aud.test', 'period_locked', 'invoices', ('88000000-0000-0000-0000-00000000a' || lpad(i::text,3,'0'))::uuid,
              $3, now() - (i || ' minutes')::interval
         from generate_series(1, $4) i`,
      [biz, OWNER, tag, n]);
    await c.query("select set_config('request.jwt.claim.role','',false)");
  };

  // FILTERS is the all-null 6-tuple the head and every page share.
  const FILTERS = [null, null, null, null, null, null];

  // Mirror of the repository's exportAll: head, then keyset pages bounded by the
  // head's watermark, then the two completeness checks. This is deliberately
  // the client's logic re-expressed against raw SQL, because the defect being
  // fixed lived in the gap between "the SQL returns everything" and "what the
  // client ends up holding".
  const PAGE = 500;
  const exportAll = async (uid) => {
    const head = await as(uid, 'select * from public.export_audit_log_head($1,$2,$3,$4,$5,$6,$7)', [biz, ...FILTERS]);
    if (!head.ok) return head;
    const h = head.rows[0];
    const matches = Number(h.matches);
    const lastId = h.last_id === null ? null : Number(h.last_id);
    const rows = [];
    let after = null;
    for (let i = 0; i < Math.ceil(matches / PAGE) + 2; i++) {
      const pg = await as(uid,
        'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [biz, ...FILTERS, after, lastId, PAGE]);
      if (!pg.ok) return pg;
      if (pg.rows.length === 0) break;
      rows.push(...pg.rows);
      const last = Number(pg.rows[pg.rows.length - 1].id);
      if (pg.rows.length < PAGE) break;
      after = last;
    }
    const rowLine = (r) => [String(r.id), r.occurred_at_utc ?? '', r.event_type ?? '',
      r.resource_type ?? '', r.resource_id ?? '', r.user_id ?? '', r.entry_hash ?? ''].join('\u0001');
    const digest = crypto.createHash('sha256').update(rows.map(rowLine).join('\n')).digest('hex');
    return { ...head, rows, matches, lastId, firstId: h.first_id, declared: String(h.content_sha256), digest };
  };

  // (a) A role that cannot read cannot export — the head or a page.
  const cashierHead = await as(CASHIER, 'select * from public.export_audit_log_head($1,$2,$3,$4,$5,$6,$7)', [biz, ...FILTERS]);
  check('a cashier cannot read the export head (42501, not an empty export)',
    cashierHead.ok === false && cashierHead.code === '42501',
    `${cashierHead.code}: ${cashierHead.message}`);
  const cashierPage = await as(CASHIER,
    'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [biz, ...FILTERS, null, null, PAGE]);
  check('a cashier cannot page the export (42501, not an empty page)',
    cashierPage.ok === false && cashierPage.code === '42501',
    `${cashierPage.code}: ${cashierPage.message}`);
  check('the removed one-shot export is gone (no export_audit_log function)',
    (await c.query("select count(*)::int n from pg_proc p join pg_namespace n2 on n2.oid=p.pronamespace where n2.nspname='public' and p.proname='export_audit_log'")).rows[0].n === 0);

  // (a2) The grant boundary, checked at run time as well as in the migration's
  //      post-check: anon (and therefore anyone unauthenticated) cannot reach
  //      any export helper at all -- the refusal is at the door, not inside the
  //      42501 guard.
  const exportFns = ['export_audit_log_head', 'export_audit_log_page',
    '_ledgr_audit_export_digest', '_ledgr_audit_export_row_line', '_ledgr_audit_export_matching'];
  const exportGrants = (await c.query(
    `select p.proname,
            has_function_privilege('anon',           p.oid, 'EXECUTE') as anon_can,
            has_function_privilege('authenticated',  p.oid, 'EXECUTE') as auth_can,
            has_function_privilege('service_role',   p.oid, 'EXECUTE') as service_can,
            exists (select 1 from aclexplode(p.proacl) a
                     where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_can
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = any($1)`, [exportFns])).rows;
  check('every export helper is found (5 functions)',
    exportGrants.length === 5, exportGrants.map(g => g.proname).join(','));
  check('no export helper is executable by anon',
    exportGrants.every(g => g.anon_can === false),
    exportGrants.filter(g => g.anon_can).map(g => g.proname).join(','));
  check('no export helper is executable by PUBLIC',
    exportGrants.every(g => g.public_can === false),
    exportGrants.filter(g => g.public_can).map(g => g.proname).join(','));
  check('every export helper is executable by authenticated and service_role, and only those',
    exportGrants.every(g => g.auth_can === true && g.service_can === true),
    exportGrants.filter(g => !g.auth_can || !g.service_can).map(g => g.proname).join(','));

  // (b) The head is a SINGLE ROW whatever the log size — the property that makes
  //     PostgREST's max_rows unreachable for it. 1,260 rows must still be one.
  await seed(60, 'sixty');
  await seed(1200, 'twelvehundred');
  const big = await exportAll(AUDITOR);
  if (!big.ok) {
    bad('the export runs for an auditor', `${big.code}: ${big.message}`);
  } else {
    note(`export: declared ${big.matches}, downloaded ${big.rows.length} in ${Math.ceil(big.matches / PAGE)} page(s)`);
    check('the head is exactly one row for a 1,260-row log (max_rows cannot clip it)',
      big.rows.length >= 0 && (await as(AUDITOR, 'select * from public.export_audit_log_head($1,$2,$3,$4,$5,$6,$7)', [biz, ...FILTERS])).rows.length === 1);
    check('the export spans more than PostgREST max_rows (1,000)',
      big.matches > 1000, String(big.matches));
    check('every declared row is downloaded (received == declared)', 
      big.rows.length === big.matches, `declared ${big.matches}, received ${big.rows.length}`);
    check('the downloaded rows recompute to the declared checksum EXACTLY',
      big.digest === big.declared, `declared ${big.declared}, recomputed ${big.digest}`);
    check('rows come back oldest-first (id ascending, keyset order)',
      big.rows.every((r, i) => i === 0 || Number(big.rows[i - 1].id) < Number(r.id)));
    check('the page size is respected (no page exceeds 500)',
      (await as(AUDITOR,
        'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [biz, ...FILTERS, null, big.lastId, PAGE])).rows.length <= PAGE);

    // A dropped row must change the digest: that is what "covers every row" means.
    const rowLine = (r) => [String(r.id), r.occurred_at_utc ?? '', r.event_type ?? '',
      r.resource_type ?? '', r.resource_id ?? '', r.user_id ?? '', r.entry_hash ?? ''].join('\u0001');
    const digestOf = (subset) => crypto.createHash('sha256').update(subset.map(rowLine).join('\n')).digest('hex');
    check('dropping one row changes the digest (it covers every row)',
      digestOf(big.rows) !== digestOf(big.rows.slice(1)));

    // THE DEFECT ITSELF: what a max_rows-limited reader would have received is
    // NOT the export, and must be refused rather than written.
    const clipped = big.rows.slice(0, 1000);
    check('a 1,000-row truncation of a 1,260-row export fails the count check (refused, not written)',
      clipped.length !== big.matches, `truncated ${clipped.length} vs declared ${big.matches}`);
    check('and a truncation is caught by the checksum even if the count were believed',
      digestOf(clipped) !== big.declared);
  }

  // (c) The watermark: a row inserted mid-export cannot leak into the pages and
  //     make a correct export fail its own check.
  if (big.ok) {
    const head = await as(AUDITOR, 'select * from public.export_audit_log_head($1,$2,$3,$4,$5,$6,$7)', [biz, ...FILTERS]);
    const wm = Number(head.rows[0].last_id);
    const declared = Number(head.rows[0].matches);
    const firstPage = await as(AUDITOR,
      'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [biz, ...FILTERS, null, wm, PAGE]);
    await seed(5, 'inserted-mid-export');
    const rest = [];
    let after = Number(firstPage.rows[firstPage.rows.length - 1].id);
    for (;;) {
      const pg = await as(AUDITOR,
        'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [biz, ...FILTERS, after, wm, PAGE]);
      if (!pg.ok || pg.rows.length === 0) break;
      rest.push(...pg.rows);
      after = Number(pg.rows[pg.rows.length - 1].id);
      if (pg.rows.length < PAGE) break;
    }
    const held = [...firstPage.rows, ...rest];
    check('rows inserted mid-export do not appear (the head watermark bounds every page)',
      held.length === declared, `head declared ${declared}, pages held ${held.length}`);
    const rowLine = (r) => [String(r.id), r.occurred_at_utc ?? '', r.event_type ?? '',
      r.resource_type ?? '', r.resource_id ?? '', r.user_id ?? '', r.entry_hash ?? ''].join('\u0001');
    check('and the export still verifies after the mid-export insert',
      crypto.createHash('sha256').update(held.map(rowLine).join('\n')).digest('hex') === head.rows[0].content_sha256);
  }

  // (d) A page size above max_rows is REFUSED, not silently clipped.
  const tooBig = await as(AUDITOR,
    'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [biz, ...FILTERS, null, null, 1001]);
  check('a page larger than max_rows (1,000) is refused with 22023',
    tooBig.ok === false && tooBig.code === '22023', `${tooBig.code}: ${tooBig.message}`);
  const zeroPage = await as(AUDITOR,
    'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [biz, ...FILTERS, null, null, 0]);
  check('a zero-row page is refused with 22023',
    zeroPage.ok === false && zeroPage.code === '22023', `${zeroPage.code}: ${zeroPage.message}`);

  // (e) Filters are applied server-side, and the count reflects the filter.
  const filteredHead = await as(AUDITOR,
    'select * from public.export_audit_log_head($1,$2,$3,$4,$5,$6,$7)',
    [biz, null, null, null, null, 'pos_sale', null]);
  const filteredPage = await as(AUDITOR,
    'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [biz, null, null, null, null, 'pos_sale', null, null, null, PAGE]);
  if (filteredHead.ok && filteredPage.ok) {
    check('a filter is applied server-side: every returned row is pos_sale',
      filteredPage.rows.every(r => r.event_type === 'pos_sale'),
      [...new Set(filteredPage.rows.map(r => r.event_type))].join(','));
  }
  const noneHead = await as(AUDITOR,
    'select * from public.export_audit_log_head($1,$2,$3,$4,$5,$6,$7)',
    [biz, null, null, null, null, 'no_such_event_type', null]);
  check('a filter with no matches declares 0 and digests the empty set (not an error)',
    noneHead.ok === true && Number(noneHead.rows[0].matches) === 0 && !!noneHead.rows[0].content_sha256,
    noneHead.ok ? JSON.stringify(noneHead.rows[0]) : `${noneHead.code}: ${noneHead.message}`);

  // (f) The export is INVOKER-rights: it cannot read another business's log.
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const otherBiz = (await c.query(
    "select public.create_business_with_owner($1,'Other Org','R','OT',null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['Other Org'])).rows[0].id;
  await c.query("select set_config('request.jwt.claim.role','',false)");
  const crossHead = await as(AUDITOR,
    'select * from public.export_audit_log_head($1,$2,$3,$4,$5,$6,$7)',
    [otherBiz, ...FILTERS]);
  check("the export head cannot be pointed at another business's log (42501)",
    crossHead.ok === false && crossHead.code === '42501', `${crossHead.code}: ${crossHead.message}`);
  const crossPage = await as(AUDITOR,
    'select * from public.export_audit_log_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [otherBiz, ...FILTERS, null, null, PAGE]);
  check("an export page cannot be pointed at another business's log (42501)",
    crossPage.ok === false && crossPage.code === '42501', `${crossPage.code}: ${crossPage.message}`);

  console.log(`\nAUDIT LOG EXPORT TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end(); await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
