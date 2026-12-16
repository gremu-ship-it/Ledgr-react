import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Row, InsertDto } from '../types/database';
import { BaseRepository } from './BaseRepository';
import { toRepositoryError } from '../errors/RepositoryError';
import { fetchAllRows } from '@/lib/paginateQuery';
import { expenseStatusFromAmounts } from '@/lib/paymentStatus';
import { createLogger } from '@/lib/logger';
import { roundMoney } from '@/services/inventoryValuation';

const log = createLogger('ExpenseRepository');

export type OutstandingExpense = Pick<
  Row<'expenses'>,
  | 'id'
  | 'expense_number'
  | 'status'
  | 'due_date'
  | 'expense_date'
  | 'total_amount'
  | 'amount_paid'
  | 'functional_amount'
  | 'functional_currency'
  | 'exchange_rate'
>;

/**
 * Expense statuses that can never be owed.
 *
 * Deliberately does NOT include `draft`. A bill saved in the Expense Builder
 * posts its journal entry — DR Inventory / CR Trade Creditors — immediately,
 * so the liability is real the moment the bill exists, whatever its status
 * says. Bills used to be written as `draft` and this filter excluded drafts,
 * so every bill recorded through the app silently vanished from the payables
 * summary: a MK 4,000,000 supplier bill moved the ledger and showed nothing on
 * the dashboard. Bills are now saved as `approved`, and drafts are counted too
 * so any pre-existing draft bill (or one written by an older client) still
 * appears instead of disappearing.
 *
 * The settled case is handled by the amount comparison, not by status, so a
 * partially paid bill of any status still reports its balance.
 */
const UNSETTLED_EXPENSE_STATUSES = ['void', 'rejected', 'cancelled'] as const;

export interface ExpenseWithLines {
  expense: Row<'expenses'>;
  lines: Row<'expense_lines'>[];
}

/** A previously recorded bill that appears to describe the same purchase. */
export interface PossibleDuplicateExpense {
  id: string;
  expense_number: string;
  expense_date: string;
  total_amount: number;
  status: string;
  contact_id: string | null;
}

/**
 * Two stock lines describe the same goods when the product and the unit cost
 * agree and only the ordering differs. Quantities are compared after summing
 * per product, so one line of 1,100 matches two lines of 550 and 550 — that is
 * the same purchase described two ways, which is exactly what needs catching.
 *
 * Rounding is applied per product so `3636.3636` and `3636.36` on the same
 * line are not treated as a different purchase.
 */
function normaliseStockLines(
  lines: { productId: string | null; quantity: number; unitPrice: number }[],
): { productId: string; quantity: number; unitPrice: number }[] {
  const byProduct = new Map<string, { quantity: number; unitPrice: number }>();
  for (const line of lines) {
    if (!line.productId) continue;
    const quantity = Math.abs(Number(line.quantity) || 0);
    if (quantity === 0) continue;
    const existing = byProduct.get(line.productId);
    byProduct.set(line.productId, {
      quantity: roundMoney((existing?.quantity ?? 0) + quantity),
      // Keep the first unit cost seen; a summed quantity cannot be priced
      // meaningfully once lines disagree, and that case already fails below.
      unitPrice: existing?.unitPrice ?? roundMoney(Number(line.unitPrice) || 0),
    });
  }
  return Array.from(byProduct.entries())
    .map(([productId, value]) => ({ productId, ...value }))
    .sort((a, b) => a.productId.localeCompare(b.productId));
}

function sameStockLines(
  a: { productId: string; quantity: number; unitPrice: number }[],
  b: { productId: string; quantity: number; unitPrice: number }[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((line, index) =>
    line.productId === b[index].productId
    && Math.abs(line.quantity - b[index].quantity) < 0.005
    && Math.abs(line.unitPrice - b[index].unitPrice) < 0.01);
}

export interface ExpenseListPage {
  rows: Row<'expenses'>[];
  /** Opaque cursor the caller passes back to fetch the next page. null when no more pages. */
  nextCursor: { date: string; id: string } | null;
}

export class ExpenseRepository extends BaseRepository<'expenses'> {
  constructor(client: SupabaseClient<Database>) {
    super(client, 'expenses');
  }

  // Column-trimmed projection shared between the "first 500 recent" loader
  // and the paginated list loader. Keeping the select in one place avoids
  // drift (one path accidentally pulling select('*') and defeating the
  // payload-size win).
  private static readonly LIST_SELECT =
    'id, expense_number, expense_type, status, expense_date, currency, ' +
    'total_amount, amount_paid, reference, notes, branch_id, department_id, ' +
    'journal_entry_id, created_at';

  /**
   * Keyset (cursor-based) pagination for the expense list.
   *
   * WHY keyset and not OFFSET/LIMIT: with offset pagination Postgres still
   * has to walk past all skipped rows inside the index — acceptable at
   * page 2, terrible at page 20 on a 50k-row table. Keyset pagination
   * issues a simple `(date, id) < (cursor_date, cursor_id)` range scan on
   * the `idx_ledgr_expenses_live_recent` partial index, which is O(page)
   * regardless of how deep into the history the user scrolls.
   *
   * Cursor is (expense_date, id) rather than date alone because dates are
   * not unique — adding id as a tiebreaker keeps the ordering stable when
   * multiple expenses share a date, and prevents rows from being skipped
   * or duplicated across page boundaries.
   *
   * @param businessId  tenant
   * @param options.status    optional status filter (still applied server-side)
   * @param options.cursor    cursor from the previous page; undefined = first page
   * @param options.pageSize  rows per page (default 50, hard-capped at 200)
   */
  async listPage(
    businessId: string,
    options: {
      status?: string;
      cursor?: { date: string; id: string } | null;
      pageSize?: number;
    } = {},
  ): Promise<ExpenseListPage> {
    const pageSize = Math.max(1, Math.min(options.pageSize ?? 50, 200));
    // Fetch pageSize+1 so we can tell whether another page exists without
    // a separate COUNT(*) query (counts on large tables are expensive).
    const fetchSize = pageSize + 1;

    let query = this.client
      .from('expenses')
      .select(ExpenseRepository.LIST_SELECT)
      .eq('business_id', businessId)
      .is('deleted_at', null);

    if (options.status) query = query.eq('status', options.status);

    if (options.cursor) {
      // Seek past the cursor: strictly earlier (date, id) tuple.
      // Postgres supports row-value comparisons which map perfectly to
      // the (business_id, expense_date desc, id desc) index ordering.
      query = query.or(
        `expense_date.lt.${options.cursor.date},` +
        `and(expense_date.eq.${options.cursor.date},id.lt.${options.cursor.id})`,
      );
    }

    const { data, error } = await query
      .order('expense_date', { ascending: false })
      .order('id', { ascending: false })
      .limit(fetchSize);

    if (error) throw toRepositoryError('expenses', error);

    const all = (data ?? []) as unknown as Row<'expenses'>[];
    const hasMore = all.length > pageSize;
    const rows = hasMore ? all.slice(0, pageSize) : all;
    const last = rows[rows.length - 1];
    const nextCursor = hasMore && last
      ? { date: last.expense_date, id: last.id }
      : null;

    return { rows, nextCursor };
  }

  /**
   * Fetch recent expenses for a business (drop-downs, sidebar widgets,
   * contact-page totals). Returns up to `limit` rows, newest first,
   * column-trimmed. For the main list view use listPage() instead.
   */
  async findByBusiness(businessId: string, status?: string, limit?: number): Promise<Row<'expenses'>[]> {
    const LATEST_LIMIT = 500;
    const cap = Math.max(1, Math.min(limit ?? LATEST_LIMIT, 2000));
    let query = this.client
      .from('expenses')
      .select(ExpenseRepository.LIST_SELECT)
      .eq('business_id', businessId)
      .is('deleted_at', null);

    if (status) query = query.eq('status', status);

    const { data, error } = await query
      .order('expense_date', { ascending: false })
      .order('id', { ascending: false })
      .limit(cap);
    if (error) throw toRepositoryError('expenses', error);
    return (data ?? []) as unknown as Row<'expenses'>[];
  }

  /**
   * Fetch unpaid expenses for the dashboard AP summary. Use a
   * column-trimmed projection and page past PostgREST's default row cap so the
   * total is not silently truncated for larger businesses.
   *
   * Includes `draft` (see UNSETTLED_EXPENSE_STATUSES): a draft bill has already
   * credited Trade Creditors, so excluding it hid real money owed.
   */
  async findOutstanding(businessId: string): Promise<OutstandingExpense[]> {
    const query = this.client
      .from('expenses')
      .select('id, expense_number, status, due_date, expense_date, total_amount, amount_paid, functional_amount, functional_currency, exchange_rate')
      .eq('business_id', businessId)
      .is('deleted_at', null)
      .not('status', 'in', `(${[...UNSETTLED_EXPENSE_STATUSES, 'paid'].join(',')})`);

    try {
      const rows = await fetchAllRows<OutstandingExpense>(query);
      return rows.filter((row) => Number(row.total_amount) > Number(row.amount_paid));
    } catch (error) {
      throw toRepositoryError('expenses', error);
    }
  }

  /**
   * Fetch expenses for a business within a date range.
   */
  async findByDateRange(
    businessId: string,
    fromDate: string,
    toDate: string,
  ): Promise<Row<'expenses'>[]> {
    const { data, error } = await this.client
      .from('expenses')
      .select('*')
      .eq('business_id', businessId)
      .gte('expense_date', fromDate)
      .lte('expense_date', toDate)
      .is('deleted_at', null)
      .order('expense_date', { ascending: false });

    if (error) throw toRepositoryError('expenses', error);
    return data ?? [];
  }

  /**
   * Create an expense together with its line items in one operation.
   * Rolls back the header if line insertion fails.
   */
  async createWithLines(
    expense: InsertDto<'expenses'>,
    lines: Omit<InsertDto<'expense_lines'>, 'expense_id' | 'business_id'>[],
    clientKey?: string,
  ): Promise<ExpenseWithLines> {
    // Idempotency for offline sync retries: return the existing expense if
    // this client_key was already committed, rather than duplicating it.
    if (clientKey) {
      const existing = await this.findByClientKey(expense.business_id, clientKey);
      if (existing) {
        const { data: existingLines } = await this.client
          .from('expense_lines')
          .select('*')
          .eq('expense_id', existing.id)
          .eq('business_id', existing.business_id)
          .order('line_number', { ascending: true });
        return { expense: existing, lines: existingLines ?? [] };
      }
    }

    const header: InsertDto<'expenses'> = clientKey
      ? ({ ...expense, client_key: clientKey } as InsertDto<'expenses'>)
      : expense;

    const createdExpense = await this.create(header);

    const lineRows: InsertDto<'expense_lines'>[] = lines.map((line) => ({
      ...line,
      expense_id: createdExpense.id,
      business_id: createdExpense.business_id,
    }));

    const { data, error } = await this.client
      .from('expense_lines')
      .insert(lineRows as never)
      .select('*');

    if (error) {
      await this.client.from('expenses').delete().eq('id', createdExpense.id);
      throw toRepositoryError('expenses', error);
    }

    return { expense: createdExpense, lines: data ?? [] };
  }

  /**
   * Record a payment against an expense ATOMICALLY (IC 2026-09-25 P6).
   *
   * One call to `record_expense_payment`: authorisation, expense lock,
   * validation (amount > 0, not void, no overpayment), payment insert,
   * amount_paid and the keyed settlement journal commit or roll back
   * together. A retry with the same key returns the committed payment.
   */
  async recordPayment(
    payment: InsertDto<'expense_payments'>,
    clientKey?: string,
  ): Promise<{ payment: Row<'expense_payments'>; expense: Row<'expenses'>; journalEntryId?: string | null; idempotent?: boolean }> {
    const key = clientKey ?? crypto.randomUUID();
    const { data, error } = await (this.client as unknown as {
      rpc: (fn: 'record_expense_payment', args: { p_payment: InsertDto<'expense_payments'>; p_client_key: string }) =>
        Promise<{ data: { payment: Row<'expense_payments'>; expense: Row<'expenses'>; journal_entry_id: string | null; idempotent: boolean } | null; error: { code?: string; message?: string } | null }>;
    }).rpc('record_expense_payment', { p_payment: payment, p_client_key: key });

    if (error) throw toRepositoryError('expense_payments', error);
    if (!data?.payment || !data.expense) {
      throw toRepositoryError('expense_payments', { message: 'Payment command returned no result; the payment was not confirmed.' });
    }
    return { payment: data.payment, expense: data.expense, journalEntryId: data.journal_entry_id, idempotent: data.idempotent };
  }

  /**
   * Clear goods received not invoiced against the bill that covers the goods.
   *
   * Every stock receipt credits 2114 GRNI and nothing ever debited it, so the
   * liability could only grow (55,710,671 in one business by 2026-11-24). This
   * calls `clear_grni_on_supplier_bill`, which posts DR 2114 / CR 1141 for the
   * value the bill actually capitalised into stock, and refuses:
   *
   *   - a bill whose lines received no stock (an ordinary expense — nothing on
   *     2114 to clear),
   *   - a bill already cleared at this amount (idempotent, not an error),
   *   - any amount exceeding the GRNI actually accrued.
   *
   * The command is keyed on (bill, amount), so a retry resumes rather than
   * double-posting. `idempotent: true` means it had already been run.
   */
  async clearGrniForBill(
    expenseId: string,
    clearedBy?: string | null,
  ): Promise<{ entryId: string; amount: number; idempotent: boolean }> {
    const { data, error } = await (this.client as unknown as {
      rpc: (fn: 'clear_grni_on_supplier_bill', args: { p_expense_id: string; p_cleared_by: string | null }) =>
        Promise<{ data: { entry_id: string; amount: number; idempotent: boolean } | null; error: { code?: string; message?: string } | null }>;
    }).rpc('clear_grni_on_supplier_bill', {
      p_expense_id: expenseId,
      p_cleared_by: clearedBy ?? null,
    });

    if (error) throw toRepositoryError('expenses', error);
    if (!data) {
      throw toRepositoryError('expenses', {
        message: 'Goods received not invoiced was not cleared; the command returned no result.',
      });
    }
    return {
      entryId: data.entry_id,
      amount: Number(data.amount),
      idempotent: Boolean(data.idempotent),
    };
  }

  /**
   * Record a payment against a bill and move the bill's status with it.
   *
   * `recordPayment` above is the atomic server command and does everything
   * financial: the payment row, `amount_paid`, the DR Trade Creditors /
   * CR Cash settlement entry, and the overpayment guard — all under one lock.
   * What it deliberately does NOT do is touch `expenses.status` (see the
   * header of 20261011000002: "Expense status is untouched (parity with the
   * old path)"). That left a bill sitting on `draft` no matter how much had
   * been paid against it, so the payables summary and the expense list both
   * kept describing it as an untouched draft.
   *
   * This wrapper keeps the command as the source of financial truth and adds
   * the one thing the UI needs: the status catches up with the amounts.
   * Status is derived from the amounts the command returned, so it can never
   * disagree with `amount_paid`.
   *
   * The status write happens AFTER the payment has committed, and it is
   * best-effort on purpose: a bill in a closed accounting period is guarded by
   * `trg_aa_period_lock`, so writing its status would throw even though the
   * money has already moved and `amount_paid` is already correct. Failing the
   * call there would show the user an error for a payment that succeeded —
   * far worse than a stale status on a settled bill, which the payables
   * surfaces do not depend on (they read the balance from the amounts).
   */
  async recordPaymentForBill(
    payment: InsertDto<'expense_payments'>,
    clientKey?: string,
  ): Promise<{ payment: Row<'expense_payments'>; expense: Row<'expenses'>; journalEntryId?: string | null }> {
    const result = await this.recordPayment(payment, clientKey);

    const total = Number(result.expense.total_amount);
    const paid = Number(result.expense.amount_paid);
    const nextStatus = expenseStatusFromAmounts(total, paid);

    if (result.expense.status === 'void') {
      // The command refuses a payment on a void document, so this is defensive
      // only — never resurrect a voided bill through a status write.
      return result;
    }

    if (result.expense.status === nextStatus) return result;

    const { data, error } = await this.client
      .from('expenses')
      .update({ status: nextStatus } as never)
      .eq('id', result.expense.id)
      .eq('business_id', result.expense.business_id)
      .select('*')
      .single();

    if (error) {
      log.warn('Bill payment recorded but its status could not be updated', {
        expenseId: result.expense.id,
        attemptedStatus: nextStatus,
        message: error.message,
      });
      return { ...result, expense: { ...result.expense, status: nextStatus } };
    }

    return {
      ...result,
      expense: (data as Row<'expenses'>) ?? { ...result.expense, status: nextStatus },
    };
  }

  /**
   * Idempotency lookup: find an expense previously created under a client_key.
   *
   * Public because the plan-limit guard asks whether a retried save is a replay
   * of a document that already committed before it refuses the save (see
   * `UsageService.assertCanCreateDocument`).
   */
  async findByClientKey(businessId: string, clientKey: string): Promise<Row<'expenses'> | null> {
    const { data, error } = await this.client
      .from('expenses')
      .select('*')
      .eq('business_id', businessId)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- client_key added by migration 20260813000003, not yet in generated types
      .eq('client_key' as any, clientKey)
      .maybeSingle();
    if (error) throw toRepositoryError('expenses', error);
    return (data as Row<'expenses'> | null) ?? null;
  }

  /**
   * Finds a previously recorded bill that describes the same purchase as the
   * one about to be saved.
   *
   * Why this exists: re-entering a bill is how a reversed purchase comes back
   * as a second expense. A prior bill was reversed and a replacement bill was then entered
   * with the *same* supplier, quantity, unit cost, branch and document date —
   * a deliberate back-date — and nothing stopped it. The duplicate cost
   * 4,000,000 of inventory and left a phantom 1,500,000 creditor behind.
   *
   * The construction matcher already refuses a bill that has moved stock, but
   * that only applies to construction bills. Every other bill was unguarded:
   * `expenses.reference` (the supplier's own invoice number) is nullable, and
   * both of these bills had it empty, so reference matching had nothing to
   * work with.
   *
   * So this matches on content the user cannot easily avoid supplying — the
   * supplier, the total, the expense date and the stock lines — and returns
   * every bill it finds. It is a *warning*, not a constraint: two identical
   * loads on the same day from the same supplier is a legitimate purchase, and
   * blocking it outright would be worse than letting the user confirm it.
   *
   * Reversed and voided bills are included on purpose. Re-recreating a bill
   * that someone deliberately reversed is the exact case that needs flagging.
   */
  async findPossibleDuplicates(
    businessId: string,
    candidate: {
      contactId: string | null;
      totalAmount: number;
      expenseDate: string;
      lines: { productId: string | null; quantity: number; unitPrice: number }[];
    },
  ): Promise<PossibleDuplicateExpense[]> {
    // A blank supplier or a blank date means the caller cannot describe the
    // purchase precisely enough to judge, and a wildcard match would flag
    // every other unsupplied bill. Nothing to compare.
    if (!candidate.expenseDate) return [];

    let query = this.client
      .from('expenses')
      .select('id, expense_number, expense_date, total_amount, status, contact_id')
      .eq('business_id', businessId)
      .is('deleted_at', null)
      .eq('expense_date', candidate.expenseDate)
      // Money is numeric(15,2); compare at the same precision so float dust
      // does not hide a genuine match.
      .eq('total_amount', roundMoney(candidate.totalAmount));

    query = candidate.contactId
      ? query.eq('contact_id', candidate.contactId)
      : query.is('contact_id', null);

    const { data, error } = await query.limit(10);
    if (error) throw toRepositoryError('expenses', error);
    const rows = (data as PossibleDuplicateExpense[]) ?? [];
    if (rows.length === 0) return [];

    // Confirm the stock actually matches. Same total with different goods is
    // two different purchases, and warning about it would train the user to
    // click through the dialog without reading it.
    const wanted = normaliseStockLines(candidate.lines);
    if (wanted.length === 0) return rows;

    const { data: lineRows, error: lineError } = await this.client
      .from('expense_lines')
      .select('expense_id, product_id, quantity, unit_price')
      .eq('business_id', businessId)
      .in('expense_id', rows.map((r) => r.id));
    if (lineError) throw toRepositoryError('expense_lines', lineError);

    const byExpense = new Map<string, { productId: string | null; quantity: number; unitPrice: number }[]>();
    for (const line of (lineRows ?? []) as {
      expense_id: string; product_id: string | null; quantity: number; unit_price: number;
    }[]) {
      const bucket = byExpense.get(line.expense_id) ?? [];
      bucket.push({ productId: line.product_id, quantity: line.quantity, unitPrice: line.unit_price });
      byExpense.set(line.expense_id, bucket);
    }

    return rows.filter((row) => sameStockLines(wanted, normaliseStockLines(byExpense.get(row.id) ?? [])));
  }

  /**
   * Fetch all payments recorded against an expense.
   *
   * FIX [#5 Missing business_id tenant filtering]:
   * Previous version queried by `expense_id` alone. `expense_payments.business_id`
   * is NOT NULL in the schema. Added `businessId` parameter.
   */
  async findPayments(businessId: string, expenseId: string): Promise<Row<'expense_payments'>[]> {
    const { data, error } = await this.client
      .from('expense_payments')
      .select('*')
      .eq('business_id', businessId) // FIX: tenant-scope
      .eq('expense_id', expenseId)
      .order('payment_date', { ascending: false });

    if (error) throw toRepositoryError('expense_payments', error);
    return data ?? [];
  }
}