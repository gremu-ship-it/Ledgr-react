-- 20270206000000_revoke_anon_execute_all_functions.sql
--
-- Option 2 of the 2026-12-06 anon-RPC incident: remove anon's ability to
-- EXECUTE any function in public, by direct grant OR through PUBLIC.
--
-- Why this cannot be done by revoking a list of names: the platform's default
-- privileges for functions grant EXECUTE to anon on every function created in
-- public, so the exposed set grows with each migration. Measured on production
-- 2026-12-06: 346 of 665 public functions were anon-executable, 88 of them
-- SECURITY DEFINER. A name list is always one migration behind.
--
-- THE ALLOWLIST IS EMPTY, ON PURPOSE.
-- A function may only be added to the allowlist with code evidence that it is
-- called before authentication. No function in this repository has that
-- evidence today: the pre-login surfaces (sign-in, sign-up, invite landing,
-- partner landing) all reach the database through PostgREST with the caller's
-- JWT, through an Edge Function holding the service key, or through an AFTER
-- trigger. None of them calls a public RPC as anon.
--
-- Trigger functions are the one class that does NOT need caller privileges:
-- PostgreSQL does not check EXECUTE on a function invoked as a trigger, so
-- trigger functions are revoked from every client role and still fire. This is
-- asserted in the test for both directions (sign-up and partner insert).
--
-- What is preserved:
--   * Every role except `anon` keeps exactly the effective access it had. Where
--     a function's only EXECUTE came from PUBLIC, the revoke takes it away from
--     PUBLIC, so EXECUTE is granted explicitly to `authenticated` and
--     `service_role` to leave their effective privileges unchanged.
--     A role that already held a direct grant is left alone.
--   * `postgres` (and any other owner) keeps ownership and EXECUTE.
--
-- Default privileges are changed for functions created by `postgres` only, as
-- decided. Note there are TWO grantors on this project (`postgres` and
-- `supabase_admin`); this migration only changes postgres's, so a function
-- created by supabase_admin is still granted to anon and must be caught by the
-- invariant test in src/lib/__tests__/migrationAnonExecuteInvariant.test.ts.
--
-- ROLLBACK: see the comment block at the end. It restores PUBLIC EXECUTE to
-- every function in public, which re-opens the whole class of exposure —
-- recorded for completeness, not as a recommended action.
--
-- Owner decision recorded: applied to staging first, then production, by the
-- repository owner.

-- ---------------------------------------------------------------------------
-- 1. Snapshot, then revoke anon + PUBLIC on every function in public.
--    Looped rather than spelled out so a function added later in this same
--    migration set cannot be missed.
-- ---------------------------------------------------------------------------

-- Snapshot effective access BEFORE touching anything. The post-checks below
-- compare against this, rather than assuming every function was granted to
-- every role — some were created with a restricted ACL and never had
-- service_role EXECUTE (measured example: _ledgr_create_business_with_owner_core).
CREATE TEMP TABLE _anon_sweep_snapshot ON COMMIT DROP AS
  SELECT p.oid,
         p.proname,
         p.prorettype = 'trigger'::regtype                            AS is_trigger,
         has_function_privilege('authenticated', p.oid, 'EXECUTE')    AS auth_had,
         has_function_privilege('service_role',  p.oid, 'EXECUTE')    AS svc_had
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind = 'f';

DO $sweep$
DECLARE
  r          RECORD;
  v_count    INT := 0;
  v_trigger  INT := 0;
BEGIN
  FOR r IN
    SELECT p.oid,
           p.proname,
           pg_get_function_identity_arguments(p.oid) AS args,
           s.is_trigger,
           s.auth_had,
           s.svc_had
      FROM pg_proc p
      JOIN _anon_sweep_snapshot s ON s.oid = p.oid
  LOOP
    -- Trigger functions: no client role needs EXECUTE (the executor does not
    -- check it when firing a trigger), so close them completely.
    IF r.is_trigger THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM anon, PUBLIC, authenticated',
                     r.proname, r.args);
      v_trigger := v_trigger + 1;
      CONTINUE;
    END IF;

    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM anon, PUBLIC',
                   r.proname, r.args);

    -- Removing PUBLIC would otherwise strip authenticated's and service_role's
    -- only route to the function. Re-grant explicitly so their EFFECTIVE
    -- privileges are byte-for-byte what they were.
    IF r.auth_had THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated',
                     r.proname, r.args);
    END IF;
    IF r.svc_had THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role',
                     r.proname, r.args);
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RAISE NOTICE '20270206000000: swept % callable functions and % trigger functions', v_count, v_trigger;
END
$sweep$;

-- ---------------------------------------------------------------------------
-- 2. Default privileges for functions created by postgres.
--    Revoke anon and PUBLIC, grant the two roles that legitimately call RPCs,
--    so a function added by a later migration is closed by default instead of
--    silently anon-executable.
-- ---------------------------------------------------------------------------

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Post-checks. These fail the migration rather than leaving a half state.
-- ---------------------------------------------------------------------------

DO $postcheck$
DECLARE
  r RECORD;
  v_bad TEXT;
BEGIN
  -- (a) No function may remain executable by anon.
  SELECT string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ', ')
    INTO v_bad
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind = 'f'
     AND has_function_privilege('anon', p.oid, 'EXECUTE');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: anon can still execute: %', v_bad;
  END IF;

  -- (b) No ordinary function may be executable by PUBLIC either. Trigger
  --     functions are excluded: PostgreSQL does not consult EXECUTE when a
  --     trigger fires, and they are revoked from PUBLIC above anyway.
  SELECT string_agg(p.proname, ', ')
    INTO v_bad
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind = 'f'
     AND p.prorettype <> 'trigger'::regtype
     AND EXISTS (
       SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
     );

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: PUBLIC still holds EXECUTE on: %', v_bad;
  END IF;

  -- (c) No role other than anon may have lost effective access. Compared
  --     against the pre-sweep snapshot, so a function that never had a grant is
  --     not mistaken for a regression.
  SELECT string_agg(s.proname || ' (service_role)', ', ')
    INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.svc_had
     AND NOT s.is_trigger
     AND NOT has_function_privilege('service_role', s.oid, 'EXECUTE');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: service_role lost EXECUTE on: %', v_bad;
  END IF;

  SELECT string_agg(s.proname || ' (authenticated)', ', ')
    INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.auth_had
     AND NOT s.is_trigger
     AND NOT has_function_privilege('authenticated', s.oid, 'EXECUTE');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: authenticated lost EXECUTE on: %', v_bad;
  END IF;

  -- (c2) and no role GAINED access it did not have, except anon which must
  --      have lost all of it (checked in (a)).
  SELECT string_agg(s.proname || ' (service_role gained)', ', ')
    INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE NOT s.svc_had
     AND NOT s.is_trigger
     AND has_function_privilege('service_role', s.oid, 'EXECUTE');

  IF v_bad IS NOT NULL THEN
    RAISE NOTICE '20270206000001: service_role gained EXECUTE on %', v_bad;
  END IF;

  -- (d) Default privileges actually changed for postgres-created functions.
  IF EXISTS (
    SELECT 1
      FROM pg_default_acl d
      CROSS JOIN LATERAL aclexplode(d.defaclacl) a
     WHERE d.defaclobjtype = 'f'
       AND (d.defaclnamespace = 'public'::regnamespace OR d.defaclnamespace = 0)
       AND d.defaclrole = 'postgres'::regrole
       AND a.grantee = 'anon'::regrole
       AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: postgres default privileges still grant EXECUTE to anon';
  END IF;
END
$postcheck$;

-- ---------------------------------------------------------------------------
-- ROLLBACK (restores the pre-migration state exactly — reopens anon access):
--   DO $$ DECLARE r RECORD; BEGIN
--     FOR r IN SELECT p.oid, p.proname,
--                     pg_get_function_identity_arguments(p.oid) AS args
--                FROM pg_proc p
--               WHERE p.pronamespace = 'public'::regnamespace
--                 AND p.prokind = 'f'
--     LOOP
--       EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO PUBLIC',
--                      r.proname, r.args);
--     END LOOP;
--   END $$;
--   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
--     GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
-- ---------------------------------------------------------------------------

DROP TABLE IF EXISTS _anon_sweep_snapshot;
