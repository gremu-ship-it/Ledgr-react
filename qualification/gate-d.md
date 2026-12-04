# Gate D — Data Protection & Access Control (elevated)

| | |
| :-- | :-- |
| **Gate** | D (elevated — D1→D9, ordered) |
| **Session date (UTC, `date -u`)** | 2026-12-04 |
| **Repo state** | `arena/863f6b60-ledgr-react` @ `fc8d200` + this commit; zero tracked product/test modifications (qualification assets only) |
| **Engines** | embedded PostgreSQL 17.10 (`tests/release/database.mjs` fixture, full 239-migration replay, node v22.22.3) |
| **Scope this session** | **D1 only** — principal directive 2026-12-04 item 9: "Then Gate D, D1 first." D2–D9 execute in the following session(s) with D1's inventory as their scope source. |
| **Automatic-RED rule** | Any confirmed PHI/financial exposure to an unauthorized principal = automatic RED. **Non-waivable by the release owner**; waivable only by the security/data-protection owner (Alexander Gremu) in writing with remediation evidence (`waiver-ledger.md` Part 3). |
| **Gate D verdict** | **IN PROGRESS** — D1 COMPLETE (below); D2–D9 NOT RUN. No gate verdict is issued until D9 closes. |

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

**Table classes (188):** PHI **30** · CREDENTIAL **7** · FINANCIAL **73** · PII **4** · OPERATIONAL **74**.
**Column classes (2,661):** PHI **392** · CREDENTIAL **18** · FINANCIAL **616** · PII **65** · OPERATIONAL **1,570**.

**PHI tables (30):** `patients`, `patient_visits`, `patient_admissions`, `clinical_consultations`, `clinical_consultation_addenda`, `clinical_procedure_orders`, `prescriptions`, `prescription_items`, `lab_orders`, `lab_order_items`, `lab_specimens`, `dispensation_records`, `medication_batches`, `insurance_claims`, `insurance_claim_items`, `insurance_providers`, `hospital_wards`, `hospital_beds`, `bed_allocations`, `inpatient_care_logs`, `radiology_orders`, `radiology_order_items`, `healthcare_appointments`, `doctor_fee_contracts`, `doctor_fee_earnings`, plus 5 conservative over-matches documented below (`businesses`, `business_users`, `business_invitations`, `invoices`, `products`).

**Cross-references against the locked register (all reconcile):**
- **FORCE-RLS tables = 25** = the healthcare set: the 24 FORCE-RLS healthcare tables (WP-14/DEF-12 scope) + `clinical_consultation_addenda` (`20270125000000`). Matches defects.md exactly.
- **Zero-policy tables = 10** = exactly the defects.md RLS-baseline list (`profiles`, `ai_insights_usage`, `api_usage`, `business_terms_acceptances`, `phone_accounts`, `pos_approvals`, `pos_corrections`, `pos_held_orders`, `subscription_reminders_sent`, `support_agent_usage`) — all `relrowsecurity=true`, `relforcerowsecurity=false`.
- **Tables without RLS = 0** (of 188).
- **CREDENTIAL-column tables (9):** `webhooks(secret)`, `business_invitations(token)`, `business_users(invitation_token)`, `phone_accounts(temporary_password)`, `pos_approvals(token)`, `pos_price_overrides(token)`, `api_usage(api_key, api_key_id)`, `audit_log(session_id)`, `webhook_deliveries` (table-prefix rule, see below).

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

## 2. D2–D9 hand-off (planned next session — NOT RUN)

Scope source = `D1-classification-inventory.json`. Priority order derived from D1:

1. **D2 (storage layer):** the 10 zero-policy tables (7 carry CREDENTIAL/FINANCIAL/PII columns: `api_usage`, `phone_accounts`, `pos_approvals`, `pos_corrections`, `pos_held_orders`, `subscription_reminders_sent`, `profiles`) — RLS is on with zero policies (default-deny for non-bypass roles), but D2 must verify the *service-role* read/write paths and the `EXECUTE` grants; then all `SECURITY DEFINER` functions (640 in census) for pinned `search_path`; column-level grants; PHI/GL mutator grant audit.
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
| `qualification/artifacts/D1-classification-inventory.json` | full per-column inventory (188 tables, 2,661 columns, class + basis + RLS context) |
| `qualification/artifacts/D1-classification-inventory.md` | human-readable summary + D2 hand-off notes |
| `qualification/probes/d1-classification-inventory.test.ts` | the probe (methodology, patterns, limits, regex-fix log) |