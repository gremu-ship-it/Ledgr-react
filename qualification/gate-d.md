# Gate D — Data Protection & Access Control (elevated)

| | |
| :-- | :-- |
| **Gate** | D (elevated — D1→D9, ordered) |
| **Session date (UTC, `date -u`)** | 2026-12-04 |
| **Repo state** | `arena/863f6b60-ledgr-react` @ `fc8d200` + this commit; zero tracked product/test modifications (qualification assets only) |
| **Engines** | embedded PostgreSQL 17.10 (`tests/release/database.mjs` fixture, full 239-migration replay, node v22.22.3) |
| **Scope this session** | **D1 only** — principal directive 2026-12-04 item 9: "Then Gate D, D1 first." D2–D9 execute in the following session(s) with D1's inventory as their scope source. **Round-3 update (2026-12-04):** the principal's item 8 reversed the D2 order and put it into immediate execution — the D2 round-3 tranche (anon + cross-org + SECURITY DEFINER sweep first, zero-policy tables last) is **EXECUTED** (§1b); D3–D9 remain planned. |
| **Automatic-RED rule** | Any confirmed PHI/financial exposure to an unauthorized principal = automatic RED. **Non-waivable by the release owner**; waivable only by the security/data-protection owner (Alexander Gremu) in writing with remediation evidence (`waiver-ledger.md` Part 3). |
| **Gate D verdict** | **IN PROGRESS** — D1 COMPLETE; D2 round-3 tranche PASS (§1b, no exposure found); D3–D9 NOT RUN. No gate verdict is issued until D9 closes. |

---

## 1. D1 — Classification inventory (COMPLETE)

**Objective (test-plan §Gate D):** inventory every table/column by sensitivity (PHI, financial, credentials, PII, operational) across the 188-table census; output feeds D2–D9 scope.

**Method:** `qualification/probes/d1-classification-inventory.test.ts` boots the disposable embedded-PG fixture (read-only catalog queries — **zero business data read or written**), classifies every column of every base table by documented name/type patterns (full pattern list + limits in the probe header), rolls each table up to its highest-severity class, and carries `relrowsecurity` / `relforcerowsecurity` / live policy count per table as the D2 hand-off. Classification bias is deliberately **conservative** (over-inclusion widens D2–D9 scrutiny; under-inclusion would be the audit risk — the principal may down-classify rows on review).

### Evidence

| Check | Command | Expected | Actual | Result | Artifact |
| :-- | :-- | :-- | :-- | :-: | :-- |
| D1.1 inventory run | `LEDGR_TEST_ENV=local npx vitest run --config qualification/probes/vitest.config.ts qualification/probes/d1-classification-inventory.test.ts` | exit 0; census assertion `base tables == 188` passes; artifacts written | exit 0; **188 base tables (relkind r=188, v=25), 239 migrations, PG 17.10**; JSON + MD written | **PASS** | `qualification/artifacts/D1-classification-run.log` |
| D1.2 census reconciliation | assertion inside D1.1 vs `baseline.md` A.5 / defects.md v1.2 (188 tables at the `7c6731d` re-anchor) | equal | **188 = 188** | **PASS** | same log |
| D1.3 machine-readable inventory | file `D1-classification-inventory.json` | per-column class + basis for all 2,661 columns; per-table RLS context | written; 188 table entries | **PASS** | `qualification/artifacts/D1-classification-inventory.json` |
| D1.4 human-readable summary | file `D1-classification-inventory.md` | counts by class, PHI list, CREDENTIAL-column tables, full listing, D2 hand-off notes | written | **PASS** | `qualification/artifacts/D1-classification-inventory.md` |

### Results

**Table classes (188):** PHI **30** · CREDENTIAL **8** · FINANCIAL **73** · PII **4** · OPERATIONAL **73**.
**Column classes (2,661):** PHI **392** · CREDENTIAL **20** · FINANCIAL **616** · PII **65** · OPERATIONAL **1,568**.

> **Round-3 correction (2026-12-04, v2 re-run — disclosed widening, not a silent re-tighten):** the round-3 item-7 review found `api_keys.key_hash` / `key_prefix` — the SHA-256 hash of the raw public-API key (`supabase/functions/create-api-key/index.ts:65`) — classified OPERATIONAL by the v1 pattern (`api_key` requires the `api_` prefix; `key_hash` has none). `CRED_COLUMN` was widened by exactly `key_hash|key_prefix|signing_secret` (fix comment in the probe header); no existing match removed. v1→v2 deltas: CREDENTIAL tables **7→8** (`api_keys` added), CREDENTIAL columns **18→20**, OPERATIONAL tables **74→73**, OPERATIONAL columns **1,570→1,568**, multi-class tables **58→59**. Everything else identical (PHI 30/392, FINANCIAL 73/616, PII 4/65, census 188, zero-policy 10, FORCE-RLS 25). v1 run log retained as `D1-classification-run.log`; v2 log `D1-classification-run-v2.log` (exit 0). JSON/MD artifacts regenerated in place; v1 versions remain in git history at `7114b6c`.

**PHI tables (30):** `patients`, `patient_visits`, `patient_admissions`, `clinical_consultations`, `clinical_consultation_addenda`, `clinical_procedure_orders`, `prescriptions`, `prescription_items`, `lab_orders`, `lab_order_items`, `lab_specimens`, `dispensation_records`, `medication_batches`, `insurance_claims`, `insurance_claim_items`, `insurance_providers`, `hospital_wards`, `hospital_beds`, `bed_allocations`, `inpatient_care_logs`, `radiology_orders`, `radiology_order_items`, `healthcare_appointments`, `doctor_fee_contracts`, `doctor_fee_earnings`, plus 5 conservative over-matches documented below (`businesses`, `business_users`, `business_invitations`, `invoices`, `products`).

**Cross-references against the locked register (all reconcile):**
- **FORCE-RLS tables = 25** = the healthcare set: the 24 FORCE-RLS healthcare tables (WP-14/DEF-12 scope) + `clinical_consultation_addenda` (`20270125000000`). Matches defects.md exactly.
- **Zero-policy tables = 10** = exactly the defects.md RLS-baseline list (`profiles`, `ai_insights_usage`, `api_usage`, `business_terms_acceptances`, `phone_accounts`, `pos_approvals`, `pos_corrections`, `pos_held_orders`, `subscription_reminders_sent`, `support_agent_usage`) — all `relrowsecurity=true`, `relforcerowsecurity=false`.
- **Tables without RLS = 0** (of 188).
- **CREDENTIAL-column tables (10, v2):** `api_keys(key_hash, key_prefix)` *(round-3 addition — see correction above)*, `webhooks(secret)`, `business_invitations(token)`, `business_users(invitation_token)`, `phone_accounts(temporary_password)`, `pos_approvals(token)`, `pos_price_overrides(token)`, `api_usage(api_key, api_key_id)`, `audit_log(session_id)`, `webhook_deliveries` (table-prefix rule, see below).

**Conservative over-matches (intentionally kept, documented for principal review/down-classification):**

| Table | Class | Matched columns | Why kept |
| :-- | :-: | :-- | :-- |
| `businesses` | PHI | `healthcare_tax_mode`, `healthcare_taxable_categories` | billing-config columns, not patient data; table is org-level PII/operational. Kept so D3/D4 scrutinise healthcare billing config propagation. |
| `products` | PHI | `healthcare_item_type`, `is_dispensable`, `dosage_form` | pharmacy-catalogue attributes on the shared catalogue; not patient data. Kept: dispense-ability metadata is clinically load-bearing. |
| `invoices` | PHI | `visit_id` | visit linkage; Decision 2 (`questions-for-product-team.md`) flags real PHI-in-invoice-notes risk — conservative PHI keeps D3/D5 sampling on invoices. |
| `business_users`, `business_invitations` | PHI | `clinical_role` (+ table PII surface) | clinical-staff marker, not patient data. Kept: role membership is privacy-relevant. |
| `insurance_providers` | PHI | `room_upgrade_charge_to_patient` | pricing flag matching `patient`; table is provider reference data. |
| `webhook_deliveries` | CREDENTIAL | whole table via `webhook_` prefix | delivery-log rows; `payload`/`response_body` can capture signed webhook bodies. Kept for D5 sampling. |

**Probe iteration log (pre-artifact, probe-side only):** run 1's regex had two false positives — bare `proceed` matched `fixed_assets.disposal_proceeds`, bare `ward` matched `leave_balances.carried_forward` inside "for**ward**". Both fixed before the artifact shipped (`proceed` removed; `ward` → `ward_id|ward_name|ward_code|hospital_ward`); re-run moved `fixed_assets`→FINANCIAL and `leave_balances`→OPERATIONAL (PHI 32→30). Fix log lives in the probe header. No product file, migration, or test asset was touched.

### D1 verdict: **COMPLETE** — inventory reconciles with the census and the locked register on every cross-reference.

---

## 1b. D2 (round-3 tranche) — EXECUTED 2026-12-04, live PG 17.10

**Round-3 directive item 8 order honoured:** D2.1 anonymous-key + D2.2 cross-organisation + D2.3 SECURITY DEFINER sweep FIRST; D2.4 zero-policy tables LAST. Probe: `qualification/probes/d2-storage-layer-round3.test.ts` (**8/8 PASS, exit 0**); evidence: `qualification/artifacts/D2-storage-layer-run.log` + `D2-anon-definer-verification.log`. Two organisations seeded (org-A/org-B owners, HEALTHCARE plan); org-B rows carry unique sentinel strings (MRN `D2X-LEAK-B01`, name `LeakSentinelB`, api-key hash `D2X-HASH-SENTINEL-B`, the 64-char webhook signing secret). Every probe runs inside `db.asRole()` (set_config claims + `set local role` + automatic ROLLBACK).

| Tranche | Result | Detail |
| :-- | :-- | :-- |
| **D2.1 anon reads/writes** (8 surfaces: PHI `patients`/`patient_visits`/`prescriptions`, FINANCIAL `expenses`/`invoices`, CREDENTIAL `webhooks`/`api_keys`/`api_usage`) | **16/16 DENIED (42501)** | Every anon read returned 0 rows-or-denial; every anon write (schema-valid minimal INSERT via introspected NOT NULL fill) denied 42501. Mechanism: grant-layer revocation fires first in the harness (bootstrap.sql grants no application-table defaults; `20261216000000` revoked public grants) — labelled, not counted as an RLS proof. |
| **D2.2 cross-org reads** (org-A owner → org-B rows, `where business_id`) | **0 leaks / 8 surfaces** | PHI + FINANCIAL + `api_usage`: **EMPTY** (RLS tenant filter — these tables DO grant authenticated, so this is a genuine RLS-layer isolation proof). `webhooks`/`api_keys`: DENIED(42501) (grant layer). |
| **D2.2 cross-org writes + IDOR** | **0 writes, sentinel intact** | UPDATE org-B patient → 0 rows affected; INSERT into org-B → denied; PK-addressed reads of org-B `prescription_items`/`webhooks`/`expenses` → 0 rows/denied; post-probe re-read under org-B ownership confirms `first_name`/`mrn` unchanged. |
| **D2.3 definer enumeration** | **377 functions, 0 unpinned, 26 PUBLIC-execute** | All 377 `SECURITY DEFINER` functions are in `public`; **every one has `search_path` pinned** (0 unpinned); 26 have default PUBLIC execute (trigger guards + membership-checked RPCs — sample in the run log). |
| **D2.3 sentinel-leak sweep** | **262 candidates called ×2 roles — 0 leaks** | 465 denied calls, 7 empty results, 52 row-returning calls, **0 sentinel hits**. The 3 functions that returned rows to **anon** (`user_has_role`, `ledgr_monthly_document_count`, `_ledgr_pos_actor_name`) were individually verified (`D2-anon-definer-verification.log`): all return guarded `false`/`null` — `ledgr_monthly_document_count` has an explicit `is_business_member` NULL guard (`20260921000002:56`), and an org-A owner querying org-B's count also gets `null`. |
| **D2.4 zero-policy tables (10)** | **reads+writes DENIED(42501); service path OK; counts 0** | Every authenticated read AND every schema-valid INSERT denied 42501 on all 10 tables; service-role count reads all OK; post-probe counts all 0 (nothing landed). |

**D2 tranche verdict: PASS — no exposure found.** Denials at the grant layer are recorded as harness mechanics; the RLS-layer tenant-isolation proofs are the D2.2 EMPTY results (tables where authenticated holds grants). Hardening observation (recorded, NOT fixed, per no-fixes-during-qualification): the 26 PUBLIC-execute definer functions could have `REVOKE EXECUTE ... FROM PUBLIC` where only `authenticated` needs them — defence-in-depth only; the sentinel sweep shows none leaks today.

**Probe-iteration disclosure (fail-for-right-reason):** run 1 failed on a `text[]` literal; run 2–3 on NOT NULL seed columns (`expenses.status`, `contacts.name`) — fixed by introspected fills; run 4–5 produced a spurious `42703` on the invoices anon-write from a probe-side typo (`enumsortlimit` → `enumsortorder` in the enum literal) — fixed; run 7 (artifact) is the final clean pass. No product file, migration, or release test was touched.

## 2. D2–D9 hand-off (D2 round-3 tranche executed above; D3–D9 planned — NOT RUN)

Scope source = `D1-classification-inventory.json`. ~~Priority order derived from D1~~ **Order reversed by the principal's round-3 directive item 8 (2026-12-04): anonymous-key + cross-organisation probes on the PHI/FINANCIAL/CREDENTIAL surface and the SECURITY DEFINER sweep run FIRST; the 10 zero-policy tables run LAST.**

1. **D2 (storage layer) — round-3 order:**
   - **D2.1 (first): anonymous-key probes** — with no JWT claim (anon/absent role), attempt reads and writes across the PHI (30), FINANCIAL (73), and CREDENTIAL (8) table surface; expected: 0 rows / SQLSTATE 42501 or equivalent denial, and **zero writes** asserted by row-count before/after.
   - **D2.2 (first): cross-organisation probes** — org-A authenticated users against org-B rows on the same three surfaces (IDOR shape at the storage layer); expected: 0 rows returned, 0 rows mutated.
   - **D2.3 (first): SECURITY DEFINER sweep** — every `SECURITY DEFINER` function (640 in census) enumerated for pinned `search_path`, `EXECUTE` grants to `public`/`anon`/`authenticated`, and callable-as-low-privilege behaviour on PHI/FINANCIAL/CREDENTIAL-touching functions.
   - **D2.4 (last): the 10 zero-policy tables** (`api_usage`, `phone_accounts`, `pos_approvals`, `pos_corrections`, `pos_held_orders`, `subscription_reminders_sent`, `profiles`, `ai_insights_usage`, `business_terms_acceptances`, `support_agent_usage`) — RLS is on with zero policies (default-deny for non-bypass roles); verify the *service-role* read/write paths and the `EXECUTE` grants; column-level grants; PHI/GL mutator grant audit.
2. **D3 (API layer):** over-fetch/IDOR probes on the 30 PHI + 73 FINANCIAL tables; error-payload leakage. Cloud PostgREST leg = NV-04.
3. **D4 (client persistence):** `healthcare-pwa-phi-cache` spec (deferred from Gate A §1, needs the vite-build + PAC harness) + per-vertical outbound-link builders (`wa.me`/`sms:`/`mailto:` PHI-free check, DEF-06b regression).
4. **D5 (logs/telemetry):** `audit_log(session_id)` + `_redact_healthcare_audit_phi` coverage on the 11 trigger-attached tables (DEF-10d `verify_audit_chain`); AI-context builder sweep (DEF-08).
5. **D6–D9:** per test-plan §Gate D (session/auth surfaces, backup/DSR portability — ties to NV-08/DEF-12, incident/retention).

## 3. Findings from D1

None — D1 is descriptive (inventory). No exposure was asserted or measured at D1; D2–D9 make those determinations. No waiver invoked.

## 4. Artifact index (Gate D)

| Artifact | Content |
| :-- | :-- |
| `qualification/artifacts/D1-classification-run.log` | D1.1 run (vitest, exit 0, census assertion, class counts, CREDENTIAL table list) |
| `qualification/artifacts/D1-classification-run-v2.log` | **Round-3:** v2 re-run after the disclosed `key_hash\|key_prefix\|signing_secret` widening (CREDENTIAL 7→8 tables; exit 0) |
| `qualification/probes/d2-storage-layer-round3.test.ts` | **Round-3:** D2 tranche probe (8 tests) — anon, cross-org, SECURITY DEFINER sentinel sweep, zero-policy tables |
| `qualification/artifacts/D2-storage-layer-run.log` | **Round-3:** D2 tranche execution log (8/8 PASS, exit 0, full per-surface reports) |
| `qualification/artifacts/D2-anon-definer-verification.log` | **Round-3:** the 3 anon-callable definer functions individually verified to return guarded `false`/`null` (0 leaks) |
| `qualification/artifacts/D1-classification-inventory.json` | full per-column inventory (188 tables, 2,661 columns, class + basis + RLS context) |
| `qualification/artifacts/D1-classification-inventory.md` | human-readable summary + D2 hand-off notes |
| `qualification/probes/d1-classification-inventory.test.ts` | the probe (methodology, patterns, limits, regex-fix log) |