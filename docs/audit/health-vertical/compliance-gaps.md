# Health & Clinic Vertical — Compliance & Privacy Gap Analysis

**Target Baseline Jurisdiction:** Malawi (inferred from default `MWK` currency, `en-MW` date formatting, `airtel_money`/`tnm_mpamba` payment methods, MRA `vat_exempt` tax tag, and Malawi Data Protection Act 2024 principles; **no formal legal/jurisdiction policy document was supplied**).  
**Important Disclaimer:** Automated tests and static code audits **do not establish legal or regulatory compliance**. Every item below describes technical/architectural gaps observed in repository artifacts relative to healthcare privacy, tax, and clinical recordkeeping controls.

---

## 1. Privacy, PHI Storage & Browser Cache Gaps

| Area | Observed State | Gap / Risk | Defect / Ref |
| :--- | :--- | :--- | :--- |
| **Workbox Service Worker Cache** | `swApiCachePolicy.ts` excludes financial tables (`invoices`, `payments`, `journal_entries`) but returns `false` for `patients`, `clinical_consultations`, `lab_order_items`, `prescriptions`. | Clinical PHI GET responses are cached in browser `ledgr-api-cache` (`NetworkFirst`, 24h TTL), surviving network disconnects on shared clinic terminals. | `DEF-05` (**P0**) |
| **IndexedDB Offline Store** | `src/lib/offline/indexedDbStore.ts` stores `entities` keyed by `[business_id, table_name, id]` in plaintext browser IndexedDB. | Readable by same-origin code/device users; no PHI-specific exclusion or client encryption at rest. | `SECURITY_AND_ISO_AUDIT_2026.md:540` |
| **Outbound Reminder Deep Links** | `HealthcareWorkspacePage.tsx` and `telemedicineService.ts` compose `wa.me` / `sms:` URLs containing patient first name and appointment/telemedicine details. | Exposes patient name & clinical visit context in browser history, OS URL handlers, and unencrypted SMS. | `DEF-06b` (**P1**) |
| **Client/Server Error Logging** | `main.tsx` disables Sentry `sendDefaultPii` and strips `event.extra`, **but** `logger.ts` / `ErrorBoundary.tsx` / `healthcareService.ts` emit raw `Error.message` and SQL failures to console/Sentry. | SQL constraint/query errors or URLs containing patient identifiers/UUIDs are not scrubbed everywhere. | `SECURITY_AND_ISO_AUDIT_2026.md:574` |
| **Encryption at Rest** | No `pgcrypto` or application column-level encryption on `patients`, `clinical_consultations`, or `lab_order_items`. | Relies exclusively on Supabase/Postgres managed disk encryption (not verifiable from repo). | `SECURITY_AND_ISO_AUDIT_2026.md:540,606` |

---

## 2. Access Control, Clinical Confidentiality & Auditability

| Control | Observed State | Gap / Risk | Defect / Ref |
| :--- | :--- | :--- | :--- |
| **Least-Privilege Clinical RBAC** | `usePermissions.ts:484-499` elevates any `clinical_role` holder (except `owner`/`admin`) to `canWrite: true`; SQL `clinical_role IS NULL` grants clinical read/write to `accountant`/back-office roles; `patient_visits_write` uses `patients_write` instead of `triage_write`. | `viewer`/`auditor` can write in UI; `accountant` can read clinical notes in DB; `reception`/`billing_clerk` can alter triage vitals/stages. | `DEF-02` (**P0**) |
| **Clinical Record Immutability** | `saveConsultation` overwrites `clinical_consultations` in place; `recordLabResult` can overwrite verified `lab_order_items` (`verified_at IS NOT NULL`). | Violates medico-legal integrity of signed clinical encounters and verified lab reports. | `DEF-10b` (**P1**), `DEF-10c` (**P0**) |
| **Clinical Audit Trail** | `AuditLogPage.tsx` verifies hash-chained `audit_log`, **but** zero `trg_audit_*` triggers exist on any healthcare table. | Patient record edits, consultation changes, lab edits, dispenses, and claim edits leave zero `audit_log` trail. | `DEF-10d` (**P1**) |
| **DB Hardening Baseline** | `docs/production-readiness-audit.md` records `0` `FORCE ROW LEVEL SECURITY` tables, `14` no-policy public tables, and pending live `TRUNCATE` ACL check. | Defense-in-depth gaps on table owners / future policy changes. | `DEF-14` (**P2**) |

---

## 3. Consent, Data-Subject Rights & Tax Governance

- **Consent & Data-Subject Rights (DSR):** `export-my-data` and `request-account-deletion` Edge Functions serve ERP auth users (`auth.users`), **not** clinic `patients`. `patients` has no consent capture/timestamp/scope columns, no patient PHI export package, and no statutory retention/anonymisation workflow (medical record retention vs right to erasure must be defined by jurisdiction).
- **Tax Treatment (`vat_exempt`):** `healthcareService.ts:48,1829-1830` hardcodes `MEDICAL_TAX_RATE = 0` and `tax_code: 'vat_exempt'` on all visit invoice lines — including drugs, medical supplies, and devices — bypassing `products.tax_rate`. Product/Finance must confirm whether non-exempt clinic retail items (e.g. OTC products/devices) require taxable lines under MRA/local VAT rules.
