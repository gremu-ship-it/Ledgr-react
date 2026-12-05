import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nightlyBlockedAllowlist } from '../../tests/release/nightly-blocked-allowlist.mjs';

/**
 * Return reviewable allowlist violations without emitting raw test output.
 * A listed outcome must still be BLOCKED; a PASS, FAIL, N/A, or missing row
 * means the committed exception is stale and must be removed or reviewed.
 */
export function validateBlockedAllowlist(outcomes, allowlist = nightlyBlockedAllowlist) {
  const errors = [];
  const duplicateAllowlist = allowlist.filter((id, index) => allowlist.indexOf(id) !== index);
  if (duplicateAllowlist.length) {
    errors.push(`duplicate committed allowlist entries: ${[...new Set(duplicateAllowlist)].join(', ')}`);
  }

  const byId = new Map();
  for (const outcome of outcomes) {
    if (!outcome?.id) {
      errors.push('evidence contains an outcome without an id');
      continue;
    }
    if (byId.has(outcome.id)) {
      errors.push(`evidence contains duplicate outcome id: ${outcome.id}`);
      continue;
    }
    byId.set(outcome.id, outcome);
  }

  const allowed = new Set(allowlist);
  const unexpectedBlocked = [...byId.values()]
    .filter((outcome) => outcome.status === 'BLOCKED' && !allowed.has(outcome.id))
    .map((outcome) => outcome.id)
    .sort();
  if (unexpectedBlocked.length) {
    errors.push(`unallowlisted BLOCKED outcomes: ${unexpectedBlocked.join(', ')}`);
  }

  const staleAllowlist = allowlist
    .map((id) => ({ id, outcome: byId.get(id) }))
    .filter(({ outcome }) => !outcome || outcome.status !== 'BLOCKED')
    .map(({ id, outcome }) => `${id}=${outcome?.status ?? 'MISSING'}`);
  if (staleAllowlist.length) {
    errors.push(`stale allowlist entries (must be removed/reviewed): ${staleAllowlist.join(', ')}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    allowlistedBlockedCount: allowlist.length - staleAllowlist.length,
    blockedCount: [...byId.values()].filter((outcome) => outcome.status === 'BLOCKED').length,
  };
}

function main() {
  const [evidencePath] = process.argv.slice(2);
  if (!evidencePath || process.argv.length !== 3) {
    throw new Error('Usage: node scripts/ci/verify-release-blocked-allowlist.mjs <sanitized-evidence.json>');
  }
  const evidence = JSON.parse(readFileSync(resolve(evidencePath), 'utf8'));
  if (!Array.isArray(evidence.outcomes)) {
    throw new Error('Sanitized release evidence has no outcomes array.');
  }

  const result = validateBlockedAllowlist(evidence.outcomes);
  if (!result.ok) {
    for (const error of result.errors) console.error(`::error::${error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Scheduled release evidence allowlist current: ${result.allowlistedBlockedCount}/${result.blockedCount} BLOCKED outcomes explicitly allowlisted.`);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) main();
