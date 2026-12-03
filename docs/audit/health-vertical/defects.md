# Health & Clinic Vertical — Defect & Remediation Register (`DEF-01` – `DEF-17`)

**Branch:** `arena/0bc31ffb-ledgr-react` (from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Verification Scope:** Static audit + embedded PostgreSQL 17.10 migration replay (`tests/release/database.mjs`, both default and `LEDGR_R13_LIVE_UUID_SHAPE=1`) + real headless Chromium PWA runtime (`tests/release/healthcare-pwa-phi-cache.test.ts`).  
**Live Non-Local Environments:** Zero mutations performed against production (`Ledgr`) or staging (`ledgr-staging`). Edge Functions, GoTrue email delivery, and Realtime WebSocket events remain **NOT VERIFIED** in the sandbox.

---

## 1. Completed Remediation Work Packages (Verified Live)

| Work Package | Defects Covered | Commit(s) | Migration / Code Artifacts | Live Verification Suite |
| :--- | :--- | :--- | :--- | :--- |
| **WP-01** | `DEF-06a` (schema drift), `DEF-07`, `DEF-08`, `DEF-11` | `0c515a6` → `974726d` | `scripts/database/generate-db-types.mjs`, `src/dal/types/database.generated.ts`, `healthcareService.ts`, `healthcareDashboardService.ts`, `src/lib/ai/context.ts`, `MedicalInventoryStation.tsx` | `generate-db-types.mjs --check`, `DEF-07`, `DEF-08`, `DEF-11` |
| **WP-02** | `DEF-01` | `728b7f6` → `9131c31` | `src/services/healthcareService.ts` (`finalizeAndPayVisitInvoice` UUID keys), `BillingPage.tsx`, `healthcareService.test.ts` | `DEF-01` + live PG split payment & retry (`def01LiveServiceFixCheck`) |
| **WP-16** | `DEF-15` (Live PG `23502` on `dispense_prescription_item`) | `f70cb59` → `3e54dbb` | `supabase/migrations/20270114000000_fix_dispense_stock_movement_date.sql`, `pharmacyService.ts` | `tests/release/healthcare-dispense-stock.test.ts` (3/3 both PG shapes) |
| **WP-03** | `DEF-05` (Workbox PWA PHI caching & tenant-switch purge) | `da09e75` → `56601ab` | `src/lib/swApiCachePolicy.ts`, `vite.config.ts`, `src/lib/queryPersister.ts`, `src/lib/cacheWipe.ts`, `src/store/useAppStore.ts` | `tests/release/healthcare-pwa-phi-cache.test.ts` (3/3 live Chromium) + `DEF-05` |
| **WP-17** | `DEF-16` (Sequence RPCs rejecting clinical roles + `PUBLIC`/`anon` grants) | `ba985de` → `812d73b` | `supabase/migrations/20270115000000_fix_healthcare_sequence_rpc_auth.sql` | `tests/release/healthcare-sequence-rpcs.test.ts` (3/3 both PG shapes) |
| **WP-04** | `DEF-02` (RBAC escalation in `usePermissions.ts` & RLS `accountant`/`auditor` leaks) | `e8dcc6b` → `d587140` | `supabase/migrations/20270116000000_harden_healthcare_rbac_accountant_auditor.sql`, `src/hooks/usePermissions.ts` | `tests/release/healthcare-rbac-rls.test.ts` (3/3 24-table PG matrix) + `rlsRoleParity.test.ts` (14/14) + `usePermissions.clinical.test.ts` (9/9) |
| **WP-09** | `+DEF-17` (Race 5a appointment slot overlap & Race 5c duplicate visit invoice) + partial `DEF-04b` / `DEF-06a` DB guards | `420955e` → `113d994` | `supabase/migrations/20270117000000_healthcare_appointment_and_visit_invoice_guards.sql`, `src/services/healthcareService.ts` | `tests/release/healthcare-races-appointments-invoices.test.ts` (2/2 both PG shapes) + `healthcareService.test.ts` (28/28) |
| **WP-11** | `DEF-04d` & Race 5d (Concurrent bed double-allocation + atomic ADT RPCs) | `b979a1d` → `5c7790d` | `supabase/migrations/20270118000000_fix_bed_allocation_uniqueness_and_atomic_adt_rpcs.sql`, `src/services/inpatientService.ts` | `tests/release/healthcare-inpatient-adt.test.ts` (2/2 both PG shapes) + `DEF-04d` + `inpatientService.test.ts` (12/12) |
| **WP-10** | `DEF-04c` (Draft insurer invoice, submitted-claim invoice tie-out, atomic claim settlement -> `claim.invoice_id`) | `79f0e23` → `9fce895` | `supabase/migrations/20270119000000_insurance_claim_invoice_sync.sql`, `src/services/healthcareService.ts`, `src/services/insuranceService.ts`, `src/pages/healthcare/BillingPage.tsx` | `tests/release/healthcare-insurance-claims.test.ts` (1/1 both PG shapes) + `DEF-04c` + `insuranceService.test.ts` (18/18) |

---

## 2. Full Defect Status Table (`DEF-01` – `DEF-17`)

| ID | Sev | Status | Notes / Verification Evidence |
| :--- | :-: | :--- | :--- |
| **DEF-01** | **P0** | **VERIFIED-FIXED** | `finalizeAndPayVisitInvoice` uses UUID `p_client_key` and preserves retry keys; verified in live PG 17.10 (`def01LiveServiceFixCheck`) and `DEF-01.record-invoice-payment-uuid.test.ts`. |
| **DEF-02** | **P0** | **FIXED & VERIFIED** | `usePermissions.ts` blocks `viewer`/`auditor` writes even when `clinical_role` is set; `20270116000000` removes `v_clinical_role IS NULL` clinical fallback and blocks `auditor` clinical writes (`accountant` = `0` clinical writes, `auditor` = `0` PHI reads across 24 tables in live PG). Note: static regex test `DEF-02.rbac-escalation-and-rls.test.ts` looks at `20270113000000` specifically rather than `20270116000000` / live PG (`healthcare-rbac-rls.test.ts` is the authoritative live PG probe). |
| **DEF-03** | **P0** | **OPEN** | Multi-site `branch_id` isolation across healthcare tables, queues, wards, batches, and `createInvoiceForVisit` (`DEF-03.multi-site-branch-isolation.test.ts`). |
| **DEF-04a** | **P0** | **OPEN** | `finalizeVisitInvoice` / `finalizeAndPayVisitInvoice` still catches `createInvoiceReceivableEntry` errors with `console.warn` instead of failing closed (`DEF-04a`). |
| **DEF-04b** | **P0** | **PARTIAL (DB Guard Shipped; Repo Routing Open)** | DB `uq_invoices_visit_id_active` + `createInvoiceForVisit` pre-check block duplicate primary visit invoices (`healthcare-races-appointments-invoices.test.ts`); `createInvoiceForVisit` still writes directly rather than via `repos.invoice.createWithLines` (`DEF-04b`). |
| **DEF-04c** | **P0** | **FIXED & VERIFIED** | `submitInsuranceBilling` calls `finalizeVisitInvoice`; `20270119000000` auto-links `insurance_claims.invoice_id` (`tied: true` for submitted claims) and `settle_insurance_claim` atomically posts settlement GL, marks claim settled, and updates `claim.invoice_id` (`amount_paid`, `amount_due`, `status`). |
| **DEF-04d** | **P0** | **FIXED & VERIFIED** | `20270118000000` enforces `uq_active_bed_allocation` on `(business_id, bed_id) WHERE released_at IS NULL` and ships atomic `admit_patient_to_bed`, `transfer_patient_bed`, and `discharge_patient` RPCs wired into `inpatientService.ts` with discharge rollback fallback. |
| **DEF-04e** | **P0** | **OPEN** | `receiveMedicationBatch` error-swallowing on `syncBatchReceiptToStockAndGl` (`DEF-04e`). |
| **DEF-05** | **P0** | **FIXED & VERIFIED** | Workbox `NetworkOnly` applied to PHI `/rest/v1/*` GETs; `switchBusiness` & logout wipe `ledgr-api-cache` and `ledgr-rq-cache` (`healthcare-pwa-phi-cache.test.ts` 3/3 in live Chromium). |
| **DEF-06a** | **P1** | **PARTIAL (Drift & Slot Race Fixed; Cancel/Reschedule UI Open)** | `chief_complaint` drift fixed (WP-01); GiST slot exclusion `uq_healthcare_appointments_provider_slot` prevents concurrent double-booking (WP-09); Cancel/Reschedule UI controls remain open (`DEF-06a`). |
| **DEF-06b** | **P1** | **OPEN** | Outbound WhatsApp/SMS reminder URLs still include patient name/visit details (`DEF-06b`). |
| **DEF-07** | **P1** | **CLOSED (confirmed by WP-01)** | `healthcareDashboardService.ts` aligned to `earned_commission` and `'paid'` status under typed `Database` client (`DEF-07`). |
| **DEF-08** | **P1** | **CLOSED (confirmed by WP-01)** | `src/lib/ai/context.ts` aligned to `hospital_beds`, `approved_amount`, and valid claim statuses under typed `Database` client (`DEF-08`). |
| **DEF-09** | **P1** | **OPEN** | `buildBillItems` bills prescribed quantity rather than `quantity_dispensed` (`DEF-09`). |
| **DEF-10a** | **P0** | **OPEN** | Allergy / drug-interaction confirmation override missing in `ConsultationRoomPage.tsx` (`DEF-10a`). |
| **DEF-10b** | **P1** | **OPEN** | Signed consultation lock & immutable addendum workflow (`DEF-10b`). |
| **DEF-10c** | **P0** | **OPEN** | `recordLabResult` verified-result overwrite guard (`DEF-10c`). |
| **DEF-10d** | **P1** | **OPEN** | Clinical `trg_audit_*` audit triggers (`DEF-10d`). |
| **DEF-11** | **P1** | **PENDING REALTIME VERIFICATION** | `MedicalInventoryStation.tsx` updated in WP-01 to subscribe to `['medication_batches', 'stock_movements', 'products']` (`DEF-11` passes); live Supabase Realtime WebSocket delivery remains unverified in the local sandbox. |
| **DEF-12** | **P1** | **OPEN** | `dataBackupService.ts` healthcare table export coverage (`DEF-12`). |
| **DEF-13** | **P1** | **OPEN** | Patient Edit modal (`updatePatient`) and reception check-in redirect (`DEF-13`). |
| **DEF-14** | **P2** | **OPEN (Audit Confirmed Below)** | `FORCE ROW LEVEL SECURITY` baseline on core PHI tables (`DEF-14`). |
| **DEF-15** | **P0** | **FIXED & VERIFIED** | `dispense_prescription_item` sets `stock_movements.movement_date`, locks inventory `FOR UPDATE`, and posts atomic COGS GL (`20270114000000`). |
| **DEF-16** | **P1** | **FIXED & VERIFIED** | `next_specimen_barcode`, `next_claim_number`, and `next_admission_number` enforce clinical station authority (`lab_station_write`/`billing_station_write`/`triage_write`) and revoke `PUBLIC`/`anon` (`20270115000000`). |
| **DEF-17** | **P0** | **FIXED & VERIFIED** | Concurrent appointment double-booking (Race 5a) and concurrent duplicate primary visit invoicing (Race 5c) blocked by DB constraints (`20270117000000`). |

---

## 3. Zero-Policy Non-Healthcare Tables (`relrowsecurity` Check)

Live query against embedded PostgreSQL 17.10 (`pg_class` + `pg_policies` after all migrations through `20270119000000`) confirms **10 non-healthcare tables** have zero RLS policies, all with RLS enabled (`relrowsecurity = true`, default-deny for non-owners/non-`SECURITY DEFINER` callers):

| Table (`public.*`) | `relrowsecurity` | `relforcerowsecurity` | `policy_count` |
| :--- | :---: | :---: | :---: |
| `ai_insights_usage` | `true` | `false` | `0` |
| `api_usage` | `true` | `false` | `0` |
| `business_terms_acceptances` | `true` | `false` | `0` |
| `phone_accounts` | `true` | `false` | `0` |
| `pos_approvals` | `true` | `false` | `0` |
| `pos_corrections` | `true` | `false` | `0` |
| `pos_held_orders` | `true` | `false` | `0` |
| `profiles` | `true` | `false` | `0` |
| `subscription_reminders_sent` | `true` | `false` | `0` |
| `support_agent_usage` | `true` | `false` | `0` |
