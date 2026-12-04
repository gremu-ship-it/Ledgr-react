-- ============================================================================
-- 20270128000150 — audit_log.ip_address: DROP NOT NULL (repo aligned to prod)
-- Stage-1 item 2 (principal directive 2026-12-04): "Make audit_log.ip_address
-- nullable in the repo to match production."
--
-- WHY (evidence, round-6 record §4.3 + fresh prod probes 2026-12-04):
--   * repo base_schema declares `ip_address inet not null`
--     (20250101000000_base_schema.sql) and NO later migration relaxes it;
--   * production's audit_log.ip_address is NULLABLE (information_schema
--     is_nullable = YES) and 28,885 of 28,993 prod rows are NULL;
--   * the production audit writer log_table_change() stores
--     NULLIF(current_setting('app.client_ip', true), '')::inet — NULL whenever
--     app.client_ip is unset (it always is under the release fixtures);
--   * the repo's own writer never hits this because _audit_request_ip()
--     (20261220000000) falls back to '0.0.0.0'::inet;
--   * consequence measured: with the adopted protective triggers present,
--     every audited-table write in the release suite raised SQLSTATE 23502
--     (not_null_violation) and 742 fixture setups were blocked
--     (qualification/artifacts/R6-release-suite-with-adoption.log).
--
-- EFFECT: schema-shape alignment only. No data is read, changed, or deleted;
-- no policy, trigger, or function is touched. Idempotent by nature (the
-- statement succeeds when the column is already nullable); the post-check
-- aborts the transaction on any mismatch.
--
-- RELATED DRIFT — recorded, NOT changed here (separate principal decision):
--   production audit_log.resource_id is uuid; the repo column is text. The
--   adopted log_table_change body works on both shapes via the uuid→text
--   assignment cast (verified on PG 17.10, R5-round5b harness S2).
--
-- ROLLBACK (commented — manual only):
--   ALTER TABLE public.audit_log ALTER COLUMN ip_address SET NOT NULL;
--   NOTE: this fails while ANY NULL row exists (prod has 28,885). A rollback
--   on prod therefore requires a backfill decision first (e.g. UPDATE … SET
--   ip_address = '0.0.0.0' WHERE ip_address IS NULL) — principal decision,
--   and it would rewrite historical audit rows, which the immutability
--   trigger (trg_audit_log_immutable) forbids without a deliberate,
--   documented exception. Hence: rollback here is documented, not routine.
-- ============================================================================

ALTER TABLE public.audit_log ALTER COLUMN ip_address DROP NOT NULL;

-- Post-apply check (aborts the whole migration on mismatch)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_log'
      AND column_name = 'ip_address' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'ip_address-nullable post-check FAILED: audit_log.ip_address is still NOT NULL';
  END IF;
  RAISE NOTICE 'ip_address-nullable post-check PASSED: audit_log.ip_address is nullable (matches production)';
END
$$;