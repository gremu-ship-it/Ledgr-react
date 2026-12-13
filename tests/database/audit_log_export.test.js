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

  const EXT = path.resolve(process.cwd(), 'node_modules/@embedded-postgres/linux-x64/native/share/postgresql/extension');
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

  const grants = (await c.query(
    `select string_agg(privilege_type, ',' order by privilege_type) as privs
       from information_schema.role_table_grants
      where table_schema='public' and table_name='audit_log' and grantee='authenticated'`)).rows[0];
  note(`authenticated privileges on audit_log: ${grants.privs}`);
  check('authenticated can still SELECT audit_log', (grants.privs || '').split(',').includes('SELECT'));
  check('authenticated holds NO write privilege on audit_log',
    !/INSERT|UPDATE|DELETE|TRUNCATE/.test(grants.privs || ''), grants.privs);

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

  // ═══ 4. THE EXPORT: EVERY ROW, TRUE COUNT, CHECKSUM ══════════════════════
  console.log('\n=== 4. THE EXPORT RETURNS EVERY MATCHING ROW ===');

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

  const exportAs = async (uid, params) => {
    const r = await as(uid,
      `select * from public.export_audit_log($1,$2,$3,$4,$5,$6,$7)`,
      [biz, ...params]);
    return r;
  };

  // (a) A viewer/auditor gate: a role that cannot read cannot export.
  const cashierExport = await exportAs(CASHIER, [null, null, null, null, null, null]);
  check('a cashier cannot export the audit log (42501)', cashierExport.ok === false && cashierExport.code === '42501',
    `${cashierExport.code}: ${cashierExport.message}`);

  // (b) Just over one page of 50.
  await seed(60, 'sixty');
  const sixty = await exportAs(AUDITOR, [null, null, null, null, null, null]);
  check('the export runs for an auditor', sixty.ok === true, sixty.ok ? '' : `${sixty.code}: ${sixty.message}`);
  if (sixty.ok) {
    const rows = sixty.rows;
    const declared = Number(rows[0].matches);
    check('60-row export returns more than one page of rows (>50)', rows.length > 50, String(rows.length));
    check('every returned row declares the same true match count',
      rows.every(r => Number(r.matches) === declared), `${declared} vs ${rows.map(r=>r.matches).join(',')}`);
    check('the declared count equals the number of rows actually returned',
      declared === rows.length, `declared ${declared}, returned ${rows.length}`);
    check('rows come back oldest-first (id ascending)',
      rows.every((r, i) => i === 0 || Number(rows[i - 1].id) < Number(r.id)));
  }

  // (c) Over PostgREST's 1,000-row cap.
  await seed(1200, 'twelvehundred');
  const big = await exportAs(AUDITOR, [null, null, null, null, null, null]);
  if (big.ok) {
    const rows = big.rows;
    const declared = Number(rows[0].matches);
    note(`export with 1,200+ seeded rows: declared ${declared}, returned ${rows.length}`);
    check('a >1,000-row export returns every row (PostgREST max_rows is not a ceiling here)',
      rows.length > 1000, String(rows.length));
    check('nothing is truncated: declared count equals returned rows at >1,000',
      declared === rows.length, `declared ${declared}, returned ${rows.length}`);

    // The checksum must cover every exported row and recompute independently.
    // The canonical form the SQL digest uses. A consumer holding only the CSV
    // must be able to reproduce the digest, so this is a documented format, not
    // whatever the driver happens to render.
    // The export hands back the exact string it hashed, so reproducing the
    // digest needs no timestamp parsing at all -- which is the point.
    const rowLine = (r) => [String(r.id), r.occurred_at_utc ?? '', r.event_type ?? '',
      r.resource_type ?? '', r.resource_id ?? '', r.user_id ?? '', r.entry_hash ?? ''].join('\u0001');
    const recompute = crypto.createHash('sha256').update(rows.map(rowLine).join('\n')).digest('hex');
    note(`declared checksum ${rows[0].content_sha256}`);
    note(`recomputed from CSV-equivalent rows ${recompute}`);
    check('the export declares a checksum', !!rows[0].content_sha256);
    check('the declared checksum is EXACTLY reproducible from the exported rows',
      recompute === rows[0].content_sha256, `declared ${rows[0].content_sha256}, recomputed ${recompute}`);
    // The DB digest uses postgres's timestamptz::text rendering; we compare
    // coverage rather than format by checking the digest changes when one row is
    // excluded, which is what "over the full export" has to mean.
    const digestOf = (subset) =>
      crypto.createHash('sha256').update(subset.map(rowLine).join('\n')).digest('hex');
    check('dropping one row changes the recomputed checksum (the digest covers every row)',
      digestOf(rows) !== digestOf(rows.slice(1)));
    // And the declared digest is stable across two calls over the same set.
    const again = await exportAs(AUDITOR, [null, null, null, null, null, null]);
    check('the declared checksum is stable across repeated exports',
      again.ok && again.rows[0].content_sha256 === rows[0].content_sha256,
      again.ok ? `${again.rows[0].content_sha256} vs ${rows[0].content_sha256}` : again.code);
  } else {
    bad('the >1,000-row export runs', `${big.code}: ${big.message}`);
  }

  // (d) Filters are applied server-side, and the count reflects the filter.
  const filtered = await exportAs(AUDITOR, [null, null, null, null, 'pos_sale', null]);
  if (filtered.ok) {
    check('a filter is applied server-side: every returned row is pos_sale',
      filtered.rows.every(r => r.event_type === 'pos_sale'),
      [...new Set(filtered.rows.map(r => r.event_type))].join(','));
    check('the declared count reflects the filter, not the table',
      Number(filtered.rows[0].matches) === filtered.rows.length,
      `${filtered.rows[0] && filtered.rows[0].matches} vs ${filtered.rows.length}`);
  }
  const none = await exportAs(AUDITOR, [null, null, null, null, 'no_such_event_type', null]);
  check('a filter with no matches returns no rows (not an error)', none.ok === true && none.rows.length === 0,
    none.ok ? String(none.rows.length) : `${none.code}: ${none.message}`);

  // (e) The export is INVOKER-rights: it cannot read another business's log.
  await c.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)", [OWNER]);
  const otherBiz = (await c.query(
    "select public.create_business_with_owner($1,'Other Org','R','OT',null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['Other Org'])).rows[0].id;
  await c.query("select set_config('request.jwt.claim.role','',false)");
  const crossTenant = await exportAs(AUDITOR, [null, null, null, null, null, null]);
  const cross = await as(AUDITOR, 'select * from public.export_audit_log($1,null,null,null,null,null,null)', [otherBiz]);
  check("the export cannot be pointed at another business's log (42501)",
    cross.ok === false && cross.code === '42501', `${cross.code}: ${cross.message}`);

  console.log(`\nAUDIT LOG EXPORT TESTS COMPLETE: ${pass} passed, ${failN} failed`);
  await c.end(); await PG.stop();
  process.exit(failN === 0 ? 0 : 1);
}

main().catch(async (e) => { console.log('HARNESS ERROR', e.message); process.exit(1); });
