# Health & Clinic Vertical — QA Verification & Retest Plan

**As-Of Branch / Date:** `arena/0bc31ffb-ledgr-react` @ `2026-12-02` UTC (Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`)

---

## 1. Three-Tier Automated Test Architecture

### Tier 1 — Default Unit & Fixed-Defect Suite (`npm test`, `vitest.config.ts`)
- **Command:** `npm run typecheck && npm run lint && npm test`
- **Included Healthcare Tests:** All `src/**/__tests__/*` healthcare suites (`usePermissions.clinical.test.ts`, `rlsRoleParity.test.ts`, `healthcareService.test.ts`, `inpatientService.test.ts`, `insuranceService.test.ts`, etc.) **plus** the `8` green fixed-defect audit specs (`DEF-01`, `DEF-04c`, `DEF-04d`, `DEF-05`, `DEF-07`, `DEF-08`, `DEF-11`, `RECON-01`).
- **Rule:** Every fixed defect runs green in the default `npm test` (or `tests/release/`) suite.

### Tier 2 — Open / Red-by-Default Audit Suite (`tests/audit/healthcare/vitest.config.ts`)
- **Command:** `npx vitest run --config tests/audit/healthcare/vitest.config.ts`
- **Excluded from `vitest.config.ts` until fixed:** `DEF-03`, `DEF-04a`, `DEF-04b` (repo routing), `DEF-04e`, `DEF-06a` (Cancel/Reschedule UI), `DEF-06b`, `DEF-09`, `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-10d`, `DEF-12`, `DEF-13`, `DEF-14`, plus `DEF-02` (superseded by `usePermissions.clinical.test.ts` + `tests/release/healthcare-rbac-rls.test.ts`).

### Tier 3 — Live Embedded PostgreSQL 17.10 & Chromium PWA Release Suite (`tests/release/`)
- **Command:** `npx vitest run --config tests/release/vitest.config.ts tests/release/healthcare-*.test.ts` (and `LEDGR_R13_LIVE_UUID_SHAPE=1`)
- **Current Status:** **`7/7` files (`17/17` tests) PASS** across both DB shapes and headless Chromium Workbox PWA (`healthcare-dispense-stock`, `healthcare-sequence-rpcs`, `healthcare-rbac-rls`, `healthcare-races-appointments-invoices`, `healthcare-inpatient-adt`, `healthcare-insurance-claims`, `healthcare-pwa-phi-cache`).
- **CI Split (`.github/workflows/ci.yml`):** Per-PR runs types + 4 fast PG suites; nightly runs all `7` suites on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1` shapes.

---

## 2. Remaining Open Work Packages & Verification Targets

1. **WP-05 (`DEF-04a`, `DEF-04b` routing):** Fail closed on AR GL / closed-period errors in `finalizeVisitInvoice`; route `createInvoiceForVisit` via `repos.invoice.createWithLines`.
2. **WP-06 (`DEF-04e`):** Propagate `syncBatchReceiptToStockAndGl` errors in `createMedicationBatch`.
3. **WP-07 (`DEF-10a`, `DEF-10c` — P0 Patient Safety):** Require mandatory override confirmation/reason for allergy/interaction prescribing (`ConsultationRoomPage.tsx`); block overwriting verified `lab_order_items` (`recordLabResult`).
4. **WP-08 (`DEF-10b`, `DEF-10d`, `DEF-14`):** Consultation signed-note lock + addenda, `trg_audit_*` clinical audit triggers, `FORCE ROW LEVEL SECURITY` on core PHI tables.
5. **WP-12 (`DEF-09`):** Bill `quantity_dispensed` and resolve tax treatment per product/line.
6. **WP-13 (`MON-01` / `RECON-01`):** Minor-unit (or DB `numeric`) + largest-remainder allocation for `calculateSplitBill`, `applyCopayCap`, `calculateDoctorCommission`, backed by randomized property tests.
7. **WP-14 (`DEF-06a` UI, `DEF-06b`, `DEF-12` P0, `DEF-13`):** Appointment Cancel/Reschedule UI, redacting PHI from `wa.me`/`sms:` URLs, healthcare table exports + documented backup/restore drill (`DEF-12`), Patient Edit modal + reception check-in landing route.
8. **WP-15 (`DEF-03` — P0):** Interim 2nd-branch block for `HEALTHCARE` orgs (`BranchRepository`), followed by full `branch_id` multi-site isolation across healthcare schema/services/UI.
9. **Cloud Stack Gate (`cloud-verification-results.md`):**
   - Attach `authorization.md` + window announcement, execute `ledgr-staging` `migration repair` (`20261203121602`–`20261203121740` → `20270114000000`–`20270119000000`).
   - Add `supabase_realtime` publication migration (`DEF-18`) + restore staging `realtime` health (`DEF-11`).
   - Configure staging GoTrue (`ENV-SMTP-01`), then verify 8 Edge Functions, GoTrue invite/OTP/JWT, Realtime WS + Clinic B RLS isolation, and staging smoke from an environment with `*.supabase.co` egress.

---

## 3. Exit Criteria for Production Sign-Off

1. Every §3 / `P0` defect (`DEF-03`, `DEF-04a`, `DEF-04b` routing, `DEF-04e`, `DEF-10a`, `DEF-10c`, `DEF-12` + documented restore drill) is closed and green in `npm test` + `tests/release`.
2. `npm run verify` (`typecheck`, `lint`, `test`, `test:release:types`, `test:release`, `build`) exits `0` on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1` shapes.
3. Cloud verification (`docs/audit/health-vertical/cloud-verification-results.md`) is green across `migration repair`, 8 Edge Functions, GoTrue, Realtime (`DEF-11`/`DEF-18`), and staging PWA smoke.
4. Networked `npm audit` reports `0` unmitigated critical/high runtime CVEs.
5. Open product decisions (`questions-for-product-team.md`) and human sign-off (`docs/audit/health-vertical/sign-off.md`) are recorded.
