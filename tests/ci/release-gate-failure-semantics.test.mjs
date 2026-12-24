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

test('exit 2 does not pass unconditionally', () => {
  const step = releaseStep();
  const branch = step.slice(step.indexOf('elif [ $rc -eq 2 ]'));
  assert.ok(branch.length > 0, 'the exit-2 branch is missing');
  // The branch may reach exit 0 only after the allowlist has vetted it.
  const allowlistAt = branch.indexOf('verify-release-blocked-allowlist');
  const firstExit0 = branch.indexOf('exit 0');
  assert.notEqual(allowlistAt, -1,
    'exit 2 must run the reviewed allowlist before succeeding');
  assert.notEqual(firstExit0, -1, 'the exit-2 branch must still be able to succeed');
  assert.ok(allowlistAt < firstExit0,
    'the allowlist must be consulted before the branch reaches exit 0');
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

test('evidence upload does not mask a failure that skipped the producer', () => {
  const producerStart = ci.indexOf('- name: Run isolated release evidence');
  assert.notEqual(producerStart, -1, 'release-evidence producer is missing');
  const uploadStart = ci.indexOf('- name: Retain sanitized evidence, including failures', producerStart);
  assert.notEqual(uploadStart, -1, 'per-PR evidence upload is missing');
  const jobEnd = ci.indexOf('\n  expected-failure-contracts:', uploadStart);
  assert.notEqual(jobEnd, -1, 'release-evidence job boundary is missing');

  const producer = ci.slice(producerStart, uploadStart);
  assert.match(producer, /^\s+id: release_evidence$/m,
    'the producer needs an id so the upload can inspect its outcome');

  const upload = ci.slice(uploadStart, jobEnd);
  // A skipped producer has conclusion=skipped, so it does not satisfy any of
  // these executed-outcome checks. A real producer run still uploads, and a
  // missing file remains a hard error rather than being silently ignored.
  for (const outcome of ['success', 'failure', 'cancelled']) {
    assert.match(upload, new RegExp(`steps\\.release_evidence\\.conclusion == '${outcome}'`),
      `the upload must still run after the producer ${outcome}`);
  }
  assert.doesNotMatch(upload, /steps\.release_evidence\.conclusion == 'skipped'/,
    'a skipped producer must not trigger the upload');
  assert.match(upload, /if-no-files-found: error/,
    'missing evidence after a real producer run must remain a hard failure');
});
