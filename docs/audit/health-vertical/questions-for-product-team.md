# Questions & Decisions Required from Product & Architecture Team

**Branch / Commit:** `arena/0bc31ffb-ledgr-react` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`

---

## 1. Core Blocked Product Decisions (Carried & Formalised)

1. **Refunds, Credit Notes & Physical Stock Returns Policy:**
   - *Current state:* `BillingPage.tsx` has no visit credit-note/refund UI, and `healthcareInventoryService.ts` has generic `adjustment_in` with no patient-return link (`visit_id` / `prescription_id`).
   - *Decision needed:* When a patient returns unopened medication or receives a billing refund, should cash refunds and physical stock returns be decoupled (credit note reverses AR/Revenue; physical return separately increments stock + reverses COGS only if restockable, or posts to quarantine/write-off if opened/expired)?
2. **`patients` ↔ `contacts` ERP Linkage & Privacy Boundary:**
   - *Current state:* `createInvoiceForVisit` requires a `contactId` on `invoices`, leaving clinics to manually create/pick `contacts` and exposing visit/MRN descriptions (`Patient visit <id> · MRN <mrn>`) in invoice `notes` visible to general ERP finance users.
   - *Decision needed:* Which patient fields (if any) sync to `contacts`, and should invoice `notes`/statements redact clinical/MRN strings for non-clinical accounting users?
3. **Clinic Tax Treatment (`vat_exempt` vs Taxable Retail Drugs / Devices):**
   - *Current state:* `healthcareService.ts:48,1829-1830` hardcodes `MEDICAL_TAX_RATE = 0` and `tax_code: 'vat_exempt'` on all clinic lines (consultations, lab, radiology, procedures, drugs, and medical supplies/devices), ignoring `products.tax_rate`.
   - *Decision needed:* Should services/prescription medicines remain unconditionally `vat_exempt` while OTC items/devices/cosmetics honor `products.tax_rate` per line?

---

## 2. Newly Uncovered Product & Operational Decisions

4. **Multi-Site (`branch_id`) Clinic Operating Model:**
   - *Decision needed:* In a multi-branch clinic (`Site 1` & `Site 2`), should patients (`patients` registry) remain shared org-wide while visits, appointments, wards/beds, medication batches, and revenue (`invoices.branch_id`) are strictly branch-scoped? How should inter-branch drug transfers work if `HEALTHCARE` sets `inventory: false` (hiding `/transfers`)?
5. **Inpatient Deposits & Advances:**
   - *Decision needed:* Are inpatient admission deposits/retainers required before bed allocation, and how should unapplied patient deposits appear on `BillingPage.tsx` and balance-sheet liabilities?
6. **Duplicate Patient Detection & Merge Governance:**
   - *Decision needed:* Which identifiers (`phone`, `national_id`, `first_name + last_name + date_of_birth`) trigger duplicate warnings at registration, and which role (`reception` vs `medical_director` / `admin`) may merge duplicate MRNs?
7. **Clinical Note & Lab Result Amendment Policy:**
   - *Decision needed:* Once a clinician signs a consultation (`clinical_consultations`) or a lab technician verifies a report (`lab_order_items.verified_at`), should edits be blocked in favour of timestamped append-only addenda / formal lab-reopen events?
8. **Patient Consent, Attachments & Data-Subject Rights (DSR):**
   - *Decision needed:* What consent records (treatment, telemedicine, SMS/WhatsApp reminders, HMO claim sharing) and clinical file attachments (external PDFs/DICOM reports) are required in v1, and what statutory retention period overrides deletion requests?
9. **Offline Clinic Scope vs Zero-PHI Browser Cache:**
   - *Decision needed:* Given `DEF-05` (Workbox caching PHI) and `indexedDbStore.ts` plaintext storage, should online-only clinics strictly forbid browser PHI persistence (`NetworkOnly` + no IndexedDB PHI), or is an explicitly encrypted offline clinical cache required for rural clinics?
10. **Reception Check-In Landing Destination:**
    - *Decision needed:* When `reception` clicks "Check In" on `PatientsPage.tsx`, should the UI navigate to `/healthcare/triage` (wait-list handoff) or remain on `/healthcare` / `/healthcare/patients` with a queue token toast instead of routing to `/healthcare/consultation` (which denies `reception`)?
