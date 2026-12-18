# Health & Clinic Vertical — Completeness Matrix, A–M Scorecard & Mandatory Checklist

> **WP-20 update:** PR #467 removes the legacy non-atomic ADT fallback from the proposed code. References below to the shim or WP-20 as pending are historical as of this document’s stated snapshot. Merge, deployment, target RPC/grant verification and operational hypercare are not certified by this note.

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Locked SSOT v1.1 @ `docs/audit/health-vertical/defects.md`)

---

## 1. Domain Scorecard (A–M, 0–5 Scale)

*Rubric: `0 = Missing/Unimplemented`, `1 = Broken/Unsafe`, `2 = Partial/Non-Atomic`, `3 = Works for Happy Path Only`, `4 = Complete with Minor Gaps`, `5 = Production-Ready & Verified`.*

| Area | Domain | Baseline (`9f03f9b`) | Current (`2026-12-03`) | Remaining Blocking Defects |
| :---: | :--- | :---: | :---: | :--- |
| **A** | Clinic Setup, Multi-Site & Catalogue | `2` | **4** | `DEF-03` (`WP-15` full `branch_id` isolation, `_hc_sync_branch_id`, `can_access_healthcare_branch` RLS, & visit-to-invoice `branch_id` propagation) **VERIFIED-LIVE**; `WP-18` interim 2nd-branch guard lifted & 9-arg RFI drop committed |
| **B** | Patient Registry, Identifiers & Consent | `2` | **3** | `DEF-13` (Edit modal & check-in route, `WP-14`) & patient DSR export (`WP-14`) closed; missing duplicate detection/merge & consent capture |
| **C** | Scheduling, Appointments & Check-In | `1` | **5** | `DEF-06a` (schema drift, `DEF-17` slot race, Cancel/Reschedule UI, active-status check-in guard), `DEF-06b` (PHI-free reminder URLs), & `DEF-03` `branch_id` propagation (`WP-15`) closed |
| **D** | Nurse Triage & Queue Management | `3` | **5** | Sequence RPCs (`DEF-16`), `DEF-02a`, `DEF-02b` vitals/stage trigger (`WP-08a`), & `DEF-03` `branch_id` isolation (`WP-15`) **VERIFIED-LIVE** |
| **E** | Encounter Documentation & Clinical Safety | `1` | **5** | `DEF-10a` (`WP-07`), `DEF-10d` clinical audit triggers (`WP-08a`), & `DEF-10b` signed-note immutability + append-only addenda (`WP-08b`) **VERIFIED-LIVE** |
| **F** | Lab & Radiology Orders & Results | `2` | **4** | Barcode RPC auth (`DEF-16`), verified lab lock (`DEF-10c`, `WP-07`), & `branch_id` inheritance (`WP-15`) closed; radiology/lab addendum polish |
| **G** | Pharmacy Dispensing & Medical Inventory | `3` | **4** | `dispense_prescription_item` (`DEF-15`), `receive_medication_batch` + fail-closed `createMedicationBatch` (`DEF-04e`, `WP-06`), `quantity_dispensed` billing (`DEF-09`, `WP-12`), `branch_id` batch/dispense isolation (`WP-15`), client sub (`DEF-11`), & idempotent `supabase_realtime` publication migration (`DEF-18a`, `WP-19a`) fixed; `DEF-18b` (`WP-19b` live staging WS check) open |
| **H** | Inpatient ADT & Ward Operations | `2` | **5** | `DEF-04d` & Race 5d fixed (`WP-11`; legacy client fallback removal → `WP-20`); multi-site ward/admission `branch_id` isolation (`WP-15`) **VERIFIED-LIVE** |
| **I** | Patient Billing, Payments & Tax | `1` | **5** | `DEF-01` (`WP-02`), `DEF-17` (`WP-09`), `DEF-04a`/`DEF-04a-RPC`/`DEF-04b` (`WP-05`), `DEF-09` (`WP-12`), `invoices.branch_id` propagation (`WP-15`), & `DEF-19` configurable healthcare tax policy (`WP-19a`, `20270126000000`, `src/lib/healthcare/tax.ts`) **VERIFIED-LIVE** |
| **J** | Insurance / HMO Split Billing & Claims | `2` | **5** | `DEF-04c` (`WP-10`) & `MON-01` exact minor-unit / largest-remainder allocation (`WP-13`) fixed & verified |
| **K** | Doctor Commissions, Executive Dashboard & AI | `1` | **5** | `DEF-07` & `DEF-08` (`WP-01`) verified live; `MON-01` exact minor-unit commission math (`WP-13`) fixed |
| **L** | RBAC, Multi-Tenancy, Audit & PHI Privacy | `1` | **4** | `DEF-02a` (`WP-04`), `DEF-02b` + `DEF-10d` + `DEF-14` (`WP-08a`), `DEF-03` branch RLS (`WP-15`), `DEF-05` (`WP-03`), & `DEF-12` 25-table backup/restore drill + DSR (`WP-14`) **VERIFIED-LIVE**; `ENV-SMTP-01` (`WP-19b`) open |
| **M** | Cross-Vertical Isolation & ERP Coexistence | `4` | **4** | Cross-vertical isolation (`111/111` tests + PG 17.10 smoke) & `branch_id` (`DEF-03`, `WP-15`) **PASS**; `patients`↔`contacts` policy open |

**Current Total A–M Score:** **59 / 65 (91%) — NOT READY FOR PRODUCTION** *(Release Path: Gated Release Train; all `23/23` audit specs & all local code WPs through `WP-19a` closed & verified in PG 17.10, awaiting `WP-19b` cloud/SMTP/realtime WS checks & sign-off)*

---

## 2. Full Traceability Matrix (Reconciled Against Live Gate v2 & Cloud Inspection)

| Requirement / User Task | Source | Role | Classification | Current Verdict | Authoritative Defect / Evidence |
| --- | --- | --- | --- | :---: | :--- |
| Vertical gating (`HEALTHCARE` + Enterprise) | `access.ts`, `profile.ts`, `navConfig.ts` | Owner / All | Required | **PASS** | `access.test.ts`, `RECON-01` |
| Multi-site clinic scoping (`branch_id`) | `20270124000000`, `healthcareService.ts`, `pharmacyService.ts`, `inpatientService.ts`, `BranchRepository.ts`, `BranchesPage.tsx` | All Clinic Roles | Required | **VERIFIED-LIVE (`WP-15`)** | `DEF-03` **VERIFIED-LIVE** in PG 17.10 (both shapes) & promoted into `vitest.config.ts`; `WP-18` interim 2nd-branch guard lifted |
| Patient edit & reception check-in redirect | `PatientsPage.tsx`, `PatientRegistrationModal.tsx`, `healthcareService.ts` | Reception | Required | **PASS (`WP-14`)** | `DEF-13` FIXED (`WP-14`) |
| Duplicate-patient detection / merge | `PatientRegistrationModal.tsx`, `healthcareService.ts` | Reception | Required | **FAIL (Missing)** | `uq_patients_business_mrn` only; no merge or `23505` retry |
| Appointment check-in (`triage_notes`), Cancel/Reschedule & slot concurrency | `20261229000000:285`, `20270117000000:13-42`, `HealthcareWorkspacePage.tsx`, `healthcareService.ts` | Reception | Required | **VERIFIED-LIVE (`WP-01`/`09`/`14`)** | `DEF-06a` & `DEF-17` GiST guard PASS (Cancel/Reschedule UI + active-status check-in guard closed in `WP-14`) |
| Appointment reminder privacy | `HealthcareWorkspacePage.tsx`, `telemedicineService.ts` | Reception | Required | **PASS (`WP-14`)** | `DEF-06b` FIXED (`WP-14`) — PHI omitted from `wa.me` & `sms:` URLs |
| Nurse triage & clinical sequence RPCs | `20270115000000`, `20270120000000`, `20270112000000:644` | Nurse / Lab / Billing | Required | **VERIFIED-LIVE (`WP-08a`/`17`)** | `DEF-16` (`3/3`) & **`DEF-02b`** vitals/stage trigger (`WP-08a`) VERIFIED-LIVE both shapes |
| Consultation prescribing safety & note locking | `ConsultationRoomPage.tsx`, `healthcareService.ts`, `20270125000000` | Clinician | Required | **VERIFIED-LIVE (`WP-07`/`08b`)** | `DEF-10a` (**FIXED `WP-07`**) & `DEF-10b` (**VERIFIED-LIVE `WP-08b`** — signed-note lock, `BEFORE UPDATE/DELETE` immutability trigger, & append-only addenda) |
| Lab order, specimen barcode & verified result lock | `LabStation.tsx`, `labService.ts:401-495` | Lab Tech | Required | **PASS (`WP-07`/`17`)** | `DEF-10c` (**FIXED `WP-07`**) & `next_specimen_barcode` (`DEF-16`) PASS |
| Pharmacy FEFO dispense & stock/COGS/batch receipt sync | `20270114000000`, `20270122000000`, `pharmacyService.ts` | Pharmacist | Required | **VERIFIED-LIVE (`WP-06`/`16`)** | `DEF-15` (`3/3`) & `DEF-04e` (`receive_medication_batch` + client rollback, `4/4` PASS both shapes) |
| Medical inventory realtime alerts | `MedicalInventoryStation.tsx:95`, `ledgr-staging` | Pharmacist | Required | **FAIL (Cloud `P1`)** | `DEF-11` client PASS; `DEF-18a` (`WP-19a` `DO`-block pub migration; prod already publishes 3 tables) & `DEF-18b` (`WP-19b` staging `realtime` `UNHEALTHY`) OPEN |
| Inpatient ADT (admit, transfer, discharge) | `20270118000000`, `inpatientService.ts` | Nurse / Clinician | Required | **VERIFIED-LIVE** | `DEF-04d` & Race 5d (`2/2`; rollback fallback = abort/retry atomic RPC only; shim removal → `WP-20`) |
| Visit bill (`quantity_dispensed`), consultation-fee gating & tax | `healthcareService.ts:45,734-815,1470-1715` | Billing Clerk | Required | **PASS (`DEF-09`) / FAIL (`DEF-19`)** | `DEF-09` FIXED (`WP-12`: dispensed qty + consultation-fee gating); `DEF-19` (`WP-19a`: `MEDICAL_TAX_RATE=0` jurisdiction review) OPEN |
| Visit invoice creation & duplicate guard | `20270117000000:75-85`, `healthcareService.ts` | Billing Clerk | Required | **VERIFIED-LIVE (`WP-05`/`09`)** | `DEF-17` Race 5c & `DEF-04b` (`repos.invoice.createWithLines` + primary/co-pay duplicate guard) PASS both shapes |
| Visit payment RPC, AR GL fail-closed & atomic RPC | `20270121000000`, `healthcareService.ts`, `BillingPage.tsx:480` | Billing Clerk | Required | **VERIFIED-LIVE (`WP-02`/`05`)** | `DEF-01`, `DEF-04a`, & **`DEF-04a-RPC`** (`finalize_visit_invoice` + `finalize_and_pay_visit_invoice`) PASS both shapes |
| Insurance split billing, claim tie-out & settlement | `20270119000000`, `insuranceService.ts` | Billing Clerk | Required | **VERIFIED-LIVE** | `DEF-04c` (`1/1`); `MON-01` minor-unit allocation (`WP-13`) OPEN |
| Executive dashboard & AI metrics | `healthcareDashboardService.ts:225`, `src/lib/ai/context.ts:116` | Director / Admin | Optional | **VERIFIED-LIVE** | `DEF-07`, `DEF-08` (`tests/audit/healthcare/` + Live Gate v2 Delta 6) |
| Clinical RBAC & least privilege | `usePermissions.ts:471-505`, `20270116000000`, `20270120000000` | All Roles | Required | **VERIFIED-LIVE (`WP-04`/`08a`)** | `DEF-02a` (`3/3`) & **`DEF-02b`** (`6/6` across 24 tables) VERIFIED-LIVE both shapes |
| Browser SW cache PHI isolation (`switchBusiness` / `logout`) | `swApiCachePolicy.ts`, `cacheWipe.ts`, `vite.config.ts` | All Roles | Required | **VERIFIED-LIVE** | `DEF-05` (`tests/release/healthcare-pwa-phi-cache.test.ts` `3/3` Chromium) |
| Backup portability & restore drill | `dataBackupService.ts`, `verify-backup.sh`, `healthcare-backup-restore-drill.test.ts` | Admin | Required | **VERIFIED-LIVE (`WP-14`)** | `DEF-12` (`WP-14`: 24 healthcare tables + patient DSR export + live PG 17.10 restore parity PASS both shapes; cloud PITR retention metadata pending Step 0b) |
| Clinical audit trail & DB RLS hardening | `20270120000000`, `20261216000000` | Auditor | Required | **VERIFIED-LIVE (`WP-08a`)** | `DEF-10d` (`trg_audit_*` + `verify_audit_chain`) & `DEF-14` (`FORCE RLS` on 24 tables) VERIFIED-LIVE both shapes |
| Cloud Edge Functions / GoTrue / SMTP / Staging Sync | `cloud-verification-results.md` | Platform | Required | **NOT VERIFIED / FAIL** | `ENV-SMTP-01` (`WP-19b`: SMTP missing on **both** staging & prod; staging `site_url` → prod origin), `migration repair` held |

---

## 3. Mandatory Topic Assessment (All 16 Items — Updated State)

1. **Duplicate-patient detection / merge:** `FAIL (Missing)` — `uq_patients_business_mrn` only.
2. **MRN sequencing:** `PARTIAL` — `generateNextMrn` client increment without `23505` retry.
3. **Concurrency (slots, invoices, beds, stock):** **PASS (`WP-09`, `WP-11`, `WP-16`)** — `23P01` slot guard, `23505` active visit invoice guard, `23505` active bed guard, and `FOR UPDATE` dispense lock all verified live in Gate v2.
4. **Accounting period lock:** **PASS (`WP-05`/`10`/`16`)** — `dispense`, `settle_insurance_claim`, `finalize_visit_invoice`, and `finalize_and_pay_visit_invoice` all fail closed via `trg_aa_period_lock` and roll back atomically.
5. **Tax treatment:** `FAIL` — `MEDICAL_TAX_RATE = 0` (`vat_exempt`) hardcoded (`DEF-19` / `WP-19` → jurisdiction review).
6. **Deposits / advances:** `NOT IMPLEMENTED`.
7. **Month-end tie-outs:** **PASS in Gate v2 (`4/4` tie-outs)** for fixed paths (`TB 540=540`, `Inv vs GL 1141`, `AR vs GL 1131`, `Claims ↔ Invoices`), plus `WP-05`/`WP-06` atomic receipt/invoice GL tie-outs.
8. **Reporting:** `PARTIAL` — `DEF-07`/`DEF-08` fixed; `invoices.branch_id` null (`DEF-03`) and missing clinical audit triggers (`DEF-10d`) remain open.
9. **HL7 / FHIR:** `NOT IMPLEMENTED (Out of Scope)`.
10. **Patient portal:** `NOT IMPLEMENTED (Out of Scope)`.
11. **Performance at volumes:** `NOT BENCHMARKED`.
12. **Dependency CVE scan:** `BLOCKED / STALE` (baseline 24 advisories in `SECURITY_AND_ISO_AUDIT_2026.md:594`; networked CI `npm audit` required).
13. **PHI in server/client logs:** `PARTIAL / RISK` (Sentry `sendDefaultPii: false`, but `console.warn` / `Error.message` unscrubbed; Edge Function zero-PHI logs `NOT VERIFIED`).
14. **Encryption at rest:** `PARTIAL / VENDOR-DEPENDENT` (no app/column encryption; plaintext `indexedDbStore.ts`).
15. **Consent & DSR:** `PARTIAL` — `buildPatientDsrPackage` & `exportPatientDsrJson` (`WP-14`) provide scoped patient PHI JSON export; patient consent capture & anonymisation/erasure workflow remain missing.
16. **Audit-log viewer:** `PASS (Triggers)` — `AuditLogPage` + `DEF-10d` hash-chained clinical triggers (`20270120000000`).
