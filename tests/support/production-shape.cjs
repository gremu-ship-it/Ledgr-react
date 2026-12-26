'use strict';
/**
 * The ONE definition of production's column shape, for every command suite and
 * for the release profile.
 *
 * WHY THIS EXISTS
 *
 * CORE-007: production's `audit_log.resource_id` is uuid and the repository
 * schema says text. The void commands wrote `v_invoice.id::text` into it and
 * every invoice void on production died with SQLSTATE 42804 — while every suite
 * was green, because no suite modelled the column at all.
 *
 * MEASURED, NOT COPIED
 *
 * Every entry below was measured read-only against production on 2026-12-10 by
 * comparing `information_schema.columns` for the eleven tables these commands
 * write (audit_log, expenses, invoices, journal_entries, journal_lines,
 * invoice_payments, stock_movements, accounting_periods, invoice_void_commands,
 * supplier_bill_void_commands, reverse_invoice_payment_commands) against a
 * replay of supabase/migrations via scripts/database/schema-shape-probe.mjs.
 * The three idempotency tables were already identical and need no entries.
 *
 * The result is 53 columns, and that number is a correction: the previous
 * per-suite table was described as "41 differences" but held 52 entries, seven
 * of which were not differences at all (the repository already has those
 * defaults), while eight real ones were missing — including
 * `journal_entries.status`, which the sale/receipt classifier in
 * `_ledgr_invoice_void_journals` reads through `status::text`.
 *
 * The eight missing differences are added in a second phase (PHASE_TWO) on
 * purpose. Adding them all at once would change the profile and any regression
 * they expose in the same commit, and a failure could then not be attributed.
 * They are still modelled, still measured, and still verified against
 * production; they are turned on when each is adopted.
 *
 * WHY CommonJS
 *
 * The four command suites are CommonJS and the release profile is ESM. A single
 * `.cjs` file is loadable from both (`require` here, `createRequire` there), and
 * it keeps this schema-independent — no `type: module` in the folder.
 *
 * WHAT IT DOES NOT DO
 *
 * It never edits a product migration and never touches a remote database. It
 * only describes the shape a local replay is altered into.
 */

// ── applied now ──────────────────────────────────────────────────────────────
// [table, column, production type, USING expression to convert existing rows]
const TYPE = [
  ['audit_log', 'resource_id', 'uuid', "nullif(resource_id, '')::uuid"],
  ['expenses', 'approved_by', 'uuid', "nullif(approved_by, '')::uuid"],
  ['expenses', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['expenses', 'receipt_size_bytes', 'integer', 'receipt_size_bytes::integer'],
  ['invoices', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['journal_entries', 'source_id', 'uuid', "nullif(source_id, '')::uuid"],
  ['journal_entries', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['journal_lines', 'line_number', 'smallint', 'line_number::smallint'],
  ['invoice_payments', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['stock_movements', 'source_id', 'uuid', "nullif(source_id, '')::uuid"],
  ['stock_movements', 'created_by', 'uuid', "nullif(created_by, '')::uuid"],
  ['accounting_periods', 'closed_by', 'uuid', "nullif(closed_by, '')::uuid"],
  ['journal_entries', 'posted_by', 'uuid', "nullif(posted_by, '')::uuid"],
  ['audit_log', 'changed_fields', 'text[]', 'changed_fields::text[]'],
];

// [table, column, production default]
const DEFAULTS = [
  ['audit_log', 'occurred_at', 'now()'],

  ['expenses', 'amount_paid', '0'], ['expenses', 'currency', "'MWK'"],
  ['expenses', 'discount_amount', '0'], ['expenses', 'discount_percent', '0'],
  ['expenses', 'exchange_rate', '1'], ['expenses', 'expense_date', 'CURRENT_DATE'],
  ['expenses', 'expense_type', "'bill'"], ['expenses', 'rate_is_stale', 'false'],
  ['expenses', 'status', "'draft'"],
  ['expenses', 'subtotal', '0'], ['expenses', 'total_amount', '0'],
  ['expenses', 'vat_amount', '0'], ['expenses', 'wht_amount', '0'],

  ['invoices', 'amount_paid', '0'], ['invoices', 'currency', "'MWK'"],
  ['invoices', 'discount_amount', '0'], ['invoices', 'discount_percent', '0'],
  ['invoices', 'exchange_rate', '1'], ['invoices', 'invoice_type', "'invoice'"],
  ['invoices', 'issue_date', 'CURRENT_DATE'], ['invoices', 'rate_is_stale', 'false'],
  ['invoices', 'status', "'draft'"],
  ['invoices', 'subtotal', '0'], ['invoices', 'taxable_amount', '0'],
  ['invoices', 'template', "'professional'"],
  ['invoices', 'total_amount', '0'], ['invoices', 'vat_amount', '0'],
  ['invoices', 'wht_amount', '0'],

  ['journal_entries', 'currency', "'MWK'"], ['journal_entries', 'exchange_rate', '1'],
  // The sale/receipt classifier in _ledgr_invoice_void_journals reads this
  // through status::text, and the repository leaves it to the writer while
  // production defaults it. Applied deliberately, not deferred.
  ['journal_entries', 'status', "'draft'"],

  ['journal_lines', 'currency', "'MWK'"], ['journal_lines', 'exchange_rate', '1'],
  ['journal_lines', 'rate_is_stale', 'false'], ['journal_lines', 'reconciled', 'false'],
  ['journal_lines', 'tax_amount', '0'], ['journal_lines', 'tax_code', "'none'"],

  ['invoice_payments', 'currency', "'MWK'"], ['invoice_payments', 'exchange_rate', '1'],
  ['invoice_payments', 'payment_date', 'CURRENT_DATE'],
  ['invoice_payments', 'payment_method', "'bank_transfer'"],
  ['invoice_payments', 'rate_is_stale', 'false'],
  ['stock_movements', 'movement_date', 'CURRENT_DATE'],
  ['stock_movements', 'unit_cost', '0'],
  ['accounting_periods', 'is_closed', 'false'],
];

// ── the measured set, all applied ────────────────────────────────────────────
// Nothing is deferred any more. The five differences that waited in a second
// phase were applied on 2026-12-13 after each was tested against the suite the
// earlier note said blocked it:
//
//   audit_log.changed_fields      text[] vs text[]: the same type; it changes
//                                 only format_type casing. Applied, because a
//                                 "pending" entry that can never carry signal is
//                                 a place for a real difference to hide.
//   journal_entries.posted_by     uuid vs text. The blocking note said it waited
//                                 on a read-path audit; no effective function
//                                 compares posted_by to a text value, and the one
//                                 that wrote it as text (post_pay_run) is fixed
//                                 in 20270218000000. Applying it is what exposed
//                                 the second half of that defect.
//   stock_movements.movement_date default CURRENT_DATE. The stock writers that
//                                 omitted it were the reason to wait; both now
//                                 run with the default in force and no assertion
//                                 changed.
//   stock_movements.unit_cost     default 0, same reasoning.
//   accounting_periods.is_closed  default false, same reasoning.
//
// PHASE_TWO_TYPE and PHASE_TWO_DEFAULTS are kept, empty, so that the count
// assertion in command-suite-profile can prove the deferral is empty rather
// than that the list was deleted.
const PHASE_TWO_TYPE = [];
const PHASE_TWO_DEFAULTS = [];

// Seven applied entries are NOT differences: production and the repository
// already agree on them. They were carried over from the old per-suite table,
// where they were mistaken for differences, and they are harmless — setting a
// default that is already in force is a no-op. They are listed here so that
// "every applied entry is either a measured difference, a carried no-op, or in
// PHASE_TWO" is a checkable statement rather than a comment, and so that the
// count can never be quietly padded again.
const CARRIED_NO_OPS = [
  'expenses.discount_amount',
  'expenses.discount_percent',
  'expenses.rate_is_stale',
  'invoices.rate_is_stale',
  'invoices.template',
  'journal_lines.rate_is_stale',
  'invoice_payments.rate_is_stale',
];

/**
 * The gap this profile cannot close, stated rather than hidden.
 *
 * Production defines `invoices.amount_due` as
 *   GENERATED ALWAYS AS (total_amount - amount_paid) STORED
 * and the repository schema defines it as a plain numeric kept in step by the
 * BEFORE trigger `trg_invoices_sync_amount_due` (Phase 10 A-03). The two behave
 * the same for every legitimate write, so no replay difference is needed there.
 *
 * They part company on ILLEGITIMATE writes: assigning the column directly is
 * 428C9 on production and silently accepted here. That is not hypothetical —
 * `reverse_invoice_payment` writes
 *   amount_due = greatest(coalesce(total_amount,0) - amount_paid_after, 0)
 * which is why every reversal would fail on production, and no suite has ever
 * caught it because a table cannot be converted from a plain column to a
 * generated one at replay time (PostgreSQL's
 * `ALTER TABLE ... ALTER COLUMN ... SET EXPRESSION` only replaces an existing
 * expression; it cannot add one). Reproducing generation would mean rebuilding
 * the column, and `amount_due` is read by the AR views, so a rebuild can fail
 * for unrelated reasons and prove nothing.
 *
 * The gap is therefore guarded statically instead: `command-suite-profile`
 * fails if any command body assigns one of these columns. Both halves of the
 * fix — the guard and the offending line — belong to the `reverse_invoice_payment`
 * change, not to this one.
 */
const GENERATED_ELSEWHERE = ['invoices.amount_due'];

// The migration boundary the profile is applied before: the first migration
// that is not yet deployed to production. Everything after it is what these
// suites are actually testing, so the shape must be in place before it runs.
const BEFORE = '20261011000000';

/**
 * The shape as a hook, for a caller that must not depend on a process variable.
 *
 * `createDatabaseFixture` consults `useProductionShape()`, which is right for a
 * test suite — the shape it runs in is the suite's business. A PRODUCT artifact
 * is not: `scripts/database/generate-db-types.mjs` writes the checked-in
 * TypeScript types, and those must describe whatever columns the migrations
 * define, not whichever profile happened to be exported when it ran. Passing
 * `beforeMigration` also keeps the fixture's own default untouched, so the hook
 * cannot be defeated by an ambient variable.
 */
const appliedClients = new WeakSet();
const applyBeforeUnconditionally = async ({ client, name }) => {
  if (!shouldApplyBefore(name) || appliedClients.has(client)) return;
  await apply(client);
  appliedClients.add(client);
};

/** Production shape, flattened into a single reviewable list. */
const DIFFERENCES = [
  ...TYPE.map(([t, c, type]) => ({ t, c, kind: 'type', to: type })),
  ...DEFAULTS.map(([t, c, def]) => ({ t, c, kind: 'default', to: def })),
];

const PENDING_DIFFERENCES = [
  ...PHASE_TWO_TYPE.map(([t, c, type]) => ({ t, c, kind: 'type', to: type })),
  ...PHASE_TWO_DEFAULTS.map(([t, c, def]) => ({ t, c, kind: 'default', to: def })),
];

/**
 * Is the production shape in force for this process?
 *
 * PRODUCTION SHAPE BY DEFAULT
 *
 * Every suite that runs against a real database runs in this shape unless it
 * asks not to. The old rule was opt-in (`LEDGR_R13_LIVE_UUID_SHAPE=1`), which
 * meant a suite that never opted in modelled the repository's text columns and
 * passed while the same code failed on production — the payroll post and five
 * other commands were in exactly that position.
 *
 * An opt-in list is also a hand-kept list: it is correct only as long as
 * someone remembers to add the next suite. The default is now the shape
 * production actually has, and the exception is explicit and greppable:
 *
 *   LEDGR_R13_REPO_SHAPE=1   run in the repository's own shape
 *
 * That exception exists for the reason this module was written: the two shapes
 * are both real, and a value that adapts to its column must be exercised in
 * both. The release profile runs the database suites in both shapes.
 */
const useProductionShape = (env = process.env) => env.LEDGR_R13_REPO_SHAPE !== '1';

/**
 * Should the profile be applied before this migration file?
 * `name` is a migration filename; compared on its version prefix only.
 */
const shouldApplyBefore = (name, before = BEFORE) => String(name).split('_')[0] >= before;

/**
 * Apply the profile to an open client. `client.query` only.
 *
 * Types first, then defaults: a default whose literal must be coerced to the
 * production type cannot be set before the type change.
 */
async function apply(client, { types = TYPE, defaults = DEFAULTS } = {}) {
  for (const [table, column, type, using] of types) {
    const statement = `alter table public.${table} alter column ${column} type ${type} using ${using}`;
    try {
      await client.query(statement);
    } catch (error) {
      // Keep the PostgreSQL error intact while adding the exact profile entry.
      // Without this context, a cast failure points only to this loop and hides
      // which production-shape conversion failed during migration replay.
      const detail = `production-shape type conversion failed for public.${table}.${column} -> ${type}; USING ${using}; SQLSTATE ${error.code ?? 'unknown'}: ${error.message}`;
      error.message = `${detail}\nStatement: ${statement}`;
      throw error;
    }
  }
  for (const [table, column, def] of defaults) {
    await client.query(`alter table public.${table} alter column ${column} set default ${def}`);
  }
}

module.exports = {
  useProductionShape,
  applyBeforeUnconditionally,
  BEFORE,
  TYPE,
  DEFAULTS,
  PHASE_TWO_TYPE,
  PHASE_TWO_DEFAULTS,
  GENERATED_ELSEWHERE,
  CARRIED_NO_OPS,
  DIFFERENCES,
  PENDING_DIFFERENCES,
  shouldApplyBefore,
  apply,
};
