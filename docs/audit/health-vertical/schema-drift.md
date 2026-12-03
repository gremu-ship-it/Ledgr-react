# Health & Clinic Vertical — Schema-Drift Table

Every table, column, enum/CHECK value, and RPC referenced across `src/services/{healthcare*,pharmacy,lab,radiology,inpatient,insurance,doctorFee,clinicalFlow,telemedicine}Service.ts`, `src/lib/ai/context.ts`, and `src/pages/healthcare/*.tsx` cross-checked against `supabase/migrations/*.sql` (through `20270113000000`).

---

## 1. Confirmed Schema & Contract Drift (Runtime Failures / Silent Data Loss)

*All schema/column/table/enum drift defects identified in WP-01 have been resolved and enforced via typed `SupabaseClient<Database>` + CI type-regeneration check (`scripts/database/generate-db-types.mjs --check`). Runtime behavioral defects `DEF-01` (non-UUID `p_client_key`, scheduled for WP-02) and `DEF-03` (multi-site `branch_id` feature scope, scheduled for WP-15) remain tracked in `docs/audit/health-vertical/findings-and-reconciliation.md`.*

| Severity | Client Location | Client Reference | Migration / Schema Truth | Actual Runtime Effect | Defect ID |
| :---: | :--- | :--- | :--- | :--- | :---: |
| *None* | — | — | — | Zero open schema/contract drift items | — |

### Resolved in WP-01 (Typed Schema & Drift Remediation)

| Defect ID | Previously Drifted Reference | Remediated Contract | Location |
| :---: | :--- | :--- | :--- |
| `DEF-06a` (drift) | `patient_visits.chief_complaint` | `patient_visits.triage_notes` | `src/services/healthcareService.ts` |
| `DEF-07` | `doctor_fee_earnings.net_doctor_fee`, `'settled'` | `doctor_fee_earnings.earned_commission`, `'paid'` | `src/services/healthcareDashboardService.ts` |
| `DEF-08` | `ward_beds`, `insurer_approved_amount`, `'partially_approved'` | `hospital_beds`, `approved_amount`, `'submitted' \| 'under_review' \| 'disputed'` | `src/lib/ai/context.ts` |
| `DEF-11` | `useHealthcareRealtime(businessId, ['pharmacy'])` | Typed `readonly TableName[]` (`['medication_batches', 'stock_movements', 'products']`) | `src/hooks/useHealthcareRealtime.ts`, `src/pages/healthcare/MedicalInventoryStation.tsx` |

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
