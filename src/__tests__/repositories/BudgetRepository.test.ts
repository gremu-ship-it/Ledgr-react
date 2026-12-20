import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetRepository } from '@/dal/repositories/BudgetRepository';

interface MockResult { data: unknown; error?: { message: string } | null; }
type Handler = (table: string, action: string, payload: unknown, calls: Array<[string, ...unknown[]]>) => MockResult;

function createClient(handler: Handler) {
  const calls: Array<[string, ...unknown[]]> = [];
  const client = {
    from(table: string) {
      let action = 'select';
      let payload: unknown;
      const builder: Record<string, unknown> = {};
      const chain = (method: string) => (...args: unknown[]) => {
        calls.push([table, method, ...args]);
        if (method === 'insert' || method === 'update' || method === 'delete') {
          action = method;
          payload = args[0];
        }
        return builder;
      };
      for (const method of ['select', 'eq', 'gte', 'lte', 'in', 'neq', 'is', 'order', 'range']) builder[method] = chain(method);
      builder.insert = chain('insert');
      builder.update = chain('update');
      builder.delete = chain('delete');
      builder.single = async () => {
        const result = handler(table, action, payload, calls);
        return { data: Array.isArray(result.data) ? result.data[0] : result.data, error: result.error ?? null };
      };
      builder.maybeSingle = builder.single;
      builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(handler(table, action, payload, calls)).then(resolve, reject);
      return builder;
    },
  };
  return { client: client as never, calls };
}

const budget = {
  id: 'budget-1', business_id: 'biz-1', name: 'FY 2026', fiscal_year: '2026',
  period_start: '2026-01-01', period_end: '2026-12-31', status: 'active', is_active: true,
  created_at: '2026-01-01T00:00:00.000Z', created_by: 'user-1', updated_at: '2026-01-01T00:00:00.000Z', notes: null,
};
interface BudgetLineDimensions {
  id?: string;
  branchId?: string | null;
  departmentId?: string | null;
}

const budgetLine = (
  accountId: string,
  accountType: 'income' | 'expense',
  amount: number,
  dimensions: BudgetLineDimensions = {},
) => ({
  id: dimensions.id ?? `line-${accountId}`, business_id: 'biz-1', budget_id: 'budget-1', account_id: accountId,
  annual_total: amount * 12, m01_amount: amount, m02_amount: amount, m03_amount: amount, m04_amount: amount,
  m05_amount: amount, m06_amount: amount, m07_amount: amount, m08_amount: amount,
  m09_amount: amount, m10_amount: amount, m11_amount: amount, m12_amount: amount,
  branch_id: dimensions.branchId ?? null, department_id: dimensions.departmentId ?? null,
  created_at: '2026-01-01T00:00:00.000Z', notes: null,
  accounts: { id: accountId, code: accountType === 'income' ? '4000' : '5000', name: accountType, account_type: accountType },
});

interface JournalActualDimensions {
  branchId?: string | null;
  departmentId?: string | null;
  headerBranchId?: string | null;
  headerDepartmentId?: string | null;
  status?: string;
  reversalOf?: string | null;
}

const journalActual = (
  accountId: string,
  isDebit: boolean,
  amountBase: number,
  dimensions: JournalActualDimensions = {},
) => ({
  account_id: accountId,
  is_debit: isDebit,
  amount_base: amountBase,
  branch_id: dimensions.branchId ?? null,
  department_id: dimensions.departmentId ?? null,
  journal_entries: {
    entry_date: '2026-01-15',
    status: dimensions.status ?? 'posted',
    business_id: 'biz-1',
    reversal_of: dimensions.reversalOf ?? null,
    branch_id: dimensions.headerBranchId ?? null,
    department_id: dimensions.headerDepartmentId ?? null,
  },
});

describe('BudgetRepository', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists tenant budgets and falls back to monthly buckets for legacy NULL annual totals', async () => {
    const legacyLine = { ...budgetLine('income-1', 'income', 0), annual_total: null, m01_amount: 100 };
    const { client, calls } = createClient((table, action) => table === 'budgets' && action === 'select'
      ? { data: [{ ...budget, status: 'draft', budget_lines: [legacyLine, { annual_total: 250 }] }] }
      : { data: [] });
    const repo = new BudgetRepository(client);
    const result = await repo.list('biz-1', { status: 'draft' });
    expect(result[0].total_budgeted).toBe(350);
    expect(calls).toContainEqual(['budgets', 'eq', 'business_id', 'biz-1']);
    expect(calls).toContainEqual(['budgets', 'eq', 'status', 'draft']);
  });

  it('creates a draft budget and allocates its line amount into the schema monthly buckets', async () => {
    const inserted: unknown[] = [];
    const { client } = createClient((table, action, payload) => {
      if (table === 'budgets' && action === 'insert') {
        inserted.push(payload);
        return { data: { ...budget, ...(payload as object), status: 'draft', id: 'budget-new' } };
      }
      if (table === 'budget_lines' && action === 'insert') {
        inserted.push(payload);
        return { data: payload };
      }
      if (table === 'budgets') return { data: { ...budget, id: 'budget-new', status: 'draft', is_active: false } };
      if (table === 'budget_lines') return { data: [] };
      if (table === 'accounts') return { data: { id: 'income-1', business_id: 'biz-1', account_type: 'income' } };
      return { data: [] };
    });
    const repo = new BudgetRepository(client);
    const created = await repo.create('biz-1', {
      name: 'Operating plan', periodStart: '2026-01-01', periodEnd: '2026-03-31',
      lines: [{ accountId: 'income-1', amount: 1000 }],
    });
    expect(created.status).toBe('draft');
    expect(inserted[0]).toMatchObject({ fiscal_year: '2026', status: 'draft', is_active: false });
    expect(inserted[1]).toMatchObject({
      annual_total: 1000,
      m01_amount: 333.33,
      m02_amount: 333.33,
      m03_amount: 333.34,
      m04_amount: 0,
    });
  });

  it('round-trips annual totals through create, list, reopen, edit, and save', async () => {
    let storedBudget: Record<string, unknown> | null = null;
    let storedLine: Record<string, unknown> | null = null;
    const account = { id: 'income-roundtrip', business_id: 'biz-1', account_type: 'income', code: '4000', name: 'Sales' };
    const { client } = createClient((table, action, payload, calls) => {
      if (table === 'accounts') return { data: account };
      if (table === 'budgets' && action === 'insert') {
        storedBudget = {
          ...budget,
          ...(payload as Record<string, unknown>),
          id: 'budget-roundtrip',
          status: 'draft',
          is_active: false,
        };
        return { data: storedBudget };
      }
      if (table === 'budgets' && action === 'select') {
        const selectCall = [...calls].reverse().find(([calledTable, method]) => calledTable === 'budgets' && method === 'select');
        const selection = selectCall?.[2];
        return {
          data: typeof selection === 'string' && selection.includes('budget_lines(')
            ? [{ ...storedBudget, budget_lines: storedLine ? [storedLine] : [] }]
            : storedBudget,
        };
      }
      if (table === 'budget_lines' && action === 'insert') {
        storedLine = {
          ...(payload as Record<string, unknown>),
          id: 'line-roundtrip',
          branch_id: null,
          department_id: null,
          created_at: '2026-01-01T00:00:00.000Z',
        };
        return { data: storedLine };
      }
      if (table === 'budget_lines' && action === 'select') {
        return { data: storedLine ? [{ ...storedLine, accounts: account }] : [] };
      }
      if (table === 'budget_lines' && action === 'update') {
        storedLine = { ...(storedLine ?? {}), ...(payload as Record<string, unknown>) };
        return { data: storedLine };
      }
      return { data: [] };
    });
    const repo = new BudgetRepository(client);

    const created = await repo.create('biz-1', {
      name: 'Round-trip plan',
      periodStart: '2026-01-01',
      periodEnd: '2026-03-31',
      lines: [{ accountId: account.id, amount: 1000 }],
    });
    expect(created.lines[0]?.annual_total).toBe(1000);
    expect((await repo.list('biz-1'))[0]?.total_budgeted).toBe(1000);
    expect((await repo.getById('biz-1', 'budget-roundtrip'))?.lines[0]?.annual_total).toBe(1000);

    const saved = await repo.updateLine('biz-1', 'budget-roundtrip', 'line-roundtrip', {
      accountId: account.id,
      amount: 1250,
    });
    expect(saved).toMatchObject({ annual_total: 1250, m01_amount: 416.66, m02_amount: 416.66, m03_amount: 416.68 });
    expect((await repo.list('biz-1'))[0]?.total_budgeted).toBe(1250);
    expect((await repo.getById('biz-1', 'budget-roundtrip'))?.lines[0]?.annual_total).toBe(1250);
  });

  it('reopens and reallocates legacy draft lines from monthly totals when annual_total is NULL', async () => {
    const legacyLine = { ...budgetLine('income-1', 'income', 100), annual_total: null };
    let lineUpdate: unknown;
    const { client } = createClient((table, action, payload) => {
      if (table === 'budgets' && action === 'update') return { data: { ...budget, status: 'draft', ...(payload as object) } };
      if (table === 'budgets') return { data: { ...budget, status: 'draft' } };
      if (table === 'budget_lines' && action === 'select') return { data: [legacyLine] };
      if (table === 'budget_lines' && action === 'update') {
        lineUpdate = payload;
        return { data: { ...legacyLine, ...(payload as object) } };
      }
      return { data: [] };
    });
    const repo = new BudgetRepository(client);

    const reopened = await repo.getById('biz-1', 'budget-1');
    expect(reopened?.lines[0]?.annual_total).toBe(1200);

    await repo.update('biz-1', 'budget-1', { periodStart: '2026-02-01', periodEnd: '2026-04-30' });
    expect(lineUpdate).toMatchObject({ annual_total: 1200, m01_amount: 400, m02_amount: 400, m03_amount: 400, m04_amount: 0 });
    const savedMonthlyTotal = ['m01_amount', 'm02_amount', 'm03_amount', 'm04_amount', 'm05_amount', 'm06_amount', 'm07_amount', 'm08_amount', 'm09_amount', 'm10_amount', 'm11_amount', 'm12_amount']
      .reduce((sum, field) => sum + Number((lineUpdate as Record<string, unknown>)[field] ?? 0), 0);
    expect(savedMonthlyTotal).toBe(1200);
  });

  it('computes normal-balance signs and excludes both sides of journal reversals', async () => {
    const lines = [budgetLine('income-1', 'income', 100), budgetLine('expense-1', 'expense', 50)];
    const journalLines = [
      journalActual('income-1', false, 250),
      journalActual('income-1', true, 50),
      journalActual('expense-1', true, 60),
      journalActual('expense-1', false, 10),
      journalActual('income-1', true, 1000, { status: 'reversed' }),
      journalActual('income-1', false, 1000, { reversalOf: 'original-entry' }),
    ].filter((line) => line.journal_entries.status === 'posted' && line.journal_entries.reversal_of === null);
    const { client, calls } = createClient((table) => {
      if (table === 'budgets') return { data: budget };
      if (table === 'budget_lines') return { data: lines };
      if (table === 'journal_lines') return { data: journalLines };
      return { data: [] };
    });
    const repo = new BudgetRepository(client);
    const rows = await repo.getBudgetVsActual('biz-1', 'budget-1', '2026-01-01', '2026-01-31');
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: 'income-1', budgeted: 100, actual: 200, variance: 100, variancePercent: 100 }),
      expect.objectContaining({ accountId: 'expense-1', budgeted: 50, actual: 50, variance: 0, variancePercent: 0 }),
    ]));
    expect(calls).toContainEqual(['journal_lines', 'eq', 'journal_entries.status', 'posted']);
    expect(calls).toContainEqual(['journal_lines', 'neq', 'journal_entries.status', 'reversed']);
    expect(calls).toContainEqual(['journal_lines', 'is', 'journal_entries.reversal_of', null]);
  });

  it('allocates same-account actuals once to the most-specific matching branch/department line', async () => {
    const accountId = 'expense-dimensions';
    const lines = [
      budgetLine(accountId, 'expense', 100, { id: 'line-branch-a-department-x', branchId: 'branch-a', departmentId: 'department-x' }),
      budgetLine(accountId, 'expense', 200, { id: 'line-branch-a', branchId: 'branch-a' }),
      budgetLine(accountId, 'expense', 300, { id: 'line-department-x', departmentId: 'department-x' }),
      budgetLine(accountId, 'expense', 400, { id: 'line-business-wide' }),
    ];
    const journalLines = [
      // A line with no own dimensions inherits both dimensions from its entry header.
      journalActual(accountId, true, 10, { headerBranchId: 'branch-a', headerDepartmentId: 'department-x' }),
      // Explicit line values take precedence over conflicting entry-header values.
      journalActual(accountId, true, 20, {
        branchId: 'branch-a', departmentId: 'department-y',
        headerBranchId: 'branch-b', headerDepartmentId: 'department-x',
      }),
      journalActual(accountId, true, 30, { branchId: 'branch-b', departmentId: 'department-x' }),
      journalActual(accountId, true, 40, { branchId: 'branch-b', departmentId: 'department-y' }),
    ];
    const { client, calls } = createClient((table) => {
      if (table === 'budgets') return { data: budget };
      if (table === 'budget_lines') return { data: lines };
      if (table === 'journal_lines') return { data: journalLines };
      return { data: [] };
    });

    const rows = await new BudgetRepository(client).getBudgetVsActual('biz-1', 'budget-1', '2026-01-01', '2026-01-31');
    expect(Object.fromEntries(rows.map((row) => [row.budgetLineId, row.actual]))).toEqual({
      'line-branch-a-department-x': 10,
      'line-branch-a': 20,
      'line-department-x': 30,
      'line-business-wide': 40,
    });
    expect(rows.reduce((sum, row) => sum + row.actual, 0)).toBe(100);
    const journalSelect = calls.find(([table, method]) => table === 'journal_lines' && method === 'select')?.[2] as string;
    expect(journalSelect).toContain('branch_id, department_id, journal_entries!inner(entry_date, status, business_id, reversal_of, branch_id, department_id)');
  });

  it('gives branch-only lines precedence over department-only lines when both match', async () => {
    const accountId = 'expense-partial-precedence';
    const lines = [
      budgetLine(accountId, 'expense', 100, { id: 'line-branch-a', branchId: 'branch-a' }),
      budgetLine(accountId, 'expense', 200, { id: 'line-department-x', departmentId: 'department-x' }),
      budgetLine(accountId, 'expense', 300, { id: 'line-business-wide' }),
    ];
    const { client } = createClient((table) => {
      if (table === 'budgets') return { data: budget };
      if (table === 'budget_lines') return { data: lines };
      if (table === 'journal_lines') return { data: [
        journalActual(accountId, true, 25, { branchId: 'branch-a', departmentId: 'department-x' }),
      ] };
      return { data: [] };
    });

    const rows = await new BudgetRepository(client).getBudgetVsActual('biz-1', 'budget-1', '2026-01-01', '2026-01-31');
    expect(Object.fromEntries(rows.map((row) => [row.budgetLineId, row.actual]))).toEqual({
      'line-branch-a': 25,
      'line-department-x': 0,
      'line-business-wide': 0,
    });
  });

  it('fails closed when equally specific budget lines both match an actual', async () => {
    const accountId = 'expense-duplicate-scope';
    const lines = [
      budgetLine(accountId, 'expense', 100, { id: 'line-branch-a-first', branchId: 'branch-a' }),
      budgetLine(accountId, 'expense', 200, { id: 'line-branch-a-second', branchId: 'branch-a' }),
    ];
    const { client } = createClient((table) => {
      if (table === 'budgets') return { data: budget };
      if (table === 'budget_lines') return { data: lines };
      if (table === 'journal_lines') return { data: [journalActual(accountId, true, 25, { branchId: 'branch-a' })] };
      return { data: [] };
    });

    await expect(new BudgetRepository(client).getBudgetVsActual('biz-1', 'budget-1', '2026-01-01', '2026-01-31'))
      .rejects.toThrow('Budget actual allocation is ambiguous');
  });

  it('rolls up income, expenses, and net variance', async () => {
    const lines = [budgetLine('income-1', 'income', 100), budgetLine('expense-1', 'expense', 50)];
    const { client } = createClient((table) => {
      if (table === 'budgets') return { data: budget };
      if (table === 'budget_lines') return { data: lines };
      if (table === 'journal_lines') return { data: [
        journalActual('income-1', false, 250),
        journalActual('expense-1', true, 70),
      ] };
      return { data: [] };
    });
    const summary = await new BudgetRepository(client).getVarianceSummary('biz-1', 'budget-1', '2026-01-01', '2026-01-31');
    expect(summary).toMatchObject({
      incomeBudgeted: 100, incomeActual: 250, incomeVariance: 150,
      expenseBudgeted: 50, expenseActual: 70, expenseVariance: 20,
      netBudgeted: 50, netActual: 180, netVariance: 130,
    });
  });

  it('allows only draft-to-active and active-to-closed status changes', async () => {
    let updated: unknown;
    const { client } = createClient((table, action, payload) => {
      if (table === 'budgets' && action === 'update') {
        updated = payload;
        return { data: { ...budget, status: 'closed', is_active: false } };
      }
      return { data: budget };
    });
    const result = await new BudgetRepository(client).setBudgetStatus('biz-1', 'budget-1', 'closed');
    expect(result.status).toBe('closed');
    expect(updated).toEqual({ status: 'closed', is_active: false });
  });
});
