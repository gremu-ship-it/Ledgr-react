# Health & Clinic Vertical — Compliance & Privacy Gap Analysis

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; reconciled with Locked SSOT v1.1 @ `docs/audit/health-vertical/defects.md`)  
**Target Baseline Jurisdiction:** **Malawi** (inferred from default `MWK` currency, `en-MW` date formatting, `airtel_money`/`tnm_mpamba` payment methods, MRA `vat_exempt` tax tag, and Malawi Data Protection Act 2024 principles; **no formal legal/jurisdiction policy specification was supplied**).  
**Important Disclaimer:** Automated tests and static/live DB audits **do not establish legal or regulatory compliance**. Every entry below records observed technical and operational controls relative to healthcare privacy, tax, and clinical recordkeeping requirements.

---

## 1. Privacy, PHI Storage & Browser Cache Posture

| Area | Current State (`2026-12-03`) | Gap / Risk | Defect / Status |
| :--- | :--- | :--- | :--- |
| **Workbox Service Worker Cache** | `src/lib/swApiCachePolicy.ts:27-79` & `vite.config.ts:126-165` enforce `NetworkOnly` on all `PHI_REST_RESOURCE_PREFIXES` and `/rest/v1/` catch-all; `cacheWipe.ts` purges `ledgr-api-cache` & `ledgr-rq-cache` on `switchBusiness` & `logout`. | Verified `0` PHI hits & `0` cross-tenant hits in headless Chromium (`healthcare-pwa-phi-cache.test.ts` `3/3`). | `DEF-05` (**VERIFIED-LIVE `WP-03`**) |
| **IndexedDB Offline Store** | `src/lib/offline/indexedDbStore.ts` stores offline entities in plaintext browser IndexedDB (while `ledgr-rq-cache` is purged on `switchBusiness`/`logout`). | Readable by same-origin device users if offline clinical queueing is enabled; no client-side encryption at rest. | `SECURITY_AND_ISO_AUDIT_2026.md:540` |
| **Outbound Reminder Deep Links** | `HealthcareWorkspacePage.tsx:574,595,609` and `telemedicineService.ts:73,80` compose `wa.me` / `sms:` URLs containing `patient.first_name`, clinic name, and appointment time. | Exposes patient name & clinical visit context in browser history, OS URL handlers, and unencrypted SMS. | `DEF-06b` (**OPEN — P1, `WP-14`**) |
| **Client / Edge Function Error Logging** | `src/main.tsx` sets Sentry `sendDefaultPii: false`, **but** `logger.ts`, `ErrorBoundary.tsx`, and `healthcareService.ts:1879,1951` emit raw `Error.message` / SQL failures; live Edge Function logs could not be inspected (`NOT VERIFIED`). | SQL constraint errors or Edge Function error payloads containing identifiers/MRNs are not proven scrubbed. | `SECURITY_AND_ISO_AUDIT_2026.md:574` / Prompt D |
| **Backup Portability & Restore Proof** | `dataBackupService.ts:44-60` omits all healthcare tables; production plan tier/backup retention is not exposed via read-only Management API; **zero** restore drill evidence exists in the audit window (`phase-10-final-integrity-report.md:237-238`). | No verified clinic backup portability or documented restore proof. | `DEF-12` (**REVERTED TO P0 — OPEN, `WP-14`**) |

---

## 2. Access Control, Clinical Confidentiality & Auditability

| Control | Current State (`2026-12-03`) | Gap / Risk | Defect / Status |
| :--- | :--- | :--- | :--- |
| **Least-Privilege Clinical RBAC** | `usePermissions.ts:471-505` keeps `canWrite: false` for `viewer`/`auditor`; `20270116000000` blocks `accountant` clinical writes/reads and `auditor`/`viewer` PHI reads across 24 tables (`healthcare-rbac-rls.test.ts` `3/3`). | Closed for role-level table isolation (`DEF-02a`). **Open `P0` gap (`DEF-02b`):** `patient_visits_write` (`20270112000000:644`) grants row `UPDATE` via `patients_write`, exposing vital signs and `stage` transitions to `reception`/`billing_clerk`. Fix via single trigger migration (`WP-08a`) enforcing `triage_write` or signed compensating-control acceptance. | `DEF-02a` (**VERIFIED-LIVE `WP-04`**) / **`DEF-02b` (OPEN — P0, `WP-08a`)** |
| **Multi-Site / Campus Isolation** | Zero `branch_id` isolation across healthcare tables (`DEF-03`); interim 2nd-branch guard (`WP-18`) has **not** shipped (`BranchRepository.ts:51-85`). Production `Ledgr` has `2` demo/eval `HEALTHCARE` orgs (`Demo company Ltd` w/ `6` branches, `Demo Health` w/ `0` branches). | Multi-site clinics would mix patients, queues, wards, batches, and branch revenue. | `DEF-03` (**OPEN — P0, `WP-15` / `WP-18`**) |
| **Clinical Record Immutability** | `saveConsultation` (`healthcareService.ts:1026-1067`) updates `clinical_consultations` in place; `recordLabResult` (`labService.ts:401-483`) can overwrite verified `lab_order_items`. | Violates medico-legal integrity of signed clinical encounters and verified lab results. | `DEF-10c` (**OPEN — P0, `WP-07`**), `DEF-10b` (**OPEN — P1, `WP-08b`**) |
| **Clinical Audit Trail** | `AuditLogPage.tsx` verifies hash-chained `audit_log`, **but** zero `trg_audit_*` triggers exist on healthcare clinical tables. | Patient record edits, consultation changes, lab edits, dispenses, and claim edits leave zero `audit_log` trail. | `DEF-10d` (**OPEN — P1, `WP-08a`**) |
| **DB Hardening Baseline** | `0` `FORCE ROW LEVEL SECURITY` tables across PHI tables; `10` live zero-policy RPC/service tables (reconciled vs `14` static — `profiles` first, all `relrowsecurity = true`); `0` client `TRUNCATE` grants across all 187 public tables (`20261216000000`). | Defense-in-depth `FORCE ROW LEVEL SECURITY` gap remains on PHI tables. | `DEF-14` (**OPEN — P2, `WP-08a`**) |

---

## 3. Consent, Data-Subject Rights, Auth & Tax Governance

- **Consent & Data-Subject Rights (DSR):** `export-my-data` and `request-account-deletion` serve ERP auth users (`auth.users`), **not** clinic `patients`. No patient consent capture, PHI export package, or statutory retention/anonymisation workflow exists.
- **Auth Origin & SMTP Governance (`ENV-SMTP-01` / `WP-19b` — Hard Promotion Prerequisite):**
  - **Staging (`ledgr-staging` / `bkxzgkurcqvccsdjmqzg`):** `site_url = "https://ledgr-react-prod.vercel.app"` and `uri_allow_list` point to **production origin** (misconfigured for staging); `smtp_host: null`, `mailer_autoconfirm: false`, `rate_limit_email_sent: 2`, `mailer_otp_length: 8`.
  - **Production Pre-Flight (`Ledgr` / `hsuhuvuxfuufrlejsatw`):** `site_url = "https://ledgr-react-gremu.vercel.app/"`, `uri_allow_list` allows `ledgr-react.vercel.app` & `ledgr-react-gremu.vercel.app` wildcards, `smtp_host: null` (`rate_limit_email_sent: 2`), `mailer_autoconfirm: false`, `mailer_otp_length: 6`, `security_update_password_require_current_password: true`. Custom SMTP configured **AND live-tested** on both staging and prod is a hard promotion prerequisite.
- **Tax Treatment (`DEF-19`, split from `DEF-09`):** `healthcareService.ts:45,1583,1833` hardcodes `MEDICAL_TAX_RATE = 0` (`tax_code: 'vat_exempt'`) on all clinic lines, pending Malawi / target jurisdiction review for taxable OTC drugs/devices (`WP-19a`).
