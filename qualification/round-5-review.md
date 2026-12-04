# Ledgr ERP — Round-5: Access forensics, read-only prod probes, prepared hardening migration

**Directive (principal, 5 items):** (1) GitHub access forensics; (2) five read-only production probes (2a–2e); (3) prepare ONE guarded migration for review — revoke `find_user_by_email` EXECUTE / revoke anon+authenticated privileges on the 15 prod-only tables / pin `log_table_change` search_path / remove the four patient tables from realtime, each with rollback + post-apply check, dropping nothing; (4) register R4-F1…R4-F6 in the Core register with severities, register NV-10 as a finding, **Core becomes NOT VERIFIED** pending the principal's branch-isolation decision; (5) relabel every GREEN as **"repo-built database only; production not equivalent"** until the round-4 §3 drift is reconciled.

**Binding constraint honored:** *"No production or staging writes until I approve the migration in item 3."* Every cloud interaction this round was a catalog/aggregate SELECT (read-only); the only write-capable artifact is the prepared migration FILE in the repo (outside the db-push path). No table, trigger, function, grant, policy, or publication was altered on any cloud.

**Recorded:** 2026-12-04T15:05:36Z (`date -u`). **Verdict effect:** Core → **NOT VERIFIED** (item 4); Manufacturing/Retail GREEN relabeled (item 5). Health, Construction unchanged (NOT VERIFIED).

---

## §1 Item 1 — GitHub access: account, scopes, capabilities, attribution

**Account & token (verified live):** `gh auth status` → logged in to github.com as **`gremu-ship-it`** (type **User**) via the **`GH_TOKEN` environment variable** (platform-provisioned credential; value masked, never read or echoed this session). Permission probe `GET /repos/gremu-ship-it/Ledgr-react/collaborators/gremu-ship-it/permission` → **`admin`**.

**Capabilities:** with `admin` on the repo, this credential **can merge pull requests and dispatch workflows** (and push tags, change settings). Capability is corroborated by history rather than by any write attempt this session: all five PRs #385–#389 show `merged_by: gremu-ship-it`, and the three production dispatch runs show `triggering_actor: gremu-ship-it`. **No merge, dispatch, tag, or settings write was performed by this session** — this session's GitHub usage was read-only (`gh run list/view`, `gh api` GETs, `gh pr view`), and its git usage was commits/pushes to its own branch `arena/863f6b60-ledgr-react` only.

**Did any agent session merge PRs #385–#389 or trigger runs 47268587654 / 47274559182 / 47304338693?** What the metadata proves:

* **All five PRs originate from Arena agent sandbox branches** (`arena/0bc31ffb`, `arena/cf4f81a3`, `arena/eb2bf138`, `arena/f61e1c54`, `arena/65221af8` — all `-ledgr-react`).
* **All five carry AI co-author trailers on their head commits**: #385 `Co-authored-by: arena-agent <297053741+arena-agent@users.noreply.github.com>` ×46; #386 ×1; #387 ×2; #388 ×1; #389 `Co-authored-by: Arena ai <ai@arena.ai>` ×1 + `arena-agent` ×1. (#385's AI authorship was already established in round 3; this extends it to all five.)
* **Merges were executed under `gremu-ship-it`** for all five; the three production dispatches were triggered by `gremu-ship-it`. Run timing: 47268587654 @ 2026-12-04T04:42:55Z and 47274559182 @ 05:32:02Z (both sha `0b65c6e` = PR #386 merge — these **pre-date this session**, whose branch was cut from main@`7c6731d` = PR #388 merge @ 06:33Z); 47304338693 @ 09:12:21Z (sha `7f7d758` = PR #389 merge @ 09:02Z — post-dates this session's start but was **not performed in it**).
* **Attribution limit (stated plainly):** `gremu-ship-it` is a shared admin account usable by any agent sandbox configured with this credential class and by any human holding it. GitHub metadata cannot distinguish which session or person pressed merge/dispatch; there is no required-reviewers rule and no org audit log (user account). What IS provable: the changes were AI-authored (trailers), merged and dispatched under one admin account, with **no recorded independent human authorisation** — consistent with round-4 §5/R4-F5 and extending it from #385 to #385–#389.

## §2 Item 2 — Read-only production probes

### 2a. Callers of `find_user_by_email`

* `src/` + `supabase/functions/` grep: **zero matches**.
* Database-side caller scan (`pg_proc.prosrc ILIKE '%find_user_by_email%'` across ALL schemas, prod): **NONE**.
* ⇒ No caller exists in repo, Edge Functions, or any database function. Per item 3's parenthetical, the **authenticated revoke is included** in the prepared migration (OP-1). Current ACL (exact, for rollback fidelity): `{=X/postgres, postgres=X/postgres, anon=X/postgres, authenticated=X/postgres, service_role=X/postgres}` — PUBLIC included.

### 2b. `inpatient_admissions` / `inpatient_daily_rounds` rows (owning business + created date; no clinical fields)

| Table | Rows | Owning business | created_at |
| :-- | :-: | :-- | :-- |
| `inpatient_admissions` | 1 | **Demo Health** (`9fcd8091-5e25-4fed-bad6-609d47ebfdde`) | **2026-11-28 13:19:48.80507+00** |
| `inpatient_daily_rounds` | 1 | **Demo Health** (same business) | **2026-11-28 13:19:48.80507+00** (identical timestamp — same-transaction creation) |

Both rows belong to the **demo** business "Demo Health" — the same entity named in HEALTH-001's open policy question (round-3: disposition of production `Demo company Ltd` / `Demo Health` branches). Current clinical exposure is therefore **demo content only**; the R4-F3 policy defect is a design-level exposure that would surface real PHI immediately upon insertion. Severity note recorded accordingly (CORE register, R4-F3).

### 2c. `amount_due` integrity + what maintains it on production

* **Rule (from `20260817000000_phase10_amount_due_trigger.sql`):** the migration is **two-branched**. If `invoices.amount_due` is a GENERATED column — its own header states *"The original PRODUCTION schema defines amount_due as a GENERATED column: `amount_due numeric GENERATED ALWAYS AS (total_amount - amount_paid) STORED`"* — it **deliberately installs no trigger** ("column self-maintains"); a leftover trigger "would break every invoice write". Only the non-generated ("staging / fresh-DB") branch creates `sync_invoice_amount_due()` + `trg_invoices_sync_amount_due` and backfills.
* **Live shapes:** prod `amount_due` = `is_generated ALWAYS`, `attgenerated 's'` (STORED), expression `(total_amount - amount_paid)`; **no sync trigger** (by design). Staging = `is_generated NEVER` (plain column) **with** `trg_invoices_sync_amount_due` present. Both clouds applied the same migration file (identical 239-row ledgers) and took **different branches** because the column shapes already differed at apply time — a documented, by-design divergence, **not** unexplained drift.
* **Mismatch count (the rule applied to live prod):** `count(*) FILTER (WHERE amount_due IS DISTINCT FROM (total_amount - amount_paid))` over `invoices` → **0 mismatched of 742 rows (0.0%); 0 businesses affected**; 0 mismatched among non-deleted rows. Per-business breakdown: empty.
* **What else maintains `amount_due` on production:** (1) the **GENERATED ALWAYS STORED expression itself** — the only writer path; PostgreSQL rejects direct writes to it (SQLSTATE 428C9 class), so no app code can desynchronize it; (2) seven prod functions reference `amount_due` in their bodies (`_ledgr_guard_invoice_direct_write`, `_ledgr_period_guard_invoice`, `create_certificate_from_valuation`, `finalize_and_pay_visit_invoice`, `generate_invoice_from_valuation`, `release_retention`, `settle_insurance_claim`) — readers/guards/settlement logic, not writers; (3) the app reads it (`InvoiceRepository` column list, `IncomeRepository` FX math) and never writes it. Invoice triggers on prod are audit/guard/quota/touch only (`audit_invoices`, `trg_audit_invoices`, `trg_aa_period_lock`, `trg_ab_invoice_approval`, `guard_pos_shift_link`, `trg_invoices_quota`, `trg_invoices_touch_updated_at`, `trg_invoices_zz_direct_write_guard`, `trg_set_updated_at`) — none touches `amount_due`.
* ⇒ **R4-F6 is WITHDRAWN as a defect** (§6 correction): the absence of `sync_invoice_amount_due` on prod is the migration's own documented production branch; integrity is DB-enforced and currently perfect (0/742).

### 2d. Prod-only triggers → repo equivalent

Trigger names captured live (25 trigger rows across the 10 prod-only functions). Repo-equivalent mapping (grep of `supabase/migrations/` + `src/`):

| Prod-only trigger (fn → trigger @ table) | Repo equivalent |
| :-- | :-- |
| `check_journal_balance` → `trg_journal_balance` @ journal_entries | **none** (repo enforces journal integrity at RPC level — `_ledgr_post_entry`/`_ledgr_post_entry_keyed`/verifier functions — not via a row trigger) |
| `check_period_open` → `trg_check_period_open` @ journal_entries | **none** by name; repo analogue = `trg_aa_period_lock` @ journal_entries/journal_lines/stock_movements + `_ledgr_period_guard*` family (in-band, present both clouds) |
| `fn_check_no_drafts_before_closing` → `trg_check_no_drafts_before_closing` @ accounting_periods | **none**; nearest in-band analogue = `trg_aa_guard_accounting_period` @ accounting_periods |
| `fn_check_period_not_locked` → `trg_check_period_not_locked` @ journal_entries | **none**; repo analogue = `trg_aa_period_lock` @ journal_entries |
| `handle_new_user` → `on_auth_user_created` @ auth.users | **none** (no repo migration creates a signup trigger; staging also has none) |
| `log_table_change` → 16 triggers (`audit_*`/`trg_audit_*` @ accounts, business_users, businesses, employees, expenses ×2, fixed_assets, invoices ×2, journal_entries ×2, journal_lines, payroll_employee_lines, payroll_runs ×2, tax_configurations) | **partial**: repo `20261220000000` creates `trg_audit_employees` (`log_employee_audit_event`) + `verify_audit_chain` + `log_manual_audit_event`; **no repo migration creates the 16 row-level hash-chain triggers** |
| `prevent_audit_log_modification` → `trg_audit_log_immutable` @ audit_log | **none** (repo enforces audit integrity via hash-chain *verification* — `verify_audit_chain` — not an immutability trigger) |
| `prevent_base_currency_change` → `trg_prevent_base_currency_change` @ businesses | **none**; related in-band guard present in BOTH clouds: `prevent_functional_currency_change` (from `20260727000000_multi_currency_ias21.sql`) — different column/semantics |
| `prevent_posted_line_edit` → `trg_prevent_posted_line_edit` @ journal_lines | **no CREATE in repo; referenced as live** — `20270106000000` remediation disables/enables it and `payrollBranchAttributionMigration.test.ts:62–63` pins that reference |
| `prevent_stock_movement_modification` → `trg_stock_immutable` @ stock_movements | **no CREATE in repo; referenced in comments** (`20260925000001:14,43`; `20260928000001:189`) as a live guard to keep |

Pattern worth recording: two of the ten are **acknowledged by repo code as pre-existing live objects** (disable/enable remediation; "stays" comments) — evidence the out-of-band estate predates parts of the current migration corpus and was known operationally by 2026-09-25.

### 2e. Duplicate `audit_log` rows from the doubled triggers

Grouping key `(business_id, resource_type, resource_id, event_type, occurred_at)` — `now()` is the transaction timestamp, so both triggers of a doubled pair write identical keys (the ×2 signature):

| Table (resource_type) | Dup groups | Rows in dup groups | Excess rows |
| :-- | --: | --: | --: |
| expenses | 2,244 | 4,488 | **2,244** |
| invoices | 1,567 | 3,142 | **1,575** |
| journal_entries | 4,602 | 9,204 | **4,602** |
| payroll_runs | 21 | 42 | **21** |
| **Total** | 8,434 | 16,876 | **8,442** |

Caveats: expenses/journal_entries/payroll_runs are **exactly ×2 per group** (pure double-trigger signature). `invoices` shows 1,575 excess over 1,567 groups ⇒ 8 groups with n≥3 — consistent with additional legitimate same-transaction updates collapsing onto one key (multiple UPDATEs to one invoice in one transaction share `now()`); row values were **not** compared (no row contents read). The doubling inflates audit volume ~2× on those four tables and perturbs `verify_audit_chain` expectations only if the verifier assumes single-entry-per-change (not assessed this round).

## §3 Item 3 — Prepared hardening migration (FOR REVIEW — NOT APPLIED)

**File:** `qualification/prepared-migrations/20270128000000_round5_prod_hardening_prepared.sql` (committed; **not** in `supabase/migrations/`, so no deploy can apply it). Supersedes the round-4 item-4 file (its OP-4 is included verbatim; both files' guards make a double-apply safe but redundant — move only this one when approving).

| Op | Action | Guard | Post-apply check | Rollback |
| :-: | :-- | :-- | :-- | :-- |
| 1 | `REVOKE EXECUTE ON find_user_by_email(text) FROM PUBLIC, anon, authenticated` (postgres/service_role kept; **authenticated included because 2a found zero callers**) | function absent → skip; already-locked ACL → skip | anon & authenticated denied, PUBLIC entry gone from `proacl`, postgres retains EXECUTE — else EXCEPTION | granted `GRANT EXECUTE … TO PUBLIC, anon, authenticated` (restores the exact observed ACL) |
| 2 | `REVOKE ALL ON TABLE … FROM anon, authenticated` × the 15 prod-only tables | per-table `to_regclass` absent → skip | all six privilege types denied for both roles per table — else EXCEPTION | `GRANT SELECT,INSERT,UPDATE,DELETE,REFERENCES,TRIGGER` to the **11** tables that originally carried them (the 4 had none — documented no-op) |
| 3 | Pin `search_path` on `log_table_change()` via `CREATE OR REPLACE` — **verbatim live body** (2026-12-04 `pg_get_functiondef`, CRLF→LF) + `SET search_path = public, pg_catalog`; function NOT dropped (OID + 16 triggers survive) | absent → skip; already pinned → skip | `proconfig` carries a `search_path` entry **and** attached triggers still present — else EXCEPTION | re-issue without the SET clause (restores unpinned state — flagged as security-reverting) |
| 4 | Drop `patient_visits`, `prescriptions`, `lab_orders`, `radiology_orders` from `supabase_realtime` + `NOTIFY pgrst, 'reload schema'` | per-table membership absent → NOTICE-skip | none of the four published — else EXCEPTION | `ALTER PUBLICATION … ADD TABLE` for the absent ones (guarded) |

Nothing is dropped: no table, no trigger, no function. Scope limits stated in the file: OP-2 does **not** fix the R4-F3 *policy* (the `OR (auth.uid() IS NOT NULL)` qualifier) — policy reshape remains a separate principal-decided change; OP-3 does not de-duplicate the doubled audit triggers (no trigger is dropped).

**Expected impact if/when applied:** no app code calls `find_user_by_email` (2a) → no breakage; the 15 tables have zero `src/` references → no breakage; OP-3 is transparent (same body, pinned path); OP-4 degrades healthcare-station freshness to refetch/poll cadence (workspace page has a 20 s poll; `MedicalInventoryStation` unaffected). Apply path = release owner moves the file into `supabase/migrations/` inside an approved window.

**Validated locally — 14/14 PASS (2026-12-04T15:12Z):** `qualification/artifacts/r5-prepared-migration-validation.mjs` (embedded PostgreSQL 17.10, ephemeral local instance; **production/staging untouched**) reproduces the observed prod shapes — `find_user_by_email` with the exact live ACL, the 15 tables with the 11/4 grant split, the unpinned `log_table_change` with the **verbatim body extracted from the migration file itself** and 3 attached triggers (one table doubled, as on prod), and the 7-table `supabase_realtime` publication — then proves: clean apply (the migration's own post-checks RAISE, so a clean run is the proof); independent post-assertions per op (zero surviving anon/authenticated privileges across 15 tables × 2 roles × 6 privilege types; pin present; triggers survived `CREATE OR REPLACE`; PHI tables unpublished, others kept); the pinned body still **functionally fires** (INSERT + UPDATE through doubled triggers → 4 hash-chained `audit_log` rows); a second apply takes every guarded skip path; and the documented rollbacks restore the exact pre-state. The run also **caught two bugs in the migration**, fixed before the final pass: (1) `'public.log_table_change()'::regproc` rejects argument lists → replaced with a `pg_trigger`/`pg_proc` join; (2) `aclitem[]` text is brace-wrapped (`{=X/postgres,…}`) so `LIKE '={%'` can never match → the OP-1 guard/post-check now tests PUBLIC via `unnest(proacl)`, position-independent. Log: `qualification/artifacts/R5-prepared-migration-validation.log`.

## §4 Item 4 — Register updates & Core verdict

* **R4-F1…R4-F6 registered in `qualification/findings-core.md`** with severities (locked rubric: patient safety > financial integrity > security/privacy > operational): **R4-F1 P1** (anon enumeration oracle; mitigation prepared, zero callers) · **R4-F2 P2** (unpinned SD search_path + ~8.4k duplicate audit rows) · **R4-F3 P0** (cross-tenant PHI read/write design defect + anon/auth DML-incl-TRIGGER grants on 11 out-of-band tables; current content demo-only per 2b) · **R4-F4 P3** (stale 8-arg overloads, authenticated-callable per live ACL; proof of applied-content ≠ repo content) · **R4-F5 P1** (no reviewer gate on Production; merges+dispatches under one shared admin account; no human co-signer #385–#389) · **R4-F6 WITHDRAWN→observation** (2c: documented by-design shape divergence; 0/742 mismatches).
* **NV-10 registered as finding CORE-002** (cross-branch isolation family unproven; per-surface citations = the `BRANCH_AUDIT` strings; waiver-ledger row cross-linked).
* **Core verdict → NOT VERIFIED**, pending the principal's decision on branch isolation (recorded in `findings-core.md`, `gate-a-reclassification.md` verdict table, and as a dated addendum on the round-4 record — history preserved, live verdict updated).

## §5 Item 5 — GREEN relabel

Every GREEN verdict is relabeled **"repo-built database only; production not equivalent"** until the round-4 §3 drift/out-of-band estate is reconciled: Manufacturing GREEN 7/7 and Retail GREEN (local scope) carry the label in `gate-a-reclassification.md` (verdict table + round-5 note) and `findings-retail.md`; Core's former GREEN is superseded by NOT VERIFIED (§4). The round-4 record's verdict lines carry a dated addendum pointing here (append-only; the round-4 text is not rewritten).

## §6 Corrections & housekeeping (dated, append-only)

* **R4-F6 WITHDRAWN** (2c evidence above). Corrected in: `findings-core.md` (registered as withdrawn-observation), `round-4-production-reconciliation.md` (header addendum + §3.3 cell pointer), `baseline.md` Addendum C.2 (correction line), `artifacts/R4-production-reconciliation-live.log` Addendum O (correction). The round-4 texts remain unaltered as accepted records.
* **K1-F02 → CLOSED** (round-4 item 6, commit `5365c14`: `.gitignore` now `.env` + `.env.*` + `!**/.env.example`).
* **K1-F01 status note**: the pinned gitleaks CI workflow now exists (`.github/workflows/secret-scan.yml`, commit `5365c14`); the sandbox asset-host limitation stands, the CI path is live.
* No prod/staging writes occurred this round (constraint honored); no product code, tests, or existing CI jobs altered; new files are the prepared migration + this record + register/ledger updates.

## §7 Limitations

* Merge/dispatch attribution beyond `gremu-ship-it` is not provable from GitHub metadata (shared admin account; no reviewer rule; user account ⇒ no org audit log) — stated in §1, not speculated.
* `2e` groups by timestamp key without comparing row values (no row contents read); the 8 invoice groups with n≥3 carry the same-transaction caveat.
* Prod error/RPC logs remain unobtainable from the sandbox (round-4 §9 limitation carries forward); `2c`/`2e` are catalog/aggregate queries only.
* The prepared migration has **not** been executed against any live cloud (constraint honored) — but it **has** been validated end-to-end on a local embedded PG 17.10 reproducing the prod shapes (§3, 14/14 PASS). Residual risk at apply time is limited to prod-shape details the local stub could not reproduce (e.g. extension-owned objects, real `auth.uid()` wiring); every op is guarded and transactional, and a failed post-check aborts the whole migration without partial state.
---

## Addendum (2026-12-04, round 6 — append-only; the text above is not rewritten)

* **The round-5 combined prepared migration is SUPERSEDED by the round-6 Part A/B split** (principal decision 2026-12-04: "approved in two parts, applied by me, not by you"; Part B must use `ALTER FUNCTION … SET search_path`, never `CREATE OR REPLACE`, rollback `RESET`). New files in `qualification/prepared-migrations/`: `20270128000000_round5_partA_revoke_and_realtime_prepared.sql` (OP-1/OP-2 + realtime publication as OP-3) and `20270128000100_round5_partB_log_table_change_search_path_prepared.sql`. The two superseded files (`20270128000000_round5_prod_hardening_prepared.sql`, `20270128000000_remove_phi_tables_from_realtime_publication.sql`) were **deleted** per the same decision; this §3's 14/14 validation remains the historical record for the combined file's logic, and the split files carry their own validation: `qualification/artifacts/r5-round5b-validation.mjs` + `R5-round5b-validation.log` (23/23 PASS, local embedded PG 17.10, prod/staging untouched). The Part A precondition (read-only production scan: no function or view references the 15 tables) was completed and is **satisfied** — recorded in `qualification/round-6-review.md` §1.2. Nothing has been applied to any cloud; application is the principal's.
