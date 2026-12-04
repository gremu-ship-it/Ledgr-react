# Batch-fix backlog — recorded 2026-12-04 (RESUME Session 2, point 4)

**Scheduling (principal directive):** these three items are queued for the **batch-fix session
after items 5–7** of the principal's roadmap. **Explicitly NOT done now** — this file is the
record of the queue only. Items are recorded in the principal's words with repo pointers
resolved at record time; the batch-fix session re-verifies each pointer before acting.

## 1. Remove the MRN from the contact prefill (Health)

Patient-contact prefill/creation carries the MRN (medical record number) into the contact
name/context. Related context: HEALTH-004 Tier-3 demo seed creates contacts named
`First Last (MRN)` (`scripts/demo/seed_healthcare_payer_contacts.sql`) — see
`qualification/findings-health.md` (HEALTH-004 Tier-3 bullet; the seed itself is under the
do-not-run-on-production directive). Locate the prefill source (patient → contact mapping in
the healthcare billing/contact flows) and remove the MRN from it. PHI-minimisation motive
(patient identifiers should not leak into generic contact records).

## 2. CORE-003 — hide the cost-centre assign action on posted entries + "reverse and repost" + re-pin R04

Per `qualification/findings-core.md` CORE-003 (decision-pending): the cost-centre assignment
action must be **hidden on posted journal entries** in the UI, with a **"reverse and repost"**
guidance message instead, and the **R04 spec expectation re-pinned** to match (the standing
suite FAIL `R04.FINANCIAL.ASSIGN-COST-CENTRE-COMMAND` is the CORE-003 decision row — see the
release-suite baseline artifacts). This item executes the principal's CORE-003 disposition;
do it only after the decision is recorded.

## 3. Renumber the gated prepared migrations so they sort after the current head

`qualification/prepared-migrations/` holds the gated `20270128000300` (drop-outofband) and
`20270128000400` (dedup-audit-triggers). The corpus head is now `20270130000000`, so both
gated versions **sort before already-applied migrations** — applying them later would break
version ordering. When they are un-gated, renumber both to sort after the then-current head
(and update every reference: `qualification/prepared-migrations/`, round-6 §8.1/§8.8 records
cross-references, `findings-core.md` R4-F3/dedup pointers, the `manufacturingFoundationMigration`
head-allowlist if it pins versions). Do not renumber while they remain gated.
