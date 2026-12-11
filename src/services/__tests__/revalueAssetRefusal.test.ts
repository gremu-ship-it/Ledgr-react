/**
 * Revaluation is refused, and the refusal is the whole deliverable.
 *
 * `fixed_assets.net_book_value` on production is
 *
 *     GENERATED ALWAYS AS (acquisition_cost - accumulated_depreciation) STORED
 *
 * A revaluation may only write `revaluation_date`, `revalued_amount` and
 * `revaluation_surplus_account`, and none of the three is an input to that
 * expression. Measured against a real database: cost 1000, accumulated
 * depreciation 200, revalue to 1200 — `revalued_amount` becomes 1200 while
 * `net_book_value` stays 800. The journal would post, so the ledger would say
 * the asset is worth 1200 and the register would say 800, for ever.
 *
 * These tests pin the two properties that matter when a feature is turned off:
 *
 *   1. NOTHING is written. Not "less" is written — no journal is created, no
 *      post happens, no command row, no column update. Every repository write on
 *      the path is a spy and must stay untouched, which is a stronger claim than
 *      asserting that the call rejects.
 *   2. The message is plain. It says the feature is not available yet and that
 *      nothing changed, and it does not leak a stack trace, an SQLSTATE or a
 *      table name at the user.
 *
 * The database half of the same story — that the column really is generated,
 * that writing it is 428C9, and that the update without it leaves NBV at 800 —
 * is in tests/release/generated-shape.test.ts (FIXED-ASSETS.REVALUE-REJECTED),
 * against real PostgreSQL. This file is the client half: what the app does.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const writes = vi.hoisted(() => ({
  findById: vi.fn(),
  createBalancedEntry: vi.fn(),
  post: vi.fn(),
  revalue: vi.fn(),
  findOrCreateBySubtype: vi.fn(),
  nextEntryNumber: vi.fn(),
  resolveAssetAccounts: vi.fn(),
}));

vi.mock('@/lib/repositories', () => ({
  repos: {
    asset: {
      findById: writes.findById,
      revalue: writes.revalue,
    },
    journal: {
      createBalancedEntry: writes.createBalancedEntry,
      post: writes.post,
    },
    account: {
      findOrCreateBySubtype: writes.findOrCreateBySubtype,
    },
  },
}));

import {
  revalueAsset,
  RevaluationUnavailableError,
  REVALUATION_UNAVAILABLE_MESSAGE,
} from '@/services/FixedAssetsJournalService';

const ARGS = ['biz-1', 'asset-1', '2026-12-06', 1200, 'user-1'] as const;

beforeEach(() => {
  vi.clearAllMocks();
  // If the command ever reaches a repository, it finds a working one: the test
  // then fails on "was called", not on a mock that was never set up.
  writes.findById.mockResolvedValue({
    id: 'asset-1',
    name: 'Delivery Van',
    asset_number: 'FA-001',
    business_id: 'biz-1',
    acquisition_cost: 1000,
    accumulated_depreciation: 200,
  });
  writes.findOrCreateBySubtype.mockResolvedValue({ id: 'acc-reserve' });
  writes.createBalancedEntry.mockResolvedValue({ entry: { id: 'je-1' } });
  writes.post.mockResolvedValue(undefined);
  writes.revalue.mockResolvedValue(undefined);
});

describe('revalueAsset refuses before any write', () => {
  it('rejects with a RevaluationUnavailableError', async () => {
    await expect(revalueAsset(...ARGS)).rejects.toBeInstanceOf(RevaluationUnavailableError);
  });

  it('writes nothing at all — no journal, no post, no command row, no column', async () => {
    await expect(revalueAsset(...ARGS)).rejects.toThrow();

    // The whole write path, not just the last step. A refusal that read the
    // asset first would still be a write waiting to happen when the schema
    // changes, and would make the message depend on a row existing.
    expect(writes.createBalancedEntry).not.toHaveBeenCalled();
    expect(writes.post).not.toHaveBeenCalled();
    expect(writes.revalue).not.toHaveBeenCalled();
    expect(writes.findOrCreateBySubtype).not.toHaveBeenCalled();
    // It does not even read, so it cannot fail differently for a missing asset.
    expect(writes.findById).not.toHaveBeenCalled();
  });

  it('refuses for any input, including a value below net book value', async () => {
    // The old guard was "only upward revaluations". That must not be the error
    // the user sees any more, because it implies a downward one would work.
    for (const value of [0, 799, 800, 1200, 1_000_000]) {
      await expect(revalueAsset('biz-1', 'asset-1', '2026-12-06', value, 'user-1'))
        .rejects.toBeInstanceOf(RevaluationUnavailableError);
    }
    expect(writes.createBalancedEntry).not.toHaveBeenCalled();
    expect(writes.revalue).not.toHaveBeenCalled();
  });

  it('says it is not available, and says nothing was changed', () => {
    expect(REVALUATION_UNAVAILABLE_MESSAGE).toMatch(/not available yet/i);
    expect(REVALUATION_UNAVAILABLE_MESSAGE).toMatch(/no journal was posted/i);
    expect(REVALUATION_UNAVAILABLE_MESSAGE).toMatch(/was not changed/i);
  });

  it('leaks no infrastructure detail into the message', () => {
    // A user-facing refusal must not name SQLSTATEs, tables, columns or code
    // identifiers: those belong in the log, not in the dialog.
    expect(REVALUATION_UNAVAILABLE_MESSAGE).not.toMatch(/428C9/);
    expect(REVALUATION_UNAVAILABLE_MESSAGE).not.toMatch(/fixed_assets/);
    expect(REVALUATION_UNAVAILABLE_MESSAGE).not.toMatch(/net_book_value/);
    expect(REVALUATION_UNAVAILABLE_MESSAGE).not.toMatch(/GENERATED/);
    expect(REVALUATION_UNAVAILABLE_MESSAGE).not.toMatch(/undefined|null/);
  });

  it('carries a stable code for the caller to branch on', () => {
    const error = new RevaluationUnavailableError();
    expect(error.code).toBe('fixed_asset:revaluation_unavailable');
    expect(error.name).toBe('RevaluationUnavailableError');
    expect(error.message).toBe(REVALUATION_UNAVAILABLE_MESSAGE);
  });
});
