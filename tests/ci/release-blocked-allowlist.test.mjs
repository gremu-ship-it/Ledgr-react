import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nightlyBlockedAllowlist } from '../release/nightly-blocked-allowlist.mjs';
import { validateBlockedAllowlist } from '../../scripts/ci/verify-release-blocked-allowlist.mjs';

const blockedOutcomes = () => nightlyBlockedAllowlist.map((id) => ({ id, status: 'BLOCKED' }));

// 44: three LEGACY.PORT rows were removed because those ports now pass. A stale
// allowlist entry is itself a failure — validateBlockedAllowlist reports
// `<id>=PASS` — so trimming is not optional bookkeeping.
//
// Which two, and why no assertion had to move for them:
//   LEGACY.PORT.VIEW-RECONSTRUCTION   the port failed on a fixed fixture date
//                                     ('2026-07-01') that had aged out of the
//                                     31-60 day ageing bucket it asserts. The
//                                     product behaviour it checks was always
//                                     correct; the fixture became wrong. Dates
//                                     are now clock-relative.
//   LEGACY.PORT.PHASE10-REMEDIATION   the port failed on three stale
//                                     expectations, each superseded by a later
//                                     deliberate control (23514 -> the posted
//                                     guard's 42501; editing a sent invoice ->
//                                     H-4's direct-write guard; one dependant
//                                     view -> several).
//   LEGACY.PORT.RPC-RECONSTRUCTION  the isolated replay now satisfies its
//                                     reconstructed RPC contract; it is no
//                                     longer a reviewed BLOCKED exception.
// These resolved rows are asserted below, so the claim is checked rather than described.
const REMOVED_BECAUSE_THEY_PASS = [
  'LEGACY.PORT.VIEW-RECONSTRUCTION',
  'LEGACY.PORT.PHASE10-REMEDIATION',
  'LEGACY.PORT.RPC-RECONSTRUCTION',
];

test('the committed allowlist is the reviewed 44-row set and excludes CORE-005 expected failure', () => {
  assert.equal(nightlyBlockedAllowlist.length, 44);
  assert.equal(new Set(nightlyBlockedAllowlist).size, 44);
  for (const id of REMOVED_BECAUSE_THEY_PASS) {
    assert.equal(nightlyBlockedAllowlist.includes(id), false,
      `${id} passes, so an allowlist entry for it is stale`);
  }
  assert.equal(nightlyBlockedAllowlist.includes('LEGACY.PORT.WORKFLOW-ACCOUNTING'), false);
  assert.deepEqual(validateBlockedAllowlist(blockedOutcomes()), {
    ok: true,
    errors: [],
    allowlistedBlockedCount: 44,
    blockedCount: 44,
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
