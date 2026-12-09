// Execute the actual workflow shell blocks with a fake CLI: no Docker,
// Supabase credentials, dependencies, or network required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const workflow = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');

const FUNCTIONS = ['accept-invite-link', 'api', 'webhook-dispatcher', '_shared'];

// The stub CLI fails in exactly the ways the real one does. `sleep` is
// shadowed by a no-op so the backoff costs the suite nothing, which is only
// safe because the assertions count attempts rather than measure time.
const STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CALLS"
if [[ "$4" != --use-api ]]; then
  echo "unexpected flags: $*"
  exit 99
fi

# Any function whose name is in $FAIL errors the way a broken import does.
if [[ "$FAIL" == yes && "$3" == accept-invite-link ]]; then
  echo "Bundling error: failed to fetch https://esm.sh/@supabase/supabase-js@2"
  exit 42
fi

flaky_502() {
  echo "unexpected deploy status 502: {\"title\":\"Error 502: Bad gateway\",\"status\":502,\"error_code\":\"origin_bad_gateway\",\"zone\":\"api.supabase.com\",\"retryable\":true\${RETRY_AFTER:+,\"retry_after\":$RETRY_AFTER}}"
  exit 1
}

# $FLAKY: functions that never come back (upstream down).
for name in $FLAKY; do
  [[ "$3" == "$name" ]] && flaky_502
done

# $FLAKY_ONCE: functions that miss once, then succeed on retry.
for name in $FLAKY_ONCE; do
  if [[ "$3" == "$name" ]]; then
    n=$(( $(cat "$COUNT.$3" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "$COUNT.$3"
    (( n == 1 )) && flaky_502
  fi
done
exit 0
`;

function stepScript(environment) {
  const header = `      - name: Deploy Edge Functions (${environment})\n        id: edge\n        run: |\n`;
  const at = workflow.indexOf(header);
  assert.notEqual(at, -1, `Missing ${environment} Edge Function step`);
  const body = workflow.slice(at + header.length).split('\n');
  const script = [];
  for (const line of body) {
    if (!line.startsWith('          ')) break; // step ends at the next key at this indent level
    script.push(line.slice(10));
  }
  return script.join('\n');
}

/**
 * Run the workflow's own edge step with a stub `supabase` on PATH.
 * @param {'staging'|'production'} environment
 * @param {{flaky?: string|string[], flakyOnce?: string|string[], fail?: boolean, budget?: string}} options
 */
function runEdgeStep(environment, { flaky = '', flakyOnce = '', fail = false, budget = '10', retryAfter = '60' } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'edge-deploy-'));
  const list = (value) => (Array.isArray(value) ? value.join(' ') : value);
  try {
    mkdirSync(join(cwd, 'bin'));
    for (const fn of FUNCTIONS) {
      mkdirSync(join(cwd, 'supabase/functions', fn), { recursive: true });
    }
    // Recorded rather than slept: the assertions check the backoff value.
    writeFileSync(join(cwd, 'bin/sleep'), '#!/usr/bin/env bash\nprintf \'%s\\n\' "$1" >> "$SLEEPS"\n', { mode: 0o755 });
    writeFileSync(join(cwd, 'bin/supabase'), STUB, { mode: 0o755 });

    const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', stepScript(environment)], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
        SUPABASE_PROJECT_REF: 'test-project',
        CALLS: join(cwd, 'calls'),
        COUNT: join(cwd, 'count'),
        FAIL: fail ? 'yes' : 'no',
        FLAKY: list(flaky),
        FLAKY_ONCE: list(flakyOnce),
        EDGE_RETRY_BUDGET: budget,
        RETRY_AFTER: retryAfter,
        SLEEPS: join(cwd, 'sleeps'),
      },
    });
    const calls = readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n');
    const waits = existsSync(join(cwd, 'sleeps'))
      ? readFileSync(join(cwd, 'sleeps'), 'utf8').trim().split('\n').map(Number)
      : [];
    return {
      result,
      calls,
      waits,
      attempts: (fn) => calls.filter((c) => c.startsWith(`functions deploy ${fn} `)).length,
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

for (const environment of ['staging', 'production']) {
  test(`${environment}: deploys every function with the auth flags intact`, () => {
    const { result, calls } = runEdgeStep(environment);
    // Every function deploys with --no-verify-jwt: deploying with the gateway
    // check rejects CORS preflight, which shows up in the browser as
    // "Failed to fetch".
    const expected = ['accept-invite-link', 'api', 'webhook-dispatcher']
      .map((fn) => `functions deploy ${fn} --use-api --no-verify-jwt --project-ref test-project`);
    assert.deepEqual(calls, expected);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /All Edge Functions deployed\./);
  });

  test(`${environment}: a failed function does not abandon the others, and is named`, () => {
    const { result, attempts } = runEdgeStep(environment, { fail: true });
    // One failure used to abandon the other 25 functions and, via the frontend
    // gate, take the whole app back a release.
    assert.equal(attempts('accept-invite-link'), 1);
    assert.equal(attempts('webhook-dispatcher'), 1);
    assert.notEqual(result.status, 0, 'A failed function must still fail the step');
    assert.match(result.stdout, /::error title=Edge Function accept-invite-link failed to deploy::/);
    assert.match(result.stdout, /Edge Function deployment failed for: accept-invite-link/);
    assert.doesNotMatch(result.stdout, /All Edge Functions deployed\./);
  });

  // ── Transient upstream failures ────────────────────────────────────────────
  //
  // 2026-12-09: a run failed 8 of 26 functions with "unexpected deploy status
  // 502 ... zone: api.supabase.com" while uploading assets. Cloudflare emitted
  // that on behalf of Supabase's own API, flagged it retryable with
  // retry_after: 60, and the identical commit had deployed every function
  // cleanly the day before. `supabase functions deploy` has no retry, so a few
  // seconds of upstream flakiness turned into a red release.

  test(`${environment}: a transient 502 is retried and the step passes`, () => {
    const { result, attempts, waits } = runEdgeStep(environment, { flakyOnce: 'api' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(attempts('api'), 2, 'one 502, then success');
    assert.equal(attempts('webhook-dispatcher'), 1, 'healthy functions are not delayed');
    assert.deepEqual(waits, [60], 'honours the upstream retry_after of 60s');
    assert.match(result.stdout, /upstream unavailable \(status 502\) — retrying in 60s \(attempt 1\/4\)/);
    assert.match(result.stdout, /All Edge Functions deployed\./);
  });

  test(`${environment}: a persistent 502 gives up at the attempt cap and fails`, () => {
    const { result, attempts } = runEdgeStep(environment, { flaky: 'api' });
    assert.notEqual(result.status, 0, 'a function that never deploys must fail the step');
    assert.equal(attempts('api'), 4, 'max_attempts is 4');
    assert.match(result.stdout, /Edge Function deployment failed for: api/);
    assert.doesNotMatch(result.stdout, /All Edge Functions deployed\./);
  });

  test(`${environment}: retries draw on one budget shared by the whole step`, () => {
    // Upstream fully down: 26 functions each backing off ~2 minutes would stall
    // the step for most of an hour. With a budget of 2 the step retries twice
    // and still attempts every remaining function once instead of sitting in
    // sleeps.
    const { result, attempts } = runEdgeStep(environment, { flaky: 'api', budget: '2' });
    assert.notEqual(result.status, 0);
    assert.equal(attempts('api'), 3, 'one attempt plus two shared retries');
    assert.equal(attempts('webhook-dispatcher'), 1, 'still attempted, not skipped');
    assert.match(result.stdout, /step retry budget spent, not retrying/);
    assert.match(result.stdout, /Edge Function deployment failed for: api$/m);
  });

  test(`${environment}: transient flakes across many functions still ship`, () => {
    // The incident shape: several functions each miss once against the same
    // blip and succeed on retry.
    const { result, attempts } = runEdgeStep(environment, { flakyOnce: ['api', 'webhook-dispatcher'] });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(attempts('api'), 2);
    assert.equal(attempts('webhook-dispatcher'), 2);
    assert.match(result.stdout, /All Edge Functions deployed\./);
  });

  test(`${environment}: the backoff honours retry_after but stays clamped`, () => {
    // Upstream advice is used when present: sleeping less than asked retries
    // into the same gateway. It is clamped so a hostile or buggy value cannot
    // stall the step in a sleep that outlasts the job timeout.
    assert.deepEqual(runEdgeStep(environment, { flakyOnce: 'api' }).waits, [60], 'retry_after: 60 honoured');
    assert.deepEqual(runEdgeStep(environment, { flakyOnce: 'api', retryAfter: '3600' }).waits, [60], 'absurd value clamped down');
    assert.deepEqual(runEdgeStep(environment, { flakyOnce: 'api', retryAfter: '5' }).waits, [20], 'too-eager value raised');
    assert.deepEqual(runEdgeStep(environment, { flakyOnce: 'api', retryAfter: '' }).waits, [20], 'absent value falls back to a 20s ramp');
  });

  test(`${environment}: a deterministic failure is not retried`, () => {
    const { result, attempts } = runEdgeStep(environment, { fail: true });
    assert.notEqual(result.status, 0);
    // A bundling error carries no retryable status, so it is attempted once:
    // a real defect must not be buried under three sleeps.
    assert.equal(attempts('accept-invite-link'), 1);
    assert.doesNotMatch(result.stdout, /upstream unavailable/);
  });
}
