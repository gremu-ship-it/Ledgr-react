# Batch-fix backlog — recorded 2026-12-04 (RESUME Session 2, point 4)

**Scheduling record (principal directive):** these items were queued for the **batch-fix session after items 5–7** of the principal's roadmap. This file preserves that queue and now records completed Session-2 repository remediations for §§2 and 4; remaining queued work stays explicitly unimplemented unless its section says otherwise. Items are recorded in the principal's words with repo pointers resolved at record time; any later batch session re-verifies each pointer before acting.

**Revised placement:** Backlog §5 is **Session 8** and gets its own PR. Backlog §3 is **Session R** only after the principal records the restore drill; it prepares migration renumbering only, and the principal applies any migration. Session R is not started by this record.

## Public object grant review — open

| Finding | Status / next action |
| --- | --- |
| Hosted public-object defaults can leave privileges beyond a migration's explicit grants; `v_active_invoice_payments` has authenticated and service-role write privileges despite the migration's SELECT grant. | Open. Revoke all view grants from PUBLIC, anon, authenticated and service_role, then grant SELECT to authenticated and service_role in the planned shared-plumbing migration; test write refusal. Complete the read-only production inventory and compare the intent and effective anon/authenticated grants of every public table, view and function created by migrations from `20270114000000` onward. The inventory is not yet complete, so this row is not an exhaustive list of differences. Catalog inspection also found anon-executable SECURITY DEFINER helpers accepting caller-supplied identifiers and returning user or partner information without binding the identifier to the caller; assess and remediate their public exposure. With hosted-style defaults, the local release gate also reports `CORE.BRANCH.INVENTORY-LOCATION-SCOPE`, `R08.SHIFT.CLOSE-IMMUTABLE`, `TAXCONFIG.POLICY.PREDICATES`, and `TAXCONFIG.SCHEMA.INVARIANTS` as failing; investigate whether their assumptions or deployed grants differ before changing any controls. |

## Anonymous and identifier-taking function access — open

| Finding | Severity | Next action |
| --- | --- | --- |
| Anonymous EXECUTE is available on public functions beyond a verified pre-auth allowlist, including SECURITY DEFINER functions. | P1 | Complete the code/deployment dependency survey, then prepare—not apply—a catalog-driven deny-by-default migration with exact authenticated access preservation, owner-aware default privileges, reversible ACL snapshot, and full flow tests. See `qualification/anonymous-function-access-review.md`. |
| Six identifier-taking helpers permit authenticated callers to supply another subject's identifiers and reveal profile or partner information. | P1 | Inventory internal policy/command dependencies; move unbound primitives to private helpers and expose actor-bound, scope-checked wrappers, with cross-organisation denial and legitimate-flow tests. The anonymous grant fix alone does not solve authenticated exposure. |

## Direct-write boundaries — open, separate future fixes

| Area | Severity | Finding / next action |
| --- | --- | --- |
| Tax configuration | High | Hosted INSERT/UPDATE policies accept broad general-writer roles. Approved target is owner, admin, accountant, tax compliance officer and all Tax-related roles. The Tax screen and payroll pension-account setup write directly, so assess payroll compatibility in the separate tax PR. Historical audit attribution is limited to recorded events and current role membership. |
| Inventory balances | High | Hosted table privileges and RLS allow general writers to change balances in accessible locations without a movement. Intended boundary is commands and triggers only. The application reads balances and records movements, but the inherited generic repository exposes write methods. Preserve working movement/trigger paths in a separate fix; historic balance changes lack a complete audit trail. |
| Invoice and expense payments | High | Hosted INSERT/UPDATE policies allow qualifying clients to write payment rows directly; period and document-status guards do not enforce payment-command origin or matching journals. Intended boundary is commands only. Payment creation uses commands, while journal reversal has a direct-delete path; preserve supported workflows and assess that path in a separate fix. |

## 1. Remove the MRN from the contact prefill (Health)

Patient-contact prefill/creation carries the MRN (medical record number) into the contact name/context. Related context: HEALTH-004 records the Tier-3 demo seed's earlier MRN-bearing contact-name convention (`scripts/demo/seed_healthcare_payer_contacts.sql`); the seed remains under the do-not-run-on-production directive. **Session-1 settled decision:** a patient-contact name must not contain a medical-record number. Locate the prefill source (patient → contact mapping in the healthcare billing/contact flows) and remove the MRN from it; ensure the demo-seed contract follows the same rule. PHI-minimisation motive (patient identifiers should not leak into generic contact records). This is queued implementation only; no seed run or production update is authorised here.

## 2. CORE-003 — hide the cost-centre assign action on posted entries + "reverse and repost" + re-pin R04

**COMPLETE — Session 2 repository remediation; no cloud mutation.** Per `qualification/findings-core.md` CORE-003, the cost-centre assignment action is now **hidden on posted journal entries** in the UI, with a **"reverse and repost"** guidance message instead, and the **R04 spec is re-pinned** to draft assignment plus the production-parity posted `P0001` refusal. Evidence: `R04.FINANCIAL.ASSIGN-COST-CENTRE-COMMAND` passes on real PostgreSQL in both default and live-UUID profiles (**19/19 R04 outcomes each**), and the focused modal test is **4/4**. The settled rule remains that posted journals are never edited.

## 3. Renumber the gated prepared migrations so they sort after the current head

**Placement: Session R only, after the principal has recorded the restore drill.** `qualification/prepared-migrations/` holds the gated `20270128000300` (drop-outofband) and `20270128000400` (dedup-audit-triggers). The corpus head is now `20270130000000`, so both gated versions **sort before already-applied migrations** — applying them later would break version ordering. When they are un-gated, renumber both to sort after the then-current head (and update every reference: `qualification/prepared-migrations/`, round-6 §8.1/§8.8 records cross-references, `findings-core.md` R4-F3/dedup pointers, the `manufacturingFoundationMigration` head-allowlist if it pins versions). Do not renumber while they remain gated. Session R prepares and validates only; the principal applies migrations.

## 4. MFG-001 — refuse material over-returns at net consumed quantity (P1 financial integrity)

**COMPLETE — Session 2 repository remediation; no cloud mutation.** The accepted principal disposition, option **(a)**, is implemented by `20270202000000_guard_mfg_material_return_net_consumption.sql`.

For each `(work_order_id, component_product_id)` material-return request, the current function now:

1. Locks the work order and exact component line before calculating the allowable return, so two different concurrent return submissions cannot cumulatively exceed the same net-consumed balance.
2. Calculates the component line's **net consumed** quantity and refuses a request above it with SQLSTATE **`22023`**. It does not silently clamp and post a partial event.
3. Makes **zero writes** on that refusal: the real-PostgreSQL test snapshots `actual_quantity_consumed`, stock, material transaction, journal, and audit-row counts unchanged.
4. Retains the completed-WO refusal and no bypass through cancellation/completion paths.
5. Preserves normal partial-return/cancellation-netting behaviour. No costing-policy change was made: current consumption/return code still reads `products.purchase_price` at each call; a move to preserved original issue cost remains a separately approved contract.

**Acceptance evidence:** `MFG.RETEX.OVERRETURN-CLAMP` and the true two-connection `MFG.RETEX.CONCURRENT-OVERRETURN` race pass alongside the completed-WO refusal and cancellation-netting cases. `manufacturing-exception-correction.test.ts` is **15/15 PASS** in each default and `LEDGR_R13_LIVE_UUID_SHAPE=1` real-PostgreSQL profile. See `qualification/artifacts/R7-manufacturing-exception-correction.json`, `R7-manufacturing-exception-correction-live-uuid.json`, and `qualification/findings-manufacturing.md`.

## 5. Enforce the Construction operating-model capability for project records

**Placement: Session 8; one PR for this fix only.** A confirmed test organisation can hold construction projects without the `CONSTRUCTION` operating model. Add the capability/operating-model guard at the authoritative server-side project command boundary, with an acceptance test covering both refusal without the operating model and success with it. Do not infer customer classification from this backlog row or use customer names, document identifiers, or balances in repository evidence.

## 6. Missing cancellation routes for linked documents

**Recorded only — no route is implemented in this PR.** There is no verified cancellation route for construction valuation/retention invoices, claim-linked invoices, or generic credit notes. Preserve the linked accounting evidence and refuse an unavailable route rather than attempting a generic deletion or status edit. The user-facing wording for each unavailable route must say **“Contact support.”** A future command/design PR must establish the causal links, authority, accounting-period treatment, reversal journal behaviour, and zero-write refusal tests before adding any route.
