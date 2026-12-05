# Session 3 — Document-Correction Command Design Note

**Status:** design only. No migration, command/frontend implementation, production correction, merge, or deployment is authorised without explicit approval.

## Boundary and atomic rule

Session 3 is limited to `void_invoice`, `reverse_invoice_payment`, and `void_supplier_bill`. Each authorised command locks its complete causal set and either posts every required mirror, updates the document/payment state, and writes its evidence in one transaction, or writes nothing. Posted journals are never edited or deleted.

- **`reverse_invoice_payment`** handles one active, row-backed invoice payment: mirror its settlement journal, retain the original `invoice_payments` row with a reversal link, and recompute invoice paid/status state. It refuses a missing, duplicate, reversed, conflicting, or ambiguous settlement.
- **`void_invoice`** requires ordinary row-backed payments to be reversed first. For a Quick Income auto-paid invoice with no payment row, it mirrors the complete sale and receipt pair (plus any eligible COGS/stock effects) exactly once; it creates no payment row and the receipt mirror is the only refund effect.
- **`void_supplier_bill`** never reverses a paid supplier bill or invents a supplier-payment reversal. It can void an unpaid bill, and it can void a Quick Expense `receipt` only when that receipt has no `expense_payments` row and unambiguous settlement journal(s). Every such journal, and eligible purchase-stock effects, are in the same mirror set. A paid bill is refused regardless of whether historical data happens to contain an `expense_payments` row. `reverse_supplier_payment` is the next command after this session.

All mirrors use the command date, or a caller-supplied date validated in an **open** accounting period. A closed original document, payment, or stock period is not itself a refusal reason; a missing/closed target period is.

## Deterministic gates, authority, and refusals

Quick shapes resolve first by expected posting key where present and otherwise by same-business source linkage plus the required ledger signature: income sale (receivable debit/income credit), income receipt (cash debit/receivable credit), or expense settlement (cash credit). Key and source evidence must agree and identify one active, non-reversed journal per required role. Missing, duplicate, cross-document, conflicting, or half-reversed evidence fails closed as **historical reconciliation required**; these commands never repair a partial prior reversal.

Only an active business `owner`, `admin`, or `accountant` in branch scope may call a command—no cashier, manager, operational role, or platform shortcut. The request requires one category (`entered in error`, `cancelled and refunded`, or `other`) and nonblank free text. An accepted first execution creates **exactly one** audit entry with actor, category/text, command key, prior/result state, and mirror links; an idempotent replay returns that result without another audit entry.

Refuse and direct the user as follows: POS invoices → **POS Void/Refund**; construction valuation or retention-release invoices → **construction workflow**; insurance-claim-linked invoices → **insurance claim workflow**; credit notes and every further intentionally excluded lifecycle shape → their **designated correction route**. Stock also fails closed: for example, an invoice that shipped tracked stock and whose stock was later transferred or sold cannot be voided; a supplier bill/receipt whose purchased stock was later consumed, sold, or transferred cannot be voided. No stock or journal mirror is posted in either case.

## Payment retention and reporting gate

The implementation must add a payment reversal link (proposed: `invoice_payments.reversal_journal_entry_id`, plus reversal timestamp metadata) rather than delete the original payment row. The production audit found no current payment-reversal link and no current exclusion in these direct reporting/operational-reporting readers: `v_ai_kpis`; `generate_cash_forecast`; `get_dashboard_metrics`; `get_portfolio_summary`; `get_project_pnl`; `get_pos_owner_analytics`; `get_pos_shift_report`; `get_pos_shift_report_details`; and `close_pos_shift_command`.

Therefore this note makes **no claim of current reporting compliance**. Approved implementation must make all nine read only rows whose reversal link is null, with an acceptance test covering every reader. Payment history and backup/export retain and label the reversed row; they do not filter it away.

## Read-only production aggregate

The aggregate used only counts for the two designated real businesses—no customer data, document identifiers, or monetary values. “Structural eligible” still excludes target-date/period, authority, reason, and execution-time race checks; it is not approval to correct anything.

| Anonymised business | Quick Income: settlement/no row → structural eligible | Quick Expense: settlement/no row → structural eligible | Paid supplier bills: with row / without row |
| :-- | --: | --: | --: |
| Business 1 | 6 → 6 | 7 → 7 | 0 / 0 |
| Business 2 | 515 → 27 | 432 → 432 | 1 / 0 |

## Deferred screens

If implementation is later approved, invoice/bill pages will gain contextual **Void** and **Reverse payment** actions; the journal footer will give document-controlled cancellation/support guidance; and Audit Log/PDF wording will say verification is unavailable until rebuilt, without “try again later.” `S3-DEMO-001` remains preserved. This note does not approve implementation or historical correction.
