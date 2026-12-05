# Construction — Findings Register (qualification)

**Vertical:** Construction
**Created:** 2026-12-04 (RESUME Session 2, points 1+3) — first construction register; opened by the NV-09 journey-end ledger reconciliation the principal requested when accepting item 4 ("Construction GREEN (local scope), subject to point 1").
**Severity rubric (locked):** patient safety > financial integrity > security/privacy > operational/other.
**Register boundary:** NV-09 closure records live in `qualification/waiver-ledger.md` (:54) and `qualification/gate-a-reclassification.md` (§2/§4). This register carries construction findings and classified observations only.

---

## CONSTR-001 — Construction billing chain never posts invoice-side journal entries (GL completeness)

| Field | Value |
| :-- | :-- |
| **ID** | CONSTR-001 |
| **Severity** | **P1 — financial integrity.** Not P0: no unauthorized exposure, no data loss, no recovery/tenant-isolation dimension; a general-ledger completeness gap in one vertical. |
| **Status** | **OPEN — Construction NOT VERIFIED.** Production read-only scope found only test-organisation construction records and no valuation- or retention-release-linked invoices; no real-business exposure was evidenced, so this remains P1 rather than P0. The approved remediation direction is one shared server-side `issue-invoice` command, also covering CORE-006; client orchestration and a generic invoice trigger are not acceptable substitutes. Verdict impact flagged to the principal: Construction GREEN (local scope) was accepted "subject to point 1"; this row is point 1's outcome. Per Part 3 rule 4 a P1 is waivable by the release owner with residual-risk acceptance; the qualification agent does not decide. |
| **Finding** | At NV-09 journey end the measured GL does not match the principal's expected ledger. **Measured** (temporary diagnostic dump inside the LEG4 transaction, reverted after the run; embedded PG 17.10 at HEAD `8e13893`): 1121 bank = **8100** ✓ expected; 1131 trade receivables = **−8100** (expected +400); 1138 retention receivable = **0** (expected 500); 4114 contract revenue = **0** (expected 9000 credit); 1110 = 0. **Root cause:** `generate_invoice_from_valuation` and `release_retention` create invoice + lines but never journal entries — the release invoice stays `status='draft'` with `journal_entry_id=NULL` and a single line (400 @ 1138, tax_code 'none'/0/0); the only server-posted entries in the whole chain are the two payment settlements (`record_invoice_payment`: Dr 1121 / Cr 1131 per receipt, bank_transfer). Invoice-side receivable/revenue posting is a **client-side** step — `journalService.createInvoiceReceivableEntry` (`src/services/journalService.ts:534`), which has explicit Phase-C support for exactly this invoice shape (project-linked `project_code` UUID, no discount: Dr AR `total_amount`; per-line account aggregation → Cr 4114 gross, Dr 1138 on the negative retention line) — but its call sites are exactly three: IncomePage builder creation when `status !== 'draft'` (`IncomePage.tsx:901`), offline `syncEngine.ts:185`, and healthcare finalisation (`healthcareService.ts:2541`). **None is on the construction path.** `create_invoice_with_lines` deliberately separates posting ("Side effects that were already separate client steps (journal, stock, …)", `20261011000003_ic_atomic_invoice_create.sql:30`); the construction UI (`ProjectValuationsPanel` → `GenerateInvoiceCommand`/release → pure RPCs) never posts, and InvoicesPage offers a 'sent' filter but has no posting call site. The `release_retention` source states the intent — "The existing Income posting command credits this account when the release invoice is issued, reclassifying the held amount to trade AR" — but no flow executes it. |
| **Consequence** | Construction revenue (4114) and retention-receivable movement (1138) never reach the general ledger; AR (1131) ends in a net **credit** balance after settlements (−8100 on the synthetic journey). Trial-balance and debtors reporting are incomplete for the entire construction vertical. The principal's expected end-of-journey ledger (1121 = 8100; 1131 = +400; 1138 = 500; 4114 = 9000 credit) is exactly what `createInvoiceReceivableEntry` would post per invoice — those four numbers are the remediation acceptance target. |
| **Evidence** | `tests/release/construction-nv09-journey.test.ts` (11/11 PASS, committed `8e13893`): LEG3's settlement-balance and `amount_due`=0 assertions are true **at the invoice layer** and silent at the GL layer — the probe was correct about what the chain does; the chain does not post. Diagnostic dump (LEG4, reverted): `bal {1110:0, 1121:8100, 1131:−8100, 1138:0, 4114:0}`; inv1 `journal_entry_id` → the payment settlement only; release invoice draft / je NULL. Source: `journalService.ts:534–620` (Phase-C branch), `IncomePage.tsx:898–911`, `20261011000003:30`, `20261031000001` release_retention header build (:1490+). Not previously recorded anywhere in `qualification/` (grep 2026-12-04). |
| **Approved remediation direction** | Implement one shared **server-side `issue-invoice` command** for general invoices, construction valuation/retention-release invoices, and Quick Income. The command must atomically post the receivable/revenue entry and transition draft → sent, be idempotent, and roll back completely on a period-lock refusal. Client-side orchestration and a generic invoice trigger are explicitly rejected. Acceptance includes a journey-end GL assertion alongside the existing NV-09 chain evidence, with the settlement legs unchanged. |

## OBS-NV09-1 — `invoices.ar_account_id` NULL on the valuation-invoice path — **NOT a finding** (observation, no defect)

| Field | Value |
| :-- | :-- |
| **Classification** | **Not a finding.** Recorded 2026-12-04 (RESUME Session 2 point 3) per the principal's classification request; classified against the locked rubric: no financial-integrity impact — no consumer on the construction path reads the column. |
| **Observation** | `generate_invoice_from_valuation` leaves `invoices.ar_account_id` NULL; `release_retention` sets it (header `ar_account_id` = trade debtors) — an inconsistency between the two construction RPCs, but inert: settlement posting resolves AR by code (`_ledgr_account_by_code`, 1131) and the client posting resolves debtors by hard-coded code 1131 (`journalService.getAccountByCode`). Other flows (quick-save/POS/healthcare) do populate the column. Documented inline in the NV-09 probe ("ar-account trap" note); no behaviour depends on it. Would become relevant only if a future posting path read `ar_account_id` off the invoice row — at which point the valuation path would need to set it (tracked here, not as a defect today). |

## OBS-NV09-2 — `_ledgr_project_valuation_payload`'s `to_jsonb` drops `contact_id` — **NOT a finding** (observation, no defect)

| Field | Value |
| :-- | :-- |
| **Classification** | **Not a finding.** Recorded 2026-12-04 (RESUME Session 2 point 3); payload-shape artefact, no data loss and no behaviour impact. |
| **Observation** | The valuation-document RPC returns its invoice as `to_jsonb` of a composite; keys the composite drops (e.g. `contact_id`) are absent from the returned payload — a consumer reading `contact_id` off the RPC result would see `undefined`. The persisted `invoices` row carries `contact_id` correctly (NV-09 LEG2 asserts business/contact/deleted_at from the row itself, not the payload). Probe-side lesson recorded in the NV-09 file comments; no product change requested. |

---

## Session 1 disposition record (2026-12-04 UTC)

| Register reference | Settled decision | Status and planned closing session |
| :-- | :-- | :-- |
| **CONSTR-001** | **P1 financial-integrity finding.** The accepted direction is one shared, server-side issue-invoice command; it must atomically issue and post the general, construction, and quick-income cases. Client orchestration and a generic invoice trigger are not acceptable substitutes. | **OPEN** — Session **6** issuance/payment gate, followed by Session **9** journey ledger tie-out. No construction posting or data correction occurred in Session 1. |
