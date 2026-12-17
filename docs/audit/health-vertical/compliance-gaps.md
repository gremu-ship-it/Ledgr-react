# Health & Clinic Vertical — Compliance & Privacy Gap Analysis

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; reconciled with Locked SSOT v1.1 @ `docs/audit/health-vertical/defects.md`)  
**Target Baseline Jurisdiction:** **Malawi** (inferred from default `MWK` currency, `en-MW` date formatting, `airtel_money`/`tnm_mpamba` payment methods, MRA `vat_exempt` tax tag, and Malawi Data Protection Act 2024 principles; **no formal legal/jurisdiction policy specification was supplied**).  
**Important Disclaimer:** Automated tests and static/live DB audits **do not establish legal or regulatory compliance**. Every entry below records observed technical and operational controls relative to healthcare privacy, tax, and clinical recordkeeping requirements.

> **Redaction note (2026-12-17):** the Vercel team slug recorded in this document is redacted as `<VERCEL_TEAM_SLUG>`. No substitute hostname is implied — the pre-flight observations below are unchanged, and the redacted value remains in public Git history.

---

## 1. Privacy, PHI Storage & Browser Cache Posture

| Area | Current State (`2026-12-03`) | Gap / Risk | Defect / Status |
| :--- | :--- | :--- | :--- |
| **Workbox Service Worker Cache** | `src/lib/swApiCachePolicy.ts:27-79` & `vite.config.ts:126-165` enforce `NetworkOnly` on all `PHI_REST_RESOURCE_PREFIXES` and `/rest/v1/` catch-all; `cacheWipe.ts` purges `ledgr-api-cache` & `ledgr-rq-cache` on `switchBusiness` & `logout`. | Verified `0` PHI hits & `0` cross-tenant hits in headless Chromium (`healthcare-pwa-phi-cache.test.ts` `3/3`). | `DEF-05` (**VERIFIED-LIVE `WP-03`**) |
| **IndexedDB Offline Store** | `src/lib/offline/indexedDbStore.ts` stores offline entities in plaintext browser IndexedDB (while `ledgr-rq-cache` is purged on `switchBusiness`/`logout`). | Readable by same-origin device users if offline clinical queueing is enabled; no client-side encryption at rest. | `SECURITY_AND_ISO_AUDIT_2026.md:540` |
| **Outbound Reminder Deep Links** | `HealthcareWorkspacePage.tsx` and `telemedicineService.ts` compose PHI-free `wa.me` / `sms:` reminder & telemedicine invite links (omitting patient name, MRN, and clinical appointment slot details). | Closed locally (`WP-14`). | `DEF-06b` (**FIXED `WP-14`**) |
| **Client / Edge Function Error Logging** | `src/main.tsx` sets Sentry `sendDefaultPii: false`, **but** `logger.ts`, `ErrorBoundary.tsx`, and `healthcareService.ts:1879,1951` emit raw `Error.message` / SQL failures; live Edge Function logs could not be inspected (`NOT VERIFIED`). | SQL constraint errors or Edge Function error payloads containing identifiers/MRNs are not proven scrubbed. | `SECURITY_AND_ISO_AUDIT_2026.md:574` / Prompt D |
| **Backup Portability & Restore Proof** | `dataBackupService.ts` & `verify-backup.sh` include all 24 FORCE-RLS healthcare tables + `buildPatientDsrPackage`/`exportPatientDsrJson`; `tests/release/healthcare-backup-restore-drill.test.ts` proves 100% export/restore parity in PG 17.10 (both shapes). | Cloud Supabase Management API plan/PITR retention metadata still checked in Step 0b. | `DEF-12` (**VERIFIED-LIVE `WP-14`**) |

---

## 2. Access Control, Clinical Confidentiality & Auditability

| Control | Current State (`2026-12-03`) | Gap / Risk | Defect / Status |
| :--- | :--- | :--- | :--- |
| **Least-Privilege Clinical RBAC** | `usePermissions.ts:471-505` keeps `canWrite: false` for `viewer`/`auditor`; `20270116000000` blocks `accountant` clinical writes/reads and `auditor`/`viewer` PHI reads across 24 tables (`healthcare-rbac-rls.test.ts` `3/3`); `20270120000000` (`WP-08a`) attaches `trg_enforce_patient_visits_triage_write` enforcing `triage_write` on vitals/triage/clinical stage updates. | Closed for role-level table isolation (`DEF-02a`) and vitals/stage tampering (`DEF-02b`). | `DEF-02a` (**VERIFIED-LIVE `WP-04`**) / `DEF-02b` (**VERIFIED-LIVE `WP-08a`**) |
| **Multi-Site / Campus Isolation** | `20270124000000` (`WP-15`) adds `branch_id` columns/indexes across operational healthcare tables, `_hc_sync_branch_id` parent-inheritance triggers, `can_access_healthcare_branch` RLS policies, and branch-aware pharmacy/ADT RPCs; services propagate `branch_id` including `createInvoiceForVisit`, and the `WP-18` interim 2nd-branch guard is lifted. | Closed locally & verified live in PG 17.10 (both shapes); legacy `branch_id IS NULL` rows remain org-readable until assigned. | `DEF-03` (**VERIFIED-LIVE `WP-15`**) |
| **Clinical Record Immutability** | `20270125000000` (`WP-08b`) adds `status`/`signed_at`/`signed_by`, `trg_enforce_clinical_consultation_immutability` (`BEFORE UPDATE/DELETE`), and append-only `clinical_consultation_addenda`; `saveConsultation` blocks signed overwrites and `ConsultationRoomPage.tsx` locks signed notes; `recordLabResult` (`labService.ts:401-495`) refuses overwriting verified `lab_order_items` (`WP-07`). | Closed locally & verified live in PG 17.10 (`WP-07` & `WP-08b`). | `DEF-10c` (**FIXED `WP-07`**), `DEF-10b` (**VERIFIED-LIVE `WP-08b`**) |
| **Clinical Audit Trail** | `20270120000000` (`WP-08a`) attaches PHI-redacted `trg_audit_*` hash-chained triggers across 11 core clinical tables, verified live via `verify_audit_chain` (`chain_valid = true`). | Closed locally (`WP-08a`). | `DEF-10d` (**VERIFIED-LIVE `WP-08a`**) |
| **DB Hardening Baseline** | `20270120000000` (`WP-08a`) enables `FORCE ROW LEVEL SECURITY` across all 24 healthcare PHI/operational tables (`relrowsecurity = true`, `relforcerowsecurity = true` verified live); `10` live zero-policy RPC/service tables & `0` client `TRUNCATE` grants reconciled (`20261216000000`). | Closed locally (`WP-08a`). | `DEF-14` (**VERIFIED-LIVE `WP-08a`**) |

---

## 3. Consent, Data-Subject Rights, Auth & Tax Governance

- **Consent & Data-Subject Rights (DSR):** `buildPatientDsrPackage` & `exportPatientDsrJson` (`src/services/dataBackupService.ts`, `WP-14`) provide scoped patient PHI JSON extraction (`patient`, `patient_visits`, `clinical_consultations`, `prescriptions`, `lab_orders`, `radiology_orders`, `clinical_procedure_orders`, `patient_admissions`, `insurance_claims`, `healthcare_appointments`). Statutory consent capture and patient anonymisation/erasure workflow remain missing.
- **Auth Origin & SMTP Governance (`ENV-SMTP-01` / `WP-19b` — Hard Promotion Prerequisite):**
  - **Staging (`ledgr-staging` / `bkxzgkurcqvccsdjmqzg`):** `site_url = "https://ledgr-react-prod.vercel.app"` and `uri_allow_list` point to **production origin** (misconfigured for staging); `smtp_host: null`, `mailer_autoconfirm: false`, `rate_limit_email_sent: 2`, `mailer_otp_length: 8`.
  - **Production Pre-Flight (`Ledgr` / `hsuhuvuxfuufrlejsatw`):** `site_url = "https://ledgr-react-<VERCEL_TEAM_SLUG>.vercel.app/"`, `uri_allow_list` allows `ledgr-react.vercel.app` & `ledgr-react-<VERCEL_TEAM_SLUG>.vercel.app` wildcards, `smtp_host: null` (`rate_limit_email_sent: 2`), `mailer_autoconfirm: false`, `mailer_otp_length: 6`, `security_update_password_require_current_password: true`. Custom SMTP configured **AND live-tested** on both staging and prod is a hard promotion prerequisite.
- **Tax Treatment (`DEF-19`, closed locally via `WP-19a`):** `20270126000000` adds `businesses.healthcare_tax_mode` (`'exempt'` | `'product_tax_codes'` | `'standard_vat'`) and `healthcare_taxable_categories` (preserving statutory 0% `vat_exempt` by default); `src/lib/healthcare/tax.ts`, `healthcareCatalogueService.ts`, `healthcareService.ts`, and `BillingPage.tsx` resolve `products.sales_tax_code` and effective-dated `tax_configurations` via exact minor-unit math (`MEDICAL_TAX_RATE = 0` remains the exempt fallback).
