# Health & Clinic Vertical — Schema-Drift Table

Every table, column, enum/CHECK value, and RPC referenced across `src/services/{healthcare*,pharmacy,lab,radiology,inpatient,insurance,doctorFee,clinicalFlow,telemedicine}Service.ts`, `src/lib/ai/context.ts`, and `src/pages/healthcare/*.tsx` cross-checked against `supabase/migrations/*.sql` (through `20270113000000`).

---

## 1. Confirmed Schema & Contract Drift (Runtime Failures / Silent Data Loss)

| Severity | Client Location | Client Reference | Migration / Schema Truth | Actual Runtime Effect | Defect ID |
| :---: | :--- | :--- | :--- | :--- | :---: |
| **P0** | `src/services/healthcareService.ts:1980` via `InvoiceRepository.ts:346` | `p_client_key: \`hc-pay:${invoiceId}:${amount}:${paymentDate}\`` (`string`) | `public.record_invoice_payment(p_payment jsonb, p_client_key uuid)` (`20261011000002`, `20270110000000`) | **100% crash (`22P02: invalid input syntax for type uuid`)** on every visit payment | `DEF-01` |
| **P1** | `src/services/healthcareService.ts:2243` (`checkInAppointment`) | `.from('patient_visits').update({ chief_complaint: appointment.reason })` | `patient_visits` has `triage_notes` (`20261229000000`), **no `chief_complaint` column** (`chief_complaint` is on `clinical_consultations`) | **PostgREST `42703` / `PGRST204` error** whenever an appointment with `reason` is checked in | `DEF-06a` |
| **P1** | `src/services/healthcareDashboardService.ts:226,440,456` | `.from('doctor_fee_earnings').select('status, net_doctor_fee, ...')` | `doctor_fee_earnings` column is **`earned_commission`** (`20261231000000:155`); `net_doctor_fee` does not exist | **PostgREST `42703` error** (silently ignored); all dashboard commission amounts render as `0` | `DEF-07` |
| **P1** | `src/services/healthcareDashboardService.ts:457` | `if (r.status === 'settled')` on `doctor_fee_earnings` | `doctor_fee_earnings.status CHECK (status IN ('pending', 'approved', 'posted', 'paid'))` (`20261231000000:157`) | Paid commissions never match `'settled'` and report as `0` | `DEF-07` |
| **P1** | `src/lib/ai/context.ts:129` (`fetchHealthcareAiMetrics`) | `db.from('ward_beds').select('status')` | Table is **`public.hospital_beds`** (`20270102000000` / `20270104000000`); `ward_beds` does not exist | **PostgREST `42P01` / `PGRST205` error**; AI bed occupancy always returns `0` | `DEF-08` |
| **P1** | `src/lib/ai/context.ts:136` (`fetchHealthcareAiMetrics`) | `.from('insurance_claims').select('status, insurer_claim_amount, insurer_approved_amount')` | Column is **`approved_amount`** (`20261231000000:71`); `insurer_approved_amount` does not exist | **PostgREST `42703` error**; AI claim totals always fail/return empty | `DEF-08` |
| **P1** | `src/lib/ai/context.ts:160` (`fetchHealthcareAiMetrics`) | `c.status === 'partially_approved'` on `insurance_claims` | `insurance_claims.status CHECK (status IN ('draft', 'submitted', 'under_review', 'approved', 'rejected', 'settled', 'disputed'))` | Never matches any valid claim row | `DEF-08` |
| **P1** | `src/pages/healthcare/MedicalInventoryStation.tsx:95` | `useHealthcareRealtime(businessId, ['pharmacy'])` | No `public.pharmacy` table exists (tables are `medication_batches`, `stock_movements`, `products`) | Realtime channel receives zero Postgres change events; inventory grid never auto-refreshes | `DEF-11` |
| **P1** | `src/services/healthcareService.ts:1782-1812` vs `20270111000000` | `invoices.insert({ ..., branch_id: omitted })` | `invoices.branch_id` exists (`branches`), whereas healthcare tables lack `branch_id` completely | Every clinic invoice lands with `branch_id = NULL`, breaking multi-site & branch P&L | `DEF-03` |

---

## 2. Verified Matching Contracts (Checked & Confirmed Consistent)

| Module / Service | Table / Column / Enum / RPC Checked | Migration Source | Status |
| :--- | :--- | :--- | :---: |
| `healthcareService.ts` | `patients`: `mrn`, `first_name`, `last_name`, `allergies[]`, `chronic_conditions[]`, `billing_type`, `status` | `20261229000000:234-258` | **MATCH** |
| `healthcareService.ts`, `clinicalFlowService.ts` | `patient_visits.stage` (`registered`, `triaged`, `with_doctor`, `in_lab`, `in_radiology`, `in_diagnostics`, `results_review`, `at_pharmacy`, `in_billing`, `admitted`, `completed`, `cancelled`) & `visit_type` (`outpatient`, `emergency`, `follow_up`, `routine_checkup`, `telemedicine`) | `20261229000000` widened by `20270103000000:50-100` | **MATCH** |
| `healthcareService.ts`, `telemedicineService.ts` | `patient_visits.meeting_url`, `telemedicine_status`, `acuity_level` | `20270103000000` | **MATCH** |
| `pharmacyService.ts` | `dispense_prescription_item(p_business_id, p_prescription_item_id, p_batch_id, p_quantity, p_notes)` & `prescriptions.status` (`pending`, `partially_dispensed`, `dispensed`, `cancelled`) | `20261230000000`, `20270112000000:43` | **MATCH** |
| `labService.ts` | `lab_orders`, `lab_specimens`, `lab_order_items` (`result_status`: `pending`, `normal`, `abnormal`, `critical`) | `20261229000000`, `20261230000000` | **MATCH** |
| `radiologyService.ts` | `radiology_orders`, `radiology_order_items` (`modality`, `status`, `urgency`), `clinical_procedure_orders` | `20270103000000:136-219` | **MATCH** |
| `inpatientService.ts` | `hospital_wards`, `hospital_beds`, `patient_admissions`, `bed_allocations`, `inpatient_care_logs` (MAR/vitals widened in `20270112000000`) | `20270102000000`, `20270104000000`, `20270111000000`, `20270112000000:326` | **MATCH** |
| `insuranceService.ts`, `InsuranceStation.tsx` | `insurance_providers`, `insurance_claims` (`status`: includes `'settled'`), `insurance_claim_items.service_category` (includes `'accommodation'`), `copay_invoice_id` | `20261231000000`, `20270102000000`, `20270104000000`, `20270112000000` | **MATCH** |
| `doctorFeeService.ts` | `doctor_fee_contracts`, `doctor_fee_earnings` (`consultation_amount`, `lab_amount`, `pharmacy_amount`, `radiology_amount`, `procedure_amount`, `accommodation_amount`, `earned_commission`, `status` in `pending|approved|posted|paid`) | `20261231000000:146`, `20270112000000:20-31` | **MATCH** |
| `healthcareCatalogueService.ts` | `products`: `healthcare_item_type` (`drug|supply|service|product`), `is_dispensable`, `purchase_price`, `department_id` | `20270104000000:455-493`, `20270111000000:65` | **MATCH** |
| `healthcareService.ts` | `healthcare_appointments`: `visit_type`, `status`, `reminder_channel`, `visit_id` | `20270112000000:348-385` | **MATCH** (table itself matches; `checkInAppointment` drifts when writing `patient_visits.chief_complaint`) |
| `invite-team-member`, `create-invite-link`, `accept-invite-link`, `list-team-members` | `business_users.clinical_role`, `business_invitations.clinical_role`, `accept_invitation_membership` RPC | `20270112000000:388`, `20270113000000:11-230` | **MATCH** |
