# Health & Clinic Vertical — Executive Readiness Summary

**As-Of Branch / Generated At:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03T13:30:00Z` (`date -u` UTC; Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Locked SSOT @ `docs/audit/health-vertical/defects.md`)

---

## Verdict: **NO-GO / BLOCKED FOR PRODUCTION**

After completing **9 remediation work packages** (`WP-01`..`WP-04`, `WP-09`..`WP-11`, `WP-16`, `WP-17`), **Live Gate v2** verified major improvements in embedded PostgreSQL 17.10 and headless Chromium (`7/7` release suites, `17/17` tests, `26/26` RPC/trigger sweeps, `4/4` GL tie-outs, `0` Clinic B leaks across `24` tables, and `0` SW PHI cache leaks).  

However, the Healthcare & Clinic vertical remains **NO-GO (`37 / 65` — `57%` on the A–M Scorecard)** due to **7 open `P0` blockers**, **`DEF-02b`** (`patient_visits` vitals/stage column exposure via `patients_write`), unverified cloud runtime gates (`ledgr-staging` `migration repair` hold, `DEF-18a/18b` Realtime publication/health failure, `ENV-SMTP-01` staging `site_url` → prod origin + missing SMTP), and pending product/compliance decisions.

---

## 1. Remediated & Live-Verified Controls (`WP-01`..`WP-04`, `WP-09`..`WP-11`, `WP-16`, `WP-17`)

- **Payment & Split-Settlement Integrity (`DEF-01`, `WP-02`):** `finalizeAndPayVisitInvoice` sends valid UUID `p_client_key` values; equal-amount split payments (`65 + 65 -> paid`) and retries pass live.
- **Clinical Least-Privilege RBAC (`DEF-02a`, `WP-04`):** `accountant` (`0` clinical writes/reads) and `auditor`/`viewer` (`0` PHI reads/writes) enforced across all `24` healthcare tables (`healthcare-rbac-rls.test.ts`; `DEF-02b` column-level `patient_visits` trigger tracked separately in `WP-08`).
- **Workbox SW & Logout/Switch Wipe (`DEF-05`, `WP-03`):** `NetworkOnly` enforced on all PHI endpoints + cache wipe on `switchBusiness` / `logout` (`0` PHI hits in Chromium).
- **FEFO Pharmacy Dispense & Sequence RPC Auth (`DEF-15` `WP-16`, `DEF-16` `WP-17`):** `dispense_prescription_item` locks `inventory_balances` `FOR UPDATE`, sets `movement_date`, and posts COGS GL; barcode/claim/admission sequence RPCs enforce station write roles.
- **Concurrency, ADT & HMO Claims (`DEF-17` `WP-09`, `DEF-04d` `WP-11`, `DEF-04c` `WP-10`):** Double-booking (`23P01`), duplicate active visit invoicing (`23505`), double bed allocation (`23505`), atomic ADT RPCs (rollback fallback = abort/retry atomic RPC only; legacy client fallback removal pending), and atomic `settle_insurance_claim` + invoice sync all pass live.
- **Dashboards & AI Metrics (`DEF-07`, `DEF-08`, `WP-01`):** `doctor_fee_earnings` and `hospital_beds`/`insurance_claims` align with typed `Database` schema.

---

## 2. Open `P0` Production Blockers & Blocking Fact-Finds

| ID | WP | Summary of Remaining Risk & Observed Production Fact-Find |
| :--- | :---: | :--- |
| **`DEF-03`** | `WP-15` / `WP-18` | Zero `branch_id` isolation in healthcare tables/queries; interim 2nd-branch guard (`WP-18`) has **not** shipped. **Read-only Production Fact-Find (`Ledgr` `hsuhuvuxfuufrlejsatw`):** **`2` `HEALTHCARE`-enabled orgs** exist in production (`Demo company Ltd` with `branch_count = 6` across 4 operating models; `Demo Health` with `branch_count = 0`); `ledgr-staging` has `0`. |
| **`DEF-04a`** | `WP-05` | `finalizeVisitInvoice` (`healthcareService.ts:1940-1956`) swallows `createInvoiceReceivableEntry` / closed-period GL errors before `recordPayment` (fail-closed propagation required; single-transaction `finalize_and_pay_visit_invoice` RPC recommended). |
| **`DEF-04b`** *(routing)* | `WP-05` | DB uniqueness guard (`20270117000000`) is live, **but** `createInvoiceForVisit` (`healthcareService.ts:1724-1840`) still writes directly to `invoices` instead of `repos.invoice.createWithLines`. |
| **`DEF-04e`** | `WP-06` | `createMedicationBatch` (`pharmacyService.ts:261`) swallows `syncBatchReceiptToStockAndGl` errors with `.catch(() => undefined)`. |
| **`DEF-10a`** | `WP-07` | `ConsultationRoomPage.tsx:669,928-980` shows passive allergy/interaction warnings only; conflicting prescriptions are not blocked pending documented clinician override. |
| **`DEF-10c`** | `WP-07` | `recordLabResult` (`labService.ts:401-483`) can overwrite already-verified / completed `lab_order_items`. |
| **`DEF-12`** *(Reverted `P1→P0`)* | `WP-14` | `dataBackupService.ts` omits all healthcare tables; read-only Management API lacks prod plan/retention metadata; **zero** restore drill evidence exists in `phase-10-*.md`. |

Additional `P1`/`P2` gaps tracked in `defects.md`: **`DEF-02b`** (`WP-08` vitals/stage trigger on `patient_visits`), `DEF-06a`/`DEF-06b` (`WP-14`), **`DEF-09`** (`WP-12`: dispensed qty + consultation-fee gating), **`DEF-19`** (`WP-19`: hardcoded `MEDICAL_TAX_RATE=0` jurisdiction review), `DEF-10b`/`10d`/`DEF-14` (`WP-08`), `DEF-11` / `DEF-18a` (`WP-19` repo pub migration; prod already publishes 3 tables) / `DEF-18b` (staging `realtime` `UNHEALTHY`; prod `ACTIVE_HEALTHY`), `DEF-13` (`WP-14`), `ENV-SMTP-01` (staging `site_url` → prod origin + `smtp_host: null`; prod values captured), and **`MON-01`** (`WP-13` minor-unit allocation).

---

## 3. What the Green Test Suite Does **NOT** Prove

Even where default `npm test` (`374/374` files, `2,683/2,683` tests, including the `8` green fixed-defect audit specs), `scripts/ci/verify-excluded-audit-failures.mjs` (`15/15` excluded specs failing strictly for expected defect reasons), and `tests/release/healthcare-*.test.ts` (`7/7` files, `17/17` tests) pass green, those suites **do NOT prove**:

1. **Closure of Open `P0`s or `DEF-02b`:** The `15` excluded specs (`DEF-02b`, `DEF-03`, `DEF-04a`, `DEF-04b` routing, `DEF-04e`, `DEF-06a` UI, `DEF-06b`, `DEF-09`, `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-10d`, `DEF-12`, `DEF-13`, `DEF-14`) remain **red** until their scheduled WPs ship.
2. **Cloud Edge Functions & Auth Runtime:** None of the `8` target Edge Functions, GoTrue invite/OTP/JWT delivery (`ENV-SMTP-01`), or CORS/redirect behavior on live HTTPS have been executed (`*.supabase.co` egress blocked in sandbox; marked `NOT VERIFIED`).
3. **Live Realtime WebSocket Delivery (`DEF-11` / `DEF-18a` / `DEF-18b`):** Staging `supabase_realtime` has `0` published tables and `realtime` health is `UNHEALTHY`; client subscription unit tests do not verify live WebSocket events or tenant filtering.
4. **Cloud Migration Ledger Parity (`ledgr-staging` / `Ledgr`):** `ledgr-staging` still carries timestamp drift (`20261203121602`–`20261203121740` vs `20270114`–`20270119`) pending `authorization.md`, plus a legacy 9-arg `create_construction_rfi` overload (`WP-18`); production `Ledgr` remains at `20270113000000`.
5. **Restore Drills, Scale & CVEs:** Zero documented DB restore drills (`DEF-12` P0), zero load/concurrency benchmarks at multi-clinic scale, and no live `npm audit` run in the current sandbox.
