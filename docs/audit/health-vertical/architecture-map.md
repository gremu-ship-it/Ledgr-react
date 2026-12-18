# Health & Clinic Vertical — Architecture & Boundary Map

> **WP-20 update:** PR #467 removes the legacy non-atomic ADT fallback from the proposed code. References below to the shim or WP-20 as pending are historical as of this document’s stated snapshot. Merge, deployment, target RPC/grant verification and operational hypercare are not certified by this note.

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Locked SSOT v1.1)

---

## 1. Vertical vs Shared ERP Core Ownership

```
┌────────────────────────────────────────────────────────────────────────────┐
│                        LEDGR FOUR-LAYER CAPABILITY GATE                    │
│ EFFECTIVE = SUBSCRIPTION(enterprise) ∧ PARTNER ∧ ORGANISATION(HEALTHCARE)  │
│            ∧ ROLE(business_users.role × business_users.clinical_role)      │
└───────────────────────────────┬──────────────────────────┬─────────────────┘
                                │                          │
          ┌─────────────────────▼──────────┐    ┌──────────▼────────────────────┐
          │   HEALTHCARE VERTICAL DOMAIN   │    │       SHARED ERP CORE         │
          │ (/healthcare/* routes)         │    │ (Used across Retail/Con/Mfg)  │
          ├────────────────────────────────┤    ├───────────────────────────────┤
          │ • patients / patient_visits    │    │ • businesses / branches       │
          │ • healthcare_appointments      │    │ • departments (cost centres)  │
          │ • clinical_consultations       │    │ • contacts (customers/payers) │
          │ • prescriptions / _items       │    │ • products (catalogue/drugs)  │
          │ • lab_orders / _specimens      │    │ • inventory_locations         │
          │ • radiology_orders / _items    │    │ • stock_movements             │
          │ • clinical_procedure_orders    │    │ • invoices / invoice_lines    │
          │ • hospital_wards / _beds       │    │ • payments (record_invoice_   │
          │ • patient_admissions           │    │   payment RPC)                │
          │ • bed_allocations / care_logs  │    │ • journal_entries / _lines    │
          │ • medication_batches           │    │   (post_financial_journal RPC)│
          │ • dispensation_records         │    │ • audit_log (hash-chained)    │
          │ • insurance_providers / _claims│    │ • swApiCachePolicy / IndexedDB│
          │ • doctor_fee_contracts/_earns  │    │ • dataBackupService           │
          └───────────────┬────────────────┘    └──────────▲────────────────────┘
                          │                                │
                          └──────── Handoff Bridges ───────┘
                            1. Pharmacy Dispense RPC ──► FIXED (WP-16 / 20270114000000)
                               Batch Receipt Sync ─────► BROKEN (DEF-04e / WP-06)
                            2. Visit Payment UUID ─────► FIXED (WP-02 / DEF-01)
                               AR GL / Atomic RPC ────► OPEN (DEF-04a + DEF-04a-RPC / DEF-04b WP-05; Race 5c WP-09)
                            3. HMO Settlement & Claims ► FIXED (WP-10 / 20270119000000; MON-01 WP-13)
                            4. Inpatient ADT RPCs ─────► FIXED (WP-11 / 20270118000000; abort/retry only; shim → WP-20)
                            5. Dashboards & AI Context ► FIXED (WP-01 / DEF-07 & DEF-08)
                            6. Realtime Stock Alerts ──► BLOCKED STAGING (DEF-18a WP-19a / 18b WP-19b;
                                                         prod already publishes all 3 tables)
                            7. Campus vs Cost Centre ──► departments ONLY; branches MISSING (DEF-03 WP-15/18)
```

---

## 2. Capability, Role & DEC-03 Branch Boundaries

- **Capability Profile (`src/lib/capabilities/profile.ts:97`):**
  - `HEALTHCARE`: `['sales', 'services', 'pos']` -> `construction: false`, `manufacturing: false`, `inventory: false`.
  - Pure clinics never expose `/construction/*`, `/manufacturing/*`, or retail `/warehouse` / `/transfers`; clinic inventory is served via `/healthcare/inventory`.
- **Clinical RBAC (`src/hooks/usePermissions.ts:471-505` + `20270116000000` + `20270112000000`):**
  - `owner`, `admin`, and `medical_director` access all 15 `/healthcare/*` stations.
  - `viewer` and `auditor` stay read-only (`canWrite: false`) and have `0` PHI reads / `0` clinical writes in Postgres; non-clinical `accountant` has `0` clinical writes / `0` PHI reads (`DEF-02a` fixed `WP-04`).
  - **Residual Column Boundary (`DEF-02b` — P0, OPEN `WP-08a`):** `patient_visits_write` (`20270112000000:644`) checks `patients_write`, exposing vital-sign/triage columns and `stage` transitions to `reception`/`billing_clerk` until `WP-08a`'s `BEFORE UPDATE` trigger enforces `triage_write`.
- **DEC-03 `billing_clerk` Boundary:**
  - `public.invoices` RLS (`can_write_sales_invoice_data`) and `record_invoice_payment` (`can_write_sales_data` + `can_access_branch`) evaluate `business_users.role`, not `clinical_role`. A `billing_clerk` paired with `role = 'cashier'` and `branch_id IS NULL` is rejected (`42501`), and `role = 'viewer'` is rejected on `invoices`. Provisioned clinic billing clerks require a branch-bound `cashier` (or `accountant`/`admin`) base role.

---

## 3. Data & Money Flows (Current Status)

1. **Clinical Encounter -> Invoice -> Payment -> GL:**
   - `getPatientVisitBill` (`healthcareService.ts:1470`) bills strictly `quantity_dispensed > 0` and gates consultation fees (`DEF-09`, fixed in `WP-12`), while `MEDICAL_TAX_RATE = 0` (`45`) remains hardcoded pending jurisdiction review (`DEF-19`, `WP-19a`).
   - `createInvoiceForVisit` (`healthcareService.ts:1724-1840`) pre-checks `bill.invoiceId` and Postgres enforces `uq_invoices_visit_id_active` (`20270117000000`), **but** still writes directly (`DEF-04b` repo routing `WP-05`) with `branch_id = null` (`DEF-03`).
   - `finalizeVisitInvoice` (`1918-1961`) still swallows AR GL errors (`DEF-04a` + `DEF-04a-RPC`, `WP-05`), while `finalizeAndPayVisitInvoice` (`1963-2002`) passes valid UUID `p_client_key` values (`DEF-01` fixed).
2. **Pharmacy Receipt & Dispense -> Inventory Subledger & GL:**
   - `dispense_prescription_item` (`20270114000000`) sets `movement_date`, locks `inventory_balances` `FOR UPDATE`, enforces FEFO & expiry, and posts balanced COGS GL (`DEF-15` fixed).
   - `createMedicationBatch` (`pharmacyService.ts:261`) still swallows `syncBatchReceiptToStockAndGl` errors (`DEF-04e`, `WP-06`).
   - `MedicalInventoryStation.tsx:95-97` subscribes to `['medication_batches', 'stock_movements', 'products']`; production `supabase_realtime` already publishes all 3 tables, whereas repo migrations & `ledgr-staging` have `0` rows (`DEF-18a`, `WP-19a`) and staging `realtime` is `UNHEALTHY` (`DEF-18b`, `WP-19b`).
3. **Inpatient ADT & HMO Claims:**
   - `admit_patient_to_bed`, `transfer_patient_bed`, `discharge_patient` (`20270118000000`) and `settle_insurance_claim` + `trg_insurance_claims_link_invoice` (`20270119000000`) execute atomically in PostgreSQL (`DEF-04d`, `DEF-04c` fixed). **Rollback fallback rule (`DEF-04d`):** failures must **abort / retry the atomic RPC only — never silently fall back to the legacy non-atomic client write path** (`inpatientService.ts:670-975` temporary `isRpcMissingError` shim scheduled for removal in post-promotion cleanup **`WP-20`**). Float rounding in `applyCopayCap` / `calculateDoctorCommission` is scheduled in `WP-13` (`MON-01`).
