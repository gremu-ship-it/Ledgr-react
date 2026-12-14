// Q3: time and payload for the largest production business, at its real size.
// Loads the production row count into the harness, then measures the export the
// way the client performs it (head + keyset pages) against the statement timeout.
const EP = require('embedded-postgres').default;
const { Client } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = 54391;
const MIG_DIR = path.resolve(process.cwd(), 'supabase/migrations');
const N = Number(process.env.PROBE_ROWS || 20240);

(async () => {
  const dataDir = '/tmp/pgprobescale/data';
  fs.rmSync(dataDir, { recursive: true, force: true });
  const PG = new EP({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: PORT, persistent: true });
  await PG.initialise(); await PG.start();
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

  const shape = require(path.resolve('tests/support/production-shape.cjs'));
  const liveShape = shape.useProductionShape();
  let applied = false;
  const files = fs.readdirSync(MIG_DIR).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (liveShape && !applied && shape.shouldApplyBefore(f)) { applied = true; await shape.apply(c); }
    await c.query(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  }
  console.log('replay OK:', files.length, 'migrations');

  // business + owner
  await c.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3) on conflict(id) do nothing',
    ['99000000-0000-0000-0000-000000000001', 'probe@probe.test', JSON.stringify({ full_name: 'Probe Owner' })]);
  await c.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing',
    ['99000000-0000-0000-0000-000000000001', 'Probe Owner']);
  await c.query("select set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000001',false), set_config('request.jwt.claim.role','service_role',false)");
  const setup = await c.query(
    "select public.create_business_with_owner($1,'Probe Org','R','PO',null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    ['Probe Org']);
  const biz = setup.rows[0].id;
  await c.query("select set_config('request.jwt.claim.role','',false)");

  // Load N rows the size of real audit entries: notes ~ real, refs, hashes.
  let t = Date.now();
  await c.query(`
    insert into public.audit_log (business_id, user_id, user_email, event_type, resource_type,
                                  resource_id, resource_ref, notes, entry_hash, prev_hash, occurred_at)
    select $1,
           '99000000-0000-0000-0000-000000000001',
           'owner@probe.test',
           (array['pos_sale','journal_entry_reversed','period_locked','invoice_voided','stock_adjusted'])[1 + (i % 5)],
           (array['invoices','pos_sales','journal_entries','stock_movements'])[1 + (i % 4)],
           gen_random_uuid(),
           'REF-' || lpad(i::text, 7, '0'),
           'Automated probe entry ' || i || ': sale of 3 items, tender MWR 12,500.00, shift SH-' || lpad((i%400)::text,4,'0')
             || ', branch Blantyre, terminal POS-0' || (i % 6) || ', reference and reconciliation notes for row ' || i,
           encode(extensions.digest('row-' || i, 'sha256'), 'hex'),
           encode(extensions.digest('row-' || (i-1), 'sha256'), 'hex'),
           now() - (i || ' seconds')::interval
      from generate_series(1, $2) i`, [biz, N]);
  console.log(`seeded ${N} rows in ${Date.now()-t} ms`);

  await c.query(`select set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000001',false)`);
  await c.query('set local role authenticated').catch(()=>{});
  await c.query('begin');
  await c.query('set local role authenticated');
  await c.query('select 1'); // ensure role set
  await c.query('rollback');

  const asAuth = async (sql, params) => {
    await c.query('begin');
    await c.query("select set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000001',true), set_config('request.jwt.claim.role','authenticated',true)");
    await c.query('set local role authenticated');
    const r = await c.query(sql, params);
    await c.query('rollback');
    return r;
  };

  // Statement timeout is what production runs under; Supabase default is 8s for
  // authenticated. Measure against that ceiling.
  const TIMEOUT_MS = 8000;

  t = Date.now();
  const head = await asAuth('select * from public.export_audit_log_head($1,null,null,null,null,null,null)', [biz]);
  const headMs = Date.now() - t;
  const h = head.rows[0];
  console.log(`HEAD: ${headMs} ms | matches=${h.matches} first=${h.first_id} last=${h.last_id} sha=${h.content_sha256.slice(0,16)}…`);

  const PAGE = 500;
  let after = null; let total = 0; let bytes = 0; let pages = 0; let maxPageMs = 0;
  const rows = [];
  const tAll = Date.now();
  for (;;) {
    const tp = Date.now();
    const pg = await asAuth('select * from public.export_audit_log_page($1,null,null,null,null,null,null,$2,$3,$4)',
      [biz, after, Number(h.last_id), PAGE]);
    const ms = Date.now() - tp;
    maxPageMs = Math.max(maxPageMs, ms);
    pages++;
    if (pg.rows.length === 0) break;
    for (const r of pg.rows) {
      rows.push(r);
      bytes += Buffer.byteLength([String(r.id), r.occurred_at_utc ?? '', r.event_type ?? '', r.resource_type ?? '',
        r.resource_id ?? '', r.user_id ?? '', r.entry_hash ?? ''].join('\u0001') + '\n', 'utf8');
    }
    if (pg.rows.length < PAGE) break;
    after = Number(pg.rows[pg.rows.length - 1].id);
  }
  const totalMs = Date.now() - tAll;

  const rowLine = (r) => [String(r.id), r.occurred_at_utc ?? '', r.event_type ?? '', r.resource_type ?? '',
    r.resource_id ?? '', r.user_id ?? '', r.entry_hash ?? ''].join('\u0001');
  const digest = crypto.createHash('sha256').update(rows.map(rowLine).join('\n')).digest('hex');

  console.log(`PAGES: ${pages} pages of ${PAGE}, total ${totalMs} ms, slowest page ${maxPageMs} ms`);
  console.log(`ROWS:  received ${rows.length} / declared ${h.matches}  -> ${rows.length === Number(h.matches) ? 'MATCH' : 'MISMATCH'}`);
  console.log(`DIGEST: recomputed ${digest.slice(0,16)}… / declared ${String(h.content_sha256).slice(0,16)}… -> ${digest === h.content_sha256 ? 'MATCH' : 'MISMATCH'}`);
  console.log(`CHECKSUM PAYLOAD: ${(bytes/1024).toFixed(1)} KiB of hashed rows`);
  console.log(`STATEMENT TIMEOUT ${TIMEOUT_MS} ms: head ${headMs < TIMEOUT_MS ? 'OK' : 'OVER'}, slowest page ${maxPageMs < TIMEOUT_MS ? 'OK' : 'OVER'}`);
  // CSV the user would actually receive
  const csvRows = rows.map(r => [r.id, r.occurred_at_utc, r.event_type, r.resource_type, r.resource_id ?? '', r.user_id ?? '', r.entry_hash ?? '']
    .map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
  const csv = csvRows.join('\n');
  console.log(`CSV PAYLOAD (checksum columns only): ${(Buffer.byteLength(csv)/1024).toFixed(1)} KiB`);

  await c.end(); await PG.stop();
  process.exit(0);
})().catch(async (e) => { console.log('PROBE ERROR', e.message); process.exit(1); });
