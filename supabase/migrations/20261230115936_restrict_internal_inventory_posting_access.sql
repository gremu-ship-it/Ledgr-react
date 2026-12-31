-- ============================================================================
-- RESTORED MIGRATION — DO NOT EDIT, RENAME OR REORDER
-- ============================================================================
-- Version 20261230115936 (restrict_internal_inventory_posting_access) was
-- applied directly to production on 2026-12-30 11:59:36 UTC, out of band,
-- and its file was never committed to this repository. Production therefore
-- recorded a version this checkout did not have, and every production
-- deploy aborted in the drift check:
--
--   Remote migration history for production contains versions missing
--   from supabase/migrations/ in this checkout: 20261230115936
--
-- with SUPABASE_MIGRATION_AUTO_REPAIR=0 correctly stopping the deploy for
-- owner review. This file restores the missing migration; it does NOT
-- authorise `supabase migration repair --status reverted`.
--
-- Provenance / equivalence verification (read-only, 2026-12-31):
--   * The SQL below is the verbatim `statements` text recorded in
--     production's supabase_migrations.schema_migrations row for version
--     20261230115936, between 20261230000000_healthcare_pharmacy_and_lab
--     and 20261231000000_healthcare_insurance_and_commissions.
--   * Correction (2026-12-31, post-merge): the first restoration dropped
--     one `text` from the 11-arg _ledgr_post_entry signature, yielding a
--     10-arg REVOKE that fails with SQLSTATE 42883 in any replay (and
--     could never have been the applied statement — production applied
--     it successfully). The signature below is restored to the correct
--     11 arguments (uuid, text, date, text, text, text, text, numeric,
--     uuid, uuid, jsonb), verified against production's
--     pg_get_function_identity_arguments and the repository definitions
--     (20260911000001 / 20261015000000). This changes only this file's
--     hash in the manifest; production's recorded version is untouched
--     and `db push` continues to skip it there.
--   * Production holds 299 recorded migrations (head 20270322000000);
--     this checkout held 298 files — this absent file was the only delta.
--   * Live ACLs on production still show the effect: `authenticated` has
--     no EXECUTE on any of the seven helpers and only SELECT (r) on
--     public.inventory_balances. Staged purely from the repository chain,
--     staging instead shows EXECUTE (X) on all seven and full privileges
--     (arwdxtm) on inventory_balances — i.e. no repository migration
--     reproduces this effect, and no later migration re-grants it.
--   * Marking the version `reverted` would have unblocked the deploy by
--     rewriting history only, while silently losing this hardening from
--     every fresh replay. Restoring the file at its original version is
--     the correct reconciliation instead:
--       - production: version already recorded — `db push` skips it,
--         nothing is applied and no history repair is needed;
--       - staging / fresh replay: applies here, in its original replay
--         position, and converges to production's ACLs. REVOKE/GRANT are
--         idempotent, and all seven functions plus inventory_balances
--         already exist by this point in the chain (defined
--         2026-09/2026-10 and in the base schema respectively).
--
-- The statements from the provenance marker below are the original
-- applied SQL, preserved verbatim including its transaction wrapper.
-- ============================================================================

-- Candidate forward migration: restrict direct access to internal stock/posting helpers.
-- service_role helper/table privileges are deliberately preserved pending a separate
-- audit of Edge Functions, backend jobs and operational scripts.

BEGIN;

REVOKE EXECUTE ON FUNCTION public._ledgr_apply_stock_movement_delta(
  uuid, uuid, uuid, numeric, numeric, timestamptz
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public._ledgr_complete_pos_sale(
  uuid, uuid
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public._ledgr_post_cogs(
  uuid, uuid, text, date, uuid, uuid, jsonb
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public._ledgr_post_cogs(
  uuid, uuid, text, date, uuid, uuid, jsonb, text
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public._ledgr_post_entry(
  uuid, text, date, text, text, text, text, numeric, uuid, uuid, jsonb
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public._ledgr_post_entry(
  uuid, text, date, text, text, text, text, numeric, uuid, uuid, jsonb, text
) FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public._ledgr_post_entry_keyed(
  uuid, text, date, text, text, text, text, numeric, uuid, uuid, jsonb
) FROM PUBLIC, anon, authenticated;

-- The stock-movement ledger remains the sole application write path.
-- Preserve SELECT for normal inventory reads; do not touch the canonical balance trigger.
REVOKE ALL PRIVILEGES ON TABLE public.inventory_balances
  FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.inventory_balances
  TO authenticated;

COMMIT;
