import type { Row } from '@/dal/types/database';

/**
 * Cash and cash-equivalent accounts used by the chart of accounts.
 *
 * `is_bank_account` is the explicit setting exposed by Accounts → New/Edit
 * Account. The standard non-bank cash and mobile-money accounts predate that
 * setting, so retain their known codes as well. Receivables, inventory,
 * prepayments and other current assets must not become funding accounts just
 * because they have the `current_asset` subtype.
 */
const CASH_EQUIVALENT_CODES = new Set([
  '1110', '1115', // physical cash and petty cash
  '1121', '1122', '1123', '1124', // seeded bank accounts (legacy rows)
  '1125', '1126', // mobile money
]);

/** The seeded inventory block and the legacy WIP account used by reports. */
export function isInventoryAccountCode(code: string): boolean {
  return code.startsWith('114') || code === '1201';
}

type CashAccount = Pick<Row<'accounts'>,
  'code' | 'account_type' | 'account_subtype' | 'is_group' | 'is_bank_account'
  | 'is_active' | 'deleted_at' | 'bank_name' | 'bank_account_number'
  | 'mobile_money_type' | 'mobile_money_number'
>;

/**
 * Whether an account is explicitly a bank/cash account, rather than merely an
 * asset. Custom accounts need an explicit bank flag or bank/mobile-money
 * details; unknown codes and names are deliberately not guessed.
 */
export function isCashEquivalentAccount(account: CashAccount): boolean {
  if (
    account.account_type !== 'asset'
    // A missing subtype occurs in older charts. It is safe only when the
    // explicit funding signal below or a known cash code also matches.
    || (account.account_subtype != null && account.account_subtype !== 'current_asset')
    || account.is_group
    || account.is_active !== true
    || account.deleted_at != null
    || isInventoryAccountCode(account.code)
  ) {
    return false;
  }

  const hasFundingDetails = Boolean(
    account.is_bank_account
    || account.bank_name
    || account.bank_account_number
    || account.mobile_money_type
    || account.mobile_money_number
  );
  return hasFundingDetails || CASH_EQUIVALENT_CODES.has(account.code);
}

type CapitalFundingAccount = CashAccount & Pick<Row<'accounts'>, 'id'>;

/**
 * A product-linked inventory account is not cash even when a tenant has
 * mistakenly marked it as a bank account. The service supplies the linked IDs
 * from the products table so this remains true for custom account codes too.
 */
export function isCapitalFundingAccount(
  account: CapitalFundingAccount,
  inventoryAccountIds: ReadonlySet<string>,
): boolean {
  return isCashEquivalentAccount(account) && !inventoryAccountIds.has(account.id);
}
