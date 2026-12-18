# Health & Clinic Vertical — Executive Readiness Summary

> **WP-20 update:** PR #467 removes the legacy non-atomic ADT fallback from the proposed code. References below to the shim or WP-20 as pending are historical as of this document’s stated snapshot. Merge, deployment, target RPC/grant verification and operational hypercare are not certified by this note.

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Locked SSOT v1.1 @ `docs/audit/health-vertical/defects.md`)

---

## Verdict: **NO-GO / BLOCKED FOR PRODUCTION — RELEASE PATH: GATED RELEASE TRAIN**

After completing **20 remediation work packages** (`WP-01`..`WP-06`, `WP-07`, `WP-08a`, `WP-08b`, `WP-09`..`WP-18`, `WP-19a`), **Live Gate v2** + `WP-07` + `WP-08a` + `WP-08b` + `WP-05` + `WP-06` + `WP-14` + `WP-18` + `WP-12` + `WP-13` + `WP-15` + `WP-19a` verified major improvements in embedded PostgreSQL 17.10 and headless Chromium (`8/8` release suites across both DB shapes, `26/26` RPC/trigger sweeps, `4/4` GL tie-outs, `0` Clinic B leaks across healthcare tables with `FORCE ROW LEVEL SECURITY`, full multi-site `branch_id` campus isolation & visit-to-invoice `branch_id` propagation, signed-consultation immutability lock & append-only addenda, PHI-redacted `trg_audit_*` hash chains, atomic visit invoice creation/finalization/payment & medication batch receipt rollback on closed periods, exact integer minor-unit / largest-remainder arithmetic, configurable healthcare tax policy + idempotent `supabase_realtime` publication migration, 25-table healthcare backup/restore parity + patient DSR export, PHI-free reminder URLs, appointment cancel/reschedule + patient edit flows, dispensed-quantity & gated consultation billing, 9-arg RFI drop, and `0` SW PHI cache leaks).  

However, the Healthcare & Clinic vertical remains **NO-GO (`59 / 65` — `91%` on the A–M Scorecard)** due to **`0` remaining open `P0` local code blockers** and **`0` remaining excluded audit specs (`23/23` promoted)**, while unverified cloud runtime gates (`ledgr-staging` `migration repair` hold, `WP-19b` `DEF-18b` live WS / `ENV-SMTP-01`), and pending product/compliance sign-off remain open.

---

## 1. Read-Only Production `HEALTHCARE` Org Classification & Release-Path Decision

Executed strictly **read-only** queries against production `Ledgr` (`hsuhuvuxfuufrlejsatw`, zero writes) on `2026-12-03` UTC:

| Org (`public.businesses`) | Operating Models & Plan | Branches | Clinical Rows (`patients` / `visits` / `consults` / `rx` / `lab` / `admit`) | Financial Rows (`invoices` / `payments` / `claims` / `JEs`) | `business_users` Roster & `clinical_role` | Classification |
| :--- | :--- | :---: | :--- | :--- | :--- | :--- |
| **`Demo company Ltd`** (`d38e4ce8-324b-4d27-b42d-74c25c5288a7`) | `PRODUCT_SALES`, `PROJECT_BASED`, `SERVICE_SALES`, `HEALTHCARE` (`enterprise`, expires `2027-01-16`) | **6** | `0 / 0 / 0 / 0 / 0 / 0` (all timestamps `null`) | `28` invoices (`2026-11-24`), `12` payments (`2026-11-24`), `0` claims, `118` JEs (`2026-11-24`) | `owner` (`demo@ledgr.test`, `2026-12-02`), `supervisor` (`Deleted User`, platform admin, `2026-12-02`), `cashier` + `supervisor` (`operator-demo@example.invalid`, `2026-11-21`). **`clinical_role`: all `null`.** | **Internal Demo / Multi-Model Sandbox Org** (zero clinic activity) |
| **`Demo Health`** (`<HEALTHCARE_ORG_ID>`) | `HEALTHCARE` (`enterprise`, created `2026-11-28`) | **0** | `6` patients (`2026-11-28 13:19Z`), **`6` visits (`2026-11-29 17:58Z`)**, `0` consults, `1` Rx (`2026-11-28`), `1` lab order (`2026-11-28`), `0` admissions | `0 / 0 / 0 / 0` (all timestamps `null`) | `owner` (`demo@ledgr.test`, `2026-12-02`), `admin` (`Deleted User`, inactive), **`2 × admin` (`stakeholder-invite@example.invalid`, invited `2026-12-02 06:23Z–06:24Z`, `last_sign_in_at: null`)**. **`clinical_role`: all `null`.** | **Internal Demo & Stakeholder Evaluation Org** (unaccepted `2026-12-02` stakeholder invites; zero billing/claims) |

### Resulting Release-Path Decision: **GATED RELEASE TRAIN (NOT an Emergency Hotfix Train)**
1. **No live external clinic patients or revenue are at risk:** Neither production org has external clinical tenants, healthcare invoices/payments/claims, or assigned `clinical_role` practitioners.
2. **Staged stakeholder note:** `Demo Health` contains `6` seeded/demo patients & visits through `2026-11-29` and two unaccepted `admin` invites (`stakeholder-invite@example.invalid`, `2026-12-02`), so Ops/Product must confirm whether to keep `Demo Health` strictly internal-only until promotion.
3. **Execution Sequence:** Proceed on the **gated release train** in strict rubric order (`WP-07` → `WP-08a` → `WP-05` → `WP-06` → `WP-14` → `WP-18` → `WP-12` → `WP-13` → `WP-15` → `WP-08b` → `WP-19a` → `WP-20` post-promotion), one WP per PR with red→green live-gate acceptance, while `authorization.md` remains open.

---

## 2. Open `P0` Production Blockers (`0` Remaining Local `P0` Items — All Local `P0` Defects Closed)

| ID | WP | Summary |
| :--- | :---: | :--- |
| *(None open locally)* | — | **`DEF-03` (`WP-15`) closed locally & verified live in PG 17.10** (`20270124000000_healthcare_multi_site_branch_isolation.sql`, `_hc_sync_branch_id`, `can_access_healthcare_branch` RLS, branch-scoped `receive_medication_batch` / `dispense_prescription_item` / ADT RPCs, `createInvoiceForVisit` `branch_id` propagation; interim `WP-18` 2nd-branch guard lifted). |

*(Closed locally in `WP-07`, `WP-08a`, `WP-08b`, `WP-05`, `WP-06`, `WP-12`, `WP-13`, `WP-14`, `WP-15`, `WP-18`, & `WP-19a`: `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-02b`, `DEF-10d`, `DEF-14`, `DEF-04a`, `DEF-04a-RPC`, `DEF-04b`, `DEF-04e`, `DEF-09`, `MON-01`, `DEF-03`, `DEF-12` + `DEF-06a`/`06b`/`13`, `DEF-18a`, `DEF-19`, `WP-18` 9-arg RFI drop.)*

Additional `P1`/`P2` ops/post-promotion items in `defects.md`: `DEF-18b` (`WP-19b` staging `realtime` `db_connected: false` / `0` published rows pending migration + live WS check), `ENV-SMTP-01` (`WP-19b` staging `site_url` → staging origin + SMTP configured & live-tested on **both staging and prod**), and `DEF-04d` legacy fallback removal (`WP-20` post-promotion).

---

## 3. What the Green Test Suite Does **NOT** Prove

Even where default `npm test` (including all **`23/23` green fixed-defect audit specs**), `scripts/ci/verify-excluded-audit-failures.mjs` (`0` excluded specs remaining), and `tests/release/healthcare-*.test.ts` (`8/8` files on both shapes) pass green, those suites **do NOT prove**:

1. **Cloud & Ops Promotion Gates Still Pending:** Even with all `23/23` audit specs promoted locally, cloud staging/production gates remain open until verified live.
2. **Cloud Edge Functions & Auth Runtime / SMTP:** None of the `8` target Edge Functions or GoTrue invite/OTP/SMTP delivery (`ENV-SMTP-01` — `smtp_host: null` on **both** staging and prod, staging `site_url` pointing to prod) have been tested live (`NOT VERIFIED`).
3. **Live Realtime WebSocket Delivery (`DEF-11` / `DEF-18a` / `DEF-18b`):** `DEF-18a` (`20270126000000`) is committed & verified locally in PG 17.10, **but** staging `supabase_realtime` still has `0` published tables (`authorization.md` hold) and `realtime` reports `db_connected: false` / `replication_connected: false`; client subscription unit tests do not verify live WebSocket events or tenant filtering.
4. **Cloud Migration Ledger Parity (`ledgr-staging` / `Ledgr`):** `ledgr-staging` still carries timestamp drift (`20261203121602`–`20261203121740`) pending `authorization.md`, plus a legacy 9-arg `create_construction_rfi` overload (`WP-18`); production `Ledgr` remains at `20270113000000`.
5. **Cloud Backup Retention, Scale & CVEs:** Live PG 17.10 24-table restore drill (`DEF-12`) passed locally, **but** production Supabase Management API plan/PITR retention metadata, multi-clinic load/concurrency benchmarks, and a live `npm audit` run in the current sandbox remain unverified.
