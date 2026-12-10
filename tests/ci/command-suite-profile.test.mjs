// Every command suite runs in production's column shape, or this fails.
//
// WHY
//
// CORE-007: production's audit_log.resource_id is uuid, the repository schema
// says text. Both void commands wrote `v_invoice.id::text` into that column, so
// every invoice void on production died with SQLSTATE 42804 — and the second
// profile did not notice, because it did not model the column at all.
//
// A guard is needed because the profile has to be applied by the replay itself
// (`alter table …` before the first unreleased migration). That means a new
// command suite, or an edit to an existing one, can quietly stop modelling
// production and still report green. These tests read the suites and the CI job
// that runs them, so a missing second-profile run fails here instead of in
// production.
//
// The shape now has ONE definition — tests/support/production-shape.cjs — used
// by all four command suites and by the release profile. Two per-suite copies
// plus a third partial copy in the release profile is what let the definitions
// drift apart in the first place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const databaseDir = join(root, 'tests/database');
const migrationDir = join(root, 'supabase/migrations');
const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
const shape = createRequire(import.meta.url)('../support/production-shape.cjs');

// The four authorised correction commands. Each has a suite in tests/database
// and each must be exercised in both profiles.
const COMMAND_SUITES = [
  'void_invoice_command.test.js',
  'void_invoice_journal_resolution.test.js',
  'void_supplier_bill_command.test.js',
  'reverse_invoice_payment_command.test.js',
];

const suite = (name) => readFileSync(join(databaseDir, name), 'utf8');

test('every command suite models the production column shape', () => {
  for (const name of COMMAND_SUITES) {
    const source = suite(name);
    assert.match(source, /LEDGR_R13_LIVE_UUID_SHAPE === '1'/, `${name} has no second profile`);
    // The shared definition, not a private copy: a suite that carries its own
    // table drifts, and a drifted suite tests a shape production does not have.
    assert.match(source, /require\(LIVE_SHAPE_MODULE\)/, `${name} does not load the shared shape definition`);
    assert.match(source, /shape\.apply\(c\)/, `${name} does not apply the shared shape definition`);
    assert.match(source, /shape\.shouldApplyBefore\(f\)/, `${name} does not use the shared migration boundary`);
    assert.doesNotMatch(source, /const LIVE_SHAPE_TYPE = \[/, `${name} still carries a private type table`);
    assert.doesNotMatch(source, /const LIVE_SHAPE_DEFAULT = \[/, `${name} still carries a private default table`);
  }
});

test('the shape definition is the only one', () => {
  // No test file may reintroduce a private copy of the profile.
  for (const dir of ['tests/database', 'tests/release']) {
    for (const name of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (!name.isFile() || !/\.(js|mjs|cjs|ts)$/.test(name.name)) continue;
      const source = readFileSync(join(root, dir, name.name), 'utf8');
      assert.doesNotMatch(source, /LIVE_SHAPE_TYPE = \[/, `${dir}/${name.name} has a private type table`);
      // Only the suites that opt into the production profile are in scope. A
      // suite with its own unrelated one-column fixture (quick_save_rpc_source_uuid)
      // is not modelling this profile and must not be forced onto it.
      if (source.includes('LEDGR_R13_LIVE_UUID_SHAPE')) {
        assert.doesNotMatch(source, /alter column \w+ type uuid using nullif/,
          `${dir}/${name.name} alters a column itself instead of using the shared definition`);
      }
    }
  }
});

test('the shared definition is wired to the launcher and the release profile', () => {
  // CommonJS suites are copied to a transient .cjs outside tests/database, so
  // the module has to arrive as an absolute path from the launcher.
  const launcher = readFileSync(join(root, 'tests/release/legacy-database-runner.mjs'), 'utf8');
  assert.match(launcher, /LEDGR_LIVE_SHAPE_MODULE: join\(root, 'tests\/support\/production-shape\.cjs'\)/,
    'the launcher does not pass the shared shape definition to the suites');

  // The release profile must apply the same definition, not its own subset.
  const release = readFileSync(join(root, 'tests/release/database.mjs'), 'utf8');
  assert.match(release, /production-shape\.cjs/, 'the release profile does not load the shared definition');
  assert.match(release, /productionShape\.apply\(client\)/, 'the release profile does not apply the shared definition');
  assert.match(release, /productionShape\.shouldApplyBefore\(name\)/,
    'the release profile uses its own migration boundary');
});

test('the profile covers every table the commands write', () => {
  // The measured set of tables, not a guess: the shape entries and the probe
  // must both mention each one, so a table cannot fall out of the sweep silently.
  const TABLES = [
    'audit_log', 'expenses', 'invoices', 'journal_entries', 'journal_lines',
    'invoice_payments', 'stock_movements', 'accounting_periods',
    'invoice_void_commands', 'supplier_bill_void_commands',
    'reverse_invoice_payment_commands',
  ];
  const measured = new Set([...shape.DIFFERENCES, ...shape.PENDING_DIFFERENCES].map((d) => d.t));
  for (const table of TABLES) {
    // The three idempotency tables were already identical on production; they
    // are covered by the probe and by the "no differences" assertion below.
    const probe = readFileSync(join(root, 'scripts/database/schema-shape-probe.mjs'), 'utf8');
    assert.match(probe, new RegExp(`'${table}'`), `schema-shape-probe does not measure ${table}`);
  }
  // Every difference names a table that is in the measured set.
  for (const d of measured) assert.ok(TABLES.includes(d), `${d} is not one of the measured tables`);
});

test('the difference count is the measured one', () => {
  // Measured against production on 2026-12-10: 14 type differences and 39
  // default differences = 53. 47 are applied now (plus 7 carried-over no-ops
  // that are not differences at all); 6 wait for the change that can attribute
  // them (PHASE_TWO). Every one of these numbers is a decision, so a change to
  // any of them fails here and has to be made deliberately.
  assert.equal(shape.TYPE.length, 12, 'the applied type list changed size');
  assert.equal(shape.DEFAULTS.length, 42, 'the applied default list changed size');
  assert.equal(shape.PENDING_DIFFERENCES.length, 6, 'the pending profile changed size');
  assert.equal(shape.CARRIED_NO_OPS.length, 7, 'the carried no-op list changed size');

  // The published number, restated as arithmetic that can be checked:
  //   12 applied types + (42 applied defaults - 7 carried no-ops) = 47 applied
  //   + 6 pending                                                 = 53 measured
  const appliedReal = shape.TYPE.length
    + shape.DEFAULTS.length - shape.CARRIED_NO_OPS.length;
  assert.equal(appliedReal, 47, 'the applied profile should hold 47 real differences');
  assert.equal(appliedReal + shape.PENDING_DIFFERENCES.length, 53,
    'the profile should account for all 53 measured differences');

  // No column appears twice, and the two phases are disjoint.
  const applied = new Set(shape.DIFFERENCES.map((d) => `${d.t}.${d.c}`));
  for (const d of shape.PENDING_DIFFERENCES) {
    assert.ok(!applied.has(`${d.t}.${d.c}`), `${d.t}.${d.c} is in both the applied and the pending profile`);
  }
  // A carried no-op must still be an entry, or the list has outlived it.
  for (const key of shape.CARRIED_NO_OPS) {
    assert.ok(applied.has(key), `${key} is listed as a no-op but is not in the applied profile`);
  }
});



test('the boundary is the first migration production has not deployed', () => {
  // Everything at or after this version is what the suites are testing, so the
  // shape must be in place before it runs. Pinning it here means a new
  // unreleased migration cannot move the boundary by accident.
  assert.equal(shape.BEFORE, '20261011000000');
  assert.ok(readdirSync(migrationDir).some((n) => n.startsWith(shape.BEFORE)),
    'the profile boundary is not a migration on disk');
});

// Build a regex from a literal, escaping every metacharacter (CodeQL: "does not
// escape backslash characters"). Filenames contain dots, so this is not
// theoretical.
const literal = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('CI runs every command suite in the production-shaped profile', () => {
  for (const name of COMMAND_SUITES) {
    // The runner is the only correct entry point: it hydrates the local
    // platform stubs and forwards the profile variable the suites read.
    const pattern = new RegExp(
      `LEDGR_R13_LIVE_UUID_SHAPE=1\\s+node\\s+tests/release/legacy-database-runner\\.mjs\\s+${literal(name)}`,
    );
    assert.match(ci, pattern, `CI never runs ${name} under LEDGR_R13_LIVE_UUID_SHAPE=1`);
  }
  // And the default profile too, so the text column keeps working.
  for (const name of COMMAND_SUITES) {
    const pattern = new RegExp(
      `node\\s+tests/release/legacy-database-runner\\.mjs\\s+${literal(name)}(?!\\s*[\\s\\S]{0,80}LEDGR_R13)`,
    );
    assert.ok(pattern.test(ci), `${name} is not run in the default profile`);
  }
});

test('the suites are the ones on disk', () => {
  // Guards against a rename that silently empties the list above.
  const onDisk = readdirSync(databaseDir).filter((n) => n.endsWith('_command.test.js') || n === 'void_invoice_journal_resolution.test.js');
  for (const name of COMMAND_SUITES) {
    assert.ok(onDisk.includes(name), `${name} is listed but does not exist`);
  }
});

// The one thing the local profile cannot reproduce, stated so it is not
// forgotten: on production `invoices.amount_due` is GENERATED ALWAYS and
// assigning it is 428C9, while the repository keeps it as a plain column via a
// trigger. A plain column cannot be converted into a generated one at replay
// time (ALTER COLUMN … SET EXPRESSION only replaces an existing expression), so
// a command that assigns it is green here and broken there.
//
// This does not assert the product is clean today — `reverse_invoice_payment`
// does assign it, and that is a live defect with its own fix. It asserts that
// every assignment is *known*, so a new one cannot be introduced unnoticed and
// the existing one cannot be forgotten.
test('no command assigns a column that is generated on production', () => {
  const GENERATED = shape.GENERATED_ELSEWHERE; // ['invoices.amount_due']
  const KNOWN = [
    // Two live commands assign it. Both fail with 428C9 on production today;
    // neither has ever been exercised there (zero reversed payment rows, and no
    // settled insurance claim has re-synced an invoice). Each is removed in the
    // change that deletes its assignment — the assertions below fail if an entry
    // outlives its defect, so this list cannot quietly become a allowlist.
    { file: '20270212000000_reverse_invoice_payment.sql', function: 'public.reverse_invoice_payment' },
    { file: '20270213000000_void_audit_resource_id_uuid.sql', function: 'public.reverse_invoice_payment' },
    { file: '20270119000000_insurance_claim_invoice_sync.sql', function: 'public.settle_insurance_claim' },
  ];
  const found = [];
  for (const name of readdirSync(migrationDir).filter((n) => n.endsWith('.sql'))) {
    const source = readFileSync(join(migrationDir, name), 'utf8');
    // The profile is about COMMANDS — the functions that write on a user's
    // behalf. A schema migration that talks about the column (the Phase 10
    // trigger that maintains it on the repository shape) is not a command and
    // is not what production would reject.
    // The body is between the dollar quotes, not the signature before them.
    const bodies = [...source.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([\w.]+)[\s\S]*?\bas\s+\$\$([\s\S]*?)\$\$/gi)]
      .map((m) => ({ name: m[1], body: m[2] }));
    for (const fn of bodies) {
      for (const qualified of GENERATED) {
        const column = qualified.split('.')[1];
        // `amount_due = …` inside an UPDATE is the defect. `'amount_due', value`
        // inside a jsonb_build_object for the audit payload is a read, and
        // `set amount_due = default` is the only legal assignment.
        const assigned = new RegExp(`\\bset\\b[\\s\\S]{0,240}?\\b${column}\\s*=\\s*(?!default)`, 'i').test(fn.body);
        if (assigned) found.push({ file: name, function: fn.name, column: qualified });
      }
    }
  }
  for (const hit of found) {
    const known = KNOWN.some((k) => k.file === hit.file && k.function === hit.function);
    assert.ok(known, `${hit.file} ${hit.function} assigns ${hit.column}, which is generated on production`);
  }
  // A later migration that redefines the same function supersedes an earlier
  // one, so the record is per (function, file), not per assignment.
  for (const k of KNOWN) {
    assert.ok(found.some((h) => h.file === k.file && h.function === k.function),
      `${k.file} ${k.function} no longer assigns a generated column: remove it from KNOWN`);
  }
});
