# Health & Clinic Vertical — Product, Clinical Governance & Architecture Decisions Needed

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Locked SSOT v1.1)

> **Redaction note (2026-12-17):** the Vercel team slug recorded in this document is redacted as `<VERCEL_TEAM_SLUG>`. No substitute hostname is implied — the two candidate origins in the question below are unchanged apart from the redaction, and the redacted value remains in public Git history. Read the live `site_url` from `get_auth_config` before answering.

---

## 1. Six Core Product, Governance & Operational Decisions Required

### Decision 1 — Refunds, Credit Notes & Physical Stock Returns Policy
- **Context:** `invoice_status` supports `'void'` and `'credit_note'`, and `20270114000000` (`WP-16`) locks `dispense_prescription_item` COGS posting, **but** no clinic workflow handles returned/unopened medications, reversed lab tests, or patient credit-note refunds after `paid`.
- **Decision Needed:** When a paid visit invoice is voided or credited, should returned unopened medication restore `medication_batches.quantity_on_hand` via an explicit return-to-stock RPC (requiring pharmacist sign-off), or write off opened/expired stock to a pharmacy shrinkage GL account?

### Decision 2 — `patients` ↔ `contacts` ERP Linkage & PHI on Invoice Notes
- **Context:** `createInvoiceForVisit` creates ERP `invoices` tied to `patient_visits.invoice_id` without a mandatory normalized `contacts` customer record per patient, and clinic billing notes/descriptions risk leaking diagnoses or procedure details onto standard ERP AR ledgers visible to non-clinical accounting staff (`accountant` is blocked from 24 clinical PHI tables under `20270116000000`, `WP-04`).
- **Decision Needed:** Should clinic billing auto-link a pseudonymous/minimal `contacts` billing record (MRN + payer name only) and enforce zero diagnosis/clinical-note text on `invoices.notes` / `invoice_lines.description` so finance/AR teams stay strictly separated from clinical PHI?

### Decision 3 — Clinic Tax Treatment (`DEF-19`: `MEDICAL_TAX_RATE = 0` vs Taxable OTC Drugs / Devices)
- **Context:** `src/services/healthcareService.ts:45,1583,1833` hardcodes `MEDICAL_TAX_RATE = 0` (`tax_code: 'vat_exempt'`) across every clinic consultation, lab, procedure, and medication line (`DEF-19`, split out from `DEF-09`).
- **Decision Needed:** Under Malawi VAT rules (MRA) / target jurisdiction policy, should professional clinical services remain `vat_exempt` while pharmacy OTC drugs, cosmetics, and medical devices honor `products.sales_tax_code` / `vat_rate`, or are all licensed clinic charges tax-exempt (`WP-19a`)?

### Decision 4 — DEC-03 Provenance & `billing_clerk` Provisioning Constraints
- **Provenance & Live Evidence:** Decision **DEC-03** in `public.invoices` RLS (`can_write_sales_invoice_data`) and `record_invoice_payment` (`can_write_sales_data` + `can_access_branch`) evaluates `business_users.role` and requires a non-null `business_users.branch_id` when `role = 'cashier'`. Live Gate v2 (`Race 5c` & `healthcare-rbac-rls.test.ts`) confirmed that a `billing_clerk` paired with `role = 'cashier'` and `branch_id IS NULL` fails `42501`, and `role = 'viewer'` fails `42501` on `invoices`.
- **Decision Needed:** Should clinic onboarding automatically bind `billing_clerk` users to the clinic's default `branch_id` under `role = 'cashier'` (or introduce a dedicated branch-scoped billing rule), or require explicit branch selection on every clinical staff invite?

### Decision 5 — Auditor & Clinical Audit-Log Access Model (`DEF-02a`, `DEF-10d`)
- **Context:** `WP-04` (`20270116000000`) strictly blocks `auditor` and `viewer` from reading or writing all `24` clinical PHI tables (`0` leaks verified in `healthcare-rbac-rls.test.ts`). Meanwhile `AuditLogPage` exposes the hash-chained `audit_log`, **but** zero `trg_audit_*` clinical triggers currently populate `audit_log` for healthcare tables (`DEF-10d`, scheduled `WP-08a`).
- **Decision Needed:** When `WP-08a` attaches `trg_audit_*` triggers, should `auditor` remain blocked from clinical table rows while seeing **PHI-redacted metadata** in `audit_log` (actor, timestamp, table, record UUID, action), or should clinical audit inspection require a combined `medical_director` / designated compliance role?

### Decision 6 — Appointment Overbooking & Walk-In Policy (`WP-09` / `DEF-17`)
- **Context:** `20270117000000` (`uq_healthcare_appointments_provider_slot`) hard-blocks overlapping `healthcare_appointments` for the same provider via a PostgreSQL GiST exclusion constraint (`23P01`, verified in `healthcare-races-appointments-invoices.test.ts`).
- **Decision Needed:** Should double-booking remain unconditionally blocked at the database layer while walk-ins/emergencies route through `patient_visits` triage queue, or do clinics require a controlled overbooking flag / `medical_director` override?

---

## 2. Additional Open Engineering, Production-Org & Ops Confirmations

| Topic | Defect / WP | Specific Confirmation Needed |
| :--- | :---: | :--- |
| **Production `Demo company Ltd` & `Demo Health` disposition** | Step 0a / `DEF-03` | Confirm keeping `Demo Health` (`6` demo visits through `2026-11-29`, two `2026-12-02` stakeholder invites) strictly internal-only (or pausing its `HEALTHCARE` flag) until the gated release train clears, and confirm `WP-18` interim guard semantics around `Demo company Ltd`'s `6` multi-model branches. |
| **`patient_visits` vitals/stage column tampering (`DEF-02b`)** | `DEF-02b` / `WP-08a` (**P0**) | Confirm fixing via `BEFORE UPDATE` trigger enforcing `triage_write` on vitals/triage/clinical stage columns in `WP-08a` (vs formal signed risk acceptance with compensating controls). |
| **Consultation-fee gating & dispensed billing** | `DEF-09` / `WP-12` (P1) | Confirm when consultation fees are gated off (e.g., `consultationFee <= 0`, pharmacy-only/lab-only walk-ins) alongside billing `quantity_dispensed`. |
| **Patient check-in & edit UX** | `DEF-13` / `WP-14` (P1) | Confirm reception "Check In" landing destination (`/healthcare/triage` or `/healthcare` workspace queue instead of `/healthcare/consultation`) and required editable fields in Patient Edit modal. |
| **Appointment cancel / reschedule & reminder privacy** | `DEF-06a`, `DEF-06b` / `WP-14` (P1) | Confirm cancellation reason codes and whether SMS/WhatsApp reminders must suppress patient name/visit details (`DEF-06b`) or move server-side. |
| **Allergy/interaction override & lab immutability** | `DEF-10a`, `DEF-10c` / `WP-07` (**P0**) | Confirm minimum role allowed to override severe allergy/interaction warnings (`doctor`/`medical_director` + mandatory reason) and verified lab addendum flow. |
| **Backup portability, DSR & restore SLA** | `DEF-12` / `WP-14` (**P0**) | Supply production Supabase plan tier, PITR/backup retention window, RPO/RTO targets, patient DSR export scope, and schedule the first documented restore drill. |
| **Staging & Prod SMTP, `site_url` & Realtime** | `ENV-SMTP-01`, `DEF-18b` / `WP-19b` (P1) | Configure custom SMTP & verify live invite/OTP/reset emails on **both staging and prod**, fix staging `site_url` (`ledgr-react-prod.vercel.app`), confirm prod canonical origin (`ledgr-react-<VERCEL_TEAM_SLUG>.vercel.app/` vs `ledgr-react.vercel.app`), and restore staging `realtime` health. |
