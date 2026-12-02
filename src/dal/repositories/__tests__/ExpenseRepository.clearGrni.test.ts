// The GRNI clearance command is useless if nothing can reach it. This pins the
// repository surface the expenses UI will call, so the migration and the app
// cannot drift apart again — that is exactly how 2114 reached -55,710,671 with
// no way to bring it down.
import { describe, it, expect, vi } from 'vitest';
import { ExpenseRepository } from '@/dal/repositories/ExpenseRepository';

const makeRepo = (result: { data: unknown; error: unknown }) => {
  const rpc = vi.fn().mockResolvedValue(result);
  const repo = new ExpenseRepository({ rpc, from: vi.fn() } as never);
  return { repo, rpc };
};

describe('ExpenseRepository.clearGrniForBill', () => {
  it('calls the clearance command with the bill and the actor', async () => {
    const { repo, rpc } = makeRepo({
      data: { entry_id: 'je-1', amount: 4500, idempotent: false },
      error: null,
    });

    const result = await repo.clearGrniForBill('bill-1', 'user-1');

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('clear_grni_on_supplier_bill', {
      p_expense_id: 'bill-1',
      p_cleared_by: 'user-1',
    });
    expect(result).toEqual({ entryId: 'je-1', amount: 4500, idempotent: false });
  });

  it('passes null when no actor is given rather than the string "undefined"', async () => {
    const { repo, rpc } = makeRepo({
      data: { entry_id: 'je-1', amount: 10, idempotent: true },
      error: null,
    });

    await repo.clearGrniForBill('bill-1');

    expect(rpc.mock.calls[0][1].p_cleared_by).toBeNull();
  });

  it('surfaces the idempotent flag so a retry reads as "already cleared"', async () => {
    const { repo } = makeRepo({
      data: { entry_id: 'je-1', amount: 4500, idempotent: true },
      error: null,
    });

    const result = await repo.clearGrniForBill('bill-1', null);

    expect(result.idempotent).toBe(true);
  });

  it('refuses to report success when the command returns no result', async () => {
    const { repo } = makeRepo({ data: null, error: null });

    await expect(repo.clearGrniForBill('bill-1', null)).rejects.toThrow(/not cleared/);
  });

  it('propagates the command refusal (no stock / exceeds accrual) as an error', async () => {
    const { repo } = makeRepo({
      data: null,
      error: {
        code: 'P0001',
        message: 'grni-clear-exceeds-accrual: goods received not invoiced holds -1000.00, which is less than the 4500 this bill would clear.',
      },
    });

    await expect(repo.clearGrniForBill('bill-1', null)).rejects.toThrow(/grni-clear-exceeds-accrual/);
  });
});
