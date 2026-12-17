# Core Platform — Findings Register

**Vertical:** Core (finance/approval backbone, platform-wide assurance infrastructure)
**Target of record:** `arena/863f6b60-ledgr-react` @ `7c6731d67296026b2bb4908defbe2ef90bf193fd`
**Created:** 2026-12-04 (`date -u`) — first Core-register finding, per the binding Phase-1 approval amendment ("BLOCKED(2)→CI-pass is itself a finding: register as the first Core-register finding, WP-mapped").
**Severity rubric (locked):** patient safety > financial integrity > security/privacy > operational/other.
**Minimum fields (binding):** ID · severity · status · evidence pointer · WP mapping.
**Register discipline:** this register is created at first finding per `test-plan.md` §1.9; health findings remain in `docs/audit/health-vertical/defects.md` v1.2 only.

---

## CORE-001 — R13 release-evidence job structurally passes CI on BLOCKED(2); historical legacy DB coverage remains only partially current-contract qualified

| Field | Value |
| :-- | :-- |
| **ID** | CORE-001 |
| **Severity** | **P2 — operational / assurance-integrity** (locked rubric). Not P1: the pass-mapping is deliberate and documented in `ci.yml` ("documented gate, not a defect"), and no data exposure is implied. Ranked above ordinary P2 because it undermines the trust basis of every green CI signal across all verticals. |
| **Status** | **OPEN** — Gate C execution removed the former “never attempted” condition. Seven ordinary legacy contracts remain release BLOCKED, `CORE-005` is a separately enforced expected failure, and ordinary PR/main release evidence retains its documented `rc=2 → green` mapping. |
| **Finding** | At job introduction (`4363e77`, 2026-09-22), `run.mjs` emitted a blanket `LEGACY.<spec>` BLOCKED row for every dormant standalone script (12 then; 21 at HEAD). The earlier controlled snapshot was 10 PASS / 11 BLOCKED. **Post-D refresh, 2026-12-04:** all **21/21** historical sources execute locally: **13 PASS / 7 release BLOCKED / 1 strict CORE-005 expected failure / 0 unclassified**. The expected-failure job requires `workflow_accounting.test.js` to fail with the specific audit-chain verifier reason; a pass, crash, or wrong failure reason fails CI. Release evidence is **1103 PASS / 0 FAIL / 47 BLOCKED** (exit 2). `gate.mjs#evidenceExit` still returns **2** whenever a BLOCKED result exists and no FAIL, while the ordinary release-evidence job maps **rc=2 → `exit 0`**. Scheduled nightly now compares evidence to a committed 47-ID allowlist: unknown BLOCKED rows and allowlisted rows that are no longer BLOCKED fail, while the reviewed set remains non-failing. |
| **Evidence pointer** | Historical CI evidence: `qualification/baseline.md` **Addendum B**; `qualification/artifacts/blocked2-jobs-sweep.sh|.log`, `blocked2-jobs.tsv`, `blocked2-artifacts.tsv`, attempt-1 `blocked2-ci-sweep.sh|.log`. Historical pre-D matrix: `qualification/artifacts/R7-legacy-database-ports.json` and `R7-release-legacy-aggregation.json`. **Post-D local evidence:** `qualification/artifacts/R7-release-session2-post-d-aggregation.json`; `qualification/legacy-database-porting-triage.md`; `tests/release/expected-failure-contracts.mjs`; `scripts/ci/verify-expected-failure-contracts.mjs`; `tests/release/nightly-blocked-allowlist.mjs`; and `scripts/ci/verify-release-blocked-allowlist.mjs`. |
| **WP mapping** | Interim engagement control: `test-plan.md` §1.6 — BLOCKED(2) is **never** a qualification PASS. Complete intentional current-contract ports/reconciliation for the seven ordinary legacy scripts; assess any resulting product failure separately rather than masking it. `CORE-005` stays red-for-the-required-reason until a product reconciliation makes it legitimately pass and then moves it back through reviewed evidence. The scheduled allowlist is an explicit drift ledger, not a suppression. Canary class owner: **J6** (evidence canary, owning gate K/K2). Risk register: **R-13**; related R-06 (dormant assurance), R-12 (canaries). |
| **NV linkage** | NV-05 (`construction_projects_convergence.test.js`) was executed in Gate C but is **BLOCKED** on an obsolete partial-apply/current-migration contract mismatch; it remains OPEN pending its deliberate convergence-scenario port. |

**Disposition rule:** CORE-001 is a qualification finding about the *assurance system*, not a product defect; it does not block any gate verdict by itself, but every gate that consumes R13 evidence must record BLOCKED outcomes as BLOCKED rows (never PASS) per §1.6, and Phase 3 vetting re-checks that no gate silently consumed a BLOCKED result as green.

---

*Register created 2026-12-04 with exactly one finding (CORE-001). Subsequent Core findings append below with `date -u` timestamps.*

## K1-F01 — sandbox gitleaks limitation; main CI secret scan verified

| Field | Value |
| :-- | :-- |
| **ID** | K1-F01 |
| **Severity** | **P4 — tooling gap** (locked rubric: documentation/tooling). Not P3: no exposure is implied; the manual battery plus the round-3 canary proof (`K1-R3-canary-P2-P10.log`, 10/10 DETECTED) currently provides equivalent coverage of the committed patterns. |
| **Status** | **CLOSED — main CI verification.** The sandbox cannot install the CLI under its egress policy, but that is no longer a CI coverage gap. |
| **Finding** | The approved scanner gitleaks cannot be installed in this sandbox because release assets redirect outside its egress allow-list; npm/PyPI alternatives are not the approved scanner. That local limitation remains documented, but `main` carries the full-history CI workflow `.github/workflows/secret-scan.yml`, using the pinned gitleaks action and Gitleaks 8.30.1. |
| **Evidence pointer** | Read-only `origin/main` verification: `.github/workflows/secret-scan.yml` (`Secret scan (gitleaks)`). Latest main run: GitHub Actions **47517321006**, successful, for `e2ff7ff74a22e13051116552e3531127dac99030`. Earlier manual-battery evidence remains at `qualification/gate-k.md` §1/§3b(b) and `qualification/artifacts/K1-01-gitleaks-install.log`. |
| **WP mapping** | Closed as a CI-coverage finding. Retain the workflow and investigate only if its scheduled or main-branch runs fail. |

---

## K1-F02 — `.gitignore` omits `.env.development`, `.env.test`, `.env.staging`, `.env.backup`

| Field | Value |
| :-- | :-- |
| **ID** | K1-F02 |
| **Severity** | **P4 — hygiene gap** (locked rubric). Not P3: no live credential exists anywhere in history (K1-05 proves zero committed `.env*` paths beyond the two placeholder templates); this is a prevention gap, not an exposure. |
| **Status** | **CLOSED — main ignore-rule verification.** |
| **Finding** | The former gap is closed by `origin/main:.gitignore`: `.env` and `.env.*` ignore every ordinary environment-file variant, while `!**/.env.example` deliberately retains only example files. This covers `.env.development`, `.env.test`, `.env.staging`, `.env.backup`, local variants, and future dotted variants. |
| **Evidence pointer** | Read-only `origin/main` verification of `.gitignore` lines 28–32: `.env`, `.env.*`, and `!**/.env.example`; prior per-variant evidence remains `qualification/artifacts/K1-R3-check-ignore.log`. |
| **WP mapping** | Closed. Preserve the broad ignore rule and its explicit example-file exception. |

---

*Register created 2026-12-04 with exactly one finding (CORE-001). Subsequent Core findings append below with `date -u` timestamps. K1-F01/K1-F02 appended 2026-12-04 (Gate K round-3).*

---

# Round-5 registrations (2026-12-04T15:05:36Z) — principal's item-4 directive

*Directive: register R4-F1…R4-F6 in this core register with severities; register NV-10 as a finding; Core → NOT VERIFIED pending the principal's branch-isolation decision. Severities apply the locked rubric (patient safety > financial integrity > security/privacy > operational/other). All evidence pointers: `qualification/round-4-production-reconciliation.md` §3/§5/§6 and `qualification/round-5-review.md` §1–§3.*

## R4-F3 — Out-of-band production estate: tenant-isolation-broken PHI tables + 11 tables granting anon/authenticated DML including TRIGGER

| Field | Value |
| :-- | :-- |
| **ID** | R4-F3 (CORE register, round-5) |
| **Severity** | **P0 — patient safety / security-privacy** (locked rubric ranks patient safety first; financial integrity second). The two `inpatient_*` tables are readable AND writable by `anon` and `authenticated` under a policy containing `OR (auth.uid() IS NOT NULL)` — any signed-in user of any business can read/write every row; the TRIGGER grant also lets a non-owner attach malicious triggers to any of the 11 grant-carrying tables. Mitigating fact (round-5 §2b): current content is **demo-only** — 1 row each, both owned by "Demo Health" (`<HEALTHCARE_ORG_ID>`), created 2026-11-28T13:19:48.80507+00. The defect is a *design-level* exposure: real PHI surfaces immediately on first use. |
| **Status** | **MITIGATED** (2026-12-04, principal directive; not closed). OP-2 APPLIED to production via PR #390/#392 (migration `20270128000000_round5_partA_revoke_and_realtime.sql`, in `main` since `6b08b49`); read-only verification 2026-12-04T16:47Z: all 15 tables present, each relacl = `postgres` + `service_role` only — zero anon/authenticated/PUBLIC entries. **Policy UNCHANGED** per the standing principal decision ("R4-F3: no policy change") — the broken-tenant predicate on `inpatient_admissions`/`inpatient_daily_rounds` stays; the policy reshape remains an open decision. Tables **gated for drop**: `qualification/prepared-migrations/20270128000300_round5_drop_outofband_tables_prepared.sql` awaits backup + release window (DEF-12 restore drill). **Patient tables off realtime: CLOSED** — OP-3 applied; `supabase_realtime` now publishes exactly three stock tables: `medication_batches`, `products`, `stock_movements` (verified prod 16:47Z; staging shows the same three). Degradation documented in-file: healthcare stations fall back to refetch/poll (20 s) for the unpublished tables. Staging re-check 16:57Z: the 15 out-of-band tables are ABSENT from staging (smaller estate; nothing to remediate there). |
| **Finding** | 15 prod-only tables (round-4 §3.2): none repo-created, none referenced by `src/`; 11 carry `SELECT,INSERT,UPDATE,DELETE,REFERENCES,TRIGGER` grants to BOTH `anon` and `authenticated`; 4 carry none. `inpatient_admissions`/`inpatient_daily_rounds` additionally carry the broken-tenant RLS policy (HEALTH-001 family). Realtime publishes 4 patient tables to all subscribers (round-4 §4; prepared OP-4). |
| **Evidence pointer** | round-4 §3.2 census (table-by-table grants/RLS/replica-identity); `round-5-review.md` §2b (row counts, owning business, created date); `R4-production-reconciliation-live.log` Addendum J/K. |
| **WP mapping** | The residual drop is assigned to **Session R**, which may start only after the principal records the restore drill. Session R prepares the drop migration and validation only; the principal applies it. Policy reshape and estate fate remain separate principal decisions. Related: HEALTH-001/002/003 and R4-F5. |

## R4-F5 — No reviewer gate on Production: AI-authored changes merged and dispatched to production under a single shared admin account with no independent human authorisation

| Field | Value |
| :-- | :-- |
| **ID** | R4-F5 (CORE register, round-5) |
| **Severity** | **P1 — operational / assurance-integrity** (locked rubric: no direct patient/financial impact; ranks with the P1 tier as a control-plane defect that invalidates the human-oversight premise of the deploy model). |
| **Status** | **OPEN — owner: principal; decision required.** The principal owns repository/environment reviewer governance. |
| **Finding** | Round-5 §1 (verified): `gh` authenticates as **`gremu-ship-it`** (User type) via `GH_TOKEN`, repo permission **admin** — can merge PRs and dispatch workflows. All five PRs #385–#389 originate from Arena sandbox branches and carry AI co-author trailers (#385 ×46 `arena-agent`; #386 ×1; #387 ×2; #388 ×1; #389 ×1 `Arena ai <ai@arena.ai>` + ×1 `arena-agent`); all five were **merged by `gremu-ship-it`**; production dispatches (runs 47268587654, 47274559182, 47304338693) were triggered by `gremu-ship-it`. The `Production` environment has **no required reviewers**; the account is shared by human and agent sessions and GitHub cannot distinguish them (no org audit log — user account). This session performed **no** merges/dispatches; provenance of the three runs beyond the account is unprovable (stated, not speculated). |
| **Evidence pointer** | `round-5-review.md` §1 (auth status, permission probe, per-PR trailer census, run attribution); round-4 §5 (Deploy workflow posture, run table); `round-4-production-reconciliation.md` header addendum. |
| **WP mapping** | **Owner: principal.** Principal decision: branch protection + required reviewers on `main`; a GitHub Environment with required reviewers on `Production`; distinct identities (or documented human sign-off) for merge/dispatch; A.4's human-execution premise otherwise stays moot (baseline Addendum C.1). |

## R4-F1 — `find_user_by_email(text)` executable by `anon`, `authenticated`, and PUBLIC

| Field | Value |
| :-- | :-- |
| **ID** | R4-F1 (CORE register, round-5) |
| **Severity** | **P1 — security/privacy** (locked rubric). SECURITY DEFINER, no search_path pin, owner-level email→UUID lookup callable by any anonymous client via PostgREST — a user-enumeration oracle. Not P0: no demonstrated mass extraction; the prepared revocation carries a controlled rollback. |
| **Status** | **CLOSED** (2026-12-04, principal directive). OP-1 APPLIED to production via PR #390/#392 (migration `20270128000000_round5_partA_revoke_and_realtime.sql`, in `main` since `6b08b49`); read-only verification 2026-12-04T16:47Z: proacl = `postgres=X/postgres, service_role=X/postgres` — no PUBLIC/anon/authenticated entry, exactly the file's intended post-state ("postgres and service_role kept"). Rollback: the commented OP-1 GRANT restores the recorded pre-apply ACL byte-for-byte. Zero callers proved in round-5 §2a (no `src/` or Edge-Function reference, no `pg_proc.prosrc` match). Staging re-check 16:57Z: `find_user_by_email` is ABSENT from staging — the Finding's "present on staging too" statement is stale (the function no longer exists there); nothing to remediate. |
| **Finding** | Live ACL (2026-12-04): `{=X/postgres, postgres=X/postgres, anon=X/postgres, authenticated=X/postgres, service_role=X/postgres}` — PUBLIC included. Present on staging too (pre-existing on both clouds). |
| **Evidence pointer** | round-4 §3.3; `round-5-review.md` §2a + §3 (OP-1 guard/check/rollback); `R4-production-reconciliation-live.log` Addendum K (exact ACL). |
| **WP mapping** | Principal approval → apply OP-1; rollback documented in the prepared file. Related: R4-F2 (same unpinned-SD family). |

## R4-F2 — SECURITY DEFINER functions with unpinned `search_path`; `log_table_change` fires from 16 triggers and is DOUBLED on 4 tables (~8,442 duplicate audit rows)

| Field | Value |
| :-- | :-- |
| **ID** | R4-F2 (CORE register, round-5) |
| **Severity** | **P2 — operational / assurance-integrity** (locked rubric). Search-path hijack surface on 11 SD functions; the doubled `log_table_change` triggers inflate audit volume ~2× on 4 tables and add 8,442 duplicate rows to `audit_log`. Not higher: the body's `audit_log` reference resolves identically under the old default path (no schema named `postgres` for the definer) — no demonstrated integrity break today. |
| **Status** | **CLOSED** (2026-12-04, principal directive) — for the headline function. The `log_table_change` search_path pin APPLIED to production via PR #391/#392 (migration `20270128000100_round5_partB_log_table_change_search_path.sql`); read-only verification 16:47Z: proconfig = `search_path=public, pg_catalog`, body untouched (ALTER FUNCTION only; `prosrc` byte-identity proven by harness scenario S1). Rollback = `RESET`, documented in-file. **Residuals tracked under their own gates — not reopened:** (1) doubled triggers (4 tables, ~8,442 duplicate rows) stay until the DEF-12 restore drill; prepared `qualification/prepared-migrations/20270128000400_round6_dedup_audit_triggers_prepared.sql`; recorded difference in `round-6-review.md` §8.1. (2) The further ~10 prod-only SD functions remain unpinned until the corpus adoption `supabase/migrations/20270128000200_round5_adopt_prod_protective_triggers.sql` is applied to production (arena branch; PRs opened separately — see §8.9 closure record). Staging re-check 16:57Z: `log_table_change` ABSENT from staging (0 triggers) — the doubling is a production-estate property only. |
| **Finding** | `log_table_change()`: SECURITY DEFINER, `proconfig` NULL, 16 attached triggers (`audit_*`/`trg_audit_*` across 13 tables), doubled on expenses/invoices/journal_entries/payroll_runs. Round-5 §2e duplicate census (key `business_id,resource_type,resource_id,event_type,occurred_at`): expenses 2,244 excess rows · invoices 1,575 (8 groups n≥3 — same-transaction caveat) · journal_entries 4,602 · payroll_runs 21 · **total 8,442**. 10 further prod-only SD functions unpinned (round-4 §3.3). |
| **Evidence pointer** | `round-4-production-reconciliation.md` §3.3; `round-5-review.md` §2d/§2e; prepared OP-3 (exact function text + guard + check + rollback). |
| **WP mapping** | The headline pin is closed. The residual duplicate-trigger cleanup and remaining `search_path` pinning are assigned to **Session R**, which may start only after the principal records the restore drill. Session R prepares and validates migrations only; the principal applies them. Related: R4-F3 and R4-F5. |

## R4-F4 — Stale 8-argument `create_project`/`update_project`/`find_or_create_project` overloads callable by `authenticated` (live DB content ≠ repo content)

| Field | Value |
| :-- | :-- |
| **ID** | R4-F4 (CORE register, round-5) |
| **Severity** | **P3 — financial-integrity adjacent / operational** (locked rubric). The 9-arg overloads are the current API (`ProjectRepository` 9/9 call sites, live); the 8-arg overloads are callable by `authenticated` and bypass nothing today, but they are a latent API-divergence hazard and — more importantly — **proof that applied DB content diverges from repo content** (a governance finding in its own right). |
| **Status** | **OPEN — Session R, not before the principal records the restore drill.** Prepared migrations only; the principal applies them. |
| **Finding** | Live prod ACLs (2026-12-04, both overloads shown): 8-arg `create_project`/`update_project`/`find_or_create_project` and 9-arg `create_project`/`update_project` all executable by `postgres, service_role, authenticated`. Repo's current definitions are the 9-arg forms; the 8-arg forms exist only out-of-band (round-4 §3.3). |
| **Evidence pointer** | round-4 §3.3 (stale-overload row); `round-5-review.md` §2a (ACL re-read); `R4-production-reconciliation-live.log` Addendum K. |
| **WP mapping** | Session **R** only after the principal records the restore drill: prepare the stale-overload disposition/migration and its validation. Prepared migrations only; the principal applies them. |

## R4-F6 — WITHDRAWN (registered 2026-12-04, withdrawn same day on round-5 §2c evidence) — retained here for the record

| Field | Value |
| :-- | :-- |
| **ID** | R4-F6 (withdrawn) |
| **Severity** | ~~P3~~ — withdrawn: no defect. |
| **Status** | **WITHDRAWN — observation retained**: `invoices.amount_due` shape diverges between clouds (prod GENERATED ALWAYS STORED `(total_amount - amount_paid)`; staging plain column + `trg_invoices_sync_amount_due`), and this is **documented by design** — `20260817000000_phase10_amount_due_trigger.sql` is two-branched and deliberately installs no trigger on GENERATED schemas ("column self-maintains; no trigger installed"; a leftover trigger "would break every invoice write"). Both clouds applied the same file (identical 239-row ledgers) and took different branches from their pre-existing column shapes. Live prod integrity: **0 of 742 rows disagree** with the rule (0 businesses); PostgreSQL rejects direct writes to the generated column, and no prod function writes `amount_due` (7 references are readers/guards). |
| **Finding / Evidence pointer** | `round-5-review.md` §2c (branch proof, mismatch census, maintainer inventory); migration file lines 12–13, 48; Addendum O of `R4-production-reconciliation-live.log` (correction appended). |
| **WP mapping** | None. Lesson recorded: a shape-difference finding must be checked against the migration's own branch logic before registration — round-4 registered it from the trigger-absence observation alone. |

## CORE-002 — Cross-branch isolation family unproven (NV-10) — registered as a finding per round-5 item 4

| Field | Value |
| :-- | :-- |
| **ID** | CORE-002 (NV-10 linkage) |
| **Severity** | **P2 — assurance-integrity** (locked rubric; operational/assurance). NOT VERIFIED ≠ defect proven: no failure evidence exists; the defect class (cross-branch read/write/visibility) is simply **unproven** for the 8 POS-family surfaces, and the repo's own `BRANCH_AUDIT` test strings are the standing admission. |
| **Status** | **OPEN — principal decision prerequisite; Session 8 follows that decision.** The five current contract tests remain; this row does not authorise a false isolation claim or a policy change. |
| **Finding** | 8 cross-branch isolation stubs (POS family: read, create, modify, reports, inventory, customers, financial, cross-branch-admin) remain NOT VERIFIED; they were never inside the proven Core scope (round-4 §6). Waiver-ledger row NV-10 records the same stubs; this register entry gives them a defect-register identity so the Core verdict can key off it. A later **contract** probe is deliberately narrower: it verifies the current DEC-03/enforcing/non-enforcing rules, not a false app-wide isolation promise. |
| **Evidence pointer** | `qualification/waiver-ledger.md` NV-10 row; `qualification/round-4-production-reconciliation.md` §6; `gate-a-reclassification.md` §11.5 (BRANCH_AUDIT enumeration); **current local contract evidence:** `tests/release/core-branch-contract.test.ts`, **5/5 PASS** (`CORE.BRANCH.DEC03.MATRIX`, sales-invoice scope, inventory/location boundary, POS shift-vs-terminal distinction, journal command-only denial), sanitized `qualification/artifacts/R7-core-branch-contract.json`. Crucially, that probe confirms an A1 cashier cannot read an A2 shift but *can* read the A2 terminal register under its member-read policy; it records the mixed contract rather than relabeling it as isolation. |
| **WP mapping** | **Owner: principal for the contract decision.** In Session **8**, after that decision, record the branch contract, correct only screen text that promises a restriction the database does not enforce, and retain the five contract tests. R04/R08 policy reshape stays separately scoped; the current contract probe is regression evidence only and does not itself close NV-10/CORE-002. |

---

**Core verdict (round-5):** **NOT VERIFIED** — Core was GREEN (local scope) through round 4; per the principal's item-4 directive the verdict is now NOT VERIFIED pending the branch-isolation decision (CORE-002), with R4-F3 (P0) open in parallel. Recovery path: CORE-002 disposition + R4-F3/R4-F5 decisions (R4-F1/R4-F2 mitigations prepared). All prior GREEN statements in this file's history and in `gate-a-reclassification.md` are relabeled **"repo-built database only; production not equivalent"** per item 5.

---

# Stage-1 item-2 change-1 registrations (2026-12-04T16:20:12Z) — principal directive: R04 reclassified decision-pending; suspected body drift investigated

*Directive (2026-12-04): "R04: reclassify as 'decision pending', one row in the core register. Report: every UI and service call site of the assign-cost-centre command, whether the screen offers it on posted entries, and which function is the command versus the trigger. Show the repo-versus-production body difference in plain language and add one register row for that drift. No re-pin until I decide." Full report: `round-6-review.md` §8.5; posted-journal mutation-path enumeration: §8.6.*

## CORE-003 — Cost-centre assignment on posted journal entries: draft-only UI and parity test — CLOSED (repository remediation)

| Field | Value |
| :-- | :-- |
| **ID** | CORE-003 (Core register, Stage-1 item-2 change 1) |
| **Severity** | **P3 — operational / assurance-integrity** (locked rubric). The pre-remediation defect safely failed at the database layer, but the UI offered an operation production always refused and the release suite asserted the opposite behavior. |
| **Status** | **CLOSED — repository remediation verified locally; production deployment is not implied.** Session 2 status-gates the assignment affordance, gives a posted unallocated journal reverse/repost guidance, and re-pins R04 to draft assignment plus production-parity posted refusal. |
| **Finding** | The command `public.assign_financial_journal_cost_centre` (SECURITY DEFINER RPC; effective repo definition `20261225000002_fix_journal_source_id_uuid_cast.sql` — **byte-identical to production**, both len 2791 md5 `7714024d11bfe9d8b31eeff613b43853`) updates branch/department on the entry, every line, and the linked source document. It deliberately carries no status guard: production parity comes from `trg_journal_balance` → `check_journal_balance()` (BEFORE UPDATE on `journal_entries`; a posted entry update other than reversal raises `P0001`) and `trg_prevent_posted_line_edit` (BEFORE DELETE OR UPDATE on lines). Both triggers were adopted into the repo by `20270128000200`. **Session 2 correction:** `JournalEntryDetailModal` permits Assign only for an unallocated non-posted entry; for an unallocated posted entry it hides Assign and states “Reverse and repost required.” R04 now proves draft → assign → post, then expects the trigger's `P0001` refusal and unchanged entry/line allocation. No production function/trigger change, historical correction, or cloud mutation was made. |
| **Evidence pointer** | Historical analysis: `round-6-review.md` §8.3/§8.5; production `pg_proc` md5 (read-only, 2026-12-04); `supabase/migrations/20261015000000_posted_journal_posting_key_inline.sql`. Session-2 code/tests: `src/components/dashboard/JournalEntryDetailModal.tsx`; `src/components/dashboard/__tests__/JournalEntryDetailModal.test.tsx`; `src/dal/repositories/JournalRepository.ts`; `tests/release/r04-roles.test.ts` (`R04.FINANCIAL.ASSIGN-COST-CENTRE-COMMAND`); `20261225000002` and `20270128000200`. Real PostgreSQL 17 full replay: R04 **19/19 PASS** in default and **19/19 PASS** in `LEDGR_R13_LIVE_UUID_SHAPE=1`; sanitized artifacts `qualification/artifacts/R7-core003-r04-default.json` and `qualification/artifacts/R7-core003-r04-live-uuid.json`. Focused UI test: **4/4 PASS**. |
| **WP mapping** | Closed for the settled Session-2 option (a). Keep reverse/repost as the posted-journal correction path; any proposal to weaken immutability or create a dimension-only carve-out requires a new separately approved finding/scope. Related: CORE-004 (refuted) and R4-F2 (trigger estate). |

## CORE-004 — Suspected `assign_financial_journal_cost_centre` body drift (repo vs production) — REFUTED, closed as no-op observation

| Field | Value |
| :-- | :-- |
| **ID** | CORE-004 (Core register, Stage-1 item-2 change 1) |
| **Severity** | **P4 — record-correction** (locked rubric: no defect exists; this row prevents a future "fix" against a non-existent drift). |
| **Status** | **CLOSED — refuted 2026-12-04** (registered per the principal's directive to "add one register row for that drift"; the investigation shows there is no effective drift to register, so the row records the question and its refutation). |
| **Finding** | The earlier observation (item-2 session, carried into `round-6-review.md` §8.3) compared the **production** body against the **intermediate** migration `20261225000001_post_financial_journal_rpc.sql` (raw `v_entry.source_id ~ '^[0-9a-fA-F-]{36}$'`, len 2603, md5 `3fb0aac87d12f05b8465940d1cdcc38f`) and flagged a divergence from prod's `::text` comparison. The **effective** repo definition is `20261225000002_fix_journal_source_id_uuid_cast.sql`, which supersedes it with exactly the production form: extracted body len **2791**, md5 **`7714024d11bfe9d8b31eeff613b43853`** — identical to the production `prosrc` (read-only `pg_proc` query, 2026-12-04). Empirical confirmation on a repo-built database: assigning to an entry whose `source_id` is a uuid **succeeds** (temporary diagnostic spec, deleted after the run). The raw-regex variant therefore never exists in any built database (migrations replay in version order); §8.3 of `round-6-review.md` is corrected in the same change. The R04 FAIL is caused solely by the adopted `trg_journal_balance` trigger — see CORE-003. |
| **Evidence pointer** | `supabase/migrations/20261225000001_post_financial_journal_rpc.sql:439-517` (superseded definition); `supabase/migrations/20261225000002_fix_journal_source_id_uuid_cast.sql:512-518` (effective, production-identical); prod md5/len query result (this session, read-only); `round-6-review.md` §8.5 (plain-language body comparison) + §8.3 (corrected classification). |
| **WP mapping** | None — closed. Lesson recorded with R4-F6's: verify a suspected drift against the LAST definition in the migration chain, not an intermediate file. |

---

# Stage-1 item-2 closure record (2026-12-04T16:56:34Z) — Part A/B applied to production

*Principal directive 2026-12-04: "R4-F1 and R4-F2 closed; R4-F3 mitigated (grants revoked, policy
unchanged, tables gated for drop); patient tables off realtime closed. Note that realtime now covers
the three stock tables only."*

| Item | Disposition | Evidence |
|---|---|---|
| R4-F1 `find_user_by_email` | **CLOSED** | prod proacl = `postgres,service_role` only (16:47Z read-only); function absent from staging |
| R4-F2 search_path pin | **CLOSED** (headline function) | prod proconfig = `search_path=public, pg_catalog` (16:47Z); body byte-identity (harness S1); residuals: dedup gated (DEF-12), further SD pins via adoption `…000200` (not yet applied to prod) |
| R4-F3 out-of-band estate | **MITIGATED** (not closed) | OP-2 applied: 15/15 tables with zero anon/authenticated/PUBLIC entries (16:47Z); policy unchanged by standing decision; drop gated on backup + DEF-12 (`…000300` prepared) |
| Patient tables off realtime | **CLOSED** | OP-3 applied: publication = `medication_batches, products, stock_movements` — the three stock tables only (prod 16:47Z; staging same) |

Release chain: PR #390 (Part A → main, `2e9999e`), #391 (Part B → stacked base, `46542d2`),
#392 (base → main, `6b08b49`); all merged by the principal; `prod-part*` branches deleted.
Production migration history ends `20270128000000`, `20270128000100` (read-only
`list_migrations`, 16:46Z). Full release record: `round-6-review.md` §8.8; post-apply
audit-window check: `round-6-review.md` §8.9.

---

# R7 current-contract registration (2026-12-04) — legacy workflow audit verification

## CORE-005 — Current audit writers and the authoritative verifier use incompatible chain contracts

| Field | Value |
| :-- | :-- |
| **ID** | CORE-005 |
| **Severity** | **P1 — financial-integrity / assurance**. Financial and operational records are written to an append-only audit log, but the exposed authoritative verifier rejects fresh trigger-written financial records. No unauthorized write or production impact is asserted here; the severity reflects the inability to establish integrity of the affected current audit evidence. |
| **Status** | **REMEDIATED IN REPO (pending cloud migration deploy).** Production read-only investigation reproduced an authorised verifier failure before any result rows (`42883`: the verifier passes UUID `audit_log.resource_id` to the text-only `audit_chain_hash` signature) and measured `31,988` prod rows (`31,713` DML + `138` legacy non-DML matching Scheme 2; `136` matching Scheme 1; `1` `invoice.voided` row affected by `20270215000000` payload parity). Repository remediation in `20270302000000_align_audit_chain_core_005.sql` (design note `docs/architecture/CORE-005-audit-chain-alignment.md`) unifies `log_table_change`, `_ledgr_create_business_with_owner_core`, `void_invoice`, and serialized writers onto canonical business-wide `audit_chain_hash`, casts `resource_id::text` in `verify_audit_chain`, records a cutover watermark in `ledgr_private.audit_chain_cutovers` without mutating historical rows, and reclassifies `workflow_accounting.test.js` into `tests/release/legacy-database-ports.test.ts` (`LEGACY.PORT.WORKFLOW-ACCOUNTING`). Production remains un-migrated until the PR merges and deploys. |
| **Finding** | `workflow_accounting.test.js` was ported to current command-only journal posting and trigger-derived stock behavior. Those legs pass, but `public.verify_audit_chain(business_id)` marked **354 of 356** fresh synthetic audit rows invalid, including `journal_entries` (6), `journal_lines` (13), and `invoices` (2). The current adopted `public.log_table_change()` takes its predecessor from the same `business_id` **and `resource_type`** and hashes `GENESIS/previous-hash + resource id + operation + new-values + timestamp`. In contrast, `public.verify_audit_chain()` walks a **business-wide** predecessor chain and recomputes `public.audit_chain_hash()` over a different canonical field set. The verifier therefore cannot validate the trigger writer's records even on a new owned database. This is not fixed by narrowing the workflow assertion, ignoring invalid records, or introducing a private test-only verifier. |
| **Evidence pointer** | Direct local controlled run of `tests/database/workflow_accounting.test.js`: 245 migrations replayed; **15 pass / 1 fail**. Post-D it is owned by `tests/release/expected-failure-contracts.mjs` and `scripts/ci/verify-expected-failure-contracts.mjs`, which require exit 1 plus the precise `verify_audit_chain marked … rows invalid` reason; it is deliberately absent from release BLOCKED accounting. Post-D summary: `qualification/artifacts/R7-release-session2-post-d-aggregation.json`; detailed matrix: `qualification/legacy-database-porting-triage.md`. Writer: `supabase/migrations/20270128000200_round5_adopt_prod_protective_triggers.sql` (`log_table_change`). Verifier/canonical hash: `supabase/migrations/20261220000000_audit_triggers_and_verifier_fix.sql` and `20260815000000_phase8b_reconstruct_rpcs.sql`. |
| **WP mapping** | Product/security decision and batched remediation after qualification: adopt one auditable contract. Either make trigger writers use the business-wide canonical `audit_chain_hash` contract, or deliberately redefine/version the verifier to validate the adopted per-resource writer contract and preserve/explicitly migrate historical audit semantics. Re-run current writer + verifier coverage, including financial trigger rows, before closing. Do **not** delete/rewire historical audit rows, weaken append-only controls, or turn this FAIL into PASS without that reconciliation. Production read-only evidence now confirms verifier unavailability; no cloud operation is requested by this finding. |

**Relationship:** CORE-005 is distinct from CORE-001's release-signaling finding and R4-F2's search-path/duplicate-trigger record. It is the current local writer/verifier incompatibility exposed during the legacy workflow port. The production read-only result is additionally a deterministic runtime failure, not a cast-only defect: the current writer's per-resource hash/predecessor contract also differs from the verifier's business-wide canonical contract. CORE-001 remains OPEN; CORE-005 is a product-defect FAIL, not a BLOCKED outcome.

**Note (2026-12-14, while building 20270227000000):** a separate PASS-1 draft recorded the verifier as a new `CORE-012`. It is not a new finding — both halves are already in CORE-005 above: (1) the `42883` type mismatch, and (2) the two incompatible schemes (`log_table_change` vs `audit_chain_hash`). Two details measured read-only on production `hsuhuvuxfuufrlejsatw` and recorded here so they are not lost:
- `verify_audit_chain` `md5 80cd1193d0996739c93a7c3b40be7674` / 1307 bytes, containing no `resource_id::text`; it passes the uuid column straight into `audit_chain_hash`'s text parameter. **Every other writer casts correctly** — `log_manual_audit_event`, `create_business_with_owner`, the employee trigger, the void/reverse commands, the operating-model setter and `_ledgr_pos_audit_entry` all pass `…::text` — so the verifier is the sole exception.
- Replayed locally in the production shape for one business: **1 `business_created` row verifies, 168 `INSERT` and 160 `UPDATE` rows (all `log_table_change`) do not.** The divergence is the writer contract, as stated here.
- The new `pos_sale` rows written by 20270227000000 use the **business-wide `audit_chain_hash` scheme** (scheme 1): `prev_hash` = the business's latest entry regardless of `resource_type`, `event_type = 'pos_sale'`. That is the scheme the verifier checks, so they are not the cause of (2) and remain interleaved with unverifiable `log_table_change` rows in any real business.
- `tests/database/pos_sale_audit_inside_command.test.js` cannot call `verify_audit_chain` for this reason; it recomputes the entry's own hash and predecessor link directly and says so in the file.
- **Serialisation (2026-12-14, measured from the deployed bodies):** `_ledgr_audit_append` takes **no lock** — it runs `SELECT entry_hash … ORDER BY id DESC LIMIT 1` and then `INSERT`, with no `FOR UPDATE`, no advisory or table lock, and `audit_log` has no constraint on `(business_id, prev_hash)` (its only constraint is `audit_log_pkey` on `id`; its only non-query trigger is `trg_audit_log_immutable` on DELETE/UPDATE). Two different commands committed at the same moment on one business can therefore both read the same `prev_hash` and both insert, **forking the business's chain** (two rows with the same `prev_hash`). The four-concurrent-sales test passes because `post_pos_sale` calls `_ledgr_reserve_pos_document_number`, which `UPDATE`s `businesses` and holds that row lock until commit — so concurrent **sales** in one business are serialised by the document-number reservation, not by the audit writer, and nothing serialises a sale against another audit writer (`log_manual_audit_event`, or any trigger writer). **No fix now** — recorded here for the writer/verifier contract decision this finding already calls for: a serialisation point per business is needed before a single-predecessor chain can be relied on under concurrency.

---

## CORE-006 — Invoice headers can lack issuance evidence; negative trade debtors are driven by reversed sale journals, not builder drafts

| Field | Value |
| :-- | :-- |
| **ID** | CORE-006 |
| **Severity** | **P0 — financial integrity.** The principal has confirmed real-customer production impact. Invoice headers and their AR/revenue evidence can diverge, so customer-document and general-ledger states cannot be treated as interchangeable. |
| **Status** | **OPEN — confirmed real-customer production impact; Core NOT VERIFIED.** No corrections, postings, status changes, reversals, voids, or backfills are authorised for affected customers. Remediation must be server-side and prospective; any historical remediation requires a separate authorised reconciliation decision. |
| **Finding** | The production read-only scan found paid headers with no issuance-side AR/revenue journal evidence. It also corrected the negative-trade-debtors explanation: **draft builder entries are not ledger postings and do not drive the signed ledger bridge.** The negative balance is driven by invoice sale journals that were marked `reversed` while related receipt-side entries remained posted (with the mirror-image receipt-reversed/sale-remains condition also present). Under the accounting bridge, both `posted` and `reversed` journal entries are included so a complete original/reversal pair nets to zero; a one-sided reversal leaves the surviving side. Missing issuance evidence remains a distinct header/ledger integrity condition, not the explanation for that negative balance. This is distinct from CONSTR-001, for which real-business construction exposure was not evidenced. |
| **Evidence pointer** | Read-only production invoice/AR lifecycle and journal-status scans; report-rule classification recorded in the private principal worksheet. The current payment command locks the invoice, validates amount/status, posts a keyed settlement atomically, and can populate an otherwise-null `invoices.journal_entry_id` with that settlement entry; that field is therefore not reliable issuance evidence. Customer identities, document identifiers, dates, counts, and financial values were reported directly to the principal and deliberately are not repeated in this repository register. |
| **WP mapping** | Establish deterministic issuance evidence by posting key/source rather than `invoices.journal_entry_id`; preserve idempotency and period-lock atomicity; and test general invoice, construction, quick-sale/POS, healthcare, offline replay, partial payment, reversal, void, and period-lock paths. A narrow payment guard based only on a null `journal_entry_id` is unsafe: it can block valid draft-payment paths and misclassify a settlement pointer as issuance. Historical records remain read-only unless separately authorised. |

---

## CORE-007 — Production/repository audit-log `resource_id` type drift

| Field | Value |
| :-- | :-- |
| **ID** | CORE-007 |
| **Severity** | **P2 — operational / assurance integrity.** The schema drift directly causes the deployed verifier's unresolved function call and makes generated client types inaccurate for this column. |
| **Status** | **OPEN — documentation of production-versus-repository drift; no schema change made.** |
| **Finding** | Production `public.audit_log.resource_id` is nullable `uuid`; the repository base schema and generated client type declare nullable `text`. The verified default-level difference is `occurred_at`: production supplies `now()` while the repository base declaration has no default. The repository's later IP-address-nullability migration aligns that attribute, so it is not an outstanding difference. |
| **Evidence pointer** | Session A2 production `information_schema.columns` comparison against the repository's `20250101000000_base_schema.sql` and later migrations, 2026-12-04. Production verifier failure occurs where its text-only hash helper receives the UUID column without an explicit cast. |
| **WP mapping** | Do not apply a cast-only verifier repair. In the mandated versioned cut-over design, record which verifier/hash contract applies to each resource/time range, retain all historical audit rows unchanged, and align the schema/type contract with an explicit compatibility plan and regression coverage. |

---

# R7 invoice/reversal read-only production registrations (2026-12-04)

*Scope of this record: observed production state and repository/live-function definition review only. No customer identifiers, document identifiers, balances, account values, actor names, production DML, RPC mutation, backfill, posting, void, reversal, or configuration change is recorded here.*

## CORE-008 — Invoice-linked reversals and generic void handling can leave one-sided accounting, header/ledger divergence, and a misleading bank-reconciliation book balance

| Field | Value |
| :-- | :-- |
| **ID** | CORE-008 |
| **Severity** | **P0 — financial integrity.** The principal has confirmed real-customer production impact. A customer-facing reconciliation surface can retain the posted reversal side while excluding the original marked `reversed`, and observed invoice histories include one-sided reversal/void outcomes. |
| **Status** | **OPEN — Core NOT VERIFIED.** Production investigation was read-only. No historical correction is authorised. |
| **Finding** | `reverse_journal_entry` atomically creates and posts a mirror entry and marks one original journal `reversed`, but it is not an invoice-void command. The generic client path invokes that RPC and then performs payment back-out, header status mutation, source voiding, stock work, and audit work in later calls; some of those steps are separately error-handled or best-effort. It is therefore not one server transaction for an invoice lifecycle. The canonical POS-only `void_pos_sale_command` is a different, server-side atomic correction command and does not provide a general-invoice void path. Independently, `get_bank_gl_book_balance` and `get_bank_reconciliation_gl_lines` filter `je.status = 'posted'`: they exclude an original after it becomes `reversed` but retain the posted mirror. This is not a literal double count; it is a unilateral reversal effect in bank-reconciliation figures. |
| **Evidence pointer** | Read-only production `pg_get_functiondef` for `reverse_journal_entry`, `void_pos_sale_command`, `get_bank_gl_book_balance`, and `get_bank_reconciliation_gl_lines`; repository: `src/dal/repositories/JournalRepository.ts`, `src/services/posService.ts`, and `supabase/migrations/20261110000001_p4b2_bank_reconciliation_matching.sql`. The private worksheet records the observed header/ledger patterns without reproducing customer data here. |
| **WP mapping** | First mergeable PR: **only** a server-side live-path reversal guard that refuses an invoice-linked journal reversal before it can write a one-sided pair, with zero-write/authorisation/period-lock regression coverage. Subsequent separately reviewed PRs: an atomic generic invoice-void command; consistent bank-reconciliation treatment; and a header-vs-ledger integrity check. Do not make client-side orchestration, report-only filtering, or a historical-data repair the substitute for the guard. |

---

## CORE-009 — Historical overpayment remains visible; the current payment command refuses it, but prior/direct paths were not equivalent

| Field | Value |
| :-- | :-- |
| **ID** | CORE-009 |
| **Severity** | **P1 — financial integrity.** A paid invoice can retain a negative amount due when legacy payment rows exceed its invoice total. |
| **Status** | **OPEN — historical reconciliation decision required; no production mutation authorised.** |
| **Finding** | The read-only production evidence shows an historical four-payment sequence that exceeds its invoice total. Its payment rows lack the current command's client key and settlement-journal link and predate that command's introduction. The current `record_invoice_payment(jsonb, uuid)` locks the invoice and rejects a positive amount greater than the outstanding balance plus the documented tolerance, before inserting a payment or posting settlement. Therefore the present command is not evidence that the historic overpayment was accepted by it; the historical/direct-write path must remain separately reconciled. |
| **Evidence pointer** | Read-only production payment-row/timestamp/linkage scan; repository/live definition `supabase/migrations/20261011000002_ic_atomic_payment_commands.sql` and `src/dal/repositories/InvoiceRepository.ts`. Customer identifiers and values are intentionally omitted. |
| **WP mapping** | Preserve the locked overpayment refusal across all payment entry points; add concurrent/no-write rejection coverage and a reconciliation report for pre-command rows. Do not silently clamp, delete, rewrite, or reclassify historical payments without an authorised accounting decision. |

---

## R7 read-only investigation addendum — reversal status semantics, bank sweep, stock/GL causes, past-period comparison, and AR ageing (2026-12-04)

*The queries for this addendum were read-only production catalog/aggregation queries. It contains no customer names, invoice numbers, customer balances, document identifiers, or actor identities. No production mutation was performed.*

| Register row | Surface / scope | Classification | Read-only result | Evidence / follow-up |
| :-- | :-- | :-- | :-- | :-- |
| R7-STATUS-001 | `get_trial_balance`, `v_trial_balance`, statement-of-financial-position, inventory-ledger, and inventory-variance paths | **Mixed; see row detail** | Trial-balance and statement-of-financial-position paths explicitly aggregate `posted` + `reversed`, so complete original/mirror pairs net while a one-sided reversal remains economically visible. The inventory ledger path does likewise. `v_inventory_ledger_variance` **appears** to restrict a `LEFT JOIN journal_entries` to those statuses, but its unconditional `journal_lines` join still sums lines from journal entries outside that status condition; it is therefore not an effective two-status filter. | `pg_get_functiondef` / live view-definition review and repository `FinancialStatementRepository` / `inventoryJournalService` scan. Current investigated 114x activity happened to have no other-status effect; that data-state observation does not repair the view defect. |
| R7-STATUS-002 | `get_profit_loss_trial_balance`, P&L, Branch Performance, budget actuals | **Reversal pairs removed** | P&L subtracts both an original marked `reversed` and its posted `reversal_of` mirror after taking the trial balance. Branch Performance and budget actuals use equivalent original/mirror exclusions. | Function/source review; past-month quantified comparison below. |
| R7-STATUS-003 | Bank book balance, reconciliation GL lines, unreconciled GL lines, WHT schedule, fixed-asset capitalisation lookup, AI duplicate-journal input | **Posted-only** | Each named surface filters journal entries to `posted`; a generic reversal therefore excludes the original. A posted mirror can remain when it touches that surface, subject to the individual surface's linkage logic. The per-surface rows below are the required register; this aggregate is only a summary. | Live `pg_get_functiondef` plus source review. |
| R7-STATUS-004 | `v_cash_flow`, financial-statement cash flow, `v_ai_cash_movements`, AI negative-cash component, `PeriodRepository.getSummary`, FX revaluation inputs | **Both sides counted** | The relevant view/repository definitions include `posted` and `reversed`; `v_cash_flow` additionally carries reversal linkage for classification. `v_ai_anomalies` is mixed: its large-transaction component is posted-only while its negative-cash component includes both statuses. | Live view definitions and repository scan. |
| R7-BANK-001 | All-business mapped-bank-account sweep | **No observed reversed-bank impact** | A read-only aggregate across every `bank_accounts` mapping found no reversed bank-account journal entries or lines, no legacy-reconciled/matched reversed bank lines, and no completed mapped-bank statement whose posted-only book balance differed from its posted-plus-reversed comparison. The current database has one active mapped bank account and no completed mapped-bank statements; the zero-effect result is therefore an observation, not a paired-treatment policy decision. | Read-only all-business aggregate; later bank-reconciliation PR still needs an approved paired-treatment rule and regression test. |
| R7-STOCK-001 | Two observed stock/GL variances | **Causal decomposition** | One variance is fully explained, to currency precision, by a reversed supplier-bill expense journal whose purchase stock movement remained after the inventory GL journal was reversed. In the other business, the reversed supplier-bill purchase movements and their reversed inventory GL net to a negligible rounding difference, so they do **not** explain that business's remaining variance; the residual needs a separate reconciliation and has not been repaired. Exact financial values and entry identifiers were reported directly to the principal only. | Read-only source/movement/journal aggregates; no customer or document identifiers recorded. This establishes the same supplier-bill half-reversal failure mode and supports including supplier bills in the guard. |
| R7-PL-001 | Past-month P&L versus trial balance | **Different intentional pair treatment, quantified privately** | The reviewed past-month comparison showed a non-zero income-side difference caused by reversal-pair treatment; expense-side difference was zero. The pair-removed P&L excludes both sides while trial balance includes both. Exact financial values and entry identifiers were reported directly to the principal only. | Read-only aggregate and pair scan; no customer or document data recorded. |
| R7-AR-001 | `v_ar_ageing` void-invoice test | **No observed void invoice retaining amount due** | The join of the ageing view to invoices returned zero void-invoice rows and zero non-zero void amounts due. The view itself restricts invoice status to `sent`, `partially_paid`, and `overdue`, so void invoices are structurally excluded. | Read-only join and live view definition. |
| R7-ACTOR-001 | Reversal actor business membership | **Yes** | The investigated reversal actor actively belongs to another business. | Answer intentionally limited to the requested yes/no; identity remains private. |

### Per posted-only surface register

| Register row | Posted-only surface | Pair consequence | Evidence / owner follow-up |
| :-- | :-- | :-- | :-- |
| R7-POSTED-001 | `get_bank_gl_book_balance(uuid,uuid,date)` | Drops the reversed original; a posted mirror remains only if it is linked to the bank account. | Live function definition; later bank-reconciliation PR. |
| R7-POSTED-002 | `get_bank_reconciliation_gl_lines(uuid,uuid,date,date)` | The candidate list drops the reversed original; posted-mirror treatment depends on its candidate linkage. | Live function definition; later bank-reconciliation PR. |
| R7-POSTED-003 | `get_unreconciled_gl_lines(uuid,uuid,date,date)` | The unreconciled list drops the reversed original; posted-mirror treatment depends on its line linkage. | Live function definition; later bank-reconciliation PR. |
| R7-POSTED-004 | WHT Schedule (`WhtSchedulePage`) | Includes posted tax lines only, so a posted mirror can remain without the original. | Source query joins `journal_entries` with `status = 'posted'`. |
| R7-POSTED-005 | Fixed-asset capitalisation lookup (`findCapitalisedAssetIds`) | The lookup omits a reversed acquisition journal; treatment of a separately posted mirror needs fixed-asset workflow review. | `FixedAssetsJournalService.ts`; review separately with fixed-asset workflow owner. |
| R7-POSTED-006 | AI duplicate-journal input (`aiRepository`) | Duplicate detection sees only posted entries. | `aiRepository.ts`; AI display is not an accounting correction control. |
| R7-POSTED-007 | `v_ai_anomalies` large-transaction component | Its large-transaction branch is posted-only; the separate negative-cash branch includes both statuses, so the view is mixed rather than uniformly posted-only. | Live view definition; AI surface owner. |

### Surfaces with no journal-status predicate

VAT return/tax-return/remittance and aged-payables/upcoming-payables surfaces filter their own tax, invoice, or expense document statuses rather than `journal_entries.status`; they are not classified as posted-only/both-sides/pair-removed journal surfaces. `v_ar_ageing` is likewise invoice-status based and structurally excludes void invoices. Report exports inherit the source report's query semantics; no separate export-only journal-status filter was found.

### Current Core disposition (R7 invoice/reversal update)

**Core remains NOT VERIFIED.** CORE-006 and CORE-008 are open P0 financial-integrity findings with confirmed real-customer impact; CORE-009 and the existing CORE-001/002/005/007 records remain independently open. The register records no production remediation in this session.

---

# Session 1 — Record and Status addendum (2026-12-04 UTC)

**Record boundary.** This is a sanitized decision and evidence record. It contains no customer names, document identifiers, balances, actor identities, or production-row detail. It records no production mutation, historical correction, posting, void, status change, or backfill. A stated decision is not a waiver and does not close an open finding until its stated acceptance evidence exists.

| Register reference | Session-1 decision or correction of record | Status and planned closing session |
| :-- | :-- | :-- |
| **CORE-003** | **Settled decision:** posted journals are never edited. A cost-centre correction uses reverse/repost; the UI must not offer assignment on a posted entry and must guide the user to that workflow. | **CLOSED (repository remediation only)** — Session **2** status-gated the modal and re-pinned R04 to draft assignment plus posted `P0001` refusal; default and live-UUID PostgreSQL evidence are 19/19 each. No cloud mutation is implied. |
| **CORE-006** | **Correction of record:** draft builder rows do not explain the signed accounting bridge. The relevant condition is missing issuance evidence and/or a one-sided reversal. Historical correction remains separately authorised accounting work; the prospective remedy must be a server-side issuance/payment boundary, not a client-only inference. | **OPEN P0** — Session **6** (issuance/payment gate), with the document-command foundation in Session 3. |
| **CORE-008** | **Settled scope:** document-controlled journals remain unavailable to generic reversal. The first production containment is verified separately below; it is not a complete invoice/supplier-bill correction command. Bank-reconciliation handling must use an explicit paired reversal policy, not a posted-only shortcut. | **OPEN P0** — Sessions **3–5**: atomic document commands first, then the shared reversal/report policy. |
| **CORE-009** | Historical payment exceptions remain visible for reconciliation; they are not silently clamped, deleted, rewritten, or reclassified. The current command's prospective refusal must be retained and expanded to every supported entry point with zero-write and concurrency evidence. | **OPEN P1** — Session **6**. |
| **R7-PL-001** | **Rule A settled:** a reversal leaves the original reporting month unchanged and is counted in the reversal's dated month. The current pair-removal P&L behaviour is therefore a change target, not the approved future policy. | **OPEN** — Session **4** accountant worksheet/review, then Session **5** shared helper/view implementation and regression proof. |
| **R7-POSTED-001 / 002 / 003** | Bank book balance, reconciliation candidates, and unreconciled lines require the same explicit reversal-pair policy. No report filter or historical reconciliation change is authorised in Session 1. | **OPEN** — Session **4** worksheet/review, then Session **5** implementation after the Rule-A review. |
| **R7-POSTED-004** | The withholding-tax schedule must not silently retain only one side of a reversal. Its dated-period treatment will follow the approved Rule-A policy and be tested as a reporting contract. | **OPEN** — Session **4** worksheet/review, then Session **5** implementation if the shared policy applies. |
| **R7-STATUS-001** | The inventory-variance view's apparent journal-status restriction is ineffective because its line join is not bounded by that status condition. The prior no-effect observation is not a repair. | **OPEN** — Session **5**, after Session-4 P&L review; fix and test the view using the shared reversal policy. |
| **CORE-007 / audit-log column drift** | `audit_log.ip_address` nullability is aligned by existing migration `20270128000150`; remaining `resource_id` uuid/text drift and `verify_audit_chain` / writer contract alignment are remediated in repository migration `20270302000000_align_audit_chain_core_005.sql` (dual-shape tested across `uuid` production and `text` repository shapes, pending cloud migration deploy). | **REMEDIATED IN REPO (pending cloud migration deploy)** — Session **8** / `CORE-005` audit batch (`docs/architecture/CORE-005-audit-chain-alignment.md`). |
| **S1-DB-001** | **Read-only production verification:** migration `20270201000000_journal_document_control_eligibility` is present. The public eligibility RPC has `authenticated` and `service_role` execute only; `PUBLIC` and `anon` do not. The private helper has no execute grant to `PUBLIC`, `anon`, `authenticated`, or `service_role`. Both are SECURITY DEFINER with `search_path=public, pg_temp`, matching the migration's grant/security contract. | **VERIFIED read-only** — evidence only; it neither completes CORE-008 nor substitutes for a production workflow demonstration. |

**Session-1 consequence:** the correction programme remains prospective and command-led. The user’s stated merge/deployment status and independently observed deployment evidence are recorded separately in `qualification/waiver-ledger.md`; they are not used as a substitute for the open-row closure evidence above.

---

## Session 2 placement amendment — R7 severities (2026-12-04 UTC)

| R7 row | Severity | Scope / placement |
| :-- | :-: | :-- |
| **R7-PL-001** | **P1** | Rule-A P&L change: Session 4 worksheet/review, then Session 5 implementation. |
| **R7-POSTED-001** | **P2** | Bank book-balance reversal treatment: Session 4, then Session 5. |
| **R7-POSTED-002** | **P2** | Bank-reconciliation candidate treatment: Session 4, then Session 5. |
| **R7-POSTED-003** | **P2** | Unreconciled-GL-line treatment: Session 4, then Session 5. |
| **R7-POSTED-004** | **P2** | Withholding-tax schedule treatment: Session 4, then Session 5. |
| **R7-STATUS-001** | **P2** | Inventory-variance view: Session 5 after the Session-4 P&L review. |

The ratings classify reporting and reconciliation defects only; they do not authorise any historical rewrite or production correction.

---

## CORE-010 — The employee form can no longer attribute a salary to a branch or department, while payroll posting still requires a branch

| Field | Value |
| :-- | :-- |
| **ID** | CORE-010 |
| **Severity** | **P1 — financial integrity.** The write path and the posting path disagree: the form that creates employees now collects no branch, and `calculate_pay_run` refuses to calculate payroll for exactly those employees (`23502`). A new employee therefore cannot be paid at all until someone edits the row directly. Existing unattributed pay runs remain in "Unassigned" in Branch P&L. |
| **Status** | **OPEN — diagnosed only. No fix, no deploy, no merge, no dispatch.** Owner must choose between the options in §6 of this row. |
| **Finding** | Three separate facts, all measured read-only on production `hsuhuvuxfuufrlejsatw`. **(a) The selector was relocated, not repaired.** `src/pages/PayrollPage.tsx` still renders a `Branch (Cost Center)` + `Department` pair (`form.branch_id` / `form.department_id`, L265–281) together with `EditEmployeeModal.tsx`, but that page is orphaned: commit `4180c04` (PR **#307**, merged 2026-11-04) deleted `const PayrollPage = lazyPage(...)` and replaced `<Route path="/payroll" element={<PayrollPage/>}/>` with `<Navigate to="/payroll/employees" replace/>`. `/payroll` now redirects to the `EmployeeListPage` / EmployeeNewPage / EmployeeDetailPage set added by PR **#299** (`c514c2e`, merged 2026-11-04). The files were left in the tree, so they still compile while being unreachable. **(b) The current create path drops both dimensions.** `EmployeeNewPage` posts a form with no branch or department control; `PayrollRepository.createEmployee` (`src/lib/repositories/payroll.repository.ts:157-199`) whitelists columns explicitly and includes neither `branch_id` nor `department_id`. `EmployeeDetailPage`'s edit form likewise has no branch control. **(c) Payroll posting still requires a branch.** Live `post_pay_run` raises `Assign a branch to every employee included in pay run %` (`23502`) and validates tenant ownership (`23503`); live `calculate_pay_run` raises `... has no branch assigned` (`23502`). Neither requires a department. |
| **Not the cause** | The RCA's write-path defect is **already fixed in production**. Migration `20270106000000_payroll_branch_attribution` is recorded applied (`schema_migrations`), and live `post_pay_run` groups by `pc.gl_account_id, pc.code, e.branch_id, e.department_id`, sets header dimensions only when `COUNT(DISTINCT e.branch_id) = 1`, and validates branches. Customer Org A's only current-cycle run (`<JOURNAL_ENTRY_ID>`, 2026-11) has **72 of 72** lines with both dimensions. Also ruled out: branch/department counts (Customer Org A has **15 active branches and 5 active departments**), role (`business_users` holds exactly one active `owner`, so the report is not a role gap), plan/feature flag (the route is `PartnerPlanGate featureKey="payroll" capability="core_accounting"` and the page renders), and branch-bound users (the selector's only query filter is `is_active = true and deleted_at is null`). |
| **Evidence pointer** | Commit `4180c04` (`src/App.tsx`, −6/+1) and PR #307; PR #299 `c514c2e` for the replacement pages; `src/components/payroll/EditEmployeeModal.tsx:227-260`; `src/pages/PayrollPage.tsx:265-281,1650`; `src/lib/repositories/payroll.repository.ts:157-199`; `supabase/migrations/20270106000000_payroll_branch_attribution.sql:63,110-120,330-350,391-401`; reproduction `tests/release/payroll-employee-branch-attribution.test.ts` (4/4 PASS: owner, 2 branches, 2 departments, NULL row accepted, `23502` raised, attributable once a branch is set). Production read-only counts below are business-level only. |
| **Production counts (read-only)** | Active employees — Customer Org A `<CUSTOMER_BUSINESS_ID_A>` **14, of which 1 has no branch and 1 has no `department_id`**; Customer Org B `<CUSTOMER_BUSINESS_ID_B>` **4, of which 1 has no branch and all 4 have no `department_id`**; demo `d38e4ce8…` **9, of which 3 have no branch and all 9 have no `department_id`**. The single unattributed Customer Org A employee is `EMP-0001`, created **2026-12-09**, `department` free-text `Sales & Marketing` but `branch_id` and `department_id` both NULL — the first employee created after the selector was removed. It cannot be included in a pay run. |
| **Payroll journals per business, per month** | Customer Org A: 2026-07 55 lines / 0 unattributed; 2026-08 55/0; 2026-09 61/0; 2026-10 71/0 (`payroll_run`, legacy path); 2026-11 72/0 (`payroll`, current path). Customer Org B: 2026-07 14 lines / **14** without branch and department; 2026-09 9 lines / **4** without branch / 9 without department; 2026-10 8/4/8. Demo: 2026-07 3/3; 2026-11 6/6 plus a legacy 7-line entry with 6 unattributed. **Customer Org A has no unattributed month: its last unattributed month was July 2026, corrected in place by `scripts/database/remediate-payroll-branch-attribution.sql` on 2026-11-28.** So the month attribution stops at **Customer Org B, after 2026-10** — nothing has been posted there since — and **the demo organisation, which is current (2026-11) and still 100% unattributed**. No new payroll has been posted at Customer Org A since the form changed. |
| **Staging vs production** | Neither build differs: both serve the same commit. Production `ledgr-react.vercel.app` (rebuilt 2026-12-11T18:53Z) and staging `ledgr-react-prod.vercel.app` (built 2026-12-11T18:59Z) both report the same underlying commit with `migrationTarget 20270216000000`; the production stamp reads `local-…` because Vercel git builds set no `VITE_APP_VERSION`, staging reads the real SHA because the Deploy workflow sets it. `src/pages/payroll/EmployeeNewPage.tsx` has no branch control in either. Staging's database is **empty** (0 employees, 0 branches, 0 departments; 264 migrations applied), so the field cannot be exercised there — and would not appear if it were. **The reporter's "production only" impression is not a build difference.** |
| **Options — no implementation** | **(1) Restore the selector** on `EmployeeNewPage` + `EmployeeDetailPage`, writing `branch_id`/`department_id` and adding them to `createEmployee`'s whitelist and to `updateEmployee`. Required, not optional: without it the current cycle is unpayable. Cheapest correct fix; matches the `23502` the ledger already enforces. **(2) Default from the employee's branch** is not available as a substitute — there is no branch to inherit from, and a default that guesses from `job_title` ("Sales Person Branch A") is inference, not attribution. **(3) Pay runs already posted without attribution:** Customer Org A needs nothing (all five entries are 0-unattributed). Customer Org B 2026-07/09/10 and the demo 2026-07/11 entries are still unattributed; the accounting effect of leaving them is that Branch P&L keeps that expense in "Unassigned" while the P&L total is correct, whereas reversing and re-running (`reverse_pay_run` then recalculate/post) attributes the expense correctly but restates each period, requires every affected period to be open, and re-derives PAYE/pension against today's configuration — a different number than was filed. **Recommendation: leave Customer Org B's history, fix the form, and attribute prospectively**; reverse-and-re-run only where a period is open and the branch split is needed for a live report. |
| **WP mapping** | Fix the form and the repository whitelist together — a selector that posts to a dropped column would look fixed and still write NULL. Then decide the historical question; no `reverse_pay_run` is authorised by this row. Related: CORE-008 (document-controlled journals), CORE-009 (historical payment reconciliation). |
---

## CORE-011 — A migration header claimed a body was unchanged when it had changed; the correction cannot live in the applied file

| Field | Value |
| :-- | :-- |
| **ID** | CORE-011 |
| **Severity** | **P3 — assurance integrity.** No runtime behaviour is wrong: permissions, error codes and grants are as the migration intended and as production has them. The defect is that a shipped migration header stated something false about its own effect, and two contradictory hashes were already both quoted in the repository, in different sentences, which is how it survived review. Ranked P3 rather than P4 because the file is the artifact an auditor reads to decide what changed, and an auditor who trusted it would draw the wrong conclusion about blast radius. |
| **Status** | **CORRECTED IN THE REGISTER ONLY.** The false sentence is still in `20270223000000_pos_reserves_its_own_document_number.sql`, because that migration is applied and an applied migration is not edited, even for a comment (PR #445 was closed unmerged for exactly this). The correction below is the record; the next migration's header carries a pointer to it. |
| **Finding** | `20270223000000` splits document numbering from permission: `public.reserve_next_document_number` keeps its gate and delegates the lock-and-increment to `public._ledgr_reserve_pos_document_number`. Its header said the public function "keeps its body, its 42501 and its grants exactly as production has them (md5 e1c1fa99… before and after)". The body did **not** stay the same. Measured: **before (production) `e1c1fa99c9e78164c99239490852e36a`, 2254 bytes; after `1e9071a5987f8edff276ee893b7a1a0f`, 1108 bytes.** The UPDATE … RETURNING block moved into the helper, so the public body shrank by half. What is genuinely unchanged is the **permission behaviour**: every caller admitted before is admitted now, every caller refused is still refused, `42501` and `22023` are identical, and the grants are identical. That is the claim the header should have made. **The contradiction was self-documenting and unnoticed:** both hashes were already in the repository, `e1c1fa99…` in the "before and after" sentence and `1e9071a5…` in the helper's own description, and no test compared them. |
| **What is true after #443 merged** | Verified read-only on production `hsuhuvuxfuufrlejsatw`: `reserve_next_document_number` `1e9071a5…/1108` and `_ledgr_reserve_pos_document_number` `7e41d373…/1703` and `post_pos_sale` `7d7f8a50…/22218` all match the migration's text exactly. The internal helper is not executable by `authenticated` or `anon`; the public function still is. |
| **Evidence pointer** | `supabase/migrations/20270223000000_pos_reserves_its_own_document_number.sql` (header, the false sentence); closed PR **#445** (`d739d12`) which contained the edit and was closed unmerged; `20270225000000_audit_log_write_lockdown_and_export.sql` header, which states the correction and points here. |
| **Disposition rule** | Applied migrations are immutable, including comments. A correction to an applied migration's prose is recorded **here** and pointed at from the **next** migration's header — never written into the applied file. Any future "unchanged body" claim must quote the md5 **and** the byte length for both sides, so the two halves of the sentence can be checked against each other. |
| **WP mapping** | Assurance record for the CORE platform; the read-only-first gate (compare the called function's body before writing a migration) is the control that would have caught the original mismatch before it shipped. Related: CORE-001 (release-evidence integrity). |

## CORE-013 — No POS sale has ever written a `pos_sale` audit entry (7 POS invoices exist, 0 entries)

| Field | Value |
| :-- | :-- |
| **ID** | CORE-013 |
| **Added** | 2026-12-14, while building `20270227000000_pos_sale_audit_inside_the_command.sql` |
| **Severity** | **P2 — a financial audit trail is missing its most frequent entry.** The sale completed and the receipt printed, but no `pos_sale` row exists for any POS invoice. The exposure is small in count (7 POS invoices, one business) but the defect is systemic: no POS sale has ever produced an entry. |
| **Status** | **FIXED FOR `pos_sale` by 20270227000000.** `post_pos_sale` now writes one hash-chained `pos_sale` entry through `_ledgr_pos_audit_entry` → `_ledgr_audit_append`, inside the sale's transaction, after the idempotent-replay return. **`pos_refund` and `pos_void` are NOT fixed** — they remain client-side writes (`src/services/posService.ts`, legacy path) and need the same treatment in their own commands. |
| **Finding** | Measured read-only on production `hsuhuvuxfuufrlejsatw`: **7 invoices with `pos_shift_id` not null exist, all in one business (`d38e4ce8-324b-4d27-b42d-74c25c5288a7`, Demo company Ltd)**, created 2026-11-23/24; **zero `audit_log` rows with `event_type = 'pos_sale'` exist for every business**. All 7 POS invoices were created by `487334df-a057-45c3-b088-85e6c0a6aeb3`, whose role in that business is **`owner`**. Each of the 7 carries exactly 4 audit rows, all `event_type` `INSERT`/`UPDATE` from the `log_table_change` trigger — mechanical row history, not a `pos_sale` event. |
| **Mechanism** | **NOT ESTABLISHED.** A first draft said the till's client call was refused `42501` by `log_manual_audit_event`'s write tier. That cannot hold for these 7 rows: the actor was an owner, who passes `can_write_business_data` and always did. Whether the client call failed, or never ran, is not observable from the data. What is established is the outcome: 7 POS invoices, 0 `pos_sale` entries. An earlier draft also said "829 invoices" — that was **all** invoices, not POS invoices (`pos_shift_id` not null); the POS count is 7. |
| **Evidence pointer** | `supabase/migrations/20270227000000_pos_sale_audit_inside_the_command.sql`; `src/services/posService.ts` (`logPosSaleAudit`, legacy path only); `src/services/auditWriteGuard.ts` (`reportAuditWriteFailure` — report, never throw); `tests/database/pos_sale_audit_inside_command.test.js`. |
| **Disposition rule** | The 7 historical POS invoices cannot be backfilled: inventing rows in an append-only hash-chained ledger to describe sales nobody recorded would falsify it. Any future fix must keep the rule that a sale cannot choose its own `resource_ref` or total — the entry is built from what the command wrote. |
| **WP mapping** | `pos_refund` and `pos_void` need the same correction in their own commands. Related: CORE-005 (the verifier that would have surfaced this), CORE-011. |

---

## CORE-014 — The Supabase GitHub integration applies migrations to production on merge, bypassing the Deploy workflow's gates

| Field | Value |
| :-- | :-- |
| **ID** | CORE-014 |
| **Added** | 2026-12-14, read-only verification after PR #448 merged |
| **Severity** | **P1 — operational / assurance-integrity.** A production database change can land without passing the Deploy workflow's production path: the build-before-migrate ordering, the migration-target verification, and `SUPABASE_MIGRATION_AUTO_REPAIR: '0'` on `deploy-production` are all bypassed. The control-plane defect invalidates the premise that a production migration went through the reviewed, gated pipeline. |
| **Status** | **OPEN — owner: principal; decision required.** No configuration, workflow, or database change is made by this record. |
| **Finding** | Read-only on production `hsuhuvuxfuufrlejsatw`: `20270225000000` and `20270226000000` were already in `supabase_migrations.schema_migrations` while the Deploy runs after #444 and #447 merged (`49219239981`, 2026-12-14T05:25Z, sha `d9103b2`; `49242227880`, 08:14Z, sha `b085ff4`) each show `Deploy to production :: skipped` and `Deploy to staging :: success`. `deploy-production` only runs on `workflow_dispatch` with `inputs.environment == 'production'`, so the workflow was not the route. The `Supabase Preview` GitHub check (Supabase GitHub integration) runs on every merge to `main` and links to the production project: on `e767a40` (#444, merged 05:13:22Z; check success 05:13:51–05:14:03Z), on `b085ff4` (#447, merged 08:03:38Z; check success 08:04:11–08:04:17Z), and earlier on `76fc81f` (#443). The production project's default database branch `main` has `git_branch: "main"`. Both projects' recorded rows for `20270223000000`–`20270226000000` are statement-for-statement md5-identical (e.g. `20270225000000` 30 statements, md5 `2de8e124…`; `20270226000000` 11 statements, md5 `3c1fc9ba…`). The same route applied `20270227000000` after #448 merged (11:53:55Z; `Supabase Preview` success 11:54:23–11:54:30Z), before the explicit `workflow_dispatch` production deploy at 12:21Z (`49284966183`). |
| **Evidence pointer** | GitHub Actions runs `49219239981`, `49242227880`, `49284966183`; commit check-runs `Supabase Preview` → `https://supabase.com/dashboard/project/hsuhuvuxfuufrlejsatw`; Supabase `list_branches` (`main`, `is_default: true`, `git_branch: "main"`); `supabase_migrations.schema_migrations` md5 over `statements` on `hsuhuvuxfuufrlejsatw` and `bkxzgkurcqvccsdjmqzg`; `.github/workflows/deploy.yml` (`deploy-production`: `if: github.event_name == 'workflow_dispatch' && inputs.environment == 'production'`). |
| **Disposition rule** | **Owner: principal.** Decide whether the Supabase GitHub integration stays bound to the production project—in which case production migrations have a second, ungated route beside `deploy-production` and the pipeline's gates are documentation only—or is disabled or unbound from production so the only writer is the reviewed Deploy workflow. Related: R4-F5 (no reviewer gate on Production), CORE-011 (assurance record). |
