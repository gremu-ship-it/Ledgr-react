# Health & Clinic Vertical — Master Defect Register (Locked SSOT v1.1)

**Version:** `v1.1` (**LOCKED SSOT**)  
**As-Of Branch:** `arena/0bc31ffb-ledgr-react` (branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Generated At:** `2026-12-03T13:55:00Z` (Authoritative `date -u` UTC clock; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Production Read-Only Classification & Pre-Flight @ `2026-12-03` UTC)  
**Severity Rubric:** **Patient Safety > Financial Integrity > Security/Privacy > Operational/Other**  
**Release-Path Decision:** **GATED RELEASE TRAIN** (read-only production inspection confirmed both production `HEALTHCARE` orgs — `Demo company Ltd` and `Demo Health` — are internal demo/evaluation tenants with `0` clinic invoices/claims and `0` `clinical_role` staff; see `executive-summary.md`).  
**Non-Local Environments:** `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`) has `20270114000000`–`20270119000000` DDL applied (`20261203121602`–`20261203121740`; `migration repair` held pending `authorization.md`). Production `Ledgr` (`hsuhuvuxfuufrlejsatw`) remains **untouched** at `20270113000000`.

---

## Register Changelog (`v1.0` → `v1.1`)

| Version | Date (UTC) | Summary of Changes |
| :---: | :--- | :--- |
| **v1.0** (`5fae644`) | `2026-12-03` | Normalized monotonic UTC dates (`date -u`), added canonical WP manifest (`WP-01`–`WP-19`), split `DEF-02a`/`DEF-02b`, split `DEF-19` (`MEDICAL_TAX_RATE=0`) from `DEF-09`, split `DEF-18a`/`DEF-18b`, recorded `DEF-16`/`DEF-17` severity rationales, added `verify-excluded-audit-failures.mjs` CI contract, recorded read-only prod `HEALTHCARE` org counts (`2`) & `supabase_realtime` publication parity. |
| **v1.1** *(Locked)* | `2026-12-03` | (1) Classified both prod `HEALTHCARE` orgs (`Demo company Ltd`, `Demo Health`) as internal demo/evaluation orgs → **Gated Release Train** decision; (2) Elevated **`DEF-02b` P1 → P0** (triage vitals & clinical stage tampering via `patients_write` RLS); (3) Split **`WP-08`** into **`WP-08a`** (single trigger/RLS SQL migration: `DEF-02b` + `DEF-10d` + `DEF-14`) and **`WP-08b`** (`DEF-10b`); (4) Split **`WP-19`** into **`WP-19a`** (agent: idempotent `DO`-block `supabase_realtime` publication migration) and **`WP-19b`** (ops: staging `realtime` health, SMTP configured & live-tested on staging AND prod, canonical `site_url`); (5) Added tracked register line **`DEF-04a-RPC`** (atomic `finalize_and_pay_visit_invoice` RPC); (6) Assigned legacy `inpatientService.ts` `isRpcMissingError` fallback removal to **`WP-20` (Post-Promotion Cleanup)**; (7) Locked rubric execution order starting at `WP-07`. |

---

## 1. Canonical Work-Package Manifest & Rubric Execution Order (Locked v1.1)

**Local-Only Remediation Order (while `authorization.md` remains open; 1 WP per PR, red → green, live-gate acceptance):**  
`WP-07` → `WP-08a` → `WP-05` → `WP-06` → `WP-14` (`DEF-12`, `DEF-06b` first) → `WP-18` → `WP-12` → `WP-13` → `WP-15` *(decision-gated)* → *(after promotion)* `WP-20`

| WP | Status | Defects / Scope | Primary Artifacts / Target |
| :---: | :---: | :--- | :--- |
| **WP-01** | **COMPLETE** (`974726d`) | `DEF-06a` (schema drift), `DEF-07`, `DEF-08`, `DEF-11` (client) | `generate-db-types.mjs`, `database.generated.ts`, `healthcareService.ts`, `healthcareDashboardService.ts`, `src/lib/ai/context.ts`, `MedicalInventoryStation.tsx` |
| **WP-02** | **COMPLETE** (`9131c31`) | `DEF-01` (UUID `p_client_key`) | `healthcareService.ts`, `BillingPage.tsx`, `DEF-01` |
| **WP-03** | **COMPLETE** (`56601ab`) | `DEF-05` (Workbox `NetworkOnly` PHI + cache wipe) | `swApiCachePolicy.ts`, `vite.config.ts`, `cacheWipe.ts`, `healthcare-pwa-phi-cache.test.ts` (`3/3`) |
| **WP-04** | **COMPLETE** (`d587140`) | `DEF-02a` (`accountant`/`auditor`/`viewer` RBAC/RLS) | `20270116000000`, `usePermissions.ts`, `healthcare-rbac-rls.test.ts` (`3/3`), `rlsRoleParity.test.ts` (`14/14`) |
| **WP-09** | **COMPLETE** (`113d994`) | `DEF-17` (+ `DEF-04b` DB guard, `DEF-06a` slot guard) | `20270117000000`, `healthcare-races-appointments-invoices.test.ts` (`2/2`) |
| **WP-10** | **COMPLETE** (`9fce895`) | `DEF-04c` (HMO claim tie-out & `settle_insurance_claim`) | `20270119000000`, `insuranceService.ts`, `healthcare-insurance-claims.test.ts` (`1/1`) |
| **WP-11** | **COMPLETE** (`5c7790d`) | `DEF-04d` (+ Race 5d atomic ADT RPCs & `uq_active_bed_allocation`) | `20270118000000`, `inpatientService.ts` (shim retained until `WP-20`), `healthcare-inpatient-adt.test.ts` (`2/2`) |
| **WP-16** | **COMPLETE** (`3e54dbb`) | `DEF-15` (`dispense_prescription_item` `movement_date` + `FOR UPDATE` + COGS) | `20270114000000`, `healthcare-dispense-stock.test.ts` (`3/3`) |
| **WP-17** | **COMPLETE** (`812d73b`) | `DEF-16` (sequence RPC write-authority + `PUBLIC`/`anon` revoke) | `20270115000000`, `healthcare-sequence-rpcs.test.ts` (`3/3`) |
| **WP-07** | **COMPLETE** *(Fixed Locally)* | `DEF-10a` (mandatory allergy/interaction override), `DEF-10c` (verified lab overwrite guard) | `ConsultationRoomPage.tsx`, `healthcareService.ts`, `labService.ts`, `EnterLabResultModal.tsx`, `LabStation.tsx` (**P0 Patient Safety**) |
| **WP-08a** | **COMPLETE** *(Fixed Locally & PG 17.10)* | Single SQL trigger/RLS migration: `DEF-02b` (`BEFORE UPDATE` `triage_write` trigger on `patient_visits`), `DEF-10d` (`trg_audit_*` clinical audit triggers), `DEF-14` (`FORCE ROW LEVEL SECURITY`) | `20270120000000_healthcare_triage_trigger_audit_and_force_rls.sql` + `healthcare-rbac-rls.test.ts` (`6/6` PASS both shapes) |
| **WP-08b** | **OPEN** *(With Clinical Governance)* | `DEF-10b` (consultation `draft`/`signed` lock + immutable addenda) | `clinical_consultations` migration + `ConsultationRoomPage.tsx` / `healthcareService.ts` |
| **WP-05** | **OPEN (#1 Next)** | `DEF-04a` (fail-closed AR GL), **`DEF-04a-RPC`** (atomic `finalize_and_pay_visit_invoice` RPC), `DEF-04b` (`repos.invoice.createWithLines`) | `healthcareService.ts` + SQL RPC migration |
| **WP-06** | **OPEN (#4 Next)** | `DEF-04e` (fail-closed `createMedicationBatch` stock/GL sync) | `pharmacyService.ts` |
| **WP-14** | **OPEN (#5 Next)** | `DEF-12` (**P0** backup export + restore drill + DSR) & `DEF-06b` (outbound link PHI) **first**; `DEF-06a` (Cancel/Reschedule UI), `DEF-13` (Patient Edit & check-in route) | `dataBackupService.ts`, `HealthcareWorkspacePage.tsx`, `telemedicineService.ts`, `PatientsPage.tsx` |
| **WP-18** | **OPEN (#6 Next)** | Interim `HEALTHCARE` 2nd-branch guard + Construction-co-signed 9-arg `create_construction_rfi` drop | `BranchRepository.ts` (`createWithLocation`/`createBranch`), SQL drop migration |
| **WP-12** | **OPEN (#7 Next)** | `DEF-09` ONLY (bill `quantity_dispensed` + restore consultation-fee gating) | `healthcareService.ts` (`buildBillItems`, `getPatientVisitBill`) |
| **WP-13** | **OPEN (#8 Next)** | `MON-01` ONLY (`RECON-01` minor-unit / `numeric` largest-remainder allocation + randomized property tests) | `insuranceService.ts`, `doctorFeeService.ts` |
| **WP-15** | **OPEN (#9 Decision-Gated)** | `DEF-03` (Full multi-site `branch_id` isolation across healthcare schema/services/UI) | Migrations + `healthcareService.ts`, `inpatientService.ts`, `pharmacyService.ts` |
| **WP-19a** | **OPEN** *(Agent)* | `DEF-18a` (Idempotent `DO`-block `supabase_realtime` publication migration for `medication_batches`, `stock_movements`, `products`) + `DEF-19` (`MEDICAL_TAX_RATE=0` decision-gated fix) | `supabase/migrations/` `DO $$ ... END $$;` migration |
| **WP-19b** | **OPEN** *(Ops / Infra)* | `DEF-18b` (staging `realtime` service recovery), `ENV-SMTP-01` (SMTP configured & live-tested on **staging AND prod**, canonical `site_url` / `uri_allow_list`) | Supabase Cloud Dashboard / Auth & Infra config |
| **WP-20** | **OPEN** *(Post-Promotion Cleanup)* | `DEF-04d` legacy non-atomic client fallback removal (`isRpcMissingError` path in `inpatientService.ts:670-975`) | `src/services/inpatientService.ts` (execute only after `20270118000000` is promoted and 72h hypercare completes) |

---

## 2. Master Defect Register (`DEF-01` – `DEF-19`, `DEF-04a-RPC`, `MON-01`, `ENV-SMTP-01`)

| ID | Sev | Status | WP | Module / File:Line | Verified Summary, Scope & Remediation Notes |
| :--- | :-: | :--- | :---: | :--- | :--- |
| **DEF-01** | **P0** | `VERIFIED-LIVE` | `WP-02` | `healthcareService.ts:1963-2002`, `BillingPage.tsx:480` | `finalizeAndPayVisitInvoice` sends valid UUID `p_client_key` values (`65 + 65 -> paid`, idempotent retry PASS in PG 17.10). |
| **DEF-02a** | **P0** | `VERIFIED-LIVE` | `WP-04` | `usePermissions.ts:471-505`, `20270116000000:9-211` | `viewer`/`auditor` `canWrite: false`; `accountant` (`0` clinical writes/reads) and `auditor`/`viewer` (`0` PHI reads/writes) across 24 tables (`3/3` PASS). |
| **DEF-02b** | **P0** *(Elevated P1→P0)* | `VERIFIED-LIVE` | **`WP-08a`** | `20270120000000:15-100`, `healthcare-rbac-rls.test.ts` | `trg_enforce_patient_visits_triage_write` (`BEFORE UPDATE` on `patient_visits`) enforces `triage_write` on vitals, triage assessment, and restricted clinical `stage` transitions (`reception`/`billing_clerk` blocked with `42501`; `billing_clerk` `in_billing`/`completed` & `nurse`/`clinician` vitals/stage updates verified live in PG 17.10). |
| **DEF-03** | **P0** | `OPEN` | `WP-15` + `WP-18` | `BranchRepository.ts:51-85`, `healthcareService.ts:1782-1820`, `inpatientService.ts:638-865` | Zero `branch_id` multi-site isolation in healthcare tables/queries; `invoices.branch_id = null`. Interim 2nd-branch guard (`WP-18`) has **not** shipped. **Read-only DB classification:** `ledgr-staging` has `0` `HEALTHCARE` orgs; production `Ledgr` has `2` internal demo/evaluation orgs (`Demo company Ltd` w/ `6` branches, `0` clinical rows; `Demo Health` w/ `0` branches, `6` patients/`6` visits/`0` invoices). |
| **DEF-04a** | **P0** | `OPEN` | `WP-05` | `healthcareService.ts:1940-1956` | `finalizeVisitInvoice` catches `createInvoiceReceivableEntry` / closed-period GL errors (`console.warn`) while leaving the invoice `sent` and calling `recordPayment`. *(Original `9f03f9b` spec / `DEF-04a.test.ts` covered client fail-closed propagation; server-side atomicity tracked in `DEF-04a-RPC` below.)* |
| **DEF-04a-RPC** | **P0** *(Tracked Hardening)* | `OPEN` | `WP-05` | `healthcareService.ts:1918-2002`, `supabase/migrations/` | **Atomic `finalize_and_pay_visit_invoice` DB RPC:** Eliminates partial-commit window where `invoices.status = 'sent'` persists in Postgres if `post_financial_journal` or `record_invoice_payment` aborts. |
| **DEF-04b** | **P0** | `PARTIAL` | `WP-09` (DB) / `WP-05` (Repo) | `20270117000000:75-85`, `healthcareService.ts:1724-1840` | `uq_invoices_visit_id_active` blocks concurrent duplicate primary visit invoices (`23505`, Race 5c PASS); `createInvoiceForVisit` still writes directly to `invoices`/`invoice_lines` (`1786`) instead of `repos.invoice.createWithLines`. |
| **DEF-04c** | **P0** | `VERIFIED-LIVE` | `WP-10` | `20270119000000:44-326`, `insuranceService.ts:707-820` | `submitInsuranceBilling` finalizes insurer invoices; `trg_insurance_claims_link_invoice` + atomic `settle_insurance_claim` RPC verified live (`1/1`). |
| **DEF-04d** | **P0** | `VERIFIED-LIVE` *(Shim cleanup → `WP-20`)* | `WP-11` / `WP-20` | `20270118000000:11-355`, `inpatientService.ts:638-975` | `uq_active_bed_allocation` + atomic `admit_patient_to_bed`, `transfer_patient_bed`, `discharge_patient` RPCs verified live (`2/2`). **Rollback Fallback Definition:** Error in an atomic ADT RPC must **abort / retry the atomic DB RPC only — NEVER fall back silently to the legacy non-atomic client-side multi-table path**. Removal of the `isRpcMissingError` legacy fallback (`inpatientService.ts:670-975`) is assigned to **`WP-20` (Post-Promotion Cleanup)**. |
| **DEF-04e** | **P0** | `OPEN` | `WP-06` | `pharmacyService.ts:261` | `createMedicationBatch` invokes `syncBatchReceiptToStockAndGl(...).catch(() => undefined)`, silently dropping inventory subledger + GL failures. |
| **DEF-05** | **P0** | `VERIFIED-LIVE` | `WP-03` | `swApiCachePolicy.ts:27-79`, `vite.config.ts:126-165`, `cacheWipe.ts:29-32,248` | Workbox `NetworkOnly` on all PHI `/rest/v1/*` paths + `switchBusiness`/`logout` cache wipe (`3/3` Chromium PASS). |
| **DEF-06a** | **P1** | `PARTIAL` | `WP-01`/`09`/`14` | `20261229000000:285`, `20270117000000:13-42`, `HealthcareWorkspacePage.tsx:570-650` | `triage_notes` schema drift (`WP-01`) & GiST slot exclusion (`WP-09` Race 5a `23P01`) verified live; Cancel & Reschedule UI controls remain open (`WP-14`). |
| **DEF-06b** | **P1** | `OPEN` | `WP-14` | `HealthcareWorkspacePage.tsx:574,595,609`, `telemedicineService.ts:73,80` | `wa.me` and `sms:` links embed patient `first_name`, clinic name, and appointment time in URLs. |
| **DEF-07** | **P1** | `VERIFIED-LIVE` | `WP-01` | `healthcareDashboardService.ts:225,447` | Aligned to `doctor_fee_earnings.earned_commission` and `'paid'` status (Gate v2 PASS). |
| **DEF-08** | **P1** | `VERIFIED-LIVE` | `WP-01` | `src/lib/ai/context.ts:116-165` | Aligned to `hospital_beds`, `insurance_claims.approved_amount`, and valid statuses (Gate v2 PASS). |
| **DEF-09** | **P1** | `OPEN` | `WP-12` | `healthcareService.ts:682-769,1466-1583` | `buildBillItems` bills prescribed `rx.quantity` instead of `quantity_dispensed` **AND** lacks consultation-fee gating (`buildBillItems:685-693` appends consultation line even when `consultationFee <= 0`; `getPatientVisitBill:1509` defaults to `CONSULTATION_FEE`). *(Tax split to `DEF-19`.)* |
| **DEF-10a** | **P0** | `FIXED` | `WP-07` | `ConsultationRoomPage.tsx:680-780,820-900`, `healthcareService.ts` | `ConsultationEditor` enforces signature-locked allergy & drug-interaction confirmation checkboxes + mandatory clinical override reason; `assertPrescriptionSafetyConfirmed` & `saveVisitPrescription` block unconfirmed/unjustified overrides and persist `[Safety Override Confirmed]` onto `prescriptions.notes`. |
| **DEF-10b** | **P1** | `OPEN` | `WP-08b` | `healthcareService.ts:1026-1067`, `ConsultationRoomPage.tsx`, `20261229000000` | `clinical_consultations` lacks `draft`/`signed` lock columns or immutable addendum workflow. |
| **DEF-10c** | **P0** | `FIXED` | `WP-07` | `labService.ts:401-495`, `EnterLabResultModal.tsx`, `LabStation.tsx` | `recordLabResult` rejects verified `lab_order_items` (`existing?.verified_at`, stored `verified_at`, and `.is('verified_at', null)` atomic guard); `LabStation.tsx` and `EnterLabResultModal.tsx` lock verified items from editing. |
| **DEF-10d** | **P1** | `VERIFIED-LIVE` | `WP-08a` | `20270120000000:103-270`, `healthcare-rbac-rls.test.ts` | `log_healthcare_audit_event()` + PHI-redacting `_redact_healthcare_audit_phi()` attached as `trg_audit_*` across 11 core clinical tables (`patients`, `patient_visits`, `clinical_consultations`, `prescriptions`, `lab_orders`, `lab_order_items`, `dispensation_records`, `insurance_claims`, `patient_admissions`, `radiology_orders`, `healthcare_appointments`); verified live with `verify_audit_chain` (`chain_valid = true`). |
| **DEF-11** | **P1** | `FIXED (Client)` / `BLOCKED (WS)` | `WP-01` / `WP-19a,b` | `MedicalInventoryStation.tsx:95-97`, `useHealthcareRealtime.ts` | Client subscribes to `['medication_batches', 'stock_movements', 'products']`; staging live WS blocked by `DEF-18a`/`DEF-18b`. |
| **DEF-12** | **P0** *(Reverted P1→P0)* | `OPEN` | `WP-14` | `dataBackupService.ts:44-60,277-335`, `phase-10-final-integrity-report.md` | Backup exports omit all healthcare tables; no patient DSR export; prod Management API lacks plan/retention metadata and **zero** restore drill evidence exists. |
| **DEF-13** | **P1** | `OPEN` | `WP-14` | `PatientsPage.tsx:52-85,224-242`, `healthcareService.ts:805-875` | Missing `updatePatient`/Edit modal; reception "Check In" navigates to `/healthcare/consultation`. |
| **DEF-14** | **P2** | `VERIFIED-LIVE` | `WP-08a` | `20270120000000:272-296`, `20261216000000`, `healthcare-rbac-rls.test.ts` | `FORCE ROW LEVEL SECURITY` enabled on all 24 healthcare PHI/operational tables (`relrowsecurity = true`, `relforcerowsecurity = true` verified live in PG 17.10); `10` live zero-policy tables & `0` `TRUNCATE` grants reconciled (§4). |
| **DEF-15** | **P0** | `VERIFIED-LIVE` | `WP-16` | `20270114000000:9-230` | `dispense_prescription_item` sets `movement_date`, locks `inventory_balances` `FOR UPDATE`, posts COGS GL (`3/3` PASS). |
| **DEF-16** | **P1** | `VERIFIED-LIVE` | `WP-17` | `20270115000000:9-207` | **Severity Rationale (`P1` Security/Auth):** Sequence RPCs lacked station write-role checks & `PUBLIC`/`anon` revoke without direct PHI/GL mutation (`3/3` PASS). |
| **DEF-17** | **P0** | `VERIFIED-LIVE` | `WP-09` | `20270117000000:11-85` | **Severity Rationale (`P0` Safety + Financial):** Concurrent slot overlap (`23P01`) causes clinical scheduling collisions & duplicate active visit invoicing (`23505`) causes double billing (`2/2` PASS). |
| **DEF-18a** | **P1** | `OPEN` | **`WP-19a`** *(Agent)* | `supabase/migrations/`, `ledgr-staging` `pg_publication_tables` | Repo migrations have `0` `supabase_realtime` statements (`ledgr-staging` has `0` rows); prod `Ledgr` already publishes all 3 tables via out-of-band SQL. Add idempotent `DO $$ ... END $$;` publication migration. |
| **DEF-18b** | **P1** | `OPEN` | **`WP-19b`** *(Ops)* | `ledgr-staging` `get_project_health` | Staging `realtime` service is `UNHEALTHY` (`"Service health check failed"`), blocking live WS testing for `DEF-11`. *(Prod `Ledgr` is `ACTIVE_HEALTHY`.)* |
| **DEF-19** | **P1** *(Split from DEF-09)* | `OPEN` | **`WP-19a`** / Review | `healthcareService.ts:45,1583,1833` | Hardcoded `MEDICAL_TAX_RATE = 0` (`tax_code: 'vat_exempt'`) across all clinical + pharmacy/OTC lines pending Malawi/target jurisdiction review. |
| **ENV-SMTP-01** | **P1** | `OPEN` | **`WP-19b`** *(Ops)* | `ledgr-staging` & `Ledgr` GoTrue `get_auth_config` | **Staging:** `site_url = "https://ledgr-react-prod.vercel.app"` (points to prod origin!), `smtp_host: null`, `mailer_autoconfirm: false`, `rate_limit_email_sent: 2`, `mailer_otp_length: 8`. **Prod Pre-Flight:** `site_url = "https://ledgr-react-gremu.vercel.app/"`, `smtp_host: null` (`2/hr` limit), `mailer_autoconfirm: false`, `mailer_otp_length: 6`. **Hard promotion prerequisite:** custom SMTP configured and live-tested on **both staging and prod**. |
| **MON-01** | **P1** | `OPEN` | `WP-13` | `insuranceService.ts:42-55,107-240`, `doctorFeeService.ts:32-45,122-151`, `RECON-01:152` | Floating-point drift (`30000.000000000004` raw sum in `RECON-01:152`). Harden in `WP-13` using integer minor units (or DB `numeric`) + largest-remainder allocation + randomized property tests. |

---

## 3. Test ↔ Defect Matrix & CI Contract Enforcement

- **Default Suite (`vitest.config.ts` / `npm test`):** `379/379` files (`src/**/*.test.ts(x)` + `13` green fixed-defect audit specs: `DEF-01`, `DEF-02`, `DEF-04c`, `DEF-04d`, `DEF-05`, `DEF-07`, `DEF-08`, `DEF-10a`, `DEF-10c`, `DEF-10d`, `DEF-11`, `DEF-14`, `RECON-01`).
- **Excluded Audit Contract CI Step (`.github/workflows/ci.yml` → `node scripts/ci/verify-excluded-audit-failures.mjs`):** Asserts all `10` remaining excluded red-by-default specs (`DEF-03`, `DEF-04a`, `DEF-04b`, `DEF-04e`, `DEF-06a`, `DEF-06b`, `DEF-09`, `DEF-10b`, `DEF-12`, `DEF-13`) fail strictly on their expected defect assertion (`10/10 PASS`).
- **Live Embedded PG 17.10 & Chromium Release Suite (`tests/release/healthcare-*.test.ts`):** `7/7` files (`20/20` tests) **PASS** on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1` shapes.

*(Full per-file mapping preserved identically from `v1.0`: `DEF-02b` keeps `DEF-02.rbac-escalation-and-rls.test.ts` in the excluded fail-for-right-reason contract until `WP-08a` closes the `patient_visits` `triage_write` trigger.)*

---

## 4. `DEF-14` Reconciliation: 14 Static vs 10 Live Zero-Policy Tables & `TRUNCATE` ACLs

Both local PG 17.10 and `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`) confirm **`10` live zero-policy tables** (4 legacy names in `docs/production-readiness-audit.md:39-40` — `audit_20260927_sent_to_paid`, `partner_staff`, `subscriptions`, `usage_counters` — have `0` `pg_class` rows and are skipped by `20261216000000:54-75`). Every live zero-policy table (`profiles`, `ai_insights_usage`, `api_usage`, `business_terms_acceptances`, `phone_accounts`, `pos_approvals`, `pos_corrections`, `pos_held_orders`, `subscription_reminders_sent`, `support_agent_usage`) has **`relrowsecurity = true`**, `relforcerowsecurity = false`, `policy_count = 0`, and **`0` `TRUNCATE` grants** to `PUBLIC`/`anon`/`authenticated` (`0` `TRUNCATE` grants globally across all `187` public tables). `FORCE ROW LEVEL SECURITY` on core PHI tables is scheduled in **`WP-08a`**.
