# SEC-01 to SEC-04 remediation review

## Scope and disposition

| Finding | Proposed control | Status / limitation |
|---|---|---|
| SEC-01 legacy anomaly RPC | Revoke authenticated/anon/PUBLIC EXECUTE on the one-argument `run_ai_anomaly_scan(uuid)`; retain the protected `(uuid,jsonb)` overload. | SQL migration. The current application calls the protected overload. |
| SEC-02 clinical DELETE | Replace 13 authenticated `FOR ALL` write policies with equivalent INSERT and UPDATE policies; no DELETE policy. Preserve each live station/branch predicate. | SQL migration. Existing table DELETE ACL remains but RLS denies authenticated deletes. Service-role operations remain privileged and must be separately governed. |
| SEC-03 incomplete audit | Attach the existing PHI-redacting, hash-chained trigger to the six uncovered tables. For `prescription_items`, first add and backfill a non-null `business_id` FK, then maintain it from the parent prescription in a `BEFORE INSERT OR UPDATE` trigger. | SQL migration. The child stores its tenant key so the audit trigger can record a child DELETE caused by parent `ON DELETE CASCADE` without querying a parent row that has already been deleted. |
| SEC-04 patient data rights | Require explicit per-user DSR export permission granted by another active owner/admin; enforce branch-isolated patient package generation; include patient-linked `inpatient_care_logs`; separately audit grant, revoke, successful package generation, and client-reported failure. | Database migration, RPC authorization, package generation, and audit controls. Grant-management UI, DSR download UI, and frontend failure handling are deferred to a separate application task. Consent capture, lawful retention, correction/restriction, and erasure/anonymisation workflows are also outside this remediation. |

## Review notes

- This patch intentionally does not change production Supabase.
- The SQL migration uses a dynamic policy split so it copies the live USING and WITH CHECK expressions rather than re-implementing clinical-role and branch logic.
- The migration fails closed if an expected authenticated FOR ALL policy is missing or its role list differs from the reviewed live shape.
- No production clinical row is deleted by this patch. The SQL assertion script includes a synthetic INSERT/UPDATE/parent-cascade DELETE test inside a transaction that is rolled back; run it only on local/staging, never as a production smoke test.
- `prescription_items.business_id` is backfilled from `prescriptions.business_id`, made NOT NULL, constrained to `businesses(id)`, and set by a pinned-search-path SECURITY DEFINER trigger. The trigger takes a `FOR KEY SHARE` lock on the parent during INSERT/UPDATE, overwrites any caller-supplied tenant key, and deliberately does not query the parent on DELETE. This preserves tenant attribution for direct item deletion and FK cascade deletion.
- SEC-04 is not a declaration that all patient data must be erased on request. Clinical retention obligations and lawful exceptions require documented policy and legal/clinical review. A consent model also needs explicit purpose, lawful basis, consent version, captured-by, timestamp, withdrawal, and downstream processing semantics before schema/UI design.
- DSR export requires explicit authorization; self-grant is denied. Package generation fails closed when any included patient record belongs to an inaccessible branch. Failure auditing uses a separate RPC so it can be recorded without relying on a rolled-back export transaction. The `package_generated` outcome records database package generation, not browser download completion.
- Application integration is intentionally incomplete: no grant/revoke UI or DSR download UI is included. The legacy `buildPatientDsrPackage` and `exportPatientDsrJson` helpers are preserved for compatibility but are not authorized export paths. Any future DSR UI MUST use `export_healthcare_patient_dsr_package` through the SEC-04 authorized RPC. Browser download completion and frontend failure classification/auditing remain unverified and out of scope.

## Deployment order

1. Review the exact diff and reconcile the migration ledger with the deployed branch. The live migration ledger reports versions later than the current calendar date, so don't rely on ledger order alone.
2. Apply to an isolated staging clone with synthetic records and two businesses/two branches.
3. Run `npm test -- src/services/__tests__/dataBackupService.test.ts` (or the repository's supported Vitest invocation), `npm run typecheck`, and `npm run test:release`.
4. Run `psql -v ON_ERROR_STOP=1 -f supabase/tests/20270323000000_sec01_sec04_assertions.sql` against staging after migration.
5. Execute role-matrix tests for owner/admin, medical_director, clinician, nurse, lab_tech, radiologist, pharmacist, billing_clerk, accountant, auditor, and viewer:
   - SELECT remains governed by existing SELECT policies.
   - authorised clinical roles can INSERT and UPDATE their station's records.
   - authenticated clinical roles cannot DELETE any of the 13 protected record classes.
   - branch A cannot update a row into branch B.
   - service-role operational workflows continue to work and remain audited where they mutate audited rows.
6. Run the transaction-rolled-back audit test in `supabase/tests/20270323000000_sec01_sec04_assertions.sql`. Confirm it observes `prescription_items_created`, `prescription_items_updated`, and `prescription_items_deleted` (the last produced by deleting the parent prescription). Verify `verify_audit_chain(business_id, NULL)` for the test business and confirm events for the other newly covered tables.
7. Only after staging approval, schedule a low-traffic production deployment with a current backup and an operator able to run rollback.

## Rollback

Use `supabase/rollback/20270323000000_sec01_sec04_security_remediation.rollback.sql` only if a deliberate rollback is approved. It restores the prior FOR ALL policies and legacy RPC grant, removes the six added audit triggers, and drops the `prescription_items.business_id` helper column/function/index/FK. It reopens the original deletion/RPC risks. Prefer a forward corrective migration where possible.

The TypeScript DSR change is reverted by reverting commit(s) on the remediation branch or restoring the prior file version; it has no database rollback.

## Remaining deployment and scope limitations

- SEC-01–SEC-03 passed a dedicated disposable PostgreSQL 17.10 runtime test after replaying 298 historical migrations. SEC-04 passed a separate disposable PostgreSQL 17.10 runtime test after replaying 300 migrations, with all 12 assertion groups passing. These results do not constitute staging or production deployment validation; staging verification remains required before deployment.
- Migration ordering has been reconciled with current `main`: the existing `20270322000000_correct_inventory_backfill_reconciliation.sql` remains unchanged; SEC-01–SEC-03 uses `20270323000000`; SEC-04 uses `20270323000001`. The corresponding SEC-01–SEC-03 rollback and assertion files use the `20270323000000` prefix.
- The generated TypeScript database type was updated for the new column. Both `npm run typecheck` and `npm run test:release:types` passed. No dedicated database-type generation script is exposed in `package.json`, so no live-database type regeneration was run.
- Consent, retention, correction, restriction, and erasure/anonymisation workflows remain outside this security-remediation scope. This PR must not be interpreted as implementing the complete patient data-subject-rights lifecycle.
