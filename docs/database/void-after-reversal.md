# Void after reversal

**Migration:** `supabase/migrations/20270215000000_void_invoice_after_reversal.sql`
**Owner decision:** voiding an invoice after its payment has been reversed is
intended behaviour. An invoice with any *active* payment is still refused.

This migration changes three function bodies and no schema. No column, table,
index or grant is added, removed or altered.

## What was wrong

`reverse_invoice_payment` (20270212000000) does the right thing: it posts a
mirror of the settlement, keeps the `invoice_payments` row, sets
`reversal_journal_entry_id`, and puts the invoice back to `sent` with
`amount_paid = 0`. The application then offers *Void invoice next*.

That offer could never be taken up:

| Symptom | Cause |
| --- | --- |
| `void_invoice:paid` | `invoice_void_eligibility` counted **every** `invoice_payments` row. A reversed payment keeps its row, so its own reversal left the invoice un-voidable for ever. |
| A second cash mirror | `_ledgr_invoice_void_journals` resolved the reversal's **mirror** as a receipt, and the **settlement it mirrors** as a receipt too. Voiding then posted a mirror of the mirror: cash −40 on a flow that should have netted to zero. |

Both are now fixed, and the second one is why the resolver work is in this
migration rather than being a one-line change to the gate: fixing only the gate
would have let the user void, and the void would have corrupted the ledger.

## The rule

An invoice may be voided when it has **no active payment** — that is, no row in
`public.v_active_invoice_payments` (the reader added by 20270203000000). Rows
whose `reversal_journal_entry_id` is set are history and do not block.

Then one of two shapes:

* **`quick_income`** — the invoice has a live sale and a live receipt in the
  ledger. The command mirrors both, as it always did.
* **`header_only`** — no active payment, no live sale journal, no stock
  movements sourced to the invoice, no cost entry, VAT period not filed, period
  open. There is no ledger consequence to reverse, so the command writes
  `status = 'void'` and `amount_paid = 0`, records **one** audit entry, and posts
  **no journal at all**.

Two refusals deliberately survive:

* **Paid, no journal, no payment rows** (old Quick Income rows) is still
  `void_invoice:missing_sale`. `amount_paid > 0` with nothing in the ledger to
  prove it is refused rather than guessed at.
* **Stock released with no sale journal** is still
  `void_invoice:reconciliation`, because the stock would have to be returned but
  the entry that released it cannot be proved.

## The resolver

`_ledgr_invoice_void_journals(uuid, uuid)` now classifies every candidate
`journal_entries` row with an explicit exclusion before deciding what is live:

| `exclusion` | Meaning |
| --- | --- |
| `not_posted` | `status <> 'posted'` — a draft is not a journal yet. |
| `reversal_source` | `source_type = 'reversal'` — a reversal is never a sale or a receipt. |
| `reversal_mirror` | the entry is some payment's `reversal_journal_entry_id`. |
| `reversed_settlement` | the entry is a payment's `journal_entry_id` **and that payment has been reversed**. |

Only `exclusion IS NULL` reaches the sale/receipt classifier. Each exclusion
lives in exactly one place: the COGS lookup is `status = 'posted'` only and does
not repeat them, because a duplicated exclusion makes a break fixture pass for
the wrong reason (the marker survives in the arm that no longer runs).

Note that `source_type` alone would not be enough. A reversal is tagged
`source_type = 'reversal'` and keyed by the payment id, but the settlement it
cancels is still `source_type = 'invoice'` with a `:settlement:` posting key.
`reversed_settlement` is what removes it, and it is why cash nets to zero.

## The guided path, end to end

```
journal-backed invoice  ->  paid  ->  reversed  ->  void
  sale mirrored once, every account nets to zero

builder invoice (no sale journal)  ->  paid  ->  reversed  ->  void
  header-only: one audit row, no journal, no stock

two payments, one reversed  ->  refused  (void_invoice:paid)
```

## Proof

* `tests/database/void_invoice_after_reversal.test.js` — 97 assertions against a
  real PostgreSQL, in both the text and production's uuid column shapes.
* `tests/release/generated-shape.test.ts` —
  `GENERATED-SHAPE.VOID-AFTER-REVERSAL` drives pay → reverse → void on the shape
  where `invoices.amount_due` is a real generated column.
* `src/pages/__tests__/InvoicesPageVoidAfterReversal.test.tsx` — the page asks
  the server and offers the void when the answer is eligible.
* The migration's own `DO $postcheck$` block asserts the bodies it just wrote. It
  matches on `THEN '<arm>'` and on whole `WHEN` arms rather than on bare marker
  strings, so a dead arm cannot keep it green.
