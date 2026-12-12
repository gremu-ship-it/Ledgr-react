import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Row, InsertDto } from '../types/database';
import type { Json } from '../types/database.generated';
import { BaseRepository } from './BaseRepository';
import { ValidationError, toRepositoryError } from '../errors/RepositoryError';
import { createLogger } from '@/lib/logger';
import { checkAuditWrite } from '@/services/auditWriteGuard';
import { paymentStatusFromAmounts } from '@/lib/paymentStatus';
import { reverseStockBroughtInByDocument, type StockReversalResult } from '@/services/voidStockReversal';

const log = createLogger('JournalRepository');

export interface JournalEntryWithLines {
  entry: Row<'journal_entries'>;
  lines: Row<'journal_lines'>[];
}

/**
 * What a reversal did beyond the ledger.
 *
 * `stockReversal` is reported rather than thrown because unwinding stock is a
 * best-effort companion to the reversal: the entry and its source document are
 * already void by the time it runs, so a failure must surface as a warning on
 * a successful reversal, not as an error that suggests nothing happened.
 */
export interface JournalReversalResult extends JournalEntryWithLines {
  stockReversal: StockReversalResult;
}

const EMPTY_STOCK_REVERSAL: StockReversalResult = {
  movementsReversed: 0,
  quantityReversed: 0,
  valueReversed: 0,
  recorded: false,
};

export class JournalRepository extends BaseRepository<'journal_entries'> {
  constructor(client: SupabaseClient<Database>) {
    super(client, 'journal_entries');
  }

  /**
   * Fetch a journal entry along with all of its lines.
   *
   * FIX [#5 Missing business_id tenant filtering]:
   * Previous version queried `journal_lines` by `journal_entry_id` only.
   * `journal_lines.business_id` is NOT NULL in the schema. Added explicit
   * `business_id` filter using the parent entry's business_id.
   */
  async findByIdWithLines(id: string): Promise<JournalEntryWithLines> {
    const entry = await this.findById(id);

    const { data, error } = await this.client
      .from('journal_lines')
      .select('*')
      .eq('journal_entry_id', id)
      .eq('business_id', entry.business_id) // FIX: tenant-scope
      .order('line_number', { ascending: true });

    if (error) throw toRepositoryError('journal_entries', error);
    return { entry, lines: data ?? [] };
  }

  /**
   * Returns the server's read-only lifecycle classification for a journal.
   *
   * The browser deliberately receives only this boolean. Invoice, supplier
   * bill, payment, header-link, and posting-key rules remain in the database,
   * where reverse_journal_entry still enforces them at write time.
   */
  async isDocumentControlled(id: string): Promise<boolean> {
    // The migration has not been reflected into generated Supabase types yet.
    // Keep the untyped boundary narrow and retain normal repository errors.
    const rpc = this.client.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data, error } = await rpc('is_journal_entry_document_controlled', {
      p_journal_entry_id: id,
    });

    if (error) throw toRepositoryError('journal_entries', error);
    if (typeof data !== 'boolean') {
      throw new ValidationError(
        'journal_entries',
        'Document-control eligibility command returned no result.',
      );
    }
    return data;
  }

  /**
   * Find the entry a keyed posting already made, if any.
   *
   * Posting functions are retried (a lost response, a queue replay, a
   * `retryNonCritical` second attempt), so each one writes a deterministic
   * `posting_key` and asks here before inserting. A hit means the entry is
   * already posted — or was left as a draft by a crash between insert and
   * post — and the caller must resume it rather than create a second one.
   *
   * Backed by the partial unique index `journal_entries_posting_key_uidx`
   * (migration 20260921000000), which also rejects a duplicate insert when
   * two attempts race past this lookup.
   */
  async findByPostingKey(
    businessId: string,
    postingKey: string,
  ): Promise<Row<'journal_entries'> | null> {
    const { data, error } = await this.client
      .from('journal_entries')
      .select('*')
      .eq('business_id', businessId)
      .eq('posting_key', postingKey)
      .maybeSingle();
    if (error) throw toRepositoryError('journal_entries', error);
    return data ?? null;
  }

  /**
   * Fetch all journal entries for a business within a date range.
   */
  async findByBusinessAndDateRange(
    businessId: string,
    fromDate: string,
    toDate: string,
  ): Promise<Row<'journal_entries'>[]> {
    const { data, error } = await this.client
      .from('journal_entries')
      .select('*')
      .eq('business_id', businessId)
      .gte('entry_date', fromDate)
      .lte('entry_date', toDate)
      .order('entry_date', { ascending: false });

    if (error) throw toRepositoryError('journal_entries', error);
    return data ?? [];
  }

  /**
   * Create a balanced journal entry with its lines in one operation.
   *
   * FIX [#7 Accounting/IFRS logic — balance check uses wrong field]:
   * Previous version used `amount_base ?? amount` for the balance check.
   * Schema states: "amount_base stores the MWK-equivalent for multi-currency
   * entries." Balancing MUST use `amount_base` (functional currency) only.
   * Falling back to `amount` would compare, e.g., USD debits against MWK
   * credits — a balance check that passes when it should fail.
   * `amount_base` is NOT NULL in the schema, so no fallback is needed.
   *
   * The DB also enforces this via a DEFERRED trigger, but the application-
   * layer check provides a cleaner error message before the round-trip.
   */
  async createBalancedEntry(
    entry: InsertDto<'journal_entries'>,
    lines: Omit<InsertDto<'journal_lines'>, 'journal_entry_id' | 'business_id'>[],
  ): Promise<JournalEntryWithLines> {
    if (lines.length < 2) {
      throw new ValidationError(
        'journal_entries',
        'A journal entry requires at least two lines.',
      );
    }

    // FIX: use amount_base exclusively — it is the MWK functional-currency
    // amount and is NOT NULL, so no fallback to `amount` is needed or safe.
    const totalDebits = lines
      .filter((l) => l.is_debit)
      .reduce((sum, l) => sum + Number(l.amount_base), 0);

    const totalCredits = lines
      .filter((l) => !l.is_debit)
      .reduce((sum, l) => sum + Number(l.amount_base), 0);

    if (Math.abs(totalDebits - totalCredits) > 0.005) {
      throw new ValidationError(
        'journal_entries',
        `Journal entry does not balance in functional currency: ` +
        `debits ${totalDebits.toFixed(2)} ≠ credits ${totalCredits.toFixed(2)}.`,
      );
    }

    // The ledger is command-only for every application role
    // (`journal_entries_command_insert` is `WITH CHECK (false)`), so a client
    // insert is refused no matter who is signed in — the "new row violates
    // row-level security policy for table \"journal_entries\"" error. The
    // SECURITY DEFINER command re-checks authority, balance, accounts and the
    // period lock, and is the only client-reachable write path.
    const { data: entryId, error } = await this.client.rpc('post_financial_journal', {
      p_business_id: entry.business_id,
      p_entry_date: entry.entry_date,
      p_description: entry.description,
      p_reference: entry.reference ?? null,
      p_source_type: entry.source_type ?? 'manual',
      p_source_id: entry.source_id ?? null,
      p_lines: lines.map((line) => ({
        account_id: line.account_id,
        is_debit: line.is_debit,
        amount: Number(line.amount),
        amount_base: Number(line.amount_base),
        description: line.description ?? null,
        tax_code: line.tax_code ?? 'none',
        tax_amount: Number(line.tax_amount ?? 0),
        // Payroll (and any other dimensioned journal) supplies a line-level
        // branch/department. The command validates both against the tenant
        // before inserting, so a dimension cannot leak across businesses.
        branch_id: line.branch_id ?? null,
        department_id: line.department_id ?? null,
      })) as unknown as Json,
      p_currency: entry.currency ?? null,
      p_exchange_rate: entry.exchange_rate ?? null,
      p_branch_id: entry.branch_id ?? null,
      p_department_id: entry.department_id ?? null,
      // Header drafts stay drafts: posting is an explicit, auditable transition.
      p_status: 'draft',
      p_entry_number: entry.entry_number ?? null,
      p_posting_key: entry.posting_key ?? null,
    });

    if (error) throw toRepositoryError('journal_entries', error);
    if (!entryId) {
      throw new ValidationError('journal_entries', 'The posting command returned no journal entry.');
    }

    return this.findByIdWithLines(entryId as string);
  }

  /**
   * Mark a draft journal entry as posted.
   *
   * FIX [#7 Accounting/IFRS logic — posting immutability]:
   * Schema states: "A posted entry is IMMUTABLE. To correct a posted entry,
   * create a new reversal entry." The previous version applied the status
   * update unconditionally — it would silently re-post an already-posted
   * or reversed entry.
   *
   * Fixed: reads the current status first and throws a `ValidationError`
   * if the entry is not in `draft` status.
   *
   * @param id - The journal entry id.
   * @param postedBy - The authenticated user's id.
   * @throws {ValidationError} If the entry is not in `draft` status.
   * @throws {NotFoundError} If no entry with the given id exists.
   */
  async post(id: string, postedBy: string | null): Promise<Row<'journal_entries'>> {
    // The draft→posted transition is a command too: the command-only UPDATE
    // policy refuses a direct `update journal_entries set status='posted'`, and
    // the server is where the "only a draft may be posted" rule belongs because
    // it holds the row lock. Period locks (trg_aa_period_lock) fire here.
    const { error } = await this.client.rpc('post_draft_financial_journal', {
      p_entry_id: id,
      p_posted_by: postedBy,
    });

    if (error) throw toRepositoryError('journal_entries', error);

    return this.findById(id);
  }

  /**
   * Create a reversal journal entry for a posted entry.
   *
   * Creates a new journal entry with all debit/credit sides swapped,
   * sets `reversal_of` on the new entry, and sets `reversed_by` on the
   * original — maintaining the immutability of the original posted entry.
   *
   * Schema: `reversal_of uuid FK journal_entries`, `reversed_by uuid FK journal_entries`.
   *
   * FIX [Auto-void linked source on reversal]:
   * Reversing a journal entry only ever affected the ledger — the source
   * invoice/expense/payroll run kept whatever status it had (e.g. 'paid'),
   * so it kept counting in dashboard and report totals even though its
   * ledger effect had been fully reversed. Reversal in this app's model
   * means "this whole transaction was wrong," so the linked source record
   * is now automatically voided as part of the reversal. This is a
   * deliberate behavioural change: reversing either the recognition or
   * the settlement half of an invoice/expense now voids the whole source
   * record, not just the reversed entry.
   *
   * Both IncomeRepository.getTotals() and useMonthlyExpenses/
   * useMonthlyExpenseVat already exclude status = 'void', so voiding the
   * source record alone is sufficient to correct dashboard and report
   * totals — no changes needed in those files.
   *
   * @param originalId - The id of the posted entry to reverse.
   * @param entryNumber - The entry number for the new reversal entry.
   * @param reversalDate - The date of the reversal (ISO `YYYY-MM-DD`).
   * @param postedBy - The authenticated user's id.
   * @param reason - Required explanation, written to the audit log.
   */
  async reverse(
    originalId: string,
    entryNumber: string,
    reversalDate: string,
    postedBy: string,
    reason: string,
  ): Promise<JournalReversalResult> {
    if (!reason || !reason.trim()) {
      throw new ValidationError(
        'journal_entries',
        'A reason is required to reverse a journal entry.',
      );
    }

    const original = await this.findById(originalId);

    if (original.status !== 'posted') {
      throw new ValidationError(
        'journal_entries',
        `Cannot reverse journal entry ${originalId}: status is '${original.status}'. ` +
        `Only 'posted' entries can be reversed.`,
      );
    }

    if (original.reversed_by) {
      throw new ValidationError(
        'journal_entries',
        `Journal entry ${originalId} has already been reversed by ${original.reversed_by}.`,
      );
    }

    // Reversals are final: an entry that is itself a reversal cannot be
    // reversed again.
    if (original.reversal_of) {
      throw new ValidationError(
        'journal_entries',
        `Journal entry ${originalId} is itself a reversal entry and cannot be reversed again.`,
      );
    }

    // Journal DML is command-only under RLS. Perform creation, line copying,
    // posting, and marking the original as reversed in one authorized RPC.
    const rpc = this.client.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data: reversalResult, error: reversalError } = await rpc('reverse_journal_entry', {
      p_original_id: originalId,
      p_entry_number: entryNumber,
      p_reversal_date: reversalDate,
      p_reason: reason.trim(),
    });
    if (reversalError) throw toRepositoryError('journal_entries', reversalError);

    const result = reversalResult as { reversalJournalEntryId?: string } | null;
    const reversalEntryId = result?.reversalJournalEntryId;
    if (!reversalEntryId) {
      throw new ValidationError('journal_entries', 'Reversal command returned no journal entry id.');
    }
    const { entry: postedReversal, lines: reversalLines } = await this.findByIdWithLines(reversalEntryId);

    // Check if reversing an invoice payment
    const { data: invPayment } = await this.client
      .from('invoice_payments')
      .select('*')
      .eq('journal_entry_id', originalId)
      .maybeSingle();

    if (invPayment) {
      await this.backOutPayment({
        table: 'invoices',
        parentId: invPayment.invoice_id,
        paymentId: invPayment.id,
        amount: Number(invPayment.amount),
        nextStatus: (totalAmount, amountPaid) => paymentStatusFromAmounts(totalAmount, amountPaid),
      });
    }

    // Check if reversing an expense payment
    const { data: expPayment } = await this.client
      .from('expense_payments')
      .select('*')
      .eq('journal_entry_id', originalId)
      .maybeSingle();

    if (expPayment) {
      await this.backOutPayment({
        table: 'expenses',
        parentId: expPayment.expense_id,
        paymentId: expPayment.id,
        amount: Number(expPayment.amount),
        // An expense that loses its payment returns to the approved-but-
        // unpaid state (expense status model is draft → approved → paid).
        nextStatus: () => 'approved',
      });
    }

    // FIX: Auto-void the source record when its journal entry is reversed.
    // A reversal means "this whole transaction was wrong" — so the linked
    // invoice/expense/payroll run must be voided too, otherwise it keeps
    // counting in dashboard/report totals even though its ledger effect
    // has been fully reversed.
    let stockReversal: StockReversalResult = EMPTY_STOCK_REVERSAL;
    if (!invPayment && !expPayment && original.source_id && original.source_type && original.source_type !== 'reversal') {
      await this.voidSourceRecord(original.source_type, original.source_id, postedBy, reason);
      // Voiding the ledger side alone leaves any stock the document brought in
      // sitting in inventory_balances (production: EXP-0478, 1,100 bags). Give
      // it back so the subledger matches the entry we just reversed.
      stockReversal = await this.reverseStockForVoidedSource({
        businessId: original.business_id,
        sourceType: original.source_type,
        sourceId: original.source_id,
        reference: original.entry_number,
        reason,
        createdBy: postedBy,
        reversalDate,
      });
    }

    await this.writeAuditLog({
      business_id: original.business_id,
      user_id: postedBy,
      event_type: 'journal_entry_reversed',
      resource_type: 'journal_entries',
      resource_id: originalId,
      resource_ref: original.entry_number,
      old_values: { status: original.status },
      new_values: { reversed_by: reversalEntryId, reversal_entry_number: entryNumber },
      notes: reason,
    });

    return { entry: postedReversal, lines: reversalLines, stockReversal };
  }

  /**
   * Back out a single recorded payment during journal reversal.
   *
   * FIX [payment reversal regression — C-02]:
   * The previous inline version called `increment_amount_paid` with a NEGATIVE
   * amount while the RPC rejected `p_amount <= 0`, and it discarded the RPC
   * error object — so the decrement silently failed and the invoice was left
   * with `amount_paid` still at the paid total while `status` was recomputed
   * to partially_paid/sent. Now:
   *   1. The RPC accepts a negative back-out (20260813000001) and the error is
   *      captured and thrown, so a failed back-out cannot look successful.
   *   2. Status is recomputed from the post-back-out `amount_paid` (single
   *      source of truth via `paymentStatusFromAmounts`), not from a stale
   *      pre-decrement estimate.
   *
   * The decrement, status update and payment-row removal are still three
   * separate round-trips (the repository has no transaction wrapper). A
   * failure between them leaves a recoverable but incomplete state; the thrown
   * error surfaces it rather than hiding it.
   */
  private async backOutPayment(params: {
    table: 'invoices' | 'expenses';
    parentId: string;
    paymentId: string;
    amount: number;
    nextStatus: (totalAmount: number, amountPaid: number) => string;
  }): Promise<void> {
    const { error: rpcError } = await this.client.rpc('increment_amount_paid', {
      p_table: params.table,
      p_id: params.parentId,
      p_amount: -params.amount,
    });
    if (rpcError) throw toRepositoryError(params.table, rpcError);

    const { data, error: fetchError } = await this.client
      .from(params.table)
      .select('*')
      .eq('id', params.parentId)
      .single();
    if (fetchError) throw toRepositoryError(params.table, fetchError);

    if (data) {
      const row = data as unknown as { total_amount: number; amount_paid: number };
      const status = params.nextStatus(Number(row.total_amount), Number(row.amount_paid));
      const { error: updateError } = await this.client
        .from(params.table)
        .update({ status } as never)
        .eq('id', params.parentId);
      if (updateError) throw toRepositoryError(params.table, updateError);
    }

    const paymentsTable = params.table === 'invoices' ? 'invoice_payments' : 'expense_payments';
    const { error: deleteError } = await this.client
      .from(paymentsTable)
      .delete()
      .eq('id', params.paymentId);
    if (deleteError) throw toRepositoryError(paymentsTable, deleteError);
  }

  /**
   * Auto-void the source invoice/expense/payroll run linked to a journal
   * entry that has just been reversed. No-op for unrecognised source
   * types (e.g. an entry with no source_type/source_id, or one from a
   * flow not covered here) and for source records that are already void.
   *
   * Failures here are logged but never thrown — a failed auto-void must
   * not roll back or block the reversal itself, which has already been
   * committed to the ledger.
   */
  /**
   * Assigns a branch / department (cost or revenue centre) to a draft entry,
   * all of its lines, and the linked source document if there is one. Posted
   * journals are immutable at the database trigger boundary; the UI directs a
   * correction to reverse/repost instead of calling this command.
   *
   * Lives here rather than in the modal so the writes are tenant-scoped and
   * type-checked: the previous inline version reached through
   * `(repos as any).account.client` to defeat BaseRepository's `protected`
   * client, and updated journal_lines by id alone with no business_id filter.
   */
  async assignCostCentre(
    entryId: string,
    branchId: string | null,
    departmentId: string | null,
  ): Promise<void> {
    // Same command-only rule as posting: the browser cannot UPDATE a journal, so
    // the server applies the change to the entry, every line and the document
    // that produced it — tenant-scoped, authority-checked, period-locked.
    const { error } = await this.client.rpc('assign_financial_journal_cost_centre', {
      p_entry_id: entryId,
      p_branch_id: branchId,
      p_department_id: departmentId,
    });

    if (error) throw toRepositoryError('journal_entries', error);
  }

  /**
   * Gives back any stock the voided source document brought in.
   *
   * Scoped to expenses on purpose: an expense bill is what creates `purchase`
   * movements (via `addStockForBranchPurchase`), and that receipt surviving the
   * void is the bug this closes. Every other source type is a no-op.
   *
   * Kept here rather than inline in `reverse()` so the reason for the call sits
   * next to the code that voids the document itself.
   */
  private async reverseStockForVoidedSource(params: {
    businessId: string;
    sourceType: string;
    sourceId: string;
    reference: string | null;
    reason: string;
    createdBy: string | null;
    reversalDate: string;
  }): Promise<StockReversalResult> {
    const STOCK_BEARING_SOURCES = new Set(['expense']);
    if (!STOCK_BEARING_SOURCES.has(params.sourceType)) return EMPTY_STOCK_REVERSAL;

    return reverseStockBroughtInByDocument({
      businessId: params.businessId,
      sourceId: params.sourceId,
      sourceType: params.sourceType,
      reversalDate: params.reversalDate,
      reference: params.reference,
      reason: `voided with ${params.reference ?? 'journal reversal'} — ${params.reason}`,
      createdBy: params.createdBy,
    });
  }

  private async voidSourceRecord(
    sourceType: string,
    sourceId: string,
    postedBy: string,
    reason: string,
  ): Promise<void> {
    const tableMap: Record<string, 'invoices' | 'expenses' | 'payroll_runs'> = {
      invoice: 'invoices',
      expense: 'expenses',
      payroll: 'payroll_runs',
    };
    const table = tableMap[sourceType];
    if (!table) return; // unrecognised source_type — nothing to void

    const { data: current, error: fetchError } = await this.client
      .from(table)
      .select('id, status, business_id')
      .eq('id', sourceId)
      .maybeSingle();

    if (fetchError) {
      log.error(`Failed to fetch ${table} ${sourceId} for auto-void`, fetchError as Error);
      return;
    }
    if (!current) return;

    const row = current as { id: string; status: string; business_id: string };
    if (row.status === 'void') return; // already void — nothing to do

    const { error: updateError } = await this.client
      .from(table)
      .update({ status: 'void' } as never)
      .eq('id', sourceId);

    if (updateError) {
      log.error(`Failed to auto-void ${table} ${sourceId}`, updateError as Error);
      return;
    }

    await this.writeAuditLog({
      business_id: row.business_id,
      user_id: postedBy,
      event_type: `${sourceType}_auto_voided`,
      resource_type: table,
      resource_id: sourceId,
      old_values: { status: row.status },
      new_values: { status: 'void' },
      notes: `Auto-voided: linked journal entry was reversed. Reason: ${reason}`,
    });
  }

  private async writeAuditLog(entry: {
    business_id: string;
    user_id: string | null;
    user_email?: string | null;
    event_type: string;
    resource_type: string;
    resource_id: string;
    resource_ref?: string | null;
    old_values?: Json;
    new_values?: Json;
    notes?: string | null;
  }): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the generated `rpc` signature doesn't include 'log_manual_audit_event' (the function exists in the DB but isn't surfaced by supabase gen types); verified against the live DB
    const { error } = await (this.client.rpc as any)('log_manual_audit_event', {
      p_business_id: entry.business_id,
      p_event_type: entry.event_type,
      p_resource_type: entry.resource_type,
      p_resource_id: entry.resource_id,
      p_resource_ref: entry.resource_ref ?? null,
      p_old_values: (entry.old_values ?? null),
      p_new_values: (entry.new_values ?? null),
      p_notes: entry.notes ?? null,
    });

    // Reported to tracking and shown as a warning; never thrown. The journal
    // reversal has already been posted by the time this runs, so failing it
    // here would report an undone action that was in fact done.
    checkAuditWrite({ error }, entry.event_type, entry.business_id);
  }
}