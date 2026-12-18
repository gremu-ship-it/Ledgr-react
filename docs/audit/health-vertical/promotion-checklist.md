# Production Promotion Checklist — Healthcare Vertical

**Execution Gate Verdict:** **BLOCKED — DO NOT EXECUTE (RELEASE PATH: GATED RELEASE TRAIN)**  
**Branch:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03` UTC (Locked SSOT `v1.1`, from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Target Production Project:** `Ledgr` (`hsuhuvuxfuufrlejsatw`) — **UNTOUCHED (`20270113000000`)**

> **Redaction note (2026-12-17):** the Vercel team slug recorded in this checklist is redacted as `<VERCEL_TEAM_SLUG>`. No substitute hostname is implied; the pre-flighted value below is unchanged apart from the redaction, and it remains in public Git history. The Step 0b action itself is unaffected: re-read the live `site_url` / `uri_allow_list` from `get_auth_config` rather than trusting this record.

> **Hard Entry Gates (ALL 4 MUST BE GREEN BEFORE STEP 0 EXECUTION RUNS):**
> 1. **Every §3 / `P0` blocker closed (or formally waived):** **PARTIAL (`0` Local `P0` Open; Cloud Step 0b PITR Pending):** `DEF-03` (`WP-15`) & `DEF-10b` (`WP-08b`) closed locally & verified live in PG 17.10 (`WP-18` interim 2nd-branch guard lifted). *(Closed locally in `WP-07`/`08a`/`08b`/`05`/`06`/`14`/`15`: `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-02b`, `DEF-04a`, `DEF-04a-RPC`, `DEF-04b`, `DEF-04e`, `DEF-12`, `DEF-03`; Step 0b cloud PITR metadata still pending.)*
> 2. **Prompt D (`docs/audit/health-vertical/cloud-verification-results.md`) green:** **FAIL / NOT VERIFIED** (staging `migration repair` held pending `authorization.md`, Edge Functions / Realtime (`DEF-18a`/`DEF-18b`) / staging fast gate `NOT VERIFIED`).
> 3. **Custom SMTP configured AND live-tested on BOTH staging AND production (`ENV-SMTP-01` / `WP-19b`):** **FAIL** (`smtp_host: null` on both `ledgr-staging` and `Ledgr` prod; staging `site_url` points to prod origin).
> 4. **Human sign-off recorded in `docs/audit/health-vertical/sign-off.md`:** **MISSING**.

---

## Step 0 — Pre-Flight Truth & Config-vs-Repo Sweep Checks

- [x] **0a. Production `HEALTHCARE` orgs & classification (Read-Only Executed `2026-12-03` UTC on `hsuhuvuxfuufrlejsatw`):**
  ```sql
  SELECT b.id, b.name, b.operating_models, COUNT(br.id)::int AS branch_count
  FROM public.businesses b
  LEFT JOIN public.branches br ON br.business_id = b.id
  WHERE 'HEALTHCARE' = ANY(b.operating_models)
  GROUP BY b.id, b.name, b.operating_models
  ORDER BY b.name;
  ```
  - **Observed Production Orgs (`row_count = 2`, both internal demo/evaluation — Gated Release Train):**
    1. **`Demo company Ltd`** (`d38e4ce8-324b-4d27-b42d-74c25c5288a7`): `["PRODUCT_SALES", "PROJECT_BASED", "SERVICE_SALES", "HEALTHCARE"]`, **`6` branches**, `0` clinical rows, `28` invoices (`2026-11-24`), `4` members (`clinical_role: null`).
    2. **`Demo Health`** (`<HEALTHCARE_ORG_ID>`): `["HEALTHCARE"]`, **`0` branches**, `6` patients (`2026-11-28`), `6` visits (`2026-11-29`), `1` Rx, `1` lab order, `0` invoices/claims, `4` members (`2 × stakeholder` invites `2026-12-02`, `clinical_role: null`).
  - **Pre-promotion confirmation:** Confirm with Product/Ops whether `Demo Health` remains strictly internal-only (or paused) until promotion and ensure `WP-18` accounts for `Demo company Ltd`'s `6` pre-existing multi-model branches.

- [ ] **0b. Production Config-vs-Repo Sweep Checklist (`Ledgr` `hsuhuvuxfuufrlejsatw` vs `supabase/`):**
  - [x] *(Pre-flighted `2026-12-03` UTC)* `pg_publication_tables` (`supabase_realtime`): Prod already publishes `["public.medication_batches", "public.products", "public.stock_movements"]` out-of-band (`puballtables: false`); `WP-19a` must commit the idempotent `DO`-block publication migration (`DEF-18a`) so staging/CI/repo match prod.
  - [x] *(Pre-flighted `2026-12-03` UTC)* `get_project_health`: Prod `realtime` = `ACTIVE_HEALTHY` (`ledgr-staging` `realtime` = `UNHEALTHY`, `DEF-18b`).
  - [x] *(Pre-flighted `2026-12-03` UTC)* `get_auth_config` (`ENV-SMTP-01` / `WP-19b`): Prod `site_url = "https://ledgr-react-<VERCEL_TEAM_SLUG>.vercel.app/"`, `smtp_host: null` (`rate_limit_email_sent: 2`), `mailer_autoconfirm: false`, `mailer_otp_length: 6`, `security_update_password_require_current_password: true` (vs staging `site_url = "https://ledgr-react-prod.vercel.app"`, `smtp_host: null`, `otp_length: 8`). **Must configure & test SMTP on BOTH staging and prod + verify canonical `site_url` / `uri_allow_list`.**
  - [ ] Compare production `supabase_migrations.schema_migrations` (`225` rows @ `20270113000000`), `pg_tables`, `pg_policies`, and `pg_proc` against local clean replay (including `public.create_construction_rfi` overload state for `WP-18` and the `LEDGR_R13_LIVE_UUID_SHAPE` 7 legacy column types).
  - [ ] Inspect Edge Function secrets/env vars (`RESEND_API_KEY` / SMTP / Stripe / AI keys) and `verify_jwt` flags on prod vs `supabase/functions/`.
  - [ ] Verify production Supabase plan tier, PITR/backup retention window, fresh backup timestamp, and **execute a verified test restore** into an isolated scratch project (`DEF-12` P0 gate).

---

## §3 Promotion Gates — ALL MUST PASS BEFORE EXECUTION

| Gate | Requirement | Current State (`2026-12-03`) | Blocking? |
| :--- | :--- | :--- | :---: |
| **G1. Authorization File** | `docs/audit/health-vertical/authorization.md` populated (`who / scope / date` + maintenance-window announcement) | **MISSING** (`hold_writes_until_details`) | **YES** |
| **G2. Staging `migration repair`** | `20261203121602`–`20261203121740` repaired to `20270114`–`20270119` on `ledgr-staging` | **HELD** | **YES** |
| **G3. Open `P0` Defect Closure** | Close `DEF-03` (`WP-15`) + verify prod PITR/backup retention (Step 0b) | **PARTIAL (`0` local `P0` open; `DEF-03` closed locally & PG 17.10; Step 0b cloud PITR metadata pending)** | **YES** |
| **G4. Hard SMTP Gate (`ENV-SMTP-01` / `WP-19b`)** | Custom SMTP configured **AND live invite/OTP/reset email tested** on **BOTH staging AND production**, with canonical `site_url` / `uri_allow_list` verified | **FAIL (`smtp_host: null` on BOTH)** | **YES** |
| **G5. Realtime Publication & Health (`WP-19a/19b`)** | Commit idempotent `DO`-block `supabase_realtime` migration (`DEF-18a`) + restore staging `realtime` live WS delivery (`DEF-18b`) + re-check prod | **`DEF-18a` (`20270126000000`) closed locally; staging `0` pub rows & `db_connected: false` (`WP-19b`)** | **YES** |
| **G6. Prompt D Cloud Checks** | Execute live HTTPS/WSS/browser checks for 8 Edge Functions, GoTrue, Realtime (`DEF-11`), & staging PWA smoke | **`NOT VERIFIED`** | **YES** |
| **G7. `WP-18` Overload + Prod Sweep** | Drop 9-arg `create_construction_rfi` via Construction-co-signed migration + Step 0b config-vs-repo sweep clean | **PARTIAL (`20270123000000` + 2nd-branch guard committed locally; Step 0b prod sweep pending)** | **YES** |
| **G8. Full Verify + `WP-12`/`WP-13`/`DEF-19`** | `npm run verify` (`default` + `LEDGR_R13_LIVE_UUID_SHAPE=1`) + `verify-excluded-audit-failures.mjs`; `WP-12`, `WP-13`, `DEF-19` closed/signed off | **PASS locally (`WP-12`, `WP-13`, `DEF-19` closed in `WP-19a`; pending final human sign-off)** | **YES** |
| **G9. Human Sign-Off** | `docs/audit/health-vertical/sign-off.md` signed by engineering, clinical safety, finance, and release owner | **MISSING** | **YES** |

---

## Step 1 — Merge & Rollout Ordering (`Migrations-Before-App` Rule)

> **MANDATORY DEPLOYMENT ORDER (`Migrations-Before-App`):**  
> **Database migrations (`Step 2` / `Step 5a`) MUST be pushed and verified BEFORE deploying the new frontend bundle (`Step 5b`).**  
> **Why (`ADT` & Claims RPCs):** The updated frontend calls `admit_patient_to_bed`, `transfer_patient_bed`, `discharge_patient` (`20270118000000`), `settle_insurance_claim` (`20270119000000`), and `WP-05`/`WP-08a` DB objects. PR #467 removes the legacy `isRpcMissingError` client-side ADT shim; these three RPCs are required and missing commands fail closed. Confirm the migrations and grants in each target environment before deploying that frontend. PR status, production readiness and 72-hour hypercare must be verified separately.

- [ ] All remediation PRs (`WP-07` → `WP-08a` → `WP-05` → `WP-06` → `WP-14` → `WP-18` → `WP-12` → `WP-13` → `WP-15`) reviewed and green (`typecheck`, `lint`, `verify-excluded-audit-failures.mjs`, `npm run test`, `tests/release/healthcare-*.test.ts` on both shapes).
- [ ] Single release tag created on `main` (`vYYYY.MM.DD-healthcare-r1`) after merge.

---

## Step 2 — Migration Compatibility & Push Plan (`20270114000000` onward)

**Rules:** Run `supabase db push --dry-run` first, then push in exact order (`20270114000000` onward + `WP-08a`, `WP-05`, `WP-06`, `WP-18`, `WP-15`, and upcoming `WP-08b`/`WP-19a` migrations). **NEVER run `migration repair` on production.** Forward-only policy: rollback = roll-forward patch + redeploy previous app tag.

| Migration | Additive-Only? | Existing-Data Risk | Old-App Compatibility if App Rolls Back |
| :--- | :---: | :--- | :--- |
| `20270114000000_fix_dispense_stock_movement_date.sql` | Yes | None | **Compatible**. |
| `20270115000000_fix_healthcare_sequence_rpc_auth.sql` | No (tightens auth) | None | **Compatible** for clinical staff; rejects `anon`/non-clinical callers. |
| `20270116000000_harden_healthcare_rbac_accountant_auditor.sql` | No (tightens RLS) | None | **Tightening:** `accountant` writes & `auditor` PHI reads stay blocked (`42501`). |
| `20270117000000_healthcare_appointment_and_visit_invoice_guards.sql` | Mixed | Pre-check prod for overlapping slots or duplicate active primary visit invoices | **Mostly compatible** (`23505`/`23P01` reject races). |
| `20270118000000_fix_bed_allocation_uniqueness_and_atomic_adt_rpcs.sql` | Mixed | Pre-check prod for duplicate active `bed_allocations` | **Compatible** with older clients; the WP-20 frontend requires these ADT RPCs to be present. |
| `20270119000000_insurance_claim_invoice_sync.sql` | Yes | Verify orphan `insurance_claims` have valid `business_id`/`invoice_id` | **Compatible**. |
| `20270120000000_healthcare_triage_trigger_audit_and_force_rls.sql` | Yes | None (`FORCE RLS` + triage trigger + clinical audit triggers) | **Tightening:** non-`triage_write` vitals/stage updates blocked (`42501`). |
| `20270121000000_healthcare_atomic_invoice_finalize_and_pay.sql` | Yes | None (adds `finalize_visit_invoice` & `finalize_and_pay_visit_invoice` RPCs) | **Compatible** (client retains fail-closed `isVisitInvoiceRpcMissingError` fallback until verified in prod). |
| `20270122000000_healthcare_atomic_receive_medication_batch.sql` | Yes | None (adds `receive_medication_batch` RPC) | **Compatible** (client retains fail-closed `isReceiveBatchRpcMissingError` fallback until verified in prod). |
| `20270123000000_drop_legacy_9arg_create_construction_rfi.sql` | Yes (`DROP IF EXISTS`) | Drops superseded 9-arg `create_construction_rfi` overload (`WP-18`) | **Compatible** (app calls 13-arg overload with defaults). |
| `20270124000000_healthcare_multi_site_branch_isolation.sql` | Yes (nullable `branch_id` + triggers + RLS + RPCs) | Adds `branch_id` columns/indexes across operational healthcare tables, `_hc_sync_branch_id` parent-inheritance triggers, `can_access_healthcare_branch` RLS policies, and branch-aware `receive_medication_batch` (12-arg) / `dispense_prescription_item` / ADT RPCs (`WP-15`) | **Tightening + Compatible** (existing `branch_id IS NULL` rows remain org-readable until assigned; 11-arg `receive_medication_batch` replaced by 12-arg with default `NULL`). |
| `20270125000000_healthcare_consultation_signed_lock_and_addenda.sql` | Yes (additive `draft` default + new addenda table) | Adds `status`, `signed_at`, `signed_by`, `BEFORE UPDATE/DELETE` immutability trigger on `clinical_consultations`, `sign_clinical_consultation` RPC, and append-only `clinical_consultation_addenda` (`FORCE RLS` + audit trigger) (`WP-08b`) | **Compatible** (existing rows default to `'draft'`; signed notes lock against overwrites). |
| `20270126000000_healthcare_realtime_publication_and_tax_config.sql` | Yes (idempotent `DO` block + `businesses` columns with defaults) | Idempotently registers 7 healthcare tables in `supabase_realtime` (`DEF-18a`) and adds `businesses.healthcare_tax_mode` (`'exempt'` default) & `healthcare_taxable_categories` (`DEF-19`) (`WP-19a`) | **Compatible** (existing businesses remain `'exempt'` at `0%`; publication block skips existing entries). |

---

## Step 3 & Step 4 — Flags, SMTP Verification & Operational Prerequisites

- [ ] `release-notes.md` reviewed (`LEDGR_R13_LIVE_UUID_SHAPE`, Workbox policy, `WP-19a` idempotent publication, `DEC-03` `billing_clerk` branch binding, `WP-15` multi-site `branch_id` isolation).
- [ ] **SMTP Verified (`ENV-SMTP-01`):** Send & confirm live invite + password-reset + OTP emails on both `ledgr-staging` and `Ledgr` production.

---

## Step 5 — Deploy & Production Smoke (Explicit Org Isolation & Cleanup)

- [ ] **5a. Push DB migrations FIRST (`supabase db push`)** and verify `20270114000000`+ and `supabase_realtime` publication.
- [ ] **5b. Deploy Frontend App SECOND** from release tag (Vercel deployment ID: `PENDING`).
- [ ] **5c. Smoke Test on Isolated Consented/Synthetic Org Only:**
  - **Existing Production `HEALTHCARE` Orgs Guarded During Smoke:** Confirm smoke runs on a dedicated synthetic test org (or explicitly consented **`Demo Health` (`<HEALTHCARE_ORG_ID>`)** with full post-smoke cleanup) and **NEVER alters real/unrelated data in `Demo company Ltd` (`d38e4ce8-324b-4d27-b42d-74c25c5288a7`)**.
  - Verify: Clinical JWT/`clinical_role`, Patient search, Appointment booking + conflict (`23P01`), Dispense (`dispense_prescription_item`), Split payment + UUID retry (`DEF-01`), PWA CacheStorage/IndexedDB zero-PHI check, and SMTP invite delivery.

---

## Step 6 — 72-Hour Hypercare & Post-Promotion Cleanup (`WP-20`)

- [ ] **Monitored Orgs (Named Explicitly):** Watch telemetry, GL, and clinical writes separately across:
  - **`Demo company Ltd`** (`d38e4ce8-324b-4d27-b42d-74c25c5288a7` — multi-model, `6` branches)
  - **`Demo Health`** (`<HEALTHCARE_ORG_ID>` — `HEALTHCARE` demo/evaluation org)
  - Any newly onboarded pilot clinic org(s).
- [ ] **RPC & Runtime Error Dashboard (72h window):** `record_invoice_payment`, `dispense_prescription_item`, ADT RPCs (`admit`/`transfer`/`discharge`), `settle_insurance_claim`, sequence RPCs, `patient_visits` `triage_write` trigger (`WP-08a`), and SW/CacheStorage errors.
- [ ] **Daily GL Tie-Outs (Day 1 / Day 2 / Day 3):** Trial Balance, Inventory vs GL `1141`, AR Subledger vs GL `1131`, Claims ↔ Invoices.
- [ ] **Post-Promotion Cleanup (`WP-20`):** PR #467 removes the legacy non-atomic ADT fallback; confirm review, merge and deployment, verify target-environment RPCs and grants, and complete the 72-hour hypercare checks above. This checklist does not certify that those operational gates are complete.

---

## Step 7 — Operator Sign-Offs

| Role | Name / Handle | Decision | Timestamp (UTC) | Notes |
| :--- | :--- | :---: | :--- | :--- |
| Release Engineering Lead | `PENDING` | `PENDING` | `PENDING` | Migrations-before-app deploy & `WP-20` follow-up |
| Database / Security Reviewer | `PENDING` | `PENDING` | `PENDING` | Step 0b config-vs-repo sweep, restore drill, SMTP check |
| Clinical / Product Owner (`sign-off.md`) | `PENDING` | `PENDING` | `PENDING` | §3 `8` `P0` blockers, `Demo Health` disposition, Prompt D |
