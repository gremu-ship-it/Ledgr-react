import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findByType: vi.fn(),
  findInventoryAccountIds: vi.fn(),
  loanCreate: vi.fn(),
  loanFindById: vi.fn(),
  loanUpdate: vi.fn(),
  repaymentCreate: vi.fn(),
  repaymentFindByLoan: vi.fn(),
  shareCreate: vi.fn(),
  createBalancedEntry: vi.fn(),
  postJournal: vi.fn(),
  nextEntryNumber: vi.fn(),
}));

vi.mock('@/lib/repositories', () => ({
  repos: {
    account: { findByType: mocks.findByType },
    inventory: { findInventoryAccountIds: mocks.findInventoryAccountIds },
    loan: {
      create: mocks.loanCreate,
      findById: mocks.loanFindById,
      update: mocks.loanUpdate,
    },
    loanRepayment: {
      create: mocks.repaymentCreate,
      findByLoan: mocks.repaymentFindByLoan,
    },
    share: { create: mocks.shareCreate },
    journal: {
      createBalancedEntry: mocks.createBalancedEntry,
      post: mocks.postJournal,
    },
  },
}));

vi.mock('@/services/FixedAssetsJournalService', () => ({
  nextEntryNumber: mocks.nextEntryNumber,
}));

import {
  createLoan,
  findCapitalFundingAccounts,
  recordLoanRepayment,
  recordShareTransaction,
  type CreateLoanInput,
  type RecordRepaymentInput,
  type RecordShareInput,
} from '@/services/CapitalJournalService';

const BUSINESS = 'business-1';

function account(id: string, code: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    business_id: BUSINESS,
    code,
    name: code,
    account_type: 'asset',
    account_subtype: 'current_asset',
    is_group: false,
    is_active: true,
    deleted_at: null,
    is_bank_account: false,
    bank_name: null,
    bank_account_number: null,
    mobile_money_type: null,
    mobile_money_number: null,
    ...overrides,
  } as never;
}

const CASH = account('cash', '1110');
const BANK = account('bank', '1121', { is_bank_account: true });
const LEGACY_BANK = account('legacy-bank', 'custom-bank', {
  account_subtype: null, is_bank_account: true,
});
const MOBILE = account('mobile', '1125');
const INVENTORY = account('inventory', '1141');
const RECEIVABLE = account('receivable', '1131');
const CUSTOM_INVENTORY = account('custom-inventory', 'custom-stock', { is_bank_account: true });
const FIXED_ASSET = account('fixed-asset', '1511', {
  account_subtype: 'fixed_asset', is_bank_account: true,
});
const INACTIVE_CASH = account('inactive-cash', '1115', { is_active: false });
const OTHER_BUSINESS_CASH = account('other-business-cash', '1110', { business_id: 'business-2' });

const ALL_ACCOUNTS = [
  CASH, BANK, LEGACY_BANK, MOBILE, INVENTORY, RECEIVABLE, CUSTOM_INVENTORY, FIXED_ASSET, INACTIVE_CASH,
  OTHER_BUSINESS_CASH,
];

function loanInput(bankAccountId = 'cash'): CreateLoanInput {
  return {
    businessId: BUSINESS,
    createdBy: 'user-1',
    lenderName: 'Example Lender',
    principalAmount: 1_000,
    startDate: '2026-12-27',
    loanAccountId: 'loan-payable',
    bankAccountId,
  };
}

function repaymentInput(bankAccountId = 'cash'): RecordRepaymentInput {
  return {
    businessId: BUSINESS,
    createdBy: 'user-1',
    loanId: 'loan-1',
    repaymentDate: '2026-12-27',
    amount: 100,
    principalPortion: 80,
    interestPortion: 20,
    bankAccountId,
  };
}

function shareInput(bankAccountId = 'cash'): RecordShareInput {
  return {
    businessId: BUSINESS,
    createdBy: 'user-1',
    shareholderName: 'Example Shareholder',
    transactionType: 'issue',
    amount: 500,
    shareAccountId: 'share-capital',
    bankAccountId,
  };
}

function expectNoCapitalWrites() {
  expect(mocks.loanCreate).not.toHaveBeenCalled();
  expect(mocks.loanUpdate).not.toHaveBeenCalled();
  expect(mocks.repaymentCreate).not.toHaveBeenCalled();
  expect(mocks.shareCreate).not.toHaveBeenCalled();
  expect(mocks.createBalancedEntry).not.toHaveBeenCalled();
  expect(mocks.postJournal).not.toHaveBeenCalled();
  expect(mocks.nextEntryNumber).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findByType.mockResolvedValue(ALL_ACCOUNTS);
  mocks.findInventoryAccountIds.mockResolvedValue(['custom-inventory']);
  mocks.nextEntryNumber.mockResolvedValue('JNL-001');
  mocks.loanCreate.mockImplementation(async (input) => ({ id: 'loan-1', ...input }));
  mocks.loanFindById.mockResolvedValue({
    id: 'loan-1',
    business_id: BUSINESS,
    lender_name: 'Example Lender',
    loan_account_id: 'loan-payable',
    interest_expense_account_id: null,
    principal_amount: 1_000,
  });
  mocks.loanUpdate.mockImplementation(async (id, input) => ({ id, ...input }));
  mocks.repaymentCreate.mockImplementation(async (input) => ({ id: 'repayment-1', ...input }));
  mocks.repaymentFindByLoan.mockResolvedValue([]);
  mocks.shareCreate.mockImplementation(async (input) => ({ id: 'share-1', ...input }));
  mocks.createBalancedEntry.mockImplementation(async (header, lines) => ({
    entry: { id: 'journal-1', ...header }, lines,
  }));
  mocks.postJournal.mockResolvedValue({ id: 'journal-1' });
});

describe('Capital funding account selection', () => {
  it('returns only active bank/cash accounts and excludes every kind of asset fallback', async () => {
    const result = await findCapitalFundingAccounts(BUSINESS);

    expect(result.map((item) => item.id)).toEqual(['cash', 'bank', 'legacy-bank', 'mobile']);
    expect(mocks.findByType).toHaveBeenCalledWith(BUSINESS, 'asset');
    expect(mocks.findInventoryAccountIds).toHaveBeenCalledWith(BUSINESS);
  });

  it.each(['inventory', 'custom-inventory', 'receivable', 'fixed-asset', 'inactive-cash', 'other-business-cash'])(
    'rejects %s as a loan drawdown funding account before any write',
    async (accountId) => {
      await expect(createLoan(loanInput(accountId))).rejects.toThrow(/bank\/cash account/);
      expectNoCapitalWrites();
    },
  );

  it('fails closed when the inventory linkage cannot be read', async () => {
    mocks.findInventoryAccountIds.mockRejectedValue(new Error('inventory account lookup unavailable'));

    await expect(createLoan(loanInput('cash'))).rejects.toThrow('inventory account lookup unavailable');
    expectNoCapitalWrites();
  });

  it('rejects a repayment funding account before reading or writing the loan', async () => {
    await expect(recordLoanRepayment(repaymentInput('receivable'))).rejects.toThrow(/bank\/cash account/);

    expect(mocks.loanFindById).not.toHaveBeenCalled();
    expectNoCapitalWrites();
  });

  it('rejects a share funding account before creating a journal or source row', async () => {
    await expect(recordShareTransaction(shareInput('custom-inventory'))).rejects.toThrow(/bank\/cash account/);

    expectNoCapitalWrites();
  });
});

describe('valid Capital funding accounts', () => {
  it('posts a loan drawdown to the selected cash account', async () => {
    const result = await createLoan(loanInput('cash'));

    expect(result.id).toBe('loan-1');
    expect(mocks.createBalancedEntry).toHaveBeenCalledTimes(1);
    const [header, lines] = mocks.createBalancedEntry.mock.calls[0];
    expect(header).toMatchObject({ source_type: 'loan_drawdown', source_id: 'loan-1' });
    expect(lines[0]).toMatchObject({ account_id: 'cash', is_debit: true, amount_base: 1_000 });
    expect(mocks.postJournal).toHaveBeenCalledWith('journal-1', 'user-1');
  });

  it('accepts mobile money as a repayment funding account', async () => {
    const result = await recordLoanRepayment(repaymentInput('mobile'));

    expect(result.bank_account_id).toBe('mobile');
    const [, lines] = mocks.createBalancedEntry.mock.calls[0];
    expect(lines.at(-1)).toMatchObject({ account_id: 'mobile', is_debit: false });
  });

  it('posts a share movement using a bank account', async () => {
    const result = await recordShareTransaction(shareInput('bank'));

    expect(result.bank_account_id).toBe('bank');
    expect(mocks.shareCreate).toHaveBeenCalledTimes(1);
    expect(mocks.createBalancedEntry).toHaveBeenCalledTimes(1);
  });
});
