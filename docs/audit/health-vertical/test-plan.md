# Health & Clinic Vertical — QA Verification & Retest Plan

**Branch / Commit:** `arena/0bc31ffb-ledgr-react` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`

---

## 1. Two-Tier Test Execution Architecture

### Tier 1 — Default CI Suite (Must Remain Green)
- **Command:** `npm run typecheck && npm run lint && npm test`
- **Observed Baseline:** `tsc -b` (`exit 0`), `vitest run` (`365/365` files, `2,650/2,650` tests — includes `12/12` mocked healthcare service files / `157` tests, `14/14` healthcare RBAC/UI/migration files / `83` tests, and `111/111` Construction/Manufacturing/POS/Cache files / `778` tests).
- **Exclusion:** `vitest.config.ts` includes `src/**/*.test.ts(x)`, so `tests/audit/healthcare/**` does not break default CI until fixes land.

### Tier 2 — Audit Defect & Reconciliation Suite (`tests/audit/healthcare/`)
- **Command:** `npx vitest run --config tests/audit/healthcare/vitest.config.ts`
- **Design Rule:** Zero mocking of the component/service under test. Real services/repositories run against either direct pure inputs, real `useAppStore`/`usePermissions`, unmodified source/SQL contract checks, or an HTTP `globalThis.fetch` PostgREST/RPC wire spy.
- **Expected Current Behavior:** `RECON-01.*.test.ts` **PASSES** (proving pure math, vertical gating, and store switching), while every `DEF-xx.*.test.ts` **FAILS** against current code until the corresponding defect is fixed.

---

## 2. Live Staging / Local Postgres Verification Plan (Currently Blocked)

### Required Synthetic Fixtures (Safe / Non-Production Only)
- **Tenants:** `Clinic A` (Enterprise, `HEALTHCARE`, Sites: `Site 1 — Blantyre`, `Site 2 — Lilongwe`), `Clinic B` (Enterprise, `HEALTHCARE`), `Builder Co` (`CONSTRUCTION`), `Factory Co` (`MANUFACTURING`), `Shop Co` (`RETAIL`).
- **Users / Roles:** `reception`, `nurse`, `clinician`, `lab_tech`, `radiologist`, `pharmacist`, `billing_clerk`, `medical_director`, `viewer`, `auditor`, `accountant` (no `clinical_role`), `owner`, plus one multi-org user assigned to `Clinic A` (`clinician`) and `Clinic B` (`billing_clerk`).
- **Patients:** `John Banda` (`PAT-2026-0001`, Penicillin allergy) and `Jonah Banda` (`PAT-2026-0002`, no allergies).
- **Stock & Finance:** Item `Consumable X` (`10` units @ cost `10`, sell `15`), `Consultation Fee = 100`, zero tax/discount cash path + `20%` copay / `30,000` bed cap HMO path.

### Blocked Live Suites to Run Once Fixes Land & Postgres/Docker/Staging Fixture Access Is Approved
1. **`LIVE-RLS-01` (Two-Tenant × 11-Role Matrix):** Execute real authenticated PostgREST/RPC calls across all 20+ healthcare tables verifying Clinic A Site 1 ↔ Site 2 ↔ Clinic B isolation, `triage_write`, `viewer`/`auditor` read-only enforcement, and `accountant` (`clinical_role = NULL`) denial.
2. **`LIVE-E2E-01` (Worked Section-4 Reconciliation):** Start `10` units -> register patient -> consult (`100`) -> dispense `2` (`2 × 15 = 30`) -> invoice `130` -> pay `50` (`80` due) -> pay `80` (`0` due) -> retry payment with same UUID (`0` duplicates) -> verify `8` units on hand, GL balanced (`Δ = 0.00`), and `Clinic B` untouched.
3. **`LIVE-CONC-01` (Concurrency & Failure):** Parallel booking of last appointment slot, parallel MRN generation, parallel `createInvoiceForVisit` clicks, closed-period invoice/claim posting, and forced mid-flight error during `dischargePatient` / `transferPatientBed`.
4. **`LIVE-PWA-01` (Browser & Cache Storage):** Build PWA (`npm run build`), run Playwright against `/healthcare/patients`, `/healthcare/consultation`, `/healthcare/lab`, inspect Cache Storage `ledgr-api-cache` and IndexedDB after navigation and after `switchBusiness` / logout.
5. **`LIVE-XVERT-01` (Pre/Post Cross-Vertical Smoke):** Run construction job-cost valuation, manufacturing work-order material issue, and retail POS sale before and after healthcare E2E; reconcile ERP trial balance.

---

## 3. Exit Gate Criteria for Production Sign-Off

1. Every `tests/audit/healthcare/DEF-*.test.ts` file passes without `test.fails` or mocking the SUT.
2. `npm run verify` (`typecheck`, `lint`, `test`, `test:release:types`, `test:release`, `build`) exits `0`.
3. `LIVE-RLS-01`, `LIVE-E2E-01`, `LIVE-CONC-01`, `LIVE-PWA-01`, and `LIVE-XVERT-01` pass on `ledgr-staging` or ephemeral local Postgres.
4. Networked `npm audit` shows `0` unmitigated critical/high runtime CVEs.
5. All open product decisions in `questions-for-product-team.md` are formally resolved and signed off.
