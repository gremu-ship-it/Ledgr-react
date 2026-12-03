# Health & Clinic Vertical — Executive Readiness Summary

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:55:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Locked SSOT v1.1 @ `docs/audit/health-vertical/defects.md`)

---

## Verdict: **NO-GO / BLOCKED FOR PRODUCTION — RELEASE PATH: GATED RELEASE TRAIN**

After completing **9 remediation work packages** (`WP-01`..`WP-04`, `WP-09`..`WP-11`, `WP-16`, `WP-17`), **Live Gate v2** verified major improvements in embedded PostgreSQL 17.10 and headless Chromium (`7/7` release suites, `17/17` tests, `26/26` RPC/trigger sweeps, `4/4` GL tie-outs, `0` Clinic B leaks across `24` tables, and `0` SW PHI cache leaks).  

However, the Healthcare & Clinic vertical remains **NO-GO (`37 / 65` — `57%` on the A–M Scorecard)** due to **`8` open `P0` blockers** (`DEF-02b`, `DEF-03`, `DEF-04a`, `DEF-04a-RPC`, `DEF-04b` routing, `DEF-04e`, `DEF-10a`, `DEF-10c`, `DEF-12`), unverified cloud runtime gates (`ledgr-staging` `migration repair` hold, `DEF-18a/18b`, `ENV-SMTP-01`), and pending product/compliance decisions.

---

## 1. Read-Only Production `HEALTHCARE` Org Classification & Release-Path Decision

Executed strictly **read-only** queries against production `Ledgr` (`hsuhuvuxfuufrlejsatw`, zero writes) on `2026-12-03` UTC:

| Org (`public.businesses`) | Operating Models & Plan | Branches | Clinical Rows (`patients` / `visits` / `consults` / `rx` / `lab` / `admit`) | Financial Rows (`invoices` / `payments` / `claims` / `JEs`) | `business_users` Roster & `clinical_role` | Classification |
| :--- | :--- | :---: | :--- | :--- | :--- | :--- |
| **`Demo company Ltd`** (`d38e4ce8-324b-4d27-b42d-74c25c5288a7`) | `PRODUCT_SALES`, `PROJECT_BASED`, `SERVICE_SALES`, `HEALTHCARE` (`enterprise`, expires `2027-01-16`) | **6** | `0 / 0 / 0 / 0 / 0 / 0` (all timestamps `null`) | `28` invoices (`2026-11-24`), `12` payments (`2026-11-24`), `0` claims, `118` JEs (`2026-11-24`) | `owner` (`demo@ledgr.test`, `2026-12-02`), `supervisor` (`Deleted User`, platform admin, `2026-12-02`), `cashier` + `supervisor` (`gremu@phone.ledgr.app`, `2026-11-21`). **`clinical_role`: all `null`.** | **Internal Demo / Multi-Model Sandbox Org** (zero clinic activity) |
| **`Demo Health`** (`9fcd8091-5e25-4fed-bad6-609d47ebfdde`) | `HEALTHCARE` (`enterprise`, created `2026-11-28`) | **0** | `6` patients (`2026-11-28 13:19Z`), **`6` visits (`2026-11-29 17:58Z`)**, `0` consults, `1` Rx (`2026-11-28`), `1` lab order (`2026-11-28`), `0` admissions | `0 / 0 / 0 / 0` (all timestamps `null`) | `owner` (`demo@ledgr.test`, `2026-12-02`), `admin` (`Deleted User`, inactive), **`2 × admin` (`Titus@phone.ledgr.app`, invited `2026-12-02 06:23Z–06:24Z`, `last_sign_in_at: null`)**. **`clinical_role`: all `null`.** | **Internal Demo & Stakeholder Evaluation Org** (unaccepted `2026-12-02` `Titus` invites; zero billing/claims) |

### Resulting Release-Path Decision: **GATED RELEASE TRAIN (NOT an Emergency Hotfix Train)**
1. **No live external clinic patients or revenue are at risk:** Neither production org has external clinical tenants, healthcare invoices/payments/claims, or assigned `clinical_role` practitioners.
2. **Staged stakeholder note:** `Demo Health` contains `6` seeded/demo patients & visits through `2026-11-29` and two unaccepted `admin` invites (`Titus`, `2026-12-02`), so Ops/Product must confirm whether to keep `Demo Health` strictly internal-only until promotion.
3. **Execution Sequence:** Proceed on the **gated release train** in strict rubric order (`WP-07` → `WP-08a` → `WP-05` → `WP-06` → `WP-14` (`DEF-12`, `DEF-06b` first) → `WP-18` → `WP-12` → `WP-13` → `WP-15` decision-gated → `WP-20` post-promotion), one WP per PR with red→green live-gate acceptance, while `authorization.md` remains open.

---

## 2. Open `P0` Production Blockers (`8` Items — Locked SSOT v1.1)

| ID | WP | Summary of Remaining Risk |
| :--- | :---: | :--- |
| **`DEF-02b`** *(Elevated `P1→P0`)* | `WP-08a` | `patient_visits_write` (`20270112000000:644`) checks `patients_write`, exposing vital signs & clinical `stage` transitions to `reception`/`billing_clerk`. Requires `BEFORE UPDATE` trigger enforcing `triage_write` (or signed compensating-controls acceptance). |
| **`DEF-03`** | `WP-15` / `WP-18` | Zero `branch_id` isolation in healthcare tables/queries; interim 2nd-branch guard (`WP-18`) not shipped (`Demo company Ltd` already has `6` branches). |
| **`DEF-04a` + `DEF-04a-RPC`** | `WP-05` | `finalizeVisitInvoice` swallows AR GL / period-lock errors; atomic `finalize_and_pay_visit_invoice` RPC (`DEF-04a-RPC`) tracked so `sent` + AR GL + payment cannot split. |
| **`DEF-04b`** *(routing)* | `WP-05` | DB guard (`20270117000000`) live, **but** `createInvoiceForVisit` still writes directly instead of `repos.invoice.createWithLines`. |
| **`DEF-04e`** | `WP-06` | `createMedicationBatch` (`pharmacyService.ts:261`) swallows `syncBatchReceiptToStockAndGl` errors. |
| **`DEF-10a`** | `WP-07` | Passive allergy/drug-interaction warnings only (`ConsultationRoomPage.tsx:669,928-980`); no mandatory clinician override confirmation. |
| **`DEF-10c`** | `WP-07` | `recordLabResult` (`labService.ts:401-483`) can overwrite verified/completed `lab_order_items`. |
| **`DEF-12`** *(Reverted `P1→P0`)* | `WP-14` | `dataBackupService.ts` omits all healthcare tables; Management API lacks plan/retention metadata; **zero** restore drill evidence exists. |

Additional `P1`/`P2` gaps in `defects.md`: `DEF-06a`/`06b` (`WP-14`), `DEF-09` (`WP-12` dispensed qty + consultation-fee gating), `DEF-10b` (`WP-08b`), `DEF-10d`/`DEF-14` (`WP-08a`), `DEF-11`/`DEF-18a` (`WP-19a` idempotent `DO`-block publication migration)/`DEF-18b` (`WP-19b` staging `realtime` `UNHEALTHY`), `DEF-13` (`WP-14`), `DEF-19` (`WP-19a` tax jurisdiction review), `ENV-SMTP-01` (`WP-19b` staging `site_url` → prod origin + SMTP configured & live-tested on **both staging and prod**), `MON-01` (`WP-13`), and `DEF-04d` legacy fallback removal (`WP-20` post-promotion).

---

## 3. What the Green Test Suite Does **NOT** Prove

Even where default `npm test` (`374/374` files, `2,683/2,683` tests, including the `8` green fixed-defect audit specs), `scripts/ci/verify-excluded-audit-failures.mjs` (`15/15` excluded specs failing strictly for expected defect reasons), and `tests/release/healthcare-*.test.ts` (`7/7` files, `17/17` tests) pass green, those suites **do NOT prove**:

1. **Closure of Open `P0`s:** The `15` excluded specs (`DEF-02b`, `DEF-03`, `DEF-04a`, `DEF-04b` routing, `DEF-04e`, `DEF-06a` UI, `DEF-06b`, `DEF-09`, `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-10d`, `DEF-12`, `DEF-13`, `DEF-14`) remain **red** until their scheduled WPs ship.
2. **Cloud Edge Functions & Auth Runtime / SMTP:** None of the `8` target Edge Functions or GoTrue invite/OTP/SMTP delivery (`ENV-SMTP-01` — `smtp_host: null` on **both** staging and prod, staging `site_url` pointing to prod) have been tested live (`NOT VERIFIED`).
3. **Live Realtime WebSocket Delivery (`DEF-11` / `DEF-18a` / `DEF-18b`):** Staging `supabase_realtime` has `0` published tables and `realtime` health is `UNHEALTHY`; client subscription unit tests do not verify live WebSocket events or tenant filtering.
4. **Cloud Migration Ledger Parity (`ledgr-staging` / `Ledgr`):** `ledgr-staging` still carries timestamp drift (`20261203121602`–`20261203121740`) pending `authorization.md`, plus a legacy 9-arg `create_construction_rfi` overload (`WP-18`); production `Ledgr` remains at `20270113000000`.
5. **Restore Drills, Scale & CVEs:** Zero documented DB restore drills (`DEF-12` `P0`), zero load/concurrency benchmarks at multi-clinic scale, and no live `npm audit` run in the current sandbox.
