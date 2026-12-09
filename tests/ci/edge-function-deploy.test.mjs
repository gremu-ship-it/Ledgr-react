// Execute the actual workflow shell blocks with a fake CLI: no Docker,
// Supabase credentials, dependencies, or network required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const workflow = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');

for (const environment of ['staging', 'production']) {
  const block = workflow.match(new RegExp(
    `      - name: Deploy Edge Functions \\(${environment}\\)\\n        id: edge\\n        run: \\|\\n((?:          [^\\n]*\\n)+)`,
  ));
  assert.ok(block, `Missing ${environment} Edge Function step`);
  const script = block[1].replace(/^          /gm, '');

  for (const failure of [false, true]) {
    test(`${environment}: API bundling ${failure ? 'fails closed' : 'deploys every function with auth flags intact'}`, () => {
      const cwd = mkdtempSync(join(tmpdir(), 'edge-deploy-'));
      try {
        mkdirSync(join(cwd, 'bin'));
        for (const fn of ['accept-invite-link', 'api', 'webhook-dispatcher', '_shared']) {
          mkdirSync(join(cwd, 'supabase/functions', fn), { recursive: true });
        }
        writeFileSync(join(cwd, 'bin/supabase'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CALLS"
if [[ "$4" != --use-api ]]; then exit 99; fi
# argv is: functions deploy <fn> --use-api ... — $3 is the function name.
if [[ "$3" == accept-invite-link && "$FAIL" == yes ]]; then
  echo "Bundling error: failed to fetch https://esm.sh/@supabase/supabase-js@2"
  exit 42
fi
exit 0
`, { mode: 0o755 });
        const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
          cwd,
          encoding: 'utf8',
          env: { ...process.env, PATH: `${join(cwd, 'bin')}:${process.env.PATH}`, SUPABASE_PROJECT_REF: 'test-project', CALLS: join(cwd, 'calls'), FAIL: failure ? 'yes' : 'no' },
        });
        const calls = readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n');
        // A failing function no longer abandons the rest: every function is
        // attempted, so one CDN blip cannot leave the others on an old build.
        const expected = ['accept-invite-link', 'api', 'webhook-dispatcher']
          .map(fn => `functions deploy ${fn} --use-api --no-verify-jwt --project-ref test-project`);
        assert.deepEqual(calls, expected);
        if (failure) {
          // It still fails the run — at the end, naming the function.
          assert.notEqual(result.status, 0, 'A failed function must still fail the step');
          assert.match(result.stdout, /::error title=Edge Function accept-invite-link failed to deploy::/);
          assert.match(result.stdout, /Edge Function deployment failed for: accept-invite-link/);
          assert.doesNotMatch(result.stdout, /All Edge Functions deployed\./);
        } else {
          assert.equal(result.status, 0, result.stderr);
          assert.match(result.stdout, /All Edge Functions deployed\./);
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
}
