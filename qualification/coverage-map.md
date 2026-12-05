# Ledgr ERP — Release Qualification · Phase 1: Coverage & Risk Map

| | |
| :-- | :-- |
| **Generated** | 2026-12-04T09:12Z (`date -u`) |
| **Target of record** | branch `arena/863f6b60-ledgr-react` @ `7c6731d67296026b2bb4908defbe2ef90bf193fd` (HEAD of `main`, PR #388) |
| **Baseline** | `qualification/baseline.md` — **Phase 0 GREEN** |
| **Register of record** | `docs/audit/health-vertical/defects.md` **v1.2 (LOCKED)** |
| **Waiver / NOT-VERIFIED ledger** | `qualification/waiver-ledger.md` (roles of record; NV-01…NV-06 OPEN) |
| **Verticals in scope** | Core Platform · Construction · Manufacturing · Retail/POS · Health & Clinic |
| **Companion document** | `qualification/test-plan.md` (per-gate execution plan) |
| **Phase 1 verdict** | Coverage & risk map complete. **STOP for principal approval before Phase 2 (Gate A).** |

> **Method.** Every rating below is grounded in files actually present at `7c6731d` (inventory via `git ls-files`, CI wiring via `.github/workflows/*`, journey-segment presence via keyword probe across `tests/release` + `tests/retail`). Where a rating is inferred from a spec's name/header rather than a read of every assertion, it is marked *(inferred)*. No coverage is claimed that was not observed.

---

## 1. Test architecture as it actually exists (four tiers + two legacy asset families)

| Tier | Suite | Command / trigger | Size | What it proves |
| :-- | :-- | :-- | --: | :-- |
| **T1 — Default unit & fixed-defect** | `src/**/*.test.ts(x)` + 23 `tests/audit/healthcare/*` | `npm test` (vitest, `node` env; jsdom per-file) | **394 files / 2768 tests** | Unit + fixed-defect contracts; mocked DAL; runs per-PR & on `main` |
| **T2 — Fail-for-right-reason contracts** | excluded-audit contract, CORE-005 expected-failure contract, nightly BLOCKED allowlist verifier + `tests/ci/*.test.mjs` | CI runs the contract scripts and `node --test tests/ci/*.test.mjs` | evolving CI suite | Asserts excluded-audit state, requires CORE-005's specific audit-chain failure, and tests CI-level migration/edge/schema/deploy/allowlist policy |
| **T3 — Live release evidence (R13)** | `tests/release/*.test.ts` (embedded PG 17.10 + Chromium) | `npm run test:release` (`run.mjs`) | **59 specs** (48 default-run; **11 `healthcare-*` excluded** from default) | Real PostgreSQL: schema, RLS, triggers, `SECURITY DEFINER` RPCs, races, backup/restore; the controlled legacy adapter represents all 21 historical DB sources in one default-run suite; **FAIL(1)→CI fail, BLOCKED(2)→CI pass + evidence retained** |
| **T3a — Per-PR healthcare gate** | 4 `healthcare-*` specs | `ci.yml` "Isolated release evidence" step | 4 | sequence-rpcs, dispense-stock, rbac-rls, insurance-claims (fast RLS subset) every PR |
| **T3b — Nightly healthcare live-gate** | all 11 `healthcare-*` specs (+ `LEDGR_R13_LIVE_UUID_SHAPE=1` re-run of 6) | `ci.yml` `healthcare-nightly` (cron `0 2 * * *` / dispatch) | 11 (+6 re-shape) | Full RLS matrix, concurrency races 5a–5d, Chromium PWA PHI probe |
| **Legacy DB suite — R7 controlled port** | `tests/database/*.test.js` + ordinary `legacy-database-ports.test.ts` + strict CORE-005 contract | **executed locally, per-source evidence** | **21 specs: 13 PASS / 7 release BLOCKED / 1 expected failure** | Owned disposable fixtures and ephemeral ports run every source. Seven current-contract ports remain explicit release BLOCKED rows; `workflow_accounting.test.js` is separately required to fail for the exact CORE-005 audit-chain reason (`qualification/legacy-database-porting-triage.md`). |
| **Dormant B — retail E2E journey** | `tests/retail/retail-scenario.test.ts` | **not wired** (own `vitest.config.ts`; header: *"NOT part of the release gate"*) | **1 spec / 12 scenarios** | Real 12-scenario retail journey (Business→Branch→…→Till→Shift; cash sale→replay) on production-shaped schema with real payload builders |

**CI enforcement reality (`.github/workflows/ci.yml`):** per-PR/`main` runs typecheck → lint → `tests/ci` → excluded-audit contract → `npm test` (T1) → R13 release evidence (T3, healthcare excluded) → 4-spec per-PR healthcare gate (T3a), plus a separate strict CORE-005 expected-failure job. Nightly (T3b) runs the full healthcare matrix and validates the committed 47-ID release BLOCKED allowlist: unknown BLOCKED IDs or allowlisted IDs that no longer remain BLOCKED fail the schedule. **T3's BLOCKED-vs-FAIL distinction remains load-bearing:** ordinary release evidence retains `BLOCKED(2)` while the reviewed set is visible; it is never a qualification PASS.

---

## 2. Gate × Vertical coverage matrix

Ratings: **●** Strong · **◐** Partial · **○** Thin · **—** None/absent. *(inferred)* = from spec name/header, not a full assertion read.

| Gate | Core Platform | Construction | Manufacturing | Retail/POS | Health & Clinic | Primary evidence / gap |
| :-- | :-: | :-: | :-: | :-: | :-: | :-- |
| **A** Functional journeys + illegal/negative/void/period-lock/numbering | ◐ | ◐ | ◐ | ◐ *(dormant ●)* | ● | Construction `construction-projects/procurement/returns/multilevel-boq/provisioning/branch-scope`; Mfg `mrp/work-orders/bom/dashboard/provisioning` (WO lifecycle + `MFG.WO.*` negatives strong); Retail `r06-pos/r06-stock/r08-shifts/r07-corrections/r07-approvals/r093` + **dormant `retail-scenario` (12-scenario E2E)**; Health 8 release + 23 audit + RECON-01 §4 + full visit flow. **Gaps:** construction *progress-cert→retention→invoice→payment* end-to-end chain *(inferred partial)*; mfg **COGS** segment is unit-only; POS **held-order** live segment thin |
| **B** Money rep (no binary float, MON-01) + live GL invariants/tie-outs + ≥500-iter property | ◐ | ○ | ○ | ○ | ● | `money.ts`+`money.test.ts` (MON-01 FIXED/WP-13, BigInt minor units, largest-remainder, 400+ property tests), `healthcare/money.ts`, `r05-finance`, `r093-reconciliation`, `trial-balance-report`, `tax-configurations`, `manufacturingCostingService.test`, `insuranceService.test`, `doctorFeeService.test`. **Gaps:** float audit done for healthcare only — construction/mfg/retail **unaudited**; property-test count **400+ < required 500+**; live GL invariant tie-out per vertical |
| **C** Constraints/orphans (188 tables) + fault-injection atomicity + dual-conn race battery + migration replay identity vs staging | ◐ | ◐ | ○ | ○ | ◐ | `database.test.ts` (full replay), `ic-containment`, construction convergence `project-existing-chain/namespace/namespace-legacy` *(Gate-C not Gate-A)*, `r06-concurrent-2c` (single race), and controlled legacy DB execution (**13 PASS / 7 release BLOCKED / CORE-005 expected failure**; `legacy-database-porting-triage.md`). **Gaps:** race battery is healthcare-scoped (5a–5d) not platform-wide dual-connection; systematic 188-table orphan/constraint audit; seven deliberate current-contract ports/reconciliations, convergence/NV-05, and the separately enforced audit-chain CORE-005 defect; staging identity must reconcile **6 MCP-only versions** vs **8 repo-unapplied** by `regprocedure` |
| **D** Data protection & access (D1…D9) | ◐ | ○ | ○ | ○ | ● | `r01-security`, `r04-roles`, `healthcare-rbac-rls`, `payroll-rls`, healthcare DEF-02/14/16 (FORCE RLS, RBAC, sequence auth), held-order grant hardening. **Gaps:** **D1 classification inventory not yet built** (prerequisite); D2 storage-layer audit (column grants, `SECURITY DEFINER`+`search_path`, RPC grants) healthcare-deep / others-partial; **D3 API over-fetch/IDOR** needs live PostgREST (**NV-04**); **D5 logs/telemetry**, **D6 buckets/signed URLs** thin; **D7 realtime** blocked (**NV-03**); D8 export≠read, D9 backup (healthcare drill + `verify-backup.sh` + `backup-verify.yml`) |
| **E** Compliance (Malawi tax, hardcoded-rate hunt, invoice legal fields, data-protection mapping, retention, WCAG 2.1 AA ×10 screens/vertical, UTC+2 no-DST) | ○ | ○ | ○ | ○ | ○ | `tax.ts` (DEF-19 configurable; `MEDICAL_TAX_RATE=0` preserved), `tax-configurations.test`. **Gaps:** **WCAG has no tooling** (axe-core/lighthouse ABSENT — baseline §3) → 50 screens (10×5) unassessed; invoice **legal fields** audit; Malawi **Data Protection Act** mapping + **retention**; hardcoded-rate hunt for non-healthcare; **UTC+2/no-DST** timezone audit |
| **F** Performance & capacity | — | — | — | — | — | **No load/capacity/latency tests found.** `getTransactionLimit`/`PlanTier` (`billing/plans`) is a *limit* concept, not a benchmark. *(Note: the only "throughput" keyword hit is `manufacturing_throughput_trend` — a business output metric, not performance; r094 timing uses are test-sync waits, not latency budgets.)* **Blocked on Gate F volume/budget placeholders (§ test-plan).** |
| **G** Reliability (failure injection, per-vertical backup/restore, rollback rehearsal, swallowed-error sweep) | ◐ | ○ | ○ | ○ | ● | `r02-recovery`, `healthcare-backup-restore-drill`, `verify-backup.sh`, `backup-verify.yml`, `offline.test`, `r094-sw-update`; healthcare swallowed-error DEF-04a/04d. **Gaps:** backup/restore drill is **healthcare-only**; rollback rehearsal absent; platform-wide swallowed-error sweep absent; **staging-write authorization unresolved** (§ test-plan) |
| **H** Interoperability / contracts | ◐ | ○ | ○ | ○ | ◐ | `edge.test.ts` (Edge shim), `tests/ci/edge-function-deploy`, `r03-ai` (AI authz/context boundary), webhook/`api` functions. **Gaps:** live Edge runtime is **shim-only (NV-01)**; GoTrue/JWT **NV-02**; contract coverage per external integration thin |
| **I** Cross-vertical multi-vertical tenant + before/after migration regression + read-only out-of-band config sweep | ◐ | ◐ | ◐ | ◐ | ◐ | `ic-containment`, `construction-branch-scope`, healthcare DEF-03 multi-site isolation, `r04-roles`, `business-operating-model-audit`; config-sweep tooling exists (`schema-drift.yml`, `capture-staging-schema.yml`, `migration-forensics.yml`). **Gaps:** a **single tenant spanning multiple verticals** is not confirmed tested; **multi-vertical tenant shape unconfirmed** (§ test-plan placeholder); before/after migration regression needs the staging-identity reconciliation from Gate C |
| **J** Canary validation of the test system (6 canaries, seed→remove; silent pass invalidates gate) | — | — | — | — | — | **No canary system exists.** `safety.test.ts` (R13 local-only guards) is the natural seed. **Must be designed & built** in Phase 2; runs alongside every gate |
| **K** Secrets/credentials/auth/repo hygiene; **K1 git-history secrets scan first** (live cred = INCIDENT) | ○ | ○ | ○ | ○ | ○ | `r01-security`, `r04-roles` (auth). **K1 gap:** **gitleaks/trufflehog ABSENT** (baseline §3) → must install or use approved API scan **before** any gate. Repo hygiene: `.gitignore` reviewed in Phase 0; no committed secret observed in Phase 0 probes |

**Legend recap:** ● Strong ◐ Partial ○ Thin — None. Health & Clinic is the only vertical with a master defect register and a dedicated audit program; the other four have specs but **no SSOT to reconcile findings against** (Risk R-10).

---

## 3. Vertical audit asymmetry (structural finding)

`docs/audit/` contains **only** `health-vertical/` (defects.md, test-plan.md, architecture-map, completeness-matrix, compliance-gaps, live/cloud-verification-results, schema-drift, promotion-checklist, release-notes, findings-and-reconciliation, questions-for-product-team). There is **no** equivalent register/audit program for Construction, Manufacturing, Retail/POS, or Core. Consequences:

- Health findings reconcile against a locked SSOT with severity rubric, WP manifest, and test↔defect matrix.
- The other four verticals have **release specs and unit tests but no defect register** → Gate A–K findings there have no SSOT, no severity adjudication, and no waiver history to consult. **Phase 2 must stand up a lightweight per-vertical findings register** (or extend `defects.md` scope) so findings are not orphaned.

---

## 4. Dormant / unwired assets (repurpose candidates — highest-leverage, lowest-cost)

| Asset | State | Repurpose for | Why it matters |
| :-- | :-- | :-- | :-- |
| `tests/retail/retail-scenario.test.ts` (12 scenarios) | Orphaned; real E2E; production-shaped schema; real payload builders | **Gate A Retail/POS** | The single most complete retail journey asset in the repo, currently proves nothing in CI. Wiring it (or a gate variant) closes most of the Retail journey gap for free |
| `tests/database/*.test.js` (21 specs) | **Post-D current refresh:** 13 PASS / 7 ordinary release BLOCKED + 1 strict CORE-005 expected failure under the owned local adapter | **Gate C** (constraint/migration subset), **Gate B** (accounting subsets), **Gate D** (RLS/storage subset) | The scripts are no longer unattempted. Seven per-source BLOCKED rows require deliberate current-contract ports; CORE-005 is enforced separately so it cannot be treated as a release suppression. |
| `tests/database/construction_projects_convergence.test.js` | **Executed BLOCKED** — historical partial-apply/foreign-shape assumptions diverge from current migrations | **Gate C migration replay identity** | Still the relevant intended property, but **not a passing proof**. NV-05 remains OPEN until the scenario is rebuilt against the current migration contract. |

> **Rule:** repurposing a dormant asset is **not** "weakening" — it is wiring an existing real check into an executing gate. Phase 3 will diff the repo to prove no existing test was skipped/deleted; adding execution of dormant tests only *increases* enforced coverage.

---

## 5. Risk register (ranked — severity = patient safety > financial integrity > security/privacy > operational)

| ID | Risk | Verticals | Gates | Sev | Why it ranks here | Recommended Phase 2 action |
| :-- | :-- | :-- | :-: | :-: | :-- | :-- |
| **R-01** | PHI/financial exposure to an unauthorized principal (RLS/grant/IDOR/over-fetch) — **automatic RED, not waivable by release owner** | all; worst where D2 thin | D | **Critical** | Highest severity class; construction/mfg/retail/core D2–D9 are ○/◐; D1 inventory not built | Build **D1 classification inventory first**, then D2 storage-layer audit (RLS/FORCE/column grants/`SECURITY DEFINER`+`search_path`/RPC grants) across all 188 tables; live PostgREST IDOR probe (**NV-04**) |
| **R-02** | Live credential in git history or config — **INCIDENT (record + rotate), not a gate failure** | all | K | **Critical** | Scanner ABSENT; status unknown until K1 runs; a leak is a breach regardless of gate | **K1 git-history secrets scan FIRST** (install gitleaks or approved API scan) before any other gate; on hit → INCIDENT log + rotation, pause |
| **R-03** | Binary-float money error (MON-01 class) outside healthcare | constr/mfg/retail/core | B | **High** (financial) | Healthcare fixed+audited; others unaudited for float handling; GL integrity is severity-#2 | Float-audit `money`/costing/valuation paths per vertical; extend property tests to **≥500 iterations**; live GL invariant tie-outs |
| **R-04** | Manufacturing **COGS** & Retail **held-order** journey segments not proven on a live engine | mfg, retail | A/B | **High** (financial/inventory) | COGS unit-only; held-order live-thin though `pos_held_orders` is a real table | Wire `retail-scenario` (held-order + Z-report); add live MRP→WO→issue→return→finish→stock→**COGS** chain |
| **R-05** | Migration replay identity vs staging diverges (6 MCP-only versions; 8 repo-unapplied; 2 convergent rewrites) | all | C/I | **High** | Staging/prod catalogs ≠ repo; hash-based comparison would false-fail or false-pass | Compare by **`regprocedure`/object identity**, never counts/hashes; reconcile MCP-only vs repo-unapplied; port convergence harness |
| **R-06** | Historical real assurance is only partly current-contract qualified (21 DB + 1 retail spec) | all | A/B/C/D | **High** (leverage) | The 21 DB scripts now execute under controlled isolation (13 PASS / 7 release BLOCKED / 1 strict expected failure); the retail scenario is separately executed/closed. Remaining ports and CORE-005 still leave a blind spot until deliberately reconciled. | Complete the seven ordinary current-contract ports and resolve CORE-005 through a product change; retain per-source evidence and do not suppress a failure. |
| **R-07** | WCAG 2.1 AA unassessed (no tooling) — 50 screens | all | E | **Medium** (compliance/accessibility) | axe-core/lighthouse ABSENT; statutory accessibility unproven | Install a11y scanner at execution time; assess 10 core screens/vertical; record NOT-VERIFIED where tooling can't run |
| **R-08** | No performance/capacity evidence; Gate F blocked on placeholders | all | F | **Medium** | Zero load tests; volumes/budgets unresolved | Obtain Gate F inputs (§ test-plan); then baseline latency/throughput/capacity per vertical |
| **R-09** | Runtime layers unverifiable in sandbox (Edge/GoTrue/Realtime/PostgREST/SMTP) | all | D/G/H/I | **Medium** (NOT-VERIFIED) | NV-01…NV-06 OPEN; "CI green" can hide BLOCKED | Keep NV ledger authoritative; recommend disposable cloud Supabase stack before sign-off; never mark NV as PASS |
| **R-10** | Vertical audit asymmetry — 4 verticals have no defect register/SSOT | constr/mfg/retail/core | A–K | **Medium** (process) | Findings there have no register to reconcile/severity-adjudicate/waive | Stand up lightweight per-vertical findings registers in Phase 2, or extend `defects.md` scope with principal approval |
| **R-11** | Realtime/async (DEF-11/18) blocked by staging replication health | health (+all realtime) | D/G | **Low-Med** | `db_connected:false`, 0 publication tables (write hold); NV-03 | Verify publication DDL idempotency locally; defer live WS to NV; flag WP-19b dependency |
| **R-12** | Canary system absent — cannot yet trust the test system itself | all | J | **High** (meta) | Without canaries, a silently-BLOCKED/passing suite is indistinguishable from green | **8 canaries defined (amended: one per defect class, run alongside their owning gate — test-plan Gate J table);** each seeded→removed in-session; a silently-passing canary invalidates that gate |
| **R-13** | **BLOCKED(2)→CI-pass structural:** historically `run.mjs` emitted blanket LEGACY blocks; all 21 legacy sources now run under owned isolation (13 PASS / 7 release BLOCKED / 1 strict CORE-005 expected failure). Ordinary release evidence retains rc=2 for reviewed blocks, while scheduled nightly validates a committed 47-ID allowlist and fails unknown or stale entries. | all | A/C/J/K | **High** (meta/assurance) | The blanket never-attempted condition is removed and drift is no longer silent in nightly, but reviewed BLOCKED evidence still is not proof that all qualification checks pass. | Historical enumeration: `baseline.md` **Addendum B**; post-D evidence: `R7-release-session2-post-d-aggregation.json`, CORE-001/CORE-005, and `legacy-database-porting-triage.md`. J6 evidence canary owns the class; BLOCKED is never a qualification PASS. |

---

## 6. Coverage gaps summary by gate (what Phase 2 must newly build vs reuse)

| Gate | Reuse (existing) | Must newly build / wire |
| :-- | :-- | :-- |
| A | All `construction-*`/`manufacturing-*`/`r06..r093`/healthcare journey specs; **wire `retail-scenario`** | Construction progress-cert→retention→invoice→payment E2E; mfg COGS live chain; POS held-order live segment; illegal-transition/negative/void-cancel-refund/period-lock/numbering-gap matrix per vertical |
| B | `money*.test`, `r05-finance`, `r093`, `trial-balance`, `tax-configurations`, costing/insurance/doctorFee tests | Float audit (constr/mfg/retail/core); **≥500-iter** property tests; live GL invariant tie-outs per vertical |
| C | `database.test`, `ic-containment`, convergence specs, `r06-concurrent-2c`; controlled execution of all `tests/database/*` | 188-table orphan/constraint audit; platform-wide dual-connection race battery; port/reconcile the 7 ordinary legacy BLOCKED contracts and resolve the separately enforced CORE-005 audit contract; staging `regprocedure` identity reconciliation |
| D | `r01-security`, `r04-roles`, `healthcare-rbac-rls`, `payroll-rls`, healthcare DEF-02/14/16, backup/DSR | **D1 classification inventory**; D2 storage-layer audit all tables; D3 IDOR/over-fetch (NV-04); D5 logs; D6 buckets; D7 realtime (NV-03); D8 export≠read; D9 backup/export per vertical |
| E | `tax.ts`, `tax-configurations.test` | **WCAG tooling + 50-screen assessment**; invoice legal fields; Malawi DPA mapping + retention; hardcoded-rate hunt (non-healthcare); UTC+2/no-DST audit |
| F | *(none)* | Entire gate — **blocked on Gate F volume/budget placeholders** |
| G | `r02-recovery`, healthcare backup drill, `verify-backup.sh`, `backup-verify.yml`, `offline.test` | Per-vertical backup/restore drills; rollback rehearsal; platform-wide swallowed-error sweep; **staging-write authorization** |
| H | `edge.test`, `tests/ci/edge-function-deploy`, `r03-ai` | Live Edge runtime (NV-01) or documented shim-fidelity caveat; per-integration contract tests |
| I | `ic-containment`, `construction-branch-scope`, DEF-03, `business-operating-model-audit`; config-sweep workflows | Multi-vertical single-tenant test (**shape unconfirmed**); before/after migration regression; read-only out-of-band config sweep vs repo |
| J | `safety.test.ts` (seed) | **6-canary harness** (seed→remove); silent-pass invalidation rule |
| K | `r01-security`, `r04-roles` | **K1 git-history secrets scan (tooling install)**; auth/repo hygiene sweep; INCIDENT path on live credential |

---

## 7. Execution constraints carried from Phase 0 (bind every gate)

- **Live engine required for any PASS:** embedded PG 17.10 (proven, baseline §3) and/or headless Chromium (proven). Shim-only layers (Edge/GoTrue/PostgREST/Realtime) → **NOT VERIFIED**, never PASS.
- **R13 BLOCKED(2) ≠ PASS:** CI can be green with BLOCKED evidence retained. Gate J exists to catch silent passes.
- **Zero production writes; staging writes only with completed `authorization.md`** (signatory/window unresolved — § test-plan).
- **Synthetic data only; dates from `date -u`, monotonic; never weaken/skip/delete tests** (Phase 3 diffs the repo to prove it).
- **Fail closed → NOT VERIFIED.** Automatic-RED (Gate D PHI/financial) is not waivable by the release owner; only the security/data-protection owner may waive, in writing + remediation evidence (`waiver-ledger.md` Part 3).

---

*Phase 1 stops here. Awaiting principal approval of the coverage map + test plan before Phase 2 (Gate A) begins. Open placeholders that block specific gates are enumerated in `qualification/test-plan.md` §"Stop-and-ask".*
