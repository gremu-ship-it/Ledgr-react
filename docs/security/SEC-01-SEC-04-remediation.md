# SEC-01 to SEC-04 remediation review

## Scope and disposition

| Finding | Proposed control | Status / limitation |
|---|---|---|
| SEC-01 legacy anomaly RPC | Revoke authenticated/anon/PUBLIC EXECUTE on the one-argument `run_ai_anomaly_scan(uuid)`; retain the protected `(uuid,jsonb)` overload. | SQL migration. The current application calls the protected overload. |
| SEC-02 clinical DELETE | Replace 13 authenticated `FOR ALL` write policies with equivalent INSERT and UPDATE policies; no DELETE policy. Preserve each live station/branch predicate. | SQL migration. Existing table DELETE ACL remains but RLS denies authenticated deletes. Service-role operations remain privileged and must be separately governed. |
| SEC-03 incomplete audit | Attach existing PHI-redacting, hash-chained trigger to six tables missing coverage. | SQL migration. Existing function requires UUID `id` and non-null `business_id`; all six tables satisfy the live schema pattern. |
| SEC-04 patient data rights | Include patient-linked `inpatient_care_logs` in the DSR JSON package; add regression coverage for both scope filters. | GitHub source patch. Consent capture, lawful retention, correction/restriction, and erasure/anonymisation workflows are not implemented by this patch. |

## Review notes

- This patch intentionally does not change production Supabase.
- The SQL migration uses a dynamic policy split so it copies the live USING and WITH CHECK expressions rather than re-implementing clinical-role and branch logic.
- The migration fails closed if an expected authenticated FOR ALL policy is missing or its role list differs from the reviewed live shape.
- No physical clinical row is deleted. The SQL test file is read-only and checks metadata only.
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
6. Verify `verify_audit_chain(business_id, NULL)` for test businesses and confirm events for each of the six newly covered tables.
7. Only after staging approval, schedule a low-traffic production deployment with a current backup and an operator able to run rollback.

## Rollback

Use `supabase/rollback/20270322000000_sec01_sec04_security_remediation.rollback.sql` only if a deliberate rollback is approved. It restores the prior FOR ALL policies and the legacy RPC grant, and removes the six added audit triggers. This reopens the original deletion/RPC risks. Prefer a forward corrective migration where possible.

The TypeScript DSR change is reverted by reverting commit(s) on the remediation branch or restoring the prior file version; it has no database rollback.

## Not yet sign-off ready

- The SQL has been authored against the live schema metadata and function definition but has not been executed on PostgreSQL in this session.
- The SQL assertion script is provided; no test results are claimed.
- Consent/retention/erasure workflows remain an explicit release gate.
