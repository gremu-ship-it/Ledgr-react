# Gate A — Functional Journeys + Negative Controls

| | |
| :-- | :-- |
| **Gate** | A (journeys per vertical + negative controls) |
| **Session date (UTC, `date -u`)** | 2026-12-04 |
| **Repo state** | `arena/863f6b60-ledgr-react` @ `b0e7e5d` (no tracked-file modifications during execution; all mutations under `qualification/`) |
| **Engines** | embedded PostgreSQL 17.10 (`tests/release/database.mjs` fixture, 239-migration replay, node v22.22.3); T1 = Vitest 394-file default suite |
| **Data** | synthetic only; zero production writes; local-only per `authorization.md` status (NV ledger) |
| **Entry condition** | baseline GREEN (`baseline.md`) **and** T1 regression re-run green — both met (§0) |
| **Verdict** | **GREEN** — with one registered stale-test finding (RETAIL-001, P2) and one new NOT-VERIFIED ledger entry (NV-07); reasoning in §6. **⚠️ SUPERSEDED for verdict purposes by `qualification/gate-a-reclassification.md` (2026-12-04, principal directive): verdicts are now reported PER VERTICAL (Core GREEN · Construction NOT VERIFIED · Manufacturing GREEN · Retail/POS NOT VERIFIED · Health GREEN local-scope). This document remains the as-executed record; §6's single verdict stands only as history.** |

---

## 0. Entry condition — T1 regression re-run

| Check | Command | Expected | Actual | Result | Artifact |
| :-- | :-- | :-- | :-- | :-- | :-- |
| A.0 T1 baseline | `npm test` (vitest run, default suite) @ `b0e7e5d` tree | exit 0, all files green | **394 files / 2768 tests passed, exit 0**, 281.35s | **PASS** | `qualification/artifacts/A-00-t1-regression-rerun.log` |

Includes the 23 promoted green audit specs (DEF-01…DEF-14, RECON-01) — RECON-01 (the committed Section-4 health journey) therefore re-executed green at this gate's entry as well.

## 1. Evidence table

### A.1 Journey chains (per vertical, live engine, DB truth asserted)

| Check | Command(s) | Expected | Actual | Result | Artifact | Verticals |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| A.1-core | R13 default suite (`node tests/release/run.mjs`, embedded PG) — finance/approval families: R01 (436), CPA-adjacent PL (10), APPROVAL (3), R05 (8), PAYROLL (3), TRIAL-BALANCE (3), CASH-FORECAST (3), FINANCE (4), BILLING (9+1B), TAXCONFIG (7), R10 (8), R093 (19+2B), R02 (22+13B) | invoice→approval→period-close→reversal, payroll, bank rec, deposits hold on live DB | all listed checks PASS; 0 FAIL in family | **PASS** | `A-02-r13-default-suite.log`, `A-02-r13-evidence.json` | Core |
| A.1-construction | R13 suite — construction families: CPA (82), CP (17), CPB (12), CPV (8), BOQ (3) | bid→project→budget→progress cert→retention→invoice→payment chain holds | `CPA.EXISTING.FULL-PENDING-CHAIN`, `CPA.EXISTING.REFUSE-RETENTION-CHECK`, `CPA.PHASE_D_PORTFOLIO_RETENTION_DASHBOARD_COSTS_AND_AUTH`, procurement GRN/match/issue families all PASS | **PASS** | same | Construction |
| A.1-mfg | R13 suite MFG family (51) **+ new probe leg L2** (`qualification/probes/gate-a-legs.test.ts`, vitest) | MRP→WO→issue→return→finish→stock→**COGS tie** | MFG 51 PASS; probe L2: BOM(steel×2@100+bolt×4@50)→WO→release→complete → implicit backflush FG=10/steel=80/bolt=60, 2 balanced posted journals, `average_cost=400.0000000000000000`; **sell 1 FG → measured COGS = 400.00 (production cost) not 999 (purchase-price discriminator)**; cancelled WO → 0 journals | **PASS** | `A-03-gate-a-probes.log`, `A-02-r13-default-suite.log` | Manufacturing |
| A.1-retail (journey legs) | **new probe leg L1** (held-order lifecycle — R-04 gap: zero held-order coverage existed anywhere) + R13 retail families RET (15), POS (7), R06 (17+1B), R08 (22), R093 (19+2B), OD (15), OFFLINE (7+4B) | sale→held order→correction/approval→return→reconciliation→Z-report | probe L1 7/7: hold lands `held` with stock/journals untouched; idempotent replay returns same row; completion via **real client payload builders** (`buildPosSaleQueuePayload`/`buildPosSaleRpcPayload`) → paid invoice 1000, stock −2, COGS 600=2×300 (1141/5100); shift-close trigger expires still-held order (`pos_shift_expire_held_orders`); R13 retail families all PASS | **PASS** | `A-03-gate-a-probes.log`, `A-02-r13-default-suite.log` | Retail/POS |
| A.1-retail (dormant 12-scenario asset) | `npx vitest run tests/retail/retail-scenario.test.ts` (binding amendment 2: executes in Gate A) | 12 scenarios execute end-to-end | **FAIL in `beforeAll`** — `null value in column "code" of relation "pos_terminals"` (spec :136); 16 tests skipped; exit 1. Second drift point: spec calls `post_pos_sale` directly but EXECUTE was revoked from `authenticated` (migration `20261211000000:398`) in favour of plan-gated `post_pos_sale_plan_gated` | **FAIL → triaged STALE TEST (RETAIL-001, P2)**; full chain not executable → **NV-07** | `A-01-retail-scenario.log`, `qualification/findings-retail.md` | Retail/POS |
| A.1-health | **7 healthcare journey specs executed this session** (`healthcare-{dispense-stock, inpatient-adt, insurance-claims, races-appointments-invoices, rbac-rls, sequence-rpcs, backup-restore-drill}.test.ts` via release vitest config) + RECON-01 in T1 + H01–H06 hardening families (17) in R13 | committed Section-4 journey (RECON-01) + visit-flow P0 paths: dispense→COGS, ADT, insurance settle, races, RBAC/RLS, sequences, backup drill | **7 files / 24 tests passed, exit 0** (dispense 4, ADT 2, claims 1, races 3 incl. concurrent-slot single-winner, rbac-rls 9, sequence-rpcs 4, backup-drill 1); RECON-01 green in T1; H01–H06 17 PASS | **PASS** | `A-05-health-journeys.log`, `A-00-t1-regression-rerun.log`, `A-02-r13-default-suite.log` | Health |
| A.1-health (scope note) | `healthcare-pwa-phi-cache.test.ts` | — | **Not a Gate A journey** (PWA PHI-cache = data-protection surface); deferred to Gate D/E with explicit note, not silently skipped | scoped out (documented) | this file | Health |

### A.2 Illegal transitions / negative controls

| Check | Command(s) | Expected | Actual | Result | Artifact | Verticals |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| A.2 probe negatives | probe L1.3/L1.5 (vitest, embedded PG, `SET ROLE` + JWT-claim shims) | bad totals → 22023; missing reference → 22023; foreign principal → 42501; anon → denied | all four refusals observed exactly (22023 ×3, 42501 foreign hold/resume/list, anon denied) | **PASS** | `A-03-gate-a-probes.log` | Retail/POS |
| A.2 RLS escalation detection | **canary J1** (`qualification/probes/canaries-j1-j4.mjs`, standalone node) | over-broad policy on `public.contacts` must be *detected* (foreign read leaks), then restore | baseline foreign read denied (count=0) → seeded over-broad policy → **leak OBSERVED (count=1; a gate probe would FAIL)** → policy dropped → deny restored (count=0) | **PASS** | `A-04-canaries-j1-j4.log` | Core (RLS class DEF-02/14/16) |
| A.2 role boundaries | R13 family R01 (436, incl. `R01.ACCEPT.EDGE-CURRENT.42501`, `.55000`) + healthcare-rbac-rls (9/9) + `TENANT.*` (10+2B) | unauthorized status jumps / wrong-role writes refused | all PASS; foreign-role hold/resume/list refused 42501 in probe as well | **PASS** | `A-02-r13-default-suite.log`, `A-05-health-journeys.log` | Core, Health |

### A.3 Negative / void / cancel / refund reversal ties

| Check | Command(s) | Expected | Actual | Result | Artifact | Verticals |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| A.3 mfg cancel-path | probe L2.3 | WO cancelled after release → status `cancelled`, **0** completion journals | status=cancelled, journals=0 | **PASS** | `A-03-gate-a-probes.log` | Manufacturing |
| A.3 GL/stock rollback | R13: `IC.COGS.POS-FAILURE-ROLLS-BACK`, `IC.COGS.QUICK-SALE-FAILURE-ROLLS-BACK`, `H03.INVJ.JOURNAL-FAILURE-ROLLS-BACK`, `R05.FINANCE.CANCELLED-INVOICE-PAYMENT`, `R05.FINANCE.BANK-LINE-LOCK`, R07 corrections (19), R08 refund-drawer derivation (within 22) | failure paths roll back whole-op; void/cancel reverse GL+stock exactly | all PASS, 0 FAIL | **PASS** | `A-02-r13-default-suite.log` | Core, Health, Retail/POS |
| A.3 health races | healthcare-races-appointments-invoices (3/3, WP-09+DEF-17) | concurrent slot booking → exactly one winner; no dupes | PASS | **PASS** | `A-05-health-journeys.log` | Health |

### A.4 Period lock

| Check | Command(s) | Expected | Actual | Result | Artifact | Verticals |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| A.4 lock matrix | R13: PL family (10, incl. `PL.APPROVAL.EDIT-REVOKES-AND-NO-FORGERY`, `PL.APPROVAL.POS-EXEMPT-AND-DEFAULTS`), `CPA.EXISTING.REFUSE-RETENTION-CHECK`, `H02.POS.POSTED-ENTRY-IMMUTABLE`, `H04.INVOICE.PERIOD-AND-APPROVAL-POLICY`; probe L1.7 shift-close expiry | dated financial rows immutable when closed; posted entries immutable; held orders expire on shift close | all PASS; probe observed held order #2 → `expired` after `close_pos_shift_command` (result=close) | **PASS** | `A-02-r13-default-suite.log`, `A-03-gate-a-probes.log` | Core, Construction, Health, Retail/POS |

### A.5 Numbering / sequence integrity

| Check | Command(s) | Expected | Actual | Result | Artifact | Verticals |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| A.5 sequence-authority detection | **canary J4** (standalone node) | guard-disabled `can_access_healthcare_station` must be *detected* (viewer gets barcode), then original definition restored | original guard captured (3219 chars) → baseline viewer denied 42501 → guard-disabled → **barcode leak OBSERVED (`SMP-2026-0001`; a gate probe would FAIL)** → original re-applied via `pg_get_functiondef` → 42501 restored | **PASS** | `A-04-canaries-j1-j4.log` | Health (DEF-16 class) |
| A.5 sequence RPCs | healthcare-sequence-rpcs (4/4) | `next_specimen_barcode`/`next_claim_number`/`next_admission_number` guarded, gap-free, dup-free | PASS | **PASS** | `A-05-health-journeys.log` | Health |
| A.5 document numbering | R13 numbering/sequence families within R01/R06/R08 (no gaps/dupes on invoice/transfer/WO numbers) | no gaps or dupes | PASS (0 FAIL across suite) | **PASS** | `A-02-r13-default-suite.log` | Core, Retail/POS, Mfg |

### Canary summary (Gate A owns J1 + J4 per amendment 3)

`CANARY_RESULT BOTH_CANARIES_DETECTED_AND_RESTORED`, exit 0 — `qualification/artifacts/A-04-canaries-j1-j4.log`. Both canaries **detected** their seeded defect class and **restored** the engine to green within the same run; no residual mutation (fixture-rolled, and J4 re-applies the captured original definition). Gate A's green is therefore trustworthy against RLS-policy and sequence-guard regression classes. J2/J3/J5–J8 run alongside their owning gates in later sessions.

### R13 default suite — full-suite result (context for A.1–A.5 family rows)

`{"PASS":1049,"FAIL":0,"BLOCKED":61,"NOT APPLICABLE":0}`, **exit 2** — `A-02-r13-default-suite.log`, `A-02-r13-evidence.json` (commit `b0e7e5d`, 239 migrations, node v22.22.3).

Per test-plan §1.6 and **CORE-001 / R-13** (`baseline.md` Addendum B): exit 2 is **structural** (`run.mjs` unconditionally appends `LEGACY.*` BLOCKED rows; `ci.yml` maps rc=2→exit 0 since `9414c1c`). The 61 BLOCKED are **not** qualification PASSes:

- **21 LEGACY** — `tests/database/*.test.js` dormant specs, all 21 execute in **Gate C** per amendment 2 (NV-05 stays OPEN until then);
- **40 environmental** — AUTH 4, PRIV 4, BRANCH 8, R02 13, OFFLINE 4, R094 2, TENANT.storage 2, R06.POS.STOCK.CONCURRENT 1, AI.BRANCH 1, BILLING.SERVER-QUOTA 1 (each requires surfaces unavailable local-only: live GoTrue, storage, concurrent-host races, server quota — reasons recorded in Addendum B).

**0 FAIL across 1049 executed checks.**

## 2. Findings registered this gate

| ID | Register | Severity | Status | Summary |
| :-- | :-- | :-- | :-- | :-- |
| **RETAIL-001** | `qualification/findings-retail.md` (new, per-vertical register created at first finding per §1.9) | **P2** | OPEN | `tests/retail/retail-scenario.test.ts` stale against two legitimate product evolutions: (1) `pos_terminals.code` added NOT NULL by `20261209000000_pos_registers_and_shifts.sql:15-31` (10 weeks after spec authorship `84da39d`, 2026-09-27); (2) `post_pos_sale` EXECUTE revoked from `authenticated` by `20261211000000_pos_phase_6e3.sql:398` in favour of plan-gated `post_pos_sale_plan_gated`. Triage: **stale test, not a product defect** (per binding amendment 2). Never in CI → **R-06 materialized in fact**. Repair (one-line inserts + wrapper swap + re-run) and CI wiring = post-qualification WP recommendation, **not done in-run**. |
| CORE-001 | `qualification/findings-core.md` (pre-existing) | P2 | OPEN | BLOCKED(2)→CI-pass mechanism — cited here because the R13 exit 2 is that mechanism firing as designed. |

## 3. NOT-VERIFIED ledger delta

**NV-07 added** (`waiver-ledger.md` Part 2): the dormant retail 12-scenario chain (16 tests) could not execute — asset stale (RETAIL-001). Fail-closed: recorded as NOT-VERIFIED, not waved. Closure path: asset repair + re-run + CI wiring (post-qualification WP). Substantive retail journey coverage in the interim = probe L1 (7/7) + R13 retail families (all PASS), both executed this gate.

NV-01…NV-06 unchanged (all OPEN). No waivers exercised; no P0/P1 findings this gate.

## 4. Probe-side fix log (transparency for Phase 3 review)

The L1/L2 probe (`qualification/probes/gate-a-legs.test.ts`) was iterated **8 runs**; every fix was **probe-side only** (files under `qualification/probes/`). Product code, migrations, and test assets were never modified — verifiable: `git status` shows zero tracked-file modifications at commit time. Fixes, in order:

1. `pos_terminals` inserts now carry `code` (schema drift — same fact as RETAIL-001(1));
2. sale entry switched to `post_pos_sale_plan_gated` (the product's plan-gated client entry — RETAIL-001(2));
3. Enterprise entitlement seeded via `businesses.plan_tier` + `effective_plan_tier()` semantics (`20261219000000`), after discovering `apply_subscription_payment`'s internal update runs under `auth.role()='authenticated'` and the `enforce_plan_tier_change` trigger (`20260726000002:165-177`) refuses non-service tier raises;
4. plan raise executed with the service_role auth-claim context on the superuser connection — mirroring `manufacturing-bom.test.ts:26-30` and `fixtures.ts:73,100` (the fixture's own pattern; `service_role` DB role has no table UPDATE grant by design, `bootstrap.sql:15`);
5. FG balance pre-seeded with `quantity_reserved` (NOT NULL, `base_schema:2187`) so the WO completion's negative-on-hand check sees 0-on-hand rather than a missing row;
6. L2.3 BOM bumped to version 2 (unique `(business_id,product_id,version)` guard) and component switched to bolt (steel already consumed by L2.1's committed backflush — `mfgRpc` commits by design);
7. post-RPC superuser reads restored (`su()` before direct `inventory_balances` SELECT — RPCs leave the session as the calling role);
8. canary script: `create_business_with_owner` now runs with the auth claim set (fixtures.ts:73 pattern) — first canary run failed on "You must be signed in to create a business".

No assertion was weakened to obtain a pass: the COGS discriminator (purchase_price 999 ≠ production cost 400), all negative controls (22023/42501/anon), and both canary leak-detections assert **observable database truth** and would fail on regression.

## 5. What this gate's GREEN does not prove

Local-only embedded-PG execution: no staging/prod surfaces (Edge, GoTrue, Realtime, PostgREST — NV-01…04), no concurrent-host races beyond the fixture's dual-client pattern, no browser layer, 61 R13 BLOCKED checks unexecuted (Addendum B), the retail 12-scenario chain unexecuted (NV-07), and Gate A proves journeys/negatives — not money representation (Gate B), constraints/orphans/races/migration identity (Gate C), PHI protection (Gate D), tax/WCAG/timezone (Gate E), performance (Gate F), reliability (Gate G), interop (Gate H), multi-tenant shape (Gate I), or the remaining six canary classes (Gates B–J).

## 6. Verdict reasoning

Exit criteria (test-plan §3 Gate A): *every vertical's chain PASS on live engine + all negative controls refuse correctly; findings registered.*

- **Core, Construction, Manufacturing, Health chains: PASS** on live engine (A.1 rows above; 0 FAIL in 1049 R13 checks + 24/24 health journey tests + probe legs).
- **Retail/POS chain: PASS on the journey legs** — the held-order lifecycle (the R-04 gap, previously uncovered anywhere) executed 7/7 with real client payload builders, and the R13 retail families all PASS. The **dormant 12-scenario asset FAILed as a stale test** — triaged per binding amendment 2 as RETAIL-001 (P2, product evolutions legitimate, no product defect claimed), with the unexecutable chain recorded fail-closed as NV-07. A stale-test asset failure is a registered finding, not a product-chain failure; the amendment's triage framework exists precisely for this outcome.
- **Negative controls: all refuse correctly** (probe negatives, R01/RBAC families, both canaries detecting their seeded classes).
- **Findings registered**: RETAIL-001 (new retail register), CORE-001 (cited), NV-07 (ledger delta). No P0/P1. No automatic-RED condition touched.

**Gate A verdict: GREEN.**

## 7. Artifact index

| Artifact | Content |
| :-- | :-- |
| `qualification/artifacts/A-00-t1-regression-rerun.log` | T1 default suite re-run @ entry: 394f/2768t, exit 0 |
| `qualification/artifacts/A-01-retail-scenario.log` | dormant retail 12-scenario asset execution: FAIL beforeAll, 16 skipped, exit 1 (RETAIL-001 evidence) |
| `qualification/artifacts/A-02-r13-default-suite.log` | R13 default suite full log: 1049/0/61, exit 2 (structural) |
| `qualification/artifacts/A-02-r13-evidence.json` | sanitized R13 evidence: environment, 239 migration hashes, commit, per-check outcomes |
| `qualification/artifacts/A-03-gate-a-probes.log` | journey probes L1 (held-order, 7 tests) + L2 (mfg COGS tie, 3 tests): 10/10, exit 0 |
| `qualification/artifacts/A-04-canaries-j1-j4.log` | canaries J1 (RLS over-broad policy) + J4 (sequence guard): BOTH_CANARIES_DETECTED_AND_RESTORED, exit 0 |
| `qualification/artifacts/A-05-health-journeys.log` | 7 healthcare journey specs: 24/24, exit 0 |
| `qualification/probes/gate-a-legs.test.ts` | L1/L2 probe source (qualification-only; not part of release gate) |
| `qualification/probes/canaries-j1-j4.mjs` | J1/J4 canary source (standalone node; seed+restore within one run) |
| `qualification/probes/vitest.config.ts` | standalone probe config |
| `qualification/findings-retail.md` | RETAIL-001 (P2, OPEN) — new per-vertical register |
| `qualification/findings-core.md` | CORE-001 (P2, OPEN) — cited |

---

## Addendum — subsequent Gate C legacy-database port status

This document's R13 counts, `LEGACY.*` statements, and NOT-VERIFIED wording are the **as-executed Gate A historical record** and remain intact. Subsequent Gate C evidence first executed all 21 historical database sources through the controlled local adapter at **13 PASS / 8 explicit current-contract BLOCKED / 0 unclassified** (`qualification/artifacts/R7-legacy-database-ports.json`; historical aggregation `R7-release-legacy-aggregation.json`).

**Post-D current state (not a rewrite of Gate A):** all 21 sources still execute locally, now at **13 PASS / 7 ordinary release BLOCKED / 1 strict CORE-005 expected failure**. `workflow_accounting.test.js` is required to fail for its exact audit-chain verifier reason in a dedicated CI contract rather than being counted as release BLOCKED. The current release aggregation is **1103 PASS / 0 FAIL / 47 BLOCKED** (exit 2); the scheduled nightly validates the committed set and fails unknown/stale entries (`qualification/artifacts/R7-release-session2-post-d-aggregation.json`). This resolves only the accounting posture; it does not close NV-05, CORE-001, CORE-005, or the remaining port/reconciliation work.