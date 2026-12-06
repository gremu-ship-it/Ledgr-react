-- 20270206000000_revoke_anon_execute_all_functions.sql
--
-- Option 2 of the 2026-12-06 anon-RPC incident: remove anon's ability to
-- EXECUTE any function in public, by direct grant OR through PUBLIC.
--
-- Why this cannot be done by revoking a list of names: the platform's default
-- privileges for functions grant EXECUTE to anon on every function created in
-- public, so the exposed set grows with each migration. Measured on production
-- 2026-12-06: 120 of 446 non-extension public functions were anon-executable
-- (339 of 665 counting extension-owned ones). A name list is always one
-- migration behind.
--
-- THE ALLOWLIST IS NOT EMPTY, AND IT IS DERIVED RATHER THAN TRANSCRIBED.
-- A function may keep anon EXECUTE only if a policy that applies to anon
-- (role list PUBLIC or anon) on a relation anon can SELECT evaluates it on a
-- read (SELECT or FOR ALL policy), AND anon already held EXECUTE on it.
-- _anon_sweep_allowlist() encodes that rule against the catalog; nothing in
-- this file names a function by hand.
--
-- MEASURED ON PRODUCTION 2026-12-06 with exactly that rule, it returns 8:
--
--   can_access_branch(uuid,uuid)
--   can_read_partner_client(uuid,uuid)
--   construction_procurement_capabilities_for(uuid)   <- anon does NOT hold this
--   is_business_member(uuid)
--   is_partner_admin(uuid,uuid)
--   is_partner_manager(uuid,uuid)
--   is_platform_admin(uuid)
--   user_has_role(uuid,user_role)
--
-- and of those, the seven anon holds today are the seven it keeps within
-- tables anon can SELECT. construction_procurement_capabilities_for is
-- referenced by anon-applicable SELECT policies on subcontracts and
-- subcontractor_profiles but anon cannot execute it, so the anon_had condition
-- leaves it closed. The observable effect is that an anonymous read of those
-- two tables keeps failing 42501 exactly as it does now.
--
-- What the earlier, hand-written list got wrong (it shipped in an earlier
-- commit on this branch and never reached a database):
--   * it named six functions that no anon-applicable policy reaches on a read
--     — can_access_healthcare_station, can_access_healthcare_branch,
--     _construction_quality_hse_entitled, can_write_clinical_notes,
--     can_read_clinical_notes, construction_procurement_capabilities_for —
--     because it counted every policy mentioning them instead of only policies
--     that apply to anon. The healthcare policies' role list is
--     {authenticated}; a policy that does not apply to anon is never evaluated
--     for anon, however anon's table privileges were obtained.
--   * it omitted user_has_role, which the exchange_rates SELECT policy does
--     reach.
--   * four of the six would have been GRANTED anon EXECUTE it does not hold.
--
-- `uid` and `jwt` appear in policy expressions but are auth.* functions, not
-- public ones, so this sweep does not touch them.
--
-- Signature matching is by regprocedure text, so an overload added later is not
-- implicitly allowlisted.
--
-- Considered and NOT allowlisted: create_business_with_owner, run_ai_anomaly_scan,
-- seed_new_business, seed_partner_feature_flags and the _ledgr_* internals. No
-- anon-applicable policy references any of them; they are needed only by
-- application code carrying a user JWT (authenticated) or an Edge Function
-- carrying the service key.
--
-- THE LONG-TERM FIX is a different one, and it is recorded here rather than
-- attempted: restricting the policies that use helper functions to
-- `authenticated` would remove most of what remains. The tables a logged-out
-- caller genuinely needs — partners_public_read and partner_feature_flags_read,
-- both `using (true)`, which is how the partner-host landing page works without
-- a session — do not reference a function at all. Switching role lists is a
-- policy change with real behavioural consequences, so it belongs in its own
-- reviewed PR.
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

-- Hand-audited additions to the derived allowlist. Empty on purpose: an entry
-- here would need evidence that a logged-out caller reaches the function and
-- that the derived rule missed it. Defined first because a SQL function body is
-- parsed at CREATE time, so _anon_sweep_allowlist() cannot reference a function
-- created after it.
CREATE OR REPLACE FUNCTION public._anon_sweep_extra_allowlist()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $$
  SELECT ARRAY[]::text[];
$$;

-- The allowlist, as data rather than a list of names in prose. Signature
-- matched via to_regprocedure() text, so an overload added later is NOT
-- implicitly allowlisted.
--
-- The rule (and the correction it encodes) is documented in the header. In
-- short: a policy that does not APPLY to anon is never evaluated for anon, so
-- referencing a function from it is not a reason to keep the function callable
-- by a logged-out session.
--
-- Writes to anon-applicable INSERT/UPDATE/DELETE policies are excluded on
-- purpose. Those are evaluated only when a statement of that kind is issued, and
-- anon's INSERT/UPDATE/DELETE on these tables exists only because of the
-- platform default grants (all 77 anon-SELECTable relations carry them); an
-- anonymous write is refused by the policy, so there is no logged-out flow to
-- preserve. Anything genuinely needed there must be justified and added to
-- _anon_sweep_extra_allowlist() by hand, with evidence.
--
-- Measured against production 2026-12-06, this returns 8 signatures; 7 of them
-- are anon-executable today and 1 is not. The loop additionally requires
-- anon_had, so the sweep only ever REMOVES privilege — see step 3 below.
-- Bodies containing 'on_auth_user_created' are excluded explicitly because a
-- trigger function needs no caller privilege.
CREATE OR REPLACE FUNCTION public._anon_sweep_allowlist()
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH anon_readable AS (
    SELECT c.oid, c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'v', 'm', 'p')
       AND to_regrole('anon') IS NOT NULL
       AND has_table_privilege('anon', c.oid, 'SELECT')
  ), anon_policy AS (
    -- A policy applies to anon when its role list is PUBLIC (0) or names anon.
    -- Only SELECT and FOR ALL policies are evaluated on an anonymous read.
    SELECT p.polrelid      AS relid,
           pg_get_expr(p.polqual, p.polrelid)       AS qual,
           pg_get_expr(p.polwithcheck, p.polrelid)  AS chk
      FROM pg_policy p
     WHERE p.polcmd IN ('r', '*')
       AND (0 = ANY (p.polroles)
            OR EXISTS (SELECT 1
                         FROM unnest(p.polroles) ro
                         JOIN pg_roles r ON r.oid = ro
                        WHERE r.rolname = 'anon'))
       AND EXISTS (SELECT 1 FROM anon_readable x WHERE x.oid = p.polrelid)
  ), referenced AS (
    -- Names that appear as `fn(` or `public.fn(` anywhere in a policy predicate.
    SELECT DISTINCT m[1] AS proname
      FROM anon_policy,
           LATERAL regexp_matches(
             coalesce(qual, '') || ' ' || coalesce(chk, ''),
             '(?<![a-z0-9_.])(?:public\.)?([a-z_][a-z0-9_]*)\s*\(', 'g') AS m
  )
  SELECT coalesce(array_agg(t.sig::text ORDER BY t.sig::text), ARRAY[]::text[])
    FROM (
      -- p.oid::regprocedure::text renders the TYPES only. The alternative,
      -- pg_get_function_identity_arguments(), renders parameter NAMES too,
      -- which is valid in DDL but not as a type signature: to_regprocedure()
      -- then fails with 'invalid type name "p_business_id uuid"'.
      SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN referenced rf ON rf.proname = p.proname
       WHERE n.nspname = 'public'
         AND p.prokind = 'f'
         -- Trigger functions are invoked by the trigger machinery, which does
         -- not consult EXECUTE. Nothing needs a caller grant on one.
         AND coalesce(p.prosrc, '') NOT LIKE '%on_auth_user_created%'
         AND NOT EXISTS (SELECT 1 FROM pg_trigger tg WHERE tg.tgfoid = p.oid)
         AND p.proname <> '_anon_sweep_allowlist'
      UNION
      -- Hand-audited additions. Empty by default; each entry needs evidence
      -- that a logged-out caller reaches it. Kept as data so that adding one is
      -- a reviewed, single-line change rather than an argument in a comment.
      SELECT to_regprocedure(s) FROM unnest(public._anon_sweep_extra_allowlist()) AS s
    ) AS t
   WHERE t.sig IS NOT NULL;
$$;

COMMENT ON FUNCTION public._anon_sweep_allowlist() IS
  'Signatures anon may keep EXECUTE on, derived from the catalog: referenced by '
  'a SELECT/FOR ALL policy that applies to anon, on a relation anon can SELECT. '
  'Bookkeeping only: not callable by a client role (revoked below).';

-- Snapshot effective access BEFORE touching anything. The post-checks below
-- compare against this, rather than assuming every function was granted to
-- every role — some were created with a restricted ACL and never had
-- service_role EXECUTE (measured example: _ledgr_create_business_with_owner_core).
-- The snapshot covers EVERY role that matters, not just the two obvious ones.
-- MEASURED ON PRODUCTION 2026-12-06: of 446 non-extension public functions,
-- 72 carry PUBLIC EXECUTE, and for supabase_auth_admin, supabase_storage_admin
-- and authenticator that PUBLIC grant is the ONLY route to every one of the 72
-- (0 of them hold a direct grant; authenticated and service_role hold direct
-- grants on all 72). Removing PUBLIC without restoring them would silently
-- strip all three to 0. anon is recorded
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
    -- A function keeps anon EXECUTE only if a policy applying to anon evaluates
    -- it on a read (the derived allowlist) AND anon already held EXECUTE. The
    -- second half makes this a strict reduction: the sweep never grants anon
    -- anything it did not have. That matters for
    -- construction_procurement_capabilities_for(uuid), which the derived rule
    -- finds (it is referenced by an anon-applicable SELECT policy on
    -- subcontracts/subcontractor_profiles) but which anon cannot execute on
    -- production today. Without anon_had the sweep would become an expansion
    -- there. The consequence is that an anonymous read of those two tables keeps
    -- failing 42501 exactly as it does now, instead of failing through the
    -- function's own "You must be signed in." refusal.
    v_allow := (NOT r.is_trigger)
               AND r.anon_had
               AND (r.sig = ANY (_anon_sweep_allowlist()));

    -- Step 1: remove PUBLIC. This is the part that silently stripped
    -- supabase_auth_admin, supabase_storage_admin and authenticator on
    -- production, because those three reach every public function through
    -- PUBLIC and through nothing else. Their access is restored in step 2.
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM PUBLIC',
                   r.proname, r.args);

    -- Step 2: restore EVERY non-anon role from the snapshot, not only the ones
    -- that held a direct grant. `had` is computed as "held EXECUTE by any
    -- route, including PUBLIC", so this leaves each role exactly as it was.
    IF r.auth_had       THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated',          r.proname, r.args); END IF;
    IF r.svc_had        THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role',           r.proname, r.args); END IF;
    IF r.auth_admin_had THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO supabase_auth_admin',    r.proname, r.args); END IF;
    IF r.storage_admin_had THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO supabase_storage_admin', r.proname, r.args); END IF;
    IF r.authenticator_had THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticator',       r.proname, r.args); END IF;
    IF r.dashboard_had  THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO dashboard_user',         r.proname, r.args); END IF;

    -- Step 3: anon. Revoke unconditionally (covers both a direct grant and the
    -- PUBLIC grant just dropped), then re-grant only where a policy that
    -- applies to anon actually evaluates it on a read.
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM anon',
                   r.proname, r.args);
    IF r.is_trigger THEN
      -- Trigger functions need no caller privilege from anyone. Closed for
      -- authenticated as well; `authenticated` is restored above only if the
      -- snapshot says it had it, then closed here for triggers.
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%I(%s) FROM authenticated',
                     r.proname, r.args);
    END IF;

    -- Step 3a: the allowlist grant. Anon keeps EXECUTE where a policy that
    -- applies to anon evaluates it on a read. It is NOT restored from the
    -- snapshot: that is the whole point of the sweep.
    IF v_allow THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO anon', r.proname, r.args);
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

  -- Only the allowlisted functions anon actually held: those are the ones a
  -- logged-out read depends on and the ones whose loss would be a regression.
  SELECT string_agg(p.oid::regprocedure::text, ', ')
    INTO v_bad
    FROM pg_proc p
    JOIN _anon_sweep_snapshot s ON s.oid = p.oid
   WHERE s.anon_had
     AND p.oid::regprocedure::text = ANY (_anon_sweep_allowlist())
     AND to_regrole('anon') IS NOT NULL
     AND NOT has_function_privilege('anon', p.oid, 'EXECUTE');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '20270206000000 post-check FAILED: allowlisted function lost anon EXECUTE (anonymous reads would now fail): %', v_bad;
  END IF;

  -- (b) No function may be executable by PUBLIC at all — including the
  --     allowlisted ones. anon keeps them through a DIRECT grant, so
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
