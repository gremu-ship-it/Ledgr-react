# Migration drift: repository vs production

**Measured:** 2026-12-06, read-only, on production `hsuhuvuxfuufrlejsatw`.
**Corrected:** 2026-12-07 — the body comparison was rebuilt on a sound basis.
The first version of this document reported 15 drifted functions; the real
number is **8**. See §2 for why, and for the two measurement errors that
produced the inflated figure.
**Scope:** every function the migrations create, plus every migration file
edited after it was applied.

Two separate questions, deliberately answered apart:

1. Which migration files on `main` were **changed after the commit that first
   added them**? (the cause)
2. For those files, does production still match the file? (the damage)

---

## 1. Files edited after being applied

Of 252 migrations at or below production's recorded head (`20270206000000`),
**36** were edited after their add-commit. Merge commits and delete-then-restore
churn are excluded: the count comes from `git diff --numstat` between a file's
add-commit and `--no-merges` history, so a file touched only by a merge is not
counted.

The full list, with net line deltas, is in the appendix.

## 2. Does production match?

434 distinct function names are created by the repository. Every one that
matters **exists** on production. Comparing bodies:

| | count |
| --- | --- |
| normalised-identical | **426** |
| genuine body drift | **8** |

### The comparison basis

Normalisation is
`md5(lower(regexp_replace(prosrc, '\s+', '', 'g')))` on the live side and
`md5(lower(re.sub(r'\s+', '', body)))` on the repository side. Two properties
are load-bearing, and getting either wrong produces a false result:

- **Whitespace is not comparable.** Production stores `prosrc` with different
  line wrapping from the repository file. Raw `md5(prosrc)` and raw
  `md5(file body)` therefore never match, whatever the bodies say. An earlier
  pass normalised CR characters only and still compared raw line layout; it
  reported 15 drifts.
- **Case is not comparable.** PL/pgSQL keywords are case-insensitive.
  `set_updated_at` is `new.updated_at = now(); return new;` on production and
  `NEW.updated_at = now(); RETURN NEW;` in the repository. A case-sensitive
  comparison calls that drift; it is a behavioural twin. Folding case moved
  `set_updated_at` out of the drift set, and the four
  `healthcare_assert_*` guards with it.

### The two errors that produced "15"

Both are recorded rather than quietly removed, because the same mistakes are
easy to repeat:

1. **Byte basis.** Live `prosrc` and file bytes differ in line wrapping. Every
   raw-hash comparison returns "not equal" regardless of content.
2. **Case.** As above. `set_updated_at` survived the whitespace fix and only
   disappeared when case was folded.

A third, different error affected two functions that were **never** drift and
are worth naming separately:

- `record_invoice_payment` and `record_expense_payment` are rewritten on
  production by `20270110000000_payment_settlement_uses_bank_account.sql`,
  which patches both bodies with `pg_get_functiondef` + `replace(...)` +
  `execute`. Applying that exact replacement to the repository body reproduces
  production's normalised hash **byte for byte**. They are not drift; they are
  a migration doing what it says. Any drift check that compares a file body to
  `prosrc` without first simulating declared dynamic patches will report false
  positives on this class.

## 3. The 8 genuine drifts, attributed

Each is attributed to the **last migration that defines it**, and tested
against **every** definition of that name in the repository, at every commit —
not just the last one. A drift is real only if *no* version in history matches
production.

| function | what production runs | behavioural difference | direction |
| --- | --- | --- | --- |
| `_ledgr_apply_stock_movement_balance` | **out-of-band edit** | Live has a `track_inventory` early-exit guard ("skip balance updates for products that don't track inventory"). That guard exists in **no commit**: `git log -S v_track_inventory --all` is empty. Live therefore skips balance propagation for non-inventory products; the repository always applies the delta. Service lines never create phantom `inventory_balances` rows on production, but would from `main`. | **Adopt production's body into the repository** (decided). It is the safer of the two. |
| `can_write_business_data` | **live is NARROWER** | Corrected 2026-12-07. Live's body lists 15 roles and deliberately omits `cashier`, `manager` and `stock_clerk`. The repository lists 18 and includes all three, plus `inventory_manager`, `sales_clerk` and `manager` are shared. The earlier entry here said "live is wider" and that live equals `b5e9714`; both were wrong, and the direction was backwards. | **Repo moves to live's 15** (decided) in a new migration, a no-op on production. Per-role write access for cashier/manager/stock_clerk is a later design, tracked as one backlog row. |
| `generate_invoice_from_valuation` | **earlier migration** `20261031000001` | Production resolves the billing contact by **name** bridge; the repository uses the `client_id` FK. Live invoices cannot follow a renamed client. | **Fold into the issue-invoice work** (decided). Cause in §4. |
| `set_user_business_access` | **as-applied** `31c2a9b` | Live reads `request.jwt.claim.role` directly -- no `auth.role()`, no `auth.jwt()`. #409 installs a guard that coalesces the GUC, `auth.role()` and `auth.jwt()`, which is a **widening**: it adds the claims-JSON paths to the GUC the live body already accepts, so it can only admit callers production currently refuses. Verified against live `pg_proc` 2026-12-07. | Landed by #409; the widening is deliberate, not a like-for-like restore. |
| `diagnose_user_login` | **as-applied** `31c2a9b` | Same guard difference, same widening. Diagnostic RPC, narrower blast radius. | Landed by #409. |
| `update_task_progress` | **unknown origin** | **None.** Semantically identical: same guards, same status mapping, same update. Differs only by layout, `public.` qualification and whitespace, and no commit produces the live form. | **No action** — formatting noise. Recorded so the count is honest. |
| `record_invoice_payment` | dynamic patch `20270110000000` | **None.** | **No action** — not drift (§2). |
| `record_expense_payment` | dynamic patch `20270110000000` | **None.** | **No action** — not drift (§2). |

So of the eight names, **three need no reconciliation at all** (two are a
declared dynamic patch, one is formatting), **two are already handled by #409**,
and **three are real work**: the stock-balance guard, the
`can_write_business_data` role set, and the valuation invoice body.

### What "unknown origin" means

`update_task_progress` and `_ledgr_apply_stock_movement_balance` cannot be
explained by the edit-an-applied-migration route — the first was never edited,
and the second exists in no commit at all. Either production never received
that migration's body, or something wrote the function out of band. This class
is invisible to any check that only compares file to file, which is why §5's
invariant is necessary but not sufficient.

The `generate_invoice_from_valuation` case is different again: production
matches an **earlier** migration whose filename sorts *after* the deployed
version, so the deploy script treats it as remote-only (§4).

### Functions that were drifts in the first pass and are not

Recorded so the method's error is visible rather than hidden:

- `_ledgr_assert_usage_limit` — 6 definitions; the last (`20261017000000`)
  matches production exactly. The first pass compared an edited, superseded
  file.
- `_ledgr_try_uuid` — single definition, matches. The first pass's "live body is
  a stub" reading came from the wrong row of a duplicate-named result set.
- `set_updated_at` — case only (§2).
- `healthcare_assert_admission_scope`, `..._allocation_scope`, `..._bed_scope`,
  `..._care_log_scope` — identical on the case-folded basis; all four match
  `20270104000000`.

## 4. Cause: as-applied vs edited-in-place, and the filename-ordering repair

Three distinct states exist, and until now the repository described only one of
them:

| state | `set_user_business_access` | `diagnose_user_login` | guard expression |
| --- | --- | --- | --- |
| as applied (`31c2a9b`) | `9d3f7216` | `33238ac0` | `current_setting('request.jwt.claim.role')` |
| repository at HEAD | `2cd3e557` | `c005f2ca` | `auth.role()` |
| production, 2026-12-06 | `9d3f7216` | `33238ac0` | `current_setting('request.jwt.claim.role')` |

Hashes are the §2 basis, truncated to 8 characters.

Production is byte-identical to the **as-applied** pair. #406 changed the file
in place after apply and nothing re-ran it.

**The guard is not missing.** Both live bodies contain `session_user` and a
`42501` raise. What did not take effect is the role-resolution refinement:
production reads one settings key, while the refinement resolves the role from
every source a caller can arrive through. A service-role call whose claim is
carried in a form the single read does not cover is refused by the body
production runs today. That is the real, narrow defect — a functional one.

Whether the EXECUTE surface around these functions is closed is a separate
question, is not a function-body drift, and is deliberately not characterised
here. It belongs to the catalogue comparison and the grant work in the
backlog.

Handled by restoring `20270205000000` to its as-applied bytes, and installing
the refinement in a new `20270207000001`.

### The filename-ordering cause

`generate_invoice_from_valuation` is the one case where the cause is known and
is **not** an edit. Migrations are applied in **version order**, but the pair
involved is ordered differently by filename:

- `20261031000001_construction_progress_valuations.sql` — the body production
  runs.
- `20261107000000_construction_client_linkage.sql` — the newer body, which
  production does not run.

`20261107000000` is later by filename *and* by git add order (`987a340`,
2026-10-21) than `20261031000001` (`81a1e8b`, 2026-10-17). Yet production runs
the older body — so the newer migration neither ran nor took effect.

`scripts/ci/supabase-link-and-push.sh` issues
`migration repair --status reverted` for migrations it considers remote-only,
and it decides that by comparing filenames against the deployed version list.
A migration whose filename sorts *after* the deployed head can be classified
remote-only and marked reverted without its statements running. That matches
the observed state:

- the recorded `statements` for `20261107000000` contain the new assignment (at
  offset 14490) and none of the old, so the file content was what the CLI
  recorded;
- the live body's normalised hash equals `20261031000001`'s body exactly;
- `20261107000000`'s own verifier asserts the new shape and would have raised
  had the file actually run against the old body.

Caveat: `20261229000000` and `20261231000000` have NULL `statements`, so a pure
`statements`-replay artefact cannot be excluded with certainty. The filename
ordering explanation is the one consistent with every observation.

## 5. The invariant

`supabase/migrations.manifest.json` pins `sha256` for each of the 252 migrations
at or below the head. `tests/database/migration_immutability.test.ts` fails if:

- any pinned file's bytes differ (the core rule),
- a pinned file was removed or renamed,
- a migration dated at or below the head is missing from the manifest,
- the manifest pins something above the head (not yet applied — still mutable),
- an entry has a malformed hash, or the head is malformed.

It is a `vitest` suite rather than a database replay so it fails in seconds on
every run, not only inside a 252-migration replay. It was verified to fire:
appending one comment to `20270205000000` fails it with both hashes shown and
exits non-zero.

**The manifest is regenerated only when production's head advances because a new
migration was applied.** If the test fails without a new head, something was
edited that should have been a new migration.

**What this cannot catch:** §3's out-of-band and out-of-order cases. The
manifest proves the repository is internally honest — it cannot prove the
database was built from it. A catalogue-level comparison against production is
the complement, and is not part of this change.

The complement that *is* needed is a scheduled check of live function bodies
against the repository, on the §2 basis, with declared dynamic patches
simulated first. Without it, the stock-balance guard — present on production
and in no commit — stays invisible.

---

## Appendix — the 36 edited migrations

base_schema +374/−186 · v_cash_flow_view +8/−1 · multi_currency_ias21 +10/−1 ·
assign_user_single_business_restriction +20 · role_aware_master_data_rls +4/−1 ·
fix_increment_amount_paid_backout +1/−1 · phase8b_reconstruct_rpcs +30/−2 ·
phase8b_reconstruct_views +4 · phase10_amount_due_trigger +61/−31 ·
ops_hardening_runtime +19/−9 · ai_data_views +22/−11 ·
fix_stock_movement_balance_trigger +27/−166 · r06_stock_balance_authority
+145/−8 · p5e_ai_branch_context +6/−5 · ic_cogs_failure_atomic +3/−3 ·
hardening_stock_cogs_backfill_grants +3/−3 · post_containment_hardening +14/−5 ·
owner_decisions_price_override_branch_stock +2/−2 · ledgr_repair_2026_09
+12/−5 · period_lock_and_invoice_approval +1/−1 · subscription_expiry_enforcement
+36/−3 · construction_procurement_traceability +17/−42 · construction_projects
+695/−52 · construction_projects_namespace +511/−64 · construction_project_boq
+222/−25 · construction_progress_valuations +268/−30 ·
construction_project_reporting +16/−16 · remove_legacy_pos_pin_non_retail +5 ·
manufacturing_bom_schema +182/−194 · manufacturing_bom_rpcs +283/−101 ·
construction_change_orders +96/−72 · payroll_full_cycle +1/−1 ·
guard_document_lifecycle_journal_reversal +17/−162 ·
journal_document_control_eligibility +264/−65 · set_user_business_access_incident
+12/−2 · revoke_anon_execute_all_functions +370/−182

## Corrections made 2026-12-07

Recorded rather than silently edited, because two of these changed a decision.

**`can_write_business_data` direction was backwards.** The earlier entry
claimed live was wider and matched `b5e9714`. Measured on live `pg_proc`: 15
roles, with `cashier`, `manager` and `stock_clerk` deliberately absent. The
repository has those three and therefore grants master-data writes that
production refuses. The consequence is the one already reflected in the
decision log -- the repository moves down to live's set, and the alignment is a
no-op on production -- but for the opposite reason to the one recorded.

**A stock clerk cannot write stock movements on production.** An earlier note
in the working files said a stock clerk could insert them. That is wrong.
`stock_movements` INSERT has a single permissive policy,
`stock_movements_writer_insert`, predicated on
`can_write_business_data(business_id) AND can_access_location(...)`. Production's
`can_write_business_data` excludes `stock_clerk`, and the guard trigger
`_ledgr_guard_stock_movement_insert` tests no helper at all. The transfer RPCs
`dispatch_stock_transfer_atomically` and
`confirm_stock_transfer_receipt_atomically` both call
`can_write_business_data` internally, so a stock clerk cannot dispatch or
confirm a transfer either. Movement rows reach the table through
`SECURITY DEFINER` execution as the function owner, not as the clerk.

**"Admitted, then stopped by a constraint" is withdrawn.** Five tables
(`bank_accounts`, `bank_reconciliation_matches`,
`bank_statement_import_metadata`, `exchange_rates`, `pos_settings`) were listed
as admitting a write that a constraint then blocked. All five require columns
with no default, so a minimal test row failed `NOT NULL` -- and Postgres checks
that before RLS is consulted. The result said nothing about the policy. Re-derived
from the predicates: four of the five refuse cashier/manager/stock_clerk through
`can_write_business_data`. `exchange_rates` genuinely admits them through
`exchange_rates_business_write` (active membership, no role test); that is a real
defect, filed as B-02.
