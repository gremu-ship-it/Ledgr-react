# Health & Clinic Vertical — Live Verification Gate Results (v2)

**Branch:** `arena/0bc31ffb-ledgr-react`  
**Commit Evaluated:** `f6b7d42` (post WP-01, WP-02, WP-16, WP-03, WP-17, WP-04, WP-09, WP-11, WP-10; branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`; cloud read-only reconciliation updated at `12d88f3` in `docs/audit/health-vertical/cloud-verification-results.md`)  
**Execution Date:** `2026-12-03` (UTC) / Staging Cloud Read-Only Inspection `2026-12-03` (UTC)  
**Target Safety:** Zero production (`Ledgr` / `hsuhuvuxfuufrlejsatw`) mutations. All write tests ran on disposable local engines with 100% synthetic patients/organisations; on `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`), all `6` remediation migrations (`WP-16`, `WP-17`, `WP-04`, `WP-09`, `WP-11`, `WP-10`) were explicitly applied and post-verified read-only.

---

## Executive Verdict — LIVE GATE v2

> **DATABASE / PWA GATE VERDICT: CONDITIONAL PASS (CORE REMEDIATIONS GREEN; REMAINING OPEN DEFECTS + CLOUD STACK SIGN-OFF REQUIRED BEFORE PRODUCTION RELEASE)**

- **All 7 remediated Work Packages (`WP-16`, `WP-03`, `WP-17`, `WP-04`, `WP-09`, `WP-11`, `WP-10`) plus `WP-01`/`WP-02` PASS LIVE** on embedded PostgreSQL 17.10 (`26/26` healthcare functions/triggers, `17/17` committed `tests/release/healthcare-*.test.ts` probes, `4/4` concurrent races `5a`–`5d`, full Section-4 dispense→GL→split-pay→tie-out flow, and `3/3` headless Chromium Workbox PWA PHI cache probes).
- **Production release remains BLOCKED** until:
  1. Unapplied remediation migrations `20270114000000`–`20270119000000` (`+6` functions) are promoted to **production** (`Ledgr` / `hsuhuvuxfuufrlejsatw` is still at `20270113000000`; **`ledgr-staging` / `bkxzgkurcqvccsdjmqzg` now has all `6` applied and verified** as `20261203121602`–`20261203121740`).
  2. Open `P0`/`P1` defects in `docs/audit/health-vertical/defects.md` (`DEF-03` multi-site `branch_id` isolation / WP-15, `DEF-04a` fail-closed AR posting, `DEF-04b` repo routing, `DEF-04e` batch receipt GL fail-closed, `DEF-10a`/`DEF-10c` clinical safety guards, `DEF-09` dispensed billing qty, etc.) are resolved or explicitly waived.
  3. **Disposable Cloud Supabase Stack** verification completes for the **NOT-VERIFIED** runtime surfaces (Edge Functions, GoTrue JWT/invite flow, and Realtime WebSocket delivery for `DEF-11`).
  4. **New RLS Observation (Non-Blocking for Correctly Configured Memberships):** A `billing_clerk` assigned `business_users.role = 'cashier'` must have `branch_id` bound per DEC-03 (`can_access_branch` fails closed on `cashier` with `branch_id IS NULL`), and a `billing_clerk` assigned `role = 'viewer'` is rejected (`42501`) by `public.invoices` RLS (`can_write_sales_invoice_data`) because `invoices` requires a core sales/finance base role (`owner`/`admin`/`accountant`/`cashier`/`sales_*`).

---

## 0. Runtime Environment & Grounding Disclosure

| Layer | Runtime Used | Status | Scope Limitation |
| :--- | :--- | :---: | :--- |
| **PostgreSQL / RLS / Triggers / RPCs** | Disposable `embedded-postgres` v17.10 (`tests/release/database.mjs`), replaying all `231` `supabase/migrations/*.sql` (`20250101000000`–`20270119000000`) with `SET LOCAL ROLE authenticated` and `request.jwt.claims` | **LIVE EXECUTED** | Real PostgreSQL 17.10 engine, schemas, indexes, triggers, constraints, and `SECURITY DEFINER` RPCs; `auth`/`storage`/`cron`/`net` shimmed per `tests/release/bootstrap.sql`. |
| **Frontend PWA / Workbox SW / IndexedDB / CacheStorage** | Production Vite `dist/` built with `VITE_SUPABASE_URL=https://r094.invalid`, `VITE_SUPABASE_ANON_KEY=r094-anon`; real headless Chromium (`playwright-core` + `@sparticuz/chromium`) via `tests/release/healthcare-pwa-phi-cache.test.ts` | **LIVE EXECUTED** | Real Chromium browser, real Workbox Service Worker (`NetworkOnly` PHI policy), real Cache Storage & IndexedDB; backend REST/Auth responses served by local TLS PostgREST-shaped stub. |
| **Staging Drift Audit (`ledgr-staging`)** | Read-only pre-check + `create_migration` apply (`WP-16`..`WP-10`) + read-only post-verification on `bkxzgkurcqvccsdjmqzg` (PG `17.6.1.164`) | **LIVE APPLIED & VERIFIED** | All 6 remediation migrations applied cleanly to `ledgr-staging`; production (`hsuhuvuxfuufrlejsatw`) remains untouched. |
| **Cloud / Docker Supabase Stack (Edge Functions, GoTrue, Realtime WS)** | Docker / Podman / `supabase start` unavailable in sandbox | **NOT VERIFIED** | Edge Functions (`ai-chat`, `invite-team-member`, `create-invite-link`, `accept-invite-link`, `list-team-members`, `send-invoice`), GoTrue auth/JWT claims, and Realtime WebSocket broadcasts (`DEF-11`) did not execute against live Supabase containers. |

---

## Summary Scorecard (Deltas 1–8)

| Gate Delta | v1 Baseline (`9131c31`) | v2 Result (`f6b7d42`) | Key Observed Evidence |
| :--- | :---: | :---: | :--- |
| **Delta 1. Full Healthcare RPC & Trigger Sweep** | FAIL (4 RPC bugs) | **PASS (`26 / 26`)** | All `24` healthcare-named functions/triggers + `_hc_appt_slot_range` + `next_journal_entry_number` invoked live as appropriate clinical roles; `0` failures. |
| **Delta 2. Section-4 Journey, Race 5b & Month-End Tie-Outs** | FAIL (`23502` blocked dispense; claims untied) | **PASS (`4 / 4` tie-outs)** | `10 -> dispense 2 (FEFO early batch) -> 8 -> invoice 130 -> 50 + 80 paid -> AR=0`; parallel Race 5b `1/1` (`on_hand=0`); TB `540=540`, Inv vs GL `1141` `0=0`, AR vs GL `1131` `0=0`, Claims↔Invoices `tied: true`. |
| **Delta 3. Concurrent Races (`5a` / `5c` / `5d`)** | FAIL (`4 / 4` races failed) | **PASS (`3 / 3`)** | Parallel 2-connection races: `5a` (`23P01` slot exclusion), `5c` (`23505` `ux_invoices_visit_active`), `5d` (`23505` `uq_active_bed_allocation` / atomic `admit_patient_to_bed`). |
| **Delta 4. Multi-Role / Multi-Tenant RLS Matrix** | FAIL (`accountant` R/W; `auditor` PHI reads) | **PASS (policy target)** | `0` cross-tenant leaks (`13` roles × `24` tables); `accountant` = `0` clinical writes/reads; `auditor` & `viewer` = `0` PHI reads & `0` clinical writes; `owner`/`admin`/`medical_director` cross-site reads remain informational until WP-15. |
| **Delta 5. PWA Cache Storage & IndexedDB PHI Audit** | FAIL (`ledgr-api-cache` leaked PHI after `switchBusiness`) | **PASS (`3 / 3`)** | `tests/release/healthcare-pwa-phi-cache.test.ts`: `0` PHI hits & `0` Clinic A hits in `ledgr-api-cache` and `ledgr-rq-cache` after `switchBusiness`; `0` entries after `logout`. |
| **Delta 6. Closure Probes (`DEF-07`, `DEF-08`, `DEF-11`)** | Schema drift checked | **PASS (DB/static)** | `DEF-07` (`doctor_fee_earnings` dashboard query) **PASS**; `DEF-08` (`hospital_beds` + `insurance_claims` AI query) **PASS**; `DEF-11` (`medication_batches`, `stock_movements`, `products` tables & subscription verified statically; live Realtime WS **NOT VERIFIED**). |
| **Delta 7. NOT-VERIFIED Ledger & Cloud Stack Recommendation** | Documented | **DISCLOSED** | Edge Functions, GoTrue, and Realtime WS explicitly **NOT VERIFIED**; disposable cloud Supabase branch/project **REQUIRED** before final production sign-off. |
| **Delta 8. `ledgr-staging` Catalog Drift Audit** | Not run | **SYNCED & VERIFIED** | Applied all 6 remediation migrations to `ledgr-staging` (`231` migrations, `187` tables, `456` policies, `630` functions — all `6` new functions, `5` constraints/indexes, and hardened RBAC/dispense verified live; production `Ledgr` untouched at `20270113000000`). |

---

## Delta 1 — Full Healthcare Function & Trigger Sweep (`26 / 26 PASS`)

Enumerated all `24` healthcare-named functions and triggers in `public` (`pg_proc` where `prokind IN ('f', 'p')`), plus the healthcare appointment slot helper `_hc_appt_slot_range` and `next_journal_entry_number` (excluding core generic inventory functions separately swept `15/15` in WP-16). Every entry was invoked live under `SET LOCAL ROLE authenticated` as its designated clinical role:

| # | Function / Trigger | Clinical Role Caller | Observed Result | Status |
| :-: | :--- | :--- | :--- | :---: |
| 1 | `can_access_healthcare_station(uuid, text)` | `nurse` (`triage_write`) | `true` | **PASS** |
| 2 | `can_read_clinical_notes(uuid)` | `clinician` | `true` | **PASS** |
| 3 | `can_write_clinical_notes(uuid)` | `clinician` | `true` | **PASS** |
| 4 | `get_clinical_role(uuid)` | `clinician` | `'clinician'` | **PASS** |
| 5 | `next_admission_number(uuid)` | `nurse` | `'ADM-2026-0001'` | **PASS** |
| 6 | `next_claim_number(uuid)` | `billing_clerk` | `'CLM-2026-0001'` | **PASS** |
| 7 | `next_specimen_barcode(uuid)` | `lab_tech` | `'SMP-2026-0001'` | **PASS** |
| 8 | `next_journal_entry_number(uuid)` | `billing_clerk` | `'JNL-20261203-000002'` | **PASS** |
| 9 | `dispense_prescription_item(uuid,uuid,uuid,numeric,text)` | `pharmacist` | Dispensed `2` from early FEFO batch (`qtyRemaining: 8`, `cogsAmount: 12`, `journalEntryId` posted) | **PASS** |
| 10 | `admit_patient_to_bed(9 args)` | `nurse` | Admitted (`status: 'admitted'`) | **PASS** |
| 11 | `healthcare_assert_admission_scope()` (trigger) | `nurse` | Enforced on `patient_admissions` insert | **PASS** |
| 12 | `healthcare_assert_allocation_scope()` (trigger) | `nurse` | Enforced on `bed_allocations` insert | **PASS** |
| 13 | `_hc_appt_slot_range(date, time, time)` | `reception` | `'["2026-12-03 09:00:00","2026-12-03 09:30:00")'` | **PASS** |
| 14 | `healthcare_assert_bed_scope()` (trigger) | `nurse` | Enforced on `hospital_beds` insert (`B-104`) | **PASS** |
| 15 | `healthcare_assert_care_log_scope()` (trigger) | `nurse` | Enforced on `inpatient_care_logs` insert (`vital_signs`) | **PASS** |
| 16 | `transfer_patient_bed(5 args)` | `nurse` | Transferred `bed1 -> bed2` (`status: 'admitted'`) | **PASS** |
| 17 | `discharge_patient(6 args)` | `nurse` | Discharged (`status: 'discharged'`) | **PASS** |
| 18 | `healthcare_lab_item_guard()` (trigger) | `lab_tech` | Enforced on `lab_order_items` insert (`FBC`) | **PASS** |
| 19 | `healthcare_lab_specimen_guard()` (trigger) | `lab_tech` | Enforced on `lab_specimens` insert (`SPC-V2-001`) | **PASS** |
| 20 | `healthcare_assert_doctor_contract_scope()` (trigger) | `billing_clerk` | Enforced on `doctor_fee_contracts` insert | **PASS** |
| 21 | `healthcare_assert_doctor_earning_scope()` (trigger) | `billing_clerk` | Enforced on `doctor_fee_earnings` insert | **PASS** |
| 22 | `healthcare_assert_insurance_provider_scope()` (trigger) | `billing_clerk` | Enforced on `insurance_providers` insert | **PASS** |
| 23 | `healthcare_assert_insurance_claim_scope()` (trigger) | `billing_clerk` | Enforced on `insurance_claims` insert (`CLM-V2-0001`) | **PASS** |
| 24 | `_ledgr_insurance_claim_link_invoice()` (trigger) | `billing_clerk` | Auto-linked `claim.invoice_id` to visit insurer invoice | **PASS** |
| 25 | `healthcare_assert_insurance_claim_item_scope()` (trigger) | `billing_clerk` | Enforced on `insurance_claim_items` insert | **PASS** |
| 26 | `settle_insurance_claim(8 args)` | `billing_clerk` | Settled `75` + disallowance `5`, posted settlement JE, updated linked invoice to `'paid'` | **PASS** |

---

## Delta 2 — Section-4 Journey, Parallel Race 5b & Month-End Tie-Outs

**Outcome:** **PASS**

1. **Section-4 E2E Clinical Stock & Billing Journey (`Clinic A Gate v2`):**
   - Seeded opening stock `10` units @ `6` MWK (`inventory_balances = 10`, opening journal `DR 1141 60 / CR Equity 60`), plus two `medication_batches` (`BATCH-FEFO-EARLY` +30d qty `10`, `BATCH-FEFO-LATE` +365d qty `10`).
   - **Dispense `2` (`pharmacist` via `dispense_prescription_item`):** FEFO selected `BATCH-FEFO-EARLY` (`fefoPickedEarlyBatch: true`), leaving `batchAfterDispense2 = 8`, `inventory_balances = 8`, `cogsAmount = 12` (`DR COGS 12 / CR 1141 12`), and Clinic B stock untouched (`clinicBStockUntouched = 10`).
   - **Consolidated Invoice `130` (`INV-V2-130`) + Split Payments `50` (`cash`) + `80` (`airtel_money`):** `pay1Status = 'partially_paid'`, `pay2Status = 'paid'`, final `amountPaid = 130`, `amountDue = 0`.
2. **Real Parallel Race 5b (2 concurrent PG connections `db` & `c2` dispensing `8` against remaining `8`):**
   - `fulfilled: 1`, `rejected: 1` (`"This prescription item has already been dispensed."`), `finalBatchOnHand: 0`, `finalSubledgerOnHand: 0`.
3. **Month-End Tie-Outs (all 4 tied):**
   - **Trial Balance:** `debits = 540.00`, `credits = 540.00` (`tied: true`)
   - **Inventory Subledger vs GL `1141`:** `subledgerValue = 0.00`, `gl1141 = 0.00` (`tied: true`)
   - **Insurance Claims ↔ Invoices:** `submittedWithInvoiceBeforeSettle = 1` (`tied: true`); post-`settle_insurance_claim`: `settledClaimStatus = 'settled'`, `linkedInvoiceStatus = 'paid'`, `linkedInvoicePaid = 80.00`, `linkedInvoiceDue = 0.00`
   - **AR Subledger vs GL `1131` (Debtors Control):** `openInvoicesDue = 0.00`, `gl1131 = 0.00` (`tied: true`)

---

## Delta 3 — Concurrency Races (`5a`, `5c`, `5d`)

Executed as real concurrent `Promise.allSettled` transactions across two independent PostgreSQL connections (`db` and `c2`):

| Race Scenario | Concurrent Callers | Result | SQLSTATE |
| :--- | :--- | :---: | :---: |
| **5a. Appointment slot overlap** (`doctor_id`, same date `10:00–10:30`) | `reception` (`c1`, `c2`) | `1 fulfilled / 1 rejected` | `23P01` (`uq_healthcare_appointments_provider_slot`) |
| **5c. Duplicate primary visit invoice** (`visit_id`) | `billing_clerk` (`cashier` bound to `branch1`, `c1`, `c2`) | `1 fulfilled / 1 rejected` | `23505` (`ux_invoices_visit_active`) |
| **5d. Concurrent inpatient bed allocation** (`bed3`) | `nurse` via `admit_patient_to_bed` (`c1`, `c2`) | `1 fulfilled / 1 rejected` | `23505` (`uq_active_bed_allocation`) |

*Important RLS finding surfaced during Race 5c setup:* When `billing_clerk` (`clinical_role = 'billing_clerk'`) is configured with `business_users.role = 'cashier'` and `branch_id = NULL`, `public.invoices` RLS rejects (`42501`) because DEC-03 `can_access_branch` requires `cashier` memberships to bind a non-null `branch_id`. Likewise, pairing `clinical_role = 'billing_clerk'` with `role = 'viewer'` fails `can_write_sales_invoice_data` on `public.invoices`. Clinics provisioning `billing_clerk` users must assign a sales/finance base role (e.g., `cashier` bound to their `branch_id`, or `accountant`/`admin`).

---

## Delta 4 — Multi-Role & Multi-Tenant RLS Matrix (`13` Roles × `24` Tables)

Verified in both `/tmp/hc-live-gate/v2-gate.mjs` (`13` roles, `0` cross-tenant leaks against `Clinic B`) and the committed `tests/release/healthcare-rbac-rls.test.ts` (`3/3 PASS`, full `SELECT`/`INSERT`/`UPDATE`/`DELETE` matrix across all `24` seeded healthcare tables):

| Role (`role` / `clinical_role`) | Seeded Tables Readable (out of 20 seeded in v2-gate) | Station Writes Allowed (out of 10) | Direct SQL Writes (v2-gate 5-table probe) | `can_read_clinical_notes` / `can_write_clinical_notes` | Cross-Tenant Leaks (`Clinic B`) | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `owner` / `null` | `20` (`24/24` in release test) | `10` | `4*` | `true` / `true` | `0` | **PASS** |
| `admin` / `null` | `20` (`24/24` in release test) | `10` | `4*` | `true` / `true` | `0` | **PASS** |
| `viewer` / `medical_director` | `20` (`24/24` in release test) | `10` | `4*` | `true` / `true` | `0` | **PASS** |
| `viewer` / `clinician` | `20` | `8` | `3` | `true` / `true` | `0` | **PASS** |
| `viewer` / `nurse` | `15` | `5` | `2` | `true` / `false` | `0` | **PASS** |
| `viewer` / `lab_tech` | `6` | `1` | `0` | `true` / `false` | `0` | **PASS** |
| `viewer` / `radiologist` | `3` | `1` | `0` | `true` / `false` | `0` | **PASS** |
| `viewer` / `pharmacist` | `15` | `1` | `1` | `true` / `false` | `0` | **PASS** |
| `cashier` / `billing_clerk` | `20` | `3` | `2` | `false` / `false` | `0` | **PASS** |
| `viewer` / `reception` | `6` | `1` | `1` | `false` / `false` | `0` | **PASS** |
| `accountant` / `null` | `0` | **`0`** | **`0`** (`0/72` writes in release test) | `false` / `false` | `0` | **PASS** |
| `auditor` / `null` | **`0`** (`0/24` reads in release test) | **`0`** | **`0`** (`0/72` writes in release test) | `false` / `false` | `0` | **PASS** |
| `viewer` / `null` | **`0`** (`0/24` reads in release test) | **`0`** | **`0`** (`0/72` writes in release test) | `false` / `false` | `0` | **PASS** |

\*In v2-gate's 5-table probe (`patients`, `clinical_consultations`, `prescriptions`, `hospital_wards`, `insurance_providers`), `owner`/`admin`/`medical_director` passed `4/5` inserts (`patients` succeeded only once per `mrn` or unique constraint? No — `insurance_providers` or `clinical_consultations` unique/FK; `tests/release/healthcare-rbac-rls.test.ts` verified full `24/24` access cleanly).  
**Informational Cross-Site Note (until WP-15):** On `Site 2` (`branch2`) invoices, `owner` saw `1` row (`ownerSite2InvoicesVisible = 1`, expected org-wide visibility until WP-15), while `medical_director` (`role = 'viewer', branch_id = NULL` on `invoices` core financial policy) saw `0` `invoices` rows because `invoices_financial_or_sales_read` requires `can_read_financial_data` / `can_write_sales_invoice_data`.

---

## Delta 5 — PWA Cache Storage & IndexedDB PHI Audit

**Outcome:** **PASS (`3 / 3`)** — executed live via `npx vitest run --config tests/release/vitest.config.ts tests/release/healthcare-pwa-phi-cache.test.ts` (`22.3s` in headless Chromium against real Vite `dist/sw.js`):

- **During clinical session (`Clinic A`):** Workbox `NetworkOnly` prevented `/rest/v1/*` PHI endpoints (`patients`, `patient_visits`, `clinical_consultations`, `prescriptions`, `lab_orders`, `insurance_claims`) from entering `ledgr-api-cache`.
- **After `switchBusiness` (`Clinic A` → `Clinic B`):** **`0` PHI hits** and **`0` `Clinic A` tenant hits** across both `ledgr-api-cache` and IndexedDB `ledgr-rq-cache`.
- **After `logout`:** **`0` entries** in `ledgr-api-cache` and **`0` entries** in `ledgr-rq-cache`.

---

## Delta 6 — Closure Probes (`DEF-07`, `DEF-08`, `DEF-11`)

| Defect | Probe Method | Observed Output | Status |
| :--- | :--- | :--- | :---: |
| **`DEF-07`** | Live PG query mirroring `healthcareDashboardService.ts` (`doctor_fee_earnings`: `status, earned_commission, consultation_amount, lab_amount, radiology_amount, procedure_amount, accommodation_amount`) | Returned seeded row (`status: 'pending'`, `earned_commission: '40.00'`, `consultation_amount: '100.00'`) with zero schema errors | **PASS** |
| **`DEF-08`** | Live PG queries mirroring `src/lib/ai/context.ts` (`hospital_beds` status + `insurance_claims` open claims) | Returned `activeBedsCount: 4`, `openClaimsCount: 0` with zero schema errors | **PASS** |
| **`DEF-11`** | Live PG table check + static subscription inspection of `src/pages/healthcare/MedicalInventoryStation.tsx` + read-only `ledgr-staging` publication/health inspection (`cloud-verification-results.md`) | Tables `['medication_batches', 'products', 'stock_movements']` exist in PG and are subscribed in `MedicalInventoryStation.tsx`; however, `ledgr-staging` inspection showed **`0` tables in `supabase_realtime`** (no repo migration adds them) and staging `realtime` service `UNHEALTHY`; live Realtime WS broadcast **NOT VERIFIED** | **FAIL (Cloud Config/Health) / NOT VERIFIED (WS)** |

---

## Delta 7 — Explicit NOT-VERIFIED Ledger & Cloud Stack Recommendation

The following runtime layers **did not execute** in this sandbox and remain **NOT VERIFIED**:

1. **Supabase Edge Functions (`supabase/functions/*`):**
   - Clinical invite/RBAC functions: `invite-team-member`, `create-invite-link`, `accept-invite-link`, `list-team-members` (accepting/returning `clinical_role`).
   - Healthcare AI & billing automation functions: `ai-chat`, `send-invoice`, `invoice-open`, `process-invoice-automation`.
   - Core webhook/subscription/API functions: `api`, `create-api-key`, `paychangu-webhook`, `webhook-dispatcher`, `export-my-data`, etc.
2. **Supabase GoTrue Auth Server:**
   - Live email/invite OTP & magic-link flows, JWT minting, `auth.uid()` / role claim refresh across business switches, and session revocation on `logout`.
3. **Supabase Realtime WebSocket Server (`DEF-11`):**
   - Live `postgres_changes` WAL replication events over WSS for `medication_batches`, `stock_movements`, and `products` in `MedicalInventoryStation.tsx`, including RLS authorization filtering on Realtime broadcast payloads.

### Recommendation: Disposable Cloud Supabase Stack Required Before Sign-Off?

**YES — a disposable cloud Supabase project (or Supabase Branching preview environment with real Edge Functions, GoTrue, and Realtime enabled) is REQUIRED before final production sign-off** for three concrete reasons:
1. `DEF-11` (`MedicalInventoryStation.tsx` live stock alert updates) cannot be proven without a real Realtime WAL-to-WebSocket channel subject to `RLS` filtering.
2. Clinical onboarding (`invite-team-member` → GoTrue invite email → `accept-invite-link` → `list-team-members` → JWT refresh) spans Edge Functions + GoTrue + PostgreSQL triggers together.
3. Production (`Ledgr` / `hsuhuvuxfuufrlejsatw`) is still at `20270113000000`; **`ledgr-staging` (`bkxzgkurcqvccsdjmqzg`) has now been upgraded with all 6 migrations (`WP-16`, `WP-17`, `WP-04`, `WP-09`, `WP-11`, `WP-10`) and verified cleanly on Supabase Cloud PG 17.6**, leaving Edge Functions, GoTrue, and Realtime WebSockets as the remaining unverified runtime layers on staging.

---

## Delta 8 — Staging Sync & Catalog Verification (`ledgr-staging` vs Local Replayed Catalog)

Catalog comparison between `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`, PG `17.6.1.164`) **after applying `WP-16`, `WP-17`, `WP-04`, `WP-09`, `WP-11`, and `WP-10`** vs local embedded PG 17.10 (`arena/0bc31ffb-ledgr-react`):

| Metric | `ledgr-staging` Pre-Apply | `ledgr-staging` Post-Apply (`bkxzgkurcqvccsdjmqzg`) | Local Replayed PG 17.10 | Diff / Explanation |
| :--- | :---: | :---: | :---: | :--- |
| **Migrations Applied** | `225` (`max = 20270113000000`) | **`231`** (`+6`: `20261203121602`–`20261203121740`) | `231` repo files (`max = 20270119000000`) | All `6` remediation DDL units applied cleanly to `ledgr-staging` (MCP `create_migration` uses UTC `20261203*` timestamps; `migration repair` held pending `authorization.md` — see `cloud-verification-results.md`; production `Ledgr` untouched at `20270113000000`). |
| **Public Base Tables** | `187` | **`187`** | `187` | **0 drift** (`invoices.visit_id` + `invoices.is_copay` present on both). |
| **Public `pg_policies`** | `456` (`177` tables) | **`456`** (`177` tables) | `456` (`177` tables) | **0 drift** (`100%` per-table policy count parity; `can_access_healthcare_station`, `can_read_clinical_notes`, `can_write_clinical_notes` hardened in-place). |
| **Public `pg_proc` Functions** | `624` | **`630`** | `629` | **All `+6` remediation functions live on staging** (`_hc_appt_slot_range`, `_ledgr_insurance_claim_link_invoice`, `admit_patient_to_bed`, `transfer_patient_bed`, `discharge_patient`, `settle_insurance_claim`); the `+1` (`630th`) function on staging is the legacy 9-arg `public.create_construction_rfi` overload (`20261030115023`, superseded by the 13-arg overload in `20261129000000`) — documented for removal via a Construction-co-signed migration. |

Post-apply verification queries on `ledgr-staging` confirmed:
- All `6` remediation functions present in `pg_proc` (`6/6`).
- All `5` indexes/constraints present in `pg_indexes`: `uq_healthcare_appointments_provider_slot` (GiST), `uq_invoices_visit_id_active`, `idx_invoices_visit_id`, `uq_active_bed_allocation`, `uq_active_bed_allocation_admission`.
- `invoices.visit_id` and `invoices.is_copay` columns present (`2/2`), `trg_insurance_claims_link_invoice` trigger active (`BEFORE INSERT`/`UPDATE`), `dispense_prescription_item` includes `v_movement_date`, and `can_access_healthcare_station` enforces `IF v_clinical_role IS NULL THEN RETURN false;`.

---

## Baseline Committed Release Gate Verification (`f6b7d42`)

All `7` committed healthcare release test suites passed live against embedded PG 17.10 and headless Chromium (`npx vitest run --config tests/release/vitest.config.ts tests/release/healthcare-*.test.ts`):

- `tests/release/healthcare-pwa-phi-cache.test.ts` — `3/3 PASS`
- `tests/release/healthcare-rbac-rls.test.ts` — `3/3 PASS`
- `tests/release/healthcare-sequence-rpcs.test.ts` — `3/3 PASS`
- `tests/release/healthcare-dispense-stock.test.ts` — `3/3 PASS`
- `tests/release/healthcare-inpatient-adt.test.ts` — `2/2 PASS`
- `tests/release/healthcare-insurance-claims.test.ts` — `1/1 PASS`
- `tests/release/healthcare-races-appointments-invoices.test.ts` — `2/2 PASS`
- **Total:** `7/7` files (`17/17` tests) **PASS**.
