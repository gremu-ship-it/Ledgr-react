# Health & Clinic Vertical — Staging Cloud Verification Results

**Branch:** `arena/0bc31ffb-ledgr-react`  
**HEAD Evaluated:** `12d88f3` (code gate @ `f6b7d42`, branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`; amended `2026-12-03` UTC)  
**Execution Date:** `2026-12-03` (UTC — authoritative `date -u` clock)  
**Target Environment:** `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`, PostgreSQL `17.6.1.164`)  
**Production Safety:** Zero mutation queries run against production (`Ledgr` / `hsuhuvuxfuufrlejsatw`, which remains untouched at `20270113000000`; strictly read-only pre-flight inspection added in `2026-12-03` register sync for `HEALTHCARE` orgs, `supabase_realtime` publication, and GoTrue auth config).  
**Write Hold Status:** **ACTIVE — ZERO STAGING WRITES PERFORMED IN THIS RUN.** `docs/audit/health-vertical/authorization.md` (who / scope / date) and shared-channel maintenance-window announcement are pending; per operator instruction (`hold_writes_until_details`), Step 0 `migration repair` and Steps 1–4 live write/network probes were **not** executed.

> **Redaction note (2026-12-17):** the Vercel team slug recorded in this document is redacted as `<VERCEL_TEAM_SLUG>`. No substitute hostname is implied — the observations below are unchanged, and the redacted value remains in public Git history.

---

## Executive Summary

| Step | Scope | Verdict | Summary of Findings |
| :---: | :--- | :---: | :--- |
| **0a** | Migration History & Catalog Reconciliation (Read-Only) | **PASS** | `supabase/migrations/*.sql` has **`231`** files (correcting the prior `154` typo), matching **`231`** rows in `ledgr-staging`'s `supabase_migrations.schema_migrations`. `225` versions (`20250101000000`–`20270113000000`) match 1-to-1; **`0`** staging-only pre-existing versions exist. The only 6 version mismatches are `20261203121602`–`20261203121740` (representing `20270114000000`–`20270119000000`). The `630th` function on `ledgr-staging` is the legacy 9-arg `public.create_construction_rfi` overload (`20261030115023`). |
| **0b** | Staging-Only `migration repair` Execution | **NOT VERIFIED (HELD)** | Transactional repair SQL prepared below; held until `docs/audit/health-vertical/authorization.md` and shared-channel maintenance-window announcement are recorded. |
| **1** | Edge Functions (`8` target functions) | **NOT VERIFIED** *(Metadata Checked)* | `list_edge_functions` confirms all `8` functions are `ACTIVE` on `ledgr-staging` (`verify_jwt: false`). Live HTTPS invocations, role JWT vs `service_role` RLS checks, error paths, and zero-PHI log checks could not run (write hold + sandbox outbound allowlist blocks `*.supabase.co`). |
| **2** | GoTrue Auth / Invite / OTP / JWT Claims | **NOT VERIFIED** *(Config Audited)* | `get_auth_config` & `get_project_health` (`GoTrue v2.199.0`, `ACTIVE_HEALTHY`) surfaced staging config blockers: `site_url` & `uri_allow_list` point to `https://ledgr-react-prod.vercel.app`, `smtp_host: null`, `mailer_autoconfirm: false`, `rate_limit_email_sent: 2`, and `hook_custom_access_token_enabled: false`. Live invite/accept/OTP/JWT exchange not run. |
| **3** | Realtime (`DEF-11`) on `medication_batches`, `stock_movements`, `products` | **FAIL (Config/Health) / NOT VERIFIED (WS)** | Live read-only inspection on `ledgr-staging` found **two hard blockers**: (1) `pg_publication_tables` for `supabase_realtime` contains **`0` tables** (`puballtables: false`; no migration in the repo adds any table to `supabase_realtime`), and (2) `get_project_health` reports `realtime` is **`UNHEALTHY`** (`"Service health check failed"`). Live WSS + Clinic B RLS isolation could not run. |
| **4** | Fast Gate Subset on Staging | **PARTIAL (`4a` PASS / `4b–4d` NOT VERIFIED)** | Read-only catalog re-diff confirmed **`187` base tables / `456` policies / `630` functions** (`PASS`). `DEF-01` payment + retry, dispense + cleanup, and staging-pointed Playwright PWA probe remain `NOT VERIFIED` (write hold + sandbox `*.supabase.co` egress block). |

---

## Step 0 — Read-Only Migration History & `pg_proc` Reconciliation

### 0.1 Why `231` vs `154` (Correction to Prior Docs)

Prior `docs/audit/health-vertical/live-verification-results.md` stated `154` repository migration files. Direct filesystem enumeration of `supabase/migrations/*.sql` confirms there are actually **`231` migration files** (`20250101000000_base_schema.sql` through `20270119000000_insurance_claim_invoice_sync.sql`), matching the **`231` rows** in `ledgr-staging`'s `supabase_migrations.schema_migrations`:

- **Matched 1-to-1 (`225` migrations):** `20250101000000` (`base_schema`) through `20270113000000` (`healthcare_clinical_rbac_and_invitations`) match identically by version and name between the repository and `ledgr-staging`.
- **Pre-existing staging-only versions:** **`0`** (zero).
- **Version-timestamp mismatch (`6` migrations):** The 6 healthcare remediation migrations (`WP-16`, `WP-17`, `WP-04`, `WP-09`, `WP-11`, `WP-10`) were applied to `ledgr-staging` via the Supabase MCP `create_migration` tool, which stamps `supabase_migrations.schema_migrations.version` with the **UTC execution timestamp** (`20261203121602`–`20261203121740`) rather than the repository filename version (`20270114000000`–`20270119000000`).

### 0.2 Exact Reconciliation Table (6 Divergent Entries)

| # | Repo Version | Repo File (`supabase/migrations/`) | Repo Content SHA-256 | Staging `schema_migrations.version` | Staging `name` | `statement_count` |
| :-: | :--- | :--- | :--- | :--- | :--- | :-: |
| 1 | `20270114000000` | `20270114000000_fix_dispense_stock_movement_date.sql` | `9a24f036f65c4379e5b46186ed1b1dd7b220dbb3b660f5f0eceb35a2dd4c45dc` | `20261203121602` | `fix_dispense_stock_movement_date` | `1` |
| 2 | `20270115000000` | `20270115000000_fix_healthcare_sequence_rpc_auth.sql` | `ddfa808de25cd9ff25e0bdb24a3d7587c3b85f8866ec0a6e560414927f25ead5` | `20261203121619` | `fix_healthcare_sequence_rpc_auth` | `1` |
| 3 | `20270116000000` | `20270116000000_harden_healthcare_rbac_accountant_auditor.sql` | `c7ddf0a02faedc96ba9375fef9e726a223d5b841770853efadc2d38ba496ea2b` | `20261203121632` | `harden_healthcare_rbac_accountant_auditor` | `1` |
| 4 | `20270117000000` | `20270117000000_healthcare_appointment_and_visit_invoice_guards.sql` | `a40d23dfce59dc8b2854cf0f55724ff4e60d031b3ed303813f99594af6b4ced1` | `20261203121647` | `healthcare_appointment_and_visit_invoice_guards` | `1` |
| 5 | `20270118000000` | `20270118000000_fix_bed_allocation_uniqueness_and_atomic_adt_rpcs.sql` | `ca44fa8541f74d3e38dd4e4444cbc992b682e8122271a50510ffc14a` | `20261203121718` | `fix_bed_allocation_uniqueness_and_atomic_adt_rpcs` | `1` |
| 6 | `20270119000000` | `20270119000000_insurance_claim_invoice_sync.sql` | `35bea96da36ff3d38f820a16fde3c730d66bd5f632ef057c13fb2407d8bf2ef8` | `20261203121740` | `insurance_claim_invoice_sync` | `1` |

> **Note:** On `ledgr-staging`, each `supabase.create_migration` call stored the full SQL file as a single entry in `supabase_migrations.schema_migrations` (`statement_count = 1`). All 6 DDL units are already active in staging's `public` schema.

### 0.3 `pg_proc` Diff — Identification of the `630th` Function (`ledgr-staging` vs Local)

Querying `pg_proc` (`n.nspname = 'public' AND p.prokind IN ('f', 'p')`) confirms:
- **Local replayed PG 17.10:** `629` functions
- **`ledgr-staging` (`bkxzgkurcqvccsdjmqzg`):** `630` functions
- **Exact `+1` function on `ledgr-staging`:**

```sql
public.create_construction_rfi(
  p_business_id uuid,
  p_project_id uuid,
  p_site_id uuid,
  p_rfi_number text,
  p_title text,
  p_question text,
  p_priority text DEFAULT 'normal'::text,
  p_due_date date DEFAULT NULL::date,
  p_evidence text DEFAULT NULL::text
)
```

**Root Cause:** `supabase/migrations/20261030115023_construction_rfis_5b4a.sql` originally created the 9-argument `public.create_construction_rfi`. Later, `supabase/migrations/20261129000000_extend_construction_rfis.sql` (line 18) added:
`DROP FUNCTION IF EXISTS public.create_construction_rfi(uuid, uuid, uuid, text, text, text, text, date, text);`
before creating the 13-argument overload (adding `p_proposed_solution`, `p_boq_item_id`, `p_subcontract_id`, `p_drawing_reference`, all `DEFAULT NULL`). Clean local replay drops the 9-arg signature and retains only the 13-arg signature; `ledgr-staging` still holds **both** overloads (`prosecdef: true`). Because the 13-arg overload defaults args 10–13 to `NULL`, keeping both creates a potential PostgreSQL ambiguous-overload hazard for any 9-argument positional call.

**Keep / Drop Recommendation (Operator Decision Recorded):**
- **Document now; drop via a dedicated repository migration co-signed by the Construction vertical owner** (do **not** run an ad-hoc `DROP FUNCTION` directly against `ledgr-staging` outside a committed migration).

### 0.4 Staging-Only `migration repair` SQL (Prepared — NOT EXECUTED)

**DO NOT RUN ON PRODUCTION (`Ledgr` / `hsuhuvuxfuufrlejsatw`).**  
Run on `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`) **only after** `docs/audit/health-vertical/authorization.md` is attached and the maintenance window is announced in the shared channel:

```sql
BEGIN;

UPDATE supabase_migrations.schema_migrations
SET version = CASE version
  WHEN '20261203121602' THEN '20270114000000'
  WHEN '20261203121619' THEN '20270115000000'
  WHEN '20261203121632' THEN '20270116000000'
  WHEN '20261203121647' THEN '20270117000000'
  WHEN '20261203121718' THEN '20270118000000'
  WHEN '20261203121740' THEN '20270119000000'
END
WHERE version IN (
  '20261203121602',
  '20261203121619',
  '20261203121632',
  '20261203121647',
  '20261203121718',
  '20261203121740'
);

-- Verify exact 6 rows updated and max(version) = '20270119000000':
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version >= '20270114000000'
ORDER BY version;

COMMIT;
```

---

## Step 1 — Edge Functions Inspection (`NOT VERIFIED` Live HTTP)

Read-only `supabase.list_edge_functions` (`bkxzgkurcqvccsdjmqzg`) returned **`26` `ACTIVE` Edge Functions**, including all `8` requested targets:

| Edge Function (`slug`) | Staging Version | Status | `verify_jwt` | `ezbr_sha256` (prefix) | Live HTTP / Auth / PHI Log Result |
| :--- | :-: | :---: | :---: | :--- | :---: |
| `invite-team-member` | `392` | `ACTIVE` | `false` | `04c0c876c5b0` | **NOT VERIFIED** |
| `create-invite-link` | `391` | `ACTIVE` | `false` | `2664ad9013d4` | **NOT VERIFIED** |
| `accept-invite-link` | `391` | `ACTIVE` | `false` | `3d5a5ae5c018` | **NOT VERIFIED** |
| `list-team-members` | `390` | `ACTIVE` | `false` | `d24c925a4bc4` | **NOT VERIFIED** |
| `ai-chat` | `361` | `ACTIVE` | `false` | `60d45bdd9cbe` | **NOT VERIFIED** |
| `send-invoice` | `388` | `ACTIVE` | `false` | `05a1e340eefc` | **NOT VERIFIED** |
| `invoice-open` | `387` | `ACTIVE` | `false` | `c3a304acdfd7` | **NOT VERIFIED** |
| `process-invoice-automation` | `383` | `ACTIVE` | `false` | `dc988b303517` | **NOT VERIFIED** |

**Exact Blockers:**
1. Staging write hold (`authorization.md` + shared-channel announcement pending).
2. Sandbox outbound network egress allowlist excludes `*.supabase.co`, preventing direct HTTP calls from `bash`/Node to `https://bkxzgkurcqvccsdjmqzg.supabase.co/functions/v1/*`.
3. Note for follow-up run: all 8 functions run with `verify_jwt: false` at the Supabase gateway and implement authorization inside Deno handlers; live role-JWT vs `service_role` checks and log-redaction checks (zero PHI) remain required.

---

## Step 2 — GoTrue Auth End-to-End (`NOT VERIFIED`)

Read-only `supabase.get_auth_config` and `supabase.get_project_health` on `bkxzgkurcqvccsdjmqzg` confirm `GoTrue v2.199.0` is `ACTIVE_HEALTHY`, but surfaced **staging configuration risks** to resolve before running end-to-end invite/OTP verification:

| Config Setting (`get_auth_config`) | Observed Staging Value | Operational Impact for Step 2 Verification |
| :--- | :--- | :--- |
| `site_url` | `https://ledgr-react-prod.vercel.app` | Invite / confirmation links generated by staging GoTrue redirect to the **production** Vercel URL unless overridden or updated for staging. |
| `uri_allow_list` | `https://ledgr-react-prod.vercel.app,https://ledgr-react-prod.vercel.app/reset-password` | Staging/preview redirect URLs will be rejected unless added. |
| `smtp_host` | `null` | Staging uses Supabase's built-in mailer (no custom SMTP configured). |
| `mailer_autoconfirm` | `false` | Email verification is required; combined with `rate_limit_email_sent: 2`, automated invite/OTP testing requires an authorized test inbox or temporary staging config adjustment. |
| `external_email_enabled` | `true` | Email auth enabled. |
| `hook_custom_access_token_enabled` | `false` | JWT access tokens do **not** inject `business_id` or `clinical_role` via a custom access token hook; RLS helpers resolve membership/clinical role from `public.business_users` using `auth.uid()`. |
| `jwt_exp` / `refresh_token_rotation_enabled` | `3600` / `true` | Standard 1h JWT expiry with refresh token rotation enabled. |

**Status:** **NOT VERIFIED** (synthetic clinician `viewer` + `nurse` invite, accept, email/OTP confirmation, JWT claims inspection, persisted `clinical_role`, and tenant-switch refresh were not executed due to the staging write hold and sandbox `*.supabase.co` egress restriction).

---

## Step 3 — Realtime (`DEF-11`) Cloud Inspection (`FAIL / BLOCKED` on Staging Config; Live WS `NOT VERIFIED`)

Read-only inspection of `ledgr-staging` (`bkxzgkurcqvccsdjmqzg`) uncovered **two independent blocking defects** preventing `MedicalInventoryStation.tsx` live stock alerts from working in cloud staging:

1. **Zero tables in `supabase_realtime` publication (`ledgr-staging` & repo):**
   - `SELECT pubname, puballtables, pubinsert, pubupdate, pubdelete, pubtruncate FROM pg_publication`: `supabase_realtime` has `puballtables = false`.
   - `SELECT pubname, schemaname, tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime'`: returned **`0` rows** (`medication_batches`, `stock_movements`, and `products` are **NOT** published).
   - Repo-wide search (`grep -rn "supabase_realtime" src/ supabase/ tests/`): **`0` matches** — no migration in `supabase/migrations/` adds those tables to `supabase_realtime`.
2. **Staging Realtime service health & follow-up check (`2026-12-03` UTC):**
   - Earlier `12d88f3` check returned `UNHEALTHY` (`"Service health check failed"`).
   - Read-only re-check at `WP-19a`/`WP-19b` (`2026-12-03` UTC) shows `realtime` container `ACTIVE_HEALTHY`, **but** `info.db_connected: false`, `info.replication_connected: false`, `info.connected_cluster: 0`, and `pg_publication_tables` (`supabase_realtime`) still has **`0` rows** (because `authorization.md` write hold prevents applying `20270126000000`).
   - Also confirmed `Ledgr` prod (`hsuhuvuxfuufrlejsatw`) `get_auth_config` still has `smtp_host: null`, `rate_limit_email_sent: 2`, `site_url = "https://ledgr-react-<VERCEL_TEAM_SLUG>.vercel.app/"`, and Vercel preview deployment `ledgr-react-hp5u-git-arena-0bc31ffb-ledgr-react-<VERCEL_TEAM_SLUG>.vercel.app` is `READY` (`WP-08b`).

**Status:** **`DEF-18a` (`20270126000000`) CLOSED LOCALLY**; **`DEF-18b` (`WP-19b` live staging WS + `db_connected/replication_connected` verification) & `ENV-SMTP-01` (`WP-19b`) remain OPEN** until `authorization.md` is granted.

**Remediation Required Before Re-Test:**
- Add a repository migration (e.g., `ALTER PUBLICATION supabase_realtime ADD TABLE public.medication_batches, public.stock_movements, public.products;` with appropriate `REPLICA IDENTITY` if needed for `DELETE`/`UPDATE` filters), apply to `ledgr-staging` once authorized, and restore `ledgr-staging` Realtime service health to `ACTIVE_HEALTHY`.

---

## Step 4 — Fast Gate Subset Against Staging

| Sub-Check | Method | Result | Evidence |
| :--- | :--- | :---: | :--- |
| **4a. Catalog re-diff (`187 / 456 / 630`)** | Read-only SQL via `supabase.execute_query` on `bkxzgkurcqvccsdjmqzg` | **PASS** | `public_tables: 187`, `public_policies: 456`, `public_functions: 630` (`629` local + `1` legacy 9-arg `create_construction_rfi` overload), `btree_gist` `1.7`, `pg_net` `0.20.4`, `pg_cron` `1.6.4`. |
| **4b. `DEF-01` payment + retry on staging** | Synthetic org + `record_invoice_payment` | **NOT VERIFIED** | Held pending `authorization.md` + shared-channel window announcement. |
| **4c. One dispense + synthetic cleanup** | Synthetic org + `dispense_prescription_item` | **NOT VERIFIED** | Held pending `authorization.md` + shared-channel window announcement. |
| **4d. Staging-pointed PWA cache probe** | Playwright against staging Vite build + live `bkxzgkurcqvccsdjmqzg` | **NOT VERIFIED** | Blocked by staging write hold and sandbox outbound allowlist excluding `*.supabase.co`. |

---

## Updated NOT-VERIFIED Ledger

| Layer / Check | Status | Blocking Cause |
| :--- | :---: | :--- |
| `ledgr-staging` `migration repair` (`20261203121602`–`20261203121740` → `20270114000000`–`20270119000000`) | **NOT VERIFIED (HELD)** | Written `docs/audit/health-vertical/authorization.md` (`who / scope / date`) + shared-channel maintenance-window announcement required first. |
| Legacy 9-arg `public.create_construction_rfi` cleanup on `ledgr-staging` | **DEFERRED** | Per operator decision: document now, drop via a repo migration co-signed by Construction. |
| Edge Functions live HTTPS verification (`8` target slugs) | **NOT VERIFIED** | Staging write hold + sandbox outbound network excludes `*.supabase.co`. |
| GoTrue invite / OTP / JWT / `clinical_role` / tenant switch | **NOT VERIFIED** | Staging write hold + sandbox egress restriction + staging `site_url` points to prod (`smtp_host: null`, `mailer_autoconfirm: false`, `rate_limit_email_sent: 2`). |
| Realtime `DEF-11` live WSS (`medication_batches`, `stock_movements`, `products`) + Clinic B RLS isolation | **FAIL (Config/Health) / NOT VERIFIED (WS)** | `0` tables in `supabase_realtime` publication on `ledgr-staging` (and no repo migration adds them), `realtime` service `UNHEALTHY`, staging write hold, and sandbox `*.supabase.co` egress block. |
| Staging synthetic write checks (`DEF-01` payment+retry, dispense+cleanup) & staging-pointed PWA browser probe | **NOT VERIFIED** | Staging write hold + sandbox `*.supabase.co` egress block. |
