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
-- THE ALLOWLIST IS NOT EMPTY. It has thirteen entries, and every one of them
-- is there for the same measured reason: production has a policy whose role
-- list includes PUBLIC (so it applies to anon) on a table anon can SELECT, and
-- that policy's USING expression calls the function. PostgreSQL evaluates the
-- policy for an anonymous read, so revoking the function's EXECUTE would turn
-- every anonymous read of that table into "permission denied for function".
--
-- Measured on production 2026-12-06 (pg_policy over every public table/view
-- with anon SELECT, SELECT and FOR ALL policies only):
--
--   function                                        SELECT-policies  tables
--   can_access_healthcare_station                            69        23
--   can_access_healthcare_branch                             63        20
--   is_business_member                                       20        20
--   is_platform_admin                                         8         5
--   _construction_quality_hse_entitled (helper)               5         5
--   is_partner_admin                                          4         3
--   can_access_branch                                         2         2
--   can_write_clinical_notes                                  2         1
--   construction_procurement_capabilities_for (helper)        2         2
--   is_partner_manager                                        2         1
--   can_read_clinical_notes                                   1         1
--   can_read_partner_client                                   1         1
--   user_has_role                                             1         1
--
-- `uid` and `jwt` appear in policy expressions but they are auth.* functions,
-- not public ones, so this sweep does not touch them.
--
-- The thirteen are allowlisted BY SIGNATURE. A future function is not
-- implicitly allowlisted by sharing a name.
--
-- Considered and NOT allowlisted: create_business_with_owner, run_ai_anomaly_scan,
-- seed_new_business, seed_partner_feature_flags and the _ledgr_* internals. No
-- policy references any of them, so they are not needed for anonymous reads;
-- they are needed only by application code that carries a user JWT
-- (authenticated) or by an Edge Function carrying the service key.
--
-- THE LONG-TERM FIX is a different one, and it is recorded here rather than
-- attempted: restricting the policies above to `authenticated` would remove
-- the need for eleven of the thirteen. Two are genuinely needed by a
-- logged-out caller — partners_public_read and partner_feature_flags_read both
-- use `using (true)`, which is how the partner-host landing page works without
-- a session — and those two need is_platform_admin / is_partner_admin to stay
-- callable, because the same tables carry FOR ALL admin policies that apply to
-- anonymous SELECT too. Switching the role lists is a policy change with real
-- behavioural consequences, so it belongs in its own reviewed PR.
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

-- The allowlist, as data rather than a list of names in prose: signature
-- matched via regprocedure text, so an overload added later is NOT implicitly
-- allowlisted. Thirteen entries; see the header for the measurement behind each.
CREATE OR REPLACE FUNCTION public._anon_sweep_allowlist()
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  -- to_regprocedure() returns NULL for a signature that does not exist, where a
  -- plain '...'::regprocedure cast raises 42704 and broke type generation on a
  -- database built from the corpus (some of these functions are production-only).
  -- Missing entries are therefore simply absent rather than fatal.
  SELECT coalesce(array_agg(t.sig::text ORDER BY t.sig::text), ARRAY[]::text[])
    FROM (
      SELECT to_regprocedure(s) AS sig
        FROM unnest(ARRAY[
          'public.can_access_healthcare_station(uuid,text)',
          'public.can_access_healthcare_branch(uuid,uuid)',
          'public.is_business_member(uuid)',
          'public.is_platform_admin(uuid)',
          'public._construction_quality_hse_entitled(uuid)',
          'public.is_partner_admin(uuid,uuid)',
          'public.can_access_branch(uuid,uuid)',
          'public.can_write_clinical_notes(uuid)',
          'public.construction_procurement_capabilities_for(uuid)',
          'public.is_partner_manager(uuid,uuid)',
          'public.can_read_clinical_notes(uuid)',
          'public.can_read_partner_client(uuid,uuid)',
          'public.user_has_role(uuid,user_role)'
        ]) AS s
    ) AS t
   WHERE t.sig IS NOT NULL;
$$;

COMMENT ON FUNCTION public._anon_sweep_allowlist() IS
  'Signatures anon may keep EXECUTE on, because an anonymous SELECT evaluates '
  'them through a PUBLIC-scoped RLS policy. Bookkeeping only: not callable by a '
  'client role (revoked at the end of this migration).';

-- Snapshot effective access BEFORE touching anything. The post-checks below
-- compare against this, rather than assuming every function was granted to
-- every role — some were created with a restricted ACL and never had
-- service_role EXECUTE (measured example: _ledgr_create_business_with_owner_core).
-- The snapshot covers EVERY role that matters, not just the two obvious ones.
-- supabase_auth_admin and supabase_storage_admin reach public functions only
-- through the PUBLIC grant (measured: 291 of 665 each, all indirect), so
-- removing PUBLIC would silently strip them unless their access is restored.
-- authenticator and dashboard_user are in the same position. anon is recorded
-- too, so the migration can assert it really did lose access rather than
-- assume it.
CREATE TEMP TABLE _anon_sweep_snapshot ON COMMIT DROP AS
  SELECT p.oid,
         p.proname,
         p.prorettype = 'trigger'::regtype AS is_trigger,
         -- has_function_privilege() raises 42704 when the role does not exist,
         -- so every role that is not guaranteed to be present is guarded. On
         -- production all six exist; on a repository-built database some do not.
         CASE WHEN to_regrole('anon')                   IS NULL THEN false
              ELSE has_function_privilege('anon',                   p.oid, 'EXECUTE') END AS anon_had,
         CASE WHEN to_regrole('authenticated')          IS NULL THEN false
              ELSE has_function_privilege('authenticated',          p.oid, 'EXECUTE') END AS auth_had,
         CASE WHEN to_regrole('service_role')           IS NULL THEN false
              ELSE has_function_privilege('service_role',           p.oid, 'EXECUTE') END AS svc_had,
         CASE WHEN to_regrole('supabase_auth_admin')    IS NULL THEN false
              ELSE has_function_privilege('supabase_auth_admin',    p.oid, 'EXECUTE') END AS auth_admin_had,
         CASE WHEN to_regrole('supabase_storage_admin') IS NULL THEN false
              ELSE has_function_privilege('supabase_storage_admin', p.oid, 'EXECUTE') END AS storage_admin_had,
         CASE WHEN to_regrole('authenticator')          IS NULL THEN false
              ELSE has_function_privilege('authenticator',          p.oid, 'EXECUTE') END AS authenticator_had,
         CASE WHEN to_regrole('dashboard_user')         IS NULL THEN false
              ELSE has_function_privilege('dashboard_user',         p.oid, 'EXECUTE') END AS dashboard_had
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind = 'f'
     AND NOT EXISTS (
       SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass
          AND d.objid = p.oid
          AND d.refclassid = 'pg_extension'::regclass
     );

DO $sweep$
DECLARE
  r          RECORD;
  v_count    INT := 0;
  v_trigger  INT := 0;
  v_kept     INT := 0;
  v_allow    BOOLEAN;
BEGIN
  FOR r IN
    SELECT p.oid,
           p.proname,
           p.oid::regprocedure::text AS sig,
           pg_get_function_identity_arguments(p.oid) AS args,
           s.is_trigger,
           s.anon_had,
           s.auth_had,
           s.svc_had,
           s.auth_admin_had,
           s.storage_admin_had,
           s.authenticator_had,
           s.dashboard_had
      FROM pg_proc p
      JOIN _anon_sweep_snapshot s ON s.oid = p.oid
     WHERE NOT EXISTS (
       -- Functions that belong to an extension (pg_trgm, pgcrypto, …) are not
       -- ours to revoke, and their ACLs are managed by the extension.
       SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass
          AND d.objid = p.oid
          AND d.refclassid = 'pg_extension'::regclass
     )
  LOOP
    -- Trigger functions need no caller privilege from anyone: PostgreSQL does
    -- not consult EXECUTE when a trigger fires, so a client grant on one is
    -- pure surface. They are closed to anon and authenticated below like
    -- everything else; the internal platform roles keep whatever they had,
    -- because "every role except anon keeps its current access" applies to
    -- them too and revoking it there would be a change nobody asked for.
    v_allow := (NOT r.is_trigger) AND (r.sig = ANY (_anon_sweep_allowlist()));

    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM anon, PUBLIC',
                   r.proname, r.args);
    IF r.is_trigger THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM authenticated',
                     r.proname, r.args);
    END IF;

    -- anon is re-granted ONLY for the policy allowlist. (An earlier draft also
    -- re-granted whenever anon had held EXECUTE, which silently undid the whole
    -- sweep — the post-check listing 300-odd survivors is what caught it.)
    IF v_allow THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO anon', r.proname, r.args);
    END IF;
    IF r.auth_had AND NOT r.is_trigger THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated', r.proname, r.args);
    END IF;
    IF r.svc_had THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role', r.proname, r.args);
    END IF;
    IF r.auth_admin_had THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO supabase_auth_admin', r.proname, r.args);
    END IF;
    IF r.storage_admin_had THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO supabase_storage_admin', r.proname, r.args);
    END IF;
    IF r.authenticator_had THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticator', r.proname, r.args);
    END IF;
    IF r.dashboard_had THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO dashboard_user', r.proname, r.args);
    END IF;

    IF r.is_trigger THEN
      v_trigger := v_trigger + 1;
    ELSIF v_allow THEN
      v_kept := v_kept + 1;
    ELSE
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RAISE NOTICE '20270206000000: closed % functions, kept % allowlisted, closed % trigger functions',
    v_count, v_kept, v_trigger;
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
  -- (a) anon may execute exactly the policy allowlist and nothing else. Both
  --     directions are checked: an unexpected survivor fails, and an
  --     allowlisted function that LOST EXECUTE would break an anonymous read,
  --     so that fails too.
  -- Extension-owned functions are excluded throughout: their ACLs belong to the
  -- extension, not to this repository, and they are not swept.
  SELECT string_agg(p.oid::regprocedure::text, ', ')
    INTO v_bad
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind = 'f'
     AND CASE WHEN to_regrole('anon') IS NULL THEN false
              ELSE has_function_privilege('anon', p.oid, 'EXECUTE') END
     AND NOT (p.oid::regprocedure::text = ANY (_anon_sweep_allowlist()))
     AND NOT EXISTS (
       SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass
          AND d.objid = p.oid
          AND d.refclassid = 'pg_extension'::regclass
     );

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: anon can still execute outside the allowlist: %', v_bad;
  END IF;

  SELECT string_agg(a.sig, ', ')
    INTO v_bad
    FROM unnest(_anon_sweep_allowlist()) AS a(sig)
   WHERE to_regrole('anon') IS NOT NULL
     AND NOT has_function_privilege('anon', a.sig, 'EXECUTE');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: allowlisted function lost anon EXECUTE (anonymous reads would now fail): %', v_bad;
  END IF;

  -- (b) No function may be executable by PUBLIC at all — including the
  --     allowlisted ones. anon keeps its thirteen through a DIRECT grant, so
  --     the allowlist does not depend on PUBLIC surviving. Trigger functions
  --     are excluded from this check only because they are revoked outright.
  SELECT string_agg(p.proname, ', ')
    INTO v_bad
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind = 'f'
     AND p.prorettype <> 'trigger'::regtype
     AND NOT EXISTS (
       SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass
          AND d.objid = p.oid
          AND d.refclassid = 'pg_extension'::regclass
     )
     AND EXISTS (
       SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
     );

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: PUBLIC still holds EXECUTE on: %', v_bad;
  END IF;

  -- (c) No role other than anon may have lost effective access — checked for
  --     all six roles that can reach public functions, against the snapshot.
  SELECT string_agg(s.proname || ' (service_role)', ', ') INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.svc_had AND NOT s.is_trigger
     AND to_regrole('service_role') IS NOT NULL
     AND NOT has_function_privilege('service_role', s.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: service_role lost EXECUTE on: %', v_bad;
  END IF;

  SELECT string_agg(s.proname || ' (authenticated)', ', ') INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.auth_had AND NOT s.is_trigger
     AND to_regrole('authenticated') IS NOT NULL
     AND NOT has_function_privilege('authenticated', s.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: authenticated lost EXECUTE on: %', v_bad;
  END IF;

  SELECT string_agg(s.proname || ' (supabase_auth_admin)', ', ') INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.auth_admin_had
     AND to_regrole('supabase_auth_admin') IS NOT NULL
     AND NOT has_function_privilege('supabase_auth_admin', s.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: supabase_auth_admin lost EXECUTE on: %', v_bad;
  END IF;

  SELECT string_agg(s.proname || ' (supabase_storage_admin)', ', ') INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.storage_admin_had
     AND to_regrole('supabase_storage_admin') IS NOT NULL
     AND NOT has_function_privilege('supabase_storage_admin', s.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: supabase_storage_admin lost EXECUTE on: %', v_bad;
  END IF;

  SELECT string_agg(s.proname || ' (authenticator)', ', ') INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.authenticator_had
     AND to_regrole('authenticator') IS NOT NULL
     AND NOT has_function_privilege('authenticator', s.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: authenticator lost EXECUTE on: %', v_bad;
  END IF;

  SELECT string_agg(s.proname || ' (dashboard_user)', ', ') INTO v_bad
    FROM _anon_sweep_snapshot s
   WHERE s.dashboard_had
     AND to_regrole('dashboard_user') IS NOT NULL
     AND NOT has_function_privilege('dashboard_user', s.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: dashboard_user lost EXECUTE on: %', v_bad;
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

-- The allowlist helper is bookkeeping, not an API: no client role may call it.
REVOKE EXECUTE ON FUNCTION public._anon_sweep_allowlist() FROM anon, PUBLIC, authenticated;
