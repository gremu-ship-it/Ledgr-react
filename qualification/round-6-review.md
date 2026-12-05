# Round-6 review — the six principal decisions (2026-12-04)

Branch `arena/863f6b60-ledgr-react`, base `d8457ca` (round-5 record). Scope discipline for this round: **no merge, no workflow dispatch, no writes to production or staging** — every database change is a *prepared* file the principal applies (items 1 and 4), and every cloud query this round was **read-only** (`SELECT` against `pg_catalog`/`information_schema` on `hsuhuvuxfuufrlejsatw`). No product code, tests, or CI jobs were altered. No token-shaped literals appear in any committed file (GH013).

---

## §1 Item 1 — Production remediation split into Part A + Part B (prepared, applied by the principal)

### 1.1 Decision and file layout

The round-5 combined prepared migration is **superseded**. Per the principal's decision ("approved in two parts, applied by me, not by you"; "Part B, separate file: replace CREATE OR REPLACE with ALTER FUNCTION … Rollback = RESET"), the work is now four files under `qualification/prepared-migrations/`:

| File | Role |
|---|---|
| `20270128000000_round5_partA_revoke_and_realtime_prepared.sql` | **Part A** — OP-1 revoke `EXECUTE` on `find_user_by_email`; OP-2 revoke privileges on the 15 production-only tables; OP-3 remove the 4 patient tables from the `supabase_realtime` publication |
| `20270128000100_round5_partB_log_table_change_search_path_prepared.sql` | **Part B** — `ALTER FUNCTION public.log_table_change() SET search_path = public, pg_catalog` (R4-F2) |
| `20270128000200_round5_adopt_prod_protective_triggers_prepared.sql` | Item 4 adoption migration (§4) |
| `20270128000300_round5_drop_outofband_tables_prepared.sql` | Item 4 drop-15 migration (§4) |

**Deleted as superseded** (principal decision 2026-12-04): `20270128000000_round5_prod_hardening_prepared.sql` and `20270128000000_remove_phi_tables_from_realtime_publication.sql`. Op-number mapping from the old combined file: OP-1/OP-2 unchanged; old OP-4 (realtime) renumbered OP-3; old OP-3 (pin via `CREATE OR REPLACE`) → Part B as `ALTER FUNCTION`.

### 1.2 Part A gate — COMPLETED, read-only, production, 2026-12-04

The principal's precondition ("first confirm on production (read-only) that no function or view references the 15 tables") was executed and **satisfied**. Scan: `pg_proc.prosrc` (ALL schemas), `pg_get_viewdef` over every view/matview (0 matviews; 28 user views), `pg_policies` (`qual` + `with_check`), `pg_get_constraintdef`, `pg_rewrite.ev_action`, plus an FK/`pg_depend`/trigger census over the 15 tables:

* No application function, view, policy, CHECK constraint, trigger, or rule references the 15 tables.
* Foreign keys: only the 8 internal to the set (`bom_components→bom_versions→boms`; `work_order_lines`, `production_runs`, `mrp_recommendations→work_orders`; `production_run_lines→production_runs`; `mrp_recommendations→mrp_runs`; `inpatient_daily_rounds→inpatient_admissions`). No inbound FKs from outside.
* Single external hit: `realtime.apply_rls` (Supabase **platform** function) mentions `subscriptions` — platform-internal, runs with elevated privileges, unaffected by the revokes. Recorded; no action.

The scan is recorded in both Part A and Part B headers and in the drop-15 file (which re-checks it **at apply time** — the 2026-12-04 scan is a point-in-time fact; the apply-time re-scan is the binding gate).

**Re-confirmed 2026-12-04 (Stage-1 item 1, fresh read-only production scan):** identical results — reference scan over `pg_proc.prosrc` (ALL schemas), `pg_get_viewdef` (views + matviews), `pg_policies`, `pg_get_constraintdef`, `pg_rewrite.ev_action` with word-boundary matching returned exactly **one** hit: `realtime.apply_rls` (Supabase platform function; recorded, no action). FK census: the same 8 internal FKs, **zero** inbound from outside the set. Non-internal triggers on the 15 tables: **0**. Materialized views: 0. All 15 tables present. ⇒ Part A's precondition is **satisfied as of this scan**; Part A and Part B are ready for the principal to apply (the principal applies; this session performs no cloud writes).

### 1.3 Part B — no body rewrite, complete enumeration, `RESET` rollback

`ALTER FUNCTION … SET search_path` adds a `proconfig` entry only: the body stays **byte-identical** to the production definition (verified in validation, §1.5), the 16 attached triggers keep their attachment, and `SECURITY DEFINER` is preserved. The file enumerates every unqualified reference in the production body with justification: (1) table `audit_log` (2 refs — resolves through the pinned `public`); (2) types `jsonb, uuid, text, text[], timestamptz, inet` (pg_catalog); (3) functions/operators `to_jsonb, now, current_setting, COALESCE, array_agg, encode, NULLIF`, `IS DISTINCT FROM`, `||`, casts (pg_catalog); (4) already-qualified `extensions.digest` and `auth.uid()` (immune); (5) `TG_OP/TG_TABLE_NAME/NEW/OLD` (not name resolution). Rollback: `ALTER FUNCTION public.log_table_change() RESET search_path;` — restores the exact pre-state (verified).

### 1.4 Post-apply behaviour of the pin (both files' headers)

Under `search_path = public, pg_catalog`, every unqualified reference resolves to exactly the object it resolves to today; the only change is that a hostile schema placed earlier in a future default path can no longer hijack resolution inside a `SECURITY DEFINER` function (R4-F2, P2).

### 1.5 Validation — 23/23 PASS, local only

`qualification/artifacts/r5-round5b-validation.mjs` (embedded PostgreSQL 17.10; logs `R5-round5b-validation.log` + `.raw.log`):

* **S1** — Part A + Part B against prod-shape stubs (exact live ACL on `find_user_by_email`; 15 tables with the 11/4 grant split; unpinned `log_table_change` with the verbatim prod body + 3 attached triggers incl. one doubled table; 7-table publication): pre-shape verified → clean apply → every post-state asserted (execute revoked for anon/authenticated, postgres kept; zero surviving privileges across 15×2×6; PHI unpublished, 3 others kept; pin present; **body byte-identical**; SD + triggers intact) → idempotent re-apply (skip notices) → rollbacks restore the exact pre-state (Part B via `RESET`).
* **S2** — adoption migration on a fresh repo-shaped DB: apply clean; 9 functions + 19 triggers; pin + SD shape; idempotent; **functional firing** of every adopted guard (single not doubled audit writes with hash chain; audit immutability; balance-on-posting; posted-line freeze; period-close draft block + `closed_at/closed_by` stamping; closed-period write block; IAS 21 currency lock; stock immutability).
* **S3** — drop-15: an external view first **aborts** the migration at the apply-time pre-check; after removal all 15 drop child-first with no `CASCADE`; re-apply is a verified no-op.

The superseded combined file's own harness (`r5-prepared-migration-validation.mjs`, 14/14 PASS) remains in `qualification/artifacts/` as the round-5 record. **Nothing was executed against production or staging.**

### 1.6 Exact `main` diff when the principal applies Part A + Part B

The prepared files live **outside** the push path (`qualification/prepared-migrations/`). To apply, the principal moves the two files (contents unmodified) into the migration corpus and merges to `main` inside an approved window:

```
A  supabase/migrations/20270128000000_round5_partA_revoke_and_realtime_prepared.sql   (copy of the prepared Part A, byte-identical)
A  supabase/migrations/20270128000100_round5_partB_log_table_change_search_path_prepared.sql   (copy of the prepared Part B, byte-identical)
```

That is the **entire** diff: 2 added files, 0 modified, 0 deleted. No product code, no test, no CI file changes. `supabase db push` applies each file in one transaction; every op is guarded, and each file's post-apply checks `RAISE` on mismatch, so a failed post-check leaves **no partial state**. Apply order: Part A, then Part B (order-independent in practice — Part B does not depend on Part A — but A→B matches the record).

Database effect on `main` apply (production + any environment that replays the corpus):

1. `find_user_by_email(text)` — `EXECUTE` revoked from `PUBLIC`, `anon`, `authenticated`; `postgres`/`service_role` retained. (Round-5 §2a: zero callers.)
2. The 15 production-only tables — `ALL PRIVILEGES` revoked from `anon` and `authenticated`. The 11 formerly-granted tables lose SELECT/INSERT/UPDATE/DELETE/REFERENCES/TRIGGER; the other 4 had no anon/authenticated grants (revoke is a guarded no-op there). RLS/policies are **untouched** (item 4: R4-F3 unchanged in policy).
3. `supabase_realtime` — `patient_visits`, `prescriptions`, `lab_orders`, `radiology_orders` removed from the publication; `NOTIFY pgrst, 'reload schema'` sent. The other 3 published tables remain.
4. `log_table_change()` — `search_path = public, pg_catalog` pinned; body, volatility, `SECURITY DEFINER`, and all 16 trigger attachments unchanged.

### 1.7 Post-apply checklist (4 steps, all read-only)

Run after the push completes, against production:

1. **OP-1 — execute revoked, owner roles intact:**
   ```sql
   SELECT has_function_privilege('anon','public.find_user_by_email(text)','EXECUTE')          AS anon_exec,     -- f
          has_function_privilege('authenticated','public.find_user_by_email(text)','EXECUTE') AS authn_exec,    -- f
          has_function_privilege('postgres','public.find_user_by_email(text)','EXECUTE')      AS pg_exec,       -- t
          has_function_privilege('service_role','public.find_user_by_email(text)','EXECUTE')  AS svc_exec;      -- t
   ```
2. **OP-2/OP-3 — privileges gone, publication correct:**
   ```sql
   -- zero surviving anon/authenticated privileges across the 15 tables × 6 privilege types:
   SELECT count(*) FROM unnest(ARRAY['audit_20260927_sent_to_paid','boms','bom_versions','bom_components',
     'inpatient_admissions','inpatient_daily_rounds','mrp_recommendations','mrp_runs','partner_staff',
     'production_runs','production_run_lines','subscriptions','usage_counters','work_orders','work_order_lines']) t,
     unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRIGGER','REFERENCES']) p
   WHERE has_table_privilege(r,'public.'||t,p);                                     -- expect 0
   SELECT tablename FROM pg_publication_tables WHERE pubname='supabase_realtime' ORDER BY 1;
   -- expect exactly the 3 non-PHI tables; zero PHI rows in the result.
   ```
3. **Part B — pin present, body and estate untouched:**
   ```sql
   SELECT (SELECT proconfig FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS cfg,  -- contains search_path=public, pg_catalog
          (SELECT prosecdef FROM pg_proc WHERE oid='public.log_table_change()'::regprocedure) AS sd,   -- t
          (SELECT count(*) FROM pg_trigger tg JOIN pg_proc p ON p.oid=tg.tgfoid
            WHERE NOT tg.tgisinternal AND p.proname='log_table_change') AS trgs;                       -- 16 (unchanged by Part B)
   ```
   Plus a functional smoke: one INSERT + one UPDATE on an audited non-PHI table (e.g. `expenses`) → exactly **one** new `audit_log` row per statement with non-null `entry_hash` (pre-dedup, the doubled tables write 2 rows — expected until the §5 adoption is applied; after it, exactly 1).
4. **App-level smoke:** an authenticated user's normal flows still work (the revokes touch out-of-band tables only — no `src/` reference); realtime invalidation still arrives for non-PHI channels; an `anon` RPC call to `find_user_by_email` is refused (permission denied); the healthcare realtime surfaces that were published (non-PHI) are unaffected.

If any step fails: the commented rollbacks at the foot of each prepared file restore the exact observed pre-state (Part B via `RESET`); no data is deleted by either file.

---

## §2 Item 2 — Branch contract: enforcing vs non-enforcing surfaces + UI text catalogue

Evidence base: read-only `pg_policies` captures on production, 2026-12-04 (27 policies over `employees`, `fixed_assets`, `accounts`, `budget_lines`, `hospital_wards`, `branches` + full `qual`/`with_check` for the financial family), corrected against the repo provenance of `20261218000000_role_aware_financial_rls.sql` (SEC-01 family) and `20261213000000_partner_delegated_context_and_billing.sql`. **Correction (append-only):** the earlier working claim that "journal writes bypass branch checks" is **wrong** — `journal_entries_command_insert` carries `with_check = false`, so direct PostgREST writes are denied outright; journal writes are command-only through `SECURITY DEFINER` RPCs. The earlier flag-scan methodology (keyed on `can_access_branch`/`can_access_location`) also **under-reported** healthcare enforcement: `hospital_wards_select/_modify` are branch-scoped via `can_access_healthcare_station(business_id,'inpatient_read'|'inpatient_write') AND can_access_healthcare_branch(business_id, branch_id)` — those helper names must be included in any such scan.

### 2.1 `can_access_branch` semantics (DEC-03, `20261218000000` lines 31–78)

`SECURITY DEFINER STABLE`, pinned `search_path=public`, also grants `service_role`. Org-wide roles: `owner, admin, manager, accountant, auditor`. Assigned-scope roles (`cashier, stock_clerk, branch_manager, sales_clerk, sales_manager, purchasing_officer, warehouse_worker, customer_service_rep`) require `bu.branch_id IS NOT NULL AND bu.branch_id = p_branch_id` — **NULL fails closed**. Unlisted roles: legacy NULL = org-wide. Every table additionally carries `*_platform_admin_read` (`is_platform_admin(auth.uid())`).

### 2.2 Branch-enforcing surfaces on production (the contract's ENFORCING list)

| Surface | Mechanism |
|---|---|
| `branches` (`branches_member_read`), `fixed_assets`, `accounts` | `can_access_branch` in `qual` (and `with_check` for writer insert/update); nullable-branch rows via `branch_id IS NULL OR can_access_branch(…)` |
| `departments`, `inventory_locations`, `inventory_balances`, `stock_movements`, `stock_transfers` (read/insert/update) | `can_access_location(…)` (location = branch for inventory) |
| `budget_lines` (financial read/update/delete/insert) | correlated subquery on `budgets` (branch inheritance) |
| `expenses` (`expenses_financial_read`) | `can_read_financial_data(business_id) AND (is_platform_admin OR can_access_branch)` |
| `invoices` (`invoices_financial_or_sales_read/_insert`) | `(can_read_financial_data OR can_write_sales_invoice_data) AND (is_platform_admin OR can_access_branch)`; insert `with_check` adds `can_write_financial_data OR (can_write_sales_invoice_data AND invoice_type IN ('invoice','sales'))` |
| `journal_entries` / `journal_lines` (`*_financial_read`) | `can_read_financial_data` + branch on `COALESCE(journal_lines.branch_id, journal_entries.branch_id)` |
| `pos_shifts` (select) | `can_access_branch` |
| `hospital_wards` (select/modify) | `can_access_healthcare_station(…)` + `can_access_healthcare_branch(…)` |

### 2.3 Non-enforcing surfaces — and why each is acceptable or a decision point

| Surface | State | Assessment |
|---|---|---|
| `journal_entries_command_*`, `journal_lines_command_*` | `with_check = false` → direct writes **denied** | Safe by denial; enforcement lives in the SD RPC command layer |
| `invoices_financial_delete`, `expenses_financial_delete`, `branches_admin_delete`, `departments_admin_delete`, `inventory_locations_admin_delete`, `branches_writer_insert/update` | No branch predicate | Delete/write paths are capability-gated (`can_write_*`/admin); branch-scoping these is a **policy decision for the principal** — recorded, not changed (item 4: R4-F3 unchanged) |
| `pos_terminals` (select/write/update) | No branch predicate | Decision point — POS terminals are branch-physical in reality |
| `contacts_*`, `products_*` | No `branch_id` column exists in the base schema (`20250101000000_base_schema.sql:1073`, `:1706`) | **Structural** — org-wide by design, not a gap |
| `employees_payroll_read/insert/update/delete` | Capability-gated only (`can_view_payroll` / `can_write_payroll` / `can_admin_business_data`) | **Decision point** — payroll is the most sensitive capability-gated-only surface |
| `accounts`/`branches` `partner_client_accounting_read` | `is_partner_business_admin(business_id)`, no branch predicate | Partner-delegated by design (`20261213000000`) |
| `budget_lines` branch inheritance | Via `budgets`, not the line itself | Enforcing through the parent — contract should say so explicitly |

### 2.4 UI text that implies a branch restriction (catalogue)

* `src/i18n/locales/en.json` — `:988` `allBranches: "All Branches"`, `:989` `selectedBranch`, `:990` `branchLoadError` ("Branch access is still enforced by the report"), `:1260–1261` `integrityTitle`/`integrityWarningTitle` ("· All branches"), `:2156` `costNote` ("respect your branch access"), `:4808–4810` `branchFilter`, `allBranches: "All accessible branches"`, `dateRange`.
* `src/components/ai/Assistant.tsx:469` — "All branches (org-wide, if permitted)".
* `src/components/pos/PosOwnerAnalytics.tsx:55–66` — org-wide analytics copy; drives `refetch` (no direct supabase call).
* `src/components/reports/BranchPerformanceReport.tsx:478–533` — reads `journal_lines`; routed behind `PlanGate capability="accounting_organisation"` (`App.tsx:382`; routes `:1181`, `:1261`).

**Mismatch risk:** the UI advertises org-wide/"All branches" views over surfaces whose enforcement is mixed — some branch-enforced (journal reads), some capability-gated-only (payroll, pos_terminals), some structurally org-wide (contacts, products). The contract must state per surface which of the three it is, so copy like "All Branches" / "org-wide, if permitted" is never read as a promise of row-level branch isolation where none exists — and so the decision-point rows (§2.3) get an explicit principal ruling rather than silent divergence. This record supplies the corrected evidence; **no policy or UI change is made in round 6** (items 2 and 4 both freeze enforcement state).

### 2.5 Core item 6 execution addendum — contract tests, not an isolation reclassification (2026-12-04)

`tests/release/core-branch-contract.test.ts` ran **5/5 PASS** on the full local replay; sanitized results are `qualification/artifacts/R7-core-branch-contract.json`. It verifies the DEC-03 role/null matrix, A1 cashier sales-invoice scope/zero-write A2 denial, `can_access_location` + inventory-location scope (with raw balance/movement access denied by table grants), POS shift scope versus the deliberately member-visible terminal register, and journal command-only denial. The A2 terminal visibility is an intentionally asserted **non-enforcing** row, not a green isolation claim. The suite supplements the static/read-only policy evidence above; it neither changes policy nor closes CORE-002/NV-10 or the eight broader `BRANCH.*` BLOCKED stubs.

---

## §3 Item 3 — Minimum GitHub permissions for push + PR only

Context: round-5 forensics established the sandbox token operates as `gremu-ship-it` with **admin** on the org/repo, and R4-F5 (P1) records merges+dispatches under one shared admin account with no reviewer gate. The minimum set below is what a push-and-PR workflow actually needs; everything else should be declined.

**Repository level (the only scope that matters):**

| Permission | Classic collaborator | Fine-grained PAT | Why |
|---|---|---|---|
| Push to branches | included in repo access | **Contents: Read and write** | `git push` to `arena/*` branches |
| Open / comment on / update PRs | included in repo access | **Pull requests: Read and write** | `gh pr create`, review comments, branch updates on the PR |
| Edit `.github/workflows/*` (only when a change to workflow files is intended) | included in repo access | **Workflows: Read and write** | Required by GitHub specifically for workflow-file pushes; grant **per-PR only** if ever needed, never permanently |

**Explicitly NOT required — decline:** Administration (repo settings, branch protection, rulesets), Maintainer, Manage actions/runs, Manage secrets/variables, Manage environments, Pages, Packages, Codespaces, org-level roles (Owner/Maintainer), org audit-log access, and any org-wide token. A repo-level collaborator (or fine-grained PAT scoped to this one repo) is sufficient; no org role is needed for push+PR.

**Complementary controls (unchanged by permissions):** branch protection with required reviews is what actually closes R4-F5's "no reviewer gate" — a minimum-permission token still cannot merge a PR that protection blocks, and today's admin token *can*, which is precisely why the token should not be admin. This document records the recommendation only; **no repo settings, branch protection, or token scopes were changed in round 6** (no cloud/GitHub writes).

---

## §4 Item 4 — Prepared (not applied): drop-15 + protective-trigger adoption; release suite run with the triggers

R4-F3 is **unchanged in policy**: no RLS policy was added, altered, or dropped anywhere this round; both migrations touch privileges (Part A, already recorded), triggers, functions, and out-of-band tables only.

### 4.1 `20270128000200_round5_adopt_prod_protective_triggers_prepared.sql` (adoption)

* **9 functions adopted with verbatim production bodies** (`pg_get_functiondef`, prod, 2026-12-04; CRLF→LF normalisation is cosmetic): `log_table_change` (carries the Part-B pin so the adopted end-state is pinned on every cloud), `prevent_audit_log_modification`, `prevent_base_currency_change`, `prevent_posted_line_edit`, `prevent_stock_movement_modification`, `check_journal_balance`, `check_period_open`, `fn_check_no_drafts_before_closing`, `fn_check_period_not_locked`.
* **19 triggers**, guarded create (skip-if-present by name): 11 `log_table_change` audit triggers + 8 protective triggers, with production's existing names. On production every name already exists → all skips; on a fresh repo-built database all are created → **repo-built == production afterwards**.
* **Exclusions (stated):** `handle_new_user` (functional signup hook, not protective; would change signup behaviour) and `rls_auto_enable` (event trigger that would auto-ENABLE RLS on every future public table mid-replay — blast radius across the whole migration corpus; deferred to a separate decision).
* **De-duplication per item 5 (§5):** drops the 5 redundant duplicate triggers; no `audit_log` rows are deleted.
* **Post-apply checks** abort the transaction on any mismatch (9 functions present, 19 triggers present, 5 duplicates gone, exactly one `log_table_change` trigger per table, pin + SD shape intact, the 8 protective functions NOT `SECURITY DEFINER` — prod shape).
* Schema-drift note recorded in the file: `accounting_periods.closed_by` is `text` in repo vs `uuid` in prod; the verbatim body's `new.closed_by := auth.uid()` assignment works on both (uuid→text assignment cast verified on PG 17.10; exercised in S2 with the text shape). The drift itself is **not** fixed here.

### 4.2 `20270128000300_round5_drop_outofband_tables_prepared.sql` (drop-15)

* Drops the 15 production-only tables child-first over the verified internal FK graph, **plain `DROP TABLE`, no `CASCADE`** (an unexpected dependency makes PostgreSQL refuse and the transaction abort).
* **Hard prerequisites:** Part A applied; **a fresh backup exists** (pg_dump of the 15 tables or PITR snapshot — there is **no SQL rollback**; NO BACKUP, NO APPLY); apply-time dependency re-scan passes (external FK / view / public-function / cross-table-policy references — all re-checked inside the migration; the 2026-12-04 scan is recorded in §1.2).
* Guarded per table (absent → skip): a verified no-op on a fresh repo-built database.
* **Release gate:** this file must never be copied into `supabase/migrations/` until the principal explicitly releases it — `supabase db push` applies the whole directory, so an early copy would drop the tables on the next deploy.

### 4.3 Release suite run WITH the adopted triggers — results and failures, reported verbatim

Method: the adoption file was copied into `supabase/migrations/` **for the run only** (it sorts last of 240 migrations; the evidence records the 240-file replay including it), `npm run test:release` executed, the copy removed immediately after (never committed; `supabase/migrations/` verified clean). Evidence: `.cache/r13/ledgr-r13-YUwQqG/evidence.json` (ephemeral) summarised in `qualification/artifacts/R6-release-suite-with-adoption.log`; baseline comparison in `qualification/artifacts/R6-release-suite-baseline.log`.

**With adopted triggers: `{"PASS":218,"FAIL":16,"BLOCKED":876,"NOT APPLICABLE":0}`.**

The 16 FAILs (verbatim IDs): `CASH-FORECAST.MEMBERSHIP`, `CASH-FORECAST.ROLL-FORWARD`, `MFG.DASH.CAPABILITY`, `MFG.DASH.COST.VARIANCE.ZERO_SAFE`, `MFG.DASH.METRICS.DATE`, `MFG.DASH.METRICS.MIXED`, `MFG.DASH.METRICS.ZERO`, `MFG.DASH.NONEXISTENT`, `MFG.DASH.PRODUCTION.SUMMARY`, `MFG.DASH.TENANT.ISOLATION`, `MFG.DASH.THROUGHPUT.GROUPING`, `MFG.DASH.WIP.AGING`, `MFG.DASH.YIELD.ZERO_SAFE`, `TRIAL-BALANCE.RPC.BRANCH-AUTHORIZATION`, `TRIAL-BALANCE.RPC.DATE-AND-BUSINESS-ISOLATION`, `TRIAL-BALANCE.RPC.POSTED-HIERARCHY-TOTALS` (all `actual: "Assertion failed; inspect the identified source with synthetic fixtures."`).

742 of the 876 BLOCKED outcomes cite `Database SQLSTATE 23502` (`not_null_violation`) during synthetic-fixture setup. **Root cause (verified read-only on prod + repo source):** repo `audit_log.ip_address` is `inet NOT NULL` (`20250101000000_base_schema.sql:281`, never relaxed); production's is **nullable** (`is_nullable=YES`; 28,885 of 28,993 prod rows are NULL); the verbatim prod `log_table_change` writes `NULL` when `app.client_ip` is unset — which the fixtures never set. The repo's own audit writer never hits this because `_audit_request_ip()` (`20261220000000`) falls back to `'0.0.0.0'::inet`. So the adopted function is **correct on production** (nullable column) and the suite run exposes a genuine **repo-vs-prod schema drift** (`audit_log.ip_address` NOT NULL vs nullable; plus `resource_id` text vs uuid — the assignment cast makes the function work on both shapes). The adoption migration itself applied cleanly in the replay (no migration-level SQL error; the failures are DML-time inside fixtures). **Remediation is a principal decision** (align the repo column to prod, or adapt the adopted body's `v_ip` — the latter would break the byte-identity guarantee of §1.3, so it is not done unilaterally).

**Baseline (same machine/day, adoption copy absent, 239 migrations): `{"PASS":1049,"FAIL":0,"BLOCKED":61,"NOT APPLICABLE":0}`** (`qualification/artifacts/R6-release-suite-baseline.log`). The 61 baseline BLOCKEDs are the suite's pre-existing by-design/environment blocks (legacy standalone suites, gated scenarios) and **all 61 ids recur** in the with-adoption run. Attribution is therefore exact:

| | PASS | FAIL | BLOCKED |
|---|---|---|---|
| Baseline (no adoption) | 1049 | 0 | 61 |
| With adopted triggers | 218 | 16 | 876 |
| Delta | −831 | **+16 (all adoption-caused)** | +815 (742 explicitly 23502) |

Every FAIL and every 23502 BLOCKED traces to the single repo-vs-prod `audit_log.ip_address` drift above — the adopted production function is correct on production; the repo-replay shape rejects its NULL `ip_address` writes. **No suite outcome was suppressed and none of the 16 failures was fixed by editing product or test code** (discipline: failures reported verbatim, per the directive). The remediation options (align the repo column to prod via a prepared migration, or adapt the adopted body's `v_ip` at the cost of byte-identity) are recorded for the principal's decision; neither is applied.

### 4.4 Status

Neither migration has been executed against any cloud. Both stay in `qualification/prepared-migrations/` (drop-15 additionally behind the explicit-release gate). No policy change anywhere (R4-F3 stands).

---

## §5 Item 5 — Duplicate `log_table_change` triggers: keep/drop per pair, zero row deletions

Evidence: prod trigger census 2026-12-04 (exact same-function duplicates verified: same function, same `AFTER INSERT OR DELETE OR UPDATE`, same `FOR EACH ROW`, `tgenabled='O'`). **Decision (implemented in the adoption migration §4.1):**

| Table | Triggers on prod | KEEP | DROP | Why |
|---|---|---|---|---|
| `expenses` | `audit_expenses` + `trg_audit_expenses` | `trg_audit_expenses` | `audit_expenses` | Behaviourally identical; `trg_audit_X` matches the repo's in-band naming convention and the name the adoption creates on a fresh DB; the hash chain is a per-business/resource sequence — one continuing writer preserves chain validity |
| `invoices` | `audit_invoices` + `trg_audit_invoices` | `trg_audit_invoices` | `audit_invoices` | same |
| `journal_entries` | `audit_journal_entries` + `trg_audit_journal_entries` | `trg_audit_journal_entries` | `audit_journal_entries` | same |
| `payroll_runs` | `audit_payroll_runs` + `trg_audit_payroll_runs` | `trg_audit_payroll_runs` | `audit_payroll_runs` | same |
| `employees` | **not a same-function pair**: out-of-band `audit_employees` (→ `log_table_change`) + in-band `trg_audit_employees` (→ `log_employee_audit_event`, repo-owned, verifier-tested contract of `20261220000000`) | `trg_audit_employees` (in-band) | `audit_employees` (out-of-band) | Keeping both would double-log with a different row shape; the in-band trigger is the repo's tested contract. No `log_table_change` trigger is adopted on `employees` |
| `accounts`, `business_users`, `businesses`, `fixed_assets`, `journal_lines`, `payroll_employee_lines`, `tax_configurations` | single triggers each (`audit_accounts`, `audit_business_users`, `trg_audit_businesses`, `audit_fixed_assets`, `trg_audit_journal_lines`, `trg_audit_payroll_employee_lines`, `trg_audit_tax_configurations`) | kept as-is | — | nothing to decide |

**Zero `audit_log` rows are deleted.** The drops affect future writes only; the 8,442 historical duplicate rows (round-5 §2e: expenses 2,244 · invoices 1,575 · journal_entries 4,602 · payroll_runs 21) are retained as history and remain covered by the immutability trigger. Each drop is guarded, noticed, and carries a commented exact-definition rollback in the adoption file.

**Current-evidence addendum (2026-12-04; no historical record rewritten):** the per-business/resource sequence described above is the `log_table_change` writer's own contract, not proof that the repository's authoritative `verify_audit_chain` can validate it. The current local workflow port replays all 245 migrations and finds that verifier rejects fresh trigger-written financial rows because it instead recomputes the business-wide `audit_chain_hash` contract. This writer/verifier incompatibility is registered as **CORE-005**. It is now a strict expected-failure contract — required exit 1 plus the exact audit-chain reason — rather than a release-evidence BLOCKED row; a pass, crash, or different error fails CI. No trigger, verifier, migration, cloud, or audit row was changed here.

---

## §6 Item 6 — Stale `create_project`/`update_project` overloads: executor and org-check analysis (R4-F4)

Evidence: read-only prod `pg_proc` capture 2026-12-04 (bodies verbatim + ACLs).

* **What exists on prod:** 4 overloads — `create_project` 8-arg and 9-arg (9-arg adds `p_client_id uuid`), `update_project` 8-arg and 9-arg. `find_or_create_project` is **absent** (recorded; earlier notes mentioned it as a candidate — it does not exist on prod). All owned by `postgres`.
* **Executors:** ACL `{postgres=X, service_role=X, authenticated=X}` — **executable by `authenticated`; no PUBLIC grant; `anon` cannot execute.** So the exposure is any signed-in user of any business who can reach the RPC, not the internet.
* **Org/business check:** every overload calls `public._ledgr_construction_actor(business_id, 'procurement.master.manage')`, which requires `auth.uid()` non-null, a non-null business, an **active `business_users` membership**, and the capability (repo provenance: `20261021000000_construction_procurement_traceability.sql:274`, revoked line 307). Cross-tenant use therefore requires membership **in the target business** with the capability — contained by the actor check.
* **Residual asymmetries (recorded, not changed):** (1) `create_project` trusts the caller-supplied `p_business_id` for the actor check — containment holds only because the same value is checked; a future refactor that checks one business and writes another would break it. (2) `update_project` loads the row (`SELECT … FOR UPDATE`) and reads `v_row.business_id` **before** the actor check — correct pattern (checks the row's actual business), noted for the record. (3) The 8-arg overloads are **stale signatures**: repo signatures differ, i.e. live DB ≠ repo (the R4-F4 P3 proof that applied content ≠ repo content). (4) `authenticated` executability of construction-master-data writes is broader than the repo's intended surface.
* **Disposition:** no change in round 6 (item 4 freezes policy/estate beyond the prepared files). Recommended follow-up for the principal: a prepared migration dropping or revoking the stale 8-arg overloads once the repo↔prod signature drift is reconciled — prepared-not-applied, same discipline as §4.

---

## §7 Corrections & housekeeping (dated, append-only)

* Round-5 record (`qualification/round-5-review.md`) carries a dated addendum for the Part A/B split and the two deleted superseded files; the round-5 text itself is **not rewritten** (accepted-record discipline).
* Superseded prepared files deleted per principal decision: `20270128000000_round5_prod_hardening_prepared.sql`, `20270128000000_remove_phi_tables_from_realtime_publication.sql`.
* New this round: 4 prepared migrations, validation harness + logs (23/23), suite-run logs, this record, and the round-5 addendum. `npm ci` churn: none committed (lockfile untouched; tree verified).
* No merge, no dispatch, no cloud writes of any kind this round (constraint honored). DEF-12 remains OPEN P0 (restore drill). `docs/audit/health-vertical/defects.md` untouched (LOCKED).
* Known open items carried forward: R4-F3 P0 (design defect; prepared mitigations now exist for its trigger/grant surfaces — policy decision remains with the principal), R4-F5 P1 (reviewer gate — §3 recommendation), R4-F2 P2 (pin prepared; duplicate rows retained per §5), R4-F1 P1 (revoke prepared in Part A), R4-F4 P3 (§6 disposition), CORE-002 P2 (branch-isolation evidence now corrected and catalogued in §2 — register update pending the principal's contract ruling).
* **Stage-1 directive (principal, 2026-12-04):** an 8-item closure queue, one item per session (item 1 = this §1.2 re-confirmation, done). Standing gates/rule changes recorded here: **(a)** the drop-15 migration (§4.2) and the duplicate-trigger clean-up (§5 — the de-duplication drops inside the adoption migration) **stay gated until the principal records the DEF-12 restore drill**; anything downstream of that (e.g. the suite re-run in the next item) must treat those drops as not-yet-releasable; **(b)** new findings get exactly one row in that area's register, then the gate continues — interrupt the principal only for patient-data / financial-data / credential exposure; **(c)** fixes are batched after each gate, not during; **(d)** no new ledgers or governance documents; **(e)** no merges, no workflow dispatches, no cloud writes; **(f)** BLOCKED is not a pass, and no GREEN is unqualified until the tested database matches production. Clinic-only refocus is disregarded — all five areas (core, construction, manufacturing, retail/POS, health & clinic) stay in scope.
---

## §8 Stage-1 item 2 (2026-12-04, principal go + three answers) — nullable ip_address, keeper-only adoption, gated dedup, suite re-run

Directive: "Make audit_log.ip_address nullable in the repo to match production. Adopt the production-only protective triggers, one audit trigger per table. Re-run the release suite and classify every failure as product defect, stale test, or fixture issue." Answers: (1) drops go in a separate file **outside** `supabase/migrations/`, **gated on the restore drill**; the adoption creates only the keeper trigger per table and is a **no-op on production**; record the one remaining difference (prod fires two audit triggers on four tables until the dedup). (2) State the repo's existing audit triggers per table **before** writing the adoption, so a repo-built database does not log twice. (3) Two separate PRs for the principal to merge (Part A alone now, Part B alone later), version ordering Part A < Part B < item 2's migrations; do not merge.

### 8.1 Repo audit-trigger census (per answer 2 — performed BEFORE the adoption was written)

Full census of `supabase/migrations/` (240 files at the time) for every non-internal trigger on the twelve audited tables, plus every `audit_log` writer:

* **The repo creates exactly ONE audit trigger across all twelve tables:** `trg_audit_employees` (AFTER INSERT OR UPDATE OR DELETE) → `public.log_employee_audit_event` (`20261220000000_audit_triggers_and_verifier_fix.sql`, redefined `20261222000000_fix_employee_audit_resource_id_type.sql` — the repo-owned, verifier-tested contract).
* **Zero repo audit triggers** on accounts, business_users, businesses, fixed_assets, expenses, invoices, journal_entries, journal_lines, payroll_employee_lines, payroll_runs, tax_configurations. Their repo triggers are non-audit guards/syncs only (quota `_ledgr_before_insert_*_quota`, period-lock `_ledgr_period_guard*`, approval guards, `_ledgr_guard_invoice_direct_write`, `_ledgr_guard_pos_shift_link`, `touch_updated_at`, `r01_guard_membership_write`, `sync_payroll_component_account`, `set_employee_hire_date_from_start_date`, `seed_payroll_defaults_for_business`, `enforce_plan_tier_change`, `prevent_functional_currency_change`, stock-balance appliers) — none writes `audit_log`.
* **No repo migration defines or references `log_table_change`.** The other `audit_log` writers are RPCs (`update_business_operating_models`, `log_manual_audit_event`) or a trigger on healthcare tables only (`log_healthcare_audit_event`, `20270120000000`).
* ⇒ **No double logging:** the adoption creates the eleven keeper `log_table_change` triggers (employees deliberately excluded — its keeper is the repo's in-band trigger), giving exactly one audit writer per table on a repo-built database. The one production-side exception is `employees`, where prod *additionally* carries the out-of-band `audit_employees` (→ `log_table_change`) alongside the in-band trigger — prod double-logs employees in two row shapes until the gated dedup drops `audit_employees`.
* App-side note: `src/dal/repositories/PayrollRepository.ts` (~line 162) documents its reliance on the out-of-band `audit_employees` trigger. After the gated dedup, the *behaviour* it relies on (a DB trigger covers employee UPDATE auditing) still holds via the in-band trigger, but the comment's trigger *name* goes stale — recorded for follow-up (not changed: product code untouched this round).

Fresh read-only prod census (50 non-internal triggers over the twelve tables, 2026-12-04) confirmed the round-6 record exactly: 16 `log_table_change` triggers (4 doubled tables + 8 singles), the out-of-band `audit_employees`, the protective set, and the repo-origin triggers — no surprises, no drift since the earlier capture.

### 8.2 Files and version ordering (per answer 3)

| Version | File | Location | Role |
|---|---|---|---|
| 20270128000000 | `…_partA_revoke_and_realtime_prepared.sql` | `qualification/prepared-migrations/` | Part A — PR 1 (principal merges) |
| 20270128000100 | `…_partB_log_table_change_search_path_prepared.sql` | `qualification/prepared-migrations/` | Part B — PR 2 (principal merges later) |
| 20270128000150 | `audit_log_ip_address_nullable.sql` | **`supabase/migrations/`** | item 2 — aligns repo to prod (`DROP NOT NULL` + post-check; rollback documented with the backfill/immutability caveat) |
| 20270128000200 | `round5_adopt_prod_protective_triggers.sql` | **`supabase/migrations/`** (promoted; renamed without `_prepared`) | item 2 — adoption, **keeper-only, drops nothing**; ordering A < B < nullable < adoption holds |
| 20270128000400 | `round6_dedup_audit_triggers_prepared.sql` | `qualification/prepared-migrations/` — **GATED on the DEF-12 restore drill** | the five redundant-trigger drops + exact-definition rollback + zero row deletions |
| 20270128000300 | `round5_drop_outofband_tables_prepared.sql` | `qualification/prepared-migrations/` — gated (backup + explicit release) | drop-15, unchanged this round |

The adoption rework: de-duplication section removed (→ gated file); post-checks now require **≥ 11 distinct tables** carrying a `log_table_change` trigger (prod legitimately has 12 — the four doubled tables plus employees — until the dedup; a repo-built database has exactly 11) instead of "no doubling anywhere", so the file passes on both shapes and remains a **no-op on production** (all 9 functions definitionally identical after Part B; all 19 trigger names pre-exist → every guarded CREATE skips). The header records the census (§8.1), the remaining difference, and the gated-dedup pointer.

### 8.3 Validation and suite re-run

Harness `qualification/artifacts/r5-round5b-validation.mjs` extended with **S4** (gated dedup, both directions: seeded prod doubling → dedup removes exactly the five, keepers intact, SINGLE audit row per write → documented rollback restores the doubling (2 rows/write) → re-apply clean → consecutive re-apply takes every skip path). **RESULT: 30 passed / 0 failed** (S1 Part A+B, S2 adoption + functional guard firing, S3 drop-15 pre-check abort + clean drop, S4 dedup) — logs `R5-round5b-validation.log` + `.raw.log`.

Release suite re-run (corpus = 241 migrations incl. nullable + adoption; 2026-12-04, log `R6-release-suite-item2.log`, sanitized evidence `.cache/r13/ledgr-r13-xMKi18/evidence.json`): **PASS 1044 / FAIL 5 / BLOCKED 61 / N-A 0**.

Comparison against the two reference runs:

| Run | PASS | FAIL | BLOCKED | Note |
|---|---|---|---|---|
| Baseline (repo without item-2 migrations) | 1049 | 0 | 61 | `R6-release-suite-baseline.log` |
| Round-6 first adoption attempt | 218 | 16 | 876 | `R6-release-suite-with-adoption.log`; every 23502 block and all 16 FAILs traced to the `audit_log.ip_address` NOT-NULL drift |
| Item-2 corpus (nullable + adoption, dedup split out) | 1044 | 5 | 61 | all 16 prior FAILs now pass; **0 new BLOCKED** vs baseline; the 5 FAILs below are the only new-vs-baseline records |
| **Post-change re-run (quota fix, commit `658ec5a`)** | **1048** | **1** | **61** | `R6-release-suite-quota.log`; the 4 quota FAILs green on the dedicated quota organisation; the sole remaining FAIL is R04, held as **decision pending** per the principal (no re-pin) |

Every one of the 5 failures was re-produced in isolation (`npx vitest run --config tests/release/vitest.config.ts` on the two files) and root-caused with RAW PG errors captured outside the harness sanitizer (`tests/release/evidence.ts:47` keeps SQLSTATE only) using a temporary diagnostic spec that mirrored each failing flow statement-by-statement (deleted after the run). **Historical classification after the principal's item-2 changes (2026-12-04): 0 product defects; 1 record (R04) reclassified DECISION PENDING with register rows CORE-003/CORE-004; 4 fixture/test-infrastructure issues FIXED (dedicated quota organisation, assertions unchanged, isolated commit `658ec5a`, suite re-run 1048/1/61).**

> **Session-2 supersession (2026-12-04):** The principal's settled choice was option (a), the production-parity reverse/repost rule. `JournalEntryDetailModal` now hides Assign for a posted unallocated journal and supplies explicit reverse/repost guidance; draft assignment remains available. R04 now proves draft assignment, posting, then trigger-enforced posted re-tag refusal (`P0001`) with unchanged dimensions. The repository outcome is **CLOSED** in `qualification/findings-core.md`: default and `LEDGR_R13_LIVE_UUID_SHAPE=1` real-PostgreSQL R04 replays are **19/19 PASS** each; the focused modal test is **4/4 PASS**. This section preserves the earlier decision-pending investigation and its 1048/1/61 snapshot as historical evidence only. No production/staging mutation is implied.

1. **`R04.FINANCIAL.ASSIGN-COST-CENTRE-COMMAND`** (`tests/release/r04-roles.test.ts:789`) — **historical decision-pending record** (reclassified from "stale test" per the principal's item-2 change 1, 2026-12-04; register rows then were **CORE-003** decision-pending and **CORE-004** drift-question-refuted; full report in **§8.5**). Raw error: `P0001 Cannot modify posted journal entry JNL-…. Create a reversal instead.` — raised by the adopted production `check_journal_balance()` behind `trg_journal_balance` (BEFORE UPDATE on `journal_entries`) when `assign_financial_journal_cost_centre` UPDATEs branch/department on a **posted** entry. Production parity settles the semantics: the production command body performs the same unconditional `UPDATE public.journal_entries …`, so **production refuses cost-centre assignment on posted entries** — the capability exists only for draft entries in open periods, and the repo's own record (`JournalRepository.post`, migration `20261015000000`) documents the same immutability rule. At the time of that snapshot, the modal offered the operation on posted entries with no status gate. **Correction to the previous classification text:** the suspected repo-vs-prod function-body drift is **refuted** — the effective repo definition (`20261225000002_fix_journal_source_id_uuid_cast.sql`) is byte-identical to production (both len 2791, md5 `7714024d11bfe9d8b31eeff613b43853`); the raw-regex variant existed only in the superseded intermediate `20261225000001`. **No re-pin had occurred at that point** (options (a)/(b)/(c) in §8.5).
2. **`R10.QUOTA.SERVER-POS`** (`tests/release/offline.test.ts:468`), **`SERVER-QUICKSAVE-EXPENSE`** (:477), **`SERVER-QUICKSAVE-SALE`** (:484), **`SERVER-DISTINCT`** (:504) — **fixture/test-infrastructure issue: the order-dependent cleanup helper is incompatible with the adopted immutability triggers.** Raw mechanism: earlier tests in the same file leave a **posted** journal for `orgs.A.business` + today; the shared `seedUsageToLimit` helper (`offline.test.ts:453`) hard-DELETEs its `journal_lines` → adopted `trg_prevent_posted_line_edit` (BEFORE DELETE OR UPDATE) raises `P0001 Cannot modify lines of posted journal entry.`; the follow-up `journal_entries` delete then fails FK 23503. The helper's exception surfaces before any RPC assertion, hence the sanitized `Database SQLSTATE P0001`. The quota contract itself is **intact**: with no posted residue (fresh fixture) all four paths raise exactly `P0QLT Monthly transaction limit reached (50)…`; malformed payload → P0001; org-B cashier → 42501. Recommended fix (batch): `_ledgr_assert_usage_limit` (P5-C, `20261006000000_p5c_uniform_billing_quota.sql:64`) counts only invoices + expenses + payroll_runs, so the helper's journal deletes are not needed for the count — delete only invoices/expenses (or restrict the journal deletes to non-posted rows), or give the quota group a dedicated business/day.

**Resolution (principal-approved, 2026-12-04, item-2 change 2):** the dedicated-organisation option was chosen — "Give the quota group its own organisation; assertions unchanged; isolated commit; re-run." Implemented in commit `658ec5a` (`tests/release/offline.test.ts` only): `seedQuotaOrg()` creates a dedicated business (branch, customer, product+balance, open cashier shift, owner/accountant/cashier memberships, DEC-03 branch assignment; default free tier → limit 50; retail model enabled by the caller); `seedUsageToLimit` targets only that organisation and only its countable invoice documents (journal deletes removed — not counted, and posted rows are immutable under the adopted triggers); `payload(n)` generalised with an `orgs.A` default so every pre-existing call site is untouched. Every `expect()` in the four records is byte-identical. **Re-run: 1048 PASS / 1 FAIL (R04, decision pending) / 61 BLOCKED** — `R6-release-suite-quota.log`, evidence `.cache/r13/ledgr-r13-tnXxlj/evidence.json`.

### 8.4 PR logistics — session constraint (reported, not worked around)

The principal asked for two separate PRs (Part A alone now, Part B alone later). This session operates under a hard platform constraint: **all work happens on the tracked branch `arena/863f6b60-ledgr-react`; no other branch may be created or pushed, and PRs may only be opened from the tracked branch.** A PR from this branch to `main` would contain the entire six-round record plus the migration files — not "Part A alone". Creating the two small single-file branches would violate the constraint. Reported to the principal with options rather than worked around; **no PR was opened, nothing was merged, no dispatch, no cloud writes.** The four migration files are committed on the branch in exact PR-ready form — Part A and Part B in `qualification/prepared-migrations/` (committed earlier), the nullable + adoption pair in `supabase/migrations/` (committed in this round's close-out) — so byte-identical copies suffice for cherry-pick branches whenever the principal chooses that route.

### 8.5 Stage-1 item-2 change 1 — R04 cost-centre command: call sites, command vs trigger, body comparison (historical 2026-12-04T16:20:12Z)

**Historical directive and disposition, superseded by the Session-2 closure note in §8.3:** *"R04: reclassify as 'decision pending', one row in the core register. Report: every UI and service call site of the assign-cost-centre command, whether the screen offers it on posted entries, and which function is the command versus the trigger. Show the repo-versus-production body difference in plain language and add one register row for that drift. No re-pin until I decide."* Register rows then were **CORE-003** (decision pending) and **CORE-004** (the suspected drift — refuted; see below). No re-pin or product change had been made at that point.

**Which function is the command versus the trigger.** The *command* is `public.assign_financial_journal_cost_centre(p_entry_id uuid, p_branch_id uuid DEFAULT NULL, p_department_id uuid DEFAULT NULL)` — a SECURITY DEFINER RPC that checks sign-in (42501), entry existence (22023), `can_write_financial_data` (42501), and branch/department ownership (22023), then UPDATEs branch/department on the entry, every line, and the linked source document. The command contains **no status guard** — the refusal comes from the *trigger* estate: `trg_journal_balance` → `check_journal_balance()` (BEFORE UPDATE on `journal_entries`; any update of a posted entry whose new status is not `'reversed'` raises `P0001 Cannot modify posted journal entry %. Create a reversal instead.`), with `trg_prevent_posted_line_edit` → `prevent_posted_line_edit()` (BEFORE DELETE OR UPDATE on `journal_lines`) behind it for the line writes (unreachable for posted entries — the entry-level trigger fires first). Both triggers exist on production (§8.1 census) and were adopted into the repo corpus by `20270128000200`; neither is one of the nine adopted *functions* (both functions ship in the same adoption file — the point is the refusal is trigger-borne, not command-borne).

**Every call site.**
1. `src/dal/repositories/JournalRepository.ts:473` — `assignCostCentre(entryId, branchId, departmentId)`: the sole service-layer wrapper; calls the RPC with `p_entry_id/p_branch_id/p_department_id`; its comment documents the command-only rule ("the browser cannot UPDATE a journal, so the server applies the change … tenant-scoped, authority-checked, period-locked").
2. `src/components/dashboard/JournalEntryDetailModal.tsx:129` — the **only UI call site** (`repos.journal.assignCostCentre`). Offered when `needsCostCenter` (entry has neither `branch_id` nor `department_id`, :121) **and** `canAssignCenter` (role ∈ owner/admin/accountant, :122). **There is no status gate**: a *posted* entry without a cost centre shows the amber "No cost center assigned" banner with an Assign button (:243-256), and clicking it on a posted entry fails against both production and the adopted repo-built database with the trigger error above. The posted-entry branch (:259) only renders read-only chips once a centre exists.
3. Test call sites (not product surfaces): `src/dal/repositories/__tests__/journalFinancialCommand.test.ts:200` (unit, mocked RPC), `src/lib/__tests__/postFinancialJournalRpcMigration.test.ts:79,143,197` (migration source-spec), `tests/release/r04-roles.test.ts:789` (the release record).
4. Not a call site: `src/pages/healthcare/WardsAndBedsStation.tsx:427` reuses the i18n key `healthcare.wards.assignCostCentre` for ward/bed labelling — an unrelated concept, no journal involvement.

**Repo-versus-production body difference, in plain language: there is none.** The effective repo definition is `20261225000002_fix_journal_source_id_uuid_cast.sql`; its body is **byte-identical to production** — both 2791 bytes, md5 `7714024d11bfe9d8b31eeff613b43853` (prod value from a read-only `pg_proc` query 2026-12-04; repo value extracted from the migration file and hashed the same way). The earlier drift observation compared prod against the **intermediate** definition in `20261225000001` (raw `v_entry.source_id ~ '^[0-9a-fA-F-]{36}$'`, 2603 bytes, md5 `3fb0aac87d12f05b8465940d1cdcc38f`) — a file superseded one version later by the cast fix (`::text` comparison + `(…::text)::uuid` cast-back so the regex works on both text- and uuid-shaped `source_id`). No built database ever contains the intermediate form (migrations replay in version order), and an empirical check on a repo-built database confirmed assignment to an entry with a uuid `source_id` **succeeds** (temporary diagnostic, deleted after the run). §8.3's carry-forward sentence is corrected accordingly; **CORE-004** records the question and its refutation.

**Corroboration that production semantics are the repo's own documented rule.** `JournalRepository.post` states "A posted entry is IMMUTABLE. To correct a posted entry, create a new reversal entry." and migration `20261015000000` documents the 2026-09-27 production incident in which the *same* guard refused a posted-row UPDATE from the keyed posting helpers (`Cannot modify posted journal entry JNL-20260927-000403`), fixed by writing `posting_key` inside the INSERT — "The posting path never UPDATEs a posted journal entry again." The R04 test is the only artefact pinning the opposite.

**Historical decision options (nothing had been applied at the time of this snapshot):** **(a)** re-pin the test to production semantics (post DRAFT → assign → post; add a posted-refusal parity assertion) and status-gate the modal's Assign button; **(b)** change production (function and/or trigger) to allow branch/department tagging on posted entries — weakens the immutability guarantee the repo's own record defends (not recommended); **(c)** a production-side carve-out for dimension-only updates. **Session 2 subsequently implemented option (a)**; see the closure note in §8.3 and `qualification/findings-core.md`.

### 8.6 Stage-1 item-2 change 3 — every path that deletes or updates posted journal lines/entries (2026-12-04)

Directive: *"Search product code and database functions for any path that deletes or updates posted journal lines or posted journal entries (organisation deletion, data reset, void, corrections). List each and whether production's triggers would block it."* Scope searched: all of `src/` (product code), all 241 repo migrations (database functions + DDL), and a read-only production `pg_proc` sweep (2026-12-04). Production's blocking triggers (all adopted into the repo by `20270128000200`): `trg_prevent_posted_line_edit` (BEFORE DELETE OR UPDATE on `journal_lines`), `trg_journal_balance` → `check_journal_balance()` (BEFORE UPDATE on `journal_entries`; the only allowed posted-row update is the transition to `'reversed'`), `trg_check_period_open` + `trg_check_period_not_locked` (BEFORE INSERT OR UPDATE on `journal_entries`; closed-period writes refused), `trg_check_no_drafts_before_closing` (BEFORE UPDATE on `accounting_periods`). FK posture: `journal_entries.business_id → businesses` and `journal_lines.journal_entry_id → journal_entries` are both **NO ACTION** (no cascades anywhere in the journal graph).

**DELETE paths: none exist.**
* **Organisation deletion:** no product flow and no DB function — a production `pg_proc` sweep for `delete from …businesses` returns **zero** functions, and the repo migrations contain **zero** `DELETE FROM …businesses`. Even a raw superuser delete would be refused by the NO ACTION FK from `journal_entries.business_id` while any journal row exists — before any trigger is consulted.
* **Data reset:** no truncate or bulk-delete path anywhere — `TRUNCATE` privileges were revoked globally (`20261216000000`) and no migration or service statement truncates; the prod `pg_proc` sweep for `delete from …journal…` / `truncate …journal…` returns **zero** functions.
* **Void / correction / reversal flows:** none delete posted rows. Voids (`JournalRepository.voidSourceRecord`) update **source documents** (invoices/expenses/payroll_runs `status='void'`), not journal tables; corrections (R07) post NEW reversal documents; payment back-outs delete `invoice_payments`/`expense_payments` rows and re-status documents — again not journal tables.
* **The only hard-delete code found anywhere** was the test helper `seedUsageToLimit` (`tests/release/offline.test.ts`) — the fixture issue classified in §8.3 and fixed by the dedicated quota organisation (commit `658ec5a`), which now deletes only countable invoice documents in an organisation that never posts journals.
* Residual (pre-existing, unchanged by the adoption): **draft** journal rows remain hard-deletable by RLS-permitted writers via raw SQL — no trigger guards drafts, and the FK order (lines before entry) still applies. Posted rows are protected twice over: lines by `trg_prevent_posted_line_edit`, entries by the NO ACTION FK from `journal_lines` (an entry with lines cannot be deleted, and its lines cannot be deleted first).

**UPDATE paths — the production sweep found exactly 8 functions touching journal tables; each classified:**

| # | Path | What it does to posted rows | Production-trigger verdict |
| :-- | :-- | :-- | :-- |
| 1 | `assign_financial_journal_cost_centre` (effective repo `20261225000002` = prod body) | unconditional UPDATE of entry + lines (+ source document) | **BLOCKED for posted entries** (`trg_journal_balance`, P0001); drafts in open periods fine — this is §8.5 / CORE-003 |
| 2 | `post_draft_financial_journal` (`20261225000001`) | draft → posted | **Allowed** — the intended transition; `check_journal_balance` validates balance and stamps `posted_at` on it |
| 3 | `reverse_journal_entry` (command `20261224000001`) | original posted → `'reversed'` + `reversed_by` (`WHERE status='posted' AND reversed_by IS NULL`); reversal lines are NEW rows | **Allowed** — explicit `'reversed'` exception; original lines are never updated |
| 4 | `reverse_pay_run` (effective `20261224000004`; prod body verified same pattern read-only) | same pattern as #3 for payroll | **Allowed**. (The superseded first definition `20261207000000` set only `reversed_by` without the status change — it *would* be blocked; the chain's last definition is safe.) |
| 5 | `void_cash_deposit` (`20261201000000`) | original posted → `'reversed'` | **Allowed** |
| 6 | `act_on_approval` (`20261110000002`) | approved draft → posted | **Allowed** |
| 7 | `post_pay_run` (`20261206000000`) | INSERTs a new entry, then draft → posted (`WHERE status='draft'`) | **Allowed** |
| 8 | keyed posting helpers (`_ledgr_post_entry_keyed`, `_ledgr_complete_pos_sale`, `record_sale_stock_and_cogs`, `ledgr_repair`) | historically INSERT-as-posted then UPDATE `posting_key` | **Would be BLOCKED** — this is the 2026-09-27 production incident (`20261015000000` header); fixed by inlining `posting_key` into the INSERT. The effective helpers never UPDATE a posted entry. |

Product-level wrappers ride on these: the UI reversal (`JournalRepository.reverse` → RPC #3), the auto-void of a reversed entry's source document (documents only), and the POS/quick-save posting paths (helpers #8, fixed). Period-close (`accounting_periods` UPDATE) is gated by `fn_check_no_drafts_before_closing` — closing with posted-only entries succeeds; drafts block the close (and `fn_check_period_not_locked`/`check_period_open` then block journal writes dated in the closed period, including draft cost-centre assignment #1).

### 8.7 Catalog comparison — the adoption is a NO-OP on production (item-2 change 4, evidence)

**Requested by the principal (2026-12-04):** "the before/after catalog comparison showing the adoption is a
no-op on production." Now RECORDED as scenario **S5** of
`qualification/artifacts/r5-round5b-validation.mjs` (header :35–43; run
2026-12-04T16:25:04Z; curated log `qualification/artifacts/R5-round5b-validation.log` 34/34).

**Method.** S2 builds a repo-shaped database and applies the adoption; S5 then re-seeds the five prod-only
redundant audit triggers on the SAME database (making it prod-shaped: `log_table_change` doubled on four
tables + `audit_employees` out-of-band, exactly the 16-trigger/12-table census of §8.1), snapshots the ENTIRE
public catalog — every function's identity + `md5(prosrc)` + `proconfig` pin, every non-internal trigger
definition via `pg_get_triggerdef`, every table — applies the adoption **again**, re-snapshots, and diffs.

**Result — before/after catalog diff is EMPTY** (entry counts equal; zero differing entries) and all **19
guarded trigger CREATEs took their skip path** ("already present; skip"; zero "created trigger" notices); the
9 function creates likewise took their identical-body/skip paths. This is the catalog-level demonstration that
production — which already has all nine functions with identical bodies and all nineteen keeper triggers
attached — will not move by one byte when `20270128000200_round5_adopt_prod_protective_triggers.sql` runs
there. It complements (and agrees with) the read-only catalog fetches already recorded for the census.

**Already-recorded items for the same change request** (pointer, so all of item-2 change 4 lives in one
document): §8.1 records the repo-vs-prod audit-trigger census; §8.2 records the apply order (Part A
`20270128000000` < Part B `20270128000100` < ip_address `20270128000150` < adoption `20270128000200`
< gated dedup `20270128000400`); §8.6 records the mutation-path enumeration with the trigger verdicts.

### 8.8 Part A + Part B — MERGED and APPLIED to production (release record, 2026-12-04)

**PR chain (all merged by the principal, `gremu-ship-it`; none merged by the agent):**

| PR | Content | Base → head | Merged (UTC) | Merge commit |
|---|---|---|---|---|
| #390 | Part A | `prod-partA-revoke-and-realtime` → `main` | 2026-12-04T16:30:31Z | `2e9999e` |
| #391 | Part B | `prod-partB-…` → `prod-partA-revoke-and-realtime` (stacked, enforces A-before-B) | 2026-12-04T16:34:42Z | `46542d2` |
| #392 | deliver stacked base into `main` | `prod-partA-revoke-and-realtime` → `main` (net diff = Part B file, +112/−0) | 2026-12-04T16:43:13Z | `6b08b49` |

Both `prod-part*` branches deleted after #392. **`main` now contains**
`supabase/migrations/20270128000000_round5_partA_revoke_and_realtime.sql` and
`supabase/migrations/20270128000100_round5_partB_log_table_change_search_path.sql`
(byte-identical to the prepared files on this branch, headers updated to record the move).

**Production application CONFIRMED (read-only, 2026-12-04T16:47Z):**

- `list_migrations` (hsuhuvuxfuufrlejsatw): history now ends
  `20270128000000 round5_partA_revoke_and_realtime`, `20270128000100 round5_partB_log_table_change_search_path`.
- **OP-1** — `find_user_by_email` proacl = `postgres=X/postgres, service_role=X/postgres` only.
  No PUBLIC/anon/authenticated entry. Matches the file's intended post-state
  ("postgres and service_role kept"; OP-1 rollback comment records the exact pre-ACL).
- **OP-2** — all 15 tables present; each relacl = `postgres=arwdDxtm/postgres | service_role=arwdDxtm/postgres`
  (2 entries × 15 = 30 total). No anon/authenticated/PUBLIC entry on any of the 15 — the
  `REVOKE ALL … FROM anon, authenticated` post-state. (Owner/service_role grants are the file's
  intended survivors; anon/authenticated hold no privilege type on any of the 15.)
- **OP-3** — `supabase_realtime` publication now lists **3** tables (was 7; the 4 patient tables
  unpublished, as designed).
- **Part B** — `log_table_change` proconfig = `search_path=public, pg_catalog` (pinned; body untouched).
- **Redundant prod audit triggers still 5** (`audit_expenses`, `audit_invoices`,
  `audit_journal_entries`, `audit_payroll_runs`, `audit_employees`) — EXPECTED: Part A/B do not
  touch them; removal stays gated on the DEF-12 restore drill (`20270128000400` prepared only).

**Remaining in the §8.2 version order (NOT yet on `main`, NOT applied to production):**
`20270128000150` (audit_log.ip_address nullable) and `20270128000200` (protective-trigger adoption)
live in the corpus on this branch (commit `b5324d0`); they reach production only after this branch's
work merges and the release owner pushes. The gated drop-15 (`…000300`) and dedup (`…000400`) stay
prepared-only.

### 8.9 Post-apply audit-window check (principal directive, read-only 2026-12-04T16:55Z)

**Request:** "count audit_log rows per table in the 6 hours before and since Part B was applied.
Report any table that had rows before and none since."

**Anchor.** Part B entered the codebase at PR #392 merge **16:43:13Z**; production application was
confirmed by 16:46Z (read-only `list_migrations`). Anchor used: **2026-12-04T16:43:13Z**. Windows:
before = 10:43:13–16:43:13Z (6 h); since = 16:43:13Z–16:55Z (~12 min at query time).

**Result — per resource_type (all 13 rows of the census):**

| resource_type | before_6h | since_anchor | last row (any time) |
|---|---|---|---|
| accounts | 0 | 0 | 2026-11-28T10:10:31Z |
| business_users | 0 | 0 | 2026-12-04T05:52:40Z |
| businesses | 0 | 0 | 2026-12-04T09:41:34Z |
| employees | 0 | 0 | 2026-12-01T17:55:24Z |
| expenses | 0 | 0 | 2026-12-04T04:06:12Z |
| fixed_assets | 0 | 0 | 2026-11-20T11:28:00Z |
| invoices | 0 | 0 | 2026-12-04T04:18:29Z |
| journal_entries | 0 | 0 | 2026-12-04T04:18:29Z |
| journal_lines | 0 | 0 | 2026-12-04T04:18:29Z |
| patients | 0 | 0 | 2026-12-04T06:01:26Z |
| payroll_employee_lines | 0 | 0 | 2026-11-04T08:28:34Z |
| payroll_runs | 0 | 0 | 2026-11-04T08:30:31Z |
| tax_configurations | 0 | 0 | 2026-12-01T17:55:24Z |

**No table qualifies as "rows before and none since"** — because **no table had rows in the 6-hour
before-window either**. The decisive fact: the newest `audit_log` row of any kind is
**2026-12-04T09:41:34Z** (`businesses`) — roughly **7 hours BEFORE** Part A/B — and rows since
16:43:13Z = 0. The pre-apply silence therefore **cannot be attributed to the migration**: the estate
has simply had no trigger-table writes since ~09:41Z. Part B only added a proconfig pin (body
byte-identical — harness S1); the adoption (`…000200`) is not applied to production, so no trigger
behaviour changed at the anchor.

**Caveat + recommendation.** The since-window is ~12 minutes on an idle estate, so "zero rows since"
is not yet a meaningful regression signal. Re-run this count after the next production write
activity (any insert/update on expenses/invoices/journals/businesses); expected: rows resume with
the SAME doubling on expenses/invoices/journal_entries/payroll_runs until the gated dedup (§8.1).
Also note prod `audit_log.ip_address` is already nullable (28,885 NULL rows; read-only check
16:57Z) — migration `20270128000150` is a repo-side alignment and a no-op on production.
