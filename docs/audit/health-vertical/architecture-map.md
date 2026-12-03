# Health & Clinic Vertical — Architecture & Boundary Map

**Branch / Commit:** `arena/0bc31ffb-ledgr-react` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`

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
                            1. Pharmacy Dispense RPC ──► stock_movements + COGS GL
                            2. Visit / Split Billing ──► invoices + AR/Settlement GL (BROKEN: DEF-01/04a/04b/04c)
                            3. HMO Settlement ─────────► post_financial_journal (NO invoice sync: DEF-04c)
                            4. Doctor Accrual/Payout ──► post_financial_journal (Dashboard broken: DEF-07)
                            5. Campus vs Cost Centre ──► departments ONLY; branches MISSING (DEF-03)
```

---

## 2. Capability & Navigation Isolation Rules

- **Capability Profile (`src/lib/capabilities/profile.ts`):**
  - `HEALTHCARE`: `['sales', 'services', 'pos']` -> **`construction: false`**, **`manufacturing: false`**, **`inventory: false`**.
  - **Consequence:** A pure clinic org never sees `/construction/*`, `/manufacturing/*`, or retail `/warehouse` / `/transfers`. Clinic inventory is served exclusively through `/healthcare/inventory` (`requiredOperatingModels: ['HEALTHCARE']`).
- **Clinical Role Routing (`src/lib/healthcare/roles.ts` + `src/hooks/usePermissions.ts`):**
  - `owner`, `admin`, and `medical_director` access all 15 `/healthcare/*` stations.
  - Sub-roles (`reception`, `nurse`, `clinician`, `lab_tech`, `radiologist`, `pharmacist`, `billing_clerk`) are restricted to their station allowlists via `isHealthcarePathAllowedForRole`.
  - **Defect (`DEF-02`):** `usePermissions.ts:484-499` overrides `canWrite = true` for any non-owner/admin holding a `clinical_role`, breaking read-only base roles (`viewer`, `auditor`).

---

## 3. Data & Money Flows (Where Boundaries Break)

1. **Clinical Encounter -> Invoice -> Payment -> GL:**
   - `getPatientVisitBill` aggregates consultation fee, lab, radiology, procedures, prescriptions (**bug: uses `rx.quantity`, not `quantity_dispensed` — `DEF-09`**), and inpatient stays.
   - `createInvoiceForVisit` directly inserts `invoices` + `invoice_lines` (bypasses `InvoiceRepository.createWithLines`, omits `visit.invoice_id` guard, omits `branch_id`, hardcodes `vat_exempt` — **`DEF-03`, `DEF-04b`**).
   - `finalizeAndPayVisitInvoice` updates `invoices.status = 'sent'`, swallows AR GL posting errors (`DEF-04a`), and calls `record_invoice_payment` with non-UUID string `hc-pay:...` (**crash `22P02` — `DEF-01`**).
2. **Pharmacy Receipt & Dispense -> Inventory Subledger & GL:**
   - `dispense_prescription_item` RPC (`20270112000000`) atomically locks `prescription_items` + `medication_batches`, enforces FEFO & expiry, inserts `dispensation_records`, inserts `stock_movements`, and writes COGS journal via `postPharmacyDispenseCogs`.
   - `receiveMedicationBatch` runs `syncBatchReceiptToStockAndGl` asynchronously and swallows failures (`DEF-04e`).
3. **Branches vs Departments (`20270111000000`):**
   - `20270111000000` models clinical cost centres (`departments.centre_type` + `hospital_wards.department_id` + `invoice_lines.department_id`) while explicitly reserving `branches` for physical campuses.
   - However, **zero** healthcare tables carry `branch_id` (`DEF-03`), isolating neither operations nor branch revenue across multi-site clinics.
