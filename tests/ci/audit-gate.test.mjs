import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/*
 * The audit gate must fail CI on a real advisory and pass on a clean tree.
 *
 * Two failure modes are worth guarding, because both look fine in review:
 *
 *   1. The step captures `npm audit` output but drops its exit code, so a
 *      high-severity advisory produces a green build. This test runs the actual
 *      step body extracted from ci.yml against synthetic audit JSON and asserts
 *      the exit code.
 *
 *   2. `npm audit` fails to run (bad lockfile, registry down) and writes no
 *      JSON. A gate that reads a missing file as "no vulnerabilities" reports a
 *      clean tree that was never measured. This test asserts that missing
 *      output fails too.
 *
 * The body is executed with the real script and a substituted `npm audit`, so
 * the assertions cover the shell wiring as well as the reporter.
 */

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ci = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
const work = resolve(root, '.cache/audit-gate-probe');

/** The `run: |` body of the audit-production step, with its exact indentation. */
function gateBody() {
  const marker = '- name: Fail on any high or critical advisory in shipped dependencies';
  const at = ci.indexOf(marker);
  assert.notEqual(at, -1, 'audit-production step is missing from ci.yml');
  const runAt = ci.indexOf('run: |', at);
  assert.notEqual(runAt, -1, 'audit-production step has no `run: |` block');
  const start = runAt + 'run: |'.length;
  const rest = ci.slice(start);
  // The block ends at the first line indented no deeper than the job's steps.
  const lines = rest.split('\n');
  const indent = (lines[1].match(/^\s*/) ?? [''])[0].length;
  const body = [];
  for (const line of lines.slice(1)) {
    if (line.trim() === '') { body.push(''); continue; }
    const lead = (line.match(/^\s*/) ?? [''])[0].length;
    if (lead < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n').trim();
}

const advisory = (severity) => JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {
    'some-package': {
      name: 'some-package', severity, range: '1.0.0 - 1.0.1', isDirect: true,
      via: [{ source: 1, name: 'some-package', dependency: 'some-package',
        title: 'Synthetic advisory', url: 'https://example.invalid/adv', severity }],
      fixAvailable: { name: 'some-package', version: '1.0.2', isSemVerMajor: false },
    },
  },
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 1 } },
});

const clean = JSON.stringify({
  auditReportVersion: 2, vulnerabilities: {},
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
});

/** Run the extracted step body with a stubbed `npm`, returning the exit code. */
function runGate({ auditJson, auditExit }) {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(resolve(work, 'bin'), { recursive: true });
  // A stub `npm` that writes the fixture and exits with the fixture's code,
  // standing in for the registry round-trip the real step performs.
  if (auditJson !== null) writeFileSync(resolve(work, 'audit.json'), auditJson);
  writeFileSync(resolve(work, 'bin/npm'), `#!/bin/sh\ncat >/dev/null 2>&1 || true\nexit ${auditExit}\n`, { mode: 0o755 });

  // The step writes audit-production.json itself, so substitute the `npm audit`
  // invocation the same way the stub does: emit the fixture (or nothing) and
  // exit with the fixture's code. Substituting the invocation rather than
  // seeding the file keeps `rc=$?` and `exit $rc` in the executed body, which is
  // the wiring this test exists to prove.
  const body = gateBody()
    .replaceAll('node scripts/ci/audit-report.mjs', `node ${resolve(root, 'scripts/ci/audit-report.mjs')}`);
  const invocation = 'npm audit --omit=dev --audit-level=high --json > audit-production.json';
  assert.ok(body.includes(invocation), 'the gate line changed shape; update this substitution');
  const replacement = auditJson === null
    ? `: > audit-production.json; false`
    : `cp ${resolve(work, 'audit.json')} audit-production.json; ${auditExit === 0 ? 'true' : 'false'}`;
  const script = body.replace(invocation, replacement);

  try {
    execFileSync('sh', ['-c', script], {
      cwd: root, stdio: 'pipe',
      env: { ...process.env, PATH: `${resolve(work, 'bin')}:${process.env.PATH}` },
    });
    return 0;
  } catch (e) {
    return e.status ?? 1;
  }
}

test('the audit-production step exists as a failing gate', () => {
  assert.match(ci, /name: Production dependency advisories \(high\+\)/);
  assert.match(ci, /npm audit --omit=dev --audit-level=high/);
  assert.match(ci, /--gate/);
});

test('clean shipped dependencies pass the gate', () => {
  // npm exited 0 because the tree is clean.
  assert.equal(runGate({ auditJson: clean, auditExit: 0 }), 0);
});

test('a high advisory fails the gate', () => {
  assert.equal(runGate({ auditJson: advisory('high'), auditExit: 1 }), 1);
});

test('a critical advisory fails the gate', () => {
  assert.equal(runGate({ auditJson: advisory('critical'), auditExit: 1 }), 1);
});

test('an audit that produced no output fails rather than reporting clean', () => {
  assert.equal(runGate({ auditJson: null, auditExit: 1 }), 1);
});

test('the weekly report never fails the build', () => {
  const at = ci.indexOf('- name: Report every advisory, never fail');
  assert.notEqual(at, -1, 'the weekly report step is missing');
  const block = ci.slice(at, at + 900);
  assert.match(block, /\|\| true/, 'the report must tolerate a failing npm audit');
  assert.doesNotMatch(block, /--gate/, 'the report must not gate');
});
