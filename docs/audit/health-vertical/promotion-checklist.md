# Production Promotion Checklist — Healthcare Vertical

**Execution Gate Verdict:** **BLOCKED — DO NOT EXECUTE**  
**Branch:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03` UTC (from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Target Production Project:** `Ledgr` (`hsuhuvuxfuufrlejsatw`) — **UNTOUCHED (`20270113000000`)**

> **Hard Entry Gates (ALL 3 MUST BE GREEN BEFORE STEP 0 RUNS):**
> 1. **Every §3 / `P0` blocker closed (or formally waived):** **FAIL** (`DEF-03`, `DEF-04a`, `DEF-04b` repo routing, `DEF-04e`, `DEF-10a`, `DEF-10c`, **`DEF-12` (reverted `P1 → P0`)** OPEN/PARTIAL; plus `DEF-02b` (vitals/stage trigger `WP-08`), `DEF-06a`/`DEF-06b`, `DEF-09` (`WP-12`), `MON-01` (`WP-13`), `DEF-10b`/`DEF-10d`, `DEF-11`/`DEF-18a`/`DEF-18b`, `DEF-13`, `DEF-14`, `DEF-19`, `ENV-SMTP-01` open).
> 2. **Prompt D (`docs/audit/health-vertical/cloud-verification-results.md`) green:** **FAIL / NOT VERIFIED** (staging `migration repair` held pending `authorization.md`, Edge Functions / GoTrue (`ENV-SMTP-01`) / staging fast gate `NOT VERIFIED`, `DEF-11`/`DEF-18a`/`DEF-18b` Realtime `FAIL` on staging).
> 3. **Human sign-off recorded in `docs/audit/health-vertical/sign-off.md`:** **MISSING** (`sign-off.md` does not exist).

---

## Step 0 — Pre-Flight Truth Checks (Read-Only Pre-Flight Run `2026-12-03` UTC; Execution Blocked Until Gates Clear)

- [x] **0a-preflight (Read-Only Check Executed `2026-12-03` UTC on `Ledgr` `hsuhuvuxfuufrlejsatw`):**
  ```sql
  SELECT b.id, b.name, b.operating_models, COUNT(br.id)::int AS branch_count
  FROM public.businesses b
  LEFT JOIN public.branches br ON br.business_id = b.id
  WHERE 'HEALTHCARE' = ANY(b.operating_models)
  GROUP BY b.id, b.name, b.operating_models
  ORDER BY b.name;
  ```
  - **Observed Production Result (`row_count = 2`):**
    1. `Demo company Ltd` (`d38e4ce8-324b-4d27-b42d-74c25c5288a7`) — `operating_models: ["PRODUCT_SALES", "PROJECT_BASED", "SERVICE_SALES", "HEALTHCARE"]` — **`branch_count = 6`**
    2. `Demo Health` (`9fcd8091-5e25-4fed-bad6-609d47ebfdde`) — `operating_models: ["HEALTHCARE"]` — **`branch_count = 0`**
  - **Stop-Rule Triggered:** `row_count > 0` (and `Demo company Ltd` has `6` branches). Re-verify and either resolve `DEF-03`/`WP-15`, ship `WP-18` interim guard accounting for existing multi-model demo orgs, or disable `HEALTHCARE` flag on non-pilot orgs before promotion.
- [x] **0b-preflight (Read-Only Production Publication & Auth Pre-Flight Executed `2026-12-03` UTC):**
  - `pg_publication_tables` (`supabase_realtime`): Production `Ledgr` ALREADY publishes `["public.medication_batches", "public.products", "public.stock_movements"]` (`puballtables: false`), and `get_project_health` reports `realtime: ACTIVE_HEALTHY`. Still requires `DEF-18a` migration in `WP-19` for repo/staging/CI parity.
  - `get_auth_config` (`Ledgr` `hsuhuvuxfuufrlejsatw`): `site_url = "https://ledgr-react-gremu.vercel.app/"`, `uri_allow_list` allows `ledgr-react.vercel.app` & `ledgr-react-gremu.vercel.app`, `smtp_host: null` (`rate_limit_email_sent: 2`), `mailer_autoconfirm: false`, `mailer_otp_length: 6`, `security_update_password_require_current_password: true`. Confirm canonical prod domain and custom SMTP before onboarding clinical users (`ENV-SMTP-01`).
- [ ] **0c. Production catalog baseline check:** Confirm `hsuhuvuxfuufrlejsatw` matches `main` (`20270113000000` / `225` migrations) via counts (`tables`, `pg_policies`, `pg_proc`) and `public.create_construction_rfi` overload state (`WP-18`) before `db push`.
- [ ] **0d. Production backup & test restore:** Verify a fresh automated/manual backup on `hsuhuvuxfuufrlejsatw` AND complete a verified test restore into an isolated scratch project/branch (`DEF-12` P0 gate).

---

## §3 Promotion Gates — ALL MUST PASS BEFORE EXECUTION

| Gate | Requirement | Current State (`2026-12-03`) | Blocking? |
| :--- | :--- | :--- | :---: |
| **G1. Authorization File** | `docs/audit/health-vertical/authorization.md` populated with exact `who / scope / date` + maintenance-window announcement confirmation | **MISSING** (`hold_writes_until_details`) | **YES** |
| **G2. Staging `migration repair`** | `20261203121602`–`20261203121740` repaired to `20270114`–`20270119` on `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`) | **HELD** | **YES** |
| **G3. Open `P0` Defect Closure** | Close `DEF-03` (`WP-15` + interim `WP-18`), `DEF-04a` & `DEF-04b` (`WP-05`), `DEF-04e` (`WP-06`), `DEF-10a` & `DEF-10c` (`WP-07`), **`DEF-12` (`WP-14`: backup export + documented restore drill)** | **7 `P0` OPEN** (`defects.md`) | **YES** |
| **G4. `DEF-02b` Trigger or Acceptance** | Close `DEF-02b` (`BEFORE UPDATE` trigger enforcing `triage_write` on `patient_visits` vitals/stage in `WP-08`) or record signed compensating-controls acceptance | **OPEN (`WP-08`)** | **YES** |
| **G5. Realtime Publication & Health (`DEF-18a/18b`)** | Commit `DEF-18a` `supabase_realtime` publication migration (`WP-19`) + restore `ledgr-staging` `realtime` `ACTIVE_HEALTHY` (`DEF-18b`) + re-check prod publication | **Staging `UNHEALTHY` / `0` pub rows** | **YES** |
| **G6. Prompt D Cloud Checks & Auth (`ENV-SMTP-01`)** | Fix staging `site_url` (currently `https://ledgr-react-prod.vercel.app`) & SMTP, verify prod auth config, and run live HTTPS/WSS/browser checks (`cloud-verification-results.md`) | **`NOT VERIFIED` (`ENV-SMTP-01` OPEN)** | **YES** |
| **G7. `create_construction_rfi` Overload (`WP-18`)** | Repo migration dropping legacy 9-arg overload co-signed by Construction team | **DOCUMENTED ONLY** | **YES** |
| **G8. Full Verify + `WP-12`/`WP-13`/`DEF-19`** | `npm run verify` (`default` + `LEDGR_R13_LIVE_UUID_SHAPE=1`) + excluded audit CI contract (`verify-excluded-audit-failures.mjs`); `WP-12` (`DEF-09`), `WP-13` (`MON-01`), `DEF-19` (`MEDICAL_TAX_RATE=0` review) signed off | **PARTIAL** | **YES** |
| **G9. Human Sign-Off** | `docs/audit/health-vertical/sign-off.md` signed by engineering, clinical safety, finance, and release owner | **MISSING** | **YES** |

---

## Step 1 — Merge & Rollout Plan (`arena/0bc31ffb-ledgr-react` → `main`)

- [ ] All remediation PRs reviewed and green in CI (`typecheck`, `lint`, `verify-excluded-audit-failures.mjs`, `npm run test`, `tests/release/healthcare-*.test.ts` on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1`).
- [ ] Single release tag created on `main` (`vYYYY.MM.DD-healthcare-r1`) after merge; release notes generated from `docs/audit/health-vertical/defects.md`.

### Current Branch Shipped WP Manifest (`90dd6332..2026-12-03`)

| WP / Artifact | Commits | Summary |
| :--- | :--- | :--- |
| Audit Baseline | `9f03f9b`, `e64d517` | Health vertical audit docs + 25 audit specs + v1 gate report |
| **WP-01** (`DEF-06a` drift, `DEF-07`, `DEF-08`, `DEF-11` client) | `0c515a6`, `974726d` | `generate-db-types.mjs`, `database.generated.ts`, service/dashboard/AI/inventory alignment |
| **WP-02** (`DEF-01`) | `728b7f6`, `9131c31`, `c53736a` | UUID `p_client_key` idempotency in `finalizeAndPayVisitInvoice` & `BillingPage.tsx` |
| **WP-16** (`DEF-15`) | `f70cb59`, `3e54dbb` | `20270114000000` (`dispense_prescription_item` `movement_date` + `FOR UPDATE` + COGS GL) |
| **WP-03** (`DEF-05`) | `da09e75`, `56601ab` | `swApiCachePolicy.ts` `NetworkOnly` PHI policy + `cacheWipe.ts` + Chromium PWA test |
| **WP-17** (`DEF-16`) | `ba985de`, `812d73b` | `20270115000000` (clinical sequence RPC auth & `PUBLIC`/`anon` revoke) |
| **WP-04** (`DEF-02a`) | `e8dcc6b`, `d587140` | `20270116000000` + `usePermissions.ts` (`accountant`/`auditor`/`viewer` hardening) |
| **WP-09** (`DEF-17`) | `420955e`, `113d994` | `20270117000000` (GiST appointment slot guard + active visit invoice unique index) |
| **WP-11** (`DEF-04d`, Race 5d) | `b979a1d`, `5c7790d` | `20270118000000` (`uq_active_bed_allocation` + atomic `admit`/`transfer`/`discharge` RPCs) |
| **WP-10** (`DEF-04c`) | `79f0e23`, `9fce895` | `20270119000000` (`trg_insurance_claims_link_invoice` + `settle_insurance_claim` RPC) |
| CI, Gates & Register Sync | `0613425`..`d59e44a`+ | Release CI split, excluded-audit contract CI check, Live Gate v2, staging sync & SSOT reconciliation |

---

## Step 2 — Migration Compatibility & Push Plan (`20270114000000` onward)

**Rules:** Run `supabase db push --dry-run` first, then push in exact order (`20270114000000` onward). **NEVER run `migration repair` on production.** Forward-only policy: rollback = roll-forward patch + redeploy previous app tag.

| Migration | Additive-Only? | Existing-Data Risk | Old-App Compatibility if App Rolls Back |
| :--- | :---: | :--- | :--- |
| `20270114000000_fix_dispense_stock_movement_date.sql` | Yes | None | **Compatible** (preserves signature; fixes missing `movement_date`). |
| `20270115000000_fix_healthcare_sequence_rpc_auth.sql` | No (tightens auth) | None | **Compatible** for authenticated clinical staff; rejects `anon`/non-clinical callers. |
| `20270116000000_harden_healthcare_rbac_accountant_auditor.sql` | No (tightens RLS) | None | **Tightening:** `accountant` clinical writes & `auditor` PHI reads remain blocked (`42501`). |
| `20270117000000_healthcare_appointment_and_visit_invoice_guards.sql` | Mixed (`ADD COLUMN` + `EXCLUDE USING gist` + `UNIQUE INDEX`) | Pre-check prod for overlapping slots or duplicate active primary visit invoices | **Mostly compatible**, except duplicate-invoice callers hit `23505` and overlapping-slot callers hit `23P01`. |
| `20270118000000_fix_bed_allocation_uniqueness_and_atomic_adt_rpcs.sql` | Mixed (unique index + 3 RPCs) | Pre-check prod for duplicate active `bed_allocations` | **Compatible**; concurrent double-admits hit `23505`. |
| `20270119000000_insurance_claim_invoice_sync.sql` | Yes | Verify orphan `insurance_claims` have valid `business_id`/`invoice_id` | **Compatible**. |

- [ ] Pre-flight duplicate checks passed on `hsuhuvuxfuufrlejsatw`; `supabase db push --dry-run` & `supabase db push` succeeded.

---

## Step 3–7 — Flags, Deploy, Synthetic Smoke, 72h Hypercare & Operator Sign-Off

- [ ] **Step 3–4:** Review `release-notes.md` (`LEDGR_R13_LIVE_UUID_SHAPE`, Workbox policy, `DEF-18a` Realtime pub, `DEC-03` branch binding for `billing_clerk`, `DEF-03` single-site constraint, `DEF-06b` reminder guidance).
- [ ] **Step 5 (Deploy & Synthetic Smoke):** Push migrations → deploy Vercel production release → run synthetic-org smoke (role JWT, patient search, appointment booking/conflict, dispense, split payment retry, PWA zero-PHI check) + verify cleanup.
- [ ] **Step 6 (72h Hypercare):** Monitor `record_invoice_payment`, `dispense_prescription_item`, ADT RPCs, `settle_insurance_claim`, sequence RPCs, SW/CacheStorage errors, and run daily GL tie-outs (Day 1/2/3).
- [ ] **Step 7 (Sign-Off):** Release Engineering Lead (`PENDING`), Database/Security Reviewer (`PENDING`), Clinical/Product Owner (`PENDING` in `sign-off.md`).
