# SEC-01 to SEC-04 remediation review

## Scope and disposition

| Finding | Proposed control | Status / limitation |
|---|---|---|
| SEC-01 legacy anomaly RPC | Revoke authenticated/anon/PUBLIC EXECUTE on the one-argument `run_ai_anomaly_scan(uuid)`; retain the protected `(uuid,jsonb)` overload. | SQL migration. The current application calls the protected overload. |
| SEC-02 clinical DELETE | Replace 13 authenticated `FOR ALL` write policies with equivalent INSERT and UPDATE policies; no DELETE policy. Preserve each live station/branch predicate. | SQL migration. Existing table DELETE ACL remains but RLS denies authenticated deletes. Service-role operations remain privileged and must be separately governed. |
| SEC-03 incomplete audit | Attach the existing PHI-redacting, hash-chained trigger to the six uncovered tables. For `prescription_items`, first add and backfill a non-null `business_id` FK, then maintain it from the parent prescription in a `BEFORE INSERT OR UPDATE` trigger. | SQL migration. The child stores its tenant key so the audit trigger can record a child DELETE caused by parent `ON DELETE CASCADE` without querying a parent row that has already been deleted. |
| SEC-04 patient data rights | Include patient-linked `inpatient_care_logs` in the DSR JSON package; add regression coverage for both scope filters. | GitHub source patch. Consent capture, lawful retention, correction/restriction, and erasure/anonymisation workflows are not implemented by this patch. |

## Review notes

- This patch intentionally does not change production Supabase.
- The SQL migration uses a dynamic policy split so it copies the live USING and WITH CHECK expressions rather than re-implementing clinical-role and branch logic.
- The migration fails closed if an expected authenticated FOR ALL policy is missing or its role list differs from the reviewed live shape.
- No production clinical row is deleted by this patch. The SQL assertion script includes a synthetic INSERT/UPDATE/parent-cascade DELETE test inside a transaction that is rolled back; run it only on local/staging, never as a production smoke test.
- `prescription_items.business_id` is backfilled from `prescriptions.business_id`, made NOT NULL, constrained to `businesses(id)`, and set by a pinned-search-path SECURITY DEFINER trigger. The trigger takes a `FOR KEY SHARE` lock on the parent during INSERT/UPDATE, overwrites any caller-supplied tenant key, and deliberately does not query the parent on DELETE. This preserves tenant attribution for direct item deletion and FK cascade deletion.
- SEC-04 is not a declaration that all patient data must be erased on request. Clinical retention obligations and lawful exceptions require documented policy and legal/clinical review. A consent model also needs explicit purpose, lawful basis, consent version, captured-by, timestamp, withdrawal, and downstream processing semantics before schema/UI design.
- A pre-existing patient DSR export function exists and is business+patient filtered. This change adds the missing inpatient care-log collection to it.

## Deployment order

1. Review the exact diff and reconcile the migration ledger with the deployed branch. The live migration ledger reports versions later than the current calendar date, so don't rely on ledger order alone.
2. Apply to an isolated staging clone with synthetic records and two businesses/two branches.
3. Run `npm test -- src/services/__tests__/dataBackupService.test.ts` (or the repository's supported Vitest invocation), `npm run typecheck`, and `npm run test:release`.
4. Run `psql -v ON_ERROR_STOP=1 -f supabase/tests/20270322000000_sec01_sec04_assertions.sql` against staging after migration.
5. Execute role-matrix tests for owner/admin, medical_director, clinician, nurse, lab_tech, radiologist, pharmacist, billing_clerk, accountant, auditor, and viewer:
   - SELECT remains governed by existing SELECT policies.
   - authorised clinical roles can INSERT and UPDATE their station's records.
   - authenticated clinical roles cannot DELETE any of the 13 protected record classes.
   - branch A cannot update a row into branch B.
   - service-role operational workflows continue to work and remain audited where they mutate audited rows.
6. Run the transaction-rolled-back audit test in `supabase/tests/20270322000000_sec01_sec04_assertions.sql`. Confirm it observes `prescription_items_created`, `prescription_items_updated`, and `prescription_items_deleted` (the last produced by deleting the parent prescription). Verify `verify_audit_chain(business_id, NULL)` for the test business and confirm events for the other newly covered tables.
7. Only after staging approval, schedule a low-traffic production deployment with a current backup and an operator able to run rollback.

## Rollback

Use `supabase/rollback/20270322000000_sec01_sec04_security_remediation.rollback.sql` only if a deliberate rollback is approved. It restores the prior FOR ALL policies and legacy RPC grant, removes the six added audit triggers, and drops the `prescription_items.business_id` helper column/function/index/FK. It reopens the original deletion/RPC risks. This reopens the original deletion/RPC risks. Prefer a forward corrective migration where possible.

The TypeScript DSR change is reverted by reverting commit(s) on the remediation branch or restoring the prior file version; it has no database rollback.

## Not yet sign-off ready

- The SQL has been authored against live schema metadata and function definitions but has not been executed on PostgreSQL in this session.
- **Migration version collision remains unresolved:** this branch currently uses `20270322000000`, which is already occupied on `main` by `20270322000000_correct_inventory_backfill_reconciliation.sql`. Generate a fresh timestamped file with `supabase migration new sec01_sec04_security_remediation`, move the reviewed SQL into that CLI-created file, and update the rollback/docs references before merge. The CLI is not installed in this editing environment, so no replacement timestamp is being fabricated.
- The generated TypeScript database type has been updated for the new column, but the repository's deterministic type-generation check must confirm it matches the generator output.
- Consent/retention/erasure workflows remain an explicit release gate.
