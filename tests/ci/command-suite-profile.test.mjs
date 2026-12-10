// Every command suite runs in production's column shape, or this fails.
//
// WHY
//
// CORE-007: production's audit_log.resource_id is uuid, the repository schema
// says text. Both void commands wrote `v_invoice.id::text` into that column, so
// every invoice void on production died with SQLSTATE 42804 — and the second
// profile did not notice, because it did not model the column at all.
//
// A guard is needed because the profile is assembled by each suite itself
// (`alter table … set default …` before the first unreleased migration). That
// means a new command suite, or an edit to an existing one, can quietly stop
// modelling production and still report green. These tests read the suites and
// the CI job that runs them, so a missing second-profile run fails here instead
// of in production.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const databaseDir = join(root, 'tests/database');
const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');

// The three authorised correction commands. Each has a suite in tests/database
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
    assert.match(source, /LIVE_SHAPE_TYPE/, `${name} does not apply the production types`);
    assert.match(source, /LIVE_SHAPE_DEFAULT/, `${name} does not apply the production defaults`);
    // The specific column that took production down must be modelled by name.
    assert.match(source, /\['audit_log', 'resource_id'/, `${name} does not model audit_log.resource_id`);
  }
});

test('the production-shaped profile matches across suites, not per suite', () => {
  // A per-suite copy drifts. Extract the two constant arrays from each suite and
  // require them to be byte-identical, so the profile has exactly one definition.
  const extract = (source, name) => {
    const start = source.indexOf(`const ${name} = [`);
    assert.notEqual(start, -1, `${name} missing`);
    const end = source.indexOf('\n];', start);
    assert.notEqual(end, -1, `${name} unterminated`);
    return source.slice(start, end + 3).replace(/\s+/g, ' ');
  };
  for (const name of ['LIVE_SHAPE_TYPE', 'LIVE_SHAPE_DEFAULT']) {
    const reference = extract(suite(COMMAND_SUITES[0]), name);
    for (const other of COMMAND_SUITES.slice(1)) {
      assert.equal(extract(suite(other), name), reference,
        `${other} models a different ${name} than ${COMMAND_SUITES[0]}`);
    }
  }
});

// Build a regex from a literal, escaping every metacharacter (CodeQL: "does
// not escape backslash characters"). Filenames contain dots, so this is not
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
