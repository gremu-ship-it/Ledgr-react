# Health & Clinic Vertical — QA Verification & Retest Plan

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Locked SSOT v1.1)

---

## 1. Three-Tier Automated Test Architecture + Excluded Contract Check

### Tier 1 — Default Unit & Fixed-Defect Suite (`npm test`, `vitest.config.ts`)
- **Command:** `npm run typecheck && npm run lint && npm test`
- **Included Healthcare Tests:** All `src/**/__tests__/*` healthcare suites **plus** the `8` green fixed-defect audit specs (`DEF-01`, `DEF-04c`, `DEF-04d`, `DEF-05`, `DEF-07`, `DEF-08`, `DEF-11`, `RECON-01`).
- **Rule:** Every fixed defect runs green in the default `npm test` (or `tests/release/`) suite.

### Tier 2 — Open / Red-by-Default Audit Suite & Fail-for-Right-Reason CI Contract
- **Audit Command:** `npx vitest run --config tests/audit/healthcare/vitest.config.ts`
- **CI Contract Command (wired in `.github/workflows/ci.yml`):** `node scripts/ci/verify-excluded-audit-failures.mjs`
  - Executes all `15` excluded specs (`DEF-02`, `DEF-03`, `DEF-04a`, `DEF-04b`, `DEF-04e`, `DEF-06a`, `DEF-06b`, `DEF-09`, `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-10d`, `DEF-12`, `DEF-13`, `DEF-14`) and asserts **every excluded spec fails strictly on its expected defect assertion** (`15/15 PASS`).

### Tier 3 — Live Embedded PostgreSQL 17.10 & Chromium PWA Release Suite (`tests/release/`)
- **Command:** `npx vitest run --config tests/release/vitest.config.ts tests/release/healthcare-*.test.ts` (and `LEDGR_R13_LIVE_UUID_SHAPE=1`)
- **Current Status:** **`7/7` files (`17/17` tests) PASS** across both DB shapes and headless Chromium Workbox PWA.
- **CI Split (`.github/workflows/ci.yml`):** Per-PR runs types + 4 fast PG suites + `verify-excluded-audit-failures.mjs`; nightly runs all `7` suites on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1` shapes.

---

## 2. Local-Only Remediation Order (While `authorization.md` Remains Open)

*Rules: One WP per PR/commit unit, strict red → green progression, live-gate acceptance against PG 17.10 / Chromium.*

1. **WP-07 (`DEF-10a`, `DEF-10c` — P0 Patient Safety):** Require mandatory override confirmation/reason for allergy/interaction prescribing (`ConsultationRoomPage.tsx`); block overwriting verified `lab_order_items` (`recordLabResult`).
2. **WP-08a (Single Trigger/RLS SQL Migration — `DEF-02b` P0, `DEF-10d` P1, `DEF-14` P2):** `BEFORE UPDATE` trigger on `patient_visits` enforcing `triage_write` on vitals/triage/clinical stage columns (`DEF-02b`), `trg_audit_*` clinical audit triggers (`DEF-10d`), `FORCE ROW LEVEL SECURITY` on core PHI tables (`DEF-14`). *(Followed separately by **`WP-08b`** for `DEF-10b` signed consultation lock + addenda.)*
3. **WP-05 (`DEF-04a`, `DEF-04a-RPC`, `DEF-04b` routing — P0 Financial Integrity):** Fail closed on AR GL / closed-period errors in `finalizeVisitInvoice`, ship atomic `finalize_and_pay_visit_invoice` RPC (`DEF-04a-RPC`), and route `createInvoiceForVisit` via `repos.invoice.createWithLines`.
4. **WP-06 (`DEF-04e` — P0 Inventory/GL):** Propagate `syncBatchReceiptToStockAndGl` errors in `createMedicationBatch`.
5. **WP-14 (`DEF-12` P0 & `DEF-06b` first; `DEF-06a` UI, `DEF-13`):** Healthcare table exports + documented restore drill + DSR (`DEF-12`), redact PHI from `wa.me`/`sms:` URLs (`DEF-06b`), Cancel/Reschedule UI (`DEF-06a`), Patient Edit + reception check-in landing route (`DEF-13`).
6. **WP-18 (Interim Guard + RFI Drop):** Interim `HEALTHCARE` 2nd-branch guard in `BranchRepository` (handling prod `Demo company Ltd`'s `6` branches) + Construction-co-signed migration dropping the 9-arg `create_construction_rfi` overload.
7. **WP-12 (`DEF-09` ONLY):** Bill `quantity_dispensed` and restore consultation-fee gating (`buildBillItems` / `getPatientVisitBill`).
8. **WP-13 (`MON-01` / `RECON-01` ONLY):** Minor-unit (or DB `numeric`) + largest-remainder allocation for `calculateSplitBill`, `applyCopayCap`, `calculateDoctorCommission`, backed by randomized property tests.
9. **WP-15 (`DEF-03` — P0, Decision-Gated):** Full `branch_id` multi-site isolation across healthcare schema/services/UI.
10. **WP-19a (Agent) & WP-19b (Ops) + Cloud Gate:** Idempotent `DO`-block `supabase_realtime` publication migration (`DEF-18a`) + `DEF-19` tax review (`WP-19a`); staging `realtime` recovery (`DEF-18b`) + SMTP configured & live-tested on **both staging and prod** + canonical `site_url` (`WP-19b`); staging `migration repair`, 8 Edge Functions, GoTrue, Realtime WS, and staging smoke once `authorization.md` is provided.
11. **WP-20 (Post-Promotion Cleanup):** Remove temporary `isRpcMissingError` legacy non-atomic client fallback in `src/services/inpatientService.ts` (`DEF-04d`) after `20270118000000` is promoted and 72h hypercare completes.

---

## 3. Exit Criteria for Production Sign-Off

1. Every §3 / `P0` blocker (`DEF-02b` or signed acceptance, `DEF-03`, `DEF-04a` + `DEF-04a-RPC`, `DEF-04b` routing, `DEF-04e`, `DEF-10a`, `DEF-10c`, `DEF-12` + documented restore drill) is closed.
2. `npm run verify` (`typecheck`, `lint`, `test`, `test:release:types`, `test:release`, `build`) + `node scripts/ci/verify-excluded-audit-failures.mjs` exit `0` on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1` shapes.
3. Custom SMTP is configured AND live-tested on **both staging and production** (`ENV-SMTP-01` / `WP-19b`), and `cloud-verification-results.md` is green across `migration repair`, 8 Edge Functions, GoTrue, Realtime (`DEF-11`/`DEF-18a`/`DEF-18b`), and staging PWA smoke.
4. Networked `npm audit` reports `0` unmitigated critical/high runtime CVEs.
5. Open product decisions (`questions-for-product-team.md`) and human sign-off (`docs/audit/health-vertical/sign-off.md`) are recorded.
