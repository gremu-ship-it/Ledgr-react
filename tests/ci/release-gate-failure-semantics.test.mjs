import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * The release-evidence gate's failure semantics, asserted as text.
 *
 * WHY
 *
 * For a day this pipeline reported green while nothing ran. A suite that fails
 * to IMPORT becomes HARNESS.EXECUTION BLOCKED, run.mjs exits 2, and ci.yml said
 * `elif [ $rc -eq 2 ]; then ... exit 0`. The allowlist check that would have
 * caught it -- an unallowlisted BLOCKED id -- ran only on the nightly schedule.
 *
 * These assertions pin the four properties that closed that hole, so a later
 * edit cannot quietly reopen it:
 *
 *   1. exit 2 is not an unconditional success;
 *   2. harness-level BLOCKED outcomes (HARNESS.*) fail on any trigger;
 *   3. the reviewed allowlist is consulted on the non-scheduled path too;
 *   4. a BLOCKED run with no evidence file fails.
 */

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ci = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');

/** The "Run isolated release evidence" step body, isolated from the rest. */
function releaseStep() {
  const start = ci.indexOf('- name: Run isolated release evidence');
  assert.notEqual(start, -1, 'release-evidence step is missing from ci.yml');
  const end = ci.indexOf('- name: Run per-PR healthcare gate', start);
  return ci.slice(start, end === -1 ? undefined : end);
}

test('exit 2 remains failed after allowlist validation', () => {
  const step = releaseStep();
  const branch = step.slice(step.indexOf('elif [ $rc -eq 2 ]'));
  assert.ok(branch.length > 0, 'the exit-2 branch is missing');
  const allowlistAt = branch.indexOf('verify-release-blocked-allowlist');
  const blockedErrorAt = branch.indexOf('BLOCKED outcomes remain (exit 2)');
  const finalExit1 = branch.indexOf('exit 1', blockedErrorAt);
  assert.notEqual(allowlistAt, -1, 'exit 2 must validate the reviewed blocker inventory');
  assert.notEqual(blockedErrorAt, -1, 'allowlisted blockers must still be reported as unresolved');
  assert.ok(allowlistAt < blockedErrorAt, 'validate the inventory before failing the release gate');
  assert.notEqual(finalExit1, -1, 'exit 2 must fail after validation');
  assert.doesNotMatch(branch, /exit 0/, 'a BLOCKED result must never become a passing CI step');
});

test('a BLOCKED run without evidence fails', () => {
  const step = releaseStep();
  const branch = step.slice(step.indexOf('elif [ $rc -eq 2 ]'));
  assert.match(branch, /evidence\.json/, 'the exit-2 branch must look for evidence');
  assert.match(branch, /-z "\$evidence"/, 'the exit-2 branch must test for a missing evidence file');
  assert.match(branch, /without producing sanitized evidence\.json/,
    'a BLOCKED run with no evidence must be reported');
});

test('harness-level BLOCKED outcomes fail on every trigger', () => {
  const step = releaseStep();
  const branch = step.slice(step.indexOf('elif [ $rc -eq 2 ]'));
  assert.match(branch, /HARNESS/, 'harness outcomes must be inspected explicitly');
  assert.match(branch, /process\.exit\(1\)/, 'a harness outcome must be able to fail the step');
});

test('the allowlist is consulted outside the schedule-only step', () => {
  const step = releaseStep();
  assert.match(step, /verify-release-blocked-allowlist/,
    'the release step must consult the allowlist on pull_request and push');
  // And the scheduled step still enforces it independently.
  assert.match(ci, /Verify scheduled release-evidence blocked allowlist[\s\S]{0,4000}verify-release-blocked-allowlist/,
    'the scheduled allowlist check must remain');
});

test('FAIL still fails, with or without evidence', () => {
  const step = releaseStep();
  const failBranch = step.slice(step.indexOf('if [ $rc -eq 1 ]'), step.indexOf('elif [ $rc -eq 2 ]'));
  assert.match(failBranch, /exit 1/, 'exit 1 must fail the step');
  assert.match(failBranch, /no sanitized evidence\.json was produced/,
    'a FAIL with no evidence must be reported explicitly');
});

test('CI runs for a pull request whose base is not main', () => {
  // A stacked PR (base = another PR's branch) produced no workflow run at all:
  // `pull_request: branches: ["main"]` filters on the BASE branch, so the PR
  // reported ready having executed nothing, with no annotation to say so.
  // The trigger must not carry a branch filter.
  const head = ci.slice(ci.indexOf('\non:'), ci.indexOf('\njobs:'));
  const pullRequest = head.slice(head.indexOf('pull_request:'), head.indexOf('  push:'));
  assert.doesNotMatch(
    pullRequest,
    /branches:/,
    'a branch filter on pull_request silently skips every PR based on a non-main branch',
  );
});

test('pushes to main still run CI', () => {
  const head = ci.slice(ci.indexOf('\non:'), ci.indexOf('\njobs:'));
  const push = head.slice(head.indexOf('  push:'));
  assert.match(push, /branches:\s*\[\s*["']main["']\s*\]/,
    'push to main must still be gated');
});
