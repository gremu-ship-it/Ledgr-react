-- 20270219000000_one_log_manual_audit_event.sql
--
-- WHY
--
-- Production carries TWO overloads of log_manual_audit_event that share every
-- parameter name and differ only in the type of p_resource_id:
--
--   log_manual_audit_event(uuid,text,text,text,text,jsonb,jsonb,text)   text
--   log_manual_audit_event(uuid,text,text,uuid,text,jsonb,jsonb,text)   uuid
--
-- The repository has never created the uuid one. It is not in the base schema,
-- it is not in any migration; the migrations that mention it only DROP and
-- GRANT it. Meanwhile 20260815000000 drops the text one and re-creates it,
-- which is when the overlap was born.
--
-- MEASURED RESOLUTION (PostgreSQL 17.10, both overloads installed, one table
-- with audit_log.resource_id as uuid):
--
--   named notation, untyped literals     -> text overload  -> 42804
--   named notation, p_resource_id::text  -> text overload  -> 42804
--   named notation, p_resource_id::uuid  -> uuid overload  -> ok
--   positional, all untyped literals     -> text overload  -> 42804
--   malformed id, untyped                -> text overload  -> 42804
--
-- The rule is pg_type.typcategory and typispreferred, not "a string cannot bind
-- to uuid": `text` is the PREFERRED type of string category S, so an unknown
-- literal is resolved to text before candidate selection and the text overload
-- matches exactly while the uuid one does not. `uuid` is category U and cannot
-- absorb it. The same reason means `f(varchar)` beat `f(uuid)` in the probe, and
-- `p_business_id` binds to uuid only because exactly one candidate remains.
--
-- SCOPE OF THAT EVIDENCE: it was measured in PostgreSQL 17.10 through a direct
-- SQL connection, NOT through PostgREST. Named notation with untyped literals is
-- the call shape PostgREST generates, and the resolver it reaches is PostgreSQL's
-- own resolution, so the mechanism carries over — but the end-to-end path
-- (supabase-js -> PostgREST -> Postgres) has not been exercised here. It must be
-- confirmed through the running application after deploy, not inferred from this
-- migration.
--
-- Consequence: an untyped literal CAN bind to a uuid parameter — p_business_id
-- proves it — but with both overloads present, no untyped input can ever reach
-- the uuid overload. Every caller sends JSON strings, so every caller lands on
-- the text overload, and every one of them fails: the column is uuid there and
-- the body writes p_resource_id straight into it.
--
-- WHAT THIS DOES
--
-- ONE function. Built from the effective body (20261220000000), keeping PII
-- redaction, the request IP, the user email, the hash chain and the
-- can_write_business_data tenant check — and adding the id validation, so a
-- malformed identifier is refused with 22023 in words rather than surfacing a
-- driver-level 22P02.
--
-- It keeps p_resource_id text on purpose: that is what the client sends, and it
-- keeps the text overload's identity so this is a body change rather than a new
-- function appearing beside the old one. The validated uuid is what gets
-- written.
--
-- The hash still takes the raw text, so every hash already computed keeps
-- verifying. audit_chain_hash is text-parameterised, and an existing row's
-- entry_hash was built from the text the caller sent.
--
-- THE PRODUCTION-ONLY OVERLOAD IS DROPPED IN THE SAME MIGRATION, GUARDED. A
-- repository-built database has never had it, so the drop must not fail there.
--
-- GRANTS: EXECUTE for authenticated and service_role only, stated here rather
-- than inherited, and re-stated in the self-check at the bottom.
--
-- WHY THE SIGNATURE DOES NOT CHANGE THE GENERATED TYPES
--
-- database.generated.ts already declares log_manual_audit_event with a text
-- p_resource_id, so the shape the client compiles against is unchanged.

begin;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Drop the production-only uuid overload, only where it exists.
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  -- Refuse to proceed if the drop would leave no function at all: that would
  -- mean this ran somewhere the text overload was never created, and silently
  -- deleting the only definition would turn a no-op into an outage.
  IF to_regprocedure('public.log_manual_audit_event(uuid,text,text,text,text,jsonb,jsonb,text)') IS NULL THEN
    RAISE EXCEPTION 'log_manual_audit_event(text,...) is missing; refusing to drop the uuid overload'
      USING ERRCODE = 'P0002';
  END IF;

  IF to_regprocedure('public.log_manual_audit_event(uuid,text,text,uuid,text,jsonb,jsonb,text)') IS NOT NULL THEN
    DROP FUNCTION public.log_manual_audit_event(uuid, text, text, uuid, text, jsonb, jsonb, text);
    RAISE NOTICE 'dropped the production-only uuid overload of log_manual_audit_event';
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. The one definition.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.log_manual_audit_event(
  p_business_id uuid,
  p_event_type text,
  p_resource_type text,
  p_resource_id text,
  p_resource_ref text DEFAULT NULL,
  p_old_values jsonb DEFAULT NULL,
  p_new_values jsonb DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_email text;
  v_now timestamptz := now();
  v_prev text;
  v_hash text;
  v_resource_id uuid;
  v_old_values jsonb := public._redact_audit_pii(p_old_values);
  v_new_values jsonb := public._redact_audit_pii(p_new_values);
  v_ip inet := public._audit_request_ip();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING errcode = '42501';
  END IF;
  IF NOT public.can_write_business_data(p_business_id) THEN
    RAISE EXCEPTION 'You do not have permission to write audit entries for this business.'
      USING errcode = '42501';
  END IF;

  -- audit_log.resource_id is uuid on production and text in this repository.
  -- Validate once, in words: a malformed id must not surface as a driver-level
  -- 22P02, and it must not enter the chain, which is hashed over the raw text so
  -- existing hashes keep verifying. Assigning the uuid into a text column is a
  -- valid assignment cast, so one expression serves both shapes.
  BEGIN
    v_resource_id := nullif(btrim(p_resource_id), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'The resource id must be a valid identifier.' USING ERRCODE = '22023';
  END;

  SELECT email INTO v_email FROM auth.users WHERE id = v_user_id;
  SELECT entry_hash INTO v_prev
    FROM public.audit_log
   WHERE business_id = p_business_id
   ORDER BY id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, p_business_id, v_user_id, v_now, p_event_type, p_resource_type,
    p_resource_id, p_resource_ref, v_old_values, v_new_values, p_notes
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    p_business_id, v_user_id, v_email, p_event_type, p_resource_type,
    v_resource_id, p_resource_ref, v_old_values, v_new_values, p_notes,
    v_now, v_ip, v_prev, v_hash
  );
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Grants, stated rather than inherited.
-- ─────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.log_manual_audit_event(uuid, text, text, text, text, jsonb, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_manual_audit_event(uuid, text, text, text, text, jsonb, jsonb, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.log_manual_audit_event(uuid, text, text, text, text, jsonb, jsonb, text) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Post-check: the two facts this migration exists to establish.
--
-- These run inside the transaction, so a migration that produced two overloads
-- or the wrong grants rolls back rather than being found later.
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_count integer;
  v_uuid_oid oid;
  v_text_oid oid;
  v_anon boolean;
  v_auth boolean;
  v_service boolean;
BEGIN
  SELECT count(*) INTO v_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'log_manual_audit_event';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'log_manual_audit_event has % definitions; exactly one is allowed', v_count
      USING ERRCODE = 'P0001';
  END IF;

  v_text_oid := to_regprocedure('public.log_manual_audit_event(uuid,text,text,text,text,jsonb,jsonb,text)');
  v_uuid_oid := to_regprocedure('public.log_manual_audit_event(uuid,text,text,uuid,text,jsonb,jsonb,text)');

  IF v_text_oid IS NULL THEN
    RAISE EXCEPTION 'the surviving overload is not log_manual_audit_event(text,...)' USING ERRCODE = 'P0001';
  END IF;
  IF v_uuid_oid IS NOT NULL THEN
    RAISE EXCEPTION 'the uuid overload of log_manual_audit_event still exists' USING ERRCODE = 'P0001';
  END IF;

  v_anon := has_function_privilege('anon', v_text_oid, 'EXECUTE');
  v_auth := has_function_privilege('authenticated', v_text_oid, 'EXECUTE');
  v_service := has_function_privilege('service_role', v_text_oid, 'EXECUTE');

  IF v_anon OR NOT v_auth OR NOT v_service THEN
    RAISE EXCEPTION 'log_manual_audit_event grants are wrong: anon=% authenticated=% service_role=%',
      v_anon, v_auth, v_service
      USING ERRCODE = 'P0001';
  END IF;
END $$;

commit;
