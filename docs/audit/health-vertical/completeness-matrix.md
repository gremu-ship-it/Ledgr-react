# Health & Clinic Vertical — Completeness Matrix, A–M Scorecard & Mandatory Checklist

**As-Of Branch / Date:** `arena/0bc31ffb-ledgr-react` @ `2026-12-02` UTC (Live Gate v2 @ `f6b7d42`, Staging Read-Only Sync @ `1fcbbc3`, Master Register @ `docs/audit/health-vertical/defects.md`)

---

## 1. Domain Scorecard (A–M, 0–5 Scale)

*Rubric: `0 = Missing/Unimplemented`, `1 = Broken/Unsafe`, `2 = Partial/Non-Atomic`, `3 = Works for Happy Path Only`, `4 = Complete with Minor Gaps`, `5 = Production-Ready & Verified`.*

| Area | Domain | Baseline (`9f03f9b`) | Current (`2026-12-02`) | Remaining Blocking Defects |
| :---: | :--- | :---: | :---: | :--- |
| **A** | Clinic Setup, Multi-Site & Catalogue | `2` | **2** | `DEF-03` (**P0**, no `branch_id` isolation & no interim 2nd-branch block) |
| **B** | Patient Registry, Identifiers & Consent | `2` | **2** | `DEF-13` (P1), missing duplicate detection/merge & patient DSR/consent |
| **C** | Scheduling, Appointments & Check-In | `1` | **3** | Schema drift (`DEF-06a`) & slot race (`DEF-17`) fixed; Cancel/Reschedule UI (`DEF-06a`) & reminder PHI (`DEF-06b`) open |
| **D** | Nurse Triage & Queue Management | `3` | **3** | Sequence RPCs (`DEF-16`) & RBAC (`DEF-02`) fixed; `branch_id` queue scoping (`DEF-03`) open |
| **E** | Encounter Documentation & Clinical Safety | `1` | **1** | `DEF-10a` (**P0** passive allergy/interaction), `DEF-10b` (P1 lock/addendum), `DEF-10d` (P1 audit triggers) |
| **F** | Lab & Radiology Orders & Results | `2` | **2** | Barcode RPC auth (`DEF-16`) fixed; `DEF-10c` (**P0** verified lab overwrite) open |
| **G** | Pharmacy Dispensing & Medical Inventory | `3` | **3** | `dispense_prescription_item` (`DEF-15`) & client sub (`DEF-11`) fixed; `DEF-04e` (**P0** swallowed batch sync), `DEF-09` (P1), `DEF-18` (P1 Realtime pub) open |
| **H** | Inpatient ADT & Ward Operations | `2` | **4** | `DEF-04d` & Race 5d fixed (`WP-11`); multi-site ward isolation (`DEF-03`) open |
| **I** | Patient Billing, Payments & Tax | `1` | **2** | `DEF-01` (`WP-02`) & duplicate visit invoice guard (`DEF-17`) fixed; `DEF-04a` (**P0**), `DEF-04b` repo routing (**P0**), `DEF-09` (P1) open |
| **J** | Insurance / HMO Split Billing & Claims | `2` | **4** | `DEF-04c` (`WP-10`) fixed & verified live; `MON-01` minor-unit allocation (`WP-13`) scheduled |
| **K** | Doctor Commissions, Executive Dashboard & AI | `1` | **4** | `DEF-07` & `DEF-08` (`WP-01`) fixed & verified live; `MON-01` commission precision (`WP-13`) scheduled |
| **L** | RBAC, Multi-Tenancy, Audit & PHI Privacy | `1` | **2** | `DEF-02` (`WP-04`) & `DEF-05` (`WP-03`) verified live; `DEF-12` (**P0** backup/restore), `DEF-10d` (P1), `DEF-14` (P2), `ENV-SMTP-01` (P1) open |
| **M** | Cross-Vertical Isolation & ERP Coexistence | `4` | **4** | Cross-vertical isolation (`111/111` tests + PG 17.10 smoke) **PASS**; `branch_id` (`DEF-03`) & `patients`↔`contacts` policy open |

**Current Total A–M Score:** **38 / 65 (58%) — NOT READY FOR PRODUCTION** *(up from 24 / 65 at baseline)*

---

## 2. Full Traceability Matrix (Reconciled Against Live Gate v2 & Cloud Inspection)

| Requirement / User Task | Source | Role | Classification | Current Verdict | Authoritative Defect / Evidence |
| --- | --- | --- | --- | :---: | :--- |
| Vertical gating (`HEALTHCARE` + Enterprise) | `access.ts`, `profile.ts`, `navConfig.ts` | Owner / All | Required | **PASS** | `access.test.ts`, `RECON-01` |
| Multi-site clinic scoping (`branch_id`) & 2nd-branch block | `BranchRepository.ts`, `20261229*`–`20270119*` | All Clinic Roles | Required | **FAIL (`P0`)** | `DEF-03` OPEN (`0` `HEALTHCARE` orgs on staging; interim block pending) |
| Patient edit & reception check-in redirect | `PatientsPage.tsx`, `healthcareService.ts` | Reception | Required | **FAIL (`P1`)** | `DEF-13` OPEN |
| Duplicate-patient detection / merge | `PatientRegistrationModal.tsx`, `healthcareService.ts` | Reception | Required | **FAIL (Missing)** | `uq_patients_business_mrn` only; no merge or `23505` retry |
| Appointment check-in (`triage_notes`) & slot concurrency | `20261229000000:285`, `20270117000000:13-42`, `healthcareService.ts:2245` | Reception | Required | **PASS (Drift + Race 5a)** / **FAIL (UI)** | `DEF-06a` PARTIAL (`triage_notes` + GiST slot guard PASS; Cancel/Reschedule UI OPEN) |
| Appointment reminder privacy | `HealthcareWorkspacePage.tsx:574`, `telemedicineService.ts:73,80` | Reception | Required | **FAIL (`P1`)** | `DEF-06b` OPEN |
| Nurse triage & clinical sequence RPCs | `20270115000000`, `20270116000000` | Nurse / Lab / Billing | Required | **VERIFIED-LIVE** | `DEF-16`, `DEF-02` (`tests/release/healthcare-sequence-rpcs.test.ts` `3/3`) |
| Consultation prescribing safety & note locking | `ConsultationRoomPage.tsx`, `healthcareService.ts` | Clinician | Required | **FAIL (`P0`/`P1`)** | `DEF-10a` (**P0**), `DEF-10b` (P1) OPEN |
| Lab order, specimen barcode & verified result lock | `LabStation.tsx`, `labService.ts:401-483` | Lab Tech | Required | **FAIL (`P0`)** | `DEF-10c` (**P0**) OPEN; `next_specimen_barcode` (`DEF-16`) PASS |
| Pharmacy FEFO dispense & stock/COGS sync | `20270114000000`, `pharmacyService.ts:261` | Pharmacist | Required | **PASS (Dispense)** / **FAIL (Batch Receipt `P0`)** | `DEF-15` VERIFIED-LIVE (`3/3`); `DEF-04e` (**P0**) OPEN |
| Medical inventory realtime alerts | `MedicalInventoryStation.tsx:95`, `ledgr-staging` | Pharmacist | Required | **FAIL (Cloud `P1`)** | `DEF-11` client PASS; `DEF-18` (`0` tables in `supabase_realtime`, staging `realtime` `UNHEALTHY`) OPEN |
| Inpatient ADT (admit, transfer, discharge) | `20270118000000`, `inpatientService.ts` | Nurse / Clinician | Required | **VERIFIED-LIVE** | `DEF-04d` & Race 5d (`tests/release/healthcare-inpatient-adt.test.ts` `2/2`) |
| Visit bill calculation (`quantity_dispensed`) & tax | `healthcareService.ts:45,682-769` | Billing Clerk | Required | **FAIL (`P1`)** | `DEF-09` OPEN |
| Visit invoice creation & duplicate guard | `20270117000000:75-85`, `healthcareService.ts:1724-1840` | Billing Clerk | Required | **PARTIAL (`P0`)** | `DEF-17` Race 5c PASS; `DEF-04b` repo routing (`repos.invoice.createWithLines`) OPEN |
| Visit payment RPC & AR GL fail-closed | `healthcareService.ts:1918-2002`, `BillingPage.tsx:480` | Billing Clerk | Required | **PARTIAL (`P0`)** | `DEF-01` VERIFIED-LIVE; `DEF-04a` (**P0** swallowed AR GL) OPEN |
| Insurance split billing, claim tie-out & settlement | `20270119000000`, `insuranceService.ts` | Billing Clerk | Required | **VERIFIED-LIVE** | `DEF-04c` (`tests/release/healthcare-insurance-claims.test.ts` `1/1`); `MON-01` scheduled WP-13 |
| Executive dashboard & AI metrics | `healthcareDashboardService.ts:225`, `src/lib/ai/context.ts:116` | Director / Admin | Optional | **VERIFIED-LIVE** | `DEF-07`, `DEF-08` (`tests/audit/healthcare/` + Live Gate v2 Delta 6) |
| Clinical RBAC & least privilege | `usePermissions.ts:471-505`, `20270116000000` | All Roles | Required | **VERIFIED-LIVE** | `DEF-02` (`tests/release/healthcare-rbac-rls.test.ts` `3/3` across 24 tables) |
| Browser SW cache PHI isolation (`switchBusiness` / `logout`) | `swApiCachePolicy.ts`, `cacheWipe.ts`, `vite.config.ts` | All Roles | Required | **VERIFIED-LIVE** | `DEF-05` (`tests/release/healthcare-pwa-phi-cache.test.ts` `3/3` Chromium) |
| Backup portability & restore drill | `dataBackupService.ts`, `phase-10-final-integrity-report.md` | Admin | Required | **FAIL (`P0`)** | `DEF-12` (**reverted P1 → P0**: omits healthcare tables + `0` restore drill evidence) |
| Clinical audit trail & DB RLS hardening | `supabase/migrations/`, `20261216000000` | Auditor | Required | **FAIL (`P1`/`P2`)** | `DEF-10d` (P1) OPEN; `DEF-14` (`10` zero-policy tables reconciled, `0` `TRUNCATE` grants, `FORCE RLS` pending) |
| Cloud Edge Functions / GoTrue / Staging Sync | `cloud-verification-results.md` | Platform | Required | **NOT VERIFIED** | `ENV-SMTP-01` OPEN; `migration repair` held; sandbox `*.supabase.co` egress blocked |

---

## 3. Mandatory Topic Assessment (All 16 Items — Updated State)

1. **Duplicate-patient detection / merge:** `FAIL (Missing)` — `uq_patients_business_mrn` only.
2. **MRN sequencing:** `PARTIAL` — `generateNextMrn` client increment without `23505` retry.
3. **Concurrency (slots, invoices, beds, stock):** **PASS (`WP-09`, `WP-11`, `WP-16`)** — `23P01` slot guard, `23505` active visit invoice guard, `23505` active bed guard, and `FOR UPDATE` dispense lock all verified live in Gate v2.
4. **Accounting period lock:** `PARTIAL` — `dispense` & `settle_insurance_claim` fail closed; `finalizeVisitInvoice` still swallows AR GL errors (`DEF-04a`).
5. **Tax treatment:** `FAIL` — `MEDICAL_TAX_RATE = 0` (`vat_exempt`) hardcoded (`DEF-09`).
6. **Deposits / advances:** `NOT IMPLEMENTED`.
7. **Month-end tie-outs:** **PASS in Gate v2 (`4/4` tie-outs)** for fixed paths (TB `540=540`, Inv vs GL `1141`, AR vs GL `1131`, Claims ↔ Invoices), while `DEF-04a` & `DEF-04e` remain open risks.
8. **Reporting:** `PARTIAL` — `DEF-07`/`DEF-08` fixed; `invoices.branch_id` null (`DEF-03`) and missing clinical audit triggers (`DEF-10d`) remain open.
9. **HL7 / FHIR:** `NOT IMPLEMENTED (Out of Scope)`.
10. **Patient portal:** `NOT IMPLEMENTED (Out of Scope)`.
11. **Performance at volumes:** `NOT BENCHMARKED`.
12. **Dependency CVE scan:** `BLOCKED / STALE` (baseline 24 advisories in `SECURITY_AND_ISO_AUDIT_2026.md:594`; networked CI `npm audit` required).
13. **PHI in server/client logs:** `PARTIAL / RISK` (Sentry `sendDefaultPii: false`, but `console.warn` / `Error.message` unscrubbed; Edge Function zero-PHI logs `NOT VERIFIED`).
14. **Encryption at rest:** `PARTIAL / VENDOR-DEPENDENT` (no app/column encryption; plaintext `indexedDbStore.ts`).
15. **Consent & DSR:** `FAIL (Missing for Patients)`.
16. **Audit-log viewer:** `PARTIAL` (`AuditLogPage` exists, `DEF-10d` clinical triggers missing).
