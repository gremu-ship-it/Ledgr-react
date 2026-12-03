# Health & Clinic Vertical — Architecture & Boundary Map

**As-Of Branch / Date:** `arena/0bc31ffb-ledgr-react` @ `2026-12-02` UTC (Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`)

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
                               Batch Receipt Sync ─────► BROKEN (DEF-04e swallowed error)
                            2. Visit Payment UUID ─────► FIXED (WP-02 / DEF-01)
                               AR GL / Invoice Repo ───► PARTIAL (DEF-04a/04b open; Race 5c fixed WP-09)
                            3. HMO Settlement & Claims ► FIXED (WP-10 / 20270119000000; MON-01 WP-13)
                            4. Inpatient ADT RPCs ─────► FIXED (WP-11 / 20270118000000)
                            5. Dashboards & AI Context ► FIXED (WP-01 / DEF-07 & DEF-08)
                            6. Realtime Stock Alerts ──► BLOCKED ON CLOUD (DEF-18: 0 pub tables)
                            7. Campus vs Cost Centre ──► departments ONLY; branches MISSING (DEF-03)
```

---

## 2. Capability, Role & DEC-03 Branch Boundaries

- **Capability Profile (`src/lib/capabilities/profile.ts:97`):**
  - `HEALTHCARE`: `['sales', 'services', 'pos']` -> `construction: false`, `manufacturing: false`, `inventory: false`.
  - Pure clinics never expose `/construction/*`, `/manufacturing/*`, or retail `/warehouse` / `/transfers`; clinic inventory is served via `/healthcare/inventory`.
- **Clinical RBAC (`src/hooks/usePermissions.ts:471-505` + `20270116000000`):**
  - `owner`, `admin`, and `medical_director` access all 15 `/healthcare/*` stations.
  - `viewer` and `auditor` base roles stay strictly read-only (`canWrite: false`) and have `0` PHI reads / `0` clinical writes in Postgres (`DEF-02` fixed WP-04).
  - Non-clinical `accountant` (`clinical_role IS NULL`) has `0` clinical writes and `0` PHI reads.
- **DEC-03 `billing_clerk` Boundary:**
  - `public.invoices` RLS (`can_write_sales_invoice_data`) and `record_invoice_payment` (`can_write_sales_data` + `can_access_branch`) evaluate `business_users.role`, not `clinical_role`. A `billing_clerk` paired with `role = 'cashier'` and `branch_id IS NULL` is rejected (`42501`), and `role = 'viewer'` is rejected on `invoices`. Provisioned clinic billing clerks require a branch-bound `cashier` (or `accountant`/`admin`) base role.

---

## 3. Data & Money Flows (Current Status)

1. **Clinical Encounter -> Invoice -> Payment -> GL:**
   - `getPatientVisitBill` (`healthcareService.ts:1466`) still uses prescribed `rx.quantity` (`DEF-09`) and `MEDICAL_TAX_RATE = 0` (`45`).
   - `createInvoiceForVisit` (`healthcareService.ts:1724-1840`) pre-checks `bill.invoiceId` and Postgres enforces `uq_invoices_visit_id_active` (`20270117000000`), **but** still writes directly (`DEF-04b` repo routing open) with `branch_id = null` (`DEF-03`).
   - `finalizeVisitInvoice` (`1918-1961`) still swallows AR GL errors (`DEF-04a`), while `finalizeAndPayVisitInvoice` (`1963-2002`) passes valid UUID `p_client_key` values (`DEF-01` fixed).
2. **Pharmacy Receipt & Dispense -> Inventory Subledger & GL:**
   - `dispense_prescription_item` (`20270114000000`) sets `movement_date`, locks `inventory_balances` `FOR UPDATE`, enforces FEFO & expiry, and posts balanced COGS GL (`DEF-15` fixed).
   - `createMedicationBatch` (`pharmacyService.ts:261`) still swallows `syncBatchReceiptToStockAndGl` errors (`DEF-04e`).
   - `MedicalInventoryStation.tsx:95-97` subscribes to `['medication_batches', 'stock_movements', 'products']`, **but** `supabase_realtime` publication has `0` tables (`DEF-18`).
3. **Inpatient ADT & HMO Claims:**
   - `admit_patient_to_bed`, `transfer_patient_bed`, `discharge_patient` (`20270118000000`) and `settle_insurance_claim` + `trg_insurance_claims_link_invoice` (`20270119000000`) execute atomically in PostgreSQL (`DEF-04d`, `DEF-04c` fixed). Float rounding in `applyCopayCap` / `calculateDoctorCommission` is scheduled for minor-unit / largest-remainder hardening (`MON-01`, **WP-13**).
