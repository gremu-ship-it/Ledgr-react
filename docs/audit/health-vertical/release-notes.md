# Healthcare Vertical Release Notes (Pre-Promotion Draft — BLOCKED, SSOT v1.1)

**Release Status:** **BLOCKED — DO NOT DEPLOY TO PRODUCTION (RELEASE PATH: GATED RELEASE TRAIN)**  
**Target Branch / Date:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03` UTC (branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Blocking Gates:** `0` remaining local `P0` code blockers and `0` remaining excluded audit specs (`23/23` promoted) in `docs/audit/health-vertical/defects.md`; remaining gates are incomplete Prompt D cloud verification (`docs/audit/health-vertical/cloud-verification-results.md`), unconfigured/untested SMTP on staging & prod (`ENV-SMTP-01`), `WP-19b` (`DEF-18b` live staging WS check), and missing human sign-off (`docs/audit/health-vertical/sign-off.md`).

---

## 1. Changelog (from `docs/audit/health-vertical/defects.md` v1.1 Transitions)

### Remediated & Verified Locally (`WP-01`..`WP-06`, `WP-07`, `WP-08a`, `WP-08b`, `WP-09`..`WP-18`, `WP-19a`)

| Defect | Sev | WP | Change Summary |
| :--- | :-: | :---: | :--- |
| **DEF-01** | **P0** | WP-02 | `finalizeAndPayVisitInvoice` generates and preserves valid UUID `p_client_key` values across retries (`src/services/healthcareService.ts`, `BillingPage.tsx`). |
| **DEF-02a** | **P0** | WP-04 | `usePermissions.ts` blocks `viewer`/`auditor` writes even when `clinical_role` is set; `20270116000000` blocks `accountant` writes and `auditor` PHI reads across 24 tables. |
| **DEF-02b** | **P0** | WP-08a | `20270120000000` attaches `trg_enforce_patient_visits_triage_write` (`BEFORE UPDATE` on `patient_visits`) enforcing `triage_write` on vitals, triage metadata, and restricted clinical stage transitions. |
| **DEF-03** | **P0** | WP-15 | `20270124000000` adds `branch_id` columns/indexes across operational healthcare tables, `_hc_sync_branch_id` parent-inheritance triggers, `can_access_healthcare_branch` RLS policies, and branch-aware `receive_medication_batch` (12-arg) / `dispense_prescription_item` / ADT RPCs; TypeScript services propagate `branch_id` into check-ins, appointments, pharmacy batches, wards, and `createInvoiceForVisit`, and the `WP-18` interim 2nd-branch guard is lifted in `BranchRepository.ts` & `BranchesPage.tsx`. |
| **DEF-04a / DEF-04a-RPC** | **P0** | WP-05 | `20270121000000` ships atomic `finalize_visit_invoice` & `finalize_and_pay_visit_invoice` RPCs (posting balanced AR GL `invoice:<id>:sale` with per-line `department_id`, enforcing `trg_aa_period_lock`, recording `record_invoice_payment`, and setting `patient_visits.stage = 'completed'`); `finalizeVisitInvoice` fails closed and reverts draft status if AR GL fails. |
| **DEF-04b** | **P0** | WP-05/09 | `20270117000000` enforces `uq_invoices_visit_id_active` against concurrent duplicate primary visit invoices; `createInvoiceForVisit` routes atomically through `repos.invoice.createWithLines` and guards duplicate primary + co-pay invoices (`bill.copayInvoiceId`). |
| **DEF-04c** | **P0** | WP-10 | `submitInsuranceBilling` finalizes insurer invoices; `20270119000000` auto-links `insurance_claims.invoice_id` via trigger and adds atomic `settle_insurance_claim` RPC syncing GL + claim + invoice. |
| **DEF-04d** | **P0** | WP-11 | `20270118000000` enforces `uq_active_bed_allocation` on `(business_id, bed_id)` and ships atomic `admit_patient_to_bed`, `transfer_patient_bed`, and `discharge_patient` RPCs wired into `inpatientService.ts` (**rollback fallback = abort/retry atomic DB RPC only; never legacy client-side writes** — legacy `isRpcMissingError` shim scheduled for removal in post-promotion cleanup **`WP-20`**). |
| **DEF-04e** | **P0** | WP-06 | `20270122000000` ships atomic `receive_medication_batch` RPC (creating batch + `stock_movements` + balanced `Dr 1141 / Cr 2114` GL inside one transaction, rolling back on closed periods); client fallback `await`s `syncBatchReceiptToStockAndGl` and rolls back the batch on failure. |
| **DEF-05** | **P0** | WP-03 | Workbox `NetworkOnly` enforced on all PHI `/rest/v1/*` paths (`src/lib/swApiCachePolicy.ts`, `vite.config.ts`); `switchBusiness` and `logout` wipe `ledgr-api-cache` and `ledgr-rq-cache`. |
| **DEF-06a / DEF-06b** | **P1** | WP-01/09/14 | `triage_notes` drift (`WP-01`), GiST slot race (`WP-09`), Cancel/Reschedule UI + `checkInAppointment` status guard (`WP-14`), and PHI-free WhatsApp/SMS reminder & telemedicine invite links (`WP-14`). |
| **DEF-07** | **P1** | WP-01 | `healthcareDashboardService.ts` aligned to `doctor_fee_earnings.earned_commission` and `'paid'` status under regenerated `Database` types. |
| **DEF-08** | **P1** | WP-01 | `src/lib/ai/context.ts` aligned to `hospital_beds`, `approved_amount`, and valid claim statuses. |
| **DEF-09** | **P1** | WP-12 | `buildBillItems` bills strictly `quantity_dispensed > 0` (omitting un-dispensed prescriptions) and gates off consultation lines when `consultationFee <= 0`; `resolveConsultationTariff` honours explicit `0` tariffs; `getPatientVisitBill` gates non-consultation visit types and `includeConsultation: false`. |
| **DEF-10a** | **P0** | WP-07 | `ConsultationRoomPage.tsx` enforces signature-locked allergy & drug-interaction confirmation checkboxes + mandatory clinical override reason; `assertPrescriptionSafetyConfirmed` & `saveVisitPrescription` block unconfirmed overrides and persist `[Safety Override Confirmed]` onto `prescriptions.notes`. |
| **DEF-10b** | **P1** | WP-08b | `20270125000000` adds `status ('draft'|'signed')`, `signed_at`, `signed_by`, `trg_enforce_clinical_consultation_immutability` (`BEFORE INSERT/UPDATE/DELETE`), `sign_clinical_consultation` RPC, and append-only `clinical_consultation_addenda` (`FORCE RLS` + PHI-redacted audit trigger); `saveConsultation` blocks signed overwrites and `ConsultationRoomPage.tsx` locks signed SOAP fields with an immutable addenda form. |
| **DEF-10c** | **P0** | WP-07 | `recordLabResult` (`labService.ts`) refuses overwriting verified `lab_order_items` (`existing?.verified_at`, stored `verified_at`, and `.is('verified_at', null)` atomic guard); `LabStation.tsx` and `EnterLabResultModal.tsx` lock verified items from editing. |
| **DEF-10d** | **P1** | WP-08a | `20270120000000` attaches PHI-redacted hash-chained `trg_audit_*` triggers across 11 core clinical tables, verified live via `verify_audit_chain`. |
| **DEF-12** | **P0** | WP-14 | `dataBackupService.ts` exports all 24 FORCE-RLS healthcare tables + `buildPatientDsrPackage`/`exportPatientDsrJson`; `verify-backup.sh` includes all 24 tables; `healthcare-backup-restore-drill.test.ts` proves 100% export/restore parity in PG 17.10 (both shapes). |
| **DEF-13** | **P1** | WP-14 | `updatePatient` + `PatientRegistrationModal` edit mode on `PatientsPage.tsx`, and reception check-in routed to `/healthcare`. |
| **DEF-14** | **P2** | WP-08a | `20270120000000` enables `FORCE ROW LEVEL SECURITY` across all 24 healthcare PHI and clinical operational tables. |
| **DEF-15** | **P0** | WP-16 | `20270114000000` sets `stock_movements.movement_date` in `dispense_prescription_item`, locks `inventory_balances` `FOR UPDATE`, and posts atomic COGS GL entries. |
| **DEF-16** | **P1** | WP-17 | `20270115000000` enforces clinical station authority on `next_specimen_barcode`, `next_claim_number`, and `next_admission_number`, revoking `PUBLIC`/`anon`. |
| **DEF-17** | **P0** | WP-09 | `20270117000000` prevents concurrent appointment double-booking (GiST `uq_healthcare_appointments_provider_slot`) and duplicate active primary visit invoices (`uq_invoices_visit_id_active`). |
| **DEF-18a** | **P1** | WP-19a | `20270126000000` adds an idempotent `DO $$ ... END $$;` block registering `medication_batches`, `stock_movements`, `products`, `patient_visits`, `prescriptions`, `lab_orders`, and `radiology_orders` into `supabase_realtime` when present (verified idempotent in PG 17.10). |
| **DEF-19** | **P1** | WP-19a | `20270126000000` + `src/lib/healthcare/tax.ts` + `healthcareCatalogueService.ts` + `healthcareService.ts` + `BillingPage.tsx` replace hardcoded 0% tax with configurable `businesses.healthcare_tax_mode` (`'exempt'` default, `'product_tax_codes'`, `'standard_vat'`), `products.sales_tax_code`, and `tax_configurations` resolution using exact minor-unit math. |
| **MON-01** | **P1** | WP-13 | Exact integer minor-unit arithmetic (`money.ts`), `BigInt` scaled percentages, and Hamilton largest-remainder `applyCopayCap` allocation across `accommodation.ts`, `insuranceService.ts`, and `doctorFeeService.ts`, backed by deterministic randomized property tests. |

### Partially Remediated / Still Open (Release Blockers — SSOT v1.1)

- **Open Local `P0` Items:** `0` (`DEF-03` closed locally via `WP-15`, including lifting the `WP-18` interim 2nd-branch guard).
- **Open / Blocked `P1`/`P2`:** `DEF-18b` (`WP-19b` staging `realtime` `db_connected: false` / `0` published rows until `20270126000000` applied & live WS verified) and `ENV-SMTP-01` (`WP-19b` SMTP configured & tested on **staging AND prod**, canonical `site_url`). *(Local `DEF-18a` & `DEF-19` closed in `WP-19a`.)*

---

## 2. Flags, Runtime Policies & Configuration

### `LEDGR_R13_LIVE_UUID_SHAPE`
- **What it is:** A **test-harness-only** environment variable in `tests/release/database.mjs` and `.github/workflows/ci.yml` (`default`: unset, schema uses `text` from early migrations; `=1`: alters 7 legacy columns — `stock_movements.source_id`/`created_by`, `journal_entries.source_id`/`created_by`, `invoices.created_by`, `invoice_payments.created_by`, `accounting_periods.closed_by` — to `uuid` before replaying `20261011000000`+ to match production's actual column types).
- **Production runtime value:** Not used in browser/Edge Function runtime.
- **Recommendation before release:** Collapse the repo-vs-prod `text` vs `uuid` column divergence via an idempotent reconciling migration (or explicitly maintain both CI legs in `.github/workflows/ci.yml` until collapsed).

### Workbox PWA Policy (`src/lib/swApiCachePolicy.ts` & `vite.config.ts`)
- **Policy version / identifier:** `IC 2026-09-25 P8 & WP-03 (DEF-05)` allowlist policy (`cleanupOutdatedCaches: true`, `clientsClaim: true`).
- **PHI & Financial Endpoints (`NetworkOnly`, first-match):** Every path matching `FINANCIAL_REST_RESOURCE_PREFIXES` or `PHI_REST_RESOURCE_PREFIXES` (`bed_allocations`, `clinical_*`, `contacts`, `dispensation_records`, `doctor_fee_*`, `healthcare_appointments`, `hospital_*`, `inpatient_*`, `insurance_*`, `lab_*`, `medication_*`, `patient*`, `prescription*`, `radiology_*`), plus `/auth/v1/` and a fail-closed `/rest/v1/` catch-all.
- **Allowlisted Reference Cache (`ledgr-api-cache`, `NetworkFirst`, 4s timeout, 24h TTL, max 200 entries):** Strictly limited to `SAFE_REFERENCE_REST_RESOURCE_PREFIXES` (`branches`, `businesses`, `departments`, `healthcare_service_catalogue`, `inventory_locations`, `product_categories`, `products`, `profiles`).
- **Identity-Transition Purge (`src/lib/cacheWipe.ts`):** `switchBusiness` and `logout` wipe `ledgr-api-cache` (CacheStorage) and `ledgr-rq-cache` (IndexedDB).

### Supabase Realtime Settings (`DEF-11`)
- **Client subscriptions (`MedicalInventoryStation.tsx`):** Subscribes to `postgres_changes` on `public.medication_batches`, `public.stock_movements`, and `public.products`.
- **Required DB / Cloud Config (CURRENTLY MISSING ON STAGING & REPO):** Must add a committed migration publishing those 3 tables to `supabase_realtime` (`ALTER PUBLICATION supabase_realtime ADD TABLE public.medication_batches, public.stock_movements, public.products;`) and verify the Realtime service is `ACTIVE_HEALTHY` before enabling live alerts.

---

## 3. Operational Prerequisites

1. **DEC-03 Branch Binding for `billing_clerk` / `cashier`:**
   - Provisioned clinic `billing_clerk` users must carry a sales/finance base role (`cashier` with a non-null `branch_id`, or `accountant`/`admin`) alongside `clinical_role = 'billing_clerk'`. Assigning `role = 'cashier'` with `branch_id IS NULL` or `role = 'viewer'` is rejected (`42501`) by `public.invoices` RLS and `record_invoice_payment`.
2. **Multi-Site Campus Isolation (`DEF-03` / `WP-15`):**
   - `20270124000000_healthcare_multi_site_branch_isolation.sql` enforces `can_access_healthcare_branch` across branch-scoped healthcare records; orgs using multiple campuses should assign clinical staff to their authorized branch(es) in `branch_users` (`branch_id IS NULL` rows remain org-readable for legacy continuity).
3. **Outbound Reminder Links (`DEF-06b`):**
   - Closed in `WP-14`: WhatsApp/SMS appointment reminder URLs and telemedicine invite helpers omit patient name, MRN, and clinical appointment slot details.
