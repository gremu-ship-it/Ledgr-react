# CORE-005 / CORE-007 Design Note: Audit Chain Writer & Verifier Alignment

**Status:** Proposed for implementation on branch `arena/eee61245-ledgr-react`
**Findings:** `CORE-005` (P1 — financial-integrity / assurance), `CORE-007` (P2 — `audit_log.resource_id` production vs repository type drift)
**Date:** 2026-12-17

---

## 1. Context & Measured Production Reality

Read-only inspection of production (`hsuhuvuxfuufrlejsatw`), staging (`bkxzgkurcqvccsdjmqzg`), and the repository migration corpus established two root causes behind `CORE-005` and `CORE-007`:

1. **Unresolved `uuid` vs `text` parameter mismatch (`42883`, `CORE-007`)**
   - Production `public.audit_log.resource_id` is nullable `uuid`; the repository base schema and staging define nullable `text`.
   - `public.verify_audit_chain(uuid, text)` (`20261220000000_audit_triggers_and_verifier_fix.sql`) passes `r.resource_id` directly to `public.audit_chain_hash(..., text, ...)` without `::text`. On production, every call to `verify_audit_chain` fails before returning any row with SQLSTATE `42883` (`function public.audit_chain_hash(..., uuid, ...) does not exist`).

2. **Two incompatible audit-hash schemes (`CORE-005`)**
   - **Scheme 1 (canonical `audit_chain_hash`, business-wide predecessor):** Used by `_ledgr_audit_append` (`log_manual_audit_event`, `_ledgr_pos_audit_entry` / `post_pos_sale`), `log_employee_audit_event`, `log_healthcare_audit_event`, `update_business_operating_models`, `_ledgr_create_business_with_owner_core`, `void_supplier_bill`, `reverse_invoice_payment`, and `void_invoice`. Looks up `prev_hash` across the entire `business_id` (`ORDER BY id DESC LIMIT 1`) and hashes `(prev_hash, business_id, user_id, occurred_at, event_type, resource_type, resource_id::text, resource_ref, old_values, new_values, notes)`.
   - **Scheme 2 (legacy `log_table_change`, per-resource predecessor):** Adopted from production by `20270128000200_round5_adopt_prod_protective_triggers.sql` across 11 keeper tables on fresh DBs (16 triggers across 12 tables on production). Looks up `prev_hash` scoped to `(business_id, resource_type)` (`ORDER BY occurred_at DESC, id DESC LIMIT 1`) and computes `encode(extensions.digest(COALESCE(prev_hash, 'GENESIS') || '|' || COALESCE(resource_id::text, '') || '|' || TG_OP || '|' || COALESCE(new_values::text, '') || '|' || occurred_at::text, 'sha256'), 'hex')`.
   - **Production distribution (31,988 rows measured read-only on `hsuhuvuxfuufrlejsatw`, 0 null `entry_hash`):**
     - `31,713` DML rows (`INSERT`/`UPDATE`/`DELETE`): `0` match Scheme 1; `31,713` (100%) match Scheme 2 (`(occurred_at AT TIME ZONE 'UTC')::text || '+00'`).
     - `275` non-DML rows: `136` match Scheme 1 (`business_operating_models_updated` 83, `employee_updated` 26, `employee_created` 9, `business_created` 8, `patient_visits_updated` 4, `patient_visits_created` 3, `supplier_bill.voided` 2, `patients_created` 1); `138` match Scheme 2 (`journal_entry_reversed` 73, `expense_auto_voided` 56, `invoice_auto_voided` 9); `1` `invoice.voided` row matches neither because `20270215000000` passed a shorter `new_values` and `'Voided: ' || p_reason_text` to `audit_chain_hash` than what it inserted into `audit_log`.
     - **Predecessor links on production:** `31,835` Scheme 2 rows link via `(business_id, resource_type)`; `128` Scheme 1 rows link via business-wide `id DESC`; `8` `business_created` rows carry `prev_hash = NULL` (because `_ledgr_create_business_with_owner_core` hardcoded `NULL` after `businesses`, `business_users`, and `seed_new_business` had already triggered `log_table_change` rows); `16` pre-lock concurrent `log_table_change` rows show pre-lock predecessor collisions.

3. **Concurrency and ordering defects**
   - Audit writers read `SELECT entry_hash ... ORDER BY id DESC LIMIT 1` without a per-business serialization lock, allowing concurrent transactions on the same business to read the same `prev_hash` and fork the chain.
   - `verify_audit_chain` previously ordered its scan by `ORDER BY al.occurred_at ASC, al.id ASC`. Because `occurred_at` defaults to transaction-start `now()`, concurrent transactions that serialize at commit/insert time can have `id` order differ from `occurred_at` order while every writer links by `ORDER BY id DESC LIMIT 1`.

---

## 2. Target Architecture

### 2.1 Single canonical writer contract going forward
All post-cutover writes to `public.audit_log` use **Scheme 1 (`public.audit_chain_hash`) with a business-wide predecessor chain (`ORDER BY id DESC LIMIT 1`)**:

1. **`public.log_table_change()`**:
   - Acquires a per-business transaction-scoped advisory lock: `PERFORM pg_advisory_xact_lock(hashtext('audit_log'), hashtext(v_business_id::text));`
   - Computes `v_changed` (`text[]`) on `UPDATE` before redacting PII.
   - Redacts PII on `v_old` / `v_new` via `public._redact_audit_pii(...)`.
   - Captures `v_user_id := auth.uid()`, looks up `v_email` from `auth.users`, and resolves `v_ip := COALESCE(NULLIF(current_setting('app.client_ip', true), '')::inet, public._audit_request_ip())`.
   - Looks up `v_prev_hash` business-wide (`WHERE business_id = v_business_id ORDER BY id DESC LIMIT 1`).
   - Computes `v_entry_hash := public.audit_chain_hash(v_prev_hash, v_business_id, v_user_id, v_now, TG_OP, TG_TABLE_NAME, v_resource_id::text, v_resource_ref, v_old, v_new, NULL)`.
   - Preserves `changed_fields`, `session_id`, `user_agent`, `user_email`, `prev_hash`, `entry_hash`, `_redact_audit_pii`, and `_audit_request_ip`, and writes `v_resource_id` (`uuid`) directly so the body works identically on both `uuid` (production) and `text` (repository/staging) `audit_log.resource_id` column shapes.

2. **`public._ledgr_create_business_with_owner_core(...)`**:
   - Keeps its exact 18-parameter signature and core provisioning logic from `20260815000000` (renamed in `20261019000001`).
   - Acquires `pg_advisory_xact_lock(hashtext('audit_log'), hashtext(v_biz_id::text))`, uses a single `v_now := now()`, looks up `v_prev` from `public.audit_log WHERE business_id = v_biz_id ORDER BY id DESC LIMIT 1` (linking after the `businesses`, `business_users`, and `seed_new_business` trigger rows), resolves `public._audit_request_ip()`, and computes `audit_chain_hash` with matching values.

3. **`public.void_invoice(...)`**:
   - Preserves the `20270215000000` void/reversal semantics and signature.
   - Acquires `pg_advisory_xact_lock(hashtext('audit_log'), hashtext(v_invoice.business_id::text))` immediately before reading `v_prev`, builds `v_old_values` and `v_new_values` once, and passes identical `v_new_values` and `p_reason_text` to both `public.audit_chain_hash(...)` and `INSERT INTO public.audit_log`.

4. **Per-business serialization across remaining canonical writers**:
   - Add `PERFORM pg_advisory_xact_lock(hashtext('audit_log'), hashtext(<business_id>::text));` before reading `v_prev` in:
     - `public._ledgr_audit_append(...)` (covers `log_manual_audit_event` and `_ledgr_pos_audit_entry` / `post_pos_sale`)
     - `public.log_healthcare_audit_event()`
     - `public.update_business_operating_models(uuid, text[])`
     - `public.void_supplier_bill(...)`
     - `public.reverse_invoice_payment(...)`
   - **`public.log_employee_audit_event()` is intentionally left untouched**: `20270220000000_pin_log_employee_audit_event_body.sql` and `tests/database/employee_audit_body.test.js` pin its exact `md5(prosrc)` (`dfbdf9e4397f8c213bc1157a04e99302`, 1971 bytes), and it already uses Scheme 1 (`audit_chain_hash` + business-wide `ORDER BY id DESC LIMIT 1`).

### 2.2 Versioned cut-over watermark (no historical row edits)
Historical rows on production must remain immutable and untouched (`prevent_audit_log_modification`). To avoid rewriting historical hashes while keeping post-cutover verification strictly single-scheme:

- Create `ledgr_private.audit_chain_cutovers` (in `ledgr_private`, RLS-enabled, all privileges revoked from `PUBLIC`, `anon`, `authenticated`, `service_role`, excluded from `public` PostgREST schema and generated client types):
  - Records `cutover_version text PRIMARY KEY`, `legacy_max_id bigint NOT NULL`, and `applied_at timestamptz NOT NULL DEFAULT now()`.
  - At migration apply time, inserts `('20270302000000', COALESCE((SELECT MAX(id) FROM public.audit_log), 0))` idempotently (`ON CONFLICT DO NOTHING`).
- **`public.verify_audit_chain(p_business_id uuid, p_resource_type text DEFAULT NULL)`**:
  - Preserves exact signature, `SECURITY DEFINER`, authorization guard (`public.can_read_audit(p_business_id)`), and return columns.
  - Casts `r.resource_id::text` into `public.audit_chain_hash(...)` and into the returned `resource_id` column, eliminating the `42883` runtime failure on production.
  - Scans `FROM public.audit_log al WHERE al.business_id = p_business_id ORDER BY al.id ASC` (matching every writer's `ORDER BY id DESC LIMIT 1` append order), walking the full business stream before applying `p_resource_type` to `RETURN NEXT`.
  - Reads `v_legacy_max_id` from `ledgr_private.audit_chain_cutovers WHERE cutover_version = '20270302000000'`.
  - **Post-cutover rows (`r.id > v_legacy_max_id` — 100% of rows on fresh DBs and all new rows on production):**
    - Verified strictly against **Scheme 1 only**:
      `r.entry_hash = audit_chain_hash(...)` **AND** `r.prev_hash IS NOT DISTINCT FROM v_prev_biz_entry`.
    - No legacy hash or per-resource predecessor fallback is accepted.
  - **Pre-cutover historical rows (`r.id <= v_legacy_max_id`, reachable only on databases that already had `audit_log` rows before migration apply):**
    - Verified deterministically against the writer contract that produced them:
      1. Valid Scheme 1 row (`r.entry_hash = v_expected_canonical AND r.prev_hash IS NOT DISTINCT FROM v_prev_biz_entry`), **or**
      2. Valid Scheme 2 row (`r.entry_hash = v_expected_legacy_utc AND r.prev_hash IS NOT DISTINCT FROM (v_prev_res_map ->> r.resource_type)`), where `v_expected_legacy_utc` recomputes `encode(extensions.digest(COALESCE(r.prev_hash, 'GENESIS') || '|' || COALESCE(r.resource_id::text, '') || '|' || r.event_type || '|' || COALESCE(r.new_values::text, '') || '|' || (r.occurred_at AT TIME ZONE 'UTC')::text || '+00', 'sha256'), 'hex')`.
    - Any tampered pre-cutover row or historical anomaly fails `chain_valid = false` cleanly rather than being masked, while intact historical Scheme 1 and Scheme 2 rows validate `true`.

---

## 3. Compatibility, Invariants & Verification Plan

1. **Migration corpus & manifest invariants**:
   - New migration `supabase/migrations/20270302000000_align_audit_chain_core_005.sql` sits above `productionHead` (`20270227000000`) in `supabase/migrations.manifest.json`, leaving all sealed migrations untouched.
   - All `CREATE OR REPLACE FUNCTION public.*` statements use `AS $$ ... $$` and retain every `tests/ci/command-suite-profile.test.mjs` audit marker (`_redact_audit_pii`, `_redact_healthcare_audit_phi`, `_audit_request_ip`, `user_email`, `prev_hash`, `entry_hash`) and `tests/ci/typed-column-writes.test.mjs` declarations (`v_changed text[]`).
   - Generated database types (`node scripts/database/generate-db-types.mjs --check`) remain unchanged because the cutover ledger lives in `ledgr_private`.

2. **Database & release verification**:
   - `tests/database/workflow_accounting.test.js` executes end-to-end against both repository and production column shapes and passes `verify_audit_chain` with `0` invalid rows.
   - Reclassify `workflow_accounting.test.js` out of `tests/release/expected-failure-contracts.mjs` into `tests/release/legacy-database-ports.test.ts` (`LEGACY.PORT.WORKFLOW-ACCOUNTING`) and align `tests/ci/release-gate-policy.test.mjs`.
   - Add `tests/database/audit_chain_alignment_core_005.test.js` (registered in `legacy-database-ports.test.ts`) exercising:
     - both production (`uuid`) and repository (`text`) `audit_log.resource_id` shapes;
     - `log_table_change` across financial/accounting tables (`businesses`, `accounts`, `invoices`, `expenses`, `journal_entries`, `journal_lines`), `create_business_with_owner`, `void_invoice`, and `log_manual_audit_event` verified together by `verify_audit_chain`;
     - strict post-cutover rejection of tampered hashes, broken `prev_hash` links, and legacy Scheme 2 hashes when `id > legacy_max_id`;
     - pre-cutover dual-scheme compatibility and tamper detection when `legacy_max_id > 0` (simulated pre-cutover Scheme 1 + Scheme 2 fixture rows transitioning seamlessly across the cutover watermark);
     - concurrent multi-session writes serialized cleanly without chain forks.
