import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const deploy = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');

test('PR/main release evidence keeps the documented BLOCKED compatibility signal', () => {
  const releaseEvidence = ci.match(/  release-evidence:\n([\s\S]*?)\n  expected-failure-contracts:/)?.[1] ?? '';
  assert.match(releaseEvidence, /scripts\/ci\/run-r13-isolated\.sh node tests\/release\/run\.mjs/);
  assert.match(releaseEvidence, /if \[ \$rc -eq 1 \]; then[\s\S]*?exit 1/);
  assert.match(releaseEvidence, /find \.cache\/r13 -path '\*\/evidence\.json'/);
  assert.match(releaseEvidence, /::error title=Release evidence \$\{outcome\.id\}::\$\{actual\}/);
  assert.match(releaseEvidence, /outcome\.status !== 'FAIL'/);
  assert.match(releaseEvidence, /elif \[ \$rc -eq 2 \]; then[\s\S]*?BLOCKED remaining[\s\S]*?exit 0/);
});

test('R13 full gate is fail-closed inside a verified loopback-only namespace with explicit time budgets', () => {
  const runner = readFileSync(new URL('../../tests/release/run.mjs', import.meta.url), 'utf8');
  const wrapper = readFileSync(new URL('../../scripts/ci/run-r13-isolated.sh', import.meta.url), 'utf8');
  const networkProbe = readFileSync(new URL('../../scripts/ci/verify-r13-netns.py', import.meta.url), 'utf8');
  assert.match(wrapper, /unshare --user --map-root-user --net/);
  assert.match(wrapper, /ip link set lo up/);
  assert.match(wrapper, /verify-r13-netns\.py/);
  assert.match(wrapper, /--map-user=1 --map-group=1/);
  assert.match(wrapper, /env -i/);
  assert.match(networkProbe, /IPv4\/IPv6 routes empty/);
  assert.match(networkProbe, /connect_ex\(address\)/);
  assert.match(networkProbe, /errno\.ENETUNREACH/);
  assert.match(networkProbe, /sendto\(query, endpoint\)/);
  assert.match(networkProbe, /R13 DNS negative control received a response/);
  assert.match(runner, /verify-r13-netns\.py/);
  assert.match(runner, /dnsResolutionNegativeControl: true/);
  assert.match(runner, /readlinkSync\('\/proc\/self\/ns\/net'\)/);
  assert.match(runner, /process\.env\.R13_PARENT_NETNS/);
  assert.match(runner, /parentNetworkNamespace: process\.env\.R13_PARENT_NETNS/);
  assert.match(runner, /timeout: RELEASE_TIMEOUT_MS/);
  assert.match(runner, /not_completed_due_to_timeout/);
  const releaseEvidence = ci.match(/  release-evidence:\n([\s\S]*?)\n  expected-failure-contracts:/)?.[1] ?? '';
  const nightly = ci.match(/  healthcare-nightly:\n([\s\S]*)$/)?.[1] ?? '';
  assert.match(releaseEvidence, /timeout-minutes: 45/);
  assert.match(nightly, /timeout-minutes: 60/);
});

test('release-evidence and healthcare database matrices run in the R13 namespace with owned evidence directories', () => {
  const releaseJob = ci.match(/  release-evidence:\n([\s\S]*?)\n  expected-failure-contracts:/)?.[1] ?? '';
  const legacyRunnerLines = releaseJob.split('\n').filter((line) => line.includes('node tests/release/legacy-database-runner.mjs'));
  assert.ok(legacyRunnerLines.length >= 19, `expected the controlled legacy DB profiles, found ${legacyRunnerLines.length}`);
  for (const line of legacyRunnerLines) assert.match(line, /scripts\/ci\/run-r13-isolated\.sh/);
  assert.match(releaseJob, /Run per-PR healthcare gate[\s\S]*?scripts\/ci\/run-r13-isolated\.sh env LEDGR_R13_REPO_SHAPE=1 R13_EVIDENCE_DIR=/);
  assert.match(releaseJob, /scripts\/ci\/run-r13-isolated\.sh env R13_EVIDENCE_DIR=[\s\S]*?node_modules\/vitest\/vitest\.mjs run[\s\S]*?payroll-branch-attribution-roundtrip/);
  assert.match(releaseJob, /scripts\/ci\/run-r13-isolated\.sh env R13_EVIDENCE_DIR=[\s\S]*?node_modules\/vitest\/vitest\.mjs run[\s\S]*?generated-shape\.test\.ts/);

  const nightly = ci.match(/  healthcare-nightly:\n([\s\S]*)$/)?.[1] ?? '';
  assert.match(nightly, /scripts\/ci\/run-r13-isolated\.sh env LEDGR_R13_REPO_SHAPE=1 R13_EVIDENCE_DIR=/);
  assert.match(nightly, /scripts\/ci\/run-r13-isolated\.sh env LEDGR_R13_LIVE_UUID_SHAPE=1 R13_EVIDENCE_DIR=/);
  assert.doesNotMatch(nightly, /LEDGR_TEST_ENV=local[^\n]*npx vitest run/);
});

test('scheduled nightly validates the committed BLOCKED allowlist instead of failing the known reviewed set', () => {
  const nightly = ci.match(/  healthcare-nightly:\n([\s\S]*)$/)?.[1] ?? '';
  const allowlistGate = nightly.match(/      - name: Verify scheduled release-evidence blocked allowlist\n([\s\S]*?)\n      - name: Retain sanitized evidence/)?.[1] ?? '';
  assert.match(allowlistGate, /if: github\.event_name == 'schedule'/);
  assert.match(allowlistGate, /scripts\/ci\/run-r13-isolated\.sh node tests\/release\/run\.mjs/);
  assert.match(allowlistGate, /if \[ "\$rc" -eq 1 \]; then[\s\S]*?exit 1/);
  assert.match(allowlistGate, /if \[ "\$rc" -ne 0 \] && \[ "\$rc" -ne 2 \]; then/);
  assert.match(allowlistGate, /verify-release-blocked-allowlist\.mjs "\$evidence"/);
  assert.doesNotMatch(allowlistGate, /BLOCKED release evidence remains[\s\S]*?exit 1/);
});

test('CORE-005 is owned by the expected-failure contract job rather than release BLOCKED accounting', () => {
  const job = ci.match(/  expected-failure-contracts:\n([\s\S]*?)\n  healthcare-nightly:/)?.[1] ?? '';
  assert.match(job, /name: Expected-failure contracts/);
  assert.match(job, /npm rebuild @embedded-postgres\/linux-x64/);
  assert.match(job, /node scripts\/ci\/verify-expected-failure-contracts\.mjs/);
});

test('staging deployment and migrations require explicit dispatch; merge and CI completion cannot deploy', () => {
  assert.match(deploy, /on:\n  # Deployment \(including staging migration push\) is operator-triggered only\.\n  workflow_dispatch:/);
  assert.doesNotMatch(deploy, /workflow_run:|\n  push:|\n  pull_request:|\n  schedule:/);

  const staging = deploy.match(/  deploy-staging:\n([\s\S]*?)\n  # ====/)?.[1] ?? '';
  assert.match(staging, /if: github\.event_name == 'workflow_dispatch' && inputs\.environment == 'staging'/);
  assert.doesNotMatch(staging, /workflow_run|github\.event_name == 'push'|head_branch/);

  const production = deploy.match(/  deploy-production:\n([\s\S]*)$/)?.[1] ?? '';
  assert.match(production, /if: github\.event_name == 'workflow_dispatch' && inputs\.environment == 'production'/);
  assert.doesNotMatch(production, /workflow_run|startsWith\(github\.event\.workflow_run\.head_branch/);
});

test('manual staging deployment checks out and verifies the dispatched SHA without changing production SHA handling', () => {
  assert.match(deploy, /DEPLOY_SHA: \$\{\{ github\.sha \}\}/);

  const staging = deploy.match(/  deploy-staging:\n([\s\S]*?)\n  # ====/)?.[1] ?? '';
  assert.match(staging, /ref: \$\{\{ env\.DEPLOY_SHA \}\}/);
  assert.equal((staging.match(/\$DEPLOY_SHA/g) ?? []).length, 3);
  assert.doesNotMatch(staging, /\$(?:\{)?GITHUB_SHA/);

  const production = deploy.match(/  deploy-production:\n([\s\S]*)$/)?.[1] ?? '';
  assert.doesNotMatch(production, /ref: \$\{\{ env\.DEPLOY_SHA \}\}/);
  assert.doesNotMatch(production, /\$DEPLOY_SHA/);
  assert.match(production, /VITE_APP_VERSION="\$GITHUB_SHA"/);
  assert.equal((production.match(/\$GITHUB_SHA/g) ?? []).length, 3);
});
