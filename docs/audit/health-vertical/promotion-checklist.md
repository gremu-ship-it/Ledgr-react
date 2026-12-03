# Production Promotion Checklist — Healthcare Vertical

**Execution Gate Verdict:** **BLOCKED — DO NOT EXECUTE**  
**Branch:** `arena/0bc31ffb-ledgr-react` @ `1fcbbc3` (from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Target Production Project:** `Ledgr` (`hsuhuvuxfuufrlejsatw`) — **UNTOUCHED (`20270113000000`)**

> **Hard Entry Gates (ALL 3 MUST BE GREEN BEFORE STEP 0 RUNS):**
> 1. **Every §3 / `P0` blocker closed (or formally waived):** **FAIL** (`DEF-03`, `DEF-04a`, `DEF-04b` repo routing, `DEF-04e`, `DEF-10a`, `DEF-10c`, **`DEF-12` (reverted `P1 → P0`)** OPEN/PARTIAL; plus `DEF-11` blocked by **`DEF-18`** on cloud config and `DEF-06a`/`DEF-06b`/`DEF-09`/`DEF-10b`/`DEF-10d`/`DEF-13`/`DEF-14`/`ENV-SMTP-01`/`MON-01` open).
> 2. **Prompt D (`docs/audit/health-vertical/cloud-verification-results.md`) green:** **FAIL / NOT VERIFIED** (staging `migration repair` held pending `authorization.md`, Edge Functions / GoTrue (`ENV-SMTP-01`) / staging fast gate `NOT VERIFIED`, `DEF-11`/`DEF-18` Realtime `FAIL` with `0` tables in `supabase_realtime` and staging `realtime` `UNHEALTHY`).
> 3. **Human sign-off recorded in `docs/audit/health-vertical/sign-off.md`:** **MISSING** (`sign-off.md` does not exist).

---

## Step 0 — Pre-Flight Truth Checks (NOT EXECUTED — Production Forbidden Until Gates Clear)

- [ ] **0a. Production `HEALTHCARE` tenant check:** Run strictly read-only against `Ledgr` (`hsuhuvuxfuufrlejsatw`):
  ```sql
  SELECT b.id, b.name, b.operating_models
  FROM public.businesses b
  WHERE 'HEALTHCARE' = ANY(b.operating_models);
  ```
  - **Stop rule:** If `row_count > 0`, **STOP immediately** — open defects (`DEF-03`, `DEF-04a`, `DEF-04e`, `DEF-10a`, `DEF-10c`, `DEF-12`, `DEF-11`/`DEF-18`, etc.) are live production incidents; decide hotfix vs disabling `HEALTHCARE` feature flag before proceeding.
- [ ] **0b. Production catalog baseline check:** Confirm `hsuhuvuxfuufrlejsatw` matches `main` (`20270113000000` / `225` migrations) via counts (`tables`, `pg_policies`, `pg_proc`) and spot-diff against `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`) before `db push`.
- [ ] **0c. Production backup & test restore:** Verify a fresh automated/manual backup on `hsuhuvuxfuufrlejsatw` AND complete a verified test restore into an isolated scratch project/branch.

---

## Step 1 — Merge Plan (`arena/0bc31ffb-ledgr-react` → `main`)

- [ ] All remediation PRs reviewed and green in CI (`typecheck`, `lint`, `npm run test`, `tests/release/healthcare-*.test.ts` on both default and `LEDGR_R13_LIVE_UUID_SHAPE=1`).
- [ ] Single release tag created on `main` (e.g., `vYYYY.MM.DD-healthcare-r1`) after merge.
- [ ] Release notes / changelog generated from `docs/audit/health-vertical/defects.md` (`docs/audit/health-vertical/release-notes.md`).

### Current Branch Commit & WP Manifest (`90dd6332..1fcbbc3`)

| WP / Artifact | Commits | Summary |
| :--- | :--- | :--- |
| Audit Baseline | `9f03f9b`, `e64d517` | Health vertical audit docs + 25 audit specs + v1 gate report |
| **WP-01** (`DEF-06a` drift, `DEF-07`, `DEF-08`, `DEF-11` client) | `0c515a6`, `974726d` | `generate-db-types.mjs`, `database.generated.ts`, service/dashboard/AI/inventory alignment |
| **WP-02** (`DEF-01`) | `728b7f6`, `9131c31`, `c53736a` | UUID `p_client_key` idempotency in `finalizeAndPayVisitInvoice` & `BillingPage.tsx` |
| **WP-16** (`DEF-15`) | `f70cb59`, `3e54dbb` | `20270114000000` (`dispense_prescription_item` `movement_date` + `FOR UPDATE` + COGS GL) |
| **WP-03** (`DEF-05`) | `da09e75`, `56601ab` | `swApiCachePolicy.ts` `NetworkOnly` PHI policy + `cacheWipe.ts` + Chromium PWA test |
| **WP-17** (`DEF-16`) | `ba985de`, `812d73b` | `20270115000000` (clinical sequence RPC auth & `PUBLIC`/`anon` revoke) |
| **WP-04** (`DEF-02`) | `e8dcc6b`, `d587140` | `20270116000000` + `usePermissions.ts` (`accountant`/`auditor`/`viewer` hardening) |
| **WP-09** (`+DEF-17`) | `420955e`, `113d994` | `20270117000000` (GiST appointment slot guard + active visit invoice unique index) |
| **WP-11** (`DEF-04d`, Race 5d) | `b979a1d`, `5c7790d` | `20270118000000` (`uq_active_bed_allocation` + atomic `admit`/`transfer`/`discharge` RPCs) |
| **WP-10** (`DEF-04c`) | `79f0e23`, `9fce895` | `20270119000000` (`trg_insurance_claims_link_invoice` + `settle_insurance_claim` RPC) |
| CI & Verification Docs | `0613425`, `f6b7d42`, `e067078`, `12d88f3`, `1fcbbc3` | Release CI split, Live Gate v2 report, staging sync & read-only cloud reconciliation |

---

## Step 2 — Migration Compatibility & Push Plan (`20270114000000` onward)

**Rules:** Run `supabase db push --dry-run` first, then push in exact order (`20270114000000` onward). **NEVER run `migration repair` on production.** Forward-only policy: rollback = roll-forward patch + redeploy previous app tag.

### App-Compatibility & Additive-Only Audit

| Migration | Additive-Only? | Existing-Data Risk | Old-App Compatibility if App Rolls Back |
| :--- | :---: | :--- | :--- |
| `20270114000000_fix_dispense_stock_movement_date.sql` | Yes (body fix, same signature) | None | **Compatible** (preserves signature; fixes missing `movement_date`). |
| `20270115000000_fix_healthcare_sequence_rpc_auth.sql` | No (tightens auth + `REVOKE anon/PUBLIC`) | None | **Compatible** for authenticated clinical staff; rejects `anon`/non-clinical callers. |
| `20270116000000_harden_healthcare_rbac_accountant_auditor.sql` | No (tightens RLS helpers) | None | **Tightening:** `accountant` clinical writes & `auditor` PHI reads remain blocked (`42501`) even on older UI tags. |
| `20270117000000_healthcare_appointment_and_visit_invoice_guards.sql` | Mixed (`ADD COLUMN` + `EXCLUDE USING gist` + `UNIQUE INDEX`) | **Pre-check prod** for existing overlapping doctor slots or duplicate active primary visit invoices before push | **Mostly compatible** (`visit_id`/`is_copay` nullable/defaulted), except duplicate-invoice callers hit `23505` and overlapping-slot callers hit `23P01`. |
| `20270118000000_fix_bed_allocation_uniqueness_and_atomic_adt_rpcs.sql` | Mixed (replaces unique index + adds 3 RPCs) | **Pre-check prod** for duplicate active `bed_allocations` by `bed_id` or `admission_id` before push | **Compatible** for single non-conflicting writes; concurrent double-admits hit `23505`. New RPCs simply unused by old tag. |
| `20270119000000_insurance_claim_invoice_sync.sql` | Yes (backfill + `BEFORE` trigger + new RPC) | Verify orphan `insurance_claims` have valid `business_id`/`invoice_id` | **Compatible** (`settle_insurance_claim` unused by old tag; trigger auto-links `invoice_id` when visit has a primary invoice). |

- [ ] Pre-flight duplicate checks passed on `hsuhuvuxfuufrlejsatw` for `healthcare_appointments`, `invoices`, and `bed_allocations`.
- [ ] `supabase db push --dry-run` reviewed (timestamp: `PENDING`).
- [ ] `supabase db push` succeeded cleanly (`20270114000000`–`20270119000000`, timestamp: `PENDING`).

---

## Step 3 & Step 4 — Flags & Operational Prerequisites

- [ ] `docs/audit/health-vertical/release-notes.md` reviewed (`LEDGR_R13_LIVE_UUID_SHAPE` status, Workbox `ledgr-api-cache` / `ledgr-rq-cache` policy, Realtime publication migration for `DEF-11`).
- [ ] Support/onboarding runbook updated for DEC-03 (`cashier` / `billing_clerk` requires `branch_id`), single-site clinic guidance (`DEF-03`), and outbound reminder link guidance (`DEF-06b`).

---

## Step 5 — Deploy & Production Smoke (One Consented / Synthetic Org Only)

- [ ] **5a.** Database migrations pushed (`20270114000000` onward) + `supabase_realtime` publication verified if `DEF-11` migration is included.
- [ ] **5b.** Frontend app deployed from release tag (Vercel production deployment ID: `PENDING`).
- [ ] **5c.** Smoke test executed on one consented/synthetic org (cleanup verified):
  - [ ] Login & clinical role JWT / `business_users.clinical_role` resolution
  - [ ] Patient search
  - [ ] Appointment booking (including conflict rejection)
  - [ ] Pharmacy dispense (`dispense_prescription_item`)
  - [ ] Visit invoice creation + split payment + idempotent retry (`DEF-01`)
  - [ ] PWA CacheStorage (`ledgr-api-cache`) & IndexedDB (`ledgr-rq-cache`) zero-PHI verification

---

## Step 6 — 72-Hour Hypercare Monitoring

- [ ] **Error-rate dashboard active (72h window: `PENDING` → `PENDING`):**
  - Payment RPC (`record_invoice_payment`, `42501` / `23505` / `22023`)
  - Pharmacy dispense (`dispense_prescription_item`, `23502` / stock locks)
  - Inpatient ADT (`admit_patient_to_bed`, `transfer_patient_bed`, `discharge_patient`, `23505`)
  - Insurance claims (`settle_insurance_claim`, `trg_insurance_claims_link_invoice`)
  - Clinical sequence RPCs (`next_admission_number`, `next_claim_number`, `next_specimen_barcode`)
  - Service Worker / CacheStorage runtime errors
- [ ] **Daily GL tie-outs (Day 1 / Day 2 / Day 3):** Trial Balance, Inventory vs GL `1141`, AR Subledger vs GL `1131`, Claims ↔ Invoices.
- [ ] **Audit-trigger coverage report:** Confirmed post-release (`DEF-10d` status documented).

---

## Step 7 — Operator Sign-Offs

| Role | Name / Handle | Decision | Timestamp (UTC) | Notes |
| :--- | :--- | :---: | :--- | :--- |
| Release Engineering Lead | `PENDING` | `PENDING` | `PENDING` | Merge, tag, `db push`, Vercel deploy |
| Database / Security Reviewer | `PENDING` | `PENDING` | `PENDING` | Backup/restore & migration pre-checks |
| Clinical / Product Owner (`sign-off.md`) | `PENDING` | `PENDING` | `PENDING` | §3 blockers & Prompt D clearance |
