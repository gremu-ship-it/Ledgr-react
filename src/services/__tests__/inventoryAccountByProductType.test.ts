import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Which GL account a purchase of each product type lands in.
 *
 * THE BUG
 * `resolveInventoryAccount` fell back to 1141 Trading Stock for every
 * inventory-tracked product. The chart of accounts has always split the 1140
 * block by the nature of the stock — 1141 Trading Stock, 1142 Finished Goods,
 * 1143 Raw Materials, 1144 Work in Progress — but nothing ever posted to
 * anything but 1141. A manufacturer buying cement saw its raw materials reported
 * as trading stock, and the 1143 Raw Materials account stayed at zero however
 * much material was bought. For a construction or manufacturing business that
 * is a materially wrong balance sheet: the composition of inventory is the
 * number their management accounts are read for.
 *
 * These tests pin the mapping at the resolver, which is where the decision lives
 * and which every purchase path funnels through.
 */

const findByCode = vi.hoisted(() => vi.fn());
const findById = vi.hoisted(() => vi.fn());

vi.mock('@/lib/repositories', () => ({
  repos: {
    account: { findByCode, findById },
    product: {},
  },
}));

const { resolveInventoryAccount, resolveCogsAccount, resolveExpenseLineAccountId } =
  await import('@/services/inventoryJournalService');

/** A postable account row, as `findByCode` returns one. */
function account(code: string, name: string) {
  return {
    id: `acct-${code}`,
    business_id: 'biz-1',
    code,
    name,
    account_type: 'asset',
    is_group: false,
    is_active: true,
    deleted_at: null,
  };
}

const ACCOUNTS: Record<string, { id: string; code: string; name: string }> = {
  '1141': account('1141', 'Trading Stock'),
  '1142': account('1142', 'Finished Goods'),
  '1143': account('1143', 'Raw Materials'),
  '1144': account('1144', 'Work in Progress'),
  '5100': account('5100', 'Cost of Goods Sold'),
  '5120': account('5120', 'Direct Materials'),
};

beforeEach(() => {
  vi.clearAllMocks();
  findByCode.mockImplementation(async (_businessId: string, code: string) => ACCOUNTS[code] ?? null);
  findById.mockResolvedValue(null);
});

afterEach(() => {
  vi.clearAllMocks();
});

/** Minimal product shapes; the resolver only reads these columns. */
const product = (over: Record<string, unknown> = {}) => ({
  id: 'prod-1',
  product_type: 'trading_good',
  track_inventory: true,
  inventory_account_id: null,
  cogs_account_id: null,
  ...over,
}) as never;

describe('resolveInventoryAccount — purchase capitalisation by type', () => {
  it('capitalises a raw material purchase to 1143 Raw Materials', async () => {
    const resolved = await resolveInventoryAccount('biz-1', product({ product_type: 'raw_material' }));
    expect(resolved.code).toBe('1143');
  });

  it('capitalises a finished good to 1142 Finished Goods', async () => {
    const resolved = await resolveInventoryAccount('biz-1', product({ product_type: 'finished_good' }));
    expect(resolved.code).toBe('1142');
  });

  it('capitalises work in progress to 1144 Work in Progress', async () => {
    const resolved = await resolveInventoryAccount('biz-1', product({ product_type: 'wip' }));
    expect(resolved.code).toBe('1144');
  });

  it('keeps a trading good in 1141 Trading Stock', async () => {
    const resolved = await resolveInventoryAccount('biz-1', product({ product_type: 'trading_good' }));
    expect(resolved.code).toBe('1141');
  });

  it('treats the legacy "product" value as trading stock', async () => {
    const resolved = await resolveInventoryAccount('biz-1', product({ product_type: 'product' }));
    expect(resolved.code).toBe('1141');
  });

  it('lets a product-level inventory account override the type default', async () => {
    findById.mockResolvedValue(account('1199', 'Custom Stock'));
    const resolved = await resolveInventoryAccount(
      'biz-1',
      product({ product_type: 'raw_material', inventory_account_id: 'acct-1199' }),
    );
    // An explicit choice by the business always wins over the inferred default.
    expect(resolved.code).toBe('1199');
  });

  it('falls back to 1141 when the type-specific account is missing from the chart', async () => {
    // Older tenants were seeded before the 1140 block was split, so 1143 may not
    // exist. Failing the purchase would be worse than pooling it in 1141.
    findByCode.mockImplementation(async (_businessId: string, code: string) =>
      code === '1141' ? ACCOUNTS['1141'] : null,
    );
    const resolved = await resolveInventoryAccount('biz-1', product({ product_type: 'raw_material' }));
    expect(resolved.code).toBe('1141');
  });

  it('never posts to a group account, even if the type account is a header', async () => {
    findByCode.mockImplementation(async (_businessId: string, code: string) =>
      code === '1143' ? { ...account('1143', 'Raw Materials'), is_group: true } : ACCOUNTS[code],
    );
    const resolved = await resolveInventoryAccount('biz-1', product({ product_type: 'raw_material' }));
    // A group account is a heading; posting to it would break the roll-up, so
    // the resolver steps down to the postable 1141 instead of using it. Blocking
    // the purchase outright would be worse than pooling the stock in one asset.
    expect(resolved.code).toBe('1141');
    expect(resolved.is_group).toBe(false);
  });
});

describe('resolveCogsAccount — expense side by type', () => {
  it('sends a consumed raw material to 5120 Direct Materials, not general COGS', async () => {
    const resolved = await resolveCogsAccount('biz-1', product({ product_type: 'raw_material' }));
    expect(resolved.code).toBe('5120');
  });

  it('keeps a trading good at 5100 Cost of Goods Sold', async () => {
    const resolved = await resolveCogsAccount('biz-1', product({ product_type: 'trading_good' }));
    expect(resolved.code).toBe('5100');
  });

  it('keeps a finished good at 5100 Cost of Goods Sold', async () => {
    const resolved = await resolveCogsAccount('biz-1', product({ product_type: 'finished_good' }));
    expect(resolved.code).toBe('5100');
  });

  it('lets a product-level cogs account override the type default', async () => {
    findById.mockResolvedValue(account('5150', 'Custom Cost of Sales'));
    const resolved = await resolveCogsAccount(
      'biz-1',
      product({ product_type: 'raw_material', cogs_account_id: 'acct-5150' }),
    );
    expect(resolved.code).toBe('5150');
  });

  it('falls back to 5100 when 5120 is not in the chart', async () => {
    findByCode.mockImplementation(async (_businessId: string, code: string) =>
      code === '5100' ? ACCOUNTS['5100'] : null,
    );
    const resolved = await resolveCogsAccount('biz-1', product({ product_type: 'raw_material' }));
    expect(resolved.code).toBe('5100');
  });
});

describe('resolveExpenseLineAccountId — user choice is never overridden', () => {
  it('honours the category the user picked when the product has no cogs account', async () => {
    const resolved = await resolveExpenseLineAccountId(
      'biz-1',
      product({ product_type: 'raw_material', track_inventory: false }),
      'acct-user-chosen-motor-vehicle',
    );
    // A raw material expensed on purchase would otherwise be swept into 5120 and
    // a chosen "Motor Vehicle Expenses" category would silently disappear.
    expect(resolved).toBe('acct-user-chosen-motor-vehicle');
    expect(findByCode).not.toHaveBeenCalledWith('biz-1', '5120');
  });

  it('falls back to Direct Materials for a raw material with no category at all', async () => {
    const resolved = await resolveExpenseLineAccountId(
      'biz-1',
      product({ product_type: 'raw_material', track_inventory: false }),
      '',
    );
    expect(resolved).toBe('acct-5120');
  });

  it('still capitalises a tracked raw material into 1143 regardless of category', async () => {
    const resolved = await resolveExpenseLineAccountId(
      'biz-1',
      product({ product_type: 'raw_material', track_inventory: true }),
      'acct-user-chosen',
    );
    // Stock is an asset, not an expense category: the category picker cannot
    // override where the stock lands.
    expect(resolved).toBe('acct-1143');
  });
});
