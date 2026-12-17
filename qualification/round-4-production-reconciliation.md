# Ledgr ERP — Round-4: Production Reconciliation (read-only on production AND staging)

**Directive (principal, 8 items):** production reconciliation, read-only on production and staging.
**Recorded:** 2026-12-04T14:18Z (`date -u` verified). Evidence gathered live 2026-12-04 (UTC) in this session.
**Scope constraints honored:** zero DDL/DML on both clouds; the only write-capable artifacts are repo files (item 4 prepared migration, item 6 hygiene). Prepared migration deliberately placed OUTSIDE `supabase/migrations/` so no Deploy run can auto-apply it (§4).
**Tools used (read paths only):** Supabase MCP connector `execute_query` (catalog/aggregate SELECTs), `get_project_health`; GitHub CLI (`gh run/api/pr`); Vercel connector `list_projects`; `fetch_page` for the two live `version.json` endpoints.
**Projects:** prod `hsuhuvuxfuufrlejsatw`, staging `bkxzgkurcqvccsdjmqzg`, org `yratayngikcvulivzvym`.
**Verdicts unchanged this round:** Core GREEN (local scope, now with NV-10) · Construction NOT VERIFIED (NV-09) · Manufacturing GREEN 7/7 · Retail GREEN (local scope) · Health NOT VERIFIED (P0, DEF-12/NV-08 open).

> **ROUND-5 ADDENDUM (2026-12-04T15:05:36Z, append-only — the text above stands as the accepted record):** (1) the verdict line above is superseded: **Core is NOT VERIFIED** (round-5 item 4; CORE-002/NV-10 + R4-F3 P0 open in `qualification/findings-core.md`), and Manufacturing/Retail GREEN now carry the label **"repo-built database only; production not equivalent"** (round-5 item 5; `qualification/round-5-review.md` §5). (2) **R4-F6 is WITHDRAWN**: round-5 §2c proved `invoices.amount_due` is GENERATED ALWAYS STORED on prod and `20260817000000_phase10_amount_due_trigger.sql` deliberately installs no trigger on GENERATED schemas ("column self-maintains") — the two clouds took different documented branches of the same in-band migration; prod integrity is **0 of 742 rows disagreeing**. R4-F1…R4-F5 remain open, now registered in the core register (`qualification/findings-core.md`).

> **Redaction note (2026-12-17):** the Vercel team slug in the Vercel deployment URL quoted in the 2026-12-04 production snapshot addendum is redacted as `<VERCEL_TEAM_SLUG>`. No substitute hostname is implied — the deployment id and commit hash are unchanged, and the redacted value remains in public Git history.

---

## §0 Executive summary

1. **All 14 migrations `20270114000000`–`20270127000000` are applied on BOTH clouds** (239/239 ledger rows each, latest `20270127000000`). They were applied by the **GitHub Actions `Deploy` workflow** — staging automatically on push-to-main, production only via `workflow_dispatch` (or `v*` tag) — per run timeline + SHA ancestry (§1). The ledger's `created_by` column is **NULL for all 239 rows** in both clouds; `schema_migrations` has no timestamp column, so attribution comes from CI runs, not the ledger.
2. **The Supabase connector CAN write to production** (`execute_query` documents DDL/DML support; `create_migration` creates *and executes* migrations; the connector's DB role is `postgres`, `rolsuper=false`, `rolbypassrls=true` — round-3 finding). **Nothing was applied through it**: this session issued catalog/aggregate SELECTs only, and there is no evidence the connector applied anything historically (timeline matches CI runs exactly). Stated explicitly per item 1.
3. **Production is healthy since application** (§2): 8/8 services `ACTIVE_HEALTHY`; the round-3 stuck transfer `TRF-0006-CS6S` is now `received`; the 9-arg `create_construction_rfi` overload is gone from prod (exactly 1 overload remains, the 13-arg one); both live frontends serve commit `7f7d758` with migration target `20270127000000`, and the only RFI call site in that commit is the named-argument 13-arg RPC — **the deployed frontend cannot call the dropped 9-arg signature**. Platform error logs are NOT obtainable from this sandbox (no connector log tool; Actions run logs and results host outside egress allowlist; Sentry not connected) — recorded as a limitation, substituted with functional probes.
4. **Production carries a substantial out-of-band object estate** (§3): **15 tables** (none created by any repo migration; 2 hold 1 clinical PHI row each; 11 of 15 grant `anon` AND `authenticated` full DML **including TRIGGER**; the 2 PHI tables' only policy is tenant-isolation-**broken** by an `OR (auth.uid() IS NOT NULL)` clause), **6 SECURITY DEFINER functions** (incl. an anon-executable **user-enumeration oracle** `find_user_by_email` and an **unpinned-search_path** audit trigger `log_table_change`), **5 extra overloads** (2 of them stale 8-arg `create_project`/`update_project` that the repo explicitly DROPs — prod content ≠ repo content), **10 prod-only trigger functions** (net +9 vs staging), and an **`ensure_rls` event trigger** (`rls_auto_enable`) that auto-enables RLS on every new table — prod-only. New findings R4-F1…R4-F6 routed to human decision; nothing altered (read-only).
5. **Realtime** (§4): `supabase_realtime` publishes exactly 7 tables in both clouds — `lab_orders`, `medication_batches`, `patient_visits`, `prescriptions`, `products`, `radiology_orders`, `stock_movements` — **all with table replica identity `d` (DEFAULT**, primary-key-only UPDATE/DELETE payloads). 4 of 7 hold patient data. A **prepared-but-not-applied** migration removing `patient_visits`, `prescriptions`, `lab_orders`, `radiology_orders` from the publication is committed at `qualification/prepared-migrations/20270128000000_remove_phi_tables_from_realtime_publication.sql`; dependent screens are enumerated; no live environment was touched.
6. **Item-5 record** (§5): HEALTH-001, HEALTH-002, HEALTH-003, and the legacy 9-arg RFI drop are recorded as **live on production, with no recorded human authorisation, decision pending** — recorded 2026-12-04T14:18Z, **not backdated**. The `Production` GitHub environment has **no required-reviewers rule** (branch-policy only, `can_admins_bypass: true`), so no independent human approval record exists for the production dispatches; all three were triggered by the same `gremu-ship-it` **user** account that merged the PRs.
7. **Item 6** (§6): `.gitignore` now covers every `.env` variant at any depth (closes K1-F02); new `secret-scan.yml` workflow runs **gitleaks pinned by action commit SHA (v3.0.0 = `e0c47f4f8be36e29cdc102c57e68cb5cbf0e8d1e`) + `GITLEAKS_VERSION=8.30.1` over full history** (`fetch-depth: 0`). GH013 lesson respected: the workflow file contains no token-shaped literals.
8. **Item 7** (§7): the 8 cross-branch isolation stubs are recorded as **NOT VERIFIED (NV-10)** in the waiver ledger — the principal-sanctioned alternative. Writing "real" replacing tests would assert isolation the current schema demonstrably does not enforce (the stubs cite proven org-wide-policy escape paths); branch-scoped policy reshaping is out of this engagement's scope.
9. **Item 8** (§8): `qualification/waiver-ledger.md` gains NV-10; `qualification/baseline.md` gains **Addendum C**, which **supersedes the A.4 deploy-posture premise** ("staging's 6 MCP-created versions vs the repo's 8 unapplied migrations") — that reconciliation task is moot: both ledgers are now exactly the repo's 239 files, 1:1, and nothing is unapplied.

---

## §1 Item 1 — Migrations `20270114000000`–`20270127000000`: when applied, by what

### 1.1 Application timeline (GitHub Actions `Deploy` workflow, all times UTC 2026)

| Run | When | Event / trigger | SHA | Job | Conclusion | Effect |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| 47200422980 | 12-03 20:51:36 | push (PR #385 merge `ab6e826`) | `ab6e826` | deploy-staging | **FAILURE** at step "Link & migrate staging database" | batch NOT confirmed applied; step-level log unobtainable (§1.4) |
| 47268587654 | 12-04 04:42:55 | `workflow_dispatch` (environment=production) | `0b65c6e` (PR #386 merge) | deploy-production | success | **applied `20270114000000`–`20270126000000` to PRODUCTION** (`0b65c6e` contains `260c7b8`, lacks `bcd08e1`) |
| 47274559182 | 12-04 05:32:02 | `workflow_dispatch` (production) | `0b65c6e` | deploy-production | success | idempotent re-run; no new versions in that SHA |
| 47276909064 | 12-04 05:51:16 | push (PR #387 merge `6d9cac5`) | `6d9cac5` | deploy-staging | success | **applied all pending to STAGING: `20270114000000`–`20270127000000`** (`6d9cac5` contains `bcd08e1`) |
| 47282190507 | 12-04 06:33:03 | push (PR #388 merge `7c6731d`) | `7c6731d` | deploy-staging | success | nothing new (no new migrations) |
| 47302757534 | 12-04 09:02:04 | push (PR #389 merge `7f7d758`) | `7f7d758` | deploy-staging | success | nothing new |
| 47304338693 | 12-04 09:12:21 | `workflow_dispatch` (production) | `7f7d758` | deploy-production | success | **applied `20270127000000` to PRODUCTION** |

`deploy.yml` structure (verified): push-to-main runs **deploy-staging only** (production job skipped); production runs **only** on `workflow_dispatch(environment=production)` or a `v*` tag. Both jobs migrate the DB **before** the frontend ships, behind pre-flight credential checks.

### 1.2 Mechanism — what actually executes the migrations

Step "Link & migrate staging/production database" (`deploy.yml:205/564`) runs `bash scripts/ci/supabase-link-and-push.sh`, whose header documents: `supabase link` + `supabase db push` — **each migration in its own transaction, versions already in `supabase_migrations.schema_migrations` skipped** — plus a **drift-repair**: remote-only versions (no local file) no longer abort the deploy; the script marks exactly those `reverted` per CLI guidance and re-pushes once (opt-out `SUPABASE_MIGRATION_AUTO_REPAIR=0`). The header also records the **2026-09-25 precedent**: a hotfix migration pushed **directly to the project** before its PR merged — out-of-band application has project history.

### 1.3 Provenance columns

`supabase_migrations.schema_migrations` columns: `version, statements, name, created_by, idempotency_key, rollback` — **no timestamp column**. `created_by` is **NULL for all rows** (all 239, both clouds; spot-verified for the 14 in scope). The ledger therefore cannot attribute an applier; attribution in §1.1 is from CI run metadata (run id, event, SHA, job, conclusion) + git ancestry (`260c7b8` 2026-12-03T19:12Z added 13 files; `bcd08e1` 2026-12-04T05:06Z added `20270127000000`; all 14 are ancestors of `origin/main`).

### 1.4 Connector write posture (item 1, explicit)

The Supabase connector **can write to production**: `execute_query` documents DDL (`CREATE TABLE`, `ALTER`) and DML support; `create_migration` creates **and executes** a migration with rollback-on-failure; the connector's DB role is `postgres` with `BYPASSRLS` (round-3). **Nothing was applied through it in this session** (only catalog/aggregate SELECTs; no `create_migration`, no DDL/DML), and **no evidence exists that it applied anything in the past** (`created_by` NULL everywhere; every ledger row maps 1:1 to a repo file whose application is explained by a CI run in §1.1).

### 1.5 Staging history vs the 20261203-era stamps — reconciled

* Staging ledger now = **239 rows, exactly the repo's migration files 1:1** (213 rows ≤ `20261231000000`, 12 rows `20270102`–`20270113`, 14 rows `20270114`–`20270127`). Prod identical. The earlier round-3 "239/239" and this round's "213-row ≤2026 subset" are consistent — the interim discrepancy was a `LIKE '2025%' OR '2026%'` query scope, not a data change.
* The **`20261204000000`–`20261231000000` series are real repo files** (40 December-dated files, future-dated filenames pre-created in-repo), all committed by `260c7b8` "fix(ci): restore branch tree…" (2026-12-03T19:12Z). That commit **restored** 13 files (`20270114`–`20270126`) that `63547cc` (2026-12-03) had deleted — the "branch tree" incident. Both commits are ancestors of `main`.
* The A.4-era artifacts are **gone from both ledgers**: the 6 MCP-created versions `20261203121602`–`121740` (absent from repo) no longer appear, and the "repo's 8 unapplied (`20270120000000`–`20270127000000`)" are all applied. Consistent with the drift-repair mechanism (§1.2) and/or manual repair between the baseline snapshot and now. **Baseline A.4's reconciliation task is superseded — see Addendum C (§8).**
* The PR #385 staging deploy **failed at the migrate step**; the cause is unrecorded because Actions run logs are unreachable from this sandbox (§9). Staging nonetheless received the full batch at the 05:51Z run (`db push` applies everything pending).

---

## §2 Item 2 — Production health since application

### 2.1 Service health (`get_project_health`, prod, 2026-12-04)

8/8 `ACTIVE_HEALTHY`: auth (GoTrue v2.199.0), db, db_postgres_user, pooler, realtime, rest, storage, pg_bouncer. **Caveat:** the realtime probe's inner info reported `db_connected: false`, `replication_connected: false` in this single snapshot (top-level `healthy: true`) — consistent with NV-03 (WAL→WSS broadcast remains NOT VERIFIED); treated as an observation, not a verdict change.

### 2.2 Error logs — availability statement

**Failed-RPC / permission-error logs are NOT obtainable from this sandbox:** the Supabase connector exposes no log-retrieval tool (full tool list verified); GitHub Actions run logs fail to download (`results-receiver.actions.githubusercontent.com` outside the egress allowlist — do not retry); Sentry is not connected. Substituted with the functional probes below (aggregate-only; no row contents).

### 2.3 Functional probes (prod, aggregate)

| Probe | Result | Reading |
| :-- | :-- | :-- |
| `create_construction_rfi` overloads in `pg_proc` | **1** (the 13-arg named form) | 9-arg legacy overload dropped by `20270123000000` — applied (§1.1) |
| `construction_rfis` row count | 0 | RFI feature unused on prod so far |
| `stock_transfers` by status | `approved=6`, `received=90` | all 6 approved are undispatched; oldest `created_at` 2026-09-24T17:55Z — **pre-dates the Dec incident**; backlog, not new error residue |
| `TRF-0006-CS6S` (round-3 stuck transfer) | status `received`, `dispatched_at` NOT NULL | **the dispatch-incident transfer is resolved on prod** |

### 2.4 Deployed frontend does not call the 9-arg `create_construction_rfi` — CONFIRMED

Chain of evidence (all verified this session):

1. `https://ledgr-react.vercel.app/version.json` (production alias) → `commit 7f7d75811e1b41168df7239847a710dafb2e66af`, `migrationTarget 20270127000000`, `builtAt 2026-12-04T09:16:47Z`, `mode production`.
2. `https://ledgr-react-prod.vercel.app/version.json` (staging alias) → same commit/target, `builtAt 2026-12-04T09:05:18Z`.
3. At that commit, the **only** call site is `src/dal/repositories/ConstructionRfiRepository.ts:103` — a named-argument `.rpc('create_construction_rfi', { p_business_id … p_drawing_reference })` matching the surviving **13-arg** signature (13 named args, verified in source).
4. Server-side, the 9-arg overload no longer exists (§2.3): any call to it would raise SQLSTATE 42883.
5. The bundle was CI-built from this commit with typecheck green against `database.generated.ts` (13-arg type).

⇒ The deployed frontend cannot invoke the dropped 9-arg signature. Minor limitation: the minified bundle itself was not string-grepped (the deployed artifact *is* this commit; the source-level proof is exact).

---

## §3 Item 3 — Production-only objects (no row contents; counts + metadata only)

Both ledgers are identical (239/239), yet prod carries objects the repo never creates and staging never had. **Every object below was verified present on prod, absent on staging, and absent from `supabase/migrations/` (case-insensitive grep) unless stated otherwise.** All 15 tables are owned by `postgres`; all have `relrowsecurity = true` — explained by the prod-only `ensure_rls` event trigger (§3.3). None of the 15 tables is referenced anywhere in `src/` (0 refs each): they are dead schema on prod.

### 3.1 The 15 prod-only tables

| Table | Rows | Data class (from columns; contents NOT read) | RLS/forced | Policies | anon grant | authenticated grant |
| :-- | :-: | :-- | :-: | :-: | :-- | :-- |
| `audit_20260927_sent_to_paid` | 0 | FINANCIAL (invoice_number, total_amount) | on/off | **0** | none | none |
| `boms` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `bom_versions` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `bom_components` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `inpatient_admissions` | **1** | **PHI** (patient_id, admitting_diagnosis, discharge_summary) | on/off | **1 — BROKEN (R4-F3)** | DML+TRIGGER | DML+TRIGGER |
| `inpatient_daily_rounds` | **1** | **PHI** (SOAP: subjective/objective/assessment/plan) | on/off | **1 — BROKEN (R4-F3)** | DML+TRIGGER | DML+TRIGGER |
| `mrp_recommendations` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `mrp_runs` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `partner_staff` | 0 | ACCESS/PII (user_id, role) | on/off | **0** | none | none |
| `production_runs` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `production_run_lines` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `subscriptions` | 0 | FINANCIAL/BUSINESS (plan_tier, periods) | on/off | **0** | none | none |
| `usage_counters` | 0 | OPS (transaction_count) | on/off | **0** | none | none |
| `work_orders` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |
| `work_order_lines` | 0 | MFG-OPS | on/off | 4 | DML+TRIGGER | DML+TRIGGER |

*DML+TRIGGER = `SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER` granted to **both** `anon` and `authenticated` (11 of 15). The `TRIGGER` privilege allows creating triggers on the table — anomalous. The 4 zero-policy tables have no anon/authenticated grants at all → denied to non-owners.*

**R4-F3 (the PHI policy defect):** `inpatient_admissions` / `inpatient_daily_rounds` each carry a single PERMISSIVE `ALL` policy `tenant_isolation_*` whose qualifier is
`((business_id = COALESCE(jwt.app_metadata→business_id, jwt.business_id)) OR (auth.uid() IS NOT NULL))`
— the `OR` clause **nullifies tenant isolation for every authenticated user of every tenant** (anon is still excluded). Combined with anon+authenticated DML grants, any signed-in user of any business can read/write the clinical rows (1 row each currently). Routed to human decision; **nothing changed** (read-only session). The other 9 policy-bearing tables use org-scoped `is_business_member(business_id)` policies (consistent with the org-wide pattern; not branch-scoped).

### 3.2 The 6 prod-only SECURITY DEFINER functions (+5 extra overloads = the +11 SD delta, 388 vs 377)

| Function (args) | search_path | anon EXEC | auth EXEC | Body / org check | Assessment |
| :-- | :-- | :-: | :-: | :-- | :-- |
| `find_user_by_email(p_email text)` | `public` pinned | **YES** | YES | `SELECT id FROM auth.users WHERE email=lower(trim(…)) AND deleted_at IS NULL LIMIT 1` | **R4-F1: anon-executable user-enumeration oracle** — confirms account existence and leaks the auth UUID; no DB-layer rate limit; no org dimension (by design, which is the problem) |
| `log_table_change()` | **NOT PINNED (proconfig NULL)** | YES | YES | hash-chained audit INSERT into `audit_log` (sha256 chain via `extensions.digest`); reads `auth.uid()`, `current_setting('app.*')` | **R4-F2: unpinned search_path** on a SECURITY DEFINER trigger fn (the D2 class — round-3 proved staging's 377 SD fns 0 unpinned; prod has ≥1). Fires from **16 triggers**; `expenses`, `invoices`, `journal_entries`, `payroll_runs` carry **two** each (`audit_*` + `trg_audit_*`) → duplicated audit rows per change |
| `handle_new_user()` | `public` pinned | YES | YES | INSERT into `user_profiles` from `raw_user_meta_data`; trigger `on_auth_user_created` on `auth.users` | standard signup pattern, but **prod-only** (staging has no `auth.users` trigger); EXECUTE to anon anomalous (triggers don't need it) |
| `can_write_ledger_directly(p_business_id uuid)` | `public` pinned | YES | YES | `business_users` membership + role allowlist vs `auth.uid()` | org check present; anon-harmless (null uid → false); out-of-band |
| `_ledgr_source_id_type(p_table text)` | `public` pinned | no | YES | `information_schema.columns` lookup for `source_id` data_type | benign helper; out-of-band (anon correctly denied) |
| `rls_auto_enable()` | `pg_catalog` pinned | YES | YES | event-trigger fn: `ALTER TABLE … ENABLE ROW LEVEL SECURITY` on every `CREATE TABLE` in `public` | backs the **`ensure_rls` event trigger — prod-only** (staging has the 6 standard Supabase triggers, no `ensure_rls`); explains blanket `relrowsecurity=true` on all 15 out-of-band tables; EXECUTE-to-anon anomalous but direct-call harmless |

**Extra overloads (prod count > staging):**

| Overload (prod-only) | Repo provenance | Classification |
| :-- | :-- | :-- |
| `run_ai_anomaly_scan(p_business_id uuid)` | repo creates only `(uuid, jsonb)` (`20261214000000`; the 1-arg grep hit was the substring in `can_run_ai_anomaly_scan`) | out-of-band |
| `seed_new_business(p_biz uuid)` | repo creates only `(jsonb)` (`20260815000000` drops-then-creates jsonb) | out-of-band |
| `log_manual_audit_event(uuid,text,text,uuid,text,jsonb,jsonb,text)` | repo drops the text-id variant and creates the text variant (`20260815000000:714`, `20261220000000:75`); the **uuid-resource_id** variant is not in the repo | out-of-band (consistent with the `audit_20260927_sent_to_paid` era) |
| `create_project(…8 args…)` | repo **explicitly DROPs** it (`20261107000000:176`); staging lacks it; **prod retains it despite identical ledger** | **R4-F4: content drift** — applied content ≠ repo file content (A.4's hash caveat made real), or recreated out-of-band post-application |
| `update_project(…8 args…)` | same pattern (`20261107000000:201`) | **R4-F4** (same disposition) |

### 3.3 Trigger functions and event triggers (the prod-only set includes the two SD trigger fns from §3.2)

| Trigger fn / trigger | prod | staging | Repo | Classification |
| :-- | :-: | :-: | :-- | :-- |
| `log_table_change` triggers | **16** | 0 | none | out-of-band (§3.2) |
| `handle_new_user` (`on_auth_user_created`) | 1 | 0 | none | out-of-band |
| `prevent_audit_log_modification` | 1 | 0 | none | out-of-band |
| `prevent_base_currency_change` | 1 | 0 | none | out-of-band |
| `prevent_posted_line_edit` | 1 | 0 | none | out-of-band |
| `prevent_stock_movement_modification` | 1 | 0 | none | out-of-band |
| `fn_check_no_drafts_before_closing` | 1 | 0 | none | out-of-band |
| `fn_check_period_not_locked` | 1 | 0 | none | out-of-band |
| `check_journal_balance` | 1 | 0 | none | out-of-band |
| `check_period_open` | 1 | 0 | none | out-of-band |
| `ensure_rls` event trigger (`rls_auto_enable`) | present | absent | none | out-of-band |
| `sync_invoice_amount_due` | **0** | 1 | `20260817000000_phase10_amount_due_trigger.sql` (**in-band**) | ~~**R4-F6 — reverse drift:** in-band object present on staging, ABSENT on prod despite identical 239/239 ledgers ⇒ dropped out-of-band on prod, or prod's applied content ≠ repo file~~ **R4-F6 WITHDRAWN (round-5 §2c):** the migration is two-branched and deliberately installs NO trigger where `amount_due` is GENERATED (prod's shape: `GENERATED ALWAYS AS (total_amount - amount_paid) STORED`); staging took the trigger branch. Documented by design, not drift; 0/742 prod rows disagree with the rule. |
| in-band trigger fns (`enforce_budget_lifecycle`, `enforce_draft_budget_line`, `set_employee_hire_date_from_start_date`, `calculate_boq_item_amount`) | present | present | repo ✓ | consistent |

`set_updated_at` trigger count differs 45 (prod) vs 29 (staging), +16 — consistent with the out-of-band table family plus audit tables; not individually attributed (recorded as an observation).

### 3.4 R4-F5 — no reviewer gate on the `Production` environment

`gh api repos/gremu-ship-it/Ledgr-react/environments/Production` → `protection_rules: [branch_policy]`, `can_admins_bypass: true`, **no `required_reviewers` rule**. `deploy.yml`'s header comment claims a "Required reviewers" manual-approval gate — **false against live configuration**. All three production dispatches (§1.1) were triggered by user account `gremu-ship-it` — the same account that merged PRs #385–#389. No independent human approval artifact exists for production changes. (gremu-ship-it is a **User** account, not an org → no org audit log available; reviewer identity, had a rule existed, is not exposed via the runs API either.)

---

## §4 Item 4 — Realtime publication

**Live state (both clouds, identical):** `supabase_realtime` publishes exactly 7 tables, each with table replica identity **`d` (DEFAULT)** — UPDATE/DELETE WAL carries key columns only, so even retained tables deliver partial payloads (full payloads would require `REPLICA IDENTITY FULL`; relevant to NV-03):

`lab_orders` · `medication_batches` · `patient_visits` · `prescriptions` · `products` · `radiology_orders` · `stock_movements`

**4 of 7 hold patient data** (`patient_visits`, `prescriptions`, `lab_orders`, `radiology_orders`) — the round-3 premise "none hold patient data" remains FALSE on live production.

**Prepared-but-not-applied migration:** `qualification/prepared-migrations/20270128000000_remove_phi_tables_from_realtime_publication.sql` (committed this round). Idempotent `DO` block drops the four tables from the publication (NOTICE-skip if already absent) + `NOTIFY pgrst, 'reload schema'`. It is deliberately **outside** `supabase/migrations/`: any file there is auto-applied by `supabase db push` on the next Deploy run (staging: next push to main), which would apply it at an uncontrolled moment — violating the prepared-but-not-applied constraint. **Moving it into the push path is a release-owner action with a scheduled window.** No live environment was touched; both publications still contain the four tables.

**Dependent screens** (all subscribe via `useHealthcareRealtime` or a direct channel; effect of removal = loss of live cache invalidation, fallback to normal refetch/poll cadence; **no screen breaks**):

| Screen | Tables subscribed | Degradation note |
| :-- | :-- | :-- |
| `HealthcareWorkspacePage.tsx:279` | `patient_visits` | **has a 20 s poll fallback** (source comment) — graceful |
| `TriageStation.tsx:105` | `patient_visits` | refetch-window freshness loss |
| `TelemedicineStation.tsx:63` | `patient_visits` | same |
| `PharmacyStation.tsx:73` | `prescriptions`, `patient_visits` | same |
| `LabStation.tsx:81` | `lab_orders`, `patient_visits` | same |
| `RadiologyStation.tsx:91` | `radiology_orders`, `patient_visits` | same |
| `HealthcarePlatformDashboard.tsx:187` | default `['patient_visits']` | same |
| `MedicalInventoryStation.tsx:95` | `medication_batches`, `stock_movements`, `products` | **unaffected** (none of the four removed) |

---

## §5 Item 5 — Live-on-production record (no backdating)

**Recorded 2026-12-04T14:18Z. The underlying events occurred 2026-12-03/04; this record is created now and is not backdated.**

The following four changes are **LIVE ON PRODUCTION**, with **NO RECORDED HUMAN AUTHORISATION**, **DECISION PENDING**:

1. **HEALTH-001** — DEF-03 site-scoping (WP-15, `e6645e1`, migration `20270124000000`): branch-isolation RLS across 21 healthcare operational tables + removal of the interim WP-18 second-branch block.
2. **HEALTH-002** — DEF-10a override rules (WP-07, `dfc4b5a`): client-side-only prescription safety override guard (`healthcareService.ts:575`); no DB-layer enforcement.
3. **HEALTH-003** — DEF-19 tax policy (WP-19a, `0d31b32`, migration `20270126000000`): `healthcare_tax_mode` default `'exempt'`, `MEDICAL_TAX_RATE=0` preserved.
4. **RFI drop** — legacy 9-arg `create_construction_rfi` overload removed (WP-18, migration `20270123000000`, PR #385).

**Authorisation facts (verified this session):** PR #385 (which carried 1–4) was merged 2026-12-03T20:51:31Z by `gremu-ship-it`; round-3 established the sole commit trailer of record is `arena-agent` (AI). Production application happened via `workflow_dispatch` runs also triggered by `gremu-ship-it` (§1.1). The `Production` environment has **no required-reviewers protection** (§3.4, R4-F5), so **no independent human approval record exists** in GitHub for any of the four. Decision pending: ratify / order rollback / impose conditions — owner: principal. Cross-reference: `qualification/findings-health.md` §"Round-4 item 5" (appended this round). DEF-12 remains OPEN P0 (NV-08, human restore drill); this record does not change any Health verdict.

---

## §6 Item 6 — Repo hygiene (committed this round)

1. **`.gitignore`** — the env block now covers **every `.env` variant at any depth** (`.env`, `.env.*`, with `!**/.env.example` re-including the two committed examples). Closes **K1-F02** (`.env.development`/`.env.test`/`.env.staging`/`.env.backup` were unignored). Verified: only `.env.example` and `server/.env.example` are tracked; neither matches the new ignore patterns.
2. **`.github/workflows/secret-scan.yml`** — pinned gitleaks over **full history**:
   * action pinned **by commit SHA**: `gitleaks/gitleaks-action@e0c47f4f8be36e29cdc102c57e68cb5cbf0e8d1e` (v3.0.0; SHA verified via GitHub API 2026-12-04) — a moving tag is not a pin;
   * CLI pinned: `GITLEAKS_VERSION: 8.30.1` (latest release at verification);
   * `actions/checkout@v7` with `fetch-depth: 0` so every commit is scanned;
   * triggers: push-to-main, pull requests, weekly schedule (Mon 03:17 UTC), `workflow_dispatch`;
   * repo is **public** (verified) → no `GITLEAKS_LICENSE` required;
   * **GH013 lesson respected:** the workflow file contains no token-shaped literals (the only secret reference is runtime-injected `GITHUB_TOKEN`);
   * expectation baseline: K1 commit `878b099` ran a manual full-history scan over all 1158 commits — **GREEN, no live credential**. A red first run therefore means a real history leak: rotate, then remediate history in a supervised window; do not silence the scan.
   * The gitleaks **binary remains unobtainable in this sandbox** (release-asset host outside egress — do not retry npm/PyPI per K1); CI runners have full egress, so the workflow is executable there.

---

## §7 Item 7 — Cross-branch isolation tests: adjudication NOT VERIFIED (NV-10)

The principal offered: *write real cross-branch isolation tests replacing the 8 stubs, OR list them as NOT VERIFIED in the ledger.* **Chosen: NOT VERIFIED**, recorded as **NV-10** in `qualification/waiver-ledger.md` Part 2.

**Why real replacing tests are not writable honestly in this engagement:**

* The 8 stubs (`tests/release/database.test.ts` `BRANCH_AUDIT`) cite **audited, proven escape paths**: core tables (invoices, contacts, journal_entries, products, inventory, stock…) carry **org-wide** `is_business_member` / `can_write_*` policies with no branch predicate (R08.7 audit; `20260728000008` loops). An A1-assigned user *can* read/write A2 rows server-side on those surfaces today.
* A "real" test replacing a stub would therefore either (a) assert isolation the schema does not enforce → **false PASS**, or (b) assert the true (broken) behaviour → a FAIL/record that changes suite semantics (the release harness maps BLOCKED→rc=2→CI-pass; converting stubs to hard tests would either break that contract or enshrine the defect as expected).
* Closing the gap requires a **branch-scoped policy reshape + a signed contract for NULL-branch row semantics** (DEC-03 covers USER assignment only) — a product/policy decision outside this engagement's scope.

**What remains genuinely proven (unchanged):** R08 POS-shift family branch-scoped reads (`can_access_branch` SELECT policies on `pos_shifts`/`pos_cash_movements`/`pos_shift_closes`/`pos_shift_late_adjustments`), `post_pos_sale` server-side branch scope (`R08.SALE.*`/`R08.BRANCH.SERVER-SCOPE`), `get_pos_shift_report` wrong-branch 42501 (`R08.REFUND.SCOPE-ATTACK`, `R08.SHIFT.CROSS-BRANCH-DENIED`), and `pos_terminals` admin sealing (one-sided). The 8 family surfaces — read, create, modify, reports, inventory, customers, financial, cross-branch-admin — are NOT VERIFIED with per-surface citations (the `BRANCH_AUDIT` strings are the citation of record). **Core's verdict is unchanged: GREEN (local scope)** — these surfaces were never inside the proven Core scope.

---

## §8 Item 8 — Waiver ledger + baseline updates

1. **`qualification/waiver-ledger.md` Part 2:** new row **NV-10** (cross-branch isolation family, 8 surfaces, opened 2026-12-04, reason + closure path per §7).
2. **`qualification/baseline.md` Addendum C:** **supersedes the A.4 deploy-posture premise.** A.4 required reconciling "staging's 6 MCP-created versions (`20261203121602`–`121740`, absent from the repo)" against "the repo's 8 unapplied migrations (`20270120000000`–`20270127000000`)". Live state at record time: **both ledgers are exactly the repo's 239 files (1:1), nothing unapplied, no MCP-created versions present in either ledger**; the 8 formerly-unapplied are applied (prod: `20270114`–`26` at 12-04T04:42Z, `20270127` at 12-04T09:12Z; staging: all 14 at 12-04T05:51Z). A.4's Gate-C replay-identity guidance (`regprocedure`/catalog shape, never file hash) **stands** — §3.2's `create_project`/`update_project` drift is fresh proof that applied content ≠ repo content is real, not hypothetical.
3. **What is live on production (round-4 snapshot):** all 239 migrations applied @ `20270127000000`; frontends (prod + staging aliases) serving `7f7d758`; 15 out-of-band tables (§3.1, incl. 2 PHI tables with 1 clinical row each and a broken tenant policy); 6 out-of-band SD functions + 5 extra overloads (§3.2); 10 prod-only trigger functions + `ensure_rls` event trigger (§3.3, incl. reverse drift R4-F6); realtime publishing 4 PHI tables (§4); `TRF-0006-CS6S` received; 9-arg RFI gone; no reviewer gate on Production deploys (R4-F5).

---

## §9 Limitations & constraint adherence

* **Read-only honored on both clouds:** every SQL issued was a catalog/aggregate SELECT (no DDL/DML, no `create_migration`, no publication changes). The single exception surface is repo-side: the prepared migration file (§4) and hygiene files (§6). No row **contents** were read anywhere (item-3 compliance); the `TRF-0006-CS6S` probe returned one known incident row's status columns only.
* **Unobtainable evidence (recorded, not retried):** Actions step-level logs (results host outside egress); Supabase platform error logs (no connector tool); Production-environment reviewer identities (no rule exists; API wouldn't expose them anyway — user account, no org audit log); Sentry (not connected).
* **New findings are routed, not registered in the LOCKED SSOT:** R4-F1…R4-F6 (§3) go to the principal for decision; `docs/audit/health-vertical/defects.md` untouched.
* **Verdicts:** unchanged (§header). Health stays NOT VERIFIED (DEF-12/NV-08 open P0); NV-10 does not alter Core's GREEN (local scope).
* Round-3 record of work: `qualification/gate-a-reclassification.md` §12 + `qualification/artifacts/R3-migration-security-live-supabase.log` (commit `03e4640`). Round-4 live-evidence transcript: `qualification/artifacts/R4-production-reconciliation-live.log`.

---

## Addendum — 2026-12-04 current production snapshot (short, read-only)

This addendum is a later metadata check, not a rewrite of the historical 239-migration record above. It performed **no production or staging write** and read no application rows.

* Production Supabase project `hsuhuvuxfuufrlejsatw` (**Ledgr**) reports `ACTIVE_HEALTHY`, PostgreSQL **17.6.1.155**. Catalog metadata shows **245** applied migrations through `20270130000000`, **203** public tables, and **389** public `SECURITY DEFINER` functions. This is catalog parity metadata only, not function-body/schema parity proof.
* The five reviewed RPCs exist with the expected signatures, are `SECURITY DEFINER`, and grant `authenticated` EXECUTE: `manufacturing_wo_record_return`, `return_construction_materials_to_store`, `process_pos_return_command`, `refund_pos_sale_command`, and `dispense_prescription_item`.
* Project health reports Auth, DB, REST, Storage, and Realtime `ACTIVE_HEALTHY`; Realtime detail simultaneously reports `db_connected:false`, `replication_connected:false`, `connected_cluster:0`. Record that contradiction as platform health metadata, **not** an end-to-end realtime test.
* Vercel's current production deployment is `READY`/`PROMOTED` at `ledgr-react-nt7kkv1qf-<VERCEL_TEAM_SLUG>.vercel.app`, commit `c5d4e4e8635e01a1b1a32836942ed0d2c5075007`. It aligns the deployed frontend to this checkout's base commit but does not establish database function-body parity or resolve prior history discrepancies.
