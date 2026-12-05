# Health & Clinic — Findings Register (qualification)

**Vertical:** Health & Clinic
**Target of record:** `arena/863f6b60-ledgr-react` @ `fb6dea7`+ (round-2 evidence at `fc8d200`+)
**Created:** 2026-12-04 (`date -u`) — at the principal's round-2 directive item 2 ("State who made these decisions and where recorded … If not me, mark the row OPEN, decision pending").
**Severity rubric (locked):** patient safety > financial integrity > security/privacy > operational/other.
**Register boundary:** `docs/audit/health-vertical/defects.md` is the LOCKED audit SSOT and is **not modified** by qualification. These are qualification findings; the decision-pending markings on the DEF rows live here and are cross-referenced from `qualification/gate-a-reclassification.md` §5/§11.2.

---

## HEALTH-001 — DEF-03 site-scoping policy decision is not attributed to the principal

| Field | Value |
| :-- | :-- |
| **ID** | HEALTH-001 |
| **Severity** | **P2 — operational / assurance (decision governance).** The implemented policy is conservative (full branch isolation); the gap is provenance, not behavior. Patient-safety relevance: indirect (scoping integrity). |
| **Status** | **OPEN — owner: principal; decision pending.** No agent policy determination is implied. |
| **Finding** | The DEF-03 remediation (WP-15, `e6645e1`, migration `20270124000000`) implemented "branch = site" scoping across 21 healthcare operational tables and lifted the interim WP-18 2nd-branch guard (`b7c40c9`). The audit itself recorded the governing questions as **open**: `docs/audit/health-vertical/questions-for-product-team.md` §2 row "Production `Demo company Ltd` & `Demo Health` disposition … confirm `WP-18` interim guard semantics" and Decision 4 (auto-bind `billing_clerk` to default `branch_id` vs explicit selection per invite) — **As-Of 2026-12-03T13:55Z, no answers recorded anywhere in the repo** (defects.md, executive-summary.md, PR #388/#389 bodies checked). The implementation commits carry the `arena-agent` co-author trailer; no principal decision record exists. |
| **Evidence pointer** | `docs/audit/health-vertical/questions-for-product-team.md:22-23,39`; `docs/audit/health-vertical/defects.md:61` (DEF-03 row); `git show e6645e1 --stat`, `git show b7c40c9 --stat` (co-author trailers); `qualification/gate-a-reclassification.md` §11.2. |
| **WP mapping** | **Owner: principal.** The principal records the site-scoping policy decision (WP-18 guard semantics + billing_clerk binding rule) in writing; then this row closes. No code change implied unless the decision differs from the implemented conservative policy. |

## HEALTH-002 — DEF-10a override rules: the "minimum role allowed to override" decision is unanswered

| Field | Value |
| :-- | :-- |
| **ID** | HEALTH-002 |
| **Severity** | **P2 — operational / assurance (decision governance), patient-safety-relevant.** The implemented rules are strictly conservative (signature-locked confirmation + mandatory clinical reason + notes stamping); the unanswered question is *who* may override, which bounds who can lawfully bypass the safety block. |
| **Status** | **OPEN — owner: principal; decision pending.** No agent clinical-policy determination is implied. |
| **Finding** | `questions-for-product-team.md` §2 row "Allergy/interaction override & lab immutability — **Confirm minimum role allowed to override severe allergy/interaction warnings (`doctor`/`medical_director` + mandatory reason)** and verified lab addendum flow" — **no answer recorded**. The WP-07 implementation (`dfc4b5a`, agent-co-authored) enforces confirmation + mandatory reason (`assertPrescriptionSafetyConfirmed`, `[Safety Override Confirmed]` notes stamp) but does **not** implement a role restriction on who may confirm — any prescriber-capable user with the confirmation UI can override with a reason. The audit question remains open. |
| **Evidence pointer** | `docs/audit/health-vertical/questions-for-product-team.md:44`; `docs/audit/health-vertical/defects.md:74` (DEF-10a row); `dfc4b5a8` diff (`ConsultationRoomPage.tsx:680-900`, `healthcareService.ts`); `qualification/gate-a-reclassification.md` §11.2. |
| **WP mapping** | **Owner: principal.** The principal records the minimum-role decision (doctor/medical_director vs any prescriber) in writing; if narrower than implemented, a follow-up WP adds the role gate. |

## HEALTH-003 — DEF-19 tax-policy decision (MRA treatment) is not attributed to the principal

| Field | Value |
| :-- | :-- |
| **ID** | HEALTH-003 |
| **Severity** | **P2 — operational / assurance (decision governance), financial-integrity-relevant.** The implemented default is the conservative one (`exempt`, `MEDICAL_TAX_RATE = 0` preserved); the gap is that the tax-treatment policy is an unrecorded implementation choice. |
| **Status** | **OPEN — owner: principal; decision pending.** No agent tax-policy determination is implied. |
| **Finding** | `questions-for-product-team.md` Decision 3 asks whether clinical services remain `vat_exempt` while pharmacy OTC drugs/devices honor `products.sales_tax_code`, or whether all licensed clinic charges are exempt (MRA rules) — **no answer recorded**. WP-19a (`0d31b32`, migration `20270126000000`, `src/lib/healthcare/tax.ts`) implemented a configurable `healthcare_tax_mode` defaulting to `'exempt'` with `MEDICAL_TAX_RATE = 0` preserved for statutory exempt mode. Choosing the default and the configurability is a policy decision; the repo records it only as implementation, agent-co-authored. (Gate E — Malawi tax — will exercise the modes; the decision provenance gap is registered here.) |
| **Evidence pointer** | `docs/audit/health-vertical/questions-for-product-team.md:17-19`; `docs/audit/health-vertical/defects.md:87` (DEF-19 row); `0d31b32b` diff; `qualification/gate-a-reclassification.md` §11.2. |
| **WP mapping** | **Owner: principal.** The principal records the MRA tax-treatment decision in writing before Gate E; if the decision differs from the `exempt` default, a follow-up WP changes the mode/columns. |

---

## Round-3 addendum (2026-12-04, `date -u`) — DEF-09 / DEF-10a / DEF-10c enforcement classification, live PG 17.10

Per the principal's round-3 directive item 1, three release specs were added under `tests/release/` and executed against the embedded PostgreSQL 17.10 fixture (**15/15 PASS, exit 0**; evidence: `qualification/artifacts/A-09-round3-def-specs-live-pg.log`; specs: `healthcare-def09-bill-items.test.ts`, `healthcare-def10a-override.test.ts`, `healthcare-def10c-lab-verify.test.ts`). The enforcement classification recorded from that execution:

| DEF | Enforcement layer | Recorded fact |
| :-- | :-- | :-- |
| **DEF-10a** (allergy/interaction override, P0) | **CLIENT-SIDE ONLY — NOT server-side enforced.** | `assertPrescriptionSafetyConfirmed` (`healthcareService.ts:575`) blocks unacknowledged conflicts and requires a ≥3-char override reason, and `saveVisitPrescription` stamps `[Safety Override Confirmed]` onto `prescriptions.notes` — but a clinician-role claim bypassing the UI writes an allergy-conflicting prescription by raw SQL with **SQLSTATE 00000** and no audit trail (test 6). No allergy/override/acknowledged column and no safety trigger exists on `prescriptions`/`prescription_items` (tests 7–8, `information_schema` + `pg_trigger`); repo-wide migration grep for `allergy\|safety_override\|override_reason\|safetyConfirmed` → 0 matches. RLS tenant/role boundaries still apply; the *clinical safety rule itself* lives only in the client bundle. **Directly refines HEALTH-002:** the unanswered "minimum role allowed to override" question is currently moot at the database layer because *no* role is restricted — any user RLS permits to write `prescriptions` can bypass the guard entirely. |
| **DEF-10c** (verified-lab overwrite guard, P0) | **SERVICE-SIDE predicate; database permissive.** | `recordLabResult`'s atomic guard (`UPDATE … WHERE id=$1 AND verified_at IS NULL`) matches 1 row pre-verification and **0 rows** after a concurrent verifier stamps `verified_at` — the exact mechanism that makes the service throw (T1). Control (T2): an UPDATE *without* the predicate overwrites a verified row, i.e. the DB holds no immutability lock; `verified_at` exists on `lab_order_items` and `lab_orders` (`20261230000000`) and no verification trigger exists (T3). |
| **DEF-09** (bill `quantity_dispensed` + consultation gating, P1) | **Service-layer pure logic, verified against live-PG read shapes.** | `buildBillItems` omits un-dispensed lines strictly (`quantity_dispensed = 0`), bills dispensed lines at `quantity_dispensed × unit_price` (numeric-as-string from PG coerced correctly), gates the consultation line off at fee 0, defaults to `CONSULTATION_FEE` (15,000) when unspecified, and cancelled orders never reach the bill (4/4 tests using the exact `getPatientVisitBill` read shapes, `healthcareService.ts:1826-1856`). |

**Executable boundary (recorded so the coverage is not over-claimed):** `saveVisitPrescription`, `recordLabResult`, and `getPatientVisitBill` persist/read through supabase-js (PostgREST over HTTP); the release harness deliberately blocks the network (`tests/release/setup.ts` stubs fetch to throw) and shims are prohibited. The specs therefore execute the production guard/builder code unmodified and prove the database-side facts against the real engine; end-to-end service persistence belongs to the Gate D4 browser suite. The three specs match the `healthcare-*.test.ts` exclusion in `tests/release/run.mjs:17` (default R13 suite) and are picked up by the `healthcare-nightly` CI job glob; they are **not** added to the per-PR fast subset list (`ci.yml:120-123`) — a CI wiring decision left to the release owner.

## Round-3 item 3 — HEALTH-001/002/003 plain-language implementation summary (describe-only; frozen pending principal decision)

Per the principal's round-3 directive item 3: one plain-language paragraph per finding on **what was implemented** and **whether it is on `main` or behind a flag**. Describe-only — **no code or policy changes** until the principal decides the open questions. Ancestry verified 2026-12-04: `e6645e1`, `dfc4b5a`, `0d31b32` are all ancestors of `origin/main` (`7f7d758`); a feature-flag grep across each fix's touch surface returns empty → **all three are on main, not behind a flag**.

**HEALTH-001 — DEF-03 site-scoping (WP-15, `e6645e1`, migration `20270124000000`).** What was implemented: healthcare operational data is now scoped per branch (site). The fix added branch-isolation row-level security across 21 healthcare operational tables, so a user assigned to one branch can no longer read another branch's patient visits, prescriptions, or appointments — and it removed the earlier interim WP-18 guard (`b7c40c9`) that had blocked a second healthcare branch outright. In plain terms: a multi-site clinic previously either leaked clinical data across sites or could not operate a second site; now multi-site works and each site's clinical data is sealed from users not assigned to it. On main: **yes** — on `origin/main` (`7f7d758`), **not behind a feature flag**; it is live code for every healthcare user. Still open (policy, not code): the audit's product questions — disposition of the production `Demo company Ltd` / `Demo Health` branches, and whether `billing_clerk` should auto-bind to a default branch or be chosen explicitly at invite — have no recorded principal answer. Row stays OPEN / decision-pending; frozen.

**HEALTH-002 — DEF-10a override rules (WP-07, `dfc4b5a`).** What was implemented: when a prescription conflicts with a patient's recorded allergies or trips a drug–drug interaction alert, the system blocks finalisation until the prescriber explicitly confirms and types a clinical reason of at least three characters; the override is then stamped permanently into `prescriptions.notes` as `[Safety Override Confirmed]` (guard `assertPrescriptionSafetyConfirmed`, `healthcareService.ts:575`). The critical caveat — proven by the round-3 live-PostgreSQL run — is that this guard is **client-side only**: a clinician who bypasses the UI and writes through raw SQL/PostgREST can still save an allergy-conflicting prescription (SQLSTATE 00000, no audit trail), because no allergy/override column or safety trigger exists on `prescriptions`/`prescription_items`. On main: **yes** — on `origin/main`, **not behind a flag**; always active in the shipped client bundle. Still open: the audit asked "what is the **minimum role** allowed to override?" and no answer was recorded — and per the round-3 evidence that question is currently moot at the database layer, because no role is restricted; anyone RLS allows to write `prescriptions` can bypass the guard entirely. Row stays OPEN / decision-pending; frozen.

**HEALTH-003 — DEF-19 tax policy (WP-19a, `0d31b32`, migration `20270126000000`, `src/lib/healthcare/tax.ts`).** What was implemented: healthcare billing now has a configurable tax policy instead of a hardcoded 0%. The migration added `healthcare_tax_mode` (default `'exempt'`) and `healthcare_taxable_categories` columns on `public.businesses`; `tax.ts` resolves rates accordingly — in the default exempt mode `MEDICAL_TAX_RATE = 0` is preserved (the Malawi MRA statutory exemption for medical services), while a clinic that needs it can switch to resolving rates through `tax_configurations` + `products.sales_tax_code` (e.g. taxable OTC pharmacy/device lines). On main: **yes** — on `origin/main`, **not behind a feature flag**; the mode is a per-business **database column** with a conservative `exempt` default, i.e. configuration data, not a deployment toggle. Still open: the policy decision itself — whether all licensed-clinic charges are MRA-exempt, or only clinical services are exempt while pharmacy OTC lines are taxed — was never answered by the principal; the repo records the `exempt` default only as an implementation choice. Row stays OPEN / decision-pending; frozen. Gate E (Malawi tax) will exercise both modes.

## Round-4 item 5 — Live-on-production record: HEALTH-001/002/003 + RFI drop (recorded 2026-12-04T14:18Z; NOT backdated)

Per the round-4 directive item 5: the four changes below are recorded as **live on production, with no recorded human authorisation, decision pending**. This record is created at the timestamp above; the underlying events occurred 2026-12-03/04 and nothing here is backdated.

| Change | Live-on-production evidence (verified 2026-12-04) | Authorisation status |
| :-- | :-- | :-- |
| **HEALTH-001** — DEF-03 site-scoping (WP-15, `e6645e1`, migration `20270124000000`) | Applied to prod 2026-12-04T04:42:55Z (`workflow_dispatch` run 47268587654, sha `0b65c6e`); live frontend serves commit `7f7d758` | **No recorded human authorisation** (below) |
| **HEALTH-002** — DEF-10a client-side-only override guard (WP-07, `dfc4b5a`) | Same run/sha; code live in the served bundle | **No recorded human authorisation** |
| **HEALTH-003** — DEF-19 tax policy, `exempt` default (WP-19a, `0d31b32`, migration `20270126000000`) | Same run/sha | **No recorded human authorisation** |
| **RFI drop** — legacy 9-arg `create_construction_rfi` removed (WP-18, migration `20270123000000`, PR #385) | Same run/sha; prod now has exactly 1 overload (13-arg); `TRF-0006-CS6S` received | **No recorded human authorisation** |

Authorisation facts: PR #385 (carrier of all four) merged 2026-12-03T20:51:31Z by `gremu-ship-it`; round-3 established the sole commit trailer of record is `arena-agent` (AI). The production dispatches were also triggered by `gremu-ship-it` (User account). The `Production` GitHub environment has **no required-reviewers rule** (branch-policy only; `can_admins_bypass: true`) — so no independent human approval artifact exists in GitHub for any of the four. **Decision pending (principal): ratify / order rollback / impose conditions.** Detail: `qualification/round-4-production-reconciliation.md` §5 + §3.4 (R4-F5). No Health verdict changes; DEF-12 remains OPEN P0 (NV-08).

---

*Register created 2026-12-04 with exactly three findings (decision-provenance rows). Subsequent Health findings append below with `date -u` timestamps.*
---

# Stage-1 item-3 addendum (2026-12-04T17:05:41Z) — DEF-10a enforced SERVER-SIDE (placeholder rules; pending clinical approval)

**Directive (principal, 2026-12-04):** "Enforce the DEF-10a allergy/interaction override
server-side, with placeholder rules marked 'pending clinical approval'."

**Implemented** — migration `supabase/migrations/20270129000000_healthcare_prescription_safety_guard.sql`
(arena branch; corpus version after Part A `…000000`, Part B `…000100`, ip_address `…000150`,
adoption `…000200`):

| Component | Detail |
| :-- | :-- |
| Audit columns | `prescriptions.safety_confirmed_by` (server-stamped from `auth.uid()`; an explicit mismatching actor is refused), `safety_confirmed_at`, `safety_override_reason` (≥ 3 chars), `safety_warnings` (server-computed snapshot at confirmation) |
| Rule catalogue | `healthcare_allergy_class_groups()` (9 cross-reactivity groups) + `healthcare_drug_interaction_rules()` (7 pairs) + `healthcare_prescription_safety_warnings(patient, meds)` — faithful mirrors of `healthcareService.ts` `ALLERGY_CLASSES` / `findAllergyWarnings` / `findDrugInteractions` (substring matching both directions, normalisation, pair dedup). **PLACEHOLDER — PENDING CLINICAL APPROVAL** (DEF-10a / HEALTH-002). Not clinically validated; replace on clinical sign-off. |
| Trigger 1 | `trg_prescriptions_safety_confirmation` — validates every confirmation stamp: authenticated actor required, justification ≥ 3 chars, **PLACEHOLDER role rule** (active `clinician` \| `medical_director` membership; HEALTH-002's "minimum role" decision remains OPEN), recomputes the warning snapshot server-side |
| Trigger 2 | `trg_prescription_items_safety_gate` — **blocks the round-3 raw-SQL bypass**: a medication line whose resulting set trips a warning may only be written when the header already carries a server-validated confirmation; editing a medication NAME into an unsafe set is always refused (remove + re-insert after a fresh confirmation) |
| Trigger 3 | `trg_prescriptions_safety_dispense` — moving to `dispensed`/`partially_dispensed` with unresolved warnings requires a confirmation whose snapshot still matches the current set (stale → P0001, re-confirm); `cancelled` is never blocked |
| Trusted bypass | `service_role` claim or a direct superuser session with no JWT claims (migrations, backup/restore drills) — documented; consistent with service_role sitting above RLS |

**Evidence (live PG 17.10, repo-corpus fixture):** `tests/release/healthcare-def10a-override.test.ts`
— 11 tests green. The five client-guard tests are unchanged; the round-3 server-side records were
**inverted in the same change** per the standing rule the old header recorded ("tests 5–7 go RED and
the defect register must be updated in the same change"): unconfirmed allergy-conflicting raw INSERT →
`P0001 DEF-10a guard` + zero rows persisted; the confirmed path stamps actor/clock/reason/snapshot;
a stale confirmation is refused at dispensing and passes after the re-stamp; <3-char justification →
P0001; a pharmacist (RLS-entitled via `pharmacy_write`) is refused by the placeholder role rule; safe
sets are never blocked (paracetamol for the penicillin-allergic patient dispenses clean); warfarin +
ibuprofen is blocked unconfirmed. Blast radius green: `healthcare-dispense-stock`,
`healthcare-backup-restore-drill`, `healthcare-rbac-rls`, `healthcare-def09-bill-items`,
`healthcare-pwa-phi-cache` (32 tests / 6 files); units `healthcareService`,
`healthcareTypedSchemaContract`, `dataBackupService` (50 tests); `tsc -b` clean.

**Service:** `saveVisitPrescription` now sends the justification on the header (insert AND update),
clears the whole confirmation state on a clean re-save, and re-stamps once after the final
medication set so the dispense-time snapshot covers the saved lines; typed via
`PatchedTables.prescriptions` (`src/dal/types/database.ts`). The client guard and the
`[Safety Override Confirmed]` notes stamp are unchanged (UI behaviour identical).

**Status:** DEF-10a moves **CLIENT-SIDE ONLY → SERVER-SIDE ENFORCED** (the round-3 addendum row is
superseded by this one). Still open: (1) **clinical approval of the placeholder rule catalogue**;
(2) **HEALTH-002 minimum-role decision** (placeholder = clinician | medical_director);
(3) **rollout impact for the principal:** once this migration reaches production, PRE-EXISTING
conflicting prescriptions become non-dispensable until confirmed (enforcement by design — the
dispense gate refuses them with a re-confirm instruction); restoring pre-guard backups containing
conflicting lines succeeds only through the trusted service_role path (which the restore drills use).

**PRODUCTION-LIVE RECORD (2026-12-04, RESUME Session 2 point 3; read-only verification, not backdated).**
Migration `20270129000000` is **APPLIED AND LIVE ON PRODUCTION**: `supabase_migrations.schema_migrations`
contains it (read-only query 2026-12-04); all three guard triggers
(`trg_prescriptions_safety_confirmation`, `trg_prescription_items_safety_gate`,
`trg_prescriptions_safety_dispense`) and the single SECURITY DEFINER function
`trg_prescriptions_safety_confirmation_fn` are present (the prod SD-function count moved
388→389, fully explained by this migration — see the round-4 census comparison). The rule
catalogue and the role rule remain **PLACEHOLDER / UNAPPROVED**: the migration source is
self-marked "PENDING CLINICAL APPROVAL" and HEALTH-002's minimum-role decision is still
OPEN — the placeholder rules are therefore **live on production without clinical approval
and without a recorded minimum-role decision**. Prod dispensing denominator at record time:
1 prescription / 2 items, **0 with active warnings, 0 confirmed → 0 prescriptions currently
non-dispensable under the guard** (the rollout impact in Status item (3) is latent, not
manifest). HEALTH-002 stays OPEN / decision-pending.

---

## HEALTH-004 — Healthcare billing "Invoice customer / payer" picker can never list patients (Demo Health prod finding, 2026-12-04; DIAGNOSIS ONLY — no fix applied)

**Finding (manual test, production `hsuhuvuxfuufrlejsatw`, Demo Health `9fcd8091-5e25-4fed-bad6-609d47ebfdde`):** the contact picker on the healthcare customer-invoice form (label "Invoice customer / payer", or "Insurer / payer contact" in insurance mode) lists no patients — in fact it lists nothing at all.

**1. Component + query.** `src/pages/healthcare/BillingPage.tsx` `contactsQuery` (lines 126–128) → `repos.contact.findByBusiness(businessId, 'customer')` → `src/dal/repositories/ContactRepository.ts:21-33`: `select * from contacts where business_id = $1 and is_active = true and deleted_at is null and contact_type = 'customer' order by name`. The same single list feeds the copay picker (line 934). The picker knows only `contacts`; `patients` and `insurance_providers` are never queried by it.

**2. Patients ↔ contacts relationship: none exists.** `contacts` (base schema `20250101000000`, 27 columns) has no `patient_id`; `patients` has no `contact_id` (only `emergency_contact_name/phone`). Verified in prod `information_schema` and in a migration-built local DB. `savePatient`/`updatePatient` (`healthcareService.ts:908/929`) touch only `patients`. The only contact-creation paths anywhere in the codebase: manual `/contacts` UI (`ContactModal` → `ContactRepository.create`) and CSV import (`dataImportService`, `nativeCsvImportService`). No contact is created at registration, at first billing, or by any RPC. The i18n hint (`en.json` `healthcare.billing.invoiceCustomerHint`: "The patient's customer record, insurer, or corporate account") promises a bridge that was never implemented. `invoices.contact_id` is `NOT NULL` (base schema :1470), so the picker is a hard gate for every invoice the billing form creates.

**3. Production read-only counts (Demo Health).** Patients **7** (PAT-2026-0001…0007; 2 insurance, 5 cash; all active; all `branch_id` NULL). Contacts **0** (any type, any state). Patients with a linked contact: **0** — and structurally impossible (no linking field). Branches **0**. Context: `insurance_providers` **2**, invoices **0**, appointments **0**. Members: owner `demo@ledgr.test` + 3 active admins (one `clinical_role=medical_director`) + 1 inactive admin; **no billing-clerk member exists** in this org.

**4. Owner + billing-clerk read access — not the blocker.** Contacts SELECT policy = `contacts_member_read` → `is_business_member(business_id)` (active `business_users` row; role-agnostic; `security definer`, `20260728000008`). The branch-isolation migration `20270124000000` (APPLIED to prod — in `schema_migrations`) scopes `patients/patient_visits/patient_admissions/inpatient_care_logs` and clinical tables; it adds no `branch_id` to `contacts` and leaves its policies untouched, so the zero-branch shape is irrelevant to this picker. Owner passes. A billing clerk (base `accountant` + `clinical_role=billing_clerk`, per `CLINICAL_ROLE_CONFIG`) passes `contacts_member_read` like any member, has `/healthcare/billing` in `allowedStations`, and is inside the `patients_read` clinical-role set — RLS would not stop it. (No billing-clerk user exists in prod Demo Health to test against directly.)

**5. Changes since `90dd633` (merge of PR #384, 2026-12-03T06:43:29Z; ancestor of main, merge-base = itself; 75 commits to main since).** `ContactRepository.ts`: **zero** commits (last change `987a340`, 2026-10-21, ancestor of `90dd633`). `BillingPage.tsx`: 5 commits (`9131c31` wp-02 UUID, `9fce895` wp-10 insurer-invoice finalization, `0d31b32` WP-19a realtime/tax, `63547cc`+`260c7b8` CI) — **none touch the `contactsQuery`/`findByBusiness` block** (0 diff hits). Of the 18 migrations added in the range (+5,460/−0, all new files), **none** touch contacts policies, `is_business_member`, or `can_write_contacts_data`. The picker itself was introduced by `ff836b5` (2026-11-27), before `90dd633`. → The picker path is byte-identical since `90dd633`; **not a regression**.

**6. Local-harness reproduction (embedded PG 17.10, full migration build, Demo-Health shape: healthcare business, owner + `billing_clerk`, 7 patients, 0 branches, 0 contacts).** 8/8 checks: owner picker query **0 rows**; billing-clerk picker query **0 rows**; both roles read all **7** patients (RLS fine); after inserting ONE customer contact, **both** roles see it (policy fine); customer/active/not-deleted filters behave; zero branches, no branch predicate in the query. Scratch harness deleted after the run — no product code, policy, or migration touched.

**7. Classification: LINKAGE GAP** (missing feature present since the picker's introduction in `ff836b5`; not a regression; not by design — the hint text promises patients). Severity **P2**: on any org with 0 contacts the healthcare billing form cannot invoice anyone (hard `contact_id` gate); workaround exists (manually create a customer contact named after the patient in `/contacts`). Register row: **HEALTH-004 | P2 | CLOSED (by design, Option C copy fix, 2026-12-04) — see decision addendum below.**

**Product decision needed — options and who would see patient names under each:**
- **A. Auto-provision a contact per patient at registration** (+ `contacts.patient_id` link). Patient names become contacts → visible to **every active business member** (owner, admins, accountants, cashiers, supervisors…) in `/contacts`, invoice pickers, reports, and AI context — i.e. to roles that healthcare RLS currently keeps away from the `patients` table. Widest exposure; simplest.
- **B. UI-level merge on the billing page only** (union contacts + patients; invoices gain a patient linkage so the AR record resolves). Patient names visible **only to users who can reach the healthcare billing station**; `/contacts` and all other modules stay patient-free. Narrowest exposure; most schema work (`invoices.contact_id` is NOT NULL FK to contacts; needs a patient-side discriminator or nullable pairing).
- **C. Treat as by-design + fix the copy.** Re-word the hint to "insurer or corporate account — create a customer contact for each patient under Contacts first"; optionally surface the 2 existing `insurance_providers` rows in the insurer picker. **No new name exposure to anyone**; billing keeps its manual-contact step.

**Recommendation for the principal:** C short-term (copy fix, zero privacy surface), A or B as the real product decision — the choice is exactly "who may see patient names outside the clinical circle."

**Decision addendum (2026-12-04, principal): Option C adopted.** Patients staying out of the picker is
**by design**; the misleading promise is removed in copy. Applied: (1) `healthcare.billing.invoiceCustomerHint`
re-worded — "An insurer or corporate account. Patients are not listed here — create a customer contact for
each patient under Contacts first."; (2) `healthcare.insurance.billing.contactHint` extended — "…Create the
insurer's customer contact under Contacts first."; (3) `createInvoiceForVisit` docstring in
`healthcareService.ts` corrected to match (it previously repeated the "patient's customer record" promise).
Other locales (fr/ny/pt/sw) do not carry these keys — en-only change, `translationCoverage` 2/2 green,
`tsc -b` clean. **Deferred, not implemented:** the optional surfacing of `insurance_providers` in the
insurer picker — `invoices.contact_id` is a NOT NULL FK to `contacts`, so listing insurers would require
provisioning contact rows at selection time (Option-B territory); left for a separate product decision.
Options A (auto-provision a contact per patient) and B (billing-page merge with patient linkage) remain
open future decisions; nothing in C prevents either later. Register row updated to CLOSED (by design).

**Enhancement addendum (2026-12-04, principal: "choose the best recommendation" → Tier 1 + Tier 3):**
the Option-C copy fix is complemented by bounded improvements; A/B remain deferred product decisions
and this row stays CLOSED (by design). Implemented on this branch:

- **Tier-1 UI (BillingPage):** when the payer picker's contact list is empty and the user can write,
  an amber CTA row offers **Create customer contact**, opening the shared `ContactModal` inline with a
  prefill — `First Last (MRN)` for the selected visit's patient (the disambiguation convention), or the
  provider/bill insurer name in insurance mode. On create the contact is selected immediately and
  `['contacts']` is invalidated. New en keys `healthcare.billing.noCustomerContacts` /
  `createCustomerContact` (en-only; other locales lack the block).
- **Tier-1 insurer surfacing (migration `20270130000000_insurance_provider_contact_link.sql`,
  structural only):** `insurance_providers.contact_id → contacts(id) ON DELETE SET NULL` + partial
  unique index `uq_insurance_providers_contact_id`. `insuranceService.createInsuranceProvider`
  provisions a `customer` contact and links it; `updateInsuranceProvider` syncs the linked contact's
  name/active flag (so `setInsuranceProviderActive` deactivates the AR contact too); unlinked legacy
  providers are left alone. Typed via the `PatchedTables.insurance_providers` overlay and
  `InsuranceProvider.contact_id`.
- **Tier-3 demo backfill:** `scripts/demo/seed_healthcare_payer_contacts.sql` (idempotent; no deletes;
  the only UPDATE is the guarded `contact_id IS NULL` link) creates one `First Last (MRN)` customer
  contact per patient and links one contact per unlinked provider, reusing same-named contacts.
  `run-seed.mjs` gained `--sql=<file>` (plain filenames only, `scripts/demo/`-scoped) and accepts a
  HEALTHCARE business for custom seeds; README documents usage. **Prod application is the principal's:**
  migration `20270130000000` (after `20270129000000`), then
  `DATABASE_URL=... node scripts/demo/run-seed.mjs 9fcd8091-5e25-4fed-bad6-609d47ebfdde --sql=seed_healthcare_payer_contacts.sql --allow-remote`
    (expected first run: "7 patient contact(s) created, 2 provider(s) linked"; re-run: all zeros).
    **PRINCIPAL DIRECTIVE (2026-12-04, RESUME Session 2 item 5): do NOT run the demo payer seed
    on production.** The structural migration `20270130000000` is applied; the Tier-3
    `run-seed.mjs --sql=seed_healthcare_payer_contacts.sql` step stays **NOT RUN by directive** —
    the command above is recorded for completeness only and must not be executed against
    production without a new written directive.
- **Verification:** embedded-PG 17.10 harness 10/10 (column/FK/index shape; seed creates, is
  idempotent, incremental, unique index refuses double-link, same-name reuse — scratch deleted);
  `insuranceService` unit 23/23 (4 new: provisioning+link, rename sync, deactivate sync, unlinked
  no-op); full unit suite **394 files / 2772 tests green** — this also **fixed a pre-existing RED**:
  `manufacturingFoundationMigration.test.ts` head-allowlist had not been re-registered since
  `20270127000000` (guard `20270129000000` + staged `20270128000150/000200` were missing; all four
  plus `20270130000000` now registered); release specs `database.test.ts` +
  `healthcare-insurance-claims.test.ts` 44 passed / 13 skipped; `tsc -b` clean; translationCoverage 2/2.

---

## Session 1 data-minimisation decision (2026-12-04 UTC)

| Register reference | Settled decision | Status and planned closing session |
| :-- | :-- | :-- |
| **HEALTH-004 / patient-contact naming** | A patient-contact name must **not** contain a medical-record number. This supersedes the earlier disambiguation convention recorded above for future work. The contact-linkage behaviour, structural migration, and any demo-seed action are not changed by this record; no seed is authorised for production. | **OPEN** — Session **8** healthcare/audit batch must update the prefill/seed contract and add privacy regression evidence before closure. |
| **WP-20 / legacy inpatient RPC fallback** | The post-promotion cleanup is moved to **Session 8**, in a PR containing only this fix. It remains conditional on the documented promotion/hypercare prerequisites; no fallback removal is performed in Session 2. | **OPEN** — Session **8**, one PR for WP-20 only. |
