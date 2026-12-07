# Migration drift: repository vs production

**Measured:** 2026-12-06, read-only, on production `hsuhuvuxfuufrlejsatw`.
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

376 functions are created by the repository. All 376 **exist** on production —
**0 absent**. Comparing bodies:

| | count |
| --- | --- |
| normalised-identical | **361** |
| genuine body drift | **15** |

Normalisation is `md5(replace(prosrc, chr(13), ''))`. That detail is the whole
finding's foundation, and getting it wrong produced a false result first:

> A raw `md5(prosrc)` comparison reported **61** drifts. Production lands most
> Ledgr bodies with CRLF line endings, so 46 of those 61 were formatting. Only
> the CRLF-normalised comparison is meaningful. It was confirmed on
> `_ledgr_construction_date`: live length 598 vs repo 582, hash **equal** —
> the 16 extra bytes are exactly 16 carriage returns.

The 40-function cluster from `20261021000000` matched exactly once normalised,
so it was formatting only and is not drift.

## 3. The 15 genuine drifts, attributed

Each is attributed to the **last migration that defines it**, not to the first
or to whichever file looked suspicious. Attribution matters: five of these
functions are last defined by files that were *never edited*, which rules out
"someone edited an applied migration" as the explanation for them.

| function | last-defining migration | file edited? | vs production |
| --- | --- | --- | --- |
| `set_user_business_access` | `20270205000000` | **yes** | production runs the as-applied body (see §4) |
| `diagnose_user_login` | `20270205000000` | **yes** | same |
| `can_write_business_data` | `20260728000008` | yes | edited in place after apply |
| `_ledgr_apply_stock_movement_balance` | `20260928000001` | yes | edited in place after apply |
| `record_expense_payment` | `20261011000002` | no | **production-only divergence** |
| `record_invoice_payment` | `20261011000002` | no | **production-only divergence** |
| `generate_invoice_from_valuation` | `20261107000000` | no | **production-only divergence** (production matches the *earlier* `20261031000001` body) |
| `update_task_progress` | `20261203000000` | no | **production-only divergence** |
| `set_updated_at` | `20261231000000` | no | **production-only divergence** (production matches the *earlier* `20260708000000` body) |
| `healthcare_assert_admission_scope` | `20270104000000` | yes | edited in place after apply |
| `healthcare_assert_allocation_scope` | `20270104000000` | yes | edited in place after apply |
| `healthcare_assert_bed_scope` | `20270104000000` | yes | edited in place after apply |
| `healthcare_assert_care_log_scope` | `20270104000000` | yes | edited in place after apply |

Two names were drifts in the first pass but **not** on attribution, and are
recorded so the method's error is visible rather than hidden:

- `_ledgr_assert_usage_limit` — defined in 6 migrations; the last
  (`20261017000000`) matches production exactly. The first pass compared against
  the edited file `20261006000000`, which had been superseded.
- `_ledgr_try_uuid` — single definition in `20261012000000`, and it matches. The
  first pass's "20874 → 107, live body is a stub" reading was an artefact of
  comparing the wrong row from a duplicate-named result set.

### The pattern worth naming

Six functions last defined by migrations that were **never edited** still
differ from production. Being unedited, they cannot have drifted by the
edit-an-applied-migration route. Either production never received that
migration's body in the first place, or something re-wrote the function out of
band. This class of drift is invisible to any check that only compares file to
file, which is why §5's invariant is necessary but not sufficient.

The `set_updated_at` and `generate_invoice_from_valuation` cases are the clearest:
in both, production matches an **earlier** migration's body. A later migration
that was supposed to replace them appears not to have taken effect.

## 4. `set_user_business_access` / `diagnose_user_login`

Three distinct states exist, and until now the repository described only one of
them:

| state | `set_user_business_access` | `diagnose_user_login` | guard expression |
| --- | --- | --- | --- |
| as applied (`31c2a9b`) | `a8e0280a` | `6d0d9f0d` | `current_setting('request.jwt.claim.role')` |
| repository at HEAD (#406) | `a57815e3` | `6b847a17` | `auth.role()` |
| production, 2026-12-06 | `a8e0280a` | `6d0d9f0d` | `current_setting('request.jwt.claim.role')` |

Production is byte-identical to the **as-applied** pair. #406 changed the file
in place after apply and nothing re-ran it.

**The guard is not missing.** Both live bodies contain `session_user` and a
`42501` raise, and it refuses anon, authenticated and PUBLIC: those are closed by
the EXECUTE revokes, which did take effect. What did not take effect is the
`auth.role()` refinement. `auth.role()` falls back to
`request.jwt.claims ->> 'role'` when the GUC is unset; the raw GUC read does not.
So a service-role call whose claim arrives only in the claims JSON — which the
GoTrue-compat layer does for some connection modes — is refused by the body
production runs today. That is the real, narrow defect.

Handled by restoring `20270205000000` to its as-applied bytes, and installing
the refinement in a new `20270207000001`.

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

**What this cannot catch:** §3's six production-only divergences. The manifest
proves the repository is internally honest — it cannot prove the database was
built from it. A catalogue-level comparison against production is the
complement, and is not part of this change.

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
