#!/usr/bin/env node
// Read-only schema sweep helper (CORE-007 follow-up).
//
// Builds a throwaway database by replaying supabase/migrations verbatim, using
// the same embedded-postgres harness the release profile uses, and prints the
// shape of the columns the three void commands write. The output is compared
// against a read-only production query; nothing here touches production.
//
// Usage: node scripts/database/schema-shape-probe.mjs > /tmp/repo-shape.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';

const require = createRequire(import.meta.url);
const EmbeddedPostgres = require('embedded-postgres').default;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const TABLES = [
  'invoices', 'expenses', 'journal_entries', 'journal_lines', 'stock_movements',
  'invoice_payments', 'audit_log', 'invoice_void_commands',
  'supplier_bill_void_commands', 'reverse_invoice_payment_commands', 'accounting_periods',
];

const port = await new Promise((resolve, reject) => {
  const s = createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const dir = await mkdtemp(path.join(tmpdir(), 'ledgr-shape-'));
const pg = new EmbeddedPostgres({
  databaseDir: path.join(dir, 'data'), port, user: 'postgres',
  password: 'probe', authMethod: 'scram-sha-256', persistent: false,
  postgresFlags: ['-h', '127.0.0.1', '-k', dir, '-c', 'statement_timeout=60000'],
  onLog() {}, onError() {},
});

const { Client } = require('pg');
let client;
try {
  await pg.initialise();
  await pg.start();
  client = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'probe', database: 'postgres' });
  await client.connect();
  // The same platform bootstrap the release profile uses, so the replay has
  // auth.uid(), storage.*, extensions.pgcrypto and the three app roles.
  await client.query(fs.readFileSync(path.join(root, 'tests/release/bootstrap.sql'), 'utf8'));
  // Same platform search_path the legacy suites replay under.
  await client.query("set search_path = \"$user\", public, extensions");
  // Extensions excluded exactly as tests/release/database.mjs does.
  const dirs = fs.readdirSync(path.join(root, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const f of dirs) {
    const sql = fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8')
      .replace(/create extension if not exists (pg_cron|pg_net)\s*;/gi, '-- probe stub: excluded');
    try { await client.query(sql); }
    catch (e) { console.error(`REPLAY FAIL ${f}: ${String(e.message).split('\n')[0]}`); process.exit(1); }
  }
  const rows = await client.query(`
    select table_name, column_name, data_type, udt_name, is_nullable, column_default
      from information_schema.columns
     where table_schema = 'public' and table_name = any($1)
     order by table_name, ordinal_position`, [TABLES]);
  const cons = await client.query(`
    select c.conrelid::regclass::text as table_name, c.conname, pg_get_constraintdef(c.oid) as def
      from pg_constraint c
     where c.contype = 'c' and c.conrelid::regclass::text = any($1)
     order by 1, 2`, [TABLES]);
  console.log(JSON.stringify({ columns: rows.rows, checks: cons.rows }, null, 2));
} finally {
  if (client) await client.end().catch(() => {});
  await pg.stop().catch(() => {});
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
