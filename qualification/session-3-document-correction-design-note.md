# Session 3 — Document-Correction Command Design Note

**Status:** design only. Boundary, authority, Option A period rule, and half-reversed refusal posture are accepted. No migration, command/frontend implementation, production correction, merge, or deployment is authorised without explicit approval.

## Boundary and atomic rule

Session 3 remains limited to `void_invoice`, `reverse_invoice_payment`, and `void_supplier_bill`. A command locks its causal set and either posts every mirror, changes document/payment state, and writes one audit entry in one transaction, or writes nothing. Posted journals are never edited or deleted.

- **`reverse_invoice_payment`** mirrors one active, row-backed settlement, retains its `invoice_payments` row with a reversal link, and recomputes invoice paid/status state.
- **`void_invoice`** requires ordinary row-backed payments to be reversed first. A no-row Quick Income shape mirrors the sale and receipt pair once and creates no payment row. Its source-linked sale stock is returned to the original location at original cost; later sales or transfers do **not** block the void.
- **`void_supplier_bill`** never reverses a paid supplier bill. It can void an unpaid bill, or a Quick Expense `receipt` with no `expense_payments` row, only with unambiguous settlement journal(s) and eligible purchase stock. Paid bills are refused regardless of payment-row shape. `reverse_supplier_payment` is next after this session.

Mirrors use the command date or a caller date validated in an **open** accounting period. A closed original document, payment, or stock period is not itself a refusal reason; a missing/closed target period is.

## Gates, authority, and COGS

Quick shapes resolve by posting key where present, otherwise same-business source linkage plus ledger signature: sale (receivable debit/income credit), receipt (cash debit/receivable credit), or expense settlement (cash credit). Each required role must resolve to exactly one active, non-reversed journal. Missing, duplicate, cross-document, conflicting, or half-reversed evidence is **historical reconciliation required**; no command repairs a partial prior reversal.

Each tracked invoice line must resolve to its original sale stock movement; a costed movement also needs exactly one active, deterministically linked COGS entry. Missing source stock, or missing, duplicate, reversed, or unlinked COGS, is refused as historical reconciliation—not a sale/receipt/stock void with a warning—because returning inventory and crediting COGS when the original debit is absent or unprovable creates a new inventory/COGS mismatch. Supplier-bill/Quick Expense downstream stock remains a refusal: later consumption, sale, or transfer cannot be unwound safely.

Only an active business `owner`, `admin`, or `accountant` in branch scope may call a command. The request requires `entered in error`, `cancelled and refunded`, or `other`, plus nonblank free text. A first accepted execution writes exactly one audit entry with actor, category/text, key, before/after state, and mirror links; an idempotent replay returns it without another entry.

## Routes and payment reporting

POS invoices use the working POS Sales History **Void**/**Refund** actions and deployed `void_pos_sale_command`/return commands. Construction has valuation/retention generation and release but no cancel of an issued linked invoice; insurance has settlement but no linked-claim cancel/void; and there is no generic credit-note cancel action. The latter three refusal messages say **“Contact support.”**

Today no payment reversal link or report exclusion exists. Retain a link on the original payment (proposed `reversal_journal_entry_id` plus timestamp). A database trigger rejects a non-null link for a POS invoice; its test proves a POS attempt fails and a non-POS command path succeeds. Leave `close_pos_shift_command`, `get_pos_owner_analytics`, `get_pos_shift_report`, and `get_pos_shift_report_details` unchanged: the trigger means they cannot encounter an invoice-payment reversal link. A separate readers PR adds one security-invoker active-payments view (`reversal_journal_entry_id IS NULL`) and changes only `v_ai_kpis`, `generate_cash_forecast`, `get_dashboard_metrics`, `get_portfolio_summary`, and `get_project_pnl` to use it. History and backup retain and label reversed rows.

## Read-only production aggregate and reconciliation

The previous business-by-business aggregate table used a superseded anonymous selector and is deliberately retired from this repository note. It must not be read as evidence about the currently designated businesses. Their identities and read-only results remain chat-only; this note contains no business names, UUIDs, document identifiers, monetary values, or durable selector definition.

If a future approved design review needs an aggregate, it must rerun the all-time predicate against the then-current designated scope and record only a non-identifying combined result. The predicate is: paid, non-deleted Quick documents with no payment row and posted, source-linked sale/receipt or expense-settlement evidence. “Eligible” additionally applies the exact-link, lifecycle, COGS, and supplier-stock gates; target-period, authority, reason, and race checks remain execution-time gates. Historical figures from the superseded selector—including any downstream-stock or COGS breakdown—are not carried forward.

## VAT, delivery, and deferred screens

The first-release `void_invoice` VAT guard is deliberately narrow: only a **non-POS, addressable, tax-carrying** document can reach it. For that document's original tax period, any non-`void` `vat_standard` return in `pending`, `filed`, `paid`, or `overdue` blocks the command and the user-facing refusal says **“Contact support.”** A `void` return does not block, but a replacement non-`void` return does. The command never edits a generated return, its totals, PDF, or historical report. This is a future command guard only; it does not authorize a VAT-summary implementation, document correction, or a POS command change.

Pending-return generation is idempotent, and the reviewed code returns an already-generated row unchanged; no reviewed path establishes an overdue recalculation. Even so, the command rule treats `pending` and `overdue` as blocking states until the supported tax-adjustment/amendment workflow is designed. Session 5 retains VAT-summary Rule A and the shared POS filed-period exposure treatment; POS void/refund remains on its existing POS correction path for this release.

After approval, use a separate reader/guard foundation PR first (link column, non-POS trigger and test, active-payments view, five reader changes), then a command migration/command PR, then frontend Void/Reverse-payment actions and journal-footer/Audit Log/PDF wording. The future Command PR must add an idempotency table with RLS and **no client grants**, and one guided row-backed paid-invoice action that reverses the payment and then voids the invoice atomically. Command tests cover zero-write refusals, injected-failure rollback, duplicate key, concurrent calls, authority and period denial, ledger and stock tie-out, and manual reversal and POS remaining unaffected. `S3-DEMO-001` remains preserved. This note does not approve implementation or historical correction.
