# Gate A — Reclassification (per-vertical verdicts)

| | |
| :-- | :-- |
| **Document** | Reclassification of Gate A per principal directive 2026-12-04 (UTC). **Supersedes the single overall verdict in `gate-a.md` §6**; `gate-a.md` remains the as-executed record. |
| **Repo state** | `arena/863f6b60-ledgr-react`; repair commit follows `284199b` (fixture repair, isolated); this document + evidence in the subsequent qualification commit. |
| **Engines** | embedded PostgreSQL 17.10, 239-migration replay, node v22.22.3; T1 = Vitest 394-file default suite. Local-only; synthetic data; zero production writes. |
| **Basis** | Executed evidence A-00…A-06 (artifact index in `gate-a.md` §7 + this document), register files, migration catalog, git history. |

## Verdict summary (per vertical — no single overall verdict)

| Vertical | Verdict | Basis (one line) |
| :-- | :-: | :-- |
| **Core** | 🟢 **GREEN** | All four mandated workflows have executed PASS evidence (0 FAIL in 1049 R13 checks; 33 Core BLOCKED rows are environmental, documented, ≠ PASS and ≠ FAIL); CORE-001/R-13 registered. |
| **Construction** | 🟡 **NOT VERIFIED** | Procurement/GRN/issue/BOQ/branch-scope legs executed PASS, **but the mandated progress-certificate → retention → invoice → payment chain was NOT RUN** (§4) — no live asset executes it; CPA family is migration-convergence, not a business journey. |
| **Manufacturing** | 🟢 **GREEN** | MFG family 51/51 + probe L2 executed the R-04 tie: WO completion → backflush → sale COGS **= 400.00 measured (production cost), not 999 (purchase-price discriminator)**; cancel-path posts 0 journals. |
| **Retail/POS** | 🟡 **NOT VERIFIED** | Per directive: marked NOT VERIFIED. Fixture repaired for both drift points (§3, assertions unchanged) and executed: **14/16 pass**; the 2 failures are stale *expectations* against the plan-gated wrapper's pre-validation — adjudication required (assertion changes were forbidden in the repair). |
| **Health** | 🟢 **GREEN** *(local scope)* | **No open P0 register rows** (§5 rule applied); 24/24 journey-spec tests + RECON-01 (T1) + H01–H06 executed PASS. Carried: P1 ops items (DEF-18b, ENV-SMTP-01 — WP-19b), WP-20 post-promotion cleanup, production restore drill **NOT RUN** (human owner, NV-08). |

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

## 4. Construction — progress-certificate → retention → invoice → payment: **NOT RUN** (directive item 3)

- **Decision: NOT RUN**, fail-closed. The test plan's Gate A "new work" column called for this E2E leg; it was not built during the Gate A session, and no existing asset executes it.
- **What exists:** schema + RPC chain (`20261031000001_construction_progress_valuations.sql`: `create_valuation`, `create_certificate_from_valuation`, `generate_invoice_from_valuation`, `project_retention_ledger`, retention receivable subtype `20261031000000`; payment via core `record_invoice_payment`). T1 unit-level coverage is green inside 394f/2768t (`constructionValuationsMigration.test.ts`, `paymentCertificatesMigration.test.ts`, `constructionExistingSchemaConvergence.test.ts`).
- **What the R13 construction families actually are:** CP/CPB/CPV/BOQ = procurement, branch scope, provisioning, BOQ (business, executed PASS); **CPA = migration-convergence/schema-identity** ("FULL-PENDING-CHAIN … preserving table/row-type/RPC/index/FK identities", "RETENTION-CHECK … drop constraint project_retention_ledger_amount_check") — schema work, not a business journey. Gate C (migration identity by `regprocedure`) is CPA's natural owner.
- **Remediation path:** build the E2E probe (project → valuation → certificate → retention ledger → invoice → payment, asserting ledger rows, GL, and numbering) as a follow-up, or formally accept the T1 schema coverage + this NOT-RUN record. Until then, **Construction = NOT VERIFIED**. Recorded as **NV-09** in the waiver ledger.

## 5. Health register — every row, current status, fixing commit (directive item 4)

Source: `docs/audit/health-vertical/defects.md` v1.2 (LOCKED SSOT @ `7c6731d`). **Open-P0 rule applied: no register row with an open P0 exists → Health is GREEN on that rule**, with the carried items below stated explicitly.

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

## 7. "154 → 239 migrations" explained (directive item 6)

| Number | What it is | Source |
| :-: | :-- | :-- |
| **154** | **A typo** in the earlier health-vertical doc `live-verification-results.md` ("154 repository migration files"). Never an actual count. | corrected in `cloud-verification-results.md` §0.1 "Why 231 vs 154 (Correction to Prior Docs)" |
| **231** | Actual file count at the 2026-12-03 cloud verification: `20250101000000` → `20270119000000`, matching staging's `supabase_migrations.schema_migrations` **231 rows** (225 matched 1-to-1 + 6 MCP-stamped versions `20261203121602`–`121740` representing repo `20270114000000`–`20270119000000`; 0 staging-only). | `cloud-verification-results.md` §0.1/§0.2 |
| **239** | Current repo HEAD/`7c6731d`: 231 + **8 program migrations** `20270120000000`–`20270127000000` (WP-08a…WP-19a + dispatch fix, PR #387). These 8 are exactly the set **not yet applied to staging or prod** (`baseline.md` lines 73/83). | `git ls-tree` counts: `90dd633`=225, `7c6731d`=239, HEAD=239 |

Prod `Ledgr` sits at `20270113000000` (= the 225-version line); staging carries the 6 healthcare remediations under MCP timestamps; repo is at 239. No migration was ever removed (delta additive, zero removals) — the chain 154(typo)→231→239 is correction + addition only. Gate C must reconcile staging's 6 MCP versions against the repo's 8 unapplied files (baseline A.4 caveat; replay identity by `regprocedure`).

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
2. **ENV-SMTP-01 (P1, OPEN) — hard promotion prerequisite:** custom SMTP configured AND live-tested on **both** staging and prod (`smtp_host: null` on both today); staging `site_url` currently points at the **prod origin** (misconfiguration to fix first); prod pre-flight `site_url` `ledgr-react-gremu.vercel.app`.
3. **`authorization.md` incomplete** → no announced staging window → local-only constraint stands (Gates G/I staging legs route to NOT-VERIFIED until completed).
4. **Qualification incomplete:** gates B–J pending (D next per directive); automatic-RED gates (D) not yet run.
5. **WP-20** is designed to execute *after* promotion + 72h hypercare (client fallback removal) — sequencing dependency, not a blocker to deploying, but must be scheduled.
6. Deploy execution belongs to the **release owner (Alexander Gremu)** via Vercel/Supabase ops; the qualification engagement performs zero production writes. The connected supabase/vercel apps do not change this.

---

## Artifact index (this reclassification)

| Artifact | Content |
| :-- | :-- |
| `qualification/artifacts/A-06-retail-scenario-repaired.log` | repaired retail scenario run: 14/16, exit 1 (2 stale-expectation failures, §3) |
| `qualification/artifacts/A-03-probe-iteration-log.md` | 8-run iteration reconstruction + expected-value-prior proof (§8) |
| repair commit (follows `284199b`) | `tests/retail/retail-scenario.test.ts` — fixture-only diff, assertions byte-identical (§3) |
| prior artifacts | A-00…A-05 (see `gate-a.md` §7) |