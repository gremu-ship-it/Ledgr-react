# Health & Clinic Vertical — Live Verification Gate Results

**Branch:** `arena/0bc31ffb-ledgr-react`  
**Commit Evaluated:** `9131c31` (WP-01 + WP-02 Green; branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Execution Date:** `2026-12-03` (UTC)  
**Target Safety:** Zero production (`Ledgr` / `hsuhuvuxfuufrlejsatw`) or real staging (`ledgr-staging` / `bkxzgkurcqvccsdjmqzg`) mutations; 100% synthetic patients/organisations on disposable local runtime engines.

---

## 0. Runtime Environment & Grounding Disclosure

| Layer | Runtime Used | Status | Scope Limitation |
| :--- | :--- | :---: | :--- |
| **PostgreSQL / RLS / Triggers / RPCs** | Disposable `embedded-postgres` v17.10 (`tests/release/database.mjs`), replaying all `148` `supabase/migrations/*.sql` (`20250101000000`–`20270113000000`) with `SET LOCAL ROLE authenticated` and `request.jwt.claims` | **LIVE EXECUTED** | Real PostgreSQL 17.10 engine, schemas, indexes, triggers, constraints, and `SECURITY DEFINER` RPCs; `auth`/`storage`/`cron`/`net` shimmed per `tests/release/bootstrap.sql`. |
| **Frontend PWA / Workbox SW / IndexedDB / CacheStorage** | Production Vite `dist/` built with `VITE_SUPABASE_URL=https://r094.invalid`, `VITE_SUPABASE_ANON_KEY=r094-anon`; real headless Chromium (`playwright-core` + `@sparticuz/chromium`) with Workbox `dist/sw.js` and local TLS terminator (`r094.invalid`) | **LIVE EXECUTED** | Real Chromium browser, real Workbox Service Worker, real Cache Storage & IndexedDB; backend REST/Auth responses served by local TLS PostgREST-shaped stub (no live PostgREST/GoTrue/Realtime server). |
| **Cloud / Docker Supabase Stack (Edge Functions, Realtime WS, GoTrue)** | Docker / Podman / `supabase start` unavailable in sandbox | **NOT VERIFIED** | Edge Functions (`ai-assistant`, etc.), GoTrue email invite delivery, and Postgres Realtime WebSocket subscriptions did not run against live Supabase containers. |

---

## Summary Scorecard (Items 1–7)

| Gate Item | Outcome | Key Observed Evidence |
| :--- | :---: | :--- |
| **1. Schema Drift** | **PASS (schema types) / FAIL (policy & multi-site gaps)** | `generate-db-types.mjs --check` **PASS** (`187` public tables, `456` policies, `623` functions); **0/24** healthcare tables have `FORCE ROW LEVEL SECURITY` or `branch_id`; **10** non-healthcare public tables have 0 policies. |
| **2. Multi-Role / Multi-Site / Multi-Tenant RLS Matrix** | **FAIL** | **0 / 1,440** cross-tenant leaks (`PASS`), **but** **125** cross-site (`Site 1` → `Site 2`) `SELECT`s allowed across clinical roles, `accountant` has full clinical R/W (`24/24 SELECT`, `22/24 INSERT`, `24/24 UPDATE`), and `auditor` reads **24/24** PHI tables. |
| **3. Healthcare RPC Runtime & `DEF-01`** | **FAIL (`DEF-01` FIXED; 4 RPC bugs open)** | Legacy `hc-pay:<uuid>:50:<date>` payload **REPRODUCED** (`22P02`); **WP-02 `finalizeAndPayVisitInvoice` fix VERIFIED LIVE** against PG 17.10 (`65 + 65` split paid with 2 distinct UUIDs + idempotent retry `rowCount: 1`); **4 other live RPC failures remain**: `dispense_prescription_item` (`23502` on `stock_movements.movement_date`), `next_specimen_barcode` (`lab_tech` `42501`), `next_claim_number` (`billing_clerk` `42501`), and `next_admission_number` (`nurse` `42501`). |
| **4. E2E Financial & Stock Reconciliation** | **FAIL** | Invoice `130` → pay `50 + 80` → idempotent retry → `AR=0`, `Rev=130`, `0` unbalanced journals **PASS**; **however**, `dispense_prescription_item` crashes (`23502`), submitted claim `80` has `0` linked `invoice_id` (`tied: false`), and **0** healthcare dispense-return/refund RPCs exist. |
| **5. Concurrency Races (2 independent PG clients)** | **FAIL (4 / 4)** | Slot double-booking (`bothSucceeded: true`), batch dispense (`23502` crash for both callers), visit duplicate invoice (`bothSucceeded: true`), and bed admit race (`2` different patients concurrently admitted to the same bed, `activeAdmsOnBed: 2`). |
| **6. PWA Cache Storage & IndexedDB PHI Audit** | **FAIL** | Workbox `ledgr-api-cache` stored real synthetic PHI (`patient_visits` + `patients` + `contacts`: `SYNTH-MRN-9001`, `Chisomo`, `Penicillin`, `Synthetic fever 38.5C`); `ledgr-rq-cache` stored `SYNTH-MRN-9001`/`Chisomo`; `switchBusiness` wiped `ledgr-rq-cache` **but left Clinic A PHI in `ledgr-api-cache`**; `logout` wiped `ledgr-api-cache` and `ledgr-rq-cache` (`0` PHI). |
| **7. Cross-Vertical Regression Smoke (Before & After Healthcare)** | **PASS** | Construction (`create_project`), Manufacturing (`save_bom_version`), and Retail/POS (`post_pos_sale_plan_gated`, stock `20 -> 19 -> 18`) succeeded identically before `20261229000000` and after `20270113000000`; construction owner sees `0` `patients` rows. |

---

## 1. Schema Drift & Live Catalog Verification

**Outcome:** **PASS on generated TS contract (`WP-01`); FAIL on RLS hardening & multi-site columns**

- `node scripts/database/generate-db-types.mjs --check`:  
  `generate-db-types: PASS — src/dal/types/database.generated.ts matches supabase/migrations/*.sql.`
- Live `embedded-postgres` v17.10 catalog counts after replaying all `148` migrations through `20270113000000_healthcare_catalogue_pricing.sql`:
  - `public` base tables: **`187`**
  - `pg_policies` in `public`: **`456`**
  - `pg_proc` functions in `public`: **`623`**
  - Healthcare tables (`24`): **0 / 24** have `relforcerowsecurity = true` (`FORCE ROW LEVEL SECURITY`); **0 / 24** have a `branch_id` column.
  - Non-healthcare public tables with 0 RLS policies (`10`): `ai_insights_usage`, `api_usage`, `business_terms_acceptances`, `phone_accounts`, `pos_approvals`, `pos_corrections`, `pos_held_orders`, `profiles`, `subscription_reminders_sent`, `support_agent_usage`.

---

## 2. Multi-Role / Multi-Site / Multi-Tenant RLS Matrix

**Outcome:** **FAIL** (cross-tenant isolation **PASS**; cross-site isolation **FAIL**; non-clinical `accountant`/`auditor` separation **FAIL**)

- **Test design:** `4,320` live SQL probes (`15` identities × `24` healthcare tables × `3` scopes [`ownSite` Clinic A Site 1, `otherSite` Clinic A Site 2, `otherTenant` Clinic B] × `4` ops [`SELECT`, `INSERT`, `UPDATE`, `DELETE`]) under `SET LOCAL ROLE authenticated` + `request.jwt.claims`. Clinical identities in Clinic A (`reception`, `nurse`, `clinician`, `lab_tech`, `radiologist`, `pharmacist`, `billing_clerk`, `medical_director`) were assigned `branch_id = Clinic A Site 1` with conservative base roles (`viewer`, except `cashier` for `billing_clerk`/`reception`) so only `clinical_role` governed clinical access.

| Identity (`role` / `clinical_role`) | Own Site (`A1`) S / I / U / D | Other Site (`A2`) `SELECT` | Other Tenant (`B`) Any Op | Verdict |
| :--- | :---: | :---: | :---: | :---: |
| `owner` (`clinical_role = NULL`) | `24 / 22* / 24 / 16*` | `24 / 24` (**FAIL** no site scope) | `0 / 24` | **FAIL (site)** |
| `admin` (`clinical_role = NULL`) | `24 / 22* / 24 / 16*` | `24 / 24` | `0 / 24` | **FAIL (site)** |
| `accountant` (`clinical_role = NULL`) | **`24 / 22* / 24 / 16*`** | `24 / 24` | `0 / 24` | **FAIL (`accountant` writes clinical tables)** |
| `viewer` (`clinical_role = NULL`) | `0 / 0 / 0 / 0` | `0 / 24` | `0 / 24` | **PASS** |
| `auditor` (`clinical_role = NULL`) | **`24 / 0 / 0 / 0`** | `24 / 24` | `0 / 24` | **FAIL (`auditor` reads all 24 PHI tables)** |
| `clinical:reception` (`cashier`/`reception`) | `6 / 3 / 3 / 1` | **`6 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `clinical:nurse` (`viewer`/`nurse`) | `19 / 7 / 9 / 5` | **`19 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `clinical:clinician` (`viewer`/`clinician`) | `24 / 17 / 19 / 12` | **`24 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `clinical:lab_tech` (`viewer`/`lab_tech`) | `7 / 3 / 3 / 3` | **`7 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `clinical:radiologist` (`viewer`/`radiologist`) | `6 / 2 / 2 / 2` | **`6 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `clinical:pharmacist` (`viewer`/`pharmacist`) | `16 / 4 / 4 / 1` | **`16 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `clinical:billing_clerk` (`cashier`/`billing_clerk`) | `23 / 8 / 8 / 5` | **`23 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `clinical:medical_director` (`viewer`/`medical_director`) | `24 / 22* / 24 / 16*` | **`24 / 24`** (cross-site read) | `0 / 24` | **FAIL (site)** |
| `other_tenant:B_owner` (Clinic B owner) | `0 / 0 / 0 / 0` (on A1) | `0 / 24` (on A2) | `24 / 24` (own B rows) | **PASS** |
| `construction_only:owner` (Construction tenant) | `0 / 0 / 0 / 0` | `0 / 24` | `0 / 24` | **PASS** |

\*Note: `22/24` on `INSERT` for `owner`/`admin`/`accountant`/`medical_director` reflects `23505` unique index conflicts on `patient_admissions` (`uq_active_patient_admission`) and `bed_allocations` (`uq_active_bed_allocation`), proving RLS `WITH CHECK` allowed insertion; `16/24` on `DELETE` reflects `23503` FK restrictions from child rows, proving RLS `USING` allowed deletion.  
Total cross-tenant leaks across all `1,440` cross-tenant probes: **`0`**.  
Total cross-site `SELECT`s allowed to Site 1 clinical staff against Site 2 rows: **`125`**.

---

## 3. Healthcare RPC Runtime & `DEF-01` Verification

**Outcome:** **FAIL** (`DEF-01` reproduced on legacy key & **verified fixed live** via `finalizeAndPayVisitInvoice` at `9131c31`; 4 additional RPC runtime failures remain open)

| RPC / Probe | Caller | Observed Result | Verdict |
| :--- | :--- | :--- | :---: |
| `record_invoice_payment(jsonb, 'hc-pay:<uuid>:50:<date>')` (`DEF-01` repro) | `A_owner` | **CRASHED**: `SQLSTATE 22P02: invalid input syntax for type uuid: "hc-pay:ece8cee6-a445-4ab0-a63d-c1e264b21a06:50:2026-12-03"` | **Reproduced** |
| `finalizeAndPayVisitInvoice` (WP-02 fix @ `9131c31`, unmocked TS → `InvoiceRepository.recordPayment` → PG 17.10 `record_invoice_payment`) | `A_owner` | **Split `65 + 65` on `130` invoice:** sent 2 distinct UUIDs (`017c47b4-...`, `489b6b64-...`), settled `partially_paid -> paid` (`amountDue: 0`, `visitCompleted: true`, `2` rows). **Retry with explicit UUID (`5a0ccd02-...`):** both calls returned `paid`, `amountPaid: 50`, `retryRowCount: 1` (idempotent). | **PASS (DEF-01 Fixed)** |
| `record_invoice_payment(jsonb, <valid-uuid>)` (direct SQL) | `A_owner` | Returned `{ invoice: { status: "partially_paid", amount_paid: 50, amount_due: 80 }, payment: { amount: 50 }, idempotent: false, journal_entry_id: "496a1977-..." }` | **PASS (with UUID)** |
| `dispense_prescription_item(bizA, rxItem, batch, 1, ...)` | `A_pharmacist` & `A_owner` | **BOTH CRASHED**: `SQLSTATE 23502: null value in column "movement_date" of relation "stock_movements" violates not-null constraint` (line 174 of `dispense_prescription_item`) whenever `inventory_locations` exists | **FAIL (New P0 Bug)** |
| `next_specimen_barcode(bizA)` | `A_lab_tech` (`viewer`/`lab_tech`) | **REJECTED**: `SQLSTATE 42501: You do not have access to this business.` (checks `can_read_financial_data`; succeeds for `A_owner` → `'SMP-2026-0001'`) | **FAIL (Role Bug)** |
| `next_claim_number(bizA)` | `A_billing_clerk` (`cashier`/`billing_clerk`) | **REJECTED**: `SQLSTATE 42501: Not authorised to create claims for this business.` (succeeds for `A_owner` → `'CLM-2026-0001'`) | **FAIL (Role Bug)** |
| `next_admission_number(bizA)` | `A_nurse` (`viewer`/`nurse`) | **REJECTED**: `SQLSTATE 42501: Not authorised to admit patients for this business.` (succeeds for `A_owner` → `'ADM-2026-0001'`) | **FAIL (Role Bug)** |
| `get_clinical_role(bizA)` | `A_nurse` / `A_viewer` | `'nurse'` / `null` | **PASS** |
| `can_read_clinical_notes` / `can_write_clinical_notes` / `can_access_healthcare_station('patients_write')` | `A_viewer` (`clinical_role=NULL`) | `false` / `false` / `false` | **PASS** |
| `can_access_healthcare_station(bizA, 'triage_write')` | `A_nurse` | `true` | **PASS** |
| `accept_invitation_membership` (`service_role`) | Invite for `viewer` + `nurse` | `{ success: true, role: "viewer", clinical_role: "nurse" }` persisted in `business_users` | **PASS** |
| `ai_context(bizA, branchA1)` | `A_owner` | Returned full JSON payload (`kpis`, `company`, `monthlyTrend[12]`, `branch_id`) | **PASS** |

---

## 4. End-to-End Financial, Stock & Month-End Tie-Out Reconciliation

**Outcome:** **FAIL** (GL payment settlement & idempotency PASS; pharmacy dispense blocked by `23502`, claims unlinked, healthcare refunds absent)

- **Clean Clinic (`Clinic Recon Synthetic`):**
  1. Seeded opening stock `10` units @ `40` MWK (`medication_batches.quantity_on_hand = 10`, `inventory_balances.quantity_on_hand = 10`, opening journal `DR 1141 400 / CR 3100 400`).
  2. **Dispense `2` via `dispense_prescription_item`:** **FAILED** with `23502` (`null value in column "movement_date" of relation "stock_movements" violates not-null constraint`). Batch qty remained `10`; subledger qty remained `10`.
  3. **Invoice `130` (`INV-RECON-130`, `sent`) + AR journal (`DR 1131 130 / CR 4110 130`) + Pay `50` (`cash`) + Pay `80` (`airtel_money`) + Idempotent Retry of `80` (`record_invoice_payment` with real UUID `p_client_key`):** **PASSED** — `status = 'paid'`, `totalAmount = 130`, `amountPaid = 130`, `paymentCount = 2`, `pay80Retry.idempotent === true`.
  4. **Balanced GL check:** `unbalancedJournalsCount = 0`. Posted GL summary (`journal_lines` joined to `accounts`):
     - `1110` Cash on Hand: `DR 50.00`
     - `1125` Mobile Money — Airtel Money: `DR 80.00`
     - `1131` Trade Debtors: `DR 130.00 / CR 130.00` (net `0.00`)
     - `1141` Trading Stock: `DR 400.00`
     - `3100` Share Capital: `CR 400.00`
     - `4110` Sales — Goods: `CR 130.00`
  5. **Refund / Return reversal RPCs:** `pg_proc` scan returned `['manufacturing_wo_record_return', 'process_pos_return_command', 'refund_pos_sale_command', 'return_construction_materials_to_store', 'return_project_materials', 'reverse_journal_entry', 'reverse_pay_run']` — **zero healthcare dispensation-return or visit-billing-refund RPCs exist**.
- **Month-End Tie-Outs:**
  - Revenue (`130`) ↔ GL `4110` (`130`): **PASS**
  - AR (`0`) ↔ Open Invoices (`0`): **PASS**
  - Stock Valuation (`10 × 40 = 400`) ↔ GL `1141` (`400`): **PASS** (because dispense failed and rolled back)
  - Submitted Insurance Claims (`80`) ↔ Linked Invoices (`submittedClaimsWithInvoice = 0`): **FAIL (`tied: false`)**

---

## 5. Concurrency Races (Two Concurrent PostgreSQL Connections)

**Outcome:** **FAIL (4 / 4)**

| Race Scenario | Concurrent Execution | Observed Outcome | Verdict |
| :--- | :--- | :--- | :---: |
| **5a. Parallel booking of one slot** (`A_owner` vs `A_admin`, same doctor/date/`14:30`) | Two `Promise.all` commits on `c2` & `c3` | **Both succeeded** (`b2f00b99-...`, `b1e8336c-...`); 2 overlapping scheduled appointments persisted | **FAIL** |
| **5b. Parallel dispensing from one batch** (`qty_on_hand = 2`, two concurrent `qty = 2` dispenses) | Two `Promise.all` calls to `dispense_prescription_item` | **Both failed** with `23502` (`stock_movements.movement_date` NOT NULL); `batchRemaining = 2` | **FAIL** |
| **5c. Parallel invoice creation for one visit** (`generateVisitInvoice` insert + `patient_visits.invoice_id` update) | Two `Promise.all` commits on `c2` & `c3` | **Both succeeded** (`f231a8f5-...`, `14b07639-...`), creating 2 non-void draft invoices for one visit | **FAIL** |
| **5d. Parallel admits to one bed** (two fresh unadmitted patients `patConc1`, `patConc2` racing for `BED-CONC-1`) | Two `Promise.all` commits (`patient_admissions` + `bed_allocations` + `hospital_beds` update) | **Both succeeded** (`9b6f9f79-...`, `c1912f28-...`); **`activeAdmsOnBed = 2`** open `bed_allocations` on the same bed | **FAIL** |

---

## 6. PWA Runtime, Cache Storage & IndexedDB PHI Audit

**Outcome:** **FAIL** (Workbox SW caches PHI REST responses; `switchBusiness` fails to clear Workbox cache; `logout` clears all PHI caches)

- **Execution:** Built real `dist/` (`VITE_SUPABASE_URL=https://r094.invalid`, `VITE_SUPABASE_ANON_KEY=r094-anon`, Workbox `dist/sw.js` with `258` precache entries), launched real headless Chromium with PAC/TLS proxy to `https://r094.invalid`, verified `navigator.serviceWorker.controller` active, navigated `/healthcare/patients` → `/healthcare/consultation` → `/healthcare/lab` → `/healthcare/billing` (observed `patient_visits`, `patients`, `contacts`, `insurance_providers`, `accounts`, `products`, `branches`, `departments` REST traffic), then triggered UI `BusinessSwitcher` (`Clinic A Synthetic` → `Clinic B Synthetic`) and UI `Sign Out`.

| Storage Surface | After Patients → Consultation → Lab → Billing | After `switchBusiness` (Clinic A → Clinic B) | After `logout` (UI Sign Out) |
| :--- | :--- | :--- | :--- |
| **Cache Storage: `ledgr-api-cache`** | **FAIL — `10` entries; `6` PHI marker hits** (`patient_visits?select=*,patient:patients(*)` & `contacts` containing `SYNTH-MRN-9001`, `Chisomo`, `Penicillin`, `Synthetic fever 38.5C`) | **FAIL — `17` entries; `6` PHI marker hits STILL PRESENT** for Clinic A (`switchBusiness` did not purge `ledgr-api-cache`) | **PASS — Cache deleted** (`ledgr-api-cache` absent from `caches.keys()`) |
| **IndexedDB: `ledgr-rq-cache`** | **FAIL — `1` record (`2,695` bytes) containing `SYNTH-MRN-9001`, `Chisomo`** | **PASS — `1` record (`2,376` bytes), `0` Clinic A PHI hits** (Clinic A entry evicted/replaced) | **PASS — `0` records (`2` bytes), `0` PHI hits** |
| **IndexedDB: `ledgr-offline`** | `0` records, `0` PHI | `0` records, `0` PHI | `0` records, `0` PHI |
| **IndexedDB: `workbox-expiration`** | `11` URL metadata records (`0` PHI body) | `18` URL metadata records (`0` PHI body) | `18` URL metadata records (`0` PHI body; timestamps/URLs only) |
| **`localStorage` / `sessionStorage`** | `sb-r094-auth-token`, `ledgr-app-store`, `ledgr-notifications` (`0` PHI) | `0` PHI | `sb-r094-auth-token` removed; `0` PHI |

---

## 7. Cross-Vertical Regression Smoke (Before & After Healthcare Migrations)

**Outcome:** **PASS**

- **Before `20261229000000_healthcare_clinic_foundation.sql`:**
  - Construction: `create_project` succeeded (`3c51acd2-...` / `8a351ca8-...`).
  - Manufacturing: `save_bom_version` succeeded (`3118b9e4-...`).
  - Retail/POS: `post_pos_sale_plan_gated` succeeded (`INV-0001`, balanced journal + COGS entry, stock `20 → 19`).
- **After `20270113000000_healthcare_catalogue_pricing.sql`:**
  - Construction: `create_project` succeeded (`0da3bd57-...`); `SELECT count(*) FROM public.patients` as Construction owner returned `0`.
  - Manufacturing: `save_bom_version` succeeded (`4d190966-...`).
  - Retail/POS: `post_pos_sale_plan_gated` succeeded (`INV-0002`, balanced journal + COGS entry, stock `19 → 18`).

---

## New Live Runtime Defects Identified (Not Previously Triggered Under Unit Mocks)

1. **`dispense_prescription_item` `NOT NULL` crash (`SQLSTATE 23502`):** Line 174 inserts into `public.stock_movements` without `movement_date`, crashing 100% of pharmacy dispenses whenever `inventory_locations` exists for the business.
2. **Clinical role helper RPC rejections (`SQLSTATE 42501`):** `next_specimen_barcode` rejects `lab_tech` (`viewer` base role), `next_claim_number` rejects `billing_clerk` (`cashier` base role), and `next_admission_number` rejects `nurse` (`viewer` base role) when assigned conservative base roles.
3. **Concurrent bed double-admission confirmed (`activeAdmsOnBed = 2`):** Two distinct patients concurrently admitted to the same bed both succeeded and inserted open `bed_allocations` rows.
4. **Live `switchBusiness` PHI cache retention in `ledgr-api-cache`:** Confirmed in real Chromium that Workbox keeps Clinic A `patient_visits` + `patients` + `contacts` JSON responses in `ledgr-api-cache` after switching to Clinic B.
