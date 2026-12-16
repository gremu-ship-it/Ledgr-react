import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guards the idempotency key on the reconciliation adjustment.
 *
 * THE BUG (found 2026-12-01, production incident)
 * `postInventoryReconciliationAdjustment` posted the variance it had just
 * measured, but nothing identified the entry: `source_id` is null and the
 * entry number is timestamped, so two identical posts were two distinct
 * entries by construction. A double click, a retry after a slow response, or
 * two browser tabs each posted a full-size correction against a variance the
 * first one had already cleared — doubling the amount moved into or out of
 * inventory.
 *
 * The panel offers exactly this: a "Post adjustment" button whose whole job is
 * to take whatever variance it computes and write it off. It is the one screen
 * where pressing the button twice is both easy and expensive.
 *
 * The fix gives the entry a key built from what was reconciled — business,
 * as-of date and amount — so repeating that same reconciliation resumes the
 * existing entry while a genuine later one still posts.
 */

const SERVICE = readFileSync(
  join(process.cwd(), 'src/services/inventoryJournalService.ts'),
  'utf8',
);

/** The reconciliation poster only, so other postings cannot satisfy these assertions. */
const POSTER = (() => {
  const start = SERVICE.indexOf('export async function postInventoryReconciliationAdjustment');
  expect(start).toBeGreaterThan(-1);
  return SERVICE.slice(start);
})();

describe('inventory reconciliation idempotency', () => {
  it('derives a posting key from the reconciliation it is correcting', () => {
    expect(POSTER).toMatch(/const postingKey =/);
    expect(POSTER).toMatch(/inventory_reconciliation:\$\{businessId\}:\$\{asOfDate\}:\$\{amount\.toFixed\(2\)\}/);
  });

  it('passes that key to the journal command', () => {
    // A key that is computed but never handed to createBalancedEntry would
    // read as a fix and behave exactly as before.
    expect(POSTER).toMatch(/posting_key: postingKey,/);
  });

  it('keys on the amount as well as the date', () => {
    // Same-day re-reconciliations are legitimate: a stock count lands, the
    // variance changes, and the operator posts the difference. Keying on the
    // date alone would make that second, genuinely different, adjustment
    // silently no-op.
    expect(POSTER).toContain('${amount.toFixed(2)}');
  });

  it('does not fall back to the null source_id as its identity', () => {
    // source_id must stay null: the reconciliation is not a single document.
    // The guard has to live on posting_key, not on a fabricated source row.
    expect(POSTER).toMatch(/source_id: null,/);
  });

  it('keeps the key stable across formatting of the same variance', () => {
    // toFixed(2) is what makes 599999.9587 and 599999.96 produce one key
    // rather than two, so a re-measure cannot slip past the constraint.
    expect(POSTER).not.toMatch(/postingKey = [^;]*\$\{amount\}/);
  });
});
