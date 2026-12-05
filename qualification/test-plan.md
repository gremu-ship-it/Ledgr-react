# Ledgr ERP — Release Qualification · Phase 1: Test Plan (Gates A–K)

| | |
| :-- | :-- |
| **Generated** | 2026-12-04T09:12Z (`date -u`) |
| **Target of record** | `arena/863f6b60-ledgr-react` @ `7c6731d67296026b2bb4908defbe2ef90bf193fd` |
| **Companion** | `qualification/coverage-map.md` (asset inventory, Gate×Vertical matrix, risk register R-01…R-12) |
| **Governance** | `qualification/waiver-ledger.md` — release owner **Alexander Gremu** (P1/NOT-VERIFIED waivers in writing; **no P0, no Gate D RED**); security/data-protection owner **Alexander Gremu** (sole Gate D RED waiver, writing + remediation evidence). Neither role may be held by an AI agent or "session user". |
| **Phase 1 verdict** | Plan complete. **STOP for principal approval before Gate A.** |

---

## 1. Execution model (binds every gate session)

1. **One gate per session.** Each session executes exactly one gate (A…K), writes its evidence table, then stops.
2. **Every PASS requires an executed command against a live engine** (embedded PG 17.10 and/or headless Chromium — both proven live in Phase 0) **plus an artifact path**. Shim-only results are **NOT VERIFIED**, never PASS.
3. **Evidence table per check:** `Check ID | Command(s) | Expected | Actual | Result (PASS/FAIL/NOT VERIFIED) | Artifact | Verticals exercised`.
4. **Fail closed.** Anything that cannot be executed live → `NOT-VERIFIED` row + ledger entry (`waiver-ledger.md` Part 2). No silent passes.
5. **No fixes during qualification.** Defects are *registered* (findings register per vertical — coverage-map R-10), not patched. The only repo mutations are under `qualification/`, the findings registers, and Gate J canary seed/removal (seeded and removed within the same session, diff-proven in Phase 3).
6. **R13 semantics respected:** `FAIL(1)` fails; `BLOCKED(2)` passes CI but is **not** a qualification PASS — it is a NOT-VERIFIED/BLOCKED row with the blocking reason recorded.
7. **Synthetic data only. Zero production writes.** Staging writes only under a completed `docs/audit/.../authorization.md` (see §10 stop-and-ask). Dates from `date -u`, monotonic.
8. **Artifacts:** `qualification/artifacts/<gate>-<NN>-<slug>.log|md|json`, indexed in the gate's section and in the final report. Canary evidence under `qualification/artifacts/J-*`.
9. **Register discipline:** health findings reconcile against `docs/audit/health-vertical/defects.md` v1.2. Construction/Manufacturing/Retail/Core findings go into lightweight per-vertical registers created at first finding (`qualification/findings-<vertical>.md`), each headed with target commit + date, following the `defects.md` severity rubric (patient safety > financial integrity > security/privacy > operational).

## 2. Three-tier architecture (aligned to `docs/audit/health-vertical/test-plan.md` prior art — extended, not rebuilt)

- **T1** default unit/fixed-defect suite (`npm test`, 394 files) — re-run at the start of each gate session as a regression canary baseline (fast, proves the tree is still green before gate work).
- **T2** fail-for-right-reason contracts (`verify-excluded-audit-failures.mjs`, `tests/ci/*`) — re-run in gate sessions that touch CI/test infrastructure.
- **T3** live release suite (`tests/release`, embedded PG + Chromium) — the qualification workhorse; per-PR healthcare subset (T3a) and nightly full matrix (T3b) inform but do not replace gate execution. **Historical spec-count reconciliation (housekeeping 9(b)):** at that checkpoint `tests/release/` held **51** `*.test.ts` specs = **43** default-R13-runner specs (each mapped in `gate.mjs`; all files present) + **8** `healthcare-*` live specs **excluded** from the default runner by `run.mjs`. **Current inventory update:** 59 specs = 48 default-runner specs plus 11 excluded `healthcare-*` specs; the new default-runner entries include the controlled legacy adapter, Core branch contract, Construction journey, MFG exception evidence, and POS return evidence.
- **Originally dormant assets** (`tests/database/*`, `tests/retail/retail-scenario.ts`) — repurposed into executed gate checks where indicated (coverage-map §4). Repurposing = adding execution, never deleting/skipping. **Execution scope (binding, Phase-1 approval amendment):** `tests/retail/retail-scenario.ts` executes in **Gate A** (A.1); **all 21** `tests/database` specs execute locally for evidence, each triaged **product-defect vs stale-test**. **Post-D refresh 2026-12-04:** 13 are PASS, 7 are ordinary release BLOCKED, and `workflow_accounting.test.js` is a strict CORE-005 expected failure (all 21 are executed; no generic fallback duplicates). NV-05 stays OPEN because its convergence scenario needs a current-contract port, and CORE-005 remains OPEN for the fresh-replay audit writer/verifier divergence. Post-D R13 aggregation is 1103 PASS / 0 FAIL / 47 BLOCKED (exit 2), and the scheduled nightly compares that known set with a committed allowlist (`qualification/artifacts/R7-release-session2-post-d-aggregation.json`; `qualification/legacy-database-porting-triage.md`). **CI wiring does not turn BLOCKED into a qualification PASS.**

---

## 3. Gate definitions & plans

### Gate A — Functional journeys (per vertical) + negative controls
**Objective:** prove each vertical's mandated journey end-to-end on a live engine, plus illegal-transition/negative/void-cancel-refund/period-lock/numbering-gap checks.
**Journeys (verbatim from engagement):**
- **Core:** finance/approval backbone — invoice→approval→period-close→reversal; payroll cycle; bank reconciliation; cash deposits.
- **Construction:** bid→project→budget→progress cert→retention→invoice→payment.
- **Manufacturing:** MRP→WO→issue→return→finish→stock→COGS.
- **Retail/POS:** sale→held order→correction/approval→return→reconciliation→Z-report.
- **Health:** committed Section-4 journey (RECON-01) + full visit flow incl. the fixed P0 paths (queue→triage→vitals→consult→bill→finalize-and-pay; dispense→COGS; ADT; insurance settle).

| Check | Plan | Existing assets | New work |
| :-- | :-- | :-- | :-- |
| A.1 journey chains | Execute each vertical's chain on embedded PG with `SET LOCAL ROLE` + JWT-claim shims; assert DB truth (tables/rows/journals/stock/numbering) after every step | construction-*, manufacturing-*, r06/r07/r08/r093, healthcare-* | Wire `tests/retail/retail-scenario.ts` (**executes in this gate's session — binding amendment**); construction progress-cert→retention→invoice→payment E2E; mfg **COGS** live leg; POS **held-order** live leg |
| A.2 illegal transitions | Assert refusals: unauthorized status jumps, wrong-role writes, closed-period posts, duplicate/absent sequencing | `MFG.WO.*` negatives, DEF-02b trigger, `pl-period-approval`, `uq_*` guards | Matrix per vertical (which transitions must 42501/23505/23P01) |
| A.3 negative/void/cancel/refund | Void & refund paths reverse GL + stock exactly (no orphans, no float drift) | `refund|void|cancel` hits across 24 specs; r07-corrections | Per-vertical refund→GL/stock reversal tie-out |
| A.4 period-lock | Dated financial rows immutable when books closed | `pl-period-approval`, `trg_aa_period_lock`, DEF-04a | Cross-vertical lock matrix |
| A.5 numbering gaps | Sequence integrity under concurrency: no gaps/dupes on invoice/transfer/WO/visit/claim numbers | healthcare-sequence-rpcs, DEF-16/17 | Numbering-gap probes for construction/mfg/POS sequences |
**Entry:** baseline GREEN; T1 re-run green. **Exit:** every vertical's chain PASS on live engine + all negative controls refuse correctly; findings registered. **NV:** none expected (all local-executable). **Dependencies:** J canaries live (so A's green is trustworthy).

### Gate B — Money representation & GL integrity
**Objective:** no binary-float money anywhere (MON-01 class); live GL invariants hold; tie-outs exact; property tests ≥500 iterations.
| Check | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| B.1 float audit | Static sweep of money paths per vertical for `number` arithmetic on currency (vs `money.ts` minor-unit/BigInt); any hit = finding (MON-01 class) | `money.ts`, `healthcare/money.ts` (WP-13 FIXED) | Sweep construction costing/valuation, mfg costing, POS pricing/tax, payroll, billing |
| B.2 property tests | Randomized allocation/rounding property tests to **≥500 iterations** per money path | 400+ existing (`money.test.ts`, insurance, doctorFee) | Extend to ≥500; cover non-healthcare allocators |
| B.3 live GL invariants | On embedded PG: debits=credits per journal; AR/AP subledger↔GL tie; stock valuation↔COGS; period boundaries | `r05-finance`, `r093-reconciliation`, `trial-balance-report`, `database.test` | Per-vertical tie-out battery; post-journey GL state from Gate A chains |
| B.4 tax correctness | Effective-dated `tax_configurations` resolve per code; no hardcoded rates outside configured mode | `tax.ts` DEF-19, `tax-configurations.test` | Hardcoded-rate hunt (DEF-19 class) across all verticals |
| B.5 reviewed local BLOCKED probes | Execute the locally feasible money/stock records without inventing a product contract: `BILLING.SERVER-QUOTA` only after its canonical entitlement command is approved; `R06.POS.STOCK.CONCURRENT` using the existing true two-connection fixture; and the five financial legacy ports (`PHASE10-REMEDIATION`, `POST-FINANCIAL-JOURNAL-SOURCE-UUID`, `POSTING-INTEGRITY-MIGRATIONS`, `RPC-RECONSTRUCTION`, `VIEW-RECONSTRUCTION`) | embedded PG, `r06-concurrent-2c`, controlled legacy runner | Fresh evidence and deliberate current-contract ports; the scheduled work does not remove a nightly allowlist row without reviewed evidence |
**Exit:** zero float findings or all registered as P0/P1 with evidence; invariants hold on live engine; ≥500-iter property tests green. **NV:** none (local). **Risk:** R-03. Full 47-ID feasibility inventory and schedule: `qualification/blocked-probe-local-feasibility.md`.

### Gate C — Constraints, orphans, atomicity, races, migration identity
**Objective:** all **188** public tables audited for constraints/orphans; fault-injected operations are atomic; platform-wide dual-connection race battery; repo replay == staging catalog **by `regprocedure` identity**.
| Check | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| C.1 constraint/orphan audit | Systematic catalog audit over 188 tables: FK orphans, CHECK coverage, uniqueness guards, `TRUNCATE` grants (register §4 baseline: 0 grants) | DEF-14 reconciliation, historical `tests/database/*` corpus | Full 188-table sweep script + evidence; all 21 historical `tests/database` specs execute through the controlled local adapter: **13 PASS / 7 ordinary release BLOCKED / 1 strict CORE-005 expected failure** (`qualification/legacy-database-porting-triage.md`). The post-D R13 summary confirms no generic fallback and 47 total release BLOCKED records (`R7-release-session2-post-d-aggregation.json`). **NV-05 stays OPEN** pending its current-contract convergence port, and **CORE-005 stays OPEN** pending audit writer/verifier reconciliation. |
| C.2 fault-injection atomicity | Inject failures mid-operation (GL post fails, stock update fails, RPC raises) → assert whole-op rollback, no partial state | DEF-04a/04d/04e atomic RPCs, ADT atomicity | Fault-injection battery per vertical (esp. construction/mfg/POS legs missing from healthcare program) |
| C.3 race battery | **Dual-connection** concurrent probes (two PG clients, `beginAsRole`/`createSecondClient` already in `database.mjs`) across booking/invoicing/stock/sequence/bed/slot resources | healthcare races 5a–5d, `r06-concurrent-2c`, `uq_invoices_visit_id_active`, `uq_active_bed_allocation` | Extend battery to construction/mfg/POS/core resources (platform-wide) |
| C.4 migration replay identity | Replay all 239 repo migrations on disposable PG; compare function/index/constraint/policy identity vs **staging catalog snapshot** by `regprocedure`+signature — **never counts/hashes** (2 convergent rewrites; 6 MCP-only staging versions; 8 repo-unapplied) | `database.test.ts`, convergence harness (**executed BLOCKED; current-contract port pending**), `schema-drift.yml`, `capture-staging-schema.yml` | Staging read-only catalog capture + identity diff; port `construction_projects_convergence.test.js` |
**Exit:** audit complete over 188 tables with zero unexplained orphans; all injected faults atomic; race battery green or findings registered; identity diff explained row-by-row. **NV:** staging-side reads only (no writes) — allowed read-only; WS/realtime not in scope here. **Risk:** R-05, R-06.

### Gate D — Data protection & access control (elevated, ordered D1→D9)
**Objective:** prove no PHI/financial data is exposed to an unauthorized principal through any layer. **Any confirmed exposure = automatic RED** (release owner cannot waive; security owner may waive only in writing + remediation evidence).
| Sub-gate | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| **D1 classification inventory** *(prerequisite — runs first)* | Inventory every table/column by sensitivity (PHI, financial, credentials, PII, operational) across 188 tables; output `qualification/artifacts/D1-classification-inventory.*` | healthcare 24-table PHI set (DEF-12/14) | Full-platform inventory; feeds D2–D9 scope |
| D2 storage layer | RLS enabled+forced where required; column-level grants; `SECURITY DEFINER` functions have pinned `search_path`; RPC `EXECUTE` grants audited (no `PUBLIC`/`anon` on PHI/GL mutators) | DEF-02a/02b/14/16, `healthcare-rbac-rls`, `payroll-rls`, `r01-security`, `r04-roles`, dormant `rls_security` | Sweep all 188 tables + all `SECURITY DEFINER` funcs; grant audit |
| D3 API layer | Over-fetch (SELECT * / missing column filters), IDOR (cross-tenant/cross-branch object access by id), error payloads leaking PHI/SQL | `r01-security`, DEF-03 branch isolation | Live PostgREST-shaped probes on stub where possible; **cloud PostgREST = NV-04** |
| D4 client persistence | Every channel: localStorage/IndexedDB/CacheStorage/SW precache; **outbound links `wa.me`/`sms:`/`mailto:` must carry no PHI** | DEF-05 (NetworkOnly PHI), DEF-06b (PHI-free links), `cacheWipe`, `swApiCachePolicy`, Chromium harness | Audit per vertical (construction/mfg/POS docs & notifications), all outbound link builders |
| D5 logs & telemetry | No PHI/credentials/secrets in console/log payloads, AI context, telemetry | DEF-08 (AI context), `_redact_healthcare_audit_phi` | Sweep log/telemetry/AI-context builders platform-wide |
| D6 buckets & signed URLs | Storage bucket policies; signed-URL scope/expiry; no PHI in URLs | healthcare signed-consultation lock | Bucket inventory + policy audit (local catalog; cloud buckets = NV) |
| D7 realtime/async | Publication contents vs classification; RLS-filtered broadcasts; offline queue persistence | DEF-18a publication DDL, DEF-11 client | Local publication audit; **live WS = NV-03** |
| D8 access governance | Read-access audit paths; **export ≠ read** (export permissions don't imply UI read and vice versa); role matrix | DEF-02 role matrix, DSR export, `r04-roles` | Export-surface audit per vertical |
| D9 backups/exports | Backup contents vs classification (no over-inclusion); export encryption/PII handling; restore parity | DEF-12 24-table backup, `verify-backup.sh`, `healthcare-backup-restore-drill` | Extend backup inventory to all verticals' sensitive tables |
| D2/D4/D6 reviewed local BLOCKED probes | Execute the local access-control/browser-storage worklist: all eight `BRANCH.*`; `LEGACY.PORT.RLS-SECURITY`; `PRIV.MEMBERSHIP`; `PRIV.PROFILE`; `TENANT.A.storage`; `TENANT.B.storage`; and `OFFLINE.{ACTOR-BINDING,BROWSER,CONFLICT,MULTITAB}`. ACL/contract prerequisites must be recorded least-privilege; no grant-all bootstrap or invented conflict policy. | embedded PG RLS fixture, controlled legacy runner, real Chromium/service-worker harness | Fresh evidence for each record; scheduled work does not turn an unresolved row into PASS or remove its nightly allowlist entry without review |
**Entry:** D1 complete. **Exit:** D2–D9 each PASS/FAIL/NOT-VERIFIED with artifacts; any confirmed exposure → automatic RED + INCIDENT-style record + immediate principal notification. **NV:** NV-03 (Realtime), NV-04 (PostgREST cloud), cloud bucket policies. **Risk:** R-01. Full 47-ID feasibility inventory and schedule: `qualification/blocked-probe-local-feasibility.md`.

### Gate E — Compliance (Malawi)
**Objective:** tax per code, legal invoice fields, data-protection mapping, retention, accessibility, timezone.
| Check | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| E.1 tax & rates | Malawi tax treatment per `tax_configurations` codes; hardcoded-rate hunt (DEF-19 class) across all verticals; `MEDICAL_TAX_RATE=0` exempt path intact | `tax.ts`, `tax-configurations.test`, B.4 results | Non-healthcare rate hunt |
| E.2 invoice legal fields | Statutory invoice fields present/immutable where required (numbers, dates, tax IDs) | invoice schemas | Field-level audit per vertical |
| E.3 data protection & retention | Malawi data-protection mapping (collection/purpose/retention/deletion); DSR paths; retention vs backup | healthcare DSR/backup | Platform-wide mapping doc + retention audit |
| E.4 WCAG 2.1 AA | 10 core screens **per vertical** (50 total) assessed with an a11y engine | none (**tooling ABSENT**) | Install axe-core (or equivalent) at execution time against built `dist/` + Chromium; **no network-scanning services**; record per-screen results |
| E.5 timezone | Malawi UTC+2, no DST: date boundaries, period locks, shift/day rollovers computed correctly | `DAY`/date handling in retail-scenario | Rollover probes at midnight UTC+2 boundaries |
**Exit:** E.1–E.5 with artifacts; WCAG failures registered (severity per rubric — accessibility is operational/other unless safety-critical). **NV:** any screen that cannot be rendered headlessly. **Risk:** R-07. **Stop-and-ask:** none new; tooling install is `--no-save` or dev-dep with principal OK.

### Gate F — Performance & capacity
**Objective:** latency/throughput/capacity within owner-defined budgets.
**Blocked:** requires **Gate F volumes & budgets** (stop-and-ask §10.1) and confirmation of Malawi timezone assumptions. Plan skeleton: per-vertical seed volumes (transactions/day, rows, concurrent users), p50/p95/p99 latency budgets, capacity headroom (188-table growth, index bloat), report generation times (trial balance, Z-report), offline-sync payload sizes. **No benchmark numbers may be invented** — budgets come from the principal. Until inputs arrive: gate = NOT STARTED (not FAIL, not PASS).

### Gate G — Reliability
**Objective:** failure injection, per-vertical backup/restore, rollback rehearsal, swallowed-error sweep.
| Check | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| G.1 failure injection | Kill mid-operation (RPC error, constraint violation, connection drop) → no partial state, retry-safe | C.2 results reused | Per-vertical legs |
| G.2 backup/restore drill | **Per vertical** (not just healthcare): export→restore→parity on disposable PG | healthcare drill, `verify-backup.sh`, `backup-verify.yml` (workflow_dispatch — staging/prod, needs authorization) | Extend drill to construction/mfg/POS/core sensitive tables (from D1/D9) |
| G.3 rollback rehearsal | Deploy-rollback path: migration down/repair, frontend version gate | `deploy.yml` verify-migration-target, `verify-frontend-version.sh`, `deployFrontendGate.test` | Local rehearsal of repair/rollback SQL paths |
| G.4 swallowed-error sweep | Static+dynamic sweep for `catch {}`/`console.warn`-and-continue on money/PHI/stock paths | DEF-04a/04d precedent (healthcare) | Platform-wide sweep; each hit registered |
**NV/stop-and-ask:** staging-side drill execution requires **authorization.md** (§10.2); local drills need none. **Risk:** R-09.

### Gate H — Interoperability & contracts
**Objective:** Edge functions, webhooks, and external contracts behave per specification.
| Check | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| H.1 Edge contracts | Invoke each function via `edge-loader` shims with contract-shaped inputs; assert response/error contracts | `edge.test.ts`, `edge-catalog.ts`, `tests/ci/edge-function-deploy` | Contract table per function; **shim fidelity caveat** |
| H.2 webhooks | paychangu/webhook-dispatcher signature & replay behavior (shim-level) | edge catalog | Payload/verification tests |
| H.3 AI boundary | Authorization + context-boundary checks | `r03-ai` | Extend to all AI entry points |
| H.4 DB API surface | `public_api_table_convergence`, RPC exposure surface | dormant spec | Port into executed suite |
**Exit:** contracts PASS at shim level; **live runtime (NV-01/NV-02) rows = NOT VERIFIED** with the disposable-cloud-stack recommendation restated. **Risk:** R-09.

### Gate I — Cross-vertical tenant & migration regression
**Objective:** one tenant spanning verticals behaves correctly; migrations don't regress; out-of-band config detected.
| Check | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| I.1 multi-vertical tenant | Single business with construction+mfg+POS+healthcare data: isolation, shared GL, cross-vertical reporting | DEF-03 branch isolation, `ic-containment`, `business-operating-model-audit` | **Shape unconfirmed (§10.3)** — build once principal confirms tenant shape |
| I.2 before/after migration regression | Run Gate A journey smoke before & after full replay; catalog identity diff (C.4) | `database.test`, convergence harness | Wire regression pair |
| I.3 out-of-band config sweep | **Read-only** comparison of repo config vs live (staging/prod) settings: RLS flags, grants, publications, `site_url`, SMTP, tax config | `schema-drift.yml`, `capture-staging-schema.yml`, `migration-forensics.yml` patterns | Read-only sweep script + evidence; **zero writes** |
**Risk:** R-05. **NV:** cloud-side reads only.

### Gate J — Canary validation of the test system (meta-gate)
**Objective:** prove the qualification harness itself fails when it should. **A silently-passing canary invalidates the gate it was meant to protect.**
**Design (8 canaries — amended per Phase-1 approval: **one per defect class, each run alongside its owning gate, not per-check**; each seeded then removed within the session, diff-proven):**
1. **J1 RLS canary:** temporarily drop one healthcare RLS policy in a *disposable* replay → existing rbac-rls checks must FAIL; restore → green.
2. **J2 constraint canary:** temporarily drop `uq_invoices_visit_id_active` in disposable replay → race-5c check must FAIL; restore.
3. **J3 money canary:** inject a float-multiply in a test-local copy of an allocator → property tests must FAIL; restore.
4. **J4 sequence canary:** disable a sequence RPC's auth guard in disposable replay → sequence-rpcs check must FAIL; restore.
5. **J5 PWA/PHI canary:** serve a caching header for a PHI path in the stub → Chromium PHI probe must FAIL; restore.
6. **J6 evidence canary:** corrupt one evidence-writer output → `run.mjs`/gate consumer must report MISSING/BLOCKED, not silent green.
7. **J7 fail-open canary:** in a test-local copy, make one money-path error handler swallow a raised RPC error (WP-20 `isRpcMissingError` shape) → G.4 swallowed-error sweep and the B.3 tie-out must FAIL; restore → green.
8. **J8 schema-drift canary:** temporarily alter one migration's DDL in the working tree → `generate-db-types.mjs --check` (and the C.4 identity diff) must FAIL; restore → green.

| Canary | Defect class (register evidence) | Owning gate (runs in that session) |
| :-- | :-- | :-- |
| J1 | RLS/ACL escalation (DEF-02, DEF-14, DEF-16) | **A** (A.2 illegal transitions; re-verified at D2) |
| J2 | Constraint/race uniqueness (DEF-17, `uq_*` guards) | **C** (C.3 race battery) |
| J3 | Money float/rounding (MON-01) | **B** (B.1–B.3) |
| J4 | Sequence/numbering authority (DEF-16) | **A** (A.5 numbering gaps) |
| J5 | PHI cache/outbound links (DEF-05, DEF-06b) | **D** (D4 client persistence) |
| J6 | Evidence-harness silent pass (BLOCKED(2) mechanism; CORE-001) | **K** (K2) |
| J7 | Fail-open/swallowed errors (WP-20, DEF-04a, ENV-SMTP-01) | **G** (G.4) |
| J8 | Schema drift/typed contracts (DEF-07, DEF-08, WP-01) | **C** (C.4) |

**Execution:** each canary runs **alongside its owning gate** (Gate A therefore runs J1+J4 so its verdict is canary-backed); every canary session ends with `git status`/diff proof that the tree is back to pristine (canary seed removal verified). Gate J's own session re-verifies the full battery and performs the fail-for-right-reason meta-review. **Risk:** R-12. **Entry:** a gate's verdict is accepted only when the canaries owning its exercised defect classes have run in-session.

### Gate K — Secrets, credentials, auth & repo hygiene
**Objective:** no live secrets anywhere; auth surfaces hardened; repo clean.
| Check | Plan | Existing | New |
| :-- | :-- | :-- | :-- |
| **K1 git-history secrets scan (FIRST)** | Scan **full history** (not just HEAD) with an installed scanner (gitleaks/trufflehog — both ABSENT; install `--no-save` or principal-approved alternative; history depth: fetch full clone if shallow blocks it). **Any live credential = INCIDENT: record in waiver-ledger + notify principal + rotation required — this is not a gate failure and must not be handled as one** | none | Install + run; evidence to `qualification/artifacts/K1-*`; if scanner cannot run → K1 = NOT VERIFIED (critical), principal notified |
| K2 working-tree & config hygiene | No secrets in tracked files/env examples/CI vars; `.gitignore` correct (Phase 0 found & fixed artifact tracking) | Phase 0 evidence | Sweep |
| K3 auth surfaces | JWT claim handling, role escalation paths, session/claim refresh behavior at DB level | `r01-security`, `r04-roles`, `usePermissions` tests, DEF-16 | Escalation probe battery (anon/authenticated/service_role spoofing via claims) |
| K4 repo hygiene | No committed artifacts/evidence leaks; branch/PR state clean | Phase 0 | Verify |
**Risk:** R-02. **Order: K1 executes before Gates A–J verdicts are accepted** (a leak invalidates the trust basis of everything else).

---

## 4. Sequencing & dependencies

```
Session order (one gate per session):
  K1 (secrets scan FIRST — trust basis)
   → A (journeys; wires dormant retail; produces GL state for B)
   → B (money/GL; reuses A chains)
   → C (constraints/races/migration identity; reuses A+B fault legs)
   → D (D1 inventory FIRST → D2…D9; reuses C catalog work)
   → E (compliance; reuses B tax results, D classification)
   → F (performance — BLOCKED on placeholders; may slot anywhere inputs allow)
   → G (reliability; reuses C fault injection + D9 inventory)
   → H (interop; independent)
   → I (cross-vertical; reuses C identity diff + A journeys)
   → J (canary meta-session — the 8 canaries already ran alongside their owning gates per amendment; J re-verifies the battery + fail-for-right-reason meta-review)
   → K (full gate: K1 first if not already done; K2–K4 close)
   → Phase 3 vetting → Phase 4 report
```
- **J is not a one-and-done:** its canaries execute alongside each gate so every PASS is canary-backed.
- **K1 runs first** (before A) because a live-credential INCIDENT changes the engagement's footing.
- **D1 before D2–D9** (classification is the scope source). **C.4 before I.2** (identity baseline).
- **SEQUENCING AMENDMENT 2026-12-04 (principal directive, after Gate A + reclassification):** **Gate B is deferred; the next gate session is Gate D, starting at D1.** The default order above remains the plan of record for everything after D (…→ E → F → G → H → I → J → K → Phase 3 → Phase 4); B slots back in when the release owner reschedules it. Per-vertical verdicts of record live in `qualification/gate-a-reclassification.md` (superseding `gate-a.md` §6's single verdict per directive).

## 5. Evidence & artifact conventions

- Paths: `qualification/artifacts/<gate>-<NN>-<slug>.<ext>` (e.g., `A-01-construction-chain.log`).
- Every gate session appends an **evidence table** (check-level) to `qualification/gate-<letter>.md` and registers defects/NOT-VERIFIEDs the same session.
- Raw suite output retained (sanitized — no PHI, no secrets); evidence-writer JSON from `run.mjs` copied under artifacts when a gate consumes release-suite results.
- Dates: `date -u` at session start and end; monotonic within and across sessions.

## 6. Findings & waiver handling

- New defects → per-vertical findings register (health → existing `defects.md` v1.2 only with principal approval for amendments; amendments follow the v1.2 changelog pattern). Per-vertical registers (`qualification/findings-<vertical>.md`, created at first finding) carry, at minimum: **ID, severity (locked rubric), status, evidence pointer, WP mapping** (binding, Phase-1 approval).
- Severity per locked rubric: **patient safety > financial integrity > security/privacy > operational/other**.
- Waivers: **request → principal routes to named owner → written authorization → ledger Part 1 row (EFFECTIVE)**. The agent never grants, implies, or self-approves a waiver. P0 and Gate D RED are non-waivable by the release owner; Gate D RED waivable only by the security owner with remediation evidence.
- NOT-VERIFIED items → ledger Part 2 with reason + closing runtime; restated in the Phase 4 report.

## 7. Phase 3 vetting (preview — executes after Gate K)

1. **Fail-for-right-reason review:** every FAIL/BLOCKED row traced to a genuine defect/blocker, not test fragility.
2. **10% false-green re-execution:** randomly re-execute ≥10% of PASS checks in fresh processes; any discrepancy invalidates the gate.
3. **Repo diff proof:** `git diff` across the whole engagement proves no product test/config was weakened, skipped, deleted, or silently modified (qualification artifacts, findings registers, Gate J canary seed-removal only).
4. **Register sync:** all findings registered; ledger consistent with gate evidence; stale figures re-checked.

## 8. Phase 4 report (preview)

`qualification/qualification-report.md`: scorecard 0–5 per gate × vertical; one-line GREEN/RED verdict; NOT-VERIFIED/waiver ledger reproduction (incl. Roles-of-Record header verbatim); **"What a GREEN verdict does NOT prove"** paragraph; top-10 risks; artifact index.

---

## 9. What this plan does NOT do

- Does not execute any gate (Phase 2, one per session, after approval).
- Does not modify product code, tests, migrations, or CI (Phase 0–1 changes are `qualification/` + register re-anchor only).
- Does not invent performance budgets, tenant shapes, or compliance interpretations — those are stop-and-ask items below.
- Does not treat CI green, BLOCKED(2), or shim-only results as qualification PASS.

## 10. Stop-and-ask placeholders (principal input required)

| # | Item | Blocks | Status |
| :- | :-- | :-- | :-- |
| 10.1 | **Gate F volumes & latency/capacity budgets** + confirmation of Malawi timezone assumptions (UTC+2, no DST) | Gate F (numbers cannot be invented) | **OPEN** |
| 10.2 | **Staging-write `authorization.md` signatory + window** (only if G.2/I.3 need staging-side execution; local-only execution avoids this) | Gate G staging legs, Gate I staging reads-with-write | **OPEN** (local-only path available as fallback) |
| 10.3 | **Multi-vertical tenant shape** for Gate I.1 (one business row with all four verticals' data? which roles span?) | Gate I.1 | **OPEN** |
| 10.4 | WCAG tooling install approval (axe-core dev-dep or `--no-save`) + the **10 core screens per vertical** list (or approval to select them from each vertical's routes) | Gate E.4 | **OPEN** |
| 10.5 | K1 scanner install approval (gitleaks/trufflehog binary or approved alternative) | Gate K1 | **OPEN** |
| ~~10.6~~ | ~~Target commit~~ / ~~Release owner~~ / ~~Register drift~~ | — | **RESOLVED** (Phase 0; `7c6731d`; Alexander Gremu; register v1.2) |

---

*Phase 1 stops here. On approval, Phase 2 begins with **K1 (secrets scan)** then **Gate A** — one gate per session, evidence table per check, fail closed.*
