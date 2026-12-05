import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const deploy = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');

test('PR/main release evidence keeps the documented BLOCKED compatibility signal', () => {
  const releaseEvidence = ci.match(/  release-evidence:\n([\s\S]*?)\n  expected-failure-contracts:/)?.[1] ?? '';
  assert.match(releaseEvidence, /npm run test:release/);
  assert.match(releaseEvidence, /if \[ \$rc -eq 1 \]; then[\s\S]*?exit 1/);
  assert.match(releaseEvidence, /find \.cache\/r13 -path '\*\/evidence\.json'/);
  assert.match(releaseEvidence, /::error title=Release evidence \$\{outcome\.id\}::\$\{actual\}/);
  assert.match(releaseEvidence, /outcome\.status !== 'FAIL'/);
  assert.match(releaseEvidence, /elif \[ \$rc -eq 2 \]; then[\s\S]*?BLOCKED remaining[\s\S]*?exit 0/);
});

test('scheduled nightly validates the committed BLOCKED allowlist instead of failing the known reviewed set', () => {
  const nightly = ci.match(/  healthcare-nightly:\n([\s\S]*)$/)?.[1] ?? '';
  const allowlistGate = nightly.match(/      - name: Verify scheduled release-evidence blocked allowlist\n([\s\S]*?)\n      - name: Retain sanitized evidence/)?.[1] ?? '';
  assert.match(allowlistGate, /if: github\.event_name == 'schedule'/);
  assert.match(allowlistGate, /npm run test:release/);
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

test('automatic deployment requires successful internal CI for a push to main, while production dispatch stays manual', () => {
  assert.match(deploy, /workflow_run:\n    workflows: \["CI"\]\n    types: \[completed\]\n    branches: \[main\]/);
  assert.doesNotMatch(deploy, /\n  pull_request:/);

  const staging = deploy.match(/  deploy-staging:\n([\s\S]*?)\n  # ====/)?.[1] ?? '';
  assert.match(staging, /github\.event\.workflow_run\.event == 'push'/);
  assert.match(staging, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(staging, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(staging, /github\.event\.workflow_run\.repository\.full_name == github\.repository/);
  assert.match(staging, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(staging, /workflow_dispatch' && inputs\.environment == 'staging'/);

  const production = deploy.match(/  deploy-production:\n([\s\S]*)$/)?.[1] ?? '';
  assert.match(production, /if: github\.event_name == 'workflow_dispatch' && inputs\.environment == 'production'/);
  assert.doesNotMatch(production, /workflow_run|startsWith\(github\.event\.workflow_run\.head_branch/);
});

test('workflow-run staging deployment checks out and verifies the exact SHA CI tested without changing manual production SHA handling', () => {
  assert.match(deploy, /DEPLOY_SHA: \$\{\{ github\.event_name == 'workflow_run' && github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}/);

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
