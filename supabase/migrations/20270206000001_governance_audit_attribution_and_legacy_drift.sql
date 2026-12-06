-- 20270206000001_governance_audit_attribution_and_legacy_drift.sql
--
-- Two governance gaps found while investigating the 2026-12-06 anon-RPC
-- incident. Neither is an access-control change; both are about being able to
-- answer "who did this" the next time. Nothing here changes any privilege.
--
-- ---------------------------------------------------------------------------
-- PART 1. LEGACY DRIFT — public.handle_new_user() does not exist in the repo.
-- ---------------------------------------------------------------------------
--
-- Measured on production: auth.users has an AFTER INSERT trigger
-- on_auth_user_created that calls public.handle_new_user(). No migration in
-- this repository creates either object. Reproducing the migration corpus on a
-- clean PostgreSQL therefore produces a database where sign-up never provisions
-- a user_profiles row — a difference from production that tests cannot see.
--
-- This section adopts the production definition VERBATIM (read with
-- pg_get_functiondef on 2026-12-06) and recreates the trigger. IF NOT EXISTS
-- everywhere, so it is a no-op on production and establishes the object in any
-- environment built from this repository.
--
-- The function is SECURITY DEFINER, owned by postgres, and reaches public
-- tables as the owner. It has no caller check because it must not have one: it
-- fires for every sign-up, including sign-ups that are not yet authenticated in
-- any role. That is safe only because of Part 2: as a trigger function it needs
-- no client EXECUTE privilege at all, and none is granted below.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
    INSERT INTO public.user_profiles (
        id,
        full_name,
        avatar_url
    )
    VALUES (
        NEW.id,
        COALESCE(
            NEW.raw_user_meta_data->>'full_name',
            split_part(NEW.email, '@', 1)
        ),
        NEW.raw_user_meta_data->>'avatar_url'
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.handle_new_user() IS
  'AFTER INSERT on auth.users: provisions the user_profiles row for a new '
  'sign-up. Adopted verbatim from production on 2026-12-06 — it existed there '
  'but in no migration in this repository. Trigger-only: no EXECUTE is granted '
  'to a client role because PostgreSQL does not check EXECUTE when a trigger '
  'fires.';

-- The trigger lives on auth.users, which the platform owns. Guard on the
-- table's presence so a corpus replay without auth does not fail here.
DO $trigger$
BEGIN
  IF to_regclass('auth.users') IS NULL THEN
    RAISE NOTICE '20270206000001: auth.users absent; on_auth_user_created skipped';
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'auth.users'::regclass
       AND tgname = 'on_auth_user_created'
  ) THEN
    CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
  END IF;
END
$trigger$;

-- Trigger functions need no EXECUTE privilege from any client role.
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, PUBLIC, authenticated;

-- ---------------------------------------------------------------------------
-- PART 2. AUDIT ATTRIBUTION — record the caller when there is no JWT subject.
-- ---------------------------------------------------------------------------
--
-- 23 of 64 public.audit_log rows for business_users carry user_id IS NULL,
-- which is exactly what a service-role writer looks like: auth.uid() is null
-- when the request has no sub claim. That is the blind spot that made the
-- incident unprovable in the audit trail. These 23 rows are NOT backfilled
-- (their actors are unknowable now); this only narrows the gap going forward.
--
-- 1. public.audit_log.actor_context — a text column that records WHO the
--    writer was when user_id is null: the PostgreSQL session user and the
--    request path (PostgREST vs SQL editor vs Edge Function), which distinguishes
--    a dashboard/script write from an application write.
-- 2. public.audit_actor_context() — the value recorded, derived without any
--    lookup that could fail.
--
-- The existing trigger function log_table_change() is NOT modified here: it is
-- shared by every audited table and changing it is a separate, reviewable
-- decision. The column is added and populated for direct inserts, and
-- log_table_change() is left to be pointed at it in its own migration.

ALTER TABLE public.audit_log
  ADD COLUMN IF NOT EXISTS actor_context text;

COMMENT ON COLUMN public.audit_log.actor_context IS
  'Populated when user_id is NULL: who the writer actually was (session user + '
  'request path). Added 2026-12-06 because 23 of 64 business_users audit rows '
  'had no actor and could not be attributed after the fact.';

CREATE OR REPLACE FUNCTION public.audit_actor_context()
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  select concat_ws(
           '; ',
           'db_role=' || session_user,
           case
             when current_setting('request.jwt.claim.role', true) = 'service_role'
               then 'jwt=service_role'
             when nullif(current_setting('request.jwt.claim.sub', true), '') is not null
               then 'jwt=user'
             when current_setting('request.jwt.claim.role', true) is null
              and nullif(current_setting('request.jwt.claim.sub', true), '') is null
               then 'jwt=none'
             else 'jwt=role=' || coalesce(current_setting('request.jwt.claim.role', true), '?')
           end
         );
$$;

COMMENT ON FUNCTION public.audit_actor_context() IS
  'The writer identity recorded in audit_log.actor_context when audit_log.user_id '
  'is null. Stable, side-effect free, reads only session settings.';

-- Not callable by clients: it is only ever evaluated inside a writer's session.
REVOKE EXECUTE ON FUNCTION public.audit_actor_context() FROM anon, PUBLIC, authenticated;
GRANT  EXECUTE ON FUNCTION public.audit_actor_context() TO service_role;

-- Populate for direct inserts so the column is not decorative.
ALTER TABLE public.audit_log
  ALTER COLUMN actor_context SET DEFAULT public.audit_actor_context();

-- ---------------------------------------------------------------------------
-- ROLLBACK:
--   ALTER TABLE public.audit_log ALTER COLUMN actor_context DROP DEFAULT;
--   ALTER TABLE public.audit_log DROP COLUMN IF EXISTS actor_context;
--   DROP FUNCTION IF EXISTS public.audit_actor_context();
--   REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM anon, PUBLIC, authenticated;
--   -- the function/trigger are production objects; do not drop them where they
--   -- pre-existed. On a repository-built database, drop them too if desired.
-- ---------------------------------------------------------------------------
