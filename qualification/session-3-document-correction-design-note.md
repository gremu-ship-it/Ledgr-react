# Session 3 — Document-Correction Command Design Note

**Date:** 2026-12-05 UTC
**Status:** design only. No migration, implementation, production action, historical correction, frontend PR, merge, or deployment is authorised pending explicit approval.

## Scope and invariant

Session 3 is limited to `void_invoice`, `reverse_invoice_payment`, and `void_supplier_bill`; existing generic-reversal containment and POS Void/Refund stay unchanged. A supported correction changes its document, journals, payment state, stock effect, and audit evidence in **one transaction**, or changes nothing. Posted journals are never edited or deleted: the command posts complete mirrors and refuses incomplete or ambiguous evidence before writing.

Each command authenticates, re-authorises, locks its causal set deterministically, enforces period controls, and stores a durable `(business, command kind, command key)` idempotency record. The private trusted-journal bridge is usable only after those checks; a client cannot supply a bypass marker.

| Command | Supported result | Refuse before mutation |
| :-- | :-- | :-- |
| `reverse_invoice_payment` | Locks an active linked payment, invoice, and settlement journal; posts one mirror; retains payment evidence with a reversal link; recomputes `amount_paid` and status atomically. | Missing/ambiguous settlement, already reversed payment, closed original payment period, or authority/branch failure. |
| `void_invoice` | After standard payments are reversed, mirrors complete issuance/COGS/eligible-stock effects and sets the canonical void state without writing computed `amount_due`. It also supports the canonical Quick Income receipt-pair below. | One-sided evidence, downstream stock, special lifecycle, closed original period, or an unsupported payment/refund shape. |
| `void_supplier_bill` | For an unpaid `expenses`/`expense_lines` bill with classifiable journals and purchase movements, mirrors journals, voids the bill, and reverses eligible purchase stock at original cost. | Supplier payment, GRNI/receipt match, downstream stock, missing/ambiguous link, or closed original period. No supplier-payment reversal is invented. |

## Required decision rules

- **Paid-sale cash:** `reverse_invoice_payment` posts the sole receipt mirror—the one cash/refund effect. It never also posts a separate refund journal. A different tender/account or unconfirmed refund is refused for a future explicit refund/credit-note workflow.
- **Quick Income:** the auto-paid shape has `invoice:<id>:sale` and `invoice:<id>:receipt` journals but no payment row. `reverse_invoice_payment` refuses it. `void_invoice` supports it only when both entries and eligible COGS/stock are complete; it mirrors sale and receipt once, adds no payment row, and uses the receipt mirror as the sole refund effect. Missing receipt evidence or a different/unconfirmed refund is refused.
- **Half-reversed documents:** never guess or complete a missing half. All three commands refuse with zero writes; the dry run marks them `missing or one-sided evidence` / `historical reconciliation required`.
- **Supplier stock sold, consumed, or transferred:** `void_supplier_bill` refuses it; an approved supplier-credit/stock-adjustment process is outside this session.
- **Closed original period:** refuse. These commands do not use a current-date mirror to bypass a closed original document, payment, or stock period. Reopening or a separately authorised open-period adjustment is outside Session 3.
- **Refused types:** POS invoices (use POS Void/Refund), construction-retention invoices, insurance-claim invoices, and credit notes need their own lifecycle commands.
- **Authority, reason, audit:** only a platform admin or active business `owner`, `admin`, or `accountant` in permitted branch scope may call a command; a nonblank reason is mandatory. In the same transaction record `invoice_voided`, `invoice_payment_reversed`, or `supplier_bill_voided` with actor, reason, command key, prior/result state, and linked journal/payment/stock identifiers. This does not claim Audit Log chain verification while the verifier is unavailable.
- **Replay and races:** same key and payload returns the committed result; a mismatched replay fails. Causal locks and the unique command record make a concurrent different-key request see the completed correction and refuse—never duplicate mirrors.

## Non-mutating dry-run for the two real businesses

Before enabling a command, run a per-business **read-only** dry run for the two principal-designated real businesses. It joins document headers/lines, payments, journal links/posting keys, reversal pairs, and stock movements—without RPCs, `FOR UPDATE`, DML, seed data, configuration change, or document action.

Classify each candidate as `eligible`, `reverse payment first`, `unsupported/special lifecycle`, `missing or one-sided evidence`, or `historical reconciliation required`; reconcile expected journal/stock deltas but do not apply them. Repository reporting contains only per-business category counts; document IDs, customer data, values, and treatment remain in the principal’s private worksheet. No bulk execution, backfill, status rewrite, or correction follows: every future live correction needs separate written accounting authorisation.

**Approval requested:** approve this boundary and dry-run posture before any implementation begins.
