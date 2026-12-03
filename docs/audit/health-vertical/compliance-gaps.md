# Health & Clinic Vertical — Compliance & Privacy Gap Analysis

**As-Of Branch / Date:** `arena/0bc31ffb-ledgr-react` @ `2026-12-02` UTC (reconciled with `docs/audit/health-vertical/defects.md`)  
**Target Baseline Jurisdiction:** **Malawi** (inferred from default `MWK` currency, `en-MW` date formatting, `airtel_money`/`tnm_mpamba` payment methods, MRA `vat_exempt` tax tag, and Malawi Data Protection Act 2024 principles; **no formal legal/jurisdiction policy specification was supplied**).  
**Important Disclaimer:** Automated tests and static/live DB audits **do not establish legal or regulatory compliance**. Every entry below records observed technical and operational controls relative to healthcare privacy, tax, and clinical recordkeeping requirements.

---

## 1. Privacy, PHI Storage & Browser Cache Posture

| Area | Current State (`2026-12-02`) | Gap / Risk | Defect / Status |
| :--- | :--- | :--- | :--- |
| **Workbox Service Worker Cache** | `src/lib/swApiCachePolicy.ts:27-79` & `vite.config.ts:126-165` enforce `NetworkOnly` on all `PHI_REST_RESOURCE_PREFIXES` and `/rest/v1/` catch-all; `cacheWipe.ts` purges `ledgr-api-cache` & `ledgr-rq-cache` on `switchBusiness` & `logout`. | Verified `0` PHI hits & `0` cross-tenant hits in headless Chromium (`healthcare-pwa-phi-cache.test.ts` `3/3`). | `DEF-05` (**VERIFIED-LIVE WP-03**) |
| **IndexedDB Offline Store** | `src/lib/offline/indexedDbStore.ts` stores offline entities in plaintext browser IndexedDB (while `ledgr-rq-cache` is purged on `switchBusiness`/`logout`). | Readable by same-origin device users if offline clinical queueing is enabled; no client-side encryption at rest. | `SECURITY_AND_ISO_AUDIT_2026.md:540` |
| **Outbound Reminder Deep Links** | `HealthcareWorkspacePage.tsx:574,595,609` and `telemedicineService.ts:73,80` compose `wa.me` / `sms:` URLs containing `patient.first_name`, clinic name, and appointment time. | Exposes patient name & clinical visit context in browser history, OS URL handlers, and unencrypted SMS. | `DEF-06b` (**OPEN — P1**) |
| **Client / Edge Function Error Logging** | `src/main.tsx` sets Sentry `sendDefaultPii: false`, **but** `logger.ts`, `ErrorBoundary.tsx`, and `healthcareService.ts:1879,1951` emit raw `Error.message` / SQL failures; live Edge Function logs could not be inspected (`NOT VERIFIED`). | SQL constraint errors or Edge Function error payloads containing identifiers/MRNs are not proven scrubbed. | `SECURITY_AND_ISO_AUDIT_2026.md:574` / Prompt D |
| **Backup Portability & Restore Proof** | `dataBackupService.ts:44-60` omits all healthcare tables; production plan tier/backup retention is not exposed via read-only Management API; **zero** restore drill evidence exists in the audit window (`phase-10-final-integrity-report.md:237-238`). | No verified clinic backup portability or documented restore proof. | `DEF-12` (**REVERTED TO P0 — OPEN**) |

---

## 2. Access Control, Clinical Confidentiality & Auditability

| Control | Current State (`2026-12-02`) | Gap / Risk | Defect / Status |
| :--- | :--- | :--- | :--- |
| **Least-Privilege Clinical RBAC** | `usePermissions.ts:471-505` keeps `canWrite: false` for `viewer`/`auditor`; `20270116000000` blocks `accountant` clinical writes/reads and `auditor`/`viewer` PHI reads across 24 tables (`healthcare-rbac-rls.test.ts` `3/3`). | Closed at DB/UI RBAC layer (`patient_visits_write` retains `patients_write` so `reception`/`billing_clerk` operate; `next_admission_number` enforces `triage_write`). | `DEF-02` (**VERIFIED-LIVE WP-04**) |
| **Multi-Site / Campus Isolation** | Zero `branch_id` isolation across healthcare tables (`DEF-03`); interim 2nd-branch block for `HEALTHCARE` orgs has **not** shipped (`BranchRepository.ts:51-85`). | Multi-site clinics would mix patients, queues, wards, batches, and branch revenue. | `DEF-03` (**OPEN — P0**) |
| **Clinical Record Immutability** | `saveConsultation` (`healthcareService.ts:1026-1067`) updates `clinical_consultations` in place; `recordLabResult` (`labService.ts:401-483`) can overwrite verified `lab_order_items`. | Violates medico-legal integrity of signed clinical encounters and verified lab results. | `DEF-10c` (**OPEN — P0**), `DEF-10b` (**OPEN — P1**) |
| **Clinical Audit Trail** | `AuditLogPage.tsx` verifies hash-chained `audit_log`, **but** zero `trg_audit_*` triggers exist on healthcare clinical tables. | Patient record edits, consultation changes, lab edits, dispenses, and claim edits leave zero `audit_log` trail. | `DEF-10d` (**OPEN — P1**) |
| **DB Hardening Baseline** | `0` `FORCE ROW LEVEL SECURITY` tables across PHI tables; `10` live zero-policy RPC/service tables (reconciled vs `14` static — `profiles` first, all `relrowsecurity = true`); `0` client `TRUNCATE` grants across all 187 public tables (`20261216000000`). | Defense-in-depth `FORCE ROW LEVEL SECURITY` gap remains on PHI tables. | `DEF-14` (**OPEN — P2**) |

---

## 3. Consent, Data-Subject Rights, Auth & Tax Governance

- **Consent & Data-Subject Rights (DSR):** `export-my-data` and `request-account-deletion` serve ERP auth users (`auth.users`), **not** clinic `patients`. No patient consent capture, PHI export package, or statutory retention/anonymisation workflow exists.
- **Staging Auth / SMTP Gap (`ENV-SMTP-01`):** `ledgr-staging` GoTrue (`get_auth_config`) has `smtp_host: null`, `mailer_autoconfirm: false`, `rate_limit_email_sent: 2`, and `site_url` / `uri_allow_list` pointing to `https://ledgr-react-prod.vercel.app`. Must be configured on staging and pre-flight checked on production before sign-off.
- **Tax Treatment (`vat_exempt`):** `healthcareService.ts:45,1583,1833` hardcodes `MEDICAL_TAX_RATE = 0` (`tax_code: 'vat_exempt'`) on all clinic lines (`DEF-09`), pending Product/Finance confirmation for taxable OTC items/devices under local VAT rules.
