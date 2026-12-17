# Gate A — Reclassification (per-vertical verdicts)

| | |
| :-- | :-- |
| **Document** | Reclassification of Gate A per principal directive 2026-12-04 (UTC). **Supersedes the single overall verdict in `gate-a.md` §6**; `gate-a.md` remains the as-executed record. |
| **Repo state** | `arena/863f6b60-ledgr-react`; repair commit follows `284199b` (fixture repair, isolated); this document + evidence in the subsequent qualification commit. |
| **Engines** | embedded PostgreSQL 17.10, 239-migration replay, node v22.22.3; T1 = Vitest 394-file default suite. Local-only; synthetic data; zero production writes. |
| **Basis** | Executed evidence A-00…A-06 (artifact index in `gate-a.md` §7 + this document), register files, migration catalog, git history. |

> **Redaction note (2026-12-17):** the Vercel team slug quoted in §10 (the main → production deploy question) is redacted as `<VERCEL_TEAM_SLUG>`. No substitute hostname is implied — the recorded pre-flight value is otherwise unchanged, and the redacted value remains in public Git history.

## Verdict summary (per vertical — no single overall verdict)

**ROUND 2 (2026-12-04, principal's 9-item directive):** Retail and Construction accepted as NOT VERIFIED at round 1; **Health and Core GREEN withdrawn pending evidence** — now supplied in §11. Health is **downgraded to NOT VERIFIED (P0 blocker)** per item 3 (DEF-12 recovery stays an open P0 until a human production restore drill). Retail **moves to GREEN (local scope)** via the approved RETAIL-002 option (a). Core stays GREEN, now labelled *local scope* with the 33 BLOCKED checks enumerated by workflow (§11.5). Manufacturing's N-of-M answer: **7/7** (§11.5).

**ROUND 5 (2026-12-04, principal's 5-item directive — LIVE VERDICT SUPERSEDES EVERY LINE ABOVE):**
1. **Core → 🟡 NOT VERIFIED**, pending the principal's branch-isolation decision (CORE-002/NV-10 registered in `findings-core.md`; R4-F1…R4-F5 open there, incl. R4-F3 **P0**).
2. **Every remaining GREEN is relabeled:** the verdict below holds **on the repo-built database only; production is not equivalent** (round-4 §3 out-of-band estate — 15 prod-only tables, 10 prod-only trigger functions, stale overloads — is unreconciled; until it is, no GREEN extends to the live clouds).
3. Retail keeps its vertical verdict with that caveat; Manufacturing is **GREEN (local scope)** after the Session-2 MFG-001 repository remediation; Health and Construction are unchanged (NOT VERIFIED).

| **Vertical** | **Verdict** | **Basis (one line)** |
| :-- | :-: | :-- |
| **Core** | 🟡 **NOT VERIFIED** *(round 5; was GREEN local scope)* | Round-5 item 4: verdict keyed off **CORE-002** (cross-branch isolation family unproven — NV-10 as a finding) pending the principal's branch-isolation decision; **R4-F3 (P0)** open in `findings-core.md` in parallel. Prior executed PASS evidence (0 FAIL in 1049 R13 checks) stands as recorded; it was repo-built-database evidence. |
| **Construction** | 🟢 **GREEN** *(local scope — repo-built database only; production not equivalent)* | Round 2 (2026-12-04 follow-up session): NV-09 **CLOSED** — the mandated progress-certificate → retention → invoice → payment chain is executed as an 11-outcome E2E probe on embedded PG 17.10 at HEAD (`tests/release/construction-nv09-journey.test.ts`; 11/11 PASS deterministic + inside the full suite, `R7-release-suite-nv09-journey.log`). Procurement/GRN/issue/BOQ/branch-scope legs remain PASS as recorded; CPA family stays migration-convergence evidence. |
| **Manufacturing** | 🟢 **GREEN (local scope)** *(repo-built database only; production not equivalent)* | **7/7 mandated workflows** (MRP→WO→issue→return→finish→stock→COGS) have executed local evidence (§11.5). Session 2 closes MFG-001 in the repository: above-net-consumed returns refuse `22023` before writes and the component/work-order locks serialize concurrent returns. Real PostgreSQL 17 result: **15/15** default and **15/15** live-UUID; current cost basis and UI key posture remain recorded in §11.5a. |
| **Retail/POS** | 🟢 **GREEN** *(local scope — repo-built database only; production not equivalent)* | Round 2: RETAIL-002 **option (a) approved by the principal** — SQLSTATE + zero-write assertions (no message text) in isolated commit `fc8d200`; full re-run **16/16 PASS, exit 0** (`A-07-retail-scenario-option-a.log`). RETAIL-001 + RETAIL-002 CLOSED; NV-07 CLOSED. Supersedes round 1's NOT VERIFIED per the approved option. CI wiring remains a post-qual WP. Round-5 caveat as on Manufacturing. |
| **Health** | 🟡 **NOT VERIFIED** *(P0 blocker)* | Round-2 correction (item 3): **DEF-12 recovery stays an OPEN P0 until the production restore drill is done by a human** — the round-1 "no open P0" claim is **withdrawn** (§11.3). Carried: 3 decision-pending rows (HEALTH-001..003, §11.2); P1 ops items (DEF-18b, ENV-SMTP-01 — WP-19b); WP-20; NV-08. Executed evidence remains as recorded (24/24 journey specs + RECON-01 + H01–H06) but the open P0 blocks the verdict (Part 3 rule 2). |

---

## 1. Coverage table per vertical (required workflows × executed × mode × role × layer)

**Layer legend:** `SQL` = RPC/table-level against embedded PG with `SET ROLE` + JWT-claim simulation; `service code` = real client TypeScript builders executed in-process; `UI` = browser-rendered. **No Gate A evidence ran through a UI** (Chromium PWA harness = Phase 0 baseline / T3b nightly, not Gate A). T1 unit suites exercise service code against mocks, not the live engine — counted as T1, not T3.

**Mode legend:** `N` = normal path, `E` = exception/negative control, `C` = correction/void/cancel/refund/expiry/reversal.

### Core — finance/approval backbone

| Required workflow | Executed? | Mode | Role(s) used | Layer | Evidence |
| :-- | :-: | :-: | :-- | :-: | :-- |
| Invoice → approval | ✅ | N+E | owner, manager, accountant, auditor, viewer, non-member, anon, service_role | SQL | PL.APPROVAL.* (4: threshold/self-approval, second-person, forgery, POS-exempt), APPROVAL.JOURNAL-CHAIN-REJECT-RESUBMIT, R01 436 (privileged-write boundaries, 42501/55000) |
| Period close | ✅ | N+E | owner (close/reopen), manager, accountant | SQL | PL.PERIOD.CLOSE-AUTHORITY, CLOSED-WRITES-REFUSED, NO-DIRECT-WRITES, REOPEN-OWNER-ONLY, SETTLEMENT-ALLOWED; H04.INVOICE.PERIOD-AND-APPROVAL-POLICY |
| Reversal | ✅ | C | owner, manager | SQL | PL.PERIOD.REVERSAL-MARK-ALLOWED, R07 corrections (19), R05.FINANCE.CANCELLED-INVOICE-PAYMENT |
| Payroll cycle | ✅ | N+E | payroll-manager (create), non-payroll writer (denied) | SQL | PAYROLL.RLS.* (3: dedicated tiers, non-writer denied, manager create) |
| Bank reconciliation | ✅ | N+E | accountant, owner | SQL | R05.FINANCE.BANK-LINE-LOCK, DATA-UNCHANGED, JOURNAL-NUMBER-UNIQUENESS, NONEG-LINES; R093 offline reconciliation (19+2B) |
| Cash deposits | ✅ *(family-level)* | N | cashier, owner | SQL | CASH-FORECAST.ROLL-FORWARD/MEMBERSHIP/SCENARIO-RLS + R05 bank-line lock. **Granularity caveat:** no dedicated deposit-leg check was individually identified in this reclassification; coverage is family-level. |
| Supporting executed families | ✅ | N/E/C | (as per family) | SQL | R02 containment (22+13B), R09 cache (20), R10 quota (8), TAXCONFIG (7), TRIAL-BALANCE (3), FINANCE (4), BILLING (9+1B), EDGE (64), HARNESS (9), HARD (7), OFFLINE (7+4B), BUSINESS (4), DB (4), R13 (5) |

**Core BLOCKED (environmental, ≠ PASS):** 33 of the 40 (§6). All reasons recorded in `baseline.md` Addendum B + `A-02-r13-evidence.json`.

### Construction — bid → project → budget → progress cert → retention → invoice → payment

| Required workflow leg | Executed? | Mode | Role(s) used | Layer | Evidence |
| :-- | :-: | :-: | :-- | :-: | :-- |
| Bid/project/budget provisioning | ✅ | N | owner, manager | SQL | CPV (8: bootstrap authority, namespace, provisioning), BOQ (3: multi-level) |
| Procurement → GRN → issue | ✅ | N+E | purchasing_officer, warehouse_worker, manager, branch-scoped vs all-branch users | SQL | CP (17: PO authorizes-procurement-only, GRN classification/holds, concurrent-GRN idempotency, match no-double-post, issue→project-cost, IAS2/IAS21 cost derivation, UOM conversion-only, posting policy-gated, tenant/branch forgery, rollback atomicity) |
| Branch scoping | ✅ | E | assigned-scope users vs explicit all-branch role | SQL | CPB (12: branch read/write/SIR allowed-and-denied, cross-business, command-only writes) |
| **Progress certificate → retention → invoice → payment** | ❌ **NOT RUN** | — | — | — | **§4.** No live asset executes this business chain. CPA.EXISTING.FULL-PENDING-CHAIN / REFUSE-RETENTION-CHECK are **migration-convergence/schema-identity** checks (supplied-shape graph, constraint drop parity), not a business journey. Schema-level T1 unit coverage exists and is green (constructionValuationsMigration, paymentCertificatesMigration, constructionExistingSchemaConvergence — inside 394f/2768t), but T1 is not live-engine journey evidence. |

### Manufacturing — MRP → WO → issue → return → finish → stock → COGS

| Required workflow leg | Executed? | Mode | Role(s) used | Layer | Evidence |
| :-- | :-: | :-: | :-- | :-: | :-- |
| BOM / MRP / routing | ✅ | N+E | owner (manager-write), member (read) | SQL | MFG.EXECUTION.BOM-EXPLOSION.QUANTITY, ROUTING.ACTIVATE, RLS.MEMBER-READ-MANAGER-WRITE, manufacturing-bom/mrp suite (51 family, 0 FAIL) |
| WO lifecycle + atomicity | ✅ | N+E+C | owner | SQL | MFG.EXECUTION.RUN.ATOMIC-INVENTORY, RUN.ABORT, MFG.COA.WIP, MFG.DASH.* (12: metrics, WIP aging, tenant isolation, zero-safe) |
| Finish → stock (backflush) | ✅ | N | owner | SQL | Probe L2.1: BOM(steel×2@100 + bolt×4@50) → WO → release → complete: FG=10, steel=80, bolt=60, 2 balanced posted journals, `average_cost=400.0000000000000000` (A-03) |
| **Sale COGS tie (R-04)** | ✅ | N | mfg owner (entitlement), mfg cashier (sale) | **service code** (payload builders `buildPosSaleQueuePayload`/`buildPosSaleRpcPayload`) + SQL (posting) | Probe L2.2: **measured COGS = 400.00 (production cost); 999 purchase-price discriminator not taken**; 1141/5100 legs exact (A-03) |
| Cancel path | ✅ | C+E | owner | SQL | Probe L2.3: WO cancelled after release → status `cancelled`, **0 journals** (A-03) |

### Retail/POS — sale → held order → correction/approval → return → reconciliation → Z-report

| Required workflow leg | Executed? | Mode | Role(s) used | Layer | Evidence |
| :-- | :-: | :-: | :-- | :-: | :-- |
| Sale (normal, split tender, credit, no-shift) | ✅ | N | cashier, manager, owner | **service code** (payload builders) + SQL | Repaired scenario 1/1b/2/3/4 (A-06); R13 RET (15), POS (7), R06 (17+1B), R08 (22) |
| Held order (the R-04 gap) | ✅ | N+E+C | cashier, non-member (42501), anon (denied) | **service code** (L1.6 completion) + SQL | Probe L1.1–L1.7 (7/7): hold lands held (stock/journals untouched), idempotent replay, negatives 22023×3/42501×2/anon, list scoped, resume, completion → paid invoice + stock −2 + COGS 600, shift-close expiry trigger (A-03) |
| Correction/approval | ✅ | C+E | cashier (request), manager (authorize), owner (override), self-approval denied | SQL | R07 corrections (19); scenario 5/5b/6 (discount caps, single-use supervisor token, price-override refusal) (A-06) |
| Return / refund | ✅ | C | cashier (request), manager (authorize), cashier (self-approve denied), over-refund capped | SQL+service code | Scenario 9: refund approval → reversal → restock +1, 3 mirror journals, idempotent replay, cumulative-cap denial (A-06); R08 refund-drawer derivation |
| Void | ✅ | C | cashier, manager | SQL | Scenario 10: void → full reversal, restock, COGS mirror balances (7300/7300/7300), re-void refused (A-06) |
| Reconciliation | ✅ | N | cashier | SQL | R093 offline reconciliation (19+2B), OD branch deduction (15), R02 containment; scenario 11 Z-report variance=0 (A-06) |
| Z-report / shift close | ✅ | N | cashier | SQL | Scenario 11: tender breakdown exact (cash 3200 / airtel 500), expected_cash 14200, `Z-YYYY-N` number, variance 0, late-arrival append-only adjustment, close immutable (A-06) |
| Replay / idempotency | ⚠️ partial | N | cashier | service code + SQL | Scenario 8/12: replay + idempotent + single-movement assertions **PASS**; the trailing tamper-detection expectation **FAILS on message regex** (§3) — product still refuses (22023), message moved to the wrapper. |
| Cross-tenant guard | ⚠️ partial | E | non-member (FOREIGN) | SQL | Scenario "cross-tenant": product **still refuses** — but at the gated entry the denial is now **42501** (wrapper access check) where the stale expectation says 22023 (§3); the test aborts there, so the branch-location P0001 leg did not execute in this run. |

### Health — committed Section-4 journey + visit-flow P0 paths

| Required workflow leg | Executed? | Mode | Role(s) used | Layer | Evidence |
| :-- | :-: | :-: | :-- | :-: | :-- |
| RECON-01 (committed Section-4 journey) | ✅ | N | org owner, clinic A/B principals | service code (unit layer, T1) | Inside 394f/2768t at T1 re-run (A-00) + 23/23 promoted audit specs incl. RECON-01 |
| Queue → triage → vitals → consult → bill → finalize-and-pay (DB-level P0 paths) | ✅ *(DB level; not browser level)* | N+E | doctor, nurse, reception, billing_clerk, accountant, auditor, viewer, owner | SQL | healthcare-rbac-rls 9/9 (triage_write tier, stage transitions, 42501 for reception/billing_clerk), races 3/3 (slot single-winner, duplicate-invoice guard), WP-05 atomic finalize_and_pay RPC (DEF-04a-RPC audit spec green in T1) |
| Dispense → COGS | ✅ | N+E | pharmacist/nurse dispenser, non-dispenser denied | SQL | healthcare-dispense-stock 4/4 (A-05) |
| ADT (admit/transfer/discharge) | ✅ | N+E | ward nurse, clinician | SQL | healthcare-inpatient-adt 2/2 (A-05) |
| Insurance settle | ✅ | N | billing, HMO claim principal | SQL | healthcare-insurance-claims 1/1 (A-05) |
| Sequence RPCs (barcode/claim/admission) | ✅ | N+E | lab station writer, viewer (denied) | SQL | healthcare-sequence-rpcs 4/4 (A-05) + canary J4 (A-04) |
| Backup/restore drill | ✅ *(**local export/restore only** — see §9)* | N | service context | SQL | healthcare-backup-restore-drill 1/1 (A-05): 25 healthcare tables exported as JSON (modeling `dataBackupService.ts` + `verify-backup.sh` coverage), restored into a **second independent embedded PG**, 100% row-count/data parity. **Production restore drill: NOT RUN — human owner (NV-08).** |
| Hardening families | ✅ | N/E | per family | SQL | H01–H06 (17) in R13 |
| PWA PHI-cache spec | scoped out | — | — | — | `healthcare-pwa-phi-cache` (self-building vite+PAC harness) = data-protection surface → **Gate D/E**, documented not silently skipped |

---

## 2. (verdict summary above)

## 3. Retail — repair record, execution result, and the two adjudication points (directive item 2)

**Status: NOT VERIFIED** (per directive), pending adjudication of the two stale expectations below.

**Client-code confirmation (directive item 2, third sentence): CONFIRMED — no client code calls `post_pos_sale` directly.** The only runtime RPC call site in `src/` is `src/services/posSaleRpc.ts:132` → `client.rpc('post_pos_sale_plan_gated', args)`. Remaining bare-name hits in `src/` are comments (`PosCart.tsx:52`, `offline/db.ts`, `offline/payloads.ts`, `offline/reconciliation.ts`), the generated type surface (`database.generated.ts:15352` — the function still exists in the DB; only EXECUTE for `authenticated` was revoked), and test files reading migration source. No `supabase/functions/*` caller.

**Repair (separate isolated commit; assertions unchanged):**
1. *Drift 1* — `pos_terminals` insert now carries `code` (`'SCENARIO-TILL-1'`); column NOT NULL since `20261209000000_pos_registers_and_shifts.sql:15-31`.
2. *Drift 2* — all 7 sale call sites switched `post_pos_sale` → `post_pos_sale_plan_gated` (the product's gated client entry since `20261211000000_pos_phase_6e3.sql:336-398`); seed now sets `operating_models='RETAIL'` + `plan_tier='growth'` under the service_role claim (wrapper preconditions; `enforce_plan_tier_change` permits the raise).
3. **Assertion values untouched** — diff is 7 callee renames + 2 seed lines + comments; every `expect(...)` target, SQLSTATE, and regex is byte-identical (`git show` on the repair commit proves it).

**Execution (A-06, embedded PG, 239 migrations): 14/16 pass, exit 1.** All normal/correction scenarios green: cash sale, no-shift sale, multi-product, split tender, credit sale, discount caps + single-use supervisor token, price override, insufficient-stock safe-fail, refund (approval→reversal→restock→cap), void (full reversal + COGS mirror balance), Z-report (exact tenders, variance 0, immutability, late-arrival adjustment), final ledger integrity (every entry balances).

**The 2 failures — stale expectations against the wrapper's pre-validation (product refuses in both cases; observable behavior moved):**

| Test | Assertion (unchanged) | Actual via gated entry | Product behavior |
| :-- | :-- | :-- | :-- |
| scenario 8/12 (tamper) | `expectDenial(…, '22023', /mismatch/i)` | code **22023** ✓ but message = *"Tender amounts must equal the sale total exactly."* (wrapper pre-validation, `20261211000000:373-376`) — no `/mismatch/i` substring; the canonical path's own mismatch error is now shadowed | Tampered total **refused** (fail-closed); replay/idempotency assertions before it all PASS |
| cross-tenant guard | `expectDenial(…, '22023')` for non-member | code **42501** — wrapper's `can_operate_pos` access check fires before the canonical path's 22023 membership mismatch | Cross-tenant sale **refused** (fail-closed); test aborts here, so the branch-location `P0001` leg did not execute in this run |

**Adjudication required (principal):** updating these two expectations (regex → wrapper message; code 22023 → 42501) **would be an assertion change**, explicitly forbidden in this repair. Registered as **RETAIL-002** (P2, OPEN, `qualification/findings-retail.md`) — stale expectations vs the wrapper's pre-validation, fail-closed in both cases, no product defect claimed. Options: (a) approve the two expectation updates + re-run (closes NV-07, retail → PASS-eligible); (b) keep expectations as the audit's historical contract and record the divergence. **No product defect is claimed** — both behaviors are the wrapper's intended fail-closed design; the audit asset simply predates it. RETAIL-001 remains OPEN with this record appended.

**ROUND 2 RESOLUTION (2026-12-04):** the principal approved **option (a)** — assert SQLSTATE and atomicity (no sale, stock movement, or journal written), do not assert message text. Implemented in isolated commit `fc8d200` (old/new expectations verbatim in the commit message + §11.6); full re-run **16/16 PASS, exit 0** (`qualification/artifacts/A-07-retail-scenario-option-a.log`), including the branch-location `P0001` leg, which executed for the first time (it had been unreachable behind the stale 22023 expectation) and passed with its original assertion. RETAIL-001, RETAIL-002 → CLOSED; NV-07 → CLOSED; Retail verdict → **GREEN (local scope)**.

## 4. Construction — progress-certificate → retention → invoice → payment: **NOT RUN** (directive item 3) — ~~NOT RUN~~ **RUN 2026-12-04 (follow-up session): NV-09 CLOSED**

> **CLOSURE (2026-12-04):** the remediation path below was executed — `tests/release/construction-nv09-journey.test.ts`, 11 evidence outcomes (4 happy-path legs, 6 negative refusals, 1 five-block break-then-restore canary) on embedded PG 17.10 at HEAD: 11/11 PASS, deterministic across repeated runs and inside the full release suite (`1059 PASS / 1 FAIL [known CORE-003 R04] / 61 BLOCKED`; `qualification/artifacts/R7-release-suite-nv09-journey.log`, sanitized outcomes `qualification/artifacts/R7-nv09-journey-evidence.json`). **Construction → GREEN (local scope)** (§2 table); NV-09 CLOSED in the waiver ledger. The NOT-RUN record below is preserved as the round-2 audit trail.

- **Decision: NOT RUN**, fail-closed. The test plan's Gate A "new work" column called for this E2E leg; it was not built during the Gate A session, and no existing asset executes it.
- **What exists:** schema + RPC chain (`20261031000001_construction_progress_valuations.sql`: `create_valuation`, `create_certificate_from_valuation`, `generate_invoice_from_valuation`, `project_retention_ledger`, retention receivable subtype `20261031000000`; payment via core `record_invoice_payment`). T1 unit-level coverage is green inside 394f/2768t (`constructionValuationsMigration.test.ts`, `paymentCertificatesMigration.test.ts`, `constructionExistingSchemaConvergence.test.ts`).
- **What the R13 construction families actually are:** CP/CPB/CPV/BOQ = procurement, branch scope, provisioning, BOQ (business, executed PASS); **CPA = migration-convergence/schema-identity** ("FULL-PENDING-CHAIN … preserving table/row-type/RPC/index/FK identities", "RETENTION-CHECK … drop constraint project_retention_ledger_amount_check") — schema work, not a business journey. Gate C (migration identity by `regprocedure`) is CPA's natural owner.
- **Remediation path:** build the E2E probe (project → valuation → certificate → retention ledger → invoice → payment, asserting ledger rows, GL, and numbering) as a follow-up, or formally accept the T1 schema coverage + this NOT-RUN record. Until then, **Construction = NOT VERIFIED**. Recorded as **NV-09** in the waiver ledger.

## 5. Health register — every row, current status, fixing commit (directive item 4)

Source: `docs/audit/health-vertical/defects.md` v1.2 (LOCKED SSOT @ `7c6731d`). ~~**Open-P0 rule applied: no register row with an open P0 exists → Health is GREEN on that rule**, with the carried items below stated explicitly.~~ **ROUND-2 CORRECTION (item 3): this claim is WITHDRAWN — DEF-12's recovery stays an OPEN P0 until the production restore drill is done by a human; Health is NOT VERIFIED (P0 blocker). See §11.3. The round-1 walk below stands as the register transcription, with the DEF-12 status read corrected.** Three further rows (DEF-03, DEF-10a, DEF-19) carry **decision-pending** markings — see §11.2.

### WP manifest

| WP | Status | Fixing commit / migration |
| :-- | :-- | :-- |
| WP-01 (schema drift, commission, AI context) | COMPLETE | `974726d` |
| WP-02 (UUID client_key) | COMPLETE | `9131c31` |
| WP-03 (Workbox PHI NetworkOnly + cache wipe) | COMPLETE | `56601ab` |
| WP-04 (RBAC/RLS tiers) | COMPLETE | `d587140` + `20270116000000` |
| WP-05 (atomic finalize & pay) | COMPLETE (local+PG 17.10) | `20270121000000` |
| WP-06 (atomic batch receipt) | COMPLETE (local+PG 17.10) | `20270122000000` |
| WP-07 (allergy/interaction override, lab lock — P0 safety) | COMPLETE (local) | — (client) |
| WP-08a (triage trigger, audit triggers, FORCE RLS) | COMPLETE (local+PG 17.10) | `20270120000000` |
| WP-08b (consultation signed lock + addenda) | COMPLETE (local+PG 17.10) | `20270125000000` |
| WP-09 (slot race, DEF-17) | COMPLETE | `113d994` + `20270117000000` |
| WP-10 (HMO claim tie-out) | COMPLETE | `9fce895` + `20270119000000` |
| WP-11 (atomic ADT RPCs) | COMPLETE | `5c7790d` + `20270118000000` |
| WP-12 (bill dispensed-qty) | COMPLETE (local) | — (client) |
| WP-13 (money minor-unit/BigInt — MON-01) | COMPLETE (local) | — (client) |
| WP-14 (backup export + restore drill + DSR) | COMPLETE (local+PG 17.10) | — (`dataBackupService.ts`, `verify-backup.sh`, drill spec) |
| WP-15 (multi-site branch isolation) | COMPLETE (local+PG 17.10) | `20270124000000` |
| WP-16 (dispense movement_date + COGS) | COMPLETE | `3e54dbb` + `20270114000000` |
| WP-17 (sequence RPC authority) | COMPLETE | `812d73b` + `20270115000000` |
| WP-18 (2nd-branch guard + legacy RFI drop) | COMPLETE | `20270123000000` |
| WP-19a (realtime publication + tax config) | COMPLETE (local+PG 17.10) | `20270126000000` |
| **WP-19b** | **OPEN (Ops/Infra)** | — (staging realtime connectivity; SMTP staging AND prod) |
| **WP-20** | **OPEN (Post-Promotion Cleanup)** | — (legacy `isRpcMissingError` fallback removal in `inpatientService.ts:670-975`; runs only after `20270118000000` promotion + 72h hypercare) |

### Defect rows (status · severity · fixing WP)

DEF-01 VERIFIED-LIVE·P0·WP-02 · DEF-02a VERIFIED-LIVE·P0·WP-04 · DEF-02b VERIFIED-LIVE·P0(elevated)·WP-08a · DEF-03 VERIFIED-LIVE·P0·WP-15 · DEF-04a VERIFIED-LIVE·P0·WP-05 · DEF-04a-RPC VERIFIED-LIVE·P0·WP-05 · DEF-04b VERIFIED-LIVE·P0·WP-09/WP-05 · DEF-04c VERIFIED-LIVE·P0·WP-10 · DEF-04d VERIFIED-LIVE·P0·WP-11 (shim cleanup → WP-20) · DEF-04e VERIFIED-LIVE·P0·WP-06 · DEF-05 VERIFIED-LIVE·P0·WP-03 · DEF-06a VERIFIED-LIVE·P1·WP-01/09/14 · DEF-06b FIXED·P1·WP-14 · DEF-07 VERIFIED-LIVE·P1·WP-01 · DEF-08 VERIFIED-LIVE·P1·WP-01 · DEF-09 FIXED·P1·WP-12 · DEF-10a FIXED·P0·WP-07 · DEF-10b VERIFIED-LIVE·P1·WP-08b · DEF-10c FIXED·P0·WP-07 · DEF-10d VERIFIED-LIVE·P1·WP-08a · **DEF-11 FIXED(client)/BLOCKED(WS)·P1·WP-01/WP-19a,b** (staging live-WS blocked by DEF-18b) · DEF-12 VERIFIED-LIVE·P0·WP-14 · DEF-13 FIXED·P1·WP-14 · DEF-14 VERIFIED-LIVE·P2·WP-08a · DEF-15 VERIFIED-LIVE·P0·WP-16 · DEF-16 VERIFIED-LIVE·P1·WP-17 · DEF-17 VERIFIED-LIVE·P0·WP-09 · DEF-18a VERIFIED-LIVE·P1·WP-19a · **DEF-18b OPEN·P1·WP-19b** (staging realtime `db_connected:false`) · DEF-19 VERIFIED-LIVE·P1·WP-19a · MON-01 FIXED·P1·WP-13 · **ENV-SMTP-01 OPEN·P1·WP-19b** (SMTP null on staging AND prod; **hard promotion prerequisite**; staging `site_url` points at prod origin). RECON-01 has no defect row — it is the committed Section-4 journey test (green in T1).

**Open items summary:** no open P0. Open P1 ops: DEF-18b, ENV-SMTP-01 (both WP-19b; staging-gated → NV-03/NV-06 territory). Open cleanup: WP-20 (post-promotion by design). DEF-11's WS sub-state rides DEF-18b.

### The "8 → 23 promoted audit specs" explanation (directive item 4, second question)

Git-evidenced chain (all commits 2026-12-03, inside the qualification delta `90dd633…7c6731d`):

1. At `90dd633` (qualification As-Of): `tests/audit/` = **0 files**.
2. `9f03f9b` "persist QA deliverables…": **23 DEF/RECON spec files** + `support/` + own `vitest.config.ts` added; root `vitest.config.ts` includes **0** of them (not yet in the default suite).
3. `5fae644` "…excluded-audit CI contract": root config includes **8** promoted-green specs — exactly the 8 named in the health test-plan's "Included Healthcare Tests" line (`DEF-01, DEF-04c, DEF-04d, DEF-05, DEF-07, DEF-08, DEF-11, RECON-01`) — while `scripts/ci/verify-excluded-audit-failures.mjs` carries **15** `EXPECTED_EXCLUDED_FAILURES` entries (red-by-default specs that must fail *strictly on their expected defect assertion*, never crash, never silently pass). 8 + 15 = 23.
4. Remediation WPs landed (WP-05/06/08a/08b/12/13/14/15/19a + splits): the remaining 15 were fixed and promoted. At re-anchor `7c6731d` / HEAD: **23/23 promoted** (all in root `vitest.config.ts`, green inside 394f/2768t) and `EXPECTED_EXCLUDED_FAILURES = []` (zero excluded). Phase 0's "excluded-audit 23/23" check verified this contract.

**How it fits "status-neutral" drift:** the qualification delta verdict (`90dd633…7c6731d`, artifact `17-delta-verification-verdict.md`) = **ADDITIVE & STATUS-NEUTRAL** — 68 ahead / 0 behind, **zero removals, no existing check weakened, skipped, or turned red**. The 8→23 growth is exactly the *additive* side: new files (0→23), a shrinking red-by-default exclusion set (15→0), and promotions that only ever move a spec from *guarded-red* or *absent* to *included-green*. No pre-existing check changed status. "Status-neutral" ≠ "count-neutral" — the suite count moved 390 (v1.1, measured on the `arena/0bc31ffb` branch state) → 394 (v1.2, measured at the `7c6731d` re-anchor), a documented cross-tree supersedure in `defects.md` line 95 listing the added files. The excluded-audit CI contract is what makes this safe: an unremediated spec can never silently pass or be dropped without tripping `verify-excluded-audit-failures.mjs`.

## 6. The 40 environmental BLOCKED checks — by vertical and reason (directive item 5)

Source: `A-02-r13-evidence.json` (BLOCKED, excluding the 21 LEGACY rows → Gate C). **BLOCKED ≠ PASS** (test-plan §1.6); reasons below; full text per row in the evidence JSON and `baseline.md` Addendum B.

### Core (33)

| Family (count) | Checks | Reason (environmental) |
| :-- | :-- | :-- |
| AUTH (4) | valid-login, invalid-login, expired-session, logout-revocation | Require a **real GoTrue auth server**; claims are simulated locally (NV-02). |
| R02 (13) | DEC-02 phone-recovery; PROVIDER-TOKEN ×9 (valid-own-identity, invalid, malformed, missing, expired, consumed, replay, substituted, identity-changed-after-issuance); RECOVERY.OTP ×3 (wrong-denied, substituted-target-denied, future-valid-allows-recovery) | Require **Supabase Auth Admin / OTP lifecycle** surfaces (recovery proofs, phone OTP) unavailable local-only (NV-02). |
| PRIV (4) | INVITATION, MEMBERSHIP (viewer cannot self-promote), PROFILE (no self `is_platform_admin`), RECOVERY | Invitation lifecycle + profile-phone fallback + recovery authority require **isolated real Auth + DB integration** (NV-02). |
| BRANCH (8) | create, read, modify, customers, inventory, financial, reports, cross-branch-admin (assigned-scope A1-only vs all-branch role) | Assigned-scope enforcement needs **real identity integration** for actor binding (NV-02 adjacent). |
| OFFLINE (4) | ACTOR-BINDING, BROWSER, CONFLICT, MULTITAB | Need a **browser/service-worker runner** and an approved client-identity/conflict contract; fake IndexedDB close/reopen is not process-shutdown proof. |
| TENANT.storage (2) | A.storage, B.storage (own logo visible, foreign hidden) | Require **real Supabase Storage**; fixture `storage.objects` is a stub table (NV-04 adjacent). |
| BILLING.SERVER-QUOTA (1) | concurrent expired/quota denied server-side | Requires **hosted server-side concurrency** (single-process fixture cannot prove it). |
| AI.BRANCH (1) | durable branch assignment + field-permission contract | **Design approval pending**; `ai-chat` edge runtime unavailable (NV-01). |

### Retail/POS (7)

| Family (count) | Checks | Reason |
| :-- | :-- | :-- |
| R06.POS.STOCK.CONCURRENT (1) | two POS transactions consuming the same final unit | Requires **true concurrent host connections** racing on one row; dual-client fixture pattern insufficient for the structural claim. |
| R094 (2) | BROWSER.SERVER-REVALIDATION (+INVESTIGATION) | Require a **wire-reachable real backend** (PostgREST/browser) for server-side revalidation of the reconcile RPC (NV-04). |
| OFFLINE (4 — classified above under Core) | — | Note: OFFLINE.* are offline-till contracts; they are listed under Core because their blockers are platform-identity/browser surfaces, not retail logic. Vertical attribution is a judgment call recorded here for transparency. |

### Construction / Manufacturing / Health (0)

No environmental BLOCKED rows in these verticals' families in the default suite.

**ROUND 2 (item 5):** the family table above is the round-1 view; §11.5 enumerates all **33 Core BLOCKED checks by workflow** (plus the 7 retail-classified) with per-check reasons, and answers Manufacturing's N-of-M with per-leg normal/exception/correction evidence.

## 7. "154 → 239 migrations" explained (directive item 6)

| Number | What it is | Source |
| :-: | :-- | :-- |
| **154** | **A typo** in the earlier health-vertical doc `live-verification-results.md` ("154 repository migration files"). Never an actual count. | corrected in `cloud-verification-results.md` §0.1 "Why 231 vs 154 (Correction to Prior Docs)" |
| **231** | Actual file count at the 2026-12-03 cloud verification: `20250101000000` → `20270119000000`, matching staging's `supabase_migrations.schema_migrations` **231 rows** (225 matched 1-to-1 + 6 MCP-stamped versions `20261203121602`–`121740` representing repo `20270114000000`–`20270119000000`; 0 staging-only). | `cloud-verification-results.md` §0.1/§0.2 |
| **239** | Current repo HEAD/`7c6731d`: 231 + **8 program migrations** `20270120000000`–`20270127000000` (WP-08a…WP-19a + dispatch fix, PR #387). These 8 are exactly the set **not yet applied to staging or prod** (`baseline.md` lines 73/83). | `git ls-tree` counts: `90dd633`=225, `7c6731d`=239, HEAD=239 |

Prod `Ledgr` sits at `20270113000000` (= the 225-version line); staging carries the 6 healthcare remediations under MCP timestamps; repo is at 239. No migration was ever removed (delta additive, zero removals) — the chain 154(typo)→231→239 is correction + addition only. Gate C must reconcile staging's 6 MCP versions against the repo's 8 unapplied files (baseline A.4 caveat; replay identity by `regprocedure`).

**ROUND 2 (item 7) — literal command output.** Each ref materialised in a detached worktree (`git worktree add --detach`, removed after; no branch switched), then the exact command run inside it:

```
$ ls supabase/migrations | wc -l
90dd633  (Merge PR #384, qualification As-Of)          →  225
12d88f3  (docs(audit): record staging migration sync
          WP-16,17,04,09,11,10 on ledgr-staging,
          2026-12-03T12:18:31Z)                        →  231
HEAD     (fb6dea7 + round-2 commits)                   →  239
```

Non-`.sql` entries: 0 at all three refs (every listed file is a migration). Reconciliation: 225 + the 6 healthcare remediation migrations `20270114000000`–`20270119000000` (exactly the WP-16/17/04/09/11/10 set named in `12d88f3`'s subject) = **231**; + the 8 program migrations `20270120000000`–`20270127000000` = **239**. `12d88f3` is not an ancestor of the audited branch (it sits on the `arena/0bc31ffb` lineage); the count was taken at that commit as directed. "154" remains the documented typo (`cloud-verification-results.md` §0.1).

## 8. Probe iterations (directive item 7)

Full reconstruction in **`qualification/artifacts/A-03-probe-iteration-log.md`**: 8 runs, 6 distinct observed stages (3/10 → 7/10 → seed-fail ×3 on plan-tier trigger semantics → seed-OK → 9/10 post-RPC read context → **10/10 exit 0**), every change verbatim, all probe-side. **Confirmed: expected values were set before the first run** — the probe file (authored pre-run-1, header documents the 400-vs-999 discriminator and "Any deviation is a registered finding, not a probe edit") contains every assertion; run 1 passed L1.3/L1.4/L1.7 on authored expectations while failing only on seed/role plumbing; **zero of the 8 iterations touched an `expect()` value** (the complete edit history is the proof). Intermediate file versions were not committed (only the final at `284199b`) and per-run logs were overwritten — recorded honestly in the iteration log.

## 9. Backup drill label (directive item 8)

`healthcare-backup-restore-drill.test.ts` (A-05, 1/1) is a **LOCAL export/restore parity drill**: it exports all 25 healthcare tables as JSON (modeling `dataBackupService.ts` + `verify-backup.sh` table coverage) and restores into a **second independent embedded PG 17.10 database**, asserting 100% row-count and data parity, trigger-safe (`session_replication_role='replica'`, mirroring `pg_restore` behavior). **The production restore drill remains NOT RUN — human owner** (requires an authorized production/staging window; `authorization.md` incomplete). Recorded as **NV-08** in the waiver ledger.

## 10. Next gate, K1 follow-ups, and the main → production deploy question (directive item 9)

**Next gate: D, starting at D1** (principal directive 2026-12-04; Gate B deferred — recorded in `test-plan.md` sequencing note). Gate D = elevated data protection D1–D9; any confirmed PHI/financial exposure = automatic RED (non-waivable by release owner). The `healthcare-pwa-phi-cache` spec (deferred from Gate A §1) and the NV-08 production-restore context both land naturally in D.

**K1 follow-up status:**
- **K1-F01 (Low, Core register, WP-mapped): OPEN.** gitleaks unavailable in CI/sandbox at K1 → manual grep battery is the scanner of record; fake service-role JWT canary DETECTED: YES. Post-qualification WP: add a gitleaks CI job using the committed `qualification/.gitleaks.toml`, and re-run K1 under gitleaks once release-asset access exists. No waiver-ledger impact; no P0/P1.
- `.gitleaks.toml` committed; K1 artifacts `K1-00…K1-06` in `qualification/artifacts/`.

**Main → production deploy question: NO — not deployable now; preconditions unmet (all repo-evidenced):**
1. **Migration delta:** prod sits at `20270113000000`; repo HEAD is `20270127000000` — **14 migrations** (`20270114000000`–`20270127000000`) would apply to prod; 8 of them (`20270120000000`+) are not even on staging yet. Gate C must first prove replay identity (`regprocedure`) and reconcile staging's 6 MCP-timestamped versions.
2. **ENV-SMTP-01 (P1, OPEN) — hard promotion prerequisite:** custom SMTP configured AND live-tested on **both** staging and prod (`smtp_host: null` on both today); staging `site_url` currently points at the **prod origin** (misconfiguration to fix first); prod pre-flight `site_url` `ledgr-react-<VERCEL_TEAM_SLUG>.vercel.app`.
3. **`authorization.md` incomplete** → no announced staging window → local-only constraint stands (Gates G/I staging legs route to NOT-VERIFIED until completed).
4. **Qualification incomplete:** gates B–J pending (D next per directive); automatic-RED gates (D) not yet run.
5. **WP-20** is designed to execute *after* promotion + 72h hypercare (client fallback removal) — sequencing dependency, not a blocker to deploying, but must be scheduled.
6. Deploy execution belongs to the **release owner (Alexander Gremu)** via Vercel/Supabase ops; the qualification engagement performs zero production writes. The connected supabase/vercel apps do not change this.

**ROUND 2 (item 8):** per-follow-up K1 status table in §11.8. **ROUND 2 (item 9):** Gate D executed with **D1 first, per directive — D1 COMPLETE this session** (`qualification/gate-d.md` + `D1-classification-*` artifacts); D2–D9 are the next session's work.

---

## 11. ROUND 2 — principal's 9-item directive (2026-12-04)

Item → location map: **1** §11.1 · **2** §11.2 · **3** §11.3 · **4** §11.4 · **5** §11.5 · **6** §11.6 (+§3) · **7** §7 (inline, literal output) · **8** §11.8 · **9** §11.9 + `gate-d.md`.

### 11.1 Health — per-DEF fix evidence (item 1)

**Commit-reachability note (material):** the sandbox was re-cloned shallow between sessions; this turn restored the branch to `fb6dea7` and ran `git fetch --unshallow` (HEAD history now 1,162 commits). All fix commits below are verified ancestors of HEAD (`git merge-base --is-ancestor`). The audit-time granular hashes recorded in defects.md (e.g. `113d994`) resolve in the full graph; the branch-point merge that carried them into `main` is `7c6731d` (PR #388, merged 2026-12-04T06:33Z).

**(a) The eleven DEFs — fixing commit, migration/artefact, tests/release file run on real PostgreSQL, audit-spec diff:**

| DEF | Sev (register) | Fixing commit (ancestor of HEAD) | Migration / artefact | tests/release file run on real PG (evidence) | Audit-spec diff verdict (`5fae644..HEAD`, full diffs in `A-08`) |
| :-- | :-: | :-- | :-- | :-- | :-- |
| DEF-02b | P0 (elevated) | `80ecf9a` (WP-08a) | `20270120000000:15-100` | `healthcare-rbac-rls.test.ts` — A-05 9/9, embedded PG 17.10 (real PostgreSQL) | **Changed (2→4 expects): retargeted + strengthened.** Old policy-SQL regex unsatisfiable after the trigger-based fix (applied migration cannot be edited); replacement asserts the shipped trigger + `triage_write` call; accountant-deny test gained a precise `WHEN/IN` pattern **plus** a positive `RETURN false` assertion. |
| DEF-03 | P0 | `e6645e1` (WP-15) | `20270124000000` | `healthcare-rbac-rls.test.ts` — A-05 | **Changed (0 removed, +1): additive + retargeted.** All 3 original `branch_id` expects kept; +`can_access_healthcare_branch` expect; scan list +`20270124000000`; invoice regex retargeted to the post-WP-05 `createWithLines` shape (non-expect line). First change in `0266eb7` (WP-05, which changed the invoice path). |
| DEF-04a | P0 | `0266eb7` (WP-05) | `20270121000000` | `healthcare-races-appointments-invoices.test.ts` — A-05 3/3 | **BYTE-IDENTICAL (diff 0 lines).** |
| DEF-04b | P0 | `113d994` (WP-09, DB) + `0266eb7` (WP-05, repo) | `20270117000000:75-85` | same races spec (Race 5c duplicate-visit-invoice guard `23505`) — A-05 | **BYTE-IDENTICAL (diff 0 lines).** |
| DEF-04e | P0 | `45f8ae7` (WP-06) | `20270122000000` | `healthcare-dispense-stock.test.ts` — A-05 4/4 | **Changed (0 removed, +3): additive.** Both original expects kept verbatim; +2 vacuity guards (anti-false-green on the source slice) +1 `receive_medication_batch` expect; function rename in non-expect anchor lines. |
| DEF-09 | P1 | `f49f982` (WP-12) | client-only (`healthcareService.ts`) | **NONE — no tests/release leg.** T1 only (`healthcareService.test.ts` unit + DEF-09 audit source-spec). defects.md says "Fixed Locally" — no PG-execution claim is made. | **Changed (0 removed, +1): additive.** Original `total == 400` kept; +consultation-line gating expect. |
| DEF-10a | P0 | `dfc4b5a` (WP-07) | client-only (`ConsultationRoomPage.tsx`, `healthcareService.ts`) | **NONE — no tests/release leg.** T1 only (+ new behavioural unit tests in `dfc4b5a`). | **Changed (1 removed, +12): replaced-loose-with-strict.** The single old loose regex targeted `handleSaveConsultation`, renamed to `save` during the fix; replacement = 5 strict expects (exact blocking conditions, reason trim) + 2 vacuity guards + a 4-scenario behavioural test of `assertPrescriptionSafetyConfirmed`. Same defect class, strictly stronger. |
| DEF-10b | P1 | `3ea9aa0` (WP-08b) | `20270125000000` | `healthcare-rbac-rls.test.ts` — A-05 | **Changed (2 removed, +13): replaced-unsatisfiable-with-strict.** Old expect #1 asserted `signed_at` on the already-applied foundation migration `20261229000000` — unsatisfiable once the fix landed in a new migration; old #2 was loose (`/signed\|addendum\|locked/i`). Replacement: 13 strict expects across migration + service + UI. |
| DEF-10c | P0 | `dfc4b5a` (WP-07) | client-only (`labService.ts`, modals) | **NONE — no tests/release leg.** T1 only (+ unit tests in `dfc4b5a`). | **Changed (0 removed, +3): kept + split + guarded.** Original 2-arg call and `rejects.toThrow(/verified\|locked\|reopen/i)` line kept verbatim; scenario split into `existing`-arg and storage-discovery paths; +2 no-PATCH guards. |
| DEF-10d | P1 | `80ecf9a` (WP-08a) | `20270120000000:103-270` | `healthcare-rbac-rls.test.ts` (`verify_audit_chain` chain_valid) — A-05 | **Changed (0 removed, +3): additive.** All 3 original trigger expects kept; +patient_visits/lab_orders/insurance_claims expects; scan list +`20270120000000`. |
| DEF-12 | **P0 — remains OPEN (§11.3)** | `edd43c2` (WP-14) | `dataBackupService.ts`, `verify-backup.sh`, drill spec | `healthcare-backup-restore-drill.test.ts` — A-05 1/1 (**local** export/restore parity only; production drill NOT RUN — NV-08) | **BYTE-IDENTICAL (diff 0 lines).** |

**(b) The 15 formerly-excluded audit specs — assertion stability since red (`5fae644` = contract creation; full diffs preserved in `qualification/artifacts/A-08-health-assertion-stability-15spec.diff`):**

| Spec | expect lines removed→added | Verdict |
| :-- | :-: | :-- |
| DEF-04a, DEF-04b, DEF-06a, DEF-06b, DEF-12, DEF-13 | 0→0 | **BYTE-IDENTICAL** (6 of 15 — the byte-identity proof holds outright) |
| DEF-03, DEF-04e, DEF-09, DEF-10c, DEF-10d, DEF-14 | 0→1/3/1/3/3/1 | **ADDITIVE ONLY** — every original expect kept verbatim; additions are vacuity guards, new-migration coverage, or path splits (6 of 15) |
| DEF-02, DEF-10a, DEF-10b | 2/1/2→4/12/13 | **REPLACED-WITH-STRICTER** — the 5 removed lines are individually accounted for in (a): unsatisfiable-after-fix (DEF-10b #1, DEF-02 #1) or loose-superseded (DEF-10b #2, DEF-10a, DEF-02 #2); each replacement is strictly stronger (3 of 15) |

**Mechanical proof (no manual judgement needed for the negative claim):** across all 15 diffs, added lines contain **zero** `.skip`/`.only`/`.todo`/`xit`/`xdescribe` markers (grep count = 0); net expect-line change across the 15 specs is **+36** (5 removed → 41 added). Every changed spec's first post-contract modification is its own fix/promotion commit (`80ecf9a`, `0266eb7`, `45f8ae7`, `f49f982`, `dfc4b5a`, `3ea9aa0`) — each couples product fix + spec + exclusion-list entry in one commit, the fail-for-right-reason pattern the contract was built for. **Honest headline for the principal: byte-identity is proven for 6 of 15; the other 9 changed, and the diffs show why each change is additive or a stricter replacement — any of the 9 can be rejected on review.**

**(b-1) The 5 removed assertion lines — old line / reason / replacement (round-3 directive item 2; source: `A-08-health-assertion-stability-15spec.diff`, verbatim):**

| # | Spec | Old line (removed, verbatim) | Reason removed | Replacement (added, verbatim intent) |
| :- | :-- | :-- | :-- | :-- |
| 1 | DEF-02 | `expect(rlsSql).toMatch(/CREATE POLICY "patient_visits_write"[\s\S]*?triage_write/);` | **Unsat­isfiable after fix** — WP-08a (`20270120000000`) enforces triage via a `BEFORE UPDATE` trigger, not by rewriting the base policy; the old line also read the wrong migration (`20270112000000`). | Two strict assertions against `20270120000000`: `expect(triggerSql).toMatch(/CREATE TRIGGER trg_enforce_patient_visits_triage_write/i)` and `expect(triggerSql).toMatch(/can_access_healthcare_station\(NEW\.business_id,\s*'triage_write'\)/i)`. |
| 2 | DEF-02 | `expect(fnMatch?.[0]).not.toMatch(/'accountant'/);` | **Loose negation superseded** — after the `20270116000000` RBAC hardening the function body legitimately *mentions* `'accountant'` in comments and deny paths, so a blanket ban fails correct code; the dollar-quote terminator also changed (`$$;` → `$function$;`). | Retargeted to `20270116000000` + `$function$`, then `expect(fnMatch?.[0]).not.toMatch(/WHEN\s+'accountant'\|IN\s*\([^)]*'accountant'/)` (no grant branch) **plus** `expect(fnMatch?.[0]).toMatch(/RETURN false;\s*END;/)` (explicit deny) — strictly stronger. |
| 3 | DEF-10a | `expect(saveBody).toMatch(/allergyConfirmed\|interactionConfirmed\|allergyWarnings\.length\s*>\s*0/);` | **Loose superseded** — an alternation passes if *any one* token appears anywhere in the slice, so a page that merely mentions the flags passed; it could not prove the save is gated. The slice anchors (`handleSaveConsultation`…`handleOrderLab`) also no longer match the fixed save handler. | Five strict assertions on the fixed `const save = async` body: blocking conditions `/allergyWarnings\.length\s*>\s*0\s*&&\s*!allergyConfirmed/` and `/interactionWarnings\.length\s*>\s*0\s*&&\s*!interactionConfirmed/`, `/safetyOverrideReason\.trim\(\)/`, plus `toContain('allergyConfirmed')` / `toContain('interactionConfirmed')` — **and** a new second test executing the real `assertPrescriptionSafetyConfirmed` (throws on allergy and on warfarin+ibuprofen interaction), i.e. behavioural, not grep-only. |
| 4 | DEF-10b | `expect(schemaSql).toMatch(/clinical_consultations[\s\S]*?(signed_at\|is_signed\|status\s+text)/);` | **Unsat­isfiable after fix** — it read the foundation migration `20261229000000`, but the lock columns were added by the fix migration `20270125000000`; the loose alternation could also match unrelated columns. | Seven exact assertions against `20270125000000`: `ADD COLUMN IF NOT EXISTS status text` / `signed_at timestamptz` / `signed_by uuid`, `CREATE TRIGGER trg_enforce_clinical_consultation_immutability[\s\S]*?BEFORE INSERT OR UPDATE OR DELETE`, addenda table `CREATE TABLE IF NOT EXISTS public.clinical_consultation_addenda` + `FORCE ROW LEVEL SECURITY` + `trg_audit_clinical_consultation_addenda`. |
| 5 | DEF-10b | `expect(consultBody).toMatch(/signed\|addendum\|locked/i);` | **Loose superseded** — case-insensitive alternation passes if any of the three words appears anywhere in the service source, including comments. | Four strict assertions: `/Signed clinical consultation note is locked and immutable/` (the lock error), `/export async function signConsultation/`, `/export async function addConsultationAddendum/`, plus UI assertions on `ConsultationRoomPage.tsx` (`signAndLockNote`, `appendAddendum`, `readOnly={!canWrite \|\| isSigned}`). |

Common thread, stated plainly: **all 5 were audit-era defect-recording assertions** (each sat under a `// FAILS against current code` comment). After the fixes landed they were either unsatisfiable against the fixed design (enforcement moved: policy → trigger; foundation migration → fix migration) or too loose to prove the fixed contract. Every replacement is strictly stronger, and the replacement commit for each spec is that spec's own fix commit (§11.1b mechanical proof).

**(c) Release-level coverage gaps stated plainly:** DEF-09, DEF-10a, DEF-10c have **no tests/release leg on real PostgreSQL** — client-only fixes verified at T1 (unit) + audit source-spec level only. Registered here as coverage observations (defects.md already discloses "Fixed Locally"); no PG-execution claim is made for them.
> **Round-3 update (2026-12-04):** this gap is **closed** — `tests/release/healthcare-def09-bill-items.test.ts`, `healthcare-def10a-override.test.ts`, `healthcare-def10c-lab-verify.test.ts` now execute on the live PG 17.10 fixture (15/15 PASS, exit 0; artifact `A-09-round3-def-specs-live-pg.log`; enforcement classification recorded in `qualification/findings-health.md` round-3 addendum). **DEF-10a's override is NOT server-side enforced** (client-side only — clinician raw-SQL INSERT succeeds with SQLSTATE 00000; no safety column/trigger exists).

### 11.2 Decision provenance — DEF-03 site-scoping, DEF-10a overrides, DEF-19 tax (item 2)

Searched: `defects.md` (all versions), `executive-summary.md`, `questions-for-product-team.md`, `compliance-gaps.md`, PR #388 and #389 bodies. Result: each topic **is** recorded in the audit — as a **"Decision Needed"/"Confirm" request** (As-Of 2026-12-03T13:55Z) — and **no answer is recorded anywhere**. The implementations that followed are agent-co-authored commits (`arena-agent` co-author trailer; e.g. `dfc4b5a8`). **None of the three decisions is attributed to you. Per your rule, all three rows are marked OPEN, decision pending** — registered as **HEALTH-001/002/003** in `qualification/findings-health.md` (new per-vertical register; `defects.md` is LOCKED and untouched).

| Decision | Where the question is recorded | Answer recorded? | Implementation that proceeded anyway | Marking |
| :-- | :-- | :-: | :-- | :-: |
| DEF-03 site-scoping policy | `questions-for-product-team.md:39` (WP-18 interim-guard semantics, Demo-org disposition) + Decision 4 (`:22-23`, billing_clerk branch binding) | **No** | `e6645e1` (branch=site isolation, 21 tables), `b7c40c9` (WP-18 guard lifted) | **OPEN, decision pending — HEALTH-001** |
| DEF-10a override rules | `questions-for-product-team.md:44` ("Confirm **minimum role** allowed to override severe allergy/interaction warnings (doctor/medical_director + mandatory reason)") | **No** | `dfc4b5a` (confirmation + mandatory reason implemented; **no role restriction implemented** — the unanswered dimension) | **OPEN, decision pending — HEALTH-002** |
| DEF-19 tax treatment | `questions-for-product-team.md:17-19` (Decision 3 — MRA: services vs OTC taxable) | **No** | `0d31b32` (configurable `healthcare_tax_mode`, default `'exempt'`, `MEDICAL_TAX_RATE = 0` preserved — conservative default, but a policy choice) | **OPEN, decision pending — HEALTH-003** |

### 11.3 DEF-12 correction (item 3)

**DEF-12's recovery stays an OPEN P0 until the production restore drill is done by a human.** The round-1 statement "no open P0 register rows → Health GREEN" is **withdrawn**: it read the register's status column (`VERIFIED-LIVE (Local PG 17.10)`) instead of your completion criterion. Consequences applied everywhere: Health verdict → **NOT VERIFIED (P0 blocker)** (Part 3 rule 2: an open P0 blocks the verdict regardless of waiver); **NV-08** is DEF-12's closure path and remains OPEN (human owner: Alexander Gremu; authorised staging/production window required); the executed local drill (`A-05`, 1/1) stands as evidence of the **local** export/restore capability only.

### 11.4 The 8 new migrations + WP-20 (item 4)

| Migration | WP | Summary (from file headers) | Fixing commit |
| :-- | :-: | :-- | :-: |
| `20270120000000` | WP-08a | DEF-02b: `trg_enforce_patient_visits_triage_write` BEFORE UPDATE trigger (vitals, triage metadata, restricted stage transitions; `reception`/`billing_clerk` blocked 42501). DEF-10d: `log_healthcare_audit_event()` + PHI-redacting `_redact_healthcare_audit_phi()` as `trg_audit_*` on 11 clinical tables. DEF-14: FORCE ROW LEVEL SECURITY. | `80ecf9a` |
| `20270121000000` | WP-05 | DEF-04a/04a-RPC: `finalize_visit_invoice` + `finalize_and_pay_visit_invoice` RPCs — invoice lock, billing/sales/branch authority, balanced AR journal (Dr 1131 / Cr sales), period-lock + overpayment roll back atomically; fail-closed (no swallowed GL errors). | `0266eb7` |
| `20270122000000` | WP-06 | DEF-04e: `receive_medication_batch` RPC — batch + `stock_movements` + `inventory_balances` + balanced Dr 1141 / Cr 2114 in one transaction, period-lock aware; client fallback awaits and rolls back. | `45f8ae7` |
| `20270123000000` | WP-18 | Drops the superseded 9-arg `create_construction_rfi` overload (replaced by the 13-arg signature in `20261129000000`); idempotent across local/staging/prod. Construction-co-signed. | `b7c40c9` |
| `20270124000000` | WP-15 | DEF-03: multi-site `branch_id` isolation — 21 healthcare operational tables, `_hc_sync_branch_id` parent→child inheritance triggers, `can_access_healthcare_branch` RLS, branch-aware pharmacy/ADT RPCs, invoice propagation; lifts the WP-18 interim 2nd-branch guard. | `e6645e1` |
| `20270125000000` | WP-08b | DEF-10b: consultation signed-note lock (`status`/`signed_at`/`signed_by` + `trg_enforce_clinical_consultation_immutability` BEFORE INSERT/UPDATE/DELETE) + append-only `clinical_consultation_addenda` (FORCE RLS, PHI-redacted audit trigger) + `sign_clinical_consultation` RPC. | `3ea9aa0` |
| `20270126000000` | WP-19a | DEF-18a: idempotent `DO`-block adding healthcare operational tables to the `supabase_realtime` publication (42710-safe). DEF-19: `businesses.healthcare_tax_mode` (`'exempt'` default) + `healthcare_taxable_categories`; effective-dated tax resolution in `src/lib/healthcare/tax.ts`, `MEDICAL_TAX_RATE = 0` preserved for statutory exempt mode. | `0d31b32` |
| `20270127000000` | hotfix | `dispatch_stock_transfer_atomically` wrote a `dispatched_by` column that never existed (found live 2026-12-04, transfer TRF-0006-CS6S, Lilongwe→Blantyre); closing UPDATE fixed. No WP — defect found in live ops. | `bcd08e1` |

**WP-20 (defined):** *Post-Promotion Cleanup* — removal of the legacy non-atomic client fallback (`isRpcMissingError` path, `src/services/inpatientService.ts:670-975`) **only after** `20270118000000` (atomic ADT RPCs) is promoted to staging/production **and** a 72h hypercare window completes. Registered in defects.md v1.1 item (6) and the master manifest (OPEN). Until executed, the client shim must follow the DEF-04d rollback-fallback definition: an atomic-ADT RPC error aborts/retries the RPC only — **never** a silent fall back to the legacy multi-table path. (defects.md:50, :66.)

### 11.5 Core BLOCKED-by-workflow (33) + Manufacturing N-of-M (item 5)

**Core — labelled GREEN (local scope).** The 33 environmental BLOCKED checks (BLOCKED ≠ PASS; verbatim reasons in `A-02-r13-evidence.json` and `baseline.md` Addendum B), by mandated/adjacent workflow:

| # | Workflow | Checks (IDs) | n | Reason (condensed) | Closes via |
| :-: | :-- | :-- | :-: | :-- | :-- |
| 1 | Authentication & session lifecycle | `AUTH.valid-login`, `AUTH.invalid-login`, `AUTH.expired-session`, `AUTH.logout-revocation` | 4 | No isolated Supabase Auth service; mock `getUser` checks are not login/JWT-expiry/logout-revocation evidence | NV-02 (real GoTrue) |
| 2 | User, membership & profile administration | `PRIV.INVITATION`, `PRIV.MEMBERSHIP`, `PRIV.PROFILE`, `PRIV.RECOVERY` | 4 | Need isolated Auth + DB integration (invitation lifecycle, benign profile UPDATE grants absent from migration-only ACL, recovery authority) | NV-02 |
| 3 | Account recovery (phone/OTP/provider token) | `R02.DEC-02.LEGITIMATE-PHONE-RECOVERY`; `R02.PROVIDER-TOKEN.{valid-own-identity, invalid, malformed, missing, expired, consumed, replay, substituted, identity-changed-after-issuance}`; `R02.RECOVERY.OTP.{WRONG-DENIED, SUBSTITUTED-TARGET-DENIED, FUTURE-VALID-ALLOWS-RECOVERY}` | 13 | No isolated Auth recovery service/delivery; no SMS/OTP phone-possession mechanism built (future model per product clarification) | NV-02 |
| 4 | Cross-branch data scoping | `BRANCH.{create, read, modify, customers, inventory, financial, reports, cross-branch-admin}` | 8 | R08.7 audit finding: branch scoping exists only on the till family; org-wide writer policies carry no branch predicate; assigned-scope enforcement needs real identity integration | NV-02-adjacent |
| 5 | Tenant storage isolation | `TENANT.A.storage`, `TENANT.B.storage` | 2 | Require real Supabase Storage; `business_users` SELECT grant absent from migration-only profile (no blanket grant added) | NV-04-adjacent |
| 6 | Billing entitlements (server-side quota) | `BILLING.SERVER-QUOTA` | 1 | Canonical command/approval/entitlement contract not yet approved; hosted concurrency not provable in single-process fixture | product + hosted env |
| 7 | AI branch assignment | `AI.BRANCH` | 1 | Durable branch-assignment contract pending design approval; `ai-chat` edge runtime unavailable | NV-01 + product |
| | **Total** | | **33** | | |

The remaining **7** environmental BLOCKED are retail-classified (§6): `OFFLINE.{ACTOR-BINDING, BROWSER, CONFLICT, MULTITAB}`, `R06.POS.STOCK.CONCURRENT`, `R094.BROWSER.SERVER-REVALIDATION{,.INVESTIGATION}`.

**Manufacturing — 7 of 7 mandated workflows executed** (journey verbatim: MRP→WO→issue→return→finish→stock→COGS), per-leg modes (evidence: A-02 MFG family 51/51 PASS + `R13.MRP.NETTED-MULTI-LEVEL` PASS + probes L2.1–L2.3, `A-03`):

| # | Leg | Normal (N) | Exception (E) | Correction (C) |
| :-: | :-- | :-- | :-- | :-- |
| 1 | MRP | `R13.MRP.NETTED-MULTI-LEVEL` (10 assemblies, multi-level BOM, netted against stock) | — none leg-specific in family (shared WO guards below apply downstream) | — n/a (planning has no correction semantics) |
| 2 | WO | `MFG.WO.LIFECYCLE`, `WO.CREATE.SEQUENCE`, `WO.RELEASE.FREEZE`, `WO.RELEASE.LOCKS_BOM`, `WO.NUMBER.UNIQUE`, `EXECUTION.ROUTING.ACTIVATE`, `EXECUTION.BOM-EXPLOSION.QUANTITY` | `WO.CREATE.NO_ACTIVE_BOM`, `WO.STATUS.VALID`, `WO.QTY.POSITIVE`, `WO.TXN.QTY_POSITIVE`, `WO.RELEASE.NON_DRAFT`, `WO.RLS.{MEMBER_READ_NOT_WRITE, NON_MEMBER}`, `EXECUTION.RLS.MEMBER-READ-MANAGER-WRITE` | `WO.CANCEL.UNLOCK`, `WO.CANCEL.KEEP_LOCK` |
| 3 | Issue | `WO.CONSUMPTION.ACTUAL`, `WO.RUN.BACKFLUSH` | `WO.RUN.QUANTITIES` (refusal on mismatch), `WO.TXN.QTY_POSITIVE` | `WO.CANCEL.REVERSAL` (consumption reversal) |
| 4 | Return | `WO.RETURN.ACTUAL` | `MFG.RETEX.REFUSALS` (incl. completed WO) **PASS**; `MFG.RETEX.OVERRETURN-CLAMP` **PASS** (above-net-consumed return refuses `22023` with zero writes) | `MFG.RETCOR.CANCEL-AFTER-RETURN` and `MFG.RETEX.CONCURRENT-OVERRETURN` **PASS**; the two-connection cumulative-bound check proves one return commits and the waiting over-return refuses |
| 5 | Finish | `WO.COMPLETE.IMPLICIT`, `WO.RUN.OUTPUT_POSITIVE`, `WO.RUN.WIP_JOURNAL`, probe L2.1 (FG=10 measured) | `WO.COMPLETE.NO_OUTPUT`, `WO.RUN.OVERPRODUCTION` | probe L2.3 (cancel after release → 0 journals) |
| 6 | Stock | probe L2.1 balances (steel 80, bolt 60 measured), `EXECUTION.RUN.ATOMIC-INVENTORY`, `WO.RUN.BACKFLUSH`, `LOCATION_TYPE.CHECK` | `EXECUTION.RUN.ABORT` (atomic abort, inventory unchanged), `MFG.PROVISION.REFUSES`, `MFG.PRODUCT_TYPE.{CHECK, LEGACY}` | `WO.CANCEL.REVERSAL`/`UNLOCK` (stock reversal) |
| 7 | COGS | probe L2.2 (**COGS = 400.00 measured; 999 purchase-price discriminator not taken**; 1141/5100 legs exact), `WO.RUN.WIP_JOURNAL`, `MFG.COA.WIP`, `DASH.COST.VARIANCE.ZERO_SAFE` | `MFG.CONSTRUCTION.UNTOUCHED`, `DASH.{NONEXISTENT, METRICS.ZERO, YIELD.ZERO_SAFE}`, `DASH.TENANT.ISOLATION` | probe L2.3 (cancelled WO → **0 journals**), `WO.CANCEL.REVERSAL`, `WO.CANCEL.CLOSED_REFUSED` |

**Return exception/correction qualification update (Session 2):** the direct return battery now has 15 probes. `MFG.RETEX.REFUSALS` and `MFG.RETCOR.CANCEL-AFTER-RETURN` pass, including an explicit completed-WO refusal. `20270202000000_guard_mfg_material_return_net_consumption.sql` implements the accepted option (a): it locks the work-order and component line, caps the return at current net consumption, refuses an over-return with `22023` before writes, and preserves normal partial/cancellation netting. `MFG.RETEX.CONCURRENT-OVERRETURN` uses two PostgreSQL connections with distinct valid run correlation ids; the second request waits, re-reads the committed balance, and refuses. **Current result: 15/15 PASS** in default and **15/15 PASS** in `LEDGR_R13_LIVE_UUID_SHAPE=1`. Full detail: `qualification/findings-manufacturing.md`; sanitized evidence: `qualification/artifacts/R7-manufacturing-exception-correction.json` and `qualification/artifacts/R7-manufacturing-exception-correction-live-uuid.json`. No production/staging mutation occurred.

### 11.5a Return equivalence, cost basis, and client-key answer (2026-12-04)

| Vertical / operation | Local execution and role | Over-return result | Cost basis | UI client-key result |
| :-- | :-- | :-- | :-- | :-- |
| **Construction material return** | `construction-returns.test.ts`, authenticated `identities.A_owner`; both sessions in the true two-connection race use that same authenticated owner. **15/15 PASS** on full local replay. | **PASS:** `RET.RETURN.OVER-RETURN` refuses a cumulative excess with `22023` and zero register/movement/project-cost change; `RET.RETURN.CONCURRENT-OVERRUN` proves one of two distinct-key concurrent requests is refused after the source-issue row lock serializes them. | **Original issue cost:** the command values the inbound movement/register at the source issue's recorded `unit_cost_base`; partial/cost and pool-repricing probes pass. | **Yes for one logical submission:** `ConstructionReturnsSection` holds one `clientKey` in state, sends it through `returnMaterialsToStore`, rotates it only after success, and disables the mutation while pending. A retry after a failed/lost response reuses the same key; the server replays it. UI evidence is source review, not browser-wire execution. |
| **POS return / refund** | `pos-return-quantity.test.ts`: original sale as authenticated cashier (`A_cashier`); direct command attempt as authenticated admin (`A_admin`). **2/2 PASS** on full local replay. | **PASS:** `POS.RETURN.LINE-OVERRETURN` reaches the per-line cap and refuses quantity 2 against a sold line of 1 with `22023` ("exceeds the quantity remaining") and unchanged return/correction/stock/journal/payment counts. | **Original outbound movement cost:** `POS.RETURN.ORIGINAL-ISSUE-COST` changes catalog `purchase_price` 900→1234 after sale; valid restock remains 900, copied from the invoice's outbound `stock_movements.unit_cost`. | **No durable logical-submission key:** the modal only disables while `isProcessing`; it neither creates nor forwards a `commandKey`. `processPosReturnViaRpc` generates a fresh key whenever none is supplied. Thus an in-flight double-click is gated, but a retry after an ambiguous/lost response is not guaranteed to reuse the original command key. This is source evidence; no browser/retry simulation was run. |
| **Manufacturing material consumption / return** | `manufacturing-exception-correction.test.ts`, authenticated `identities.A_owner` for operations; `identities.B_owner` for the non-member negative. **15/15 current outcomes in each of default and live-UUID PostgreSQL profiles.** | **PASS / MFG-001 closed in repository:** return 10 after consume 6 refuses `22023` with consumed, stock, material transactions, return journal and audit-log count unchanged. A two-connection race with distinct valid run correlation ids permits one 4-unit return of 6 and refuses the waiting second request. | **Current product cost:** both `manufacturing_wo_record_consumption` and `_return` read `products.purchase_price` at call time; no original issue cost is stored for the return. | **No return UI is wired** (only a consumption modal is present); the consumption RPC signature has no key and its UI passes none. Direct return RPC likewise has no key, so it cannot distinguish a double-submit from two valid partial returns. |
| **Clinic dispensing return** | **Not applicable / no probe.** Focused migration, TypeScript, UI, and a read-only production function-catalog query found `dispense_prescription_item` and `receive_medication_batch`, but no clinic dispense-return/reverse/undo command or UI workflow. | **No return path exists to over-return.** Do not turn absence into a passing return control. | **No return cost basis applicable.** Dispensing itself normally uses the selected batch's `unit_cost` (falling back to current product cost only when the batch cost is zero); it is not evidence of a return valuation policy. | **No return UI.** `DispensePrescriptionModal` only gates its dispense submit with `isSaving`; `dispense_prescription_item` has no client-key argument. This is not durable retry idempotency for dispense, but it is not a dispensing-return path. |

**Finding discipline:** construction and POS over-return probes passed; clinic has no applicable return command; therefore no extra construction/POS/clinic over-return finding row is created. MFG-001 was the single return-boundary failure and is **closed for the repository** by the Session-2 migration/evidence above. The POS/clinic key conclusions are deliberately labelled source-only until a browser/network-retry test is commissioned.

**CONSTR-001 — journey-end ledger tie-out:** raised **2026-12-04** during RESUME Session 2 points 1+3 and recorded as P1 OPEN in `qualification/findings-construction.md`. The NV-09 chain measured bank **8100** (matches expected), trade receivables **−8100** (expected **+400**), retention receivable **0** (expected **+500**), and contract revenue **0** (expected **9000 credit**). Payment settlement legs post, but valuation/release invoice paths create invoices/lines without the invoice-side journals; this is why the invoice-layer journey can pass while the GL tie-out fails. It is a construction release-owner disposition, not an MFG/POS return-control result.

### 11.6 RETAIL-002 option (a) — old and new expectations (item 6)

Isolated commit **`fc8d200`** (scope = exactly the two registered expectations; every other assertion in the suite untouched). Full verbatim diff: `git show fc8d200`. Re-run artifact: **`A-07-retail-scenario-option-a.log` — 16/16 PASS, exit 0** (embedded PG 17.10, 239 migrations, real client payload builders).

**Scenario 8/12 — tampered total:**
```ts
// OLD
await expectDenial(() => rpc('post_pos_sale_plan_gated', tampered, CASHIER), '22023', /mismatch/i);
// NEW — SQLSTATE only, plus atomicity (no sale, no stock movement, no journal written)
await expectDenial(() => rpc('post_pos_sale_plan_gated', tampered, CASHIER), '22023');
expect(await n('select count(*) n from public.invoices where business_id=$1', [business])).toBe(tamperInv);
expect(await n('select count(*) n from public.stock_movements where business_id=$1', [business])).toBe(tamperMov);
expect(await n('select count(*) n from public.journal_entries where business_id=$1', [business])).toBe(tamperJe);
```

**Cross-tenant guard — foreign business:**
```ts
// OLD
await expectDenial(() => rpc('post_pos_sale_plan_gated', rpcPayload, FOREIGN), '22023');
// NEW — wrapper access check fires first; SQLSTATE + zero writes into the foreign business
await expectDenial(() => rpc('post_pos_sale_plan_gated', rpcPayload, FOREIGN), '42501');
expect(await n('select count(*) n from public.invoices where business_id=$1', [fb])).toBe(fkInv);
expect(await n('select count(*) n from public.stock_movements where business_id=$1', [fb])).toBe(fkMov);
expect(await n('select count(*) n from public.journal_entries where business_id=$1', [fb])).toBe(fkJe);
```

The branch-location `P0001 /branch-location-missing/i` leg keeps its **original** assertion (canonical-path message, still reachable for entitled callers) — it executed for the first time in `A-07` (previously unreachable behind the stale expectation) and passed.

### 11.8 K1 follow-ups — status of each (item 8)

| Follow-up | Source | Status | Notes |
| :-- | :-- | :-: | :-- |
| Add a gitleaks CI job using the committed `qualification/.gitleaks.toml` | K1-F01 (Low, Core register) | **OPEN — post-qualification WP** | Not done in-run (no-fixes rule); requires a CI workflow change + release-asset access |
| Re-run K1 under gitleaks once release-asset access exists | K1-F01 | **OPEN — blocked on the above** | Until then the manual grep battery (10 patterns, `K1-02`) + P2/P9/P10 triage remain the scanner of record for K1's GREEN |
| Fake service-role JWT canary | K1 execution | **DONE** | DETECTED: YES — the canary fired and was restored; no incident record; R-02 stays a standing risk |
| `.gitleaks.toml` committed | K1 | **DONE** | `qualification/.gitleaks.toml` (documented test-fixture allowlist) |
| Waiver-ledger impact | K1 | **NONE** | No P0/P1 waiver; no NV row created by K1 |

### 11.9 Next gate (item 9)

**Gate D — D1 executed first, per directive, and COMPLETE** (see `qualification/gate-d.md`): 188/188-table census reconciled against the register; 2,661 columns classified; FORCE-RLS 25 = healthcare set ✓; zero-policy 10 = defects.md list ✓; tables without RLS = 0; artifacts `D1-classification-run.log`, `D1-classification-inventory.{json,md}`. **Next session: D2** (storage layer — start with the 10 zero-policy tables, 7 of which carry CREDENTIAL/FINANCIAL/PII columns, then the `SECURITY DEFINER` sweep across the 640-function census), then D3–D9. Gate D remains **IN PROGRESS**; the automatic-RED rule stands.

---



## 12. ROUND 3 — principal's 8-item directive: items 3, 4, 5 (2026-12-04)

Round-3 item → location map (all eight discharged):
- **1** Health DEF-09/10a/10c live-PG specs + DEF-10a enforcement classification → `findings-health.md` round-3 addendum + `A-09` artifact (commit `75c608b`).
- **2** The 5 removed assertion lines (old / reason / replacement) → §11.1 **(b-1)** (commit `b84bbe6`).
- **3** HEALTH-001/002/003 plain-language summary → §12.1 + `findings-health.md` §"Round-3 item 3" (describe-only; frozen).
- **4** Migration questions (×4) → §12.2.
- **5** Core cross-branch 8 checks (run or justify) → §12.3.
- **6** K1 now (5 deliverables) → `gate-k.md` §3b + `K1-R3-*` artifacts (commit `c3405ec`).
- **7** D1 v2 CREDENTIAL-pattern widening → `gate-d.md` §1 (commit `1aed3da`).
- **8** D2 reversed-order tranche → `gate-d.md` §1b (commit `08830b4`).

### 12.1 Item 3 — HEALTH-001/002/003 plain-language implementation summary (describe-only)

The three full paragraphs live in `qualification/findings-health.md` §"Round-3 item 3". Verified status: all three fixes are ancestors of `origin/main` (`7f7d758`) — `e6645e1` (DEF-03/WP-15 site-scoping), `dfc4b5a` (DEF-10a/WP-07 override), `0d31b32` (DEF-19/WP-19a tax) — and a feature-flag grep across each fix's touch surface is empty → **all three are on main, not behind a flag**. All three rows remain **OPEN / decision-pending**; **no code or policy change** was made in round 3 (frozen per the principal's instruction — describe only, decide later).

### 12.2 Item 4 — Migration questions (four answers; live-verified)

Live evidence: `qualification/artifacts/R3-migration-security-live-supabase.log` — read-only Supabase MCP catalog queries against prod (`hsuhuvuxfuufrlejsatw`) and staging (`bkxzgkurcqvccsdjmqzg`), 2026-12-04T13:55–13:59Z, plus git/file provenance.

**(a) "Dispatch hotfix found live" — which environment, what failed.**
- **Environment: production ("Ledgr", `hsuhuvuxfuufrlejsatw`).** The migration header records the fault "found 2026-12-04, **live**: TRF-0006-CS6S, Lilongwe -> Blantyre"; fix commit `bcd08e1` (2026-12-04T05:06:17Z) records "Verified on **live (Ledgr) and staging**".
- **What failed:** migration `20270107000000_stock_transfer_uses_source_average_cost.sql` redefined `dispatch_stock_transfer_atomically`; its closing UPDATE also set `dispatched_by = v_actor` — a column `public.stock_transfers` has **never** had (actors are recorded as `requested_by`/`approved_by`/`received_by`; the dispatching user is recorded on the stock movements via `created_by`) — and it dropped `updated_at = now()`. Every dispatch of an approved transfer died at that UPDATE with **SQLSTATE 42703** (`column "dispatched_by" of relation "stock_transfers" does not exist`), so the transfer could never leave `'approved'`. The RPC is a single transaction, so each failed dispatch **rolled back cleanly** (no stock moved, no partial rows) — but the document was stuck.
- **Fix:** `20270127000000` recreates the function with the 20270107 costing behaviour kept byte-for-byte and the closing UPDATE restored to `status`/`dispatched_at`/`updated_at` (as in the 20261130000000 / 20261224000003 / 20261224000004 versions that dispatched successfully).
- **STATE-CHANGE FLAG (live-verified 2026-12-04T13:59Z):** prod **and** staging each report **239/239 migrations applied, latest `20270127000000`** — this **supersedes** the earlier session record ("prod at `20270113000000` with 8 unapplied"; "Deploy: NO — 14 migrations would hit prod"). Production has advanced to repo HEAD. The qualification's deploy-posture premise no longer matches live reality; **the principal should reconcile**. Direct consequence for (c): the realtime-publication migration `20270126000000` is therefore **live on prod**.

**(b) RFI drop — who co-signed.**
- The drop: `20270123000000_drop_legacy_9arg_create_construction_rfi.sql` removes the superseded 9-argument `public.create_construction_rfi(...)` overload. Its header asserts "WP-18: **Construction-co-signed** cleanup".
- Provenance of record: commit `b7c40c9` — author `gremu-ship-it`, **sole co-author trailer `arena-agent` (AI agent)**; carried by **PR #385** ("Healthcare vertical audit remediation & live-gate hardening (WP-01..WP-11, WP-14, WP-16..WP-18)", user `gremu-ship-it`, merged 2026-12-03T20:51:31Z); `b7c40c9` is an ancestor of `origin/main`.
- The audit docs (cloud-verification-results.md:74,189; defects.md:44; test-plan.md:35; promotion-checklist.md:51) all require the drop be "co-signed by the **Construction vertical owner**".
- **Answer: there is NO human co-signer of record.** The only co-signature in the git/PR metadata is the AI agent (`arena-agent`); "Construction-co-signed" is an unbacked label in the migration header + audit docs. This is a decision-provenance gap of the same class as §11.2 / HEALTH-001..003. Whether to register a finding or obtain a human co-signature is **left to the principal** (no new finding ID opened unilaterally).

**(c) Realtime-publication tables — "confirm none hold patient data": CANNOT CONFIRM — the premise is FALSE.**
- Migration `20270126000000` (WP-19a / DEF-18a) idempotently adds **7 tables** to the `supabase_realtime` publication: `medication_batches`, `stock_movements`, `products`, `patient_visits`, `prescriptions`, `lab_orders`, `radiology_orders`.
- **Live (both clouds, today):** `pg_publication_tables` for `supabase_realtime` lists **exactly these 7** on prod and staging — this is live configuration, not merely migration text.
- **4 of the 7 hold patient data:** `patient_visits` and `prescriptions` (the D1/D2 PHI surfaces); `lab_orders` (`patient_id uuid NOT NULL REFERENCES public.patients(id)`, `visit_id NOT NULL REFERENCES patient_visits` — `20261229000000:357-367`); `radiology_orders` (`patient_id` — index `(business_id, patient_id, created_at DESC)`, `20270103000000:162`). Only `medication_batches` / `stock_movements` / `products` are non-PHI (patient_id column count = 0, verified).
- **Precise mitigating context (stated, not exculpatory):** publication membership alone does not bypass RLS — Supabase Realtime honours RLS policies on `postgres_changes`, so a client receives only rows its role may see, and all four PHI tables are RLS-protected. But placing PHI on the realtime surface means change events for patient visits / prescriptions / lab / radiology orders are streamed through the realtime channel. Whether PHI *should* be there is a privacy-policy decision for the principal. Recorded as a correction + observation; whether it becomes a numbered finding is the principal's call.

**(d) SECURITY DEFINER ownership — harness vs Supabase (the FORCE-RLS difference).**
- Repo evidence: **0 of 239 migrations** contain `OWNER TO` / `BYPASSRLS` / `ALTER ROLE` (verified) → ownership is never reassigned in code; the owner of every SD function = the role that applied the migration.
- **Harness:** migrations are applied by the EmbeddedPostgres bootstrap role `postgres` = a **true superuser** (`tests/release/database.mjs:30`).
- **Supabase (live-verified):** `postgres` owns **100%** of public SD functions — staging **377/377**, prod **388/388**. On Supabase `postgres` is **not** a superuser (`rolsuper=false`) but **carries `rolbypassrls=true`**; the only `rolsuper=true` role is `supabase_admin` (which owns **none** of the SD functions). `service_role` also carries BYPASSRLS.
- **The FORCE-RLS difference, precisely:** `FORCE ROW LEVEL SECURITY` forces policies to apply to the table **owner**, but superusers and BYPASSRLS roles **always** bypass RLS regardless of FORCE. So harness postgres-owned SD functions bypass RLS *as a superuser*; Supabase postgres-owned SD functions bypass *via the BYPASSRLS attribute*. **In both environments FORCE RLS (25 tables — live-verified on staging and prod, matching the D1 harness census) does NOT constrain postgres-owned SD functions.** The bypass mechanism differs; the outcome is identical.
- **Real containment = the function bodies:** `search_path` pinning (D2: 0 unpinned of 377) + internal `auth.uid()`/role guards (D2 sentinel sweep: 0 leaks across 262 candidates × 2 roles). This is exactly why D2's methodology — calling each function as `anon`/`authenticated` and checking for sentinel leaks — was the right test: given postgres-owned SD functions bypass RLS everywhere, the body guards are the only containment.
- **Drift flag (observation, not chased):** prod reports **203** public tables / **388** SD functions vs staging+harness **188 / 377** — despite both clouds being at 239/239 applied. Identical migration sets cannot yield differing counts, so prod carries **~15 tables / ~11 SD functions of out-of-band origin** not explained by the repo's 239 migrations. Flagged for prod-schema reconciliation (follow-up); the ownership answer is unaffected (postgres owns 100% in all environments).

### 12.3 Item 5 — Core cross-branch 8 checks: justified locally (not run as PASS)

**Decision: justify each (do not flip to PASS).** The 8 `BRANCH.*` checks (`tests/release/database.test.ts:125-140`, the `BRANCH_AUDIT` record + loop) are **audit-only stubs** that deliberately `throw new Blocked(...)`. They were **executed** as BLOCKED in R13 (A-02: 61 BLOCKED; §11.5 Core-33 includes cross-branch 8) — never silently passed. Re-running would only reproduce the recorded BLOCKED; the branch isolation they assert does not exist app-wide, and flipping a stub to PASS would be manufacturing a green. Sealing requires an app-wide policy reshape + a signed contract for NULL-branch rows (DEC-03 fixes NULL semantics for USER assignment only) — beyond R04/R08 scope (do-not-expand). Each check is justified below from the in-code audit record + verified citations (`can_access_branch` present in 36 migration files; `20260728000008_role_aware_master_data_rls.sql` org-wide loop; `tests/release/r08-shifts.test.ts` branch-scope proofs).

| # | Check | Branch-enforced subset (proof) | Org-wide escape path | Disposition |
| :-- | :-- | :-- | :-- | :-- |
| 1 | `BRANCH.read` | Till-family SELECTs branch-scoped via `can_access_branch` (pos_shifts / pos_cash_movements / pos_shift_closes / pos_shift_late_adjustments) — R08.SHIFT.BRANCH-SCOPED-READ | Core tables (invoices, contacts, journal_entries, products, inventory) keep org-wide `is_business_member(business_id)` SELECT (20260728000008 loop) → an A1-assigned user reads A2 data server-side | **BLOCKED — justified** (partial enforcement ≠ family proof) |
| 2 | `BRANCH.create` | `post_pos_sale` blocks cross-branch posting server-side — R08.SALE.* / R08.BRANCH.SERVER-SCOPE | Raw writer policies (invoices_writer_insert = `can_write_sales_data` org-wide; contacts/branches/inventory loops = `can_write_business_data` org-wide) let an A1 caller INSERT a document whose branch_id targets A2 | **BLOCKED — justified** (escape path; needs policy reshape + direct-API call-site audit) |
| 3 | `BRANCH.modify` | — (none proven for the family) | UPDATE writer policies (invoices_writer_update check `can_write_sales_data`; 20260728000008 writer_update loops) are org-wide — no `can_access_branch` predicate → A1 caller UPDATEs A2 rows | **BLOCKED — justified** (escape path; same reshape as create) |
| 4 | `BRANCH.reports` | POS shift report IS branch-enforced (`get_pos_shift_report` 42501 wrong-branch) — R08.REFUND.SCOPE-ATTACK, R08.SHIFT.CROSS-BRANCH-DENIED, R08.BRANCH.SERVER-SCOPE (r08-shifts.test.ts) | All other report surfaces derive from org-wide tables/views with no branch dimension; claiming "reports" branch-scoped app-wide would be manufactured | **BLOCKED — justified** (proven POS subset covered by R08; general reporting needs a product decision + package) |
| 5 | `BRANCH.inventory` | — (none) | inventory_locations carry branch_id but stock_movements / inventory_balances RLS is org-wide (`can_write_business_data` / `is_business_member` only) → A1 caller reads/moves A2 stock | **BLOCKED — justified** (escape path; needs scoped inventory policy outside R08.7) |
| 6 | `BRANCH.customers` | — (none) | contacts SELECT/INSERT/UPDATE are org-wide member/writer policies (20260728000008 loop + R04 contacts_writer_*); no branch predicate | **BLOCKED — justified** (escape path) |
| 7 | `BRANCH.financial` | — (none) | journal_entries / journal_lines + finance views are org-wide RLS (tier-based write, member-based read); no branch dimension → A1 user reads org-wide financials | **BLOCKED — justified** (flip would overclaim) |
| 8 | `BRANCH.cross-branch-admin` | POS terminal admin IS sealed (pos_terminals write/update + hard DELETE require `can_admin_business_data`; owner/admin org-wide roles per DEC-03 → assigned-scope roles have zero terminal admin in any branch) | branches / departments / inventory_locations writer policies are the broad `can_write_business_data` tier (cashier/stock_clerk/sales_clerk/… included) → an A1-assigned user creates/renames another branch | **BLOCKED — justified** (one sealed + one open surface ⇒ family not proven) |

**Verdict line:** all 8 stay **BLOCKED — justified**; no PASS claimed; remediation remains the R04/R08 policy reshape + signed NULL-branch-row contract (post-qualification WP). This historical discharge does not turn the family into a pass; the current Core verdict is **NOT VERIFIED** under CORE-002/NV-10.

**Addendum — Core item 6 branch-contract execution (2026-12-04):** `tests/release/core-branch-contract.test.ts` now provides **5/5 local PASS** regression evidence for the *current, mixed* contract (`qualification/artifacts/R7-core-branch-contract.json`): DEC-03 role/null matrix; A1 cashier invoice visibility/write denial for A2; location-derived inventory helper and raw-table denial; A2 POS-shift denial contrasted with member-visible A2 `pos_terminals`; and command-only direct journal denial. It intentionally **does not replace or flip** the eight broad `BRANCH.*` stubs: the observed terminal-register visibility is evidence of a non-enforcing row, not a cross-branch isolation success. CORE-002/NV-10 remains OPEN pending the principal's policy decision.

### 12.4 Core item 7 — historical database-spec execution/porting (current refresh 2026-12-04)

All 21 `tests/database/*.test.js` sources execute one at a time through the local-only owned-fixture adapter (`tests/release/legacy-database-runner.mjs`). The initial controlled record was **13 PASS / 8 explicit BLOCKED / 0 unclassified** (`qualification/artifacts/R7-legacy-database-ports.json`; the earlier 10/11 snapshot remains historical). A PASS only retains the original script's focused local contract; it is not a production-equivalence claim.

**Post-D current state:** 13 sources are PASS, 7 remain ordinary release BLOCKED, and `workflow_accounting.test.js` is a strict **CORE-005 expected failure**. The dedicated contract requires its precise audit-chain verifier failure and fails CI if it passes, crashes, or fails for a different reason; it is not release BLOCKED accounting. The full current local aggregation is **1103 PASS / 0 FAIL / 47 BLOCKED** (exit 2), with the scheduled nightly allowing only that committed reviewed set (`qualification/artifacts/R7-release-session2-post-d-aggregation.json`). Thus CORE-001, CORE-005, and NV-05 remain OPEN, while the prior **unattempted** condition is discharged. No product behavior or cloud state changed.

---

## Artifact index (this reclassification)

| Artifact | Content |
| :-- | :-- |
| `qualification/artifacts/A-06-retail-scenario-repaired.log` | round-1 repaired retail scenario run: 14/16, exit 1 (2 stale-expectation failures, §3) |
| `qualification/artifacts/A-07-retail-scenario-option-a.log` | **round 2:** option (a) re-run — **16/16 PASS, exit 0** (§11.6) |
| `qualification/artifacts/A-08-health-assertion-stability-15spec.diff` | **round 2:** full `5fae644..HEAD` diffs for the 15 formerly-excluded audit specs + removal/addition accounting (§11.1b) |
| `qualification/artifacts/A-03-probe-iteration-log.md` | 8-run iteration reconstruction + expected-value-prior proof (§8) |
| commits `2d8a621` + `fc8d200` | fixture repair (assertions byte-identical) and option (a) expectation change (isolated, scoped) |
| `qualification/findings-health.md` | **round 2:** HEALTH-001/002/003 — decision-pending rows (§11.2) |
| `qualification/gate-d.md` + `D1-classification-*` artifacts | **round 2:** Gate D record; D1 COMPLETE (§11.9) |
| `qualification/artifacts/R3-migration-security-live-supabase.log` | **round 3:** live Supabase catalog verification for item 4 (role attributes, SD-function ownership, RLS/FORCE counts, `supabase_realtime` publication membership, migration ledger) + git/PR provenance for items 4(a)/(b) (§12.2) |
| `qualification/artifacts/R7-core-branch-contract.json` | **current:** 5/5 local Core branch-contract outcomes; maps enforcement and explicit non-enforcement without changing CORE-002/NV-10 (§12.3 addendum) |
| `qualification/artifacts/R7-legacy-database-ports.json` + `qualification/legacy-database-porting-triage.md` | Historical initial controlled matrix: all 21 historical DB scripts executed under owned local isolation; 13 PASS / 8 explicit current-contract BLOCKED. The post-D triage distinguishes the strict CORE-005 expected-failure contract. |
| `qualification/artifacts/R7-release-legacy-aggregation.json` | **Historical pre-Session-2** full R13 aggregation: exactly the 21 controlled legacy rows (13 PASS / 8 BLOCKED), no generic `LEGACY.<spec>` duplicates; its outer 1092 PASS / 2 FAIL / 48 BLOCKED result includes the then-open MFG-001 and CORE-003 failures. It is not current Session-2 release evidence. |
| `qualification/artifacts/R7-release-session2-aggregation.json` | **Pre-D Session 2** local run: 1103 PASS / 0 FAIL / 48 BLOCKED. |
| `qualification/artifacts/R7-release-session2-post-d-aggregation.json` | **Post-D Session 2** local run: 1103 PASS / 0 FAIL / 47 BLOCKED; separate CORE-005 expected failure observed and committed nightly allowlist current. |
| prior artifacts | A-00…A-05 (see `gate-a.md` §7) |