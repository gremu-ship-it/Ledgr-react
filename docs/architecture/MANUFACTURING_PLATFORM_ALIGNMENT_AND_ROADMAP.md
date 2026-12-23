# Manufacturing Platform — Specification Alignment and Delivery Plan

**Source brief:** user-provided Manufacturing Platform master specification (2026-12-23)  
**Repository baseline:** `phase-5-manufacturing-construction-redesign`  
**Decision:** Extend Ledgr's existing manufacturing vertical; do not create a parallel mock ERP or replace shared platform architecture.

## 1. Product decisions and adaptations

| Master brief request | Ledgr-aligned decision |
|---|---|
| "ForgeOS Business Cloud" shell label | Keep Ledgr branding and the shared Ledgr shell. Label the active workspace as Manufacturing using the existing navigation vocabulary. |
| Deep-slate manufacturing sidebar and separate industrial theme | Keep the approved Ledgr blue-grey design system: solid soft blue-grey sidebar, light workspace, restrained institutional blue, charcoal text and subtle borders. A manufacturing-only palette must not fragment the suite. |
| Three seeded tenants (automotive, job shop, process manufacturer) | Build deterministic, isolated demo fixtures in demo mode. Never insert fictitious businesses, users, balances, inventory or production records into a customer's live tenant. |
| Separate company switcher and role switcher | Reuse Ledgr's business membership/switching, auth, role and capability architecture. Extend it only where a verified manufacturing requirement is not represented. Do not create a second identity or tenant context. |
| External accounting connector is the ledger system of record | Ledgr already owns the accounting ledger. Manufacturing must use Ledgr's posted journals, inventory valuation and financial repositories as the internal source of truth. External ERP adapters are a future integration boundary, not a replacement for Ledgr's ledger. |
| Dashboard posts approved journals | Preserve the existing manufacturing costing/inventory command paths and ledger posting controls. Never write journals directly from dashboard components or maintain shadow balances. |
| Live machine telemetry every 2–3 seconds | Do not simulate real telemetry in production. Until a real connector exists, show only recorded production/work-order facts and clearly label demo-mode simulated data. |
| Prompt Studio displaying the entire prompt | Keep this as an engineering/product brief in the repository, not an end-user manufacturing feature. |
| Build every listed feature at once | Deliver in gated phases, each with schema/RLS, permission, repository, UI and regression evidence. |

## 2. Existing foundations verified in the repository

- Multi-business membership and active-business context already exist in `useAppStore`; business switching has query/cache identity-transition handling.
- Manufacturing is an Enterprise capability, is gated by the business operating model, and has a manufacturing capability-grant boundary.
- Existing manufacturing workflows include work centres, BOMs, routings, work orders, production runs, MRP, product costing, material consumption/returns and inventory movements.
- The manufacturing dashboard reads business-scoped reporting RPCs for output, scrap, yield, WIP ageing, material consumption and cost variance.
- The dashboard now reads the posted Ledgr Profit & Loss statement for financial context. It explicitly describes that result as business-wide because the ledger does not currently allocate revenue and overhead to a manufacturing segment.
- Manufacturing WIP and material consumption dashboard values use current product purchase prices as estimates. They are not a substitute for posted production costs or accounting inventory valuation.
- Existing manufacturing RPCs perform server-side membership/capability checks. Existing tenant and accounting security controls must remain authoritative.

## 3. Material gaps against the target

| Area | Current position | Required direction |
|---|---|---|
| Plant → line → work centre → machine | Work centres exist; the full plant/line/machine hierarchy is not evidenced in the current manufacturing schema. | Design explicit company-owned plant and line entities; work centres and machines must have validated parent relationships and tenant-safe foreign keys. |
| Production modes | Current manufacturing workflows are primarily discrete work orders, BOMs and routings. | Add an explicit production-mode profile only with distinct batch/process workflows and data models—not merely renamed cards. |
| Role granularity | Ledgr membership roles and manufacturing capability grants exist; the eight manufacturing personas and scoped line/plant grants are not fully represented. | Define a permission matrix and server-side grants before exposing role-specific screens/actions. |
| Quality | The inspected manufacturing workspace does not yet establish SPC, inspection lots, CAPA or batch release workflows. | Build quality as a first-class manufacturing domain with traceable records, server-side permissions and immutable quality events. |
| Maintenance and assets | The inspected manufacturing workspace does not establish machine telemetry, maintenance work orders or preventive schedules. | Build asset hierarchy and maintenance workflows before claiming machine health/OEE. |
| Inventory | Ledgr warehouse/inventory and manufacturing material movements already exist. | Extend current inventory flows for manufacturing reservations, lot/serial/expiry traceability and reorder signals; preserve stock and journal atomicity. |
| Cost and finance | Manufacturing costing and a business-wide posted P&L view exist. Segment-level profitability and cost-centre budgets are not established by the inspected dashboard. | Add cost-centre/plant/line attribution only when accounting dimensions and posting rules are available and reconciled. |
| Configuration | Business operating model, capabilities, plan gates and shared settings exist. The complete per-company manufacturing configuration record is not evidenced. | Add validated, versioned manufacturing settings and make targets/thresholds/configuration the source for UI flags and labels. |
| Onboarding | Existing business onboarding exists; a manufacturing-specific setup checklist is not evidenced. | Add guided setup for manufacturing profile, stores, work centres, BOMs, costing and permissions. |
| Operational signals | Dashboard is based on recorded work orders and reporting RPCs; real-time machine event/alert feeds are not evidenced. | Add event provenance, acknowledgement and escalation only with a durable event model and authorization checks. |
| Multi-mode demo | Existing demo mode exists, but three manufacturing archetypes are not verified. | Add deterministic company fixtures to demo mode, with materially different workflows and no live database writes. |

## 4. Dashboard accuracy corrections to preserve

1. Keep business-wide P&L visually distinct from manufacturing production KPIs. Do not label business net profit as manufacturing net profit.
2. Keep estimated WIP/material values explicitly marked as estimates until actual production-cost accounting is implemented and reconciled.
3. Display the reporting period and data freshness where available. Do not imply live telemetry or a connected external ERP when no such integration exists.
4. Replace hardcoded review thresholds (currently aged WIP over 14 days, yield below 85%, and positive cost variance) with validated company-level settings in a later configuration phase.
5. Do not add generic business-wide revenue, gross-profit, operating-expense or net-profit KPI cards to the manufacturing dashboard. Keep the manufacturing workspace focused on production economics (material consumption, WIP exposure, planned-versus-actual material cost and product/work-order cost per unit). Provide a restrained link to the company Profit & Loss report; do not imply business-wide results are manufacturing-segment results.
6. The manufacturing dashboard should use the shared Ledgr light blue-grey workspace styling. Do not reproduce the separate dark-card financial dashboard shown in the source brief.
7. Use a consistent empty, unavailable, loading and error state. A failed manufacturing-cost query must never be presented as zero cost.
8. Do not add finance cards to operator experiences until both the UI and underlying query/RLS permission checks establish finance access.
9. Preserve the current business-scoped reporting RPCs and inventory/journal atomicity. No direct ledger writes from dashboard code.

## 5. Delivery sequence and gates

### Phase A — Foundation and product contract
- Freeze domain boundaries and entity ownership.
- Map the existing business, capability, role, inventory and manufacturing schemas.
- Define plant/line/work-centre/machine relationships and tenant-safe constraints.
- Define manufacturing permission matrix and API/repository contracts.
- Define KPI dictionary: formula, source, date semantics, unit, aggregation, freshness and permission.
- Acceptance: architecture review and migration/RLS test plan approved before schema changes.

### Phase B — Manufacturing configuration and hierarchy
- Add tenant-scoped manufacturing profile, production mode, plants and lines.
- Link work centres and machines to the hierarchy with tenant-safe foreign keys.
- Add configurable targets, thresholds, defect reasons and downtime reasons.
- Add guided onboarding and configuration validation.
- Acceptance: cross-tenant isolation tests, role-scope tests, business-switch cache tests, migration replay and rollback/forward strategy.

### Phase C — Production execution and shop-floor experience
- Improve operator/shift lead/supervisor workflows on existing work orders and production runs.
- Add line-scoped queues, shift handover, production reporting and traceable downtime reasons.
- Provide large touch targets and readable wall-display mode while preserving the shared design system.
- Acceptance: permission matrix enforced by server commands; production/inventory quantities reconcile.

### Phase D — Quality and traceability
- Add inspections, defect classifications, non-conformance, quarantine, CAPA and lot/batch traceability.
- Add SPC only for profiles that support meaningful sample/control-limit data.
- Acceptance: immutable quality event history, authorization, traceability and deterministic statistical tests.

### Phase E — Maintenance and asset operations
- Add asset/machine register, maintenance plans, service work orders and downtime linkage.
- Add telemetry connector contracts only when a real data source is available.
- Acceptance: maintenance state transitions, asset-to-line ownership and audit history are tested.

### Phase F — Cost control and accounting integration
- Extend Ledgr's existing accounting model with validated production cost attribution and cost-centre budgets.
- Distinguish estimated, accrued and posted costs. Use approved, atomic posting commands and period-lock checks.
- Add reconciliations and posting history; do not duplicate ledger balances.
- Acceptance: GL/WIP/inventory reconciliation, period close, idempotency, approval authorization and immutable audit evidence.

### Phase G — Executive reporting and demo archetypes
- Add deterministic automotive, job-shop and batch/process demo fixtures in demo mode.
- Add company/plant/line roll-ups and profile-specific dashboards.
- Add exports that enforce the same tenant and role scope as on-screen data.
- Acceptance: all demo profiles differ structurally and all totals reconcile to their underlying fixtures.

## 6. Non-negotiable engineering safeguards

- Tenant isolation must be enforced in PostgreSQL RLS, RPCs and repository query predicates; UI filtering alone is insufficient.
- All reads and writes must be scoped to the active business and validated against membership/capability on the server.
- A role switcher in a demo must not grant permissions in a real session.
- Dashboard queries remain read-only. Operational commands go through repositories/RPCs with authorization, atomic inventory/journal effects and audit logging.
- Never mutate or roll back existing production migrations as a shortcut. Use additive forward migrations with replay tests and deployed-schema reconciliation.
- No new live seed data, fake sensor activity, synthetic financial balances or placeholder ERP connections in production.
- Do not merge or deploy this redesign until local review and explicit owner approval.

## 7. Immediate implementation status

- The existing manufacturing dashboard was expanded to include production position, WIP/material estimates, exceptions for review, throughput/yield reporting and posted business-wide financial context.
- The dashboard regression tests now verify that generic company-wide P&L cards are absent and that the full Profit & Loss report remains accessible.
- CI must be re-run on the updated branch before the work can be described as green.
- This document is a scoped product/architecture alignment; it does not claim the missing phases above have been implemented.
