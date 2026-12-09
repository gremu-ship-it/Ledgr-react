// The release manifest's verdict, executed rather than inspected.
//
// WHY
//
// On 2026-12-09 staging applied 20270212000000, the Edge Function step failed
// on a remote-import fetch, and the frontend step - gated on `steps.edge` - was
// skipped. The manifest then declared a MIXED-VERSION state and the run failed
// with "the live frontend was not confirmed at that commit". The database was
// fine; the frontend was one release behind because a CDN blip blocked it.
//
// A function deploy is forward-only and re-runnable from any commit; the skew
// that actually matters is a migration the running client cannot satisfy. These
// tests run scripts/ci/release-manifest.mjs for real and pin which combinations
// are a mixed-version state and which are merely a failed stage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = join(root, 'scripts/ci/release-manifest.mjs');

/** Run the manifest script and return its parsed output plus its exit code. */
function run(stages) {
  const cwd = mkdtempSync(join(tmpdir(), 'release-manifest-'));
  try {
    const result = spawnSync(process.execPath, [script], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        ENV_LABEL: 'staging',
        GITHUB_SHA: 'c0ffee',
        MIGRATION_TARGET: '20270212000000',
        MIGRATION_REMOTE_HEAD: '20270212000000',
        OUT_MIGRATE: stages.migrate,
        OUT_VERIFY: stages.verify,
        OUT_EDGE: stages.edge,
        OUT_FRONTEND: stages.frontend,
        OUT_FRONTEND_VERIFY: stages.frontendVerify,
        OUT_CRON: stages.cron ?? 'success',
        GITHUB_STEP_SUMMARY: '',
      },
    });
    const manifest = JSON.parse(
      readFileSync(join(cwd, 'artifacts/release/release-manifest.json'), 'utf8'),
    );
    return { manifest, status: result.status, stdout: result.stdout };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const released = {
  migrate: 'success', verify: 'success', edge: 'success',
  frontend: 'success', frontendVerify: 'success',
};

test('a fully successful deploy is RELEASED and exits 0', () => {
  const { manifest, status } = run(released);
  assert.equal(manifest.verdict, 'RELEASED');
  assert.equal(manifest.mixedVersion, false);
  assert.equal(status, 0);
});

test('a failed Edge Function deploy alone is not a mixed-version state', () => {
  // The 2026-12-09 shape once the frontend gate stops naming `edge`: the
  // database moved and the frontend shipped, and one function is a build stale.
  const { manifest } = run({ ...released, edge: 'failure' });
  assert.equal(manifest.mixedVersion, false);
  assert.equal(manifest.verdict, 'RELEASED');
  // Still recorded, and still a failed stage, so the run is not green.
  assert.equal(manifest.stages.edgeFunctions, 'failure');
  assert.deepEqual(manifest.failedStages, ['edgeFunctions']);
});

test('a skipped frontend after a migration IS a mixed-version state', () => {
  const { manifest, status } = run({
    ...released, edge: 'failure', frontend: 'skipped', frontendVerify: 'skipped',
  });
  assert.equal(manifest.mixedVersion, true);
  assert.match(manifest.verdict, /MIXED-VERSION/);
  assert.equal(status, 1, 'a mixed-version state must fail the run');
});

test('a frontend that deployed but failed its version check is a mixed-version state', () => {
  const { manifest, status } = run({ ...released, frontendVerify: 'failure' });
  assert.equal(manifest.mixedVersion, true);
  assert.equal(status, 1);
});

test('a failed migration is not reported as a mixed version', () => {
  // The backend did not move, so there is no skew to report; the run fails
  // because the deploy failed, not because the frontend is behind.
  const { manifest } = run({
    ...released, migrate: 'failure', frontend: 'skipped', frontendVerify: 'skipped',
  });
  assert.equal(manifest.mixedVersion, false);
  assert.equal(manifest.verdict, 'FAILED');
});

test('the deployment workflow never gates the frontend on the Edge Function step', () => {
  const deploy = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8');
  const gates = [...deploy.matchAll(
    /- name: Deploy frontend to Vercel \((\w+)\)\n        id: frontend\n(?:        #[^\n]*\n)*        if: >-\n((?:          [^\n]*\n)+)/g,
  )];
  assert.equal(gates.length, 2, 'expected a staging and a production frontend step');
  for (const [, environment, body] of gates) {
    assert.doesNotMatch(body, /steps\.edge/, `${environment} frontend gate names the Edge Function step`);
    assert.match(body, /steps\.migrate\.outcome == 'success'/);
    assert.match(body, /steps\.verify_migration\.outcome == 'success'/);
  }
});
