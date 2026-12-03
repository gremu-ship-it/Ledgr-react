# Health & Clinic Vertical — Executive Readiness Summary

**As-Of Branch / Date:** `arena/0bc31ffb-ledgr-react` @ `2026-12-02` UTC (Live Gate v2 @ `f6b7d42`, Staging Cloud Inspection @ `1fcbbc3`, Master Register @ `docs/audit/health-vertical/defects.md`)

---

## Verdict: **NO-GO / BLOCKED FOR PRODUCTION**

After completing **9 remediation work packages** (`WP-01`, `WP-02`, `WP-16`, `WP-03`, `WP-17`, `WP-04`, `WP-09`, `WP-11`, `WP-10`), **Live Gate v2** verified major improvements in embedded PostgreSQL 17.10 and headless Chromium (`7/7` release suites, `17/17` tests, `26/26` RPC/trigger sweeps, `4/4` GL tie-outs, `0` Clinic B leaks across `24` tables, and `0` SW PHI cache leaks).  

However, the Healthcare & Clinic vertical remains **NO-GO (`38 / 65` — `58%` on the A–M Scorecard)** due to **7 open `P0` blockers**, unverified cloud runtime gates (`ledgr-staging` `migration repair` hold, `DEF-18` Realtime publication/health failure, `ENV-SMTP-01` missing SMTP), and pending product/compliance decisions.

---

## 1. Remediated & Live-Verified Controls (`WP-01`..`WP-17`)

- **Payment & Split-Settlement Integrity (`DEF-01`, `WP-02`):** `finalizeAndPayVisitInvoice` sends valid UUID `p_client_key` values; equal-amount split payments (`65 + 65 -> paid`) and retries pass live.
- **Clinical Least-Privilege RBAC (`DEF-02`, `WP-04`):** `accountant` (`0` clinical writes/reads) and `auditor`/`viewer` (`0` PHI reads/writes) enforced across all `24` healthcare tables (`healthcare-rbac-rls.test.ts`).
- **Workbox SW & Logout/Switch Wipe (`DEF-05`, `WP-03`):** `NetworkOnly` enforced on all PHI endpoints + cache wipe on `switchBusiness` / `logout` (`0` PHI hits in Chromium).
- **FEFO Pharmacy Dispense & Sequence RPC Auth (`DEF-15` `WP-16`, `DEF-16` `WP-17`):** `dispense_prescription_item` locks `inventory_balances` `FOR UPDATE`, sets `movement_date`, and posts COGS GL; barcode/claim/admission sequence RPCs enforce station write roles.
- **Concurrency, ADT & HMO Claims (`DEF-17` `WP-09`, `DEF-04d` `WP-11`, `DEF-04c` `WP-10`):** Double-booking (`23P01`), duplicate active visit invoicing (`23505`), double bed allocation (`23505`), atomic ADT RPCs, and atomic `settle_insurance_claim` + invoice sync all pass live.
- **Dashboards & AI Metrics (`DEF-07`, `DEF-08`, `WP-01`):** `doctor_fee_earnings` and `hospital_beds`/`insurance_claims` align with typed `Database` schema.

---

## 2. Open `P0` Production Blockers (Must Close Before Promotion)

| ID | Domain | Summary of Remaining Risk |
| :--- | :--- | :--- |
| **`DEF-03`** | Multi-Site Isolation | Zero `branch_id` isolation in healthcare tables/queries; interim 2nd-branch block in `BranchRepository` has **not** shipped (`0` `HEALTHCARE` orgs on `ledgr-staging`). |
| **`DEF-04a`** | Visit AR GL Fail-Closed | `finalizeVisitInvoice` (`healthcareService.ts:1940-1956`) still catches and logs `createInvoiceReceivableEntry` / closed-period GL errors instead of aborting. |
| **`DEF-04b`** *(routing)* | Invoice Repo Bypass | DB uniqueness guard (`20270117000000`) is live, **but** `createInvoiceForVisit` (`healthcareService.ts:1724-1840`) still writes directly to `invoices` instead of `repos.invoice.createWithLines`. |
| **`DEF-04e`** | Pharmacy Batch Receipt GL | `createMedicationBatch` (`pharmacyService.ts:261`) swallows `syncBatchReceiptToStockAndGl` errors with `.catch(() => undefined)`. |
| **`DEF-10a`** | Allergy / Drug Safety | `ConsultationRoomPage.tsx:669,928-980` shows passive warnings only; conflicting prescriptions are not blocked pending documented clinician override. |
| **`DEF-10c`** | Verified Lab Immutability | `recordLabResult` (`labService.ts:401-483`) can overwrite already-verified / completed `lab_order_items`. |
| **`DEF-12`** *(Reverted `P1→P0`)* | Backups, Restore & DSR | `dataBackupService.ts` omits all healthcare tables; read-only Management API lacks prod plan/retention metadata; **zero** restore drill evidence exists in `phase-10-*.md`. |

Additional `P1`/`P2` gaps tracked in `defects.md`: `DEF-06a` (Cancel/Reschedule UI), `DEF-06b` (PHI in `wa.me`/`sms:` links), `DEF-09` (prescribed vs dispensed + `MEDICAL_TAX_RATE = 0`), `DEF-10b`/`10d` (signed note lock & clinical audit triggers), `DEF-11`/`DEF-18` (Realtime publication has `0` tables & staging `realtime` is `UNHEALTHY`), `DEF-13` (Patient Edit & check-in route), `DEF-14` (`FORCE RLS`; `10` zero-policy tables & `0` `TRUNCATE` grants verified), `ENV-SMTP-01` (staging `smtp_host: null`), and `MON-01` (minor-unit allocation scheduled with `WP-13`).

---

## 3. What the Green Test Suite Does **NOT** Prove

Even where default `npm test` (including the 8 green fixed-defect audit specs) and `tests/release/healthcare-*.test.ts` (`7/7` files, `17/17` tests) pass green, those suites **do NOT prove**:

1. **Closure of Open `P0`s:** The 15 excluded failing/partial audit specs (`DEF-03`, `DEF-04a`, `DEF-04b` routing, `DEF-04e`, `DEF-10a`, `DEF-10b`, `DEF-10c`, `DEF-10d`, `DEF-12`, `DEF-13`, `DEF-14`, `DEF-06a` UI, `DEF-06b`, `DEF-09`) remain **red** and excluded from default `npm test`.
2. **Cloud Edge Functions & Auth Runtime:** None of the `8` target Edge Functions (`stripe-webhook`, `mfa-recovery-codes`, `send-invoice-email`, etc.), GoTrue invite/OTP/JWT delivery (`ENV-SMTP-01`), or CORS/redirect behavior on live HTTPS have been executed (`*.supabase.co` egress blocked in sandbox; marked `NOT VERIFIED`).
3. **Live Realtime WebSocket Delivery (`DEF-11` / `DEF-18`):** Staging `supabase_realtime` has `0` published tables and `realtime` health is `UNHEALTHY`; client subscription unit tests do not verify live WebSocket events or tenant filtering.
4. **Cloud Migration Ledger Parity (`ledgr-staging` / `Ledgr`):** `ledgr-staging` still carries timestamp drift (`20261203121602`–`20261203121740` vs `20270114`–`20270119`) pending `authorization.md`, plus a legacy 9-arg `create_construction_rfi` overload; production `Ledgr` remains at `20270113000000`.
5. **Restore Drills, Scale & CVEs:** Zero documented DB restore drills, zero load/concurrency benchmarks at multi-clinic scale, and no live `npm audit` run in the current sandbox.
