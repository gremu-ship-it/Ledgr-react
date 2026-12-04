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
| **Status** | **OPEN — decision pending** (marked per principal directive 2026-12-04 item 2) |
| **Finding** | The DEF-03 remediation (WP-15, `e6645e1`, migration `20270124000000`) implemented "branch = site" scoping across 21 healthcare operational tables and lifted the interim WP-18 2nd-branch guard (`b7c40c9`). The audit itself recorded the governing questions as **open**: `docs/audit/health-vertical/questions-for-product-team.md` §2 row "Production `Demo company Ltd` & `Demo Health` disposition … confirm `WP-18` interim guard semantics" and Decision 4 (auto-bind `billing_clerk` to default `branch_id` vs explicit selection per invite) — **As-Of 2026-12-03T13:55Z, no answers recorded anywhere in the repo** (defects.md, executive-summary.md, PR #388/#389 bodies checked). The implementation commits carry the `arena-agent` co-author trailer; no principal decision record exists. |
| **Evidence pointer** | `docs/audit/health-vertical/questions-for-product-team.md:22-23,39`; `docs/audit/health-vertical/defects.md:61` (DEF-03 row); `git show e6645e1 --stat`, `git show b7c40c9 --stat` (co-author trailers); `qualification/gate-a-reclassification.md` §11.2. |
| **WP mapping** | Post-qualification: release owner (Alexander Gremu) records the site-scoping policy decision (WP-18 guard semantics + billing_clerk binding rule) in writing; then this row closes. No code change implied unless the decision differs from the implemented conservative policy. |

## HEALTH-002 — DEF-10a override rules: the "minimum role allowed to override" decision is unanswered

| Field | Value |
| :-- | :-- |
| **ID** | HEALTH-002 |
| **Severity** | **P2 — operational / assurance (decision governance), patient-safety-relevant.** The implemented rules are strictly conservative (signature-locked confirmation + mandatory clinical reason + notes stamping); the unanswered question is *who* may override, which bounds who can lawfully bypass the safety block. |
| **Status** | **OPEN — decision pending** (per principal directive 2026-12-04 item 2) |
| **Finding** | `questions-for-product-team.md` §2 row "Allergy/interaction override & lab immutability — **Confirm minimum role allowed to override severe allergy/interaction warnings (`doctor`/`medical_director` + mandatory reason)** and verified lab addendum flow" — **no answer recorded**. The WP-07 implementation (`dfc4b5a`, agent-co-authored) enforces confirmation + mandatory reason (`assertPrescriptionSafetyConfirmed`, `[Safety Override Confirmed]` notes stamp) but does **not** implement a role restriction on who may confirm — any prescriber-capable user with the confirmation UI can override with a reason. The audit question remains open. |
| **Evidence pointer** | `docs/audit/health-vertical/questions-for-product-team.md:44`; `docs/audit/health-vertical/defects.md:74` (DEF-10a row); `dfc4b5a8` diff (`ConsultationRoomPage.tsx:680-900`, `healthcareService.ts`); `qualification/gate-a-reclassification.md` §11.2. |
| **WP mapping** | Post-qualification: release owner records the minimum-role decision (doctor/medical_director vs any prescriber) in writing; if narrower than implemented, a follow-up WP adds the role gate. |

## HEALTH-003 — DEF-19 tax-policy decision (MRA treatment) is not attributed to the principal

| Field | Value |
| :-- | :-- |
| **ID** | HEALTH-003 |
| **Severity** | **P2 — operational / assurance (decision governance), financial-integrity-relevant.** The implemented default is the conservative one (`exempt`, `MEDICAL_TAX_RATE = 0` preserved); the gap is that the tax-treatment policy is an unrecorded implementation choice. |
| **Status** | **OPEN — decision pending** (per principal directive 2026-12-04 item 2) |
| **Finding** | `questions-for-product-team.md` Decision 3 asks whether clinical services remain `vat_exempt` while pharmacy OTC drugs/devices honor `products.sales_tax_code`, or whether all licensed clinic charges are exempt (MRA rules) — **no answer recorded**. WP-19a (`0d31b32`, migration `20270126000000`, `src/lib/healthcare/tax.ts`) implemented a configurable `healthcare_tax_mode` defaulting to `'exempt'` with `MEDICAL_TAX_RATE = 0` preserved for statutory exempt mode. Choosing the default and the configurability is a policy decision; the repo records it only as implementation, agent-co-authored. (Gate E — Malawi tax — will exercise the modes; the decision provenance gap is registered here.) |
| **Evidence pointer** | `docs/audit/health-vertical/questions-for-product-team.md:17-19`; `docs/audit/health-vertical/defects.md:87` (DEF-19 row); `0d31b32b` diff; `qualification/gate-a-reclassification.md` §11.2. |
| **WP mapping** | Post-qualification: release owner records the MRA tax-treatment decision in writing before Gate E; if the decision differs from the `exempt` default, a follow-up WP changes the mode/columns. |

---

*Register created 2026-12-04 with exactly three findings (decision-provenance rows). Subsequent Health findings append below with `date -u` timestamps.*