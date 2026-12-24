import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nightlyBlockedAllowlist } from '../release/nightly-blocked-allowlist.mjs';

/*
 * Behavioural proof that the release-evidence step's exit-2 branch actually
 * works, not just that it reads correctly.
 *
 * A previous version of this change looked right and failed in CI with exit 2
 * because a `<<'NODE'` heredoc terminator was indented one level deeper than
 * the opener. Shell syntax errors are invisible to a text assertion, so this
 * test extracts the step body from ci.yml, rewrites the two variables it needs
 * (the test command and the exit code), and runs it against synthetic evidence.
 *
 * Four cases, each asserting the exit code:
 *   A. rc=2, evidence present, every BLOCKED id allowlisted  -> 1 (hold remains)
 *   B. rc=2, evidence present, HARNESS.EXECUTION BLOCKED     -> 1
 *   C. rc=2, evidence present, unallowlisted BLOCKED id      -> 1
 *   D. rc=2, no evidence at all                              -> 1
 */

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ci = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
const work = resolve(root, '.cache/r13/gate-probe');

/** The `run: |` body of the isolated release-evidence step, exact indentation. */
function stepBody() {
  const start = ci.indexOf('- name: Run isolated release evidence');
  assert.notEqual(start, -1, 'release-evidence step missing from ci.yml');
  const end = ci.indexOf('- name: Run per-PR healthcare gate', start);
  const block = ci.slice(start, end === -1 ? undefined : end);
  const lines = block.split('\n');
  const i = lines.findIndex((line) => line.includes('run: |'));
  // GitHub strips the step's 10-space indent; keep everything after it so the
  // heredoc terminators land at the column the script sees in CI.
  return lines.slice(i + 1).map((line) => (line.startsWith(' '.repeat(10)) ? line.slice(10) : line));
}

/** Write an evidence file the step will find, and return the run directory. */
function evidence(name, outcomes) {
  const dir = resolve(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'evidence.json'), JSON.stringify({ outcomes }));
  return dir;
}

function run({ rc, findPath }) {
  const body = stepBody()
    .join('\n')
    .replace('scripts/ci/run-r13-isolated.sh node tests/release/run.mjs', 'true')
    .replace(/^rc=\$\?$/m, `rc=${rc}`)
    // Point the evidence lookup at the probe directory instead of the newest
    // real run, so the test does not depend on a prior test:release.
    .replace(/(\/\/.*\n)+/g, '')
    .split('\n')
    .map((line) => (line.includes("find .cache/r13 -path '*/evidence.json'")
      ? line.replace(/find \.cache\/r13[^)]*/, `find ${findPath} -name evidence.json`)
      : line))
    .join('\n');

  const script = resolve(work, 'step.sh');
  writeFileSync(script, body);
  // bash -n first: a syntax error would otherwise surface as an unhelpful 2.
  execFileSync('bash', ['-n', script], { stdio: 'pipe' });
  try {
    execFileSync('bash', [script], { cwd: root, stdio: 'pipe' });
    return 0;
  } catch (error) {
    return error.status ?? 1;
  }
}

// The whole reviewed set. A partial one fails for the opposite reason: the
// allowlist treats an allowlisted id that did not report as stale, so a subset
// would make case A fail on staleness rather than on the property under test.
const ALLOWLISTED = nightlyBlockedAllowlist.map((id) => ({ id, status: 'BLOCKED' }));
const PASSING = [{ id: 'HARNESS.CLEANUP', status: 'PASS' }];

test('rc=2 with allowlisted BLOCKED evidence remains a failing release hold', () => {
  rmSync(work, { recursive: true, force: true });
  const dir = evidence('a', [...ALLOWLISTED, ...PASSING]);
  assert.equal(run({ rc: 2, findPath: dir }), 1);
});

test('rc=2 with a HARNESS.EXECUTION BLOCKED outcome exits 1', () => {
  rmSync(work, { recursive: true, force: true });
  const dir = evidence('b', [
    ...ALLOWLISTED,
    { id: 'HARNESS.EXECUTION', status: 'BLOCKED', actual: 'suite failed to load' },
  ]);
  assert.equal(run({ rc: 2, findPath: dir }), 1);
});

test('rc=2 with an unallowlisted BLOCKED outcome exits 1', () => {
  rmSync(work, { recursive: true, force: true });
  const dir = evidence('c', [...ALLOWLISTED, { id: 'LEGACY.PORT.NEW-THING', status: 'BLOCKED' }]);
  assert.equal(run({ rc: 2, findPath: dir }), 1);
});

test('rc=2 with no evidence at all exits 1', () => {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  assert.equal(run({ rc: 2, findPath: resolve(work, 'nothing-here') }), 1);
});

test('the step body is valid shell', () => {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const script = resolve(work, 'syntax-only.sh');
  writeFileSync(script, stepBody().join('\n'));
  execFileSync('bash', ['-n', script], { stdio: 'pipe' });
});
