# Invoice / Ledger Integrity Remediation Design Note

**Recorded:** 2026-12-04 UTC

**Status:** design only — no production change, migration, data correction, or implementation is authorised by this note.

**Data handling:** customer names, document identifiers, balances, and actor identities are deliberately excluded. The related detailed worksheets are private to the principal and are not repository artifacts.

---

## 1. Problem statement and invariant

An invoice is an accounting lifecycle, not one independently reversible journal row. Its issuance, settlement(s), stock/COGS effects, header state, payment evidence, and audit evidence must either remain coherent or be changed together in one server transaction.

The reporting bridge for posted accounting lines uses journal entries with status `posted` **and** `reversed`. A complete original/mirror pair therefore nets to zero. `draft` entries are not ledger postings. A report or correction path must never retain only one side of a reversal pair unless the product has explicitly modelled and documented that surviving economic effect.

The remediation target is prospective integrity. Historical reconciliation remains read-only until a separately authorised accounting decision exists.

## 2. Current-path boundary

There are two materially different paths today:

1. **Generic journal reversal.** `reverse_journal_entry` atomically creates the mirror and marks one original journal entry `reversed`. The repository then performs payment back-out, document-status mutation, source voiding, stock handling, and audit work in later client calls. Those later operations are not one server transaction; some are best-effort/error-logged.
2. **POS correction void.** `void_pos_sale_command` is a POS-specific server command that mirrors its eligible entries, handles stock, updates the document, and records the correction in the database transaction. It is not a generic invoice-void facility.

The generic reversal route is the live path to contain first. It must not be treated as a substitute for an invoice-void workflow.

## 3. PR sequence

### PR 1 — live-path invoice-linked reversal refusal **only**

This is the first mergeable PR and its scope is deliberately narrow.

**Change**

Add a server-side pre-write guard to `reverse_journal_entry`:

- After authority and row-lock checks, but before creating a reversal row or changing the original, determine whether the journal is invoice-linked.
- Detect linkage by the journal source/document relationship and by a settlement/payment link; include invoice COGS entries whose source resolves to the same invoice. Do not rely only on `invoices.journal_entry_id`, because it can point to a settlement entry.
- If invoice-linked, raise a stable validation error (for example SQLSTATE `22023`) explaining that the entry must be corrected through the future atomic invoice-void command. The command must make **zero writes** in this case.
- Preserve existing reversals for unrelated manual, expense, and payroll journals; preserve the existing rejection of reversal-of-a-reversal.
- Keep the guard server-side. No browser condition, client retry convention, UI hiding, or report filter is a security/integrity control.

**Required tests**

- Issuance, receipt/settlement, and COGS journal forms for one synthetic invoice each refuse with no journal/header/payment/stock/audit delta.
- An unrelated eligible journal still reverses normally and remains idempotently protected by the existing reversal state.
- Authentication, business/branch authority, period lock, and a simultaneous-attempt case remain fail-closed.
- The POS atomic correction path is not silently redirected to raw journal reversal.

**Explicitly out of scope for PR 1**

- A generic invoice-void command.
- Header repair, bank-reconciliation report changes, payment-command rewrites, historical data correction, migration/backfill, and user-interface workflow changes.
- Any change to POS or healthcare behaviour beyond regression proof that their existing command paths are unaffected.

### PR 2 — atomic generic invoice-void command

Create one authorised, idempotent server command for a general invoice correction. It must:

1. lock the invoice and applicable payment/journal/stock rows in one database transaction;
2. re-authorise business and branch access inside the command and honour accounting-period locks;
3. enumerate the complete causal set: issuance, every settlement, COGS/inventory effects, and already-existing correction state;
4. either mirror the complete supported set or refuse before mutation when the invoice requires a distinct refund/credit-note policy;
5. update the invoice to the canonical void state without writing a generated/computed `amount_due` column directly;
6. preserve auditability through correction rows and mirror journals, never delete or overwrite accounting history;
7. apply stock reversal at the original movement cost in the same transaction when stock has actually moved; and
8. return an idempotent result keyed by a durable command key.

A paid-invoice void must make the cash/refund disposition explicit. The command must not quietly reverse cash in the ledger while omitting a corresponding product-approved refund treatment, and it must not silently delete historical payment rows.

No post-commit browser follow-up, swallowed error, or best-effort stock/source-document write may be used to complete the lifecycle.

### PR 3 — payment-path and overpayment hardening

`record_invoice_payment` already locks the parent invoice and rejects a positive payment above the outstanding balance plus its documented tolerance before it inserts a payment or settlement journal. Preserve that behaviour and verify every supported entry point reaches it.

The follow-up must:

- refuse direct/bypass payment mutations or protect them with equivalent server enforcement;
- retain the invoice row lock so concurrent payments cannot race the balance check;
- prove a rejected overpayment leaves payment rows, header amounts/status, and journals unchanged; and
- report pre-command/historical exceptions without clamping, deleting, or rewriting them.

### PR 4 — header-versus-ledger integrity check and report alignment

Add a read-only integrity projection/check, initially for staff/internal reconciliation. It should use the same all-`posted`/`reversed` journal-line effect as the accounting bridge and classify at least:

- issuance evidence missing from a non-draft invoice lifecycle;
- a draft header with recognition entries;
- paid/void header states that disagree with trade-debtors effect;
- one-sided issuance or settlement reversals;
- payment total/header amount differences and overpayment; and
- stock/COGS evidence that is left outside a correction set.

The check must identify a document by a stable internal key and rely on deterministic source/posting-key evidence; it must not infer issuance from `invoices.journal_entry_id` alone. It is a detector, not a historical repair mechanism.

Bank-reconciliation book balance and match-line functions need a separately reviewed, explicit reversal policy. They must not use a posted-only filter that omits the original marked `reversed` while displaying its posted mirror as a standalone line. The correction must make paired treatment and reconciliation eligibility explicit, then test the before/after pair across the requested date range.

## 4. Acceptance criteria before historical remediation is considered

1. A server-only invoice-linked reversal guard is deployed and has zero-write refusal proof.
2. The generic atomic void command covers a synthetic issued, paid, stocked invoice and rolls back completely on each injected failure/closed-period/authorisation rejection.
3. Receipt/settlement, issuance, COGS, stock, header, payment, and correction/audit records are reconciled as one command result.
4. Payment overage and concurrent-payment rejections leave no partial writes.
5. The integrity projection flags deliberately-created one-sided states and stays clean for each supported happy path.
6. Bank-reconciliation functions have an approved pair treatment with regression tests.
7. A separate written accounting authorisation exists before any customer-specific historical correction, reclassification, deletion, backfill, or status change.

## 5. Non-goals and safeguards

- Do not fix the issue with a client-only orchestration flow or a report-only filter.
- Do not collapse `reversed` and posted mirror entries by hiding evidence without an accounting policy.
- Do not use an `invoices.journal_entry_id is null` check as the issuance predicate.
- Do not mutate production records during investigation or deployment preparation.
- Do not add customer data to repository documentation, test fixtures, commit messages, pull-request text, or pushed branches.
