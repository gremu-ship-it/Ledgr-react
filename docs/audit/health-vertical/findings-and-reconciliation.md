# Health & Clinic Vertical — Detailed Findings & Worked Reconciliation

> **WP-20 update:** PR #467 removes the legacy non-atomic ADT fallback from the proposed code. References below to the shim or WP-20 as pending are historical as of this document’s stated snapshot. Merge, deployment, target RPC/grant verification and operational hypercare are not certified by this note.

**Branch / Commit:** `arena/0bc31ffb-ledgr-react` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`  
**Severity Rubric Applied:** **Patient Safety > Financial Integrity > Security/Privacy > Operational/Other**.

---

## 1. Severity Recalibration Notes (Explicit Changes & Justifications)

- **`DEF-10` Split & Elevation (`DEF-10a` [P0], `DEF-10c` [P0], `DEF-10b` [P1], `DEF-10d` [P1]):**
  - **`DEF-10a` elevated P1 → P0 (Patient Safety):** `ConsultationRoomPage.tsx` allows a clinician to prescribe and save a drug that conflicts with recorded patient allergies (`Penicillin` → `Amoxicillin`) or major interactions (`Warfarin` + `Aspirin`) with passive UI text only — zero required confirmation or override reason (unlike `DispensePrescriptionModal.tsx`). Under `patient safety > financial integrity`, unblocked allergenic prescribing is a direct patient-harm blocker.
  - **`DEF-10c` elevated P1 → P0 (Patient Safety):** `labService.ts:418-479` (`recordLabResult`) does not check `verified_at` or `lab_orders.status === 'completed'`, letting a later call silently overwrite a previously verified lab value (e.g., turning a verified `critical` potassium into `normal`) without reopening or audit logging.
  - **`DEF-10b` retained at P1:** `saveConsultation` updates `clinical_consultations` in place with no `draft`/`signed` lock or addendum trail (medico-legal integrity defect; requires `DEF-10d` audit triggers alongside lock workflow).
  - **`DEF-10d` retained at P1:** Zero `trg_audit_*` triggers exist on healthcare clinical tables, preventing `AuditLogPage` traceability.
- **`DEF-03` Retained at P0 (Patient Safety + Financial Integrity):** Multi-site (`branch_id`) absence mixes Site 1 & Site 2 queues/wards/medication batches (wrong-site patient/bed/stock safety hazard) and posts all clinic invoices with `branch_id = null` (corrupting branch P&L).
- **`DEF-12` Retained at P1 (Operational Continuity):** `dataBackupService.ts` omits all healthcare tables from user-initiated JSON/CSV business exports. Kept at P1 (rather than P0) because Supabase managed database backups still capture the tables at the infrastructure layer, though clinic portability and local archive exports are incomplete.

---

## 2. Split Defect Register (`DEF-01` – `DEF-14`)

| ID | Sev | Category | Module / File:Line | Verified Defect Summary & Retest Criterion | Audit Test File |
| --- | :-: | --- | :--- | :--- | :--- |
| **DEF-01** | **P0** | Financial Integrity | `healthcareService.ts:1980`, `InvoiceRepository.ts:346`, `20261011000002` | Passes non-UUID string `` `hc-pay:${invoiceId}:${amount}:${paymentDate}` `` to `record_invoice_payment(jsonb, uuid)` (`22P02` crash) and lacks per-payment nonce for split payments. **Fix:** Pass valid UUID + unique payment nonce. | `DEF-01.record-invoice-payment-uuid.test.ts` |
| **DEF-02** | **P0** | Security / Patient Safety | `usePermissions.ts:484-499`, `20270112000000`, `20270113000000` | `usePermissions` overrides `viewer`/`auditor` to `canWrite: true` whenever `clinical_role` is set; RLS `patient_visits_write` checks `patients_write` instead of `triage_write`; `clinical_role IS NULL` leaks clinical access to `accountant`. | `DEF-02.rbac-escalation-and-rls.test.ts` |
| **DEF-03** | **P0** | Patient Safety / Financial | `20261229*`–`20270113*`, `healthcareService.ts:1782`, `inpatientService.ts` | Zero `branch_id` campus isolation in healthcare tables/queries; `createInvoiceForVisit` leaves `invoices.branch_id = null`. | `DEF-03.multi-site-branch-isolation.test.ts` |
| **DEF-04a** | **P0** | Financial Integrity | `healthcareService.ts:1945-1956` | `finalizeAndPayVisitInvoice` swallows `createInvoiceReceivableEntry` / closed-period GL errors (`console.warn`) while still marking invoice `sent` and calling payment RPC. | `DEF-04a.swallowed-gl-and-period-lock.test.ts` |
| **DEF-04b** | **P0** | Financial Integrity | `healthcareService.ts:1725-1848` | `createInvoiceForVisit` inserts directly into `invoices`/`invoice_lines` (bypasses `InvoiceRepository.createWithLines` idempotency & `UsageService`) and does not guard against existing `visit.invoice_id` (allowing duplicate visit invoices). | `DEF-04b.create-invoice-bypass-and-duplicate-guard.test.ts` |
| **DEF-04c** | **P0** | Financial Integrity | `insuranceService.ts`, `BillingPage.tsx` | `submitInsuranceBilling` leaves insurer invoice `draft` (not posted to AR); `settleInsuranceClaim` posts GL without updating `claim.invoice_id` (`amount_paid`/`status`). | `DEF-04c.insurance-draft-and-settlement-sync.test.ts` |
| **DEF-04d** | **P0** | Operational / Safety | `inpatientService.ts:635-890` | `admitPatientToBed`, `transferPatientBed`, and `dischargePatient` execute sequential multi-table client writes; `dischargePatient` lacks rollback if `patient_admissions` update fails after releasing bed. | `DEF-04d.non-atomic-inpatient-adt.test.ts` |
| **DEF-04e** | **P0** | Financial / Inventory | `pharmacyService.ts:261` | `receiveMedicationBatch` invokes `syncBatchReceiptToStockAndGl` fire-and-forget (`catch(() => undefined)`), silently dropping inventory subledger + GL failures. | `DEF-04e.batch-receipt-swallowed-error.test.ts` |
| **DEF-05** | **P0** | Privacy / PHI | `swApiCachePolicy.ts`, `vite.config.ts` | Workbox `isFinancialRestResource` excludes only financial tables, causing PHI GETs (`patients`, `clinical_consultations`, `lab_order_items`) to be cached in `ledgr-api-cache` for 24h. | `DEF-05.sw-phi-cache-policy.test.ts` |
| **DEF-10a** | **P0** | **Patient Safety** | `ConsultationRoomPage.tsx:669,928-980` | Allergy and drug-interaction banners are passive only; clinician can save/prescribe allergenic drugs without mandatory override confirmation. | `DEF-10a.consultation-allergy-non-blocking.test.ts` |
| **DEF-10c** | **P0** | **Patient Safety** | `labService.ts:418-479` | `recordLabResult` does not check `verified_at` or `order.status === 'completed'`, letting verified lab results be silently overwritten without reopening. | `DEF-10c.verified-lab-overwrite.test.ts` |
| **DEF-06a** | **P1 (Partial — Drift Fixed in WP-01; UI/Guards Open WP-14)** | Scheduling Integrity | `healthcareService.ts:2229-2258`, `HealthcareWorkspacePage.tsx` | **WP-01 fixed** `chief_complaint` -> `triage_notes` via typed `Database` client; appointment status/slot-overlap guards and Cancel/Reschedule UI remain open for WP-14. | `DEF-06a.appointment-checkin-schema-and-flow.test.ts` |
| **DEF-06b** | **P1** | Privacy / PHI | `HealthcareWorkspacePage.tsx`, `telemedicineService.ts` | WhatsApp (`wa.me`) and SMS (`sms:`) deep links embed patient first name and appointment/visit context in browser/OS URLs. | `DEF-06b.phi-in-reminder-urls.test.ts` |
| **DEF-07** | **P1 (FIXED in WP-01)** | Reporting Integrity | `healthcareDashboardService.ts:226,440,456-457` | Fixed to query `doctor_fee_earnings.earned_commission` and aggregate `status === 'paid'` under typed `Database` client. | `DEF-07.dashboard-commission-schema-drift.test.ts` |
| **DEF-08** | **P1 (FIXED in WP-01)** | Reporting / AI | `src/lib/ai/context.ts:129,136,160` | Fixed to query `hospital_beds`, `insurance_claims.approved_amount`, and valid statuses (`submitted`, `under_review`, `disputed`) under typed `Database` client. | `DEF-08.ai-context-schema-drift.test.ts` |
| **DEF-09** | **P1** | Financial / Billing | `healthcareService.ts:1699-1790` | `buildBillItems` bills prescribed `rx.quantity` instead of `quantity_dispensed` and unconditionally includes `consultationFee` when supplied. | `DEF-09.bill-prescribed-vs-dispensed.test.ts` |
| **DEF-10b** | **P1** | Medico-Legal | `ConsultationRoomPage.tsx`, `healthcareService.ts:1028-1065`, `20261229000000` | `clinical_consultations` lacks `status` (`draft`/`signed`) lock or addendum workflow; `saveConsultation` updates existing rows in place. | `DEF-10b.consultation-signed-note-immutability.test.ts` |
| **DEF-10d** | **P1** | Audit Trail | `supabase/migrations/20261229*`–`20270113*` | Zero `trg_audit_*` triggers attached to any healthcare clinical table (`patients`, `patient_visits`, `clinical_consultations`, `prescriptions`, `lab_orders`, `radiology_orders`, `patient_admissions`, `insurance_claims`, `doctor_fee_earnings`). | `DEF-10d.missing-clinical-audit-triggers.test.ts` |
| **DEF-11** | **P1 (FIXED in WP-01)** | Operational Sync | `MedicalInventoryStation.tsx:95`, `useHealthcareRealtime.ts` | Typed `useHealthcareRealtime` `tables` to `readonly TableName[]` and updated `MedicalInventoryStation` to subscribe to `['medication_batches', 'stock_movements', 'products']`. | `DEF-11.medical-inventory-realtime-table.test.ts` |
| **DEF-12** | **P1** | Data Portability | `dataBackupService.ts` | Business backup omits all healthcare clinical, inpatient, insurance, and doctor-fee tables. | `DEF-12.backup-omits-healthcare-tables.test.ts` |
| **DEF-13** | **P1** | Completeness / UX | `PatientsPage.tsx`, `healthcareService.ts` | Missing Patient Edit modal/`updatePatient` service; Clinic Check In navigates to `/healthcare/consultation` (which blocks `reception`). | `DEF-13.patient-edit-and-checkin-redirect.test.ts` |
| **DEF-14** | **P2** | DB Hardening | `docs/production-readiness-audit.md` | `0` `FORCE ROW LEVEL SECURITY` tables, `14` public tables with RLS and no policies, and pending live `TRUNCATE` ACL check. | `DEF-14.db-rls-hardening-baseline.test.ts` |

---

## 3. Worked Section-4 Reconciliation & Cross-Vertical Verification Results

Verified in persistent test `tests/audit/healthcare/RECON-01.worked-reconciliation-and-vertical-isolation.test.ts`:

| Checkpoint | Expected | Observed Result | Runtime Status |
| --- | ---: | ---: | --- |
| Opening Stock (`Clinic A` vs `Clinic B`) | `10` / `10` | `10` / `10` | **PASS** (Pure helper) |
| Dispense `2` units (`remainingAfterDispense`) | `8` (`Clinic B` still `10`) | `8` (`Clinic B` still `10`) | **PASS** (Pure helper; SQL RPC `NOT RUN` live) |
| Consolidated Bill (`100` consult + `2 × 15 = 30`, zero tax/discount) | `130.00` | `subtotal: 130`, `tax: 0`, `total: 130` | **FAIL at runtime** if partial dispense (`DEF-09`) or duplicate invoice (`DEF-04b`) |
| Payment 1 (`50`) -> Payment 2 (`80`) -> Balance | `80.00` -> `0.00` | `80.00` -> `0.00` | **FAIL (P0) at runtime** (`DEF-01` `22P02` UUID crash) |
| HMO Split (`20%` copay, `30k/night` bed cap, `30k` copay cap, `15k` disallowance) + Hybrid Doctor Commission | Copay `39k` / Claim `116k` (capped `30k`/`125k`), Settle GL `Δ = 0`, Comm `12k` (`Δ = 0`) | Matches to `0.00` (`roundMoney` required; raw float sum of capped shares = `30000.000000000004`) | **FAIL (P0)** at runtime (`DEF-04c` draft insurer invoice & unlinked settlement) |
| Org Switch (`Clinic A` -> `Clinic B`) & Cross-Vertical Capability Isolation | `Clinic B` active; `construction = false`, `manufacturing = false` | Verified | **PASS** (`RECON-01` + `111/111` cross-vertical Vitest suites / `778` tests) |
