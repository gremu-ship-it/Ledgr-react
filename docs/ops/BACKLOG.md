# Backlog

Rows here are decisions waiting on their owner. None of them is authorised work
yet; each records what is known, what the options are, and what evidence would
settle it. Newest first.

---

## B-18 — `lab_tech` verification needs an explicitly authorized atomic command

**Status:** proposed · **Found:** 2026-12-18 · **Severity:** high before enabling `lab_tech` accounts.

The current verification path reads radiology orders and updates
`patient_visits.stage` / result-review flags without the corresponding
`radiology_read` / `patients_write` permissions or affected-row checks. Do not
enable `lab_tech` accounts on this path until verification is moved to an
atomic RPC with explicit authorization, scoped row checks, and a test proving
that denied or stale targets cause no partial mutation. This consultation
results fix does not implement that RPC or change verification behavior.

---

## B-17 — Insurance settlement missing-RPC fallback is non-atomic

**Status:** done · **Follows:** insurance generated-column fix, PR #466.

**Resolution:** Invoice-linked claims now fail closed on every error from the
atomic `settle_insurance_claim` RPC. The client no longer treats `42883`,
`PGRST202`, or any message mentioning the RPC as permission to post a journal
and update the claim/invoice in separate requests. `SettleClaimModal` does not
auto-retry; it keeps the dialog open on failure and uses the repository's safe
operator-message helper for database errors.

**Separate follow-up (out of B-17):** Claims without an `invoice_id` still use
the existing client-side journal and claim-update path. Its atomicity and retry
behavior should be assessed separately; B-17 does not change that path.

---

## B-16 — Branch-bound `payroll_manager` branch filter dropdown on employee list

**Status:** done · **Found:** 2026-12-15 · **Severity:** low
**Follows:** B-10 (`EmployeeListPage.tsx`, PR #453) and B-15.

**What happened:** On `EmployeeListPage.tsx`, the branch filter dropdown
listed every active branch (plus "All branches" and "Unassigned Branch") even
for a branch-bound `payroll_manager`, so choosing a branch outside their
scope returned zero results.

**Resolution:** Scope `EmployeeListPage.tsx` with
`branchBoundId = role === 'payroll_manager' ? (currentBusiness?.branch_id ?? null) : null`,
filter the branch dropdown to that single branch (omitting out-of-scope
branches, "All branches", and "Unassigned Branch"), and pass `branchBoundId`
into `getEmployees`. `owner`, `admin`, `accountant`, and unbounded
`payroll_manager` users remain organisation-wide.

---

## B-15 — Branch-bound `payroll_manager` RLS across payroll tables (`can_view_payroll`)

**Status:** done · **Found:** 2026-12-06 · **Severity:** medium (P2 — owner decision required, no fix in PR #451)
**Observed in:** `supabase/migrations/20261208000001_payroll_permission_tiers.sql` and `supabase/migrations/20260728000009_role_aware_user_has_role.sql`.
**Resolved in:** `supabase/migrations/20270228000000_employee_branch_isolation_rls.sql` and `supabase/migrations/20270228000001_employee_branch_command_gates.sql` (evidence: `tests/release/payroll-rls.test.ts` PAYROLL.RLS.BRANCH-* records and the static contracts `src/lib/__tests__/payrollBranchIsolationMigration.test.ts` and `src/lib/__tests__/payrollCommandGatesMigration.test.ts`).

**What happened:** The `SELECT` policies on `pay_runs`, `pay_run_lines`,
`pay_run_component_details`, and `employees` relied solely on
`public.can_view_payroll(business_id)`, which checks `role IN ('owner', 'admin',
'accountant', 'payroll_manager')` and `is_active = true` without checking
`business_users.branch_id`. Unlike `branches` and `departments` (which enforce
`can_access_branch`), a branch-bound `payroll_manager` could read rows belonging
to other branches across those payroll tables at the RLS layer.
(`CostCentreReportPage` pushes the branch filter in its query for a branch-bound
`payroll_manager`, so other branches' lines do not reach that screen, but RLS
itself did not enforce it.)

**Resolution — RLS (`20270228000000_employee_branch_isolation_rls.sql`):**
composes the existing DEC-03 predicate
`public.can_access_branch(business_id, branch_id)` with the payroll tier on
every branch-attributed table, through four new STABLE SECURITY DEFINER helpers
(`can_access_payroll_employee`, `can_access_payroll_line`,
`can_access_payroll_run`, `can_access_payroll_legacy_run`) that derive the
branch from the owning employee (`employees` uses the column directly;
`pay_run_component_details` goes through `pay_run_lines`). All twelve
branch-attributed tables get four `TO authenticated` policies
(`{table}_payroll_read/insert/update/delete`); the SELECT/INSERT/UPDATE
predicates AND the payroll tier with the branch predicate, the DELETE stays
`can_admin_business_data`.

**Header rule (settled):** a `pay_runs` / `payroll_runs` header is readable or
updatable only when the caller has NO branch restriction
(`can_access_branch(business_id, NULL)` — owner/admin/accountant, or an
unbranched `payroll_manager`) or when the header has at least one line and
EVERY line belongs to an employee in the caller's branch. A line-less header is
visible only to an unbound caller; a mixed-branch run (any foreign line) is
hidden from a bound manager and therefore cannot be approved or extended by
one. Inserting a header is limited to unbound payroll writers
(`can_write_payroll(business_id) AND can_access_branch(business_id, NULL)`), so
a bound manager's direct or offline-sync `payroll_runs` / `pay_runs` insert is
a plain RLS 42501. Line writes also require the header to be in the caller's
scope, so a bound manager cannot graft their employee onto another branch's
run. `pay_components`, `tax_bands` and `leave_types` have no branch dimension
and keep the business-wide tier; the four legacy tables (`employee_allowances`,
`employee_deductions`, `payroll_runs`, `payroll_employee_lines`) and
`paye_bands` move from `{public}`-role policies to `{authenticated}` with their
predicates unchanged. Table privileges are aligned across all sixteen tables
(`authenticated` S/I/U/D, `anon`/PUBLIC nothing, `service_role` ALL), which is
also what first makes the legacy tables exercisable in the repository replay.
Behaviour by role: `owner`, `admin` and `accountant` remain org-wide even with
a `branch_id` (DEC-03); a `payroll_manager` with `branch_id IS NULL` keeps
legacy org-wide scope; a branch-bound `payroll_manager` reaches only rows
attributed to that branch and never an unassigned (`branch_id IS NULL`) row.

**Resolution — command gates (`20270228000001_employee_branch_command_gates.sql`):**
the six payroll/leave commands are redefined verbatim except for their gate.
`can_write_business_data` itself is unchanged (still excludes
`payroll_manager`); each command replaces it with the B-15 role matrix:

| command | roles |
| --- | --- |
| `calculate_pay_run`, `accrue_leave` | owner, admin, accountant, or an unbranched `payroll_manager` |
| `post_pay_run`, `reverse_pay_run` | owner, admin, accountant only |
| `submit_leave_request`, `approve_leave_request` | owner, admin, accountant, or a `payroll_manager` inside branch scope (`can_access_branch` on the employee's branch) |

The three id-only commands (`post_pay_run`, `reverse_pay_run`,
`approve_leave_request`) resolve authority through the target row's business
BEFORE reading or locking it, so a missing row and a forbidden row both answer
`P0001` (no P0002-versus-authority-refusal oracle). PR #465's
`20270307000000_command_gate_operator_refusals.sql` changes the six command
gates from `42501` to `P0001`, retaining their messages and predicates. These
gate refusals occur before any INSERT/UPDATE/DELETE, so a refused command
mutates nothing. Grants remain unchanged (`authenticated`, `service_role`;
never `anon`/PUBLIC). Pay-run screens using `operatorMessage` can display the
server refusal; direct RLS denials remain `42501`.

### B-15 follow-up — leave refusal display

**Status:** implemented · pending review/merge · **Follows:** B-15 / PR #465.

Leave-request submissions and decisions, and leave accrual, now show safe
operator refusal text through `operatorMessage`; unexpected errors retain a
translated fallback with a quotable reference. Regression tests cover both
screens, validation copy, and masking of unexpected database details.

## B-14 — Per-period / multi-run view on the cost-centre payroll report

**Status:** proposed · **Found:** 2026-12-06 · **Severity:** low
**Follows:** B-09 (`CostCentreReportPage.tsx`, PR #451).

**What is missing:** `CostCentreReportPage` lets a user pick one posted pay run
at a time and reports gross pay, employer cost, PAYE, pension, total deductions,
and net pay for that single run. There is no date-range or multi-period selector
to aggregate cost centres across a quarter or fiscal year, nor a side-by-side
period comparison.

**What it would take:** add a period/date-range mode alongside single-run
selection in `CostCentreReportPage` that fetches all posted `pay_runs` in the
selected range, sums `pay_run_lines` and `pay_run_component_details` across those
runs (with `fetchAllRows` paging), and exports the multi-period totals to CSV.

---

## B-13 — Other screens log raw PostgREST errors whose `details` can carry row contents

**Status:** implemented · pending review/merge · **Found:** 2026-12-15 · **Severity:** medium (row values reach error tracking)

The central logger (`src/lib/logger.ts`) writes to the console and, for `error`/`fatal`,
to Sentry via `captureException` / `captureMessage`. Sentry initialisation in
`src/main.tsx` sets `sendDefaultPii: false` and a `beforeSend` that strips request
cookies and `event.extra` — but `beforeSend` does not scrub `exception.values[].value`,
so whatever an `Error`'s message carries still reaches Sentry. There is no field-level
redaction in the logger itself.

Several screens pass a raw error (or its `.message`) to `log.error` / `log.warn`, which means
a PostgREST constraint error's `details` text can reach error tracking: `toRepositoryError`
concatenates `details` into every `ValidationError` message for 23505/23503/23514
(`RepositoryError.ts:126-127`), and screens log those errors whole (e.g. `ExpensesPage.tsx`,
`IncomePage.tsx`, `QuickExpenseMobile.tsx`, `QuickIncomeMobile.tsx`, `JournalRepository.ts`).
The pay-run path was just hardened (`payRunUtils.ts` `safeErrorDetails` masks
`Failing row contains (…)` and `Key (…)=(…)` values before logging) — that masking should
be shared, or applied at the logger/Sentry boundary, so every screen gets it.

**Resolution in TARGET 1E:** `src/lib/logSanitizer.ts` now scrubs logger messages, context values, and error objects before console or Sentry output. PostgREST errors retain safe diagnostic codes while raw details, row payloads, SQL/query fields, and sensitive context are redacted. The Sentry `beforeSend` scrubber also sanitizes exception values, request data, breadcrumbs, and tags while preserving safe diagnostic context. Regression coverage is in `src/lib/__tests__/logger.test.ts` for direct and nested PostgREST errors and Sentry exception events. Found while adding the masked `details` payload to the pay-run path (PR #450).

---

## B-09 — Cost-centre payroll report with CSV export

**Status:** done · **Found:** 2026-12-06 · **Severity:** medium
**Lost with:** `PayrollPage.tsx` (`CostCentersTab`), removed in #436 as unreachable.

**What it did:** a per-branch/per-department payroll report over a chosen pay run
or the live employee set — employee, branch, department, cost centre, gross, PAYE,
employee pension, other deductions, net — with a "Export Cost Center Report (CSV)"
button. It also displayed configured PAYE bands and the `tpr_pension` tax config
alongside the figures.

**Why it matters:** `journal_lines` now carry `branch_id` and `department_id`
(the whole point of CORE-010), so the data this report needs is correct and
newly reliable. Branch Performance reports exist elsewhere, but nothing presents
payroll cost by cost centre or exports it.

**What it would take:** a report page reading `pay_runs` + `pay_run_lines` joined
to `employees`/`branches`/`departments`, reusing the existing CSV helper
(`services/dataBackupService.csvCell`). The query is the part that already
existed; the tab can be rebuilt rather than resurrected.

---

## B-10 — Branch and department filters on the employee list

**Status:** done · **Found:** 2026-12-06 · **Severity:** low
**Lost with:** `PayrollPage.tsx` (`EmployeesTab`), removed in #436.

**What it did:** filtered the employee directory by branch and by department,
including explicit "Unassigned Branch" and "Unassigned Department" views, plus a
filtered-view label.

**Why it matters:** #436 added a Branch column and a per-row no-branch flag, so
the gap is visible but not filterable. With 15 branches at `<CUSTOMER_BUSINESS_ID_A>` the list
becomes hard to audit; "Unassigned Branch" was the fastest way to find exactly
the employees that block a pay run.

**Note:** `getEmployeesMissingBranch` already answers the "unassigned branch"
case for the pay-run screen; surfacing it as a list filter is the cheap first
step. Branch/department filter options need `findActive` for both, already
available.

---

## B-11 — Payroll breakdown CSV export

**Status:** proposed · **Found:** 2026-12-06 · **Severity:** low
**Lost with:** `PayrollPage.tsx` (`PayrollRunsTab`), removed in #436.

**What it did:** "Export Breakdown (CSV)" for the selected pay run — per-employee
gross, deductions, net for that run.

**Why it matters:** the pay-run detail page shows the breakdown on screen but
offers no export. Whatever an employer currently does with that file (payroll
file to a bank, an accountant, a spreadsheet) now has no path.

**What it would take:** a button on `PayRunDetailPage` building rows from
`pay_run_lines` + `pay_run_component_details`; the old exporter is a small
function (`downloadPayrollCsv`) and porting it is mechanical.

---

## B-12 — Employee CSV import entry point

**Status:** done · **Found:** 2026-12-06 · **Severity:** medium
**Lost with:** `PayrollPage.tsx`; `ImportEmployeesModal.tsx` still exists but was
orphaned — nothing imported it.

**What it did:** "Import CSV" / "Bulk Import" opened a modal that parsed a CSV of
employees and created them in bulk. It was reachable from the employee tab's
toolbar and from the empty state.

**Resolution:** Wired `ImportEmployeesModal` into `EmployeeListPage.tsx` from
both the directory header ("Import CSV") and the empty state, passing
`lockedBranchId={branchBoundId}` for branch-bound `payroll_manager` users and
invalidating `['payroll-employees', businessId]` on success. `importEmployees`
in `src/services/dataImportService.ts` requires `employee_number` per row (no
random fallback), preserves branch and department/cost-centre resolution while
enforcing the CORE-010 branch-required rule when a business has active branches
and restricting branch-bound `payroll_manager` imports to their assigned branch,
and uses an atomic-batch-then-retry strategy so valid rows commit and failed rows
are reported with exact row numbers while the modal remains open for inline
correction and retry of failed rows only.

---

## B-08 — When a business has no active branches, payroll should not require one

**Status:** proposed · **Found:** 2026-12-06 · **Severity:** low (no customer is
in this state today)
**Raised by:** the CORE-010 review. **No code change made; the rule below is
proposed, not implemented.**

**Proposed rule:** when a business has zero active branches, payroll does not
require a branch. Today the requirement is unconditional: `calculate_pay_run`
and `post_pay_run` raise `23502` for any included employee whose `branch_id` is
NULL, and neither function has a "this business has no branches" path. The
employee form already gets this right — it only requires a branch when at least
one active branch exists (`countActiveBranches()`) — so the form and the
database disagree for a zero-branch business.

**Why it is not urgent:** production has 19 businesses and none with employees
and zero branches. Every business with employees has 2–15 active branches. The
zero-branch case is reachable only in tests, which is why it is a backlog row
rather than a fix.

**What the change would touch:** both functions in
`20270106000000_payroll_branch_attribution.sql` (as a new migration; that one is
applied), plus the regression that the pay-run screen's blocker list already
returns early when `countActiveBranches() === 0`.

**Evidence that would settle it:** a business with employees, zero branches, and
a payroll they expect to post.

---

## B-07 — A paid bill cannot be un-paid: no `reverse_supplier_payment` exists

**Status:** open · **Found:** 2026-12-11 · **Severity:** medium (a paid bill is
permanently unvoidable through the UI)
**Raised by:** the refusal audit over the `void_supplier_bill` resolver fielded by
`20270216000000`. **No code change made.**

### What the audit found

The gate refuses `void_supplier_bill:paid` for any bill carrying a row in
`public.expense_payments` — one such bill exists on production
(`<CUSTOMER_BUSINESS_ID_A>`, `<SAMPLE_PAID_BILL>`, 2 payment rows, 3 posted journals). That refusal is
correct: voiding a bill whose settlement is already posted in the ledger would
leave the settlement stranded. But there is **no path that reverses the
settlement first**, so the bill can never reach an eligible state:

- `public.reverse_supplier_payment` does **not** exist on production
  (`pg_proc` count 0). It is named as the next piece of work in
  `qualification/session-3-document-correction-design-note.md`, and that note is
  the only other place in the repository that mentions it.
- `public.reverse_invoice_payment` exists, but only for **sales** invoices, and
  refuses anything POS before it looks at the payment at all.
- `reverse_journal_entry` refuses any expense-linked journal outright, so the
  settlement cannot be unwound by hand either.

### Why the two journals must be resolved by posting key, not by `source_type`

A paid bill's journals all carry `source_type = 'expense'` and
`source_id = <bill id>`, so the pair cannot be told apart by type. They are
distinguished by their posting keys:

| purpose | posting key |
|---|---|
| purchase (credits creditors) | `expense:<bill id>` |
| each settlement (debits creditors) | `expense:<bill id>:payment:<payment id>` |

Confirmed on `<SAMPLE_PAID_BILL>`: one `expense:<BILL_ID>` entry and two
`expense:<BILL_ID>:payment:<uuid>` entries, all `posted`. The
`:payment:` suffix joins back to the exact `expense_payments` row whose
`journal_entry_id` points at it — so the payment row, the journal and the
posting key are three views of one settlement and can be cross-checked against
each other.

**A build must resolve by posting key and verify all three agree**, not trust
`expense_payments.journal_entry_id` alone: 13 `invoice_payments` rows on this
same production database have `journal_entry_id = NULL`, and a settlement row
written the same way would be silently treated as unposted and skipped.

### What the action has to do, when it is built

1. Find the settlement journal by
   `posting_key = format('expense:%s:payment:%s', bill_id, payment_id)`.
2. Refuse if it is not `posted`, is already mirrored by a
   `supplier_bill_void_commands` row, or if the amount disagrees with the
   payment row.
3. Post the mirror through `reverse_journal_entry` only if that helper can be
   widened for expense settlements — it currently refuses them all — or post it
   directly in the shape `void_supplier_bill` uses, recording it in the
   command table so the resolver's `reversal_mirror` exclusion recognises it.
4. Only then re-evaluate the bill's own void eligibility: `void_supplier_bill`
   refuses while any live purchase journal exists, and the purchase entry stays
   `posted` until the bill itself is voided, so reversing the settlement has to
   be what lets the void through — not a shortcut around that check.

Until this exists, the refusal message is honest ("this bill has been paid")
but the user has no next step. That is the finding.

---

## B-06 — The key-change branch of the stock-balance trigger is untested

**Status:** open · **Found:** 2026-12-12 · **Severity:** low (unreachable today)
**Raised by:** the void_supplier_bill resolver work, while reading the trigger.

`public._ledgr_apply_stock_movement_balance()` (installed by
`20270208000000_stock_balance_track_inventory_guard.sql`) has four branches,
and the `track_inventory` guard sits in front of all of them:

| branch | covered by |
|---|---|
| `INSERT` | `stock_movement_balance_trigger.test.js` and `stock_balance_track_inventory_guard.test.js` |
| `DELETE` | `stock_balance_track_inventory_guard.test.js` (disables `trg_stock_immutable` for one statement) |
| `UPDATE`, same business/product/location, quantity changed | `stock_movement_balance_trigger.test.js` (`set quantity = 3`) |
| `UPDATE`, same, quantity NOT changed | same file (`set notes = …`) |
| **`UPDATE` that moves the row to another product or location** | **nothing** |

The last one is the untested branch. It subtracts the old quantity from the old
balance and adds the new quantity to the new one.

### Why it is low severity rather than a live defect

`trg_stock_immutable` refuses UPDATE and DELETE on `stock_movements` outright
("Create a reversal movement instead"), so the branch is **unreachable through
any supported path**. The suite that reaches the DELETE branch has to
`disable trigger trg_stock_immutable` for one statement to get there at all. So
this is a hole in the test matrix, not a known bug: nothing is currently
miscalculating.

The branch is also the only one the guard does *not* short-circuit safely for a
non-tracked product — but that is moot while it cannot be reached.

### What would settle it

A fixture that disables the immutability guard for one statement, moves a
movement between locations, and asserts both balance rows — the source
decremented, the destination incremented, and the sum across the two unchanged.
Same technique the guard suite already uses for its DELETE case.

---

## B-05 — Backup verification compares row COUNTS only, and `webhooks` is not on the list

**Status:** open · **Found:** 2026-12-12 · **Severity:** medium (silent data loss)
**Raised by:** the audit follow-up on what the weekly backup job actually proves.

`.github/workflows/backup-verify.yml` runs weekly (`17 3 * * 1`) and on dispatch.
It restores a dump into a throwaway Postgres and runs
`scripts/verify-backup.sh`, whose own header says what it does: *"assert that row
counts for a set of core tables match the live source"*.

**Row counts.** A restore that keeps every row but corrupts every value — a
collation change, a truncated column, a lost default, a zeroed numeric — passes.
The check proves the restore had the right *shape*, not that the rows survived.

**Coverage.** `TABLES` omits tables that exist on production and hold state that
a business would miss:

| table | production rows today | in `TABLES`? |
|---|---|---|
| `webhooks` | 0 | yes |
| `webhook_deliveries` | 0 | **no** |
| `supplier_bill_void_commands` | 2 | **no** |
| `reverse_invoice_payment_commands` | 0 | **no** |

`webhooks` is the case the owner's note names. It is on the list but verifies
**as 0 = 0**, so today the check would pass with the table absent from the
restore entirely. `webhook_deliveries` and both idempotency tables are not
listed at all — and `supplier_bill_void_commands` already holds 2 rows, so it is
the first of these to carry state a restore could actually lose.

Measured 2026-12-12 against production. Note the two command tables are not
optional bookkeeping: they are what makes a void or a payment reversal
idempotent, so losing them silently re-opens a double-post.

### What is not being proposed here

Nothing about *how* to widen it is decided. Adding tables is trivial; replacing
counts with a content checksum needs a canonical ordering and a decision about
which columns are volatile (`updated_at`, generated columns), or it will fail
every week for the wrong reason. That choice is the owner's.

### What would settle it

A count check on every table that holds user state, plus **at least one**
content assertion per table — a `md5` over a stable projection, or a per-column
null/zero census that catches zeroing without depending on row order. And a
fixture proving the widened check FAILS on a restore with a dropped table and on
one with a zeroed column, so it cannot become another green tick over an empty
table.

---

## B-04 — Revaluation needs net book value to include the revalued amount

**Status:** awaiting an accountant's decision. The action is refused until then.
**Opened:** 2026-12-06. **Raised by:** the Revalue Asset investigation.
**Owner decision on record:** keep the button, refuse with a clear message.

### Why it is refused rather than fixed

`fixed_assets.net_book_value` on production is

```sql
net_book_value double precision
  GENERATED ALWAYS AS (acquisition_cost - accumulated_depreciation) STORED
```

`AssetRepository.revalue()` writes exactly three columns — `revaluation_date`,
`revalued_amount`, `revaluation_surplus_account` — and **none of them is an input
to that expression**. Measured against a real database (cost 1000, accumulated
depreciation 200, revalue to 1200):

| column | after the revaluation |
| --- | --- |
| `revalued_amount` | 1200 |
| `net_book_value` | **800** ← unchanged |
| `depreciable_amount` | 800 |

So the journal posts, the ledger says the asset is carried at 1200, and the
register, the disposal gain and every NBV-based report keep saying 800 — for
ever, with nothing to reconcile them. Two assets had been revalued on production
at the time of the measurement, so this was latent rather than live.

### What the obvious fix gets wrong

```sql
coalesce(revalued_amount, acquisition_cost) - accumulated_depreciation
```

gives **1000**, not 1200. The revalued amount is the new *gross carrying amount*,
so accumulated depreciation must be restated with it (IAS 16.35: the asset is
restated to its revalued amount and accumulated depreciation is either
eliminated against the gross carrying amount or proportionately restated). A
generated column cannot do that arithmetic from the columns that exist.

### What a real fix needs

1. An **accountant's decision** on the method — restate accumulated depreciation
   as zero (eliminate against gross) or restate it proportionately.
2. A **schema change** to `net_book_value` (and probably `depreciable_amount`),
   plus a backfill rule for any asset already carrying a `revalued_amount`.
3. Because `net_book_value` is generated, the change is a column rebuild on a
   populated table — a separate, rehearsed migration, not a patch.

### Where the refusal lives

- `revalueAsset()` in `src/services/FixedAssetsJournalService.ts` throws
  `RevaluationUnavailableError` as its first statement: no journal, no post, no
  command row, no column written.
- `RevalueAssetModal` in `src/pages/AssetsPage.tsx` stays visible and shows the
  refusal instead of a form.
- Pinned by `src/services/__tests__/revalueAssetRefusal.test.ts` and
  `src/pages/__tests__/AssetsPageRevalueRefusal.test.tsx`; the database side —
  that the column really is generated and that writing it raises 428C9 — is
  `FIXED-ASSETS.REVALUE-REJECTED` in `tests/release/generated-shape.test.ts`.

---

## B-01 — Six production-only `business_users` policies: adopt or drop?

**Status:** awaiting owner decision. No code change made.
**Opened:** 2026-12-06.
**Raised by:** the anon-exposure work that became `20270207000000`.

### The gap

Production's `public.business_users` carries **11 policies**. Staging carries
**5**. The 5 are the ones this repository defines, in
`20260815000003_phase8b_rls_policies.sql`:

| policy | cmd | roles | predicate |
| --- | --- | --- | --- |
| `business_users_member_read` | SELECT | public | `user_id = auth.uid() OR is_business_member(business_id)` |
| `business_users_platform_admin_read` | SELECT | public | `is_platform_admin(auth.uid())` |
| `business_users_admin_write` | INSERT | public | `can_admin_business_data(business_id)` |
| `business_users_admin_update` | UPDATE | public | `can_admin_business_data(business_id)` both sides |
| `business_users_admin_delete` | DELETE | public | `can_admin_business_data(business_id)` |

The other **6** exist only on the hosted project. Measured read-only from
`pg_policy` on production, 2026-12-06:

| # | policy | cmd | roles | predicate | git history |
| --- | --- | --- | --- | --- | --- |
| 1 | `bu_insert_self` | INSERT | anon, authenticated | `true` | **none** |
| 2 | `bu_select` | SELECT | public | `user_has_role(business_id,'viewer') OR user_id = auth.uid()` | name appears only in comments |
| 3 | `bu_update` | UPDATE | public | `user_has_role(business_id,'owner')` | **none** |
| 4 | `bu_delete` | DELETE | public | `user_has_role(business_id,'owner')` | **none** |
| 5 | `Users can read own memberships` | SELECT | public | `user_id = auth.uid()` | **none** |
| 6 | `business_users_accept_invitation` | SELECT | authenticated | `user_id = auth.uid()` | name appears only in comments |

Policy 1 is dealt with separately: `20270207000000` drops it. It is listed here
only so the count reconciles (11 → 10 after that migration).

"Git history" is `git log -S"<name>" -- supabase/migrations`. Four of the six
have no commit that ever mentioned the name. The other two are named in comments
describing production shape — in `20260728000010` and `20270204000000` — but no
migration creates them. So these are hand-applied or legacy dashboard objects,
not repository history.

### Why this is a decision and not a cleanup

**Adopting** them means writing them into a migration and accepting
`user_has_role(..., 'owner')` as the write predicate on membership. That is
*narrower* than the repo's `can_admin_business_data` (owner **or** admin): policy
3 and 4 would let an owner edit or delete a membership but silently refuse an
admin who is permitted by `business_users_admin_update`. RLS is OR-ed across
policies, so adopting them does not tighten anything — `business_users_admin_*`
already grants the wider access. Adopting them would add nothing except
fidelity to production's current shape.

**Dropping** them means production and staging converge on the 5 repository
policies. Two risks to settle first:

1. **`20270204000000_read_view_isolation.sql` rebuilds `business_members` as a
   `security_invoker` view over `business_users`.** Its header records that reads
   were verified against production carrying all six of these policies, and
   names `bu_select`, `Users can read own memberships` and
   `business_users_accept_invitation` as part of that read surface. That
   verification does *not* prove those three are load-bearing:
   `business_users_member_read` appears to cover the same rows
   (`user_id = auth.uid() OR is_business_member(business_id)` covers both the
   own-row and the member cases). "Appears to" is the reason this is not done.
2. **`bu_update` / `bu_delete` are owner-only.** Dropping them while
   `business_users_admin_update` / `_admin_delete` remain changes nothing at the
   policy level (OR), but it does remove a second, narrower statement of intent
   that someone may be relying on when reading the catalog.

Neither risk is expensive to retire: a replay with the six removed, then the
`business_members` read path and the team-management page driven against it,
answers risk 1 directly. That is a small, self-contained test — it does not need
production access.

### Options for the owner

- **A — Drop all five.** Converge on the repository's 5. Requires the
  `business_members` read-path test above first. Widens nothing: the admin
  policies already grant what the dropped ones grant or less.
- **B — Adopt all five into a migration.** Preserve production's shape
  verbatim. Adds no access, and commits the repo to `user_has_role(...,
  'owner')` on membership writes, which contradicts the documented team
  contract that admins may manage members.
- **C — Adopt only where they are narrower, drop the rest.** Mixed, and the
  worst of both: two policies would express an intent the other two contradict.

**Recommendation: A**, gated on the `business_members` read-path test. Recorded
here; not started.

### What is NOT in question

`bu_insert_self` (policy 1) is not part of this decision. It granted
`{anon, authenticated}` an unchecked INSERT, and `authenticated` **does** hold
INSERT on the table on production, so it was live rather than inert — RLS admits
an INSERT when any INSERT policy passes, so it bypassed
`business_users_admin_write`'s predicate. Only the `r01_guard_membership_write`
trigger stood in front of it. `20270207000000` removes it and asserts
`business_users_admin_write` is the sole INSERT policy afterwards.

## B-02 — `exchange_rates`: cashier/any active member can delete rates an accountant authored

Found by re-deriving the five mislabelled "admitted-then-constrained" tables
from production policies on 2026-12-07. It is not the `can_write_business_data`
alignment: it survives that change, because it never consults the helper.
Depends on the stock clerk fix instead -- the same absent role check appears on
`stock_movements`, and both want one `can_write_business_data`-shaped
predicate rather than an active-membership test.

Production's `exchange_rates` has four write policies that overlap badly:

  INSERT  exchange_rates_business_write   business_id in (active memberships)   <-- admits everyone
  INSERT  exchange_rates_insert           user_has_role(business_id,'accountant')
  UPDATE  exchange_rates_business_update  can_write_business_data AND source='manual'
  UPDATE  exchange_rates_update           user_has_role(business_id,'accountant')

INSERT is a permissive OR. `exchange_rates_business_write` admits any
`is_active` member with no role test at all, so `exchange_rates_insert` adds
nothing: a cashier, a stock clerk and a viewer all satisfy the first predicate.
Measured on the only cashier membership in production (business
d38e4ce8-…-5288a7): can_write_business_data = false, user_has_role(accountant)
= false, and the INSERT predicate = true.

The row is then reachable for deletion without the author check. `authenticated`
holds DELETE on `exchange_rates`, `exchange_rates_business_update` requires
`can_write_business_data`, and the legacy `exchange_rates_update` requires
`accountant` -- but a DELETE is governed by a DELETE policy, not by the UPDATE
policies, so the only thing that stops a deletion is the DELETE command's own
policy. Confirm that before treating this as exploitable; if DELETE has no
role test either, then any active member can remove another user's rates.

Recommendation: drop `exchange_rates_business_write`, leaving
`exchange_rates_insert` as the only INSERT path; give DELETE an explicit
`user_has_role(...,'accountant')` policy; and require `source='manual'` on the
legacy `exchange_rates_update` so a rate pulled from the provider cannot be
edited by hand. None of this is in scope for the 408/409 pair.

Also worth folding in: production has 15 roles in `can_write_business_data`
but only six roles actually occur in `business_users` (owner 19, admin 7,
supervisor 6, accountant 3, cashier 1, inventory_manager 1). Nine of the fifteen
names are unexercised, so per-role decisions cannot be validated against real
data yet.

---

## B-03 — Generated list files must never be hand-merged

**Status:** open (migration-manifest generator added; port-list generation remains manual) · **Found:** 2026-12-08 · **Severity:** high (gates go silently blind)

`tests/release/legacy-database-ports.test.ts` and
`supabase/migrations.manifest.json` are **generated lists**: one row per file on
disk. When two branches each add a row at the same position, git merges the two
hunks as a *text* conflict-free result and silently keeps one side. Nothing
complains, because both edits are individually well-formed.

This happened. PR #409 added a manifest entry for
`set_user_business_access_auth_role_guard.test.js` and, in the same commit,
removed the entry for `bu_insert_self_drop.test.js` (it had been placed where
that entry was). PR #410 then inserted two new entries at the slot #409 had
given the auth-role guard. The merge kept #410's side, so `main` ended with 29
standalone test files and 28 manifest entries — and the suite **throws at
module load**. `run.mjs` turned that into `HARNESS.EXECUTION BLOCKED`, exit 2,
and CI's `elif [ $rc -eq 2 ]; then exit 0` reported success. The legacy-port
suite executed nothing for a day, and nine ports were broken behind a green
tick.

**Rule from here on:** after any conflict in a generated list file — and after
any merge that touches one — do not resolve it by hand. Delete the conflict side
you are unsure of and **regenerate** the file from the working tree:

- `supabase/migrations.manifest.json` — regenerate from the migrations
  directory; entries are `(file, sha256)`, head is `max(version)`.
- the port manifest in `tests/release/legacy-database-ports.test.ts` — the
  `contracts` array must list every `tests/database/*.test.js` exactly once.

**Migration-manifest regeneration (TARGET 1E):** the repository had no
migration-manifest generator; `tests/database/migration-manifest.ts` is a
verifier, not a generator. The canonical generator is now
`npm run database:migration-manifest:generate`. It takes the production head
and count from this read-only Supabase SQL Editor query:

```sql
SELECT max(version)::text AS production_head,
       count(*)::int AS migration_count
FROM supabase_migrations.schema_migrations;
```

For the production metadata checked for this update, the result was head
`20270321000000`, count `297`; the checkout also contains 297 migrations up to
that head. Before regeneration, the manifest recorded head `20270227000000`
with 274 entries; it now records `20270321000000` with 297 entries (23 added,
no prior migration hashes changed). The manifest was regenerated, not
hand-edited, with:

```sh
npm run database:migration-manifest:generate -- \
  --production-head 20270321000000 \
  --expected-count 297 \
  --source-ref main
```

**Guards now in place** (PR 2a): `LEGACY.PORT.MANIFEST-COMPLETE` fails on an
unregistered, missing or duplicated entry, and the module-load throw now names
the offending files instead of saying only "does not cover". `ci.yml` fails any
`HARNESS.*` BLOCKED outcome and consults the reviewed allowlist on
`pull_request` and `push`, not only on `schedule`. `tests/ci/release-gate-failure-semantics.test.mjs`
pins those CI semantics as text.

**Still open:** the migration manifest now has a canonical generator, but
running it is still a manual step and the committed JSON remains hand-editable.
The port manifest still has no generator and remains hand-editable, so the
cross-branch port-list failure mode is not fully closed and B-03 stays open.
A single `make regen-lists` target — or generating both files at test time from
the tree, with the committed copies used only as drift checks — would make the
failure mode impossible rather than merely loud. B-08 remains deferred and was
not changed as part of TARGET 1E.
