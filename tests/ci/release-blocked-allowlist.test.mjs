import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nightlyBlockedAllowlist } from '../release/nightly-blocked-allowlist.mjs';
import { validateBlockedAllowlist } from '../../scripts/ci/verify-release-blocked-allowlist.mjs';

const blockedOutcomes = () => nightlyBlockedAllowlist.map((id) => ({ id, status: 'BLOCKED' }));

// 45: two LEGACY.PORT rows were removed because those ports now pass. A stale
// allowlist entry is itself a failure — validateBlockedAllowlist reports
// `<id>=PASS` — so trimming is not optional bookkeeping.
test('the committed allowlist is the reviewed 45-row set and excludes CORE-005 expected failure', () => {
  assert.equal(nightlyBlockedAllowlist.length, 45);
  assert.equal(new Set(nightlyBlockedAllowlist).size, 45);
  assert.equal(nightlyBlockedAllowlist.includes('LEGACY.PORT.WORKFLOW-ACCOUNTING'), false);
  assert.deepEqual(validateBlockedAllowlist(blockedOutcomes()), {
    ok: true,
    errors: [],
    allowlistedBlockedCount: 45,
    blockedCount: 45,
  });
});

test('an unallowlisted BLOCKED outcome fails scheduled validation', () => {
  const result = validateBlockedAllowlist([
    ...blockedOutcomes(),
    { id: 'NEW.UNREVIEWED.BLOCK', status: 'BLOCKED' },
  ]);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /unallowlisted BLOCKED outcomes: NEW\.UNREVIEWED\.BLOCK/);
});

test('a resolved or missing allowlisted outcome fails scheduled validation', () => {
  const pass = blockedOutcomes();
  pass[0] = { id: pass[0].id, status: 'PASS' };
  const passResult = validateBlockedAllowlist(pass);
  assert.equal(passResult.ok, false);
  assert.match(passResult.errors.join('\n'), /AI\.BRANCH=PASS/);

  const missingResult = validateBlockedAllowlist(blockedOutcomes().slice(1));
  assert.equal(missingResult.ok, false);
  assert.match(missingResult.errors.join('\n'), /AI\.BRANCH=MISSING/);
});
