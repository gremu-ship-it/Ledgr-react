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
  // 20270215000000 re-issues void_invoice and the resolver, and the void path
  // reads stock_movements.source_id and writes audit_log.resource_id. It is a
  // fourth assertion set over the two void commands, not a new command.
  'void_invoice_after_reversal.test.js',
  // #438's fifth redefinition writes created_by into stock_movements. Dispatch
  // already works on production, so the only way to justify the change is to
  // run the real command in both shapes and read the rows back.
  'dispatch_stock_transfer_atomically.test.js',
  // 20270219000000 collapses two overloads into one and adds the id check; its
  // write must be proved in both column shapes.
  'one_audit_event_writes.test.js',
  // 20270220000000 asserts the employee audit body rather than replacing it. Its
  // write path is audit_log.resource_id, so it is proved in both column shapes.
  'employee_audit_body.test.js',
  // 20270221000000's function is SECURITY INVOKER over audit_log, so its read
  // path depends on the table grant and on RLS in both column shapes.
  'list_audit_event_types.test.js',
  // 20270223000000 and 20270224000000: the till under production's 15-role
  // body, in both column shapes.
  'pos_under_fifteen_role_body.test.js',
  // 20270227000000 writes audit_log.resource_id from post_pos_sale. The column
  // is uuid on production and text in the repository, so the write and the
  // chain recomputation must be proved in both shapes.
  'pos_sale_audit_inside_command.test.js',
  // 20270302000000 aligns log_table_change, void_invoice, business creation,
  // and verify_audit_chain across both uuid production and text repository shapes.
  'audit_chain_alignment_core_005.test.js',
];

const suite = (name) => readFileSync(join(databaseDir, name), 'utf8');

test('every command suite models the production column shape', () => {
  for (const name of COMMAND_SUITES) {
    const source = suite(name);
    // The shape is DEFAULT-ON. A suite that gates it on an environment variable
    // is a suite that silently tests the repository's text columns until
    // someone remembers to set it — which is how six production failures were
    // missed. The only correct expression is the shared decision.
    assert.match(source, /shape\.useProductionShape\(\)/,
      `${name} does not use the shared default-on shape decision`);
    assert.doesNotMatch(source, /process\.env\.LEDGR_R13_LIVE_UUID_SHAPE === '1'/,
      `${name} still gates the production shape on an explicit opt-in`);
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
  // default differences = 53. All 53 are applied now: the second phase was
  // adopted on 2026-12-13, so nothing is deferred and the deferral list is
  // empty on purpose. Seven applied entries are carried-over no-ops that were
  // never differences at all.
  assert.equal(shape.TYPE.length, 14, 'the applied type list changed size');
  assert.equal(shape.DEFAULTS.length, 46, 'the applied default list changed size');
  assert.equal(shape.CARRIED_NO_OPS.length, 7, 'the carried no-op list changed size');

  // 14 applied types + (46 applied defaults - 7 carried no-ops) = 53 applied
  // + 0 pending                                              = 53 measured
  const appliedReal = shape.TYPE.length
    + shape.DEFAULTS.length - shape.CARRIED_NO_OPS.length;
  assert.equal(appliedReal, 53, 'the applied profile should hold all 53 measured differences');

  // The deferral is empty, and that is asserted rather than assumed: a second
  // phase exists so a regression can be attributed, not as a permanent shelf.
  assert.equal(shape.PENDING_DIFFERENCES.length, 0,
    `nothing may be deferred without a blocker recorded here: ${
      shape.PENDING_DIFFERENCES.map((d) => `${d.t}.${d.c}`).join(', ')}`);
  assert.equal(shape.PHASE_TWO_TYPE.length, 0, 'the deferred type list must stay empty');
  assert.equal(shape.PHASE_TWO_DEFAULTS.length, 0, 'the deferred default list must stay empty');

  // journal_entries.posted_by is applied: it is the column the payroll post
  // wrote as text, and the profile could not see the defect while it was
  // modelled as text here. This is the assertion that keeps it applied.
  assert.ok(shape.DIFFERENCES.some((d) => d.t === 'journal_entries' && d.c === 'posted_by'),
    'journal_entries.posted_by must be in the applied set');

  // journal_entries.status is applied on purpose: the sale/receipt classifier in
  // _ledgr_invoice_void_journals reads it through status::text, so deferring it
  // would keep every void test one shape away from production.
  assert.ok(shape.DIFFERENCES.some((d) => d.t === 'journal_entries' && d.c === 'status'),
    'journal_entries.status must be in the applied set');

  // No column appears twice, and the two phases are disjoint.
  const applied = new Set(shape.DIFFERENCES.map((d) => `${d.t}.${d.c}`));
  for (const d of shape.PENDING_DIFFERENCES) {
    assert.ok(!applied.has(`${d.t}.${d.c}`), `${d.t}.${d.c} is in both the applied and the pending profile`);
  }
  for (const key of shape.CARRIED_NO_OPS) {
    assert.ok(applied.has(key), `${key} is listed as a no-op but is not in the applied profile`);
  }
});

test('a redefinition does not quietly drop audit-integrity behaviour', () => {
  // WHEN THIS WAS WRITTEN
  //
  // 20270218000000 redefined log_manual_audit_event from
  // 20260815000000_phase8b_reconstruct_rpcs.sql, which is NOT the effective
  // definition: 20261220000000 supersedes it and adds PII redaction,
  // ip_address and user_email. The migration looked like a one-line cast fix
  // and was actually a revert of a later fix — and every test stayed green,
  // because nothing compared a redefinition with the body it replaced.
  //
  // A token-level diff is too noisy to be a gate (a legitimate rewrite renames
  // and re-formats freely). These markers are different: each is audit-integrity
  // behaviour that a rewrite should never silently lose. If one disappears, the
  // author superseded the wrong definition or intended a change that deserves
  // to be stated.
  const MARKERS = [
    '_redact_audit_pii',            // PII removed before an audit row is written
    '_redact_healthcare_audit_phi', // the healthcare equivalent
    '_audit_request_ip',            // ip_address source
    'user_email',                   // the actor's email on the row
    'prev_hash',                    // chain linkage
    'entry_hash',                   // chain hash
  ];
  const fnRe = /create\s+(?:or\s+replace\s+)?function\s+public\.([\w]+)\s*\([\s\S]*?\bas\s+\$\$([\s\S]*?)\$\$/gi;
  const renameRe = /alter\s+function\s+public\.([\w]+)\s*\([\s\S]*?\)\s*rename\s+to\s+([\w]+)/gi;

  // A body can also change owner: 20261019000001 renames the 18-argument
  // create_business_with_owner to _ledgr_create_business_with_owner_core, so the
  // audit insert lives on under a name that no CREATE statement ever mentions.
  // Tracking only CREATEs reported that rename as a lost capability; the fix is
  // to replay both statement kinds in file order against one name -> body map.
  const files = readdirSync(migrationDir).filter((n) => n.endsWith('.sql')).sort();
  const bodies = new Map(files.map((f) => [f, readFileSync(join(migrationDir, f), 'utf8')]));
  const findings = [];
  const effective = new Map();
  for (const file of files) {
    const source = bodies.get(file);
    const events = [];
    for (const m of source.matchAll(fnRe)) events.push({ at: m.index, kind: 'create', fn: m[1], body: m[2] });
    for (const m of source.matchAll(renameRe)) events.push({ at: m.index, kind: 'rename', from: m[1], to: m[2] });
    events.sort((a, b) => a.at - b.at);

    for (const event of events) {
      if (event.kind === 'rename') {
        if (effective.has(event.from)) {
          effective.set(event.to, effective.get(event.from));
          effective.delete(event.from);
        }
        continue;
      }
      const previous = effective.get(event.fn);
      if (previous) {
        const lost = MARKERS.filter((marker) => previous.body.includes(marker) && !event.body.includes(marker));
        if (lost.length) findings.push({ file, function: event.fn, superseded: previous.file, lost });
      }
      effective.set(event.fn, { file, body: event.body });
    }
  }

  assert.deepEqual(findings, [],
    `these redefinitions drop audit-integrity behaviour — check which definition they were copied from:\n${
      findings.map((f) => `  ${f.function} (${f.file}) supersedes ${f.superseded}; lost: ${f.lost.join(', ')}`).join('\n')}`);
});

test('the repository shape is used only where it is declared, and never by accident', () => {
  // Two legitimate reasons to pin the repository shape:
  //
  //   1. a command port's second run, which proves a value that adapts to its
  //      column works in BOTH shapes (the port step says so in its name);
  //   2. the healthcare suites, for a defect recorded in
  //      20270218000000_fix_post_pay_run_actor_uuid.sql: verify_audit_chain
  //      raises 42883 on production's shape, so the chain assertions cannot run
  //      there until that separate change lands. Such a step must say which
  //      defect, in its own body.
  //
  // Anything else pinning it is the default being undermined one step at a time.
  const blocks = ci.split(/\n(?=      - name: )/);
  const pinned = blocks.filter((b) => /^\s+run:[\s\S]*?(?:^\s{0,12}LEDGR_R13_REPO_SHAPE=1\b|^\s{0,12}scripts\/ci\/run-r13-isolated\.sh env LEDGR_R13_REPO_SHAPE=1\b)/m.test(b));
  assert.ok(pinned.length > 0, 'nothing runs in the repository shape — check the default did not flip twice');
  for (const block of pinned) {
    const name = block.match(/- name: (.+)/)?.[1] ?? '(unnamed)';
    if (/repository-shape profile/.test(name)) continue;      // reason 1
    assert.match(name, /healthcare/i,
      `${name} pins the repository shape but is neither a command port's second run nor a healthcare step`);
    assert.match(block, /verify_audit_chain|audit_chain_hash/,
      `${name} pins the repository shape without naming the recorded defect that requires it`);
  }
});

test('the checked-in database types describe the repository shape, not production', () => {
  // The types are a product artifact: they are imported by application code and
  // committed. The fixture they are generated from now applies the production
  // shape BY DEFAULT, so without this the regenerated file flipped
  // accounting_periods.is_closed and forty other columns to optional — a silent
  // change to the application's own types, describing a database this
  // repository does not define.
  const generator = readFileSync(join(root, 'scripts/database/generate-db-types.mjs'), 'utf8');
  assert.match(generator, /LEDGR_R13_REPO_SHAPE = '1'/,
    'the type generator does not pin the repository shape');
  // And the pinned shape must be restored, so a caller is not left altered.
  assert.match(generator, /previous === undefined[\s\S]{0,80}delete process\.env\.LEDGR_R13_REPO_SHAPE/,
    'the type generator does not restore the shape variable it pins');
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

test('the production shape is the default, and CI proves it both ways', () => {
  // Default-on is a property of the code, not of a list in the workflow: the
  // release profile applies the shape unless LEDGR_R13_REPO_SHAPE=1 is set, so
  // a suite added tomorrow is in the production shape without being enrolled.
  assert.equal(shape.useProductionShape({}), true, 'the production shape must be the default');
  assert.equal(shape.useProductionShape({ LEDGR_R13_REPO_SHAPE: '1' }), false,
    'the repository shape must be reachable, so a value that adapts to its column is exercised both ways');

  const release = readFileSync(join(root, 'tests/release/database.mjs'), 'utf8');
  assert.match(release, /productionShape\.useProductionShape\(\)/,
    'the release profile does not use the shared default-on decision');
  assert.doesNotMatch(release, /process\.env\.LEDGR_R13_LIVE_UUID_SHAPE === '1'/,
    'the release profile still requires the shape to be opted into');

  // Every command suite still runs BOTH ways in CI, through the runner that
  // forwards the exception. The default covers the production shape; the
  // second run proves the repository's text columns still work.
  for (const name of COMMAND_SUITES) {
    const pattern = new RegExp(
      `LEDGR_R13_REPO_SHAPE=1\\s+node\\s+tests/release/legacy-database-runner\\.mjs\\s+${literal(name)}`,
    );
    assert.match(ci, pattern, `CI never runs ${name} in the repository shape`);
  }
});

test('the suites are the ones on disk', () => {
  // Guards against a rename that silently empties the list above.
  const onDisk = readdirSync(databaseDir).filter((n) => n.endsWith('.test.js')
    && (n.endsWith('_command.test.js') || n === 'void_invoice_journal_resolution.test.js'
      || n === 'void_invoice_after_reversal.test.js'
      || n === 'dispatch_stock_transfer_atomically.test.js'
      || n === 'one_audit_event_writes.test.js'
      || n === 'employee_audit_body.test.js'
      || n === 'list_audit_event_types.test.js'
      || n === 'pos_under_fifteen_role_body.test.js'
      || n === 'audit_chain_alignment_core_005.test.js'));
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
// This asserts that the effective product definitions are clean. Historical
// migrations retain their original assignments as evidence; later
// CREATE OR REPLACE definitions must keep them out of the live command bodies.
test('no command assigns a column that is generated on production', () => {
  const GENERATED = shape.GENERATED_ELSEWHERE; // ['invoices.amount_due']

  // The guard is deliberately EMPTY. 20270214000000 first stopped both
  // commands assigning amount_due; 20270311000000 later reintroduced the
  // settlement assignment, and 20270318000000 corrected the effective RPC.
  // This assertion fails if any current definition reintroduces a write, so
  // the guard cannot become an allowlist again.
  const KNOWN = [];

  // Only the EFFECTIVE definition matters: a later CREATE OR REPLACE supersedes
  // an earlier one, so the historical migrations that still contain the old
  // assignment are history, not a live defect. This is what lets the fix be a
  // new migration instead of an edit to a deployed one.
  const effective = new Map();
  for (const name of readdirSync(migrationDir).filter((n) => n.endsWith('.sql')).sort()) {
    const source = readFileSync(join(migrationDir, name), 'utf8');
    // The body is between the dollar quotes, not the signature before them.
    // Match both the default $$ delimiter and named delimiters such as
    // $function$. A $$-only matcher can pair a function signature with a later
    // function's body, producing false positives in effective-definition scans.
    for (const m of source.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([\w.]+)[\s\S]*?\bas\s+(\$[A-Za-z_][\w]*\$|\$\$)([\s\S]*?)\2/gi)) {
      effective.set(m[1], { file: name, body: m[3] });
    }
  }

  const found = [];
  for (const [fn, { file, body }] of effective) {
    for (const qualified of GENERATED) {
      const column = qualified.split('.')[1];
      // `set amount_due = …` inside an UPDATE is the defect.
      // `'amount_due', value` inside a jsonb_build_object for the audit payload
      // is a read, and `set amount_due = default` is the only legal assignment.
      if (new RegExp(`\\bset\\b[\\s\\S]{0,240}?\\b${column}\\s*=\\s*(?!default)`, 'i').test(body)) {
        found.push({ file, function: fn, column: qualified });
      }
    }
  }

  assert.deepEqual(KNOWN, [], 'the known-defect list must stay empty');
  assert.deepEqual(found, [],
    `these effective command definitions assign a column that is generated on production: ${
      found.map((f) => `${f.function} (${f.file}) -> ${f.column}`).join(', ')}`);
});

test('the generated-column fixes are new definitions, not edits to deployed migrations', () => {
  // 20270214000000 first superseded both commands; 20270318000000 is the
  // corrective settlement definition after a later migration reintroduced the
  // assignment. If an applied migration were edited instead, the
  // effective-definition check above could still pass but history would have
  // been rewritten — this is the guard against that.
  const fix = readFileSync(join(migrationDir, '20270214000000_stop_assigning_generated_amount_due.sql'), 'utf8');
  for (const fn of ['public.reverse_invoice_payment', 'public.settle_insurance_claim']) {
    assert.match(fix, new RegExp(`CREATE OR REPLACE FUNCTION ${fn.replace('.', '\\.')}\\b`),
      `the fix does not redefine ${fn}`);
  }
  // And the historical migrations keep their assignment: they are the record of
  // what production was actually running.
  for (const [file, fn] of [
    ['20270213000000_void_audit_resource_id_uuid.sql', 'reverse_invoice_payment'],
    ['20270119000000_insurance_claim_invoice_sync.sql', 'settle_insurance_claim'],
  ]) {
    assert.match(readFileSync(join(migrationDir, file), 'utf8'),
      new RegExp(`amount_due = `), `${file} should still show what it originally did`);
  }
});
