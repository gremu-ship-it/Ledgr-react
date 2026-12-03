# Healthcare Vertical Release Notes (Pre-Promotion Draft — BLOCKED)

**Release Status:** **BLOCKED — DO NOT DEPLOY TO PRODUCTION**  
**Target Branch / Date:** `arena/0bc31ffb-ledgr-react` @ `2026-12-03` UTC (branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`)  
**Blocking Gates:** Open §3 blockers in `docs/audit/health-vertical/defects.md`, incomplete Prompt D cloud verification (`docs/audit/health-vertical/cloud-verification-results.md`), and missing human sign-off (`docs/audit/health-vertical/sign-off.md`).

---

## 1. Changelog (from `docs/audit/health-vertical/defects.md` Transitions)

### Remediated & Verified in Local Gate v2 (`embedded-postgres` 17.10 + Headless Chromium)

| Defect | Sev | WP | Change Summary |
| :--- | :-: | :---: | :--- |
| **DEF-01** | **P0** | WP-02 | `finalizeAndPayVisitInvoice` generates and preserves valid UUID `p_client_key` values across retries (`src/services/healthcareService.ts`, `BillingPage.tsx`). |
| **DEF-02a** | **P0** | WP-04 | `usePermissions.ts` blocks `viewer`/`auditor` writes even when `clinical_role` is set; `20270116000000` removes the `v_clinical_role IS NULL` clinical fallback and blocks `accountant` writes and `auditor` PHI reads across 24 tables (`DEF-02b` vitals/stage trigger on `patient_visits` remains OPEN under `WP-08`). |
| **DEF-04c** | **P0** | WP-10 | `submitInsuranceBilling` finalizes insurer invoices; `20270119000000` auto-links `insurance_claims.invoice_id` via trigger and adds atomic `settle_insurance_claim` RPC syncing GL + claim + invoice. |
| **DEF-04d** | **P0** | WP-11 | `20270118000000` enforces `uq_active_bed_allocation` on `(business_id, bed_id)` and ships atomic `admit_patient_to_bed`, `transfer_patient_bed`, and `discharge_patient` RPCs wired into `inpatientService.ts` (rollback fallback = abort/retry atomic RPC only; legacy client fallback removal pending). |
| **DEF-05** | **P0** | WP-03 | Workbox `NetworkOnly` enforced on all PHI `/rest/v1/*` paths (`src/lib/swApiCachePolicy.ts`, `vite.config.ts`); `switchBusiness` and `logout` wipe `ledgr-api-cache` and `ledgr-rq-cache`. |
| **DEF-07** | **P1** | WP-01 | `healthcareDashboardService.ts` aligned to `doctor_fee_earnings.earned_commission` and `'paid'` status under regenerated `Database` types. |
| **DEF-08** | **P1** | WP-01 | `src/lib/ai/context.ts` aligned to `hospital_beds`, `approved_amount`, and valid claim statuses. |
| **DEF-15** | **P0** | WP-16 | `20270114000000` sets `stock_movements.movement_date` in `dispense_prescription_item`, locks `inventory_balances` `FOR UPDATE`, and posts atomic COGS GL entries. |
| **DEF-16** | **P1** | WP-17 | `20270115000000` enforces clinical station authority on `next_specimen_barcode`, `next_claim_number`, and `next_admission_number`, revoking `PUBLIC`/`anon`. |
| **DEF-17** | **P0** | WP-09 | `20270117000000` prevents concurrent appointment double-booking (GiST `uq_healthcare_appointments_provider_slot`) and duplicate active primary visit invoices (`uq_invoices_visit_id_active`). |

### Partially Remediated / Still Open (Release Blockers)

- **Open `P0`:** `DEF-03` (multi-site `branch_id` isolation `WP-15`; interim 2nd-branch guard `WP-18` not yet shipped), `DEF-04a` (fail-closed AR posting `WP-05`), `DEF-04b` (`repos.invoice.createWithLines` routing `WP-05` — DB guard shipped), `DEF-04e` (batch receipt GL fail-closed `WP-06`), `DEF-10a` (allergy/interaction override confirmation `WP-07`), `DEF-10c` (verified lab result overwrite guard `WP-07`), **`DEF-12` (reverted `P1 → P0`: healthcare backup export omitted + zero restore drill evidence `WP-14`)**.
- **Open / Blocked `P1`/`P2`:** `DEF-02b` (`patient_visits` vitals/stage trigger `WP-08`), `DEF-11` / `DEF-18a` / `DEF-18b` (`WP-19` repo pub migration + staging `realtime` `UNHEALTHY`; prod already publishes the 3 tables), `ENV-SMTP-01` (staging `site_url` → prod origin + `smtp_host: null`), `DEF-19` (`MEDICAL_TAX_RATE=0` jurisdiction review `WP-19`), `MON-01` (`WP-13` minor-unit allocation hardening), `DEF-06a` (cancel/reschedule UI `WP-14`), `DEF-06b` (outbound WhatsApp/SMS reminder PHI `WP-14`), `DEF-09` (dispensed qty billing & consultation-fee gating `WP-12`), `DEF-10b` (signed consultation lock `WP-08`), `DEF-10d` (clinical audit triggers `WP-08`), `DEF-13` (patient edit & check-in redirect `WP-14`), `DEF-14` (`FORCE ROW LEVEL SECURITY` `WP-08`; `10` zero-policy tables & `0` `TRUNCATE` grants reconciled).

---

## 2. Flags, Runtime Policies & Configuration

### `LEDGR_R13_LIVE_UUID_SHAPE`
- **What it is:** A **test-harness-only** environment variable in `tests/release/database.mjs` and `.github/workflows/ci.yml` (`default`: unset, schema uses `text` from early migrations; `=1`: alters 7 legacy columns — `stock_movements.source_id`/`created_by`, `journal_entries.source_id`/`created_by`, `invoices.created_by`, `invoice_payments.created_by`, `accounting_periods.closed_by` — to `uuid` before replaying `20261011000000`+ to match production's actual column types).
- **Production runtime value:** Not used in browser/Edge Function runtime.
- **Recommendation before release:** Collapse the repo-vs-prod `text` vs `uuid` column divergence via an idempotent reconciling migration (or explicitly maintain both CI legs in `.github/workflows/ci.yml` until collapsed).

### Workbox PWA Policy (`src/lib/swApiCachePolicy.ts` & `vite.config.ts`)
- **Policy version / identifier:** `IC 2026-09-25 P8 & WP-03 (DEF-05)` allowlist policy (`cleanupOutdatedCaches: true`, `clientsClaim: true`).
- **PHI & Financial Endpoints (`NetworkOnly`, first-match):** Every path matching `FINANCIAL_REST_RESOURCE_PREFIXES` or `PHI_REST_RESOURCE_PREFIXES` (`bed_allocations`, `clinical_*`, `contacts`, `dispensation_records`, `doctor_fee_*`, `healthcare_appointments`, `hospital_*`, `inpatient_*`, `insurance_*`, `lab_*`, `medication_*`, `patient*`, `prescription*`, `radiology_*`), plus `/auth/v1/` and a fail-closed `/rest/v1/` catch-all.
- **Allowlisted Reference Cache (`ledgr-api-cache`, `NetworkFirst`, 4s timeout, 24h TTL, max 200 entries):** Strictly limited to `SAFE_REFERENCE_REST_RESOURCE_PREFIXES` (`branches`, `businesses`, `departments`, `healthcare_service_catalogue`, `inventory_locations`, `product_categories`, `products`, `profiles`).
- **Identity-Transition Purge (`src/lib/cacheWipe.ts`):** `switchBusiness` and `logout` wipe `ledgr-api-cache` (CacheStorage) and `ledgr-rq-cache` (IndexedDB).

### Supabase Realtime Settings (`DEF-11`)
- **Client subscriptions (`MedicalInventoryStation.tsx`):** Subscribes to `postgres_changes` on `public.medication_batches`, `public.stock_movements`, and `public.products`.
- **Required DB / Cloud Config (CURRENTLY MISSING ON STAGING & REPO):** Must add a committed migration publishing those 3 tables to `supabase_realtime` (`ALTER PUBLICATION supabase_realtime ADD TABLE public.medication_batches, public.stock_movements, public.products;`) and verify the Realtime service is `ACTIVE_HEALTHY` before enabling live alerts.

---

## 3. Operational Prerequisites

1. **DEC-03 Branch Binding for `billing_clerk` / `cashier`:**
   - Provisioned clinic `billing_clerk` users must carry a sales/finance base role (`cashier` with a non-null `branch_id`, or `accountant`/`admin`) alongside `clinical_role = 'billing_clerk'`. Assigning `role = 'cashier'` with `branch_id IS NULL` or `role = 'viewer'` is rejected (`42501`) by `public.invoices` RLS and `record_invoice_payment`.
2. **Single-Site Operating Guidance (`DEF-03`):**
   - Until `DEF-03` (WP-15 multi-site `branch_id` isolation across healthcare tables, queues, wards, and batches) is shipped, onboarded healthcare tenants must operate as **single-site clinics** (`1` active branch) or enforce site separation procedurally.
3. **Outbound Reminder Links (`DEF-06b`):**
   - Outbound WhatsApp/SMS appointment reminder URLs currently include patient name and visit details (`DEF-06b` OPEN). Clinics must be advised not to enable automated external reminder links until `DEF-06b` is remediated or formally waived.
