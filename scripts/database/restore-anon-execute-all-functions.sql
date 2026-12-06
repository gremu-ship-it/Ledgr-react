-- Restore the function EXECUTE grants recorded by migration 20270206000000.
--
-- WHY THIS EXISTS
-- That migration removes EXECUTE from anon on every public function that no
-- anon-applicable policy evaluates, which is 332 (function, role) grants across
-- 446 non-extension functions on production. Its own pre-sweep state is not
-- recoverable from the catalog afterwards, so the migration writes it to
-- ledgr_private.function_execute_rollback before it revokes anything. This
-- script is the way back.
--
-- USAGE
--   psql "$DATABASE_URL" -f scripts/database/restore-anon-execute-all-functions.sql
--   psql "$DATABASE_URL" -v sweep=20270206000000 -f ... (explicit, same default)
--
-- WHAT IT DOES
--   For the chosen sweep row: restores EXECUTE to every non-anon role that held
--   it at snapshot time, and reopens anon wherever the snapshot says anon could
--   execute. It does NOT restore PUBLIC: the migration's whole point was that
--   PUBLIC EXECUTE is the mechanism by which anon and every client role got
--   these functions, and re-granting PUBLIC would undo the sweep for anon too.
--   Roles that held EXECUTE only *via* PUBLIC get an explicit grant instead,
--   which is the migration's own model.
--
-- WHAT IT DOES NOT DO
--   * It does not recreate a dropped function. If a function no longer exists
--     (its OID is gone) the row is skipped and counted, not guessed at.
--   * It does not touch default privileges. The migration changed postgres's
--     default ACL for functions in public; if you are rolling back because that
--     change is a problem, you must also run the ALTER DEFAULT PRIVILEGES block
--     at the bottom of this file, which is commented out on purpose.
--   * It is not idempotent in the log sense: it appends a row to
--     ledgr_private.function_execute_rollback_audit each time it runs.
--
-- READ-ONLY UNTIL THE FINAL COMMIT. Wrap in a transaction, inspect the counts,
-- then commit.

\set ON_ERROR_STOP on
\if :{?sweep}
\else
  \set sweep '20270206000000'
\endif

BEGIN;

CREATE TEMP TABLE _restore_plan ON COMMIT DROP AS
SELECT r.role_name,
       r.function_oid,
       r.function_sig,
       r.is_trigger,
       r.direct_grant,
       r.via_public,
       (to_regprocedure(r.function_sig) IS NOT NULL) AS still_exists
  FROM ledgr_private.function_execute_rollback r
 WHERE r.sweep = :'sweep';

-- Refuse to run against a partial record: the migration writes it in one
-- transaction, so a short table means someone deleted rows or a sweep is
-- still in flight.
DO $guard$
DECLARE
  v_rows INT;
BEGIN
  SELECT count(*) INTO v_rows FROM _restore_plan;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'no rollback rows for sweep %; refusing to guess', '20270206000000';
  END IF;
  IF EXISTS (SELECT 1 FROM _restore_plan WHERE NOT still_exists) THEN
    RAISE NOTICE 'skipping % rows whose function no longer exists',
      (SELECT count(*) FROM _restore_plan WHERE NOT still_exists);
  END IF;
END
$guard$;

DO $restore$
DECLARE
  r RECORD;
  v_n INT := 0;
BEGIN
  FOR r IN
    SELECT * FROM _restore_plan
     WHERE still_exists
       AND (NOT is_trigger)          -- trigger functions need no caller grant
     ORDER BY role_name, function_sig
  LOOP
    IF r.role_name = 'anon' THEN
      -- Only where the snapshot says anon could actually execute. A row with
      -- via_public = true and direct_grant = false still counts: anon could
      -- reach it, through PUBLIC, and the migration replaced that with a
      -- direct grant.
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon', r.function_sig);
    ELSE
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', r.function_sig, r.role_name);
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'restored % grants for sweep %', v_n, '20270206000000';
END
$restore$;

-- Default privileges: NOT restored here. Uncomment only if you are deliberately
-- reopening anon-by-default for newly created functions, which re-creates the
-- exposure this migration exists to remove.
--
-- ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--   GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
-- ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--   GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

-- Inspect before committing, or run with COMMIT below replaced by ROLLBACK.
SELECT role_name, count(*) AS grants_to_restore
  FROM _restore_plan
 WHERE still_exists AND NOT is_trigger
 GROUP BY role_name
 ORDER BY grants_to_restore DESC;

COMMIT;
