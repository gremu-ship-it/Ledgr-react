# Health & Clinic Vertical — QA Verification & Retest Plan

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:30:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`)

---

## 1. Three-Tier Automated Test Architecture + Excluded Contract Check

### Tier 1 — Default Unit & Fixed-Defect Suite (`npm test`, `vitest.config.ts`)
- **Command:** `npm run typecheck && npm run lint && npm test`
- **Included Healthcare Tests:** All `src/**/__tests__/*` healthcare suites (`usePermissions.clinical.test.ts`, `rlsRoleParity.test.ts`, `healthcareService.test.ts`, `inpatientService.test.ts`, `insuranceService.test.ts`, etc.) **plus** the `8` green fixed-defect audit specs (`DEF-01`, `DEF-04c`, `DEF-04d`, `DEF-05`, `DEF-07`, `DEF-08`, `DEF-11`, `RECON-01`).
- **Rule:** Every fixed defect runs green in the default `npm test` (or `tests/release/`) suite.

### Tier 2 — Open / Red-by-Default Audit Suite & Fail-for-Right-Reason CI Contract
- **Audit Command:** `npx vitest run --config tests/audit/healthcare/vitest.config.ts`
- **CI Contract Command (wired in `.github/workflows/ci.yml`):** `node scripts/ci/verify-excluded-audit-failures.mjs`
  - Executes all `15` excluded specs (`DEF-02`, `DEF-03`, `DEF-04a`, `DEF-04b`, `DEF-04e`, `DEF-06a`, `DEF-06b`, `DEF-09`, `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-10d`, `DEF-12`, `DEF-13`, `DEF-14`) and asserts **every excluded spec fails strictly on its expected defect assertion** (failing CI if a spec breaks from import/syntax errors or silently passes without being promoted to `vitest.config.ts`).

### Tier 3 — Live Embedded PostgreSQL 17.10 & Chromium PWA Release Suite (`tests/release/`)
- **Command:** `npx vitest run --config tests/release/vitest.config.ts tests/release/healthcare-*.test.ts` (and `LEDGR_R13_LIVE_UUID_SHAPE=1`)
- **Current Status:** **`7/7` files (`17/17` tests) PASS** across both DB shapes and headless Chromium Workbox PWA.
- **CI Split (`.github/workflows/ci.yml`):** Per-PR runs types + 4 fast PG suites + `verify-excluded-audit-failures.mjs`; nightly runs all `7` suites on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1` shapes.

---

## 2. Canonical Open Work Packages (`WP-05`..`WP-08`, `WP-12`..`WP-15`, `WP-18`, `WP-19`)

1. **WP-05 (`DEF-04a`, `DEF-04b` routing):** Fail closed on AR GL / closed-period errors in `finalizeVisitInvoice` (plus recommended single-transaction `finalize_and_pay_visit_invoice` RPC hardening); route `createInvoiceForVisit` via `repos.invoice.createWithLines`.
2. **WP-06 (`DEF-04e`):** Propagate `syncBatchReceiptToStockAndGl` errors in `createMedicationBatch`.
3. **WP-07 (`DEF-10a`, `DEF-10c` — P0 Patient Safety):** Require mandatory override confirmation/reason for allergy/interaction prescribing (`ConsultationRoomPage.tsx`); block overwriting verified `lab_order_items` (`recordLabResult`).
4. **WP-08 (`DEF-02b`, `DEF-10b`, `DEF-10d`, `DEF-14`):** `BEFORE UPDATE` trigger on `patient_visits` enforcing `triage_write` on vitals/triage/clinical stage (`DEF-02b`), consultation signed-note lock + addenda (`DEF-10b`), `trg_audit_*` clinical audit triggers (`DEF-10d`), `FORCE ROW LEVEL SECURITY` on core PHI tables (`DEF-14`).
5. **WP-12 (`DEF-09` ONLY):** Bill `quantity_dispensed` and restore consultation-fee gating (`buildBillItems` / `getPatientVisitBill`).
6. **WP-13 (`MON-01` / `RECON-01` ONLY):** Minor-unit (or DB `numeric`) + largest-remainder allocation for `calculateSplitBill`, `applyCopayCap`, `calculateDoctorCommission`, backed by randomized property tests.
7. **WP-14 (`DEF-06a` UI, `DEF-06b`, `DEF-12` P0, `DEF-13`):** Appointment Cancel/Reschedule UI, redacting PHI from `wa.me`/`sms:` URLs, healthcare table exports + documented backup/restore drill (`DEF-12`), Patient Edit modal + reception check-in landing route.
8. **WP-15 (`DEF-03` — P0):** Full `branch_id` multi-site isolation across healthcare schema/services/UI.
9. **WP-18 (Interim Guard + RFI Drop):** Interim `HEALTHCARE` 2nd-branch guard in `BranchRepository` (+ DB check handling production `Demo company Ltd`'s `6` branches), plus Construction-co-signed migration dropping the 9-arg `create_construction_rfi` overload.
10. **WP-19 (`DEF-18a`, `DEF-18b`, `ENV-SMTP-01`, `DEF-19`):** Commit `supabase_realtime` publication migration (`DEF-18a`), restore staging `realtime` health (`DEF-18b`), fix staging `site_url`/SMTP + pre-flight prod auth (`ENV-SMTP-01`), resolve `MEDICAL_TAX_RATE = 0` jurisdiction review (`DEF-19`), and keep `verify-excluded-audit-failures.mjs` green.
11. **Cloud Stack Gate (`cloud-verification-results.md`):** Attach `authorization.md`, run staging `migration repair`, verify 8 Edge Functions, GoTrue invite/OTP/JWT, Realtime WS + Clinic B RLS isolation, and staging smoke from an environment with `*.supabase.co` egress.

---

## 3. Exit Criteria for Production Sign-Off

1. Every §3 / `P0` defect (`DEF-03`, `DEF-04a`, `DEF-04b` routing, `DEF-04e`, `DEF-10a`, `DEF-10c`, `DEF-12` + documented restore drill) is closed, `DEF-02b` is closed or formally accepted, and legacy `inpatientService.ts` non-atomic client fallback is removed (`DEF-04d`).
2. `npm run verify` (`typecheck`, `lint`, `test`, `test:release:types`, `test:release`, `build`) + `node scripts/ci/verify-excluded-audit-failures.mjs` exit `0` on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1` shapes.
3. Cloud verification (`docs/audit/health-vertical/cloud-verification-results.md`) is green across `migration repair`, 8 Edge Functions, GoTrue (`ENV-SMTP-01`), Realtime (`DEF-11`/`DEF-18a`/`DEF-18b`), and staging PWA smoke.
4. Networked `npm audit` reports `0` unmitigated critical/high runtime CVEs.
5. Open product decisions (`questions-for-product-team.md`) and human sign-off (`docs/audit/health-vertical/sign-off.md`) are recorded.
