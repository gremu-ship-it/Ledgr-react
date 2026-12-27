import { describe, expect, it } from 'vitest';
import { isCapitalFundingAccount, isCashEquivalentAccount, isInventoryAccountCode } from '../cashAccounts';

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cash-1',
    code: '1121',
    account_type: 'asset',
    account_subtype: 'current_asset',
    is_group: false,
    is_active: true,
    deleted_at: null,
    is_bank_account: true,
    bank_name: null,
    bank_account_number: null,
    mobile_money_type: null,
    mobile_money_number: null,
    ...overrides,
  } as never;
}

describe('cash account classification', () => {
  it('accepts standard cash, petty cash and mobile-money accounts', () => {
    for (const code of ['1110', '1115', '1125', '1126']) {
      expect(isCashEquivalentAccount(account({ code, is_bank_account: false }))).toBe(true);
    }
  });

  it('accepts standard bank rows even when a legacy tenant did not set the flag', () => {
    for (const code of ['1121', '1122', '1123', '1124']) {
      expect(isCashEquivalentAccount(account({ code, is_bank_account: false }))).toBe(true);
    }
  });

  it('accepts a custom account with an explicit bank flag or funding details', () => {
    expect(isCashEquivalentAccount(account({ code: 'custom-bank', is_bank_account: true }))).toBe(true);
    expect(isCashEquivalentAccount(account({
      code: 'custom-mobile', is_bank_account: false, mobile_money_type: 'airtel',
    }))).toBe(true);
    expect(isCashEquivalentAccount(account({
      code: 'custom-bank-details', is_bank_account: false, bank_name: 'Example Bank',
    }))).toBe(true);
  });

  it('never treats inventory, WIP, non-asset, group or non-current assets as funding cash', () => {
    for (const code of ['1140', '1141', '1142', '1143', '1144', '1145', '1201']) {
      expect(isInventoryAccountCode(code)).toBe(true);
      expect(isCashEquivalentAccount(account({ code, is_bank_account: true }))).toBe(false);
    }
    expect(isCashEquivalentAccount(account({ account_type: 'expense' }))).toBe(false);
    expect(isCashEquivalentAccount(account({ is_group: true }))).toBe(false);
    expect(isCashEquivalentAccount(account({ account_subtype: 'fixed_asset' }))).toBe(false);
    expect(isCashEquivalentAccount(account({ is_active: false }))).toBe(false);
    expect(isCashEquivalentAccount(account({ deleted_at: '2026-12-27T00:00:00Z' }))).toBe(false);
  });

  it('keeps explicit legacy cash accounts with a missing subtype usable', () => {
    expect(isCashEquivalentAccount(account({
      code: 'custom-cash', account_subtype: null, is_bank_account: true,
    }))).toBe(true);
    expect(isCashEquivalentAccount(account({
      code: '1110', account_subtype: null, is_bank_account: false,
    }))).toBe(true);
    expect(isCashEquivalentAccount(account({
      code: 'custom', account_subtype: null, is_bank_account: false,
    }))).toBe(false);
  });

  it('does not infer cash from the broad current_asset subtype or an unknown name', () => {
    expect(isCashEquivalentAccount(account({ code: '1131', is_bank_account: false }))).toBe(false);
    expect(isCashEquivalentAccount(account({ code: 'custom', is_bank_account: false }))).toBe(false);
  });

  it('rejects a product-linked inventory account even with bank-like metadata', () => {
    const linkedInventory = account({ id: 'inventory-1', code: 'custom-inventory', is_bank_account: true });
    expect(isCapitalFundingAccount(linkedInventory, new Set(['inventory-1']))).toBe(false);
    expect(isCapitalFundingAccount(account(), new Set(['inventory-1']))).toBe(true);
  });
});
