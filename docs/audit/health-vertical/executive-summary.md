# Health & Clinic Vertical — Executive QA Summary

**Repository:** `gremu-ship-it/Ledgr-react`  
**Branch / Commit:** `arena/0bc31ffb-ledgr-react` @ `9131c31` (WP-01 + WP-02 complete; branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Audit Posture:** Static baseline audit (`9f03f9b`) + WP-01 typed schema regeneration (`974726d`) + WP-02 `DEF-01` UUID idempotency fix (`9131c31`) + Live Verification Gate executed on disposable `embedded-postgres` v17.10 and real headless Chromium + Workbox PWA (`docs/audit/health-vertical/live-verification-results.md`; zero mutations to production `Ledgr` / `hsuhuvuxfuufrlejsatw` or real staging `ledgr-staging` / `bkxzgkurcqvccsdjmqzg`).  
**Release Verdict:** **NOT READY — DO NOT SHIP** (Live Verification Gate: **FAIL** on Items 2, 3, 4, 5, 6; **PASS** on Item 1 schema types, `DEF-01` WP-02 live fix verification, & Item 7 cross-vertical regression; Edge Functions / Realtime / GoTrue **NOT VERIFIED**)

---

## 1. Direct Verdict Against the Three QA Questions

1. **Completeness — FAIL:** Intended clinic roles cannot complete start-to-finish workflows including corrections and cancellations without manual DB intervention. Visit cash/card/mobile-money settlement fails 100% against Postgres (`DEF-01`), appointment check-in writes a non-existent column (`DEF-06a`), Patient Edit and Appointment Cancel/Reschedule UIs are absent (`DEF-06a`, `DEF-13`), reception check-in redirects to a doctor-only route (`DEF-13`), visit refunds/credit notes and patient stock returns have no UI/policy, and business backup exports omit all healthcare tables (`DEF-12`).
2. **Integrity — FAIL:** Multi-table financial, inventory, dashboard, and clinical handoffs are non-atomic or schema-drifted: AR GL posting errors are swallowed while marking invoices paid (`DEF-04a`), visit invoice creation bypasses `repos.invoice.createWithLines` and lacks a duplicate-invoice guard (`DEF-04b`), prescribed rather than dispensed quantities are billed (`DEF-09`), split-bill insurer invoices stay `draft` and claim settlements do not update `claim.invoice_id` (`DEF-04c`), inpatient ADT flows (`admit`/`transfer`/`discharge`) have incomplete error rollback (`DEF-04d`), medication batch stock-GL sync swallows errors (`DEF-04e`), executive/AI dashboards query non-existent columns/tables (`DEF-07`, `DEF-08`), and zero `audit_log` triggers protect clinical tables (`DEF-10d`).
3. **Isolation — CONDITIONAL FAIL:** Cross-vertical capability isolation (`HEALTHCARE` vs `CONSTRUCTION`, `MANUFACTURING`, `RETAIL`) and Zustand/QueryCache org switching **PASS** in code and unit suites. However, **role, site, and PHI privacy isolation FAIL**: `usePermissions.ts` overrides conservative base roles (`viewer`/`auditor`) to `canWrite: true` (`DEF-02`), RLS ignores `triage_write` and grants clinical read/write when `clinical_role IS NULL` (`DEF-02`), zero `branch_id` multi-site isolation exists (`DEF-03`), and Workbox `ledgr-api-cache` caches PHI REST GETs for 24 hours (`DEF-05`).

---

## 2. Health & Clinic A–M Scorecard (0–5 Scale)

*Rubric: `0 = Missing/Unimplemented`, `1 = Broken/Unsafe`, `2 = Partial/Non-Atomic`, `3 = Works for Happy Path Only`, `4 = Complete with Minor Gaps`, `5 = Production-Ready & Verified`.*

| Code | Domain | Score | Rationale |
| :---: | :--- | :---: | :--- |
| **A** | Clinic Setup, Multi-Site & Catalogue | **2 / 5** | Catalogue & department cost centres (`20270111000000`) work, **but** zero `branch_id` campus isolation exists across clinic modules (`DEF-03`). |
| **B** | Patient Registry, Identifiers & Consent | **2 / 5** | Sequential MRN + search work, **but** no duplicate patient detection/merge, no Edit Patient UI/service (`DEF-13`), no consent/attachment UI, and reception Check In routes to Consultation (`DEF-13`). |
| **C** | Scheduling, Appointments & Check-In | **1 / 5** | `checkInAppointment` crashes on non-existent `patient_visits.chief_complaint` (`DEF-06a`), no slot-concurrency guard, no Cancel/Reschedule UI, and patient name/visit details leak in WhatsApp/SMS URLs (`DEF-06b`). |
| **D** | Nurse Triage & Queue Management | **3 / 5** | Acuity sorting & red-flag triage rules work (`clinicalFlowService.ts`), **but** RLS ignores `triage_write` (`DEF-02`) and queues are not branch-scoped (`DEF-03`). |
| **E** | Encounter Documentation & Clinical Safety | **1 / 5** | Consultation allergy/interaction banners are non-blocking (`DEF-10a` **P0**), signed notes are mutable in place with no lock/addendum (`DEF-10b`), and zero clinical audit triggers exist (`DEF-10d`). |
| **F** | Lab & Radiology Orders & Results | **2 / 5** | Barcode allocation, critical/abnormal classification, and unmatched-item rejection work, **but** `recordLabResult` can silently overwrite verified results (`DEF-10c` **P0**). |
| **G** | Pharmacy Dispensing & Medical Inventory | **3 / 5** | `dispense_prescription_item` RPC enforces FEFO, row locks, expiry & COGS, **but** `syncBatchReceiptToStockAndGl` swallows errors (`DEF-04e`), `MedicalInventoryStation` subscribes to invalid table `'pharmacy'` (`DEF-11`), and billing ignores `quantity_dispensed` (`DEF-09`). |
| **H** | Inpatient ADT & Ward Operations | **2 / 5** | Bed-night/transfer charge calculation works (`calculateBedNights`), **but** `admit`/`transfer`/`discharge` are non-atomic client multi-writes with incomplete rollback (`DEF-04d`). |
| **I** | Patient Billing, Payments & Tax | **1 / 5** | `finalizeAndPayVisitInvoice` crashes 100% on `record_invoice_payment` UUID `p_client_key` (`DEF-01` **P0**), swallows AR GL/period-lock errors (`DEF-04a`), bypasses `repos.invoice.createWithLines` (`DEF-04b`), hardcodes `vat_exempt`, and lacks refunds/credit notes. |
| **J** | Insurance / HMO Split Billing & Claims | **2 / 5** | Pure split/copay-cap/settlement GL math reconciles cleanly, **but** split insurer invoices stay `draft` and claim settlement skips `claim.invoice_id` payment updates (`DEF-04c`). |
| **K** | Doctor Commissions & Dashboards / AI | **1 / 5** | Commission accrual/payout GL builders balance, **but** executive dashboard (`DEF-07`) and AI metrics (`DEF-08`) fail on schema-drifted column/table/status names. |
| **L** | RBAC, Multi-Tenancy, Audit & PHI Privacy | **1 / 5** | `usePermissions` escalates `viewer`/`auditor` (`DEF-02`), RLS `clinical_role IS NULL` leaks clinical access (`DEF-02`), Workbox caches PHI GETs (`DEF-05`), backups omit clinic tables (`DEF-12`), and zero clinical audit triggers exist (`DEF-10d`). |
| **M** | Cross-Vertical Isolation & ERP Coexistence | **4 / 5** | `HEALTHCARE` capability gates cleanly isolate Construction, Manufacturing, and Retail/POS (`111/111` tests pass); only minor clinic-to-ERP `branch_id` and `patients`↔`contacts` policy gaps remain. |

**Overall Weighted Readiness Score:** **24 / 65 (37%) — NOT READY**

---

## 3. What the Green Test Suite Does NOT Prove

Passing `npm run typecheck` (`exit 0`) and `npx vitest run` (`365/365` test files, `2,650/2,650` tests — including `12/12` healthcare service suites / `157` tests and `14/14` healthcare RBAC/UI/migration suites / `83` tests) **does not establish production readiness** for five concrete reasons observed during this audit:

1. **Mocked Data Access Masked Breaking SQL Contract Failures:** Every service unit test in `src/services/__tests__/*Service.test.ts` stubs `supabase.from` / `supabase.rpc` / `repos`. Because mocks accepted whatever strings the TypeScript service sent, the green suite completely missed:
   - `finalizeAndPayVisitInvoice` passing non-UUID `hc-pay:...` into Postgres `record_invoice_payment(..., p_client_key uuid)` (`22P02` crash, `DEF-01`),
   - `checkInAppointment` writing non-existent `patient_visits.chief_complaint` (`DEF-06a`),
   - `healthcareDashboardService` selecting non-existent `doctor_fee_earnings.net_doctor_fee` and filtering status `'settled'` (`DEF-07`), and
   - `fetchHealthcareAiMetrics` querying non-existent `ward_beds`, `insurer_approved_amount`, and `'partially_approved'` (`DEF-08`).
2. **Migration Contract Tests Assert Regex/Strings, Not Live Execution:** `src/lib/__tests__/healthcare*Migration.test.ts` read `.sql` files with regexes. They did not execute PostgreSQL `CREATE`/`ALTER`/RLS/triggers against a real engine, leaving `triage_write` policy omission, `clinical_role IS NULL` leaks, `0` `FORCE ROW LEVEL SECURITY` tables, `14` no-policy public tables, and missing `trg_audit_*` clinical triggers unflagged.
3. **Pure Math Tests Do Not Test Multi-Step Partial Failure or Concurrency:** Unit tests verified `calculateSplitBill`, `calculateBedNights`, and `pickFefoBatch` in isolation, **not** concurrent slot double-booking, concurrent MRN allocation races, partial failure rollback in `admitPatientToBed`/`dischargePatient`, or `buildBillItems` billing prescribed vs dispensed quantities.
4. **No Real Browser / Service Worker Cache Inspection Ran:** Unit tests on `swApiCachePolicy.ts` only verified that financial endpoints (`invoices`, `payments`) return `true`; no test asserted that PHI endpoints (`patients`, `clinical_consultations`, `lab_order_items`) are excluded from Workbox `ledgr-api-cache`.
5. **No End-to-End Multi-Role / Multi-Site Journey Executed:** No live Playwright + Supabase test verified a clinic user switching between Clinic A (Site 1 / Site 2) and Clinic B across all 8 clinical roles (`reception`, `nurse`, `clinician`, `lab_tech`, `radiologist`, `pharmacist`, `billing_clerk`, `medical_director`) plus `viewer` / `auditor` / `accountant`.

---

## 4. Top Release Blockers (P0)

1. **`DEF-01` [P0 — FIXED in WP-02 (`9131c31`), verified live]:** `finalizeAndPayVisitInvoice` previously passed non-UUID `hc-pay:...` into Postgres `record_invoice_payment` `uuid` parameter (`22P02` crash); now passes valid UUIDs (`newSaveClientKey` / `deriveClientKey`) and preserves retry keys via `BillingPage` ref.
2. **`DEF-02` [P0]:** `usePermissions.ts` escalates `viewer`/`auditor` to `canWrite: true`; RLS ignores `triage_write` and exposes clinical notes via `clinical_role IS NULL`.
3. **`DEF-03` [P0]:** Zero `branch_id` multi-site isolation in healthcare schema, queues, wards, batches, and visit invoices (patient safety + branch P&L integrity).
4. **`DEF-04a..e` [P0]:** Swallowed AR GL/period-lock failures (`DEF-04a`), non-atomic duplicate-prone `createInvoiceForVisit` (`DEF-04b`), draft insurer invoices & unlinked claim settlement (`DEF-04c`), non-atomic inpatient ADT (`DEF-04d`), and swallowed batch receipt stock-GL sync (`DEF-04e`).
5. **`DEF-05` [P0]:** Workbox Service Worker caches PHI REST GET responses in `ledgr-api-cache` for 24 hours.
6. **`DEF-10a` & `DEF-10c` [P0 — Recalibrated on Patient Safety]:** Consultation prescribing allows saving drug-allergy/major-interaction conflicts without mandatory override (`DEF-10a`), and `recordLabResult` can overwrite already-verified lab results without reopening or amendment audit (`DEF-10c`).

---

## 5. Live Verification Gate Findings (Re-verified at `9131c31`)

See `docs/audit/health-vertical/live-verification-results.md` for full raw evidence across Items 1–7:

- **WP-01 & WP-02 Verified Live:** `generate-db-types.mjs --check` **PASS** against all `148` replayed migrations (`187` public tables, `456` policies, `623` functions). Legacy `hc-pay:<uuid>:50:<date>` crashed live with `SQLSTATE 22P02`, while the **WP-02 `finalizeAndPayVisitInvoice` fix (`9131c31`) executed unmocked against PG 17.10** succeeded on equal-amount split payments (`65 + 65 -> paid`, distinct UUIDs) and idempotent retries (`retryRowCount: 1`).
- **Cross-Vertical Smoke (Item 7) — PASS:** Construction (`create_project`), Manufacturing (`save_bom_version`), and Retail/POS (`post_pos_sale_plan_gated`) passed before and after healthcare migrations with `0` patient rows visible to the Construction tenant.
- **Tenant vs. Site & Role Isolation (Item 2) — FAIL:** `0 / 1,440` cross-tenant leaks, **but** `125` cross-site `SELECT`s succeeded from Site 1 clinical staff to Site 2 rows (`0/24` tables have `branch_id`), `accountant` held full clinical read/write (`22/24 INSERT`, `24/24 UPDATE`), and `auditor` read `24/24` PHI tables.
- **Remaining Live RPC & Reconciliation Failures (Items 3 & 4) — FAIL:** `dispense_prescription_item` crashed live with `SQLSTATE 23502` (`stock_movements.movement_date` NOT NULL) whenever `inventory_locations` exists; `next_specimen_barcode` (`lab_tech`), `next_claim_number` (`billing_clerk`), and `next_admission_number` (`nurse`) rejected assigned clinical roles with `42501`; submitted insurance claims (`80`) had `0` linked `invoice_id`s; and `0` healthcare dispense-return/refund RPCs exist.
- **Concurrency (Item 5) — FAIL (4/4):** Parallel slot booking, duplicate visit invoicing, and concurrent bed admissions (`2` patients admitted to `1` bed) all double-succeeded; parallel batch dispense hit the `23502` `movement_date` crash.
- **Real Chromium PWA PHI Audit (Item 6) — FAIL:** Workbox `ledgr-api-cache` stored `patient_visits` + `patients` + `contacts` PHI (`SYNTH-MRN-9001`, `Chisomo`, `Penicillin`), and `switchBusiness` evicted `ledgr-rq-cache` **without** clearing Clinic A PHI from `ledgr-api-cache`. Explicit `logout` cleared both `ledgr-api-cache` and `ledgr-rq-cache` (`0` PHI).
- **Not Verified in Sandbox:** Docker/Podman Supabase Edge Functions, GoTrue email delivery, and live Realtime WebSocket events remain **NOT VERIFIED**.
