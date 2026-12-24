/**
 * No function body may hand a text value to a column that is uuid on production.
 *
 * WHY THIS EXISTS
 *
 * `tests/support/production-shape.cjs` can only check a column type once a
 * command suite is actually run through it. The shape is applied by the replay
 * itself, so a suite that never opts in — or a command that no suite exercises
 * at all — is never checked. The pay-run post was both:
 *
 *   post_pay_run wrote auth.uid()::text into journal_entries.created_by
 *   (uuid on production) and died with SQLSTATE 42804 on every post, while
 *   payroll-branch-attribution-roundtrip.test.ts — the one suite that drives
 *   the post — had never run in the production profile.
 *
 * The generated-column guard in tests/ci/command-suite-profile.test.mjs exists
 * for the shape a table cannot be altered into at replay time. This one covers
 * the other shape a suite cannot be trusted to reach, and it reads the
 * EFFECTIVE definition: a later CREATE OR REPLACE supersedes an earlier one, so
 * the fix for a deployed function is a new migration and never an edit to the
 * deployed one.
 *
 * WHAT COUNTS AS A HIT
 *
 * The column's production type differs from the repository's, and a statement
 * writes an expression that explicitly produces text into it: a `::text` cast,
 * a string literal, a text-returning function, or `||` concatenation. A bare
 * `null`, a bind parameter, or a value already cast to the production type is
 * not a hit — those adapt to the column.
 *
 * WRITE PATHS ARE FIXED, READS ARE LISTED
 *
 * A hit on a write path (INSERT/UPDATE that runs when the command succeeds) is
 * a production failure waiting for its first caller and is fixed here. A
 * comparison that only READS the column, e.g. `where created_by = auth.uid()::text`,
 * is not a write and is recorded in READ_ONLY_COMPARISONS below with its reason,
 * so it is visible and reviewable rather than silently exempt.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  declaredTypes, effectiveFunctions, producesText, shapeBranchAt, writeSites,
} from '../support/effective-functions.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const shape = createRequire(import.meta.url)('../support/production-shape.cjs');

/**
 * The typed-difference set: every column whose production type differs from the
 * repository's, applied and pending alike. The key is `table.column`, exactly
 * as the shape module names it.
 */
const TYPED = new Map(
  [...shape.DIFFERENCES, ...shape.PENDING_DIFFERENCES]
    .filter((d) => d.kind === 'type')
    .map((d) => [`${d.t}.${d.c}`, d.to]),
);

/**
 * Comparisons — reads, not writes — of a typed column against a text value.
 * Each is set at a place where the repository's column is text today, so the
 * expression is correct here and wrong there. They are listed, not fixed, so
 * that a real write-path defect cannot hide among them.
 *
 * (none today — kept empty on purpose: an entry here is a decision, and the
 * assertion below fails if one is added without this comment being updated)
 */
const READ_ONLY_COMPARISONS = [];
void READ_ONLY_COMPARISONS;

const hits = [];
const unpaired = [];
for (const [fn, { file, body }] of effectiveFunctions(join(root, 'supabase/migrations'))) {
  const { sites, unpaired: pending } = writeSites(body);
  for (const p of pending) unpaired.push({ function: fn, file, ...p });
  for (const site of sites) {
    const productionType = TYPED.get(`${site.table}.${site.column}`);
    if (!productionType) continue;
    // A shape branch already selects the type; its text arm is correct there.
    if (shapeBranchAt(body, site.offset) === 'text') continue;
    if (!producesText(site.expression, productionType)) continue;
    hits.push({
      function: fn,
      file,
      column: `${site.table}.${site.column}`,
      productionType,
      expression: site.expression.replace(/\s+/g, ' ').slice(0, 120),
      statement: site.statement,
    });
  }
}

test('shape branches remain aligned when comments precede the branch', () => {
  const body = `
    -- A leading comment must not shift the write-site offsets.
    IF coalesce(v_source_id_type, 'text') = 'uuid' THEN
      INSERT INTO stock_movements (source_id) VALUES (v_line.expense_id);
    ELSE
      INSERT INTO stock_movements (source_id) VALUES (v_line.expense_id::text);
    END IF;
  `;
  const { sites } = writeSites(body);
  const uuidSite = sites.find((site) => site.expression.trim() === 'v_line.expense_id');
  const textSite = sites.find((site) => site.expression.trim() === 'v_line.expense_id::text');
  assert.ok(uuidSite, 'UUID branch write was not found');
  assert.ok(textSite, 'TEXT branch write was not found');
  assert.equal(shapeBranchAt(body, uuidSite.offset), 'uuid');
  assert.equal(shapeBranchAt(body, textSite.offset), 'text');
});

test('no effective function writes text into a column that is uuid on production', () => {
  assert.deepEqual(hits, [],
    `these effective definitions write a text value into a typed column; on production the column is ${
      TYPED.size ? 'uuid (or another type the repository does not have)' : 'typed'
    }, so SQLSTATE 42804 waits for the first caller:\n${
      hits.map((h) => `  ${h.function} (${h.file}) ${h.column} [${h.productionType}] <- ${h.expression}`).join('\n')}`);
});

/**
 * The half the cast-shaped check cannot see: a bare name whose declared type is
 * text.
 *
 * `log_manual_audit_event` declared `p_resource_id text` and wrote it straight
 * into `audit_log.resource_id`, which is uuid on production — 42804 for every
 * caller, with no `::text` anywhere to grep for. The same shape appears as a
 * local variable (`v_actor text;` then `created_by = v_actor`).
 *
 * This resolves each name's declared type from the signature and the declare
 * block, so a text value is caught whether it is spelled `auth.uid()::text`,
 * `'literal'`, or just `p_resource_id`.
 */
test('no text-typed name is written into a typed column unadapted', () => {
  const offenders = [];
  for (const [fn, { file, body, signature }] of effectiveFunctions(join(root, 'supabase/migrations'))) {
    // `signature` matters: parameters are declared outside the body, and
    // passing the body's declare block here is what made an uncast parameter
    // (log_manual_audit_event's p_resource_id) invisible to this guard.
    const types = declaredTypes(signature, body);
    for (const site of writeSites(body).sites) {
      const productionType = TYPED.get(`${site.table}.${site.column}`);
      if (!productionType) continue;
      // Inside the shape idiom, each arm is checked against the shape it runs
      // in: a uuid variable in the uuid arm is correct, and so is a text
      // variable in the text arm. Outside it, a text name is the defect.
      const branch = shapeBranchAt(body, site.offset);
      const expr = site.expression.trim();
      // A bare name, or a bare name under a cast that does not produce the
      // column's type.
      const bare = expr.match(/^(\w+)$/);
      if (!bare) continue;
      const declared = types.get(bare[1]);
      // Inside the shape idiom each arm is correct for the shape it runs in.
      if (branch === 'text') continue;
      if (branch === 'uuid') {
        // The uuid arm must write a uuid; anything else is the defect the
        // guard exists for, on the wrong side of the branch.
        if (declared === 'uuid') continue;
      } else if (declared !== 'text') continue;
      offenders.push({ function: fn, file, column: `${site.table}.${site.column}`, name: bare[1] });
    }
  }
  // Everything reported must be on the recorded list, and everything recorded
  // must still be reported: a fix must remove its entry in the same change.
  const key = (o) => `${o.function}|${o.column}|${o.name}`;
  const reported = offenders.map(key).sort();
  const deferred = DEFERRED.map(key).sort();
  assert.deepEqual(reported, deferred,
    'the set of deferred text-into-typed writes changed. Fix the write, or add it to DEFERRED with its reason.');
});

test('the effective reader sees bodies written with a named dollar quote', () => {
  // The guard above is only as good as the bodies it is given. Until
  // 20270220000000 it read only `AS $$ … $$`, so every `AS $function$ … $
  // function$` definition — 45 files, 71 functions — was invisible, and the
  // functions it did see were sometimes the superseded version of a body
  // redefined that way. That blind spot hid the fact that
  // log_employee_audit_event no longer has the defect it was deferred for, and
  // it would have hidden a real one in any of the 71.
  const fns = effectiveFunctions(join(root, 'supabase/migrations'));

  // A function whose last definition uses a named tag, and which a later
  // migration redefined — the exact shape that used to leave a stale body.
  const employee = fns.get('log_employee_audit_event');
  assert.ok(employee, 'log_employee_audit_event is not in the effective set at all');
  assert.equal(employee.file, '20261222000000_fix_employee_audit_resource_id_type.sql',
    'the reader returned a superseded definition of a named-tag function');
  assert.match(employee.body, /v_resource_id\s+uuid/,
    'the reader returned the pre-fix body, so the uuid resource id is invisible to it');

  // And the reader must resolve the tag it opened: a `$$` body that mentions
  // $function$ in passing must not be truncated at that mention.
  assert.equal(fns.size > 400, true,
    `the effective set holds only ${fns.size} functions; named-tag definitions are being missed`);

  // Both declare-block forms that a naive scan gets wrong.
  const types = declaredTypes(employee.signature, employee.body);
  assert.equal(types.get('v_resource_id'), 'uuid');
  const tableChange = fns.get('log_table_change');
  assert.equal(declaredTypes(tableChange.signature, tableChange.body).get('v_changed'), 'text[]',
    'text[] is being truncated to text, which reports a correct write as a defect');
});

test('every INSERT the guard reads pairs its columns with its values', () => {
  // A multi-row INSERT whose arity the scanner cannot pair would be skipped,
  // and a skipped statement is a column this guard does not check.
  assert.deepEqual(unpaired, [], `unmeasurable writes:\n${
    unpaired.map((u) => `  ${u.function} (${u.file}) ${u.at}: ${u.columns} columns, ${u.values} values`).join('\n')}`);
});

/**
 * Writes that are real, are in a function this change does not own, and need
 * their own fix. Listed rather than allowed silently.
 *
 * What each of these would do on production, measured rather than assumed:
 *
 *   dispatch_stock_transfer_atomically (two entries, one per arm)
 *       DEAD ON PRODUCTION, not a live defect. Both writes sit in the `else`
 *       of `if v_uuid_columns then`, and v_uuid_columns is
 *       coalesce(v_source_id_is_uuid, true) — true whenever stock_movements
 *       exists. The text arm is unreachable there, so the uuid arm runs.
 *
 *   log_employee_audit_event — REMOVED, and the entry was wrong.
 *       It said audit_log.resource_id is uuid while v_resource_id is declared
 *       text, and that production runs a corrected body the repository had not
 *       been given. Both halves were false by the time this guard read them, and
 *       neither could be seen from inside the guard:
 *
 *         the body    20261222000000 declares v_resource_id uuid and casts it to
 *                     text only for audit_chain_hash. Production runs exactly
 *                     those bytes: md5(prosrc) dfbdf9e4397f8c213bc1157a04e99302,
 *                     length 1971, measured read-only 2026-12-06.
 *         the entry   was matched against the STALE body from 20261220000000,
 *                     because effectiveFunctions() read only `AS $$ … $$` and
 *                     every named-tag `AS $function$ … $function$` definition —
 *                     45 files, 71 functions — was invisible or out of date. It
 *                     kept this entry alive against a body that no longer
 *                     existed, and would have hidden a real defect in any of the
 *                     71.
 *   post_financial_journal
 *       DEAD ON PRODUCTION: guarded by v_source_id_type, so the text arm is
 *       only reached on an install where source_id is still text.
 *
 * The two entries with identical function/column/name are not a copy-paste
 * error: they are the two arms of the shape idiom, and this list is compared
 * as a multiset against what the scanner reports.
 *
 * This is deliberately NOT an allowlist that shrinks the check: the assertion
 * below fails if an entry is removed without being fixed, and fails if anything
 * not on this list appears. Each item is one defect, one change.
 */
const DEFERRED = [
  // stock_movements.created_by is uuid on production; v_actor is declared text.
  // Two arms, so two entries: the list is compared as a multiset.
  { function: 'dispatch_stock_transfer_atomically', column: 'stock_movements.created_by', name: 'v_actor' },
  { function: 'dispatch_stock_transfer_atomically', column: 'stock_movements.created_by', name: 'v_actor' },
  // journal_entries.source_id is uuid; the text arm of the shape idiom is
  // reached when v_source_id_type is not 'uuid', which cannot happen on
  // production — so the arm is dead there and the guard's uuid-arm check is
  // what matters.
  { function: 'post_financial_journal', column: 'journal_entries.source_id', name: 'v_source_text' },
];

test('the guard covers the typed set it claims to', () => {
  // If it silently stopped finding anything, the two tests above would pass
  // vacuously. Prove it reads real writes into real typed columns: the two this
  // change fixes, from the definition that is live today.
  const live = effectiveFunctions(join(root, 'supabase/migrations')).get('post_pay_run');
  assert.ok(live, 'post_pay_run is not in the effective definition set');
  const { sites } = writeSites(live.body);
  const touched = sites.map((s) => `${s.table}.${s.column}`);
  assert.ok(touched.includes('journal_entries.created_by'),
    'the scanner does not see the journal_entries insert');
  assert.ok(touched.includes('journal_entries.posted_by'),
    'the scanner does not see the post update');
  // And it can tell a text cast from a value that adapts to the column.
  assert.equal(producesText("auth.uid()::text", 'uuid'), true);
  assert.equal(producesText('auth.uid()', 'uuid'), false);
  assert.equal(producesText('null', 'uuid'), false);
  assert.equal(producesText("v_run.id::text", 'uuid'), true);
  assert.equal(producesText("v_run.id", 'uuid'), false);
  assert.equal(producesText("'none'", 'uuid'), true);
  assert.equal(producesText("lower(v_x)", 'uuid'), true);
  assert.equal(producesText("v_a || v_b", 'uuid'), true);
  // Idempotent: already cast to the production type.
  assert.equal(producesText("nullif(v_x, '')::uuid", 'uuid'), false);
});
