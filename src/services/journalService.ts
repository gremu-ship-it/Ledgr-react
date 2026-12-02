/**
 * JournalService — creates balanced, auto-posted journal entries
 * for invoices, expenses, and payroll runs.
 *
 * Account codes used (from live Chart of Accounts):
 *   1110  Cash on Hand
 *   1131  Trade Debtors
 *   1135  VAT Receivable (Input Tax)
 *   2111  Trade Creditors
 *   2121  VAT Payable (Output Tax)
 *   2122  PAYE Payable
 *   2131  Salaries & Wages Payable
 *   4112  Service Revenue
 *   4230  Foreign Exchange Gain (realised)
 *   6110  Basic Salaries
 *   7300  Foreign Exchange Loss (realised)
 *
 * ─────────────────────────────────────────────────────────────────────────
 * MULTI-CURRENCY / IAS 21 NOTE
 * ─────────────────────────────────────────────────────────────────────────
 * createInvoiceReceivableEntry / createInvoiceSettlementEntry and their
 * expense equivalents are the currency-aware posting path for the
 * invoice-builder / expense-builder flows (draft -> paid later).
 *
 * createInvoiceJournalEntry / createExpenseJournalEntry remain for the
 * quick-entry (auto-paid-immediately) flow and have been updated to use
 * each transaction's actual functional_amount rather than assuming MWK 1:1.
 *
 * Settlement FX gain/loss assumes the payment is recorded in the SAME
 * original_currency as the invoice/expense it settles — this matches the
 * standard "you pay a USD invoice in USD" case. A payment recorded in a
 * currency different from the invoice's original_currency (e.g. a USD
 * invoice settled in EUR) is a foreign-to-foreign settlement and is not
 * handled by this logic; the payment form should default/lock the
 * currency field to the invoice's original_currency to avoid this case
 * until it's explicitly supported.
 */

import { repos } from '@/lib/repositories';
import type { Row } from '@/dal/types/database';
import { webhookService } from '@/services/webhook/WebhookService';
import { createLogger } from '@/lib/logger';
import { isMissingAccountError } from '@/lib/journalErrors';

const log = createLogger('JournalService');

// ── Helpers ───────────────────────────────────────────────────────────────────

async function getAccountByCode(
  businessId: string,
  code: string,
): Promise<Row<'accounts'>> {
  const acc = await repos.account.findByCode(businessId, code);
  if (!acc) throw new Error(`Account ${code} not found. Please ensure your Chart of Accounts is set up.`);
  return acc;
}

// Phase 10.4: DB-backed sequence (JNL-YYYYMMDD-NNNNNN) so journal numbers are
// unique regardless of client/edge clock skew. Falls back to the timestamp
// format only if the RPC is unavailable (e.g. pre-migration environments or
// test stubs that return undefined).
export async function nextEntryNumber(businessId: string): Promise<string> {
  try {
    const { data, error } = await (repos.journal.db as unknown as {
      rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    }).rpc('next_journal_entry_number', { p_business_id: businessId });
    if (!error && typeof data === 'string' && data) return data;
    if (error) log.warn('next_journal_entry_number RPC failed — using timestamp fallback', { businessId, error: error.message });
  } catch (err) {
    log.warn('next_journal_entry_number RPC threw — using timestamp fallback', { businessId, error: err instanceof Error ? err.message : String(err) });
  }
  const now   = new Date();
  // Millisecond precision + a short random suffix: the fallback must stay
  // collision-free even when two entry numbers are reserved in parallel
  // within the same second (the DB-backed RPC path above is atomic and
  // never collides).
  const stamp =
    `${now.getFullYear()}` +
    `${String(now.getMonth() + 1).padStart(2, '0')}` +
    `${String(now.getDate()).padStart(2, '0')}` +
    `${String(now.getHours()).padStart(2, '0')}` +
    `${String(now.getMinutes()).padStart(2, '0')}` +
    `${String(now.getSeconds()).padStart(2, '0')}` +
    `${String(now.getMilliseconds()).padStart(3, '0')}` +
    `-${Math.random().toString(36).slice(2, 6)}`;
  return `JNL-${stamp}`;
}

// ── Keyed postings (idempotency) ────────────────────────────────────────────
// Every automatic posting carries a deterministic `posting_key`. Callers of
// these functions are retried — a lost response, a queue replay, a
// `retryNonCritical` second attempt — and a retry must resume the first
// attempt's entry instead of posting the same revenue, cash or cost twice.

type JournalEntryInsert = Parameters<typeof repos.journal.createBalancedEntry>[0];
type JournalLinesInsert = Parameters<typeof repos.journal.createBalancedEntry>[1];

/**
 * Postgres unique-constraint violation, unwrapped from the repository error.
 *
 * `toRepositoryError` wraps 23505 in a ValidationError and keeps the original
 * PostgREST error as `cause`, so walk the chain rather than checking one shape.
 */
function isUniqueViolation(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if ((current as { code?: unknown }).code === '23505') return true;
    const message = (current as { message?: unknown }).message;
    if (
      typeof message === 'string' &&
      /duplicate key value violates unique constraint/i.test(message)
    ) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Creates and posts an entry under its `posting_key`, or resumes the entry a
 * previous attempt already made.
 *
 * Three cases:
 *   1. No entry with that key → create, post, return it (the normal path).
 *   2. An entry exists and is already posted → return it untouched (the retry
 *      is then a no-op, which is what makes `retryNonCritical` safe over a
 *      non-idempotent writer).
 *   3. An entry exists but is still a draft → post it and return it (a crash
 *      between insert and post left the ledger half-written; the retry
 *      finishes it instead of abandoning a draft that never hits the books).
 *
 * The lookup is best-effort: if it fails (network, RLS) the caller proceeds to
 * insert, and the partial unique index catches the duplicate instead, which
 * the catch below turns back into a resume.
 */
export async function postKeyedEntry(
  dto: JournalEntryInsert,
  lines: JournalLinesInsert,
): Promise<Row<'journal_entries'>> {
  const key = dto.posting_key;

  const existing = key
    ? await repos.journal.findByPostingKey(dto.business_id, key).catch((err) => {
        log.warn(
          'posting_key lookup failed — relying on the unique index for duplicate protection',
          { postingKey: key, error: err instanceof Error ? err.message : String(err) },
        );
        return null;
      })
    : null;

  if (existing) {
    if (existing.status === 'draft') await repos.journal.post(existing.id, null);
    return existing.status === 'draft' ? { ...existing, status: 'posted' } : existing;
  }

  try {
    const { entry } = await repos.journal.createBalancedEntry(dto, lines);
    // `post` returns the refreshed row: `createBalancedEntry` now always writes a
    // draft (the command decides the status), so the inserted row alone would
    // hand callers a stale `status: 'draft'` for an entry already on the books.
    return await repos.journal.post(entry.id, null);
  } catch (err) {
    // Two attempts raced past the lookup; the unique index rejected the
    // duplicate. Resume whichever one landed first.
    if (key && isUniqueViolation(err)) {
      const raced = await repos.journal.findByPostingKey(dto.business_id, key);
      if (raced) {
        if (raced.status === 'draft') await repos.journal.post(raced.id, null);
        return raced.status === 'draft' ? { ...raced, status: 'posted' } : raced;
      }
    }

    // The database is older than the client: `posting_key` is not there yet
    // (the frontend deploys before `supabase db push`). Losing the ledger entry
    // would be far worse than losing the key, so write it without one — the
    // entry is then guarded only by the invoice/payment client keys, which is
    // exactly how the app behaved before posting keys existed.
    if (key && isMissingColumn(err, 'posting_key')) {
      log.warn(
        'journal_entries.posting_key does not exist yet (migration 20260921000000 not applied) — ' +
          'posting without an idempotency key. Apply the migration to restore duplicate protection.',
        { businessId: dto.business_id, postingKey: key, sourceType: dto.source_type },
      );
      const unkeyed = { ...dto };
      delete unkeyed.posting_key;
      const { entry } = await repos.journal.createBalancedEntry(unkeyed, lines);
      return await repos.journal.post(entry.id, null);
    }

    throw err;
  }
}

/**
 * True when Postgres/PostgREST rejected the write because a column does not
 * exist on the target table.
 *
 * Used for one specific situation: the client is newer than the database. The
 * deploy pipeline ships the frontend to Vercel *before* it runs `supabase db
 * push`, so there is a window (minutes, or as long as a failed migration step
 * takes to fix) where `journal_entries.posting_key` is not there yet, and every
 * keyed insert would fail. A missing *optional* column must never stop a sale
 * from reaching the books, so the caller retries without the key.
 *
 * Shapes seen: 42703 (`column ... does not exist`, Postgres), PGRST204
 * (`Could not find the 'posting_key' column ... in the schema cache`, PostgREST
 * when the schema cache predates the migration). The repository error wrapper
 * keeps the original as `cause`, so the chain is walked.
 */
function isMissingColumn(err: unknown, column: string): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  const pattern = new RegExp(`(column|find)(\\s|.){0,40}["']?${column}["']?`, 'i');

  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (code === '42703' || code === 'PGRST204') return true;

    const message = (current as { message?: unknown }).message;
    if (typeof message === 'string' && pattern.test(message)) {
      if (/does not exist|schema cache|could not find/i.test(message)) return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Realised FX gain/loss for a settlement, per IAS 21.
 *
 * @param settledOriginalAmount - the portion of the original-currency
 *   amount being settled by this payment (usually payment.original_amount).
 * @param bookedRate - the exchange_rate the receivable/payable was
 *   originally recorded at (invoice.exchange_rate or expense.exchange_rate).
 * @param settlementRate - the exchange_rate in effect at settlement
 *   (from ExchangeRateService.getRate at the payment date).
 * @param direction - 'receivable' (invoice/AR) or 'payable' (expense/AP).
 *   The sign of gain/loss is opposite between the two: a stronger foreign
 *   currency at settlement is a GAIN on a receivable but a LOSS on a
 *   payable (you owe more functional currency to clear the same debt).
 *
 * @returns positive = gain (credit 4230), negative = loss (debit 7300),
 *   zero = no FX movement (rates matched, or same-currency transaction).
 */
function calculateRealisedFx(
  settledOriginalAmount: number,
  bookedRate: number,
  settlementRate: number,
  direction: 'receivable' | 'payable',
): number {
  const bookedFunctional = settledOriginalAmount * bookedRate;
  const settledFunctional = settledOriginalAmount * settlementRate;
  const delta = settledFunctional - bookedFunctional;
  return direction === 'receivable' ? delta : -delta;
}

/**
 * Builds the FX gain/loss journal_lines entries (0, 1, or occasionally
 * more if you want to split gain vs loss — here always 0 or 1 line) for
 * a given realised amount. Returns an empty array if the amount rounds
 * to zero (no FX movement worth posting).
 */
async function buildFxLines(
  businessId: string,
  realisedGainLoss: number,
  lineNumberStart: number,
  description: string,
  functionalCurrency: string,
): Promise<Parameters<typeof repos.journal.createBalancedEntry>[1]> {
  const rounded = Math.round(realisedGainLoss * 100) / 100;
  if (Math.abs(rounded) < 0.005) return [];

  const isGain = rounded > 0;
  const account = await getAccountByCode(businessId, isGain ? '4230' : '7300');

  return [
    {
      line_number:   lineNumberStart,
      account_id:    account.id,
      description:   `${description} — realised FX ${isGain ? 'gain' : 'loss'}`,
      is_debit:      !isGain, // gain = credit (income), loss = debit (expense)
      amount:        Math.abs(rounded),
      amount_base:   Math.abs(rounded),
      currency:      functionalCurrency,
      exchange_rate: 1,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    },
  ];
}

// ── Invoice Journal Entry (quick-entry / auto-paid path) ─────────────────────
// Now currency-aware: uses the invoice's actual original_amount/currency/
// exchange_rate/functional_amount rather than assuming MWK 1:1.

// ─────────────────────────────────────────────────────────────────────────────

export async function createInvoiceJournalEntry(
  businessId: string,
  invoice: Row<'invoices'>,
  subtotal: number,
  vatAmount: number,
  branchId?: string | null,
  departmentId?: string | null,
): Promise<void> {
  const invoiceNumber = invoice.invoice_number;
  const invoiceDate = invoice.issue_date;
  const sourceId = invoice.id;

  // PERF: every independent read — GL accounts and BOTH journal entry numbers
  // (the quick path posts the sale entry and the cash-receipt entry) — now
  // resolves in a single parallel batch instead of four-plus sequential round
  // trips.
  //
  // The plan/usage guard deliberately no longer runs here: see
  // `assertWithinTransactionLimit`. Checking it from the posting step meant a
  // limit breach was discovered after the invoice row already existed, leaving
  // an unposted invoice behind; the flows that create documents now check
  // before writing.
  const [debtors, revenue, vatPayable, cash, entryNumber, entryNumber2] = await Promise.all([
    getAccountByCode(businessId, '1131'),
    invoice.revenue_account_id
      ? repos.account.findById(invoice.revenue_account_id).catch(() => getAccountByCode(businessId, '4112'))
      : getAccountByCode(businessId, '4112'),
    getAccountByCode(businessId, '2121'),
    getAccountByCode(businessId, '1110'),
    nextEntryNumber(businessId),
    nextEntryNumber(businessId),
  ]);

  const currency        = invoice.original_currency ?? invoice.currency;
  const exchangeRate     = Number(invoice.exchange_rate);
  const totalFunctional  = Number(invoice.functional_amount ?? invoice.total_amount);
  const discountAmount   = Number((invoice as unknown as { discount_amount?: number }).discount_amount ?? 0);
  const discountFunctional = discountAmount * exchangeRate;
  const grossSubtotal    = subtotal + discountAmount;
  const grossFunctional  = grossSubtotal * exchangeRate;
  const subtotalFunctional = subtotal * exchangeRate;
  const vatFunctional    = vatAmount * exchangeRate;

  const lines: Parameters<typeof repos.journal.createBalancedEntry>[1] = [];

  lines.push({
    line_number:   1,
    account_id:    debtors.id,
    description:   `Invoice ${invoiceNumber} — receivable`,
    is_debit:      true,
    amount:        Number(invoice.total_amount),
    amount_base:   totalFunctional,
    currency,
    exchange_rate: exchangeRate,
    tax_code:      'none',
    tax_amount:    0,
    reconciled:    false,
  });

  // Gross revenue for disclosure; discount is posted separately to 4130 so
  // P&L shows Gross Sales vs Sales Discounts (contra-revenue) per IFRS.
  if (discountAmount > 0.005) {
    lines.push({
      line_number:   2,
      account_id:    revenue.id,
      description:   `Invoice ${invoiceNumber} — revenue (gross)`,
      is_debit:      false,
      amount:        grossSubtotal,
      amount_base:   grossFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    });
    // Sales Discounts (4130, debit-normal contra-revenue)
    try {
      const discountAccount = await getAccountByCode(businessId, '4130');
      lines.push({
        line_number:   3,
        account_id:    discountAccount.id,
        description:   `Invoice ${invoiceNumber} — discount allowed`,
        is_debit:      true,
        amount:        discountAmount,
        amount_base:   discountFunctional,
        currency,
        exchange_rate: exchangeRate,
        tax_code:      'none',
        tax_amount:    0,
        reconciled:    false,
      });
    } catch (err) {
      // Phase 10 A-02: fall back to net posting ONLY when 4130 is genuinely
      // missing — and log it. Any other error (network, RLS, DB) propagates
      // instead of silently changing the accounting disclosure. The
      // 20260817000002 migration backfills 4130 for legacy businesses, so
      // this path is expected to be dead code going forward.
      if (!isMissingAccountError(err)) throw err;
      log.warn(
        `Account 4130 missing for business ${businessId} — posting NET revenue for invoice ${invoiceNumber} (discount no longer disclosed). Run ensureChartOfAccounts / backfill migration 20260817000002 to restore gross disclosure.`,
        { businessId, invoiceNumber },
      );
      lines[1].amount = subtotal;
      lines[1].amount_base = subtotalFunctional;
      lines[1].description = `Invoice ${invoiceNumber} — revenue`;
    }
  } else {
    lines.push({
      line_number:   2,
      account_id:    revenue.id,
      description:   `Invoice ${invoiceNumber} — revenue`,
      is_debit:      false,
      amount:        subtotal,
      amount_base:   subtotalFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    });
  }

  if (vatAmount > 0) {
    lines.push({
      line_number:   lines.length + 1,
      account_id:    vatPayable.id,
      description:   `Invoice ${invoiceNumber} — VAT`,
      is_debit:      false,
      amount:        vatAmount,
      amount_base:   vatFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'vat_standard',
      tax_amount:    vatFunctional,
      reconciled:    false,
    });
  }

  // PERF: the sale entry and the auto-receipt entry are independent journal
  // entries — create both in one parallel batch, then post both in parallel.
  // Previously this was strictly sequential: create → post → link → webhook
  // (awaited!) → sleep(100) → create → post → webhook (awaited!).
  const entry1Dto: Parameters<typeof repos.journal.createBalancedEntry>[0] = {
    business_id:   businessId,
    entry_number:  entryNumber,
    entry_date:    invoiceDate,
    description:   `Invoice ${invoiceNumber}`,
    source_type:   'invoice',
    source_id:     sourceId,
    posting_key:   `invoice:${sourceId}:sale`,
    currency,
    exchange_rate: exchangeRate,
    status:        'draft',
    branch_id:     branchId ?? null,
    department_id: departmentId ?? null,
  };

  const entry2Dto: Parameters<typeof repos.journal.createBalancedEntry>[0] = {
    business_id:   businessId,
    entry_number:  entryNumber2,
    entry_date:    invoiceDate,
    description:   `Receipt for Invoice ${invoiceNumber}`,
    source_type:   'invoice',
    source_id:     sourceId,
    posting_key:   `invoice:${sourceId}:receipt`,
    currency,
    exchange_rate: exchangeRate,
    status:        'draft',
    branch_id:     branchId ?? null,
    department_id: departmentId ?? null,
  };

  const entry2Lines: Parameters<typeof repos.journal.createBalancedEntry>[1] = [
    {
      line_number:   1,
      account_id:    cash.id,
      description:   `Cash received — Invoice ${invoiceNumber}`,
      is_debit:      true,
      amount:        Number(invoice.total_amount),
      amount_base:   totalFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    },
    {
      line_number:   2,
      account_id:    debtors.id,
      description:   `Settle debtor — Invoice ${invoiceNumber}`,
      is_debit:      false,
      amount:        Number(invoice.total_amount),
      amount_base:   totalFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    },
  ];

  // Both entries carry their own posting key, so a retried call resumes
  // whichever half already landed rather than posting it a second time.
  const [entry] = await Promise.all([
    postKeyedEntry(entry1Dto, lines),
    postKeyedEntry(entry2Dto, entry2Lines),
  ]);

  await repos.invoice.update(sourceId, { journal_entry_id: entry.id });

  // PERF: webhook dispatch goes through a Supabase Edge Function — awaiting
  // it held the transaction open for the whole round trip (worse on cold
  // starts). Failures were always non-blocking, so fire and forget.
  void webhookService.triggerWebhooks(businessId, 'invoice.created', {
    invoice_id: sourceId,
    invoice_number: invoiceNumber,
    total_amount: invoice.total_amount,
  }).catch((e) => { log.warn('Webhook failed (non-blocking)', { error: e }); });

  void webhookService.triggerWebhooks(businessId, 'invoice.paid', {
    invoice_id: sourceId,
    invoice_number: invoiceNumber,
    total_amount: invoice.total_amount,
  }).catch((e) => { log.warn('Webhook failed (non-blocking)', { error: e }); });
}

// ── Invoice-Builder: Receivable Entry (draft creation, no cash line) ─────────
// Posts DR Debtors / CR Revenue [+ CR VAT] only. Called when an
// invoice-builder invoice is created/sent — NOT auto-settled.

export async function createInvoiceReceivableEntry(
  businessId: string,
  invoice: Row<'invoices'>,
  branchId?: string | null,
  departmentId?: string | null,
): Promise<string> {
  const [debtors, revenue, vatPayable, entryNumber] = await Promise.all([
    getAccountByCode(businessId, '1131'),
    // Same resolution as the quick path: the invoice's own revenue account
    // when it has one (the till and the income screen stamp it on the lines).
    // Posting everything to 4112 regardless would put the ledger in a
    // different account from the invoice lines and the revenue reports.
    invoice.revenue_account_id
      ? repos.account.findById(invoice.revenue_account_id).catch(() => getAccountByCode(businessId, '4112'))
      : getAccountByCode(businessId, '4112'),
    getAccountByCode(businessId, '2121'),
    nextEntryNumber(businessId),
  ]);

  const isCreditNote    = invoice.invoice_type === 'credit_note';
  const documentLabel   = `${isCreditNote ? 'Credit note' : 'Invoice'} ${invoice.invoice_number}`;
  const currency        = invoice.original_currency ?? invoice.currency;
  const exchangeRate    = Number(invoice.exchange_rate);
  // Credit notes in the existing invoice schema store signed negative header
  // totals. Journal lines, however, require non-negative amounts and express
  // the reversal through debit/credit direction, not a negative amount.
  const totalFunctional = Math.abs(Number(invoice.functional_amount ?? invoice.total_amount));
  const subtotal        = Math.abs(Number(invoice.subtotal));
  const discountAmount  = Math.abs(Number((invoice as unknown as { discount_amount?: number }).discount_amount ?? 0));
  const discountFunctional = discountAmount * exchangeRate;
  const grossSubtotal   = subtotal + discountAmount;
  const grossFunctional = grossSubtotal * exchangeRate;
  const subtotalFunctional = subtotal * exchangeRate;
  const vatAmount       = Math.abs(Number(invoice.vat_amount));
  const vatFunctional   = vatAmount * exchangeRate;

  const lines: Parameters<typeof repos.journal.createBalancedEntry>[1] = [];
  let usedProjectLineAccounts = false;
  const projectCode = (invoice as unknown as { project_code?: string | null }).project_code;
  const isProjectUuid = typeof projectCode === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectCode);

  // Phase C invoices use per-line accounts for both contract revenue and the
  // Retention Receivable asset. The existing invoice posting flow normally
  // posts one header revenue account, so honor line accounts on project-linked
  // invoices when a retention/reclassification line is present. Discounted
  // invoices retain the established gross-revenue/discount posting path.
  if (isProjectUuid && discountAmount <= 0.005) {
    const { lines: invoiceLines } = await repos.invoice.findByIdWithLines(invoice.id);
    const hasSplitAccounts = invoiceLines.some(
      (line) => line.account_id !== null && line.account_id !== revenue.id,
    );
    if (hasSplitAccounts) {
      lines.push({
        line_number:   1,
        account_id:    debtors.id,
        description:   `${documentLabel} — receivable`,
        is_debit:      !isCreditNote,
        amount:        Math.abs(Number(invoice.total_amount)),
        amount_base:   totalFunctional,
        currency,
        exchange_rate: exchangeRate,
        tax_code:      'none',
        tax_amount:    0,
        reconciled:    false,
      });

      const accountTotals = new Map<string, { amount: number; descriptions: string[] }>();
      for (const line of invoiceLines) {
        const accountId = line.account_id ?? revenue.id;
        const lineAmount = Number(
          line.line_subtotal ?? (Number(line.line_total) - Number(line.tax_amount)),
        );
        if (!Number.isFinite(lineAmount) || Math.abs(lineAmount) <= 0.005) continue;
        const aggregate = accountTotals.get(accountId) ?? { amount: 0, descriptions: [] };
        aggregate.amount += lineAmount;
        if (line.description && !aggregate.descriptions.includes(line.description)) {
          aggregate.descriptions.push(line.description);
        }
        accountTotals.set(accountId, aggregate);
      }

      let lineNumber = 2;
      for (const [accountId, aggregate] of accountTotals) {
        const signedAmount = Math.round((aggregate.amount + Number.EPSILON) * 100) / 100;
        if (Math.abs(signedAmount) <= 0.005) continue;
        const isDebit = isCreditNote ? signedAmount > 0 : signedAmount < 0;
        lines.push({
          line_number:   lineNumber++,
          account_id:    accountId,
          description:   `${documentLabel} — ${aggregate.descriptions[0] || 'project line'}`,
          is_debit:      isDebit,
          amount:        Math.abs(signedAmount),
          amount_base:   Math.abs(signedAmount * exchangeRate),
          currency,
          exchange_rate: exchangeRate,
          tax_code:      'none',
          tax_amount:    0,
          reconciled:    false,
        });
      }
      usedProjectLineAccounts = true;
    }
  }

  // Cost/revenue centre split: when an invoice has line-level department_id
  // tags (e.g. a clinic visit combining OPD consultation, Lab, Pharmacy, and
  // Labour Ward accommodation) and no header discount, credit revenue per
  // (account_id, department_id) so each ward/department P&L receives its share.
  if (!usedProjectLineAccounts && discountAmount <= 0.005) {
    const lineLookup = await repos.invoice
      .findByIdWithLines(invoice.id)
      .catch(() => ({ invoice, lines: [] as Row<'invoice_lines'>[] }));
    const invoiceLines = lineLookup.lines ?? [];
    const hasLineDepartments = invoiceLines.some((line) => Boolean(line.department_id));
    if (hasLineDepartments) {
      const grouped = new Map<
        string,
        { accountId: string; deptId: string | null; amount: number; descriptions: string[] }
      >();
      let lineSum = 0;
      for (const line of invoiceLines) {
        const accountId = line.account_id ?? revenue.id;
        const deptId = line.department_id ?? departmentId ?? null;
        const rawLineAmt = Number(
          line.line_subtotal ?? (Number(line.line_total) - Number(line.tax_amount)),
        );
        const lineAmount = Math.abs(rawLineAmt);
        if (!Number.isFinite(lineAmount) || lineAmount <= 0.005) continue;
        lineSum += lineAmount;
        const key = `${accountId}:${deptId ?? ''}`;
        const bucket = grouped.get(key) ?? {
          accountId,
          deptId,
          amount: 0,
          descriptions: [],
        };
        bucket.amount += lineAmount;
        if (line.description && !bucket.descriptions.includes(line.description)) {
          bucket.descriptions.push(line.description);
        }
        grouped.set(key, bucket);
      }

      if (grouped.size > 0 && Math.abs(lineSum - subtotal) <= 0.02) {
        lines.push({
          line_number:   1,
          account_id:    debtors.id,
          description:   `${documentLabel} — receivable`,
          is_debit:      !isCreditNote,
          amount:        Math.abs(Number(invoice.total_amount)),
          amount_base:   totalFunctional,
          currency,
          exchange_rate: exchangeRate,
          tax_code:      'none',
          tax_amount:    0,
          reconciled:    false,
          branch_id:     branchId ?? null,
          department_id: departmentId ?? null,
        });

        let lineNumber = 2;
        for (const bucket of grouped.values()) {
          const amount = Math.round((bucket.amount + Number.EPSILON) * 100) / 100;
          if (amount <= 0.005) continue;
          lines.push({
            line_number:   lineNumber++,
            account_id:    bucket.accountId,
            description:   `${documentLabel} — ${bucket.descriptions[0] || 'revenue'}`,
            is_debit:      isCreditNote,
            amount,
            amount_base:   Math.round((amount * exchangeRate + Number.EPSILON) * 100) / 100,
            currency,
            exchange_rate: exchangeRate,
            tax_code:      'none',
            tax_amount:    0,
            reconciled:    false,
            branch_id:     branchId ?? null,
            department_id: bucket.deptId,
          });
        }
        usedProjectLineAccounts = true;
      }
    }
  }

  if (!usedProjectLineAccounts) {
    lines.push({
      line_number:   1,
      account_id:    debtors.id,
      description:   `${documentLabel} — receivable`,
      is_debit:      !isCreditNote,
      amount:        Math.abs(Number(invoice.total_amount)),
      amount_base:   totalFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    });

    if (discountAmount > 0.005) {
      lines.push({
        line_number:   2,
        account_id:    revenue.id,
        description:   `${documentLabel} — revenue (gross)`,
        is_debit:      isCreditNote,
        amount:        grossSubtotal,
        amount_base:   grossFunctional,
        currency,
        exchange_rate: exchangeRate,
        tax_code:      'none',
        tax_amount:    0,
        reconciled:    false,
      });
      try {
        const discountAccount = await getAccountByCode(businessId, '4130');
        lines.push({
          line_number:   3,
          account_id:    discountAccount.id,
          description:   `${documentLabel} — discount allowed`,
          is_debit:      !isCreditNote,
          amount:        discountAmount,
          amount_base:   discountFunctional,
          currency,
          exchange_rate: exchangeRate,
          tax_code:      'none',
          tax_amount:    0,
          reconciled:    false,
        });
      } catch (err) {
        // Phase 10 A-02: fall back to net posting ONLY when 4130 is genuinely
        // missing — and log it. Any other error propagates instead of silently
        // changing the accounting disclosure. Backfill migration
        // 20260817000002 makes this path dead code for legacy businesses.
        if (!isMissingAccountError(err)) throw err;
        log.warn(
          `Account 4130 missing for business ${businessId} — posting NET revenue for invoice ${invoice.invoice_number} (discount no longer disclosed). Run ensureChartOfAccounts / backfill migration 20260817000002 to restore gross disclosure.`,
          { businessId, invoiceNumber: invoice.invoice_number },
        );
        lines[1].amount = subtotal;
        lines[1].amount_base = subtotalFunctional;
        lines[1].description = `${documentLabel} — revenue`;
      }
    } else {
      lines.push({
        line_number:   2,
        account_id:    revenue.id,
        description:   `${documentLabel} — revenue`,
        is_debit:      isCreditNote,
        amount:        subtotal,
        amount_base:   subtotalFunctional,
        currency,
        exchange_rate: exchangeRate,
        tax_code:      'none',
        tax_amount:    0,
        reconciled:    false,
      });
    }
  }

  if (vatAmount > 0) {
    lines.push({
      line_number:   lines.length + 1,
      account_id:    vatPayable.id,
      description:   `${documentLabel} — VAT`,
      is_debit:      isCreditNote,
      amount:        vatAmount,
      amount_base:   vatFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'vat_standard',
      tax_amount:    vatFunctional,
      reconciled:    false,
    });
  }

  const entry = await postKeyedEntry(
    {
      business_id:   businessId,
      entry_number:  entryNumber,
      entry_date:    invoice.issue_date,
      description:   documentLabel,
      source_type:   'invoice',
      source_id:     invoice.id,
      posting_key:   `invoice:${invoice.id}:sale`,
      currency,
      exchange_rate: exchangeRate,
      status:        'draft',
      branch_id:     branchId ?? null,
      department_id: departmentId ?? null,
    },
    lines,
  );

  await repos.invoice.update(invoice.id, { journal_entry_id: entry.id });
  return entry.id;
}

// ── Invoice-Builder: Settlement Entry (payment recorded later) ───────────────
// Posts DR Cash / CR Debtors [+ FX Gain/Loss line]. Called from the
// payment-recording flow, AFTER InvoiceRepository.recordPayment succeeds.

export async function createInvoiceSettlementEntry(
  businessId: string,
  invoice: Row<'invoices'>,
  payment: Row<'invoice_payments'>,
  functionalCurrency: string,
  branchId?: string | null,
  departmentId?: string | null,
): Promise<string> {
  const [debtors, cash, entryNumber] = await Promise.all([
    getAccountByCode(businessId, '1131'),
    payment.bank_account_id
      ? repos.account.findById(payment.bank_account_id)
      : getAccountByCode(businessId, '1110'),
    nextEntryNumber(businessId),
  ]);

  const paymentCurrency   = payment.original_currency ?? payment.currency;
  const settledOriginal    = Number(payment.original_amount ?? payment.amount);
  const settlementRate     = Number(payment.exchange_rate);
  const bookedRate         = Number(invoice.exchange_rate);
  const cashFunctional     = Number(payment.functional_amount ?? payment.amount);
  const debtorsClearFunctional = settledOriginal * bookedRate; // clears exactly what was booked

  const direction = 'receivable' as const;
  const realisedGainLoss = calculateRealisedFx(settledOriginal, bookedRate, settlementRate, direction);

  const lines: Parameters<typeof repos.journal.createBalancedEntry>[1] = [
    {
      line_number:   1,
      account_id:    cash.id,
      description:   `Cash received — Invoice ${invoice.invoice_number}`,
      is_debit:      true,
      amount:        settledOriginal,
      amount_base:   cashFunctional,
      currency:      paymentCurrency,
      exchange_rate: settlementRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    },
    {
      line_number:   2,
      account_id:    debtors.id,
      description:   `Settle debtor — Invoice ${invoice.invoice_number}`,
      is_debit:      false,
      amount:        settledOriginal,
      amount_base:   debtorsClearFunctional,
      currency:      paymentCurrency,
      exchange_rate: bookedRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    },
  ];

  const fxLines = await buildFxLines(
    businessId,
    realisedGainLoss,
    3,
    `Invoice ${invoice.invoice_number}`,
    functionalCurrency,
  );
  lines.push(...fxLines);

  const entry = await postKeyedEntry(
    {
      business_id:   businessId,
      entry_number:  entryNumber,
      entry_date:    payment.payment_date,
      description:   `Receipt for Invoice ${invoice.invoice_number}`,
      source_type:   'invoice',
      source_id:     invoice.id,
      posting_key:   `invoice:${invoice.id}:settlement:${payment.id}`,
      currency:      paymentCurrency,
      exchange_rate: settlementRate,
      status:        'draft',
      branch_id:     branchId ?? null,
      department_id: departmentId ?? null,
    },
    lines,
  );

  await repos.invoice.update(invoice.id, { journal_entry_id: invoice.journal_entry_id ?? entry.id });
  return entry.id;
}

// ── Expense Journal Entry (quick-entry / auto-paid path) ─────────────────────
// Now currency-aware.

export interface ExpenseAccountAllocation {
  accountId: string;
  amount: number;
  description?: string;
}

export async function createExpenseJournalEntry(
  businessId: string,
  expense: Row<'expenses'>, // CHANGED: pass full row for currency fields
  allocations: ExpenseAccountAllocation[],
  vatAmount: number,
  branchId?: string | null,
  departmentId?: string | null,
): Promise<string> {
  if (allocations.length === 0) {
    throw new Error('At least one expense account allocation is required.');
  }

  const totalAmount = Number(expense.total_amount);
  const discountAmount = Number((expense as unknown as { discount_amount?: number }).discount_amount ?? 0);
  const allocatedSubtotal = allocations.reduce((s, a) => s + a.amount, 0);
  // Allocations are net (after discount). Total = net subtotal + VAT should equal total_amount
  const expectedTotal     = allocatedSubtotal + vatAmount;
  if (Math.abs(expectedTotal - totalAmount) > 0.01) {
    throw new Error(
      `Expense allocations (${allocatedSubtotal} + VAT ${vatAmount} = ${expectedTotal}) ` +
      `do not match the total amount (${totalAmount}). Please check category amounts.`,
    );
  }

  // PERF: GL account lookups and the entry-number RPC are independent reads —
  // resolve them in one parallel batch (used to be three sequential steps on
  // every expense save). The plan/usage guard is NOT here: it belongs before
  // the expense row is written, not after (see UsageService.assertCanCreateDocument).
  const [vatReceivable, creditors, cash, entryNumber] = await Promise.all([
    vatAmount > 0 ? getAccountByCode(businessId, '1135') : Promise.resolve(null),
    getAccountByCode(businessId, '2111'),
    getAccountByCode(businessId, '1110'),
    nextEntryNumber(businessId),
  ]);

  const currency      = expense.original_currency ?? expense.currency;
  const exchangeRate   = Number(expense.exchange_rate);
  const discountFunctional = discountAmount * exchangeRate;
  const vatFunctional  = vatAmount * exchangeRate;

  const isBill        = expense.expense_type === 'bill';
  const creditAccount = isBill ? creditors : cash;
  const totalFunctional = Number(expense.functional_amount ?? totalAmount);

  // For gross disclosure, compute gross allocations proportionally from net
  const totalNet = allocatedSubtotal;
  const grossAllocations = discountAmount > 0.005 && totalNet > 0
    ? allocations.map(a => ({
        ...a,
        amount: a.amount + (discountAmount * (a.amount / totalNet)),
        amount_base: (a.amount + (discountAmount * (a.amount / totalNet))) * exchangeRate,
      }))
    : allocations.map(a => ({ ...a, amount_base: a.amount * exchangeRate }));

  const lines: Parameters<typeof repos.journal.createBalancedEntry>[1] = [];
  let lineNumber = 1;

  for (const alloc of (discountAmount > 0.005 ? grossAllocations : allocations)) {
    if (alloc.amount <= 0) continue;
    const amtBase = (alloc as unknown as { amount_base?: number }).amount_base ?? alloc.amount * exchangeRate;
    lines.push({
      line_number:   lineNumber++,
      account_id:    (alloc as ExpenseAccountAllocation).accountId,
      description:   alloc.description ?? `Expense ${expense.expense_number}`,
      is_debit:      true,
      amount:        alloc.amount,
      amount_base:   amtBase,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    });
  }

  // Purchase Discount (discount received) — credit-normal contra cost (5175) or other income (4260)
  if (discountAmount > 0.005) {
    const discountAccount = await getAccountByCode(businessId, '5175')
      .catch(() => getAccountByCode(businessId, '4260'))
      .catch((err) => {
        // Phase 10 A-02: 4260 lookup failed — only tolerate "missing account";
        // anything else must surface.
        if (!isMissingAccountError(err)) throw err;
        return null;
      });
    if (!discountAccount) {
      log.warn(
        `Purchase discount accounts 5175/4260 missing for business ${businessId} — discount line omitted for expense ${expense.expense_number}; the balance guard will reject the entry. Backfill migration 20260817000002 adds both accounts.`,
        { businessId, expenseNumber: expense.expense_number },
      );
    }
    if (discountAccount) {
      lines.push({
        line_number:   lineNumber++,
        account_id:    discountAccount.id,
        description:   `Purchase discount — Expense ${expense.expense_number}`,
        is_debit:      false,
        amount:        discountAmount,
        amount_base:   discountFunctional,
        currency,
        exchange_rate: exchangeRate,
        tax_code:      'none',
        tax_amount:    0,
        reconciled:    false,
      });
    }
  }

  if (vatAmount > 0 && vatReceivable) {
    lines.push({
      line_number:   lineNumber++,
      account_id:    vatReceivable.id,
      description:   `VAT input — Expense ${expense.expense_number}`,
      is_debit:      true,
      amount:        vatAmount,
      amount_base:   vatFunctional,
      currency,
      exchange_rate: exchangeRate,
      tax_code:      'vat_standard',
      tax_amount:    vatFunctional,
      reconciled:    false,
    });
  }

  lines.push({
    line_number:   lineNumber + 1,
    account_id:    creditAccount.id,
    description:   isBill
      ? `Payable — Expense ${expense.expense_number}`
      : `Cash paid — Expense ${expense.expense_number}`,
    is_debit:      false,
    amount:        totalAmount,
    amount_base:   totalFunctional,
    currency,
    exchange_rate: exchangeRate,
    tax_code:      'none',
    tax_amount:    0,
    reconciled:    false,
  });

  const entry = await postKeyedEntry(
    {
      business_id:   businessId,
      entry_number:  entryNumber,
      entry_date:    expense.expense_date,
      description:   `Expense ${expense.expense_number}`,
      source_type:   'expense',
      source_id:     expense.id,
      posting_key:   `expense:${expense.id}`,
      currency,
      exchange_rate: exchangeRate,
      status:        'draft',
      branch_id:     branchId ?? null,
      department_id: departmentId ?? null,
    },
    lines,
  );

  await repos.expense.update(expense.id, { journal_entry_id: entry.id });

  // PERF: fire-and-forget — dispatch runs through an Edge Function and used
  // to be awaited on the critical save path.
  void webhookService.triggerWebhooks(businessId, 'expense.created', {
    expense_id: expense.id,
    expense_number: expense.expense_number,
    total_amount: expense.total_amount,
  }).catch((e) => { log.warn('Webhook failed (non-blocking)', { error: e }); });

  return entry.id;
}

// ── Expense-Builder: Settlement Entry (payment recorded later) ───────────────
// Posts DR Creditors / CR Cash [+ FX Gain/Loss line]. Only relevant for
// 'bill' type expenses (a 'cash' expense is settled at creation via
// createExpenseJournalEntry's DR .../CR Cash line already).

export async function createExpenseSettlementEntry(
  businessId: string,
  expense: Row<'expenses'>,
  payment: Row<'expense_payments'>,
  functionalCurrency: string,
  branchId?: string | null,
  departmentId?: string | null,
): Promise<string> {
  const [creditors, cash, entryNumber] = await Promise.all([
    getAccountByCode(businessId, '2111'),
    payment.bank_account_id
      ? repos.account.findById(payment.bank_account_id)
      : getAccountByCode(businessId, '1110'),
    nextEntryNumber(businessId),
  ]);

  const paymentCurrency = payment.original_currency ?? payment.currency;
  const settledOriginal  = Number(payment.original_amount ?? payment.amount);
  const settlementRate   = Number(payment.exchange_rate);
  const bookedRate       = Number(expense.exchange_rate);
  const cashFunctional   = Number(payment.functional_amount ?? payment.amount);
  const creditorsClearFunctional = settledOriginal * bookedRate;

  const direction = 'payable' as const;
  const realisedGainLoss = calculateRealisedFx(settledOriginal, bookedRate, settlementRate, direction);

  const lines: Parameters<typeof repos.journal.createBalancedEntry>[1] = [
    {
      line_number:   1,
      account_id:    creditors.id,
      description:   `Settle creditor — Expense ${expense.expense_number}`,
      is_debit:      true,
      amount:        settledOriginal,
      amount_base:   creditorsClearFunctional,
      currency:      paymentCurrency,
      exchange_rate: bookedRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    },
    {
      line_number:   2,
      account_id:    cash.id,
      description:   `Cash paid — Expense ${expense.expense_number}`,
      is_debit:      false,
      amount:        settledOriginal,
      amount_base:   cashFunctional,
      currency:      paymentCurrency,
      exchange_rate: settlementRate,
      tax_code:      'none',
      tax_amount:    0,
      reconciled:    false,
    },
  ];

  const fxLines = await buildFxLines(
    businessId,
    realisedGainLoss,
    3,
    `Expense ${expense.expense_number}`,
    functionalCurrency,
  );
  lines.push(...fxLines);

  const entry = await postKeyedEntry(
    {
      business_id:   businessId,
      entry_number:  entryNumber,
      entry_date:    payment.payment_date,
      description:   `Payment for Expense ${expense.expense_number}`,
      source_type:   'expense',
      source_id:     expense.id,
      posting_key:   `expense:${expense.id}:payment:${payment.id}`,
      currency:      paymentCurrency,
      exchange_rate: settlementRate,
      status:        'draft',
      branch_id:     branchId ?? null,
      department_id: departmentId ?? null,
    },
    lines,
  );

  return entry.id;
}

// ── Payroll Journal Entry (unchanged — MWK only, payroll has no FX exposure) ─

export async function createPayrollJournalEntry(
  businessId: string,
  runNumber: string,
  payDate: string,
  totalGross: number,
  totalPaye: number,
  totalNet: number,
  sourceId: string,
): Promise<void> {
  const [salariesExp, payePayable, salariesPayable, entryNumber] = await Promise.all([
    getAccountByCode(businessId, '6110'),
    getAccountByCode(businessId, '2122'),
    getAccountByCode(businessId, '2131'),
    nextEntryNumber(businessId),
  ]);

  await postKeyedEntry(
    {
      business_id:   businessId,
      entry_number:  entryNumber,
      entry_date:    payDate,
      description:   `Payroll Run ${runNumber}`,
      source_type:   'payroll',
      source_id:     sourceId,
      posting_key:   `payroll:${sourceId}`,
      currency:      'MWK',
      exchange_rate: 1,
      status:        'draft',
    },
    [
      {
        line_number:   1,
        account_id:    salariesExp.id,
        description:   `Gross pay — ${runNumber}`,
        is_debit:      true,
        amount:        totalGross,
        amount_base:   totalGross,
        currency:      'MWK',
        exchange_rate: 1,
        tax_code:      'none',
        tax_amount:    0,
        reconciled:    false,
      },
      {
        line_number:   2,
        account_id:    payePayable.id,
        description:   `PAYE payable — ${runNumber}`,
        is_debit:      false,
        amount:        totalPaye,
        amount_base:   totalPaye,
        currency:      'MWK',
        exchange_rate: 1,
        tax_code:      'paye',
        tax_amount:    totalPaye,
        reconciled:    false,
      },
      {
        line_number:   3,
        account_id:    salariesPayable.id,
        description:   `Net salaries payable — ${runNumber}`,
        is_debit:      false,
        amount:        totalNet,
        amount_base:   totalNet,
        currency:      'MWK',
        exchange_rate: 1,
        tax_code:      'none',
        tax_amount:    0,
        reconciled:    false,
      },
    ],
  );

  // PERF: fire-and-forget (was awaited on the payroll save path).
  void webhookService.triggerWebhooks(businessId, 'payroll.run', {
    payroll_run_id: sourceId,
    run_number: runNumber,
    total_gross: totalGross,
    total_net: totalNet,
  }).catch((e) => { log.warn('Webhook failed (non-blocking)', { error: e }); });
}