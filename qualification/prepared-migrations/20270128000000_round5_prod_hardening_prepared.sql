-- ============================================================================
-- PREPARED — NOT APPLIED.  Round-5 directive item 3 (prepared 2026-12-04,
-- recorded 2026-12-04T15:05:36Z in qualification/round-5-review.md §3).
--
-- STATUS: awaiting principal approval.  "No production or staging writes
-- until I approve the migration in item 3."  This file lives in
-- qualification/prepared-migrations/ — deliberately OUTSIDE
-- supabase/migrations/ — so no `supabase db push` / Deploy run can apply it.
-- Applying it = release-owner action: move this file into
-- supabase/migrations/ within an approved window (staging applies on the next
-- push to main; production on the next v* tag / workflow_dispatch).
--
-- SUPERSESSION: this file supersedes
--   qualification/prepared-migrations/20270128000000_remove_phi_tables_from_realtime_publication.sql
-- (round-4 item 4).  That round-4 operation is included here verbatim as
-- OP-4.  Do not move BOTH files into the push path: every op is guarded, so
-- a double-apply is safe (second run notices and no-ops), but redundant.
--
-- GUARANTEES requested by the principal:
--   * one migration;
--   * every statement guarded — does nothing where the object is absent or
--     already in the target state;
--   * a rollback and a post-apply check for each operation;
--   * NO table, trigger, or function is dropped.  (OP-3 uses
--     CREATE OR REPLACE FUNCTION — the standard, non-dropping way to add a
--     SET search_path clause; the function keeps its OID and its 16 attached
--     triggers.)
--
-- EVIDENCE BASIS (round-4 doc §3 + round-5 §2, all read-only, 2026-12-04):
--   OP-1  find_user_by_email ACL was {=X/postgres, postgres, anon,
--         authenticated, service_role} — PUBLIC included.  Round-5 §2a:
--         ZERO callers (src/, supabase/functions/, and a full pg_proc prosrc
--         scan) ⇒ per the directive's parenthetical, the authenticated revoke
--         is INCLUDED.  postgres and service_role keeps are untouched.
--   OP-2  15 prod-only tables (none repo-created, none referenced by src/).
--         11 carried anon+authenticated SELECT,INSERT,UPDATE,DELETE,
--         REFERENCES,TRIGGER; 4 (audit_20260927_sent_to_paid, partner_staff,
--         subscriptions, usage_counters) carried NO anon/authenticated
--         grants (revoke is a verified no-op there).  The 2 inpatient PHI
--         tables hold 1 demo row each (business "Demo Health", created
--         2026-11-28T13:19:48.8Z) under a tenant-isolation-broken policy
--         (R4-F3) — revoking role grants does NOT fix the policy itself;
--         that reshape remains a separate, principal-decided change.
--   OP-3  log_table_change() is SECURITY DEFINER with proconfig NULL
--         (search_path unpinned — R4-F2).  Body reproduced VERBATIM from
--         pg_get_functiondef (2026-12-04 live read; CRLF normalized to LF,
--         semantically identical); only the SET search_path clause is added.
--   OP-4  supabase_realtime publishes 7 tables in both clouds (all replica
--         identity DEFAULT); 4 hold patient data (round-4 §4).
--
-- TRANSACTION NOTE: `supabase db push` applies each migration in one
-- transaction; every post-apply check RAISEs EXCEPTION on mismatch, which
-- aborts the whole migration and leaves no partial state.
-- ============================================================================

-- ============================================================================
-- OP-1 — revoke EXECUTE on find_user_by_email from PUBLIC, anon, authenticated
-- (postgres and service_role untouched).  Guarded: skipped when the function
-- is absent or already carries no PUBLIC/anon/authenticated EXECUTE.
-- ============================================================================
DO $$
DECLARE
  v_oid    oid;
  v_acl    text;
  v_public boolean;
BEGIN
  SELECT p.oid INTO v_oid
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'find_user_by_email'
  LIMIT 1;

  IF v_oid IS NULL THEN
    RAISE NOTICE 'op1: public.find_user_by_email absent; nothing to do';
    RETURN;
  END IF;

  -- Already-locked check, position-independent: PUBLIC's entry in an aclitem[]
  -- renders as '=X/postgres' (empty grantor) at ANY position — tested via
  -- unnest, not string LIKE (the aclitem[] text is brace-wrapped, so
  -- '={%' never matches; validated locally 2026-12-04).  proacl NULL means
  -- the default ACL (PUBLIC implicitly executable) → not locked.
  SELECT p.proacl::text,
         EXISTS (SELECT 1 FROM unnest(p.proacl) a WHERE a::text LIKE '=%')
    INTO v_acl, v_public
  FROM pg_proc p WHERE p.oid = v_oid;

  IF v_acl IS NOT NULL
     AND NOT v_public
     AND v_acl NOT LIKE '%anon=%'
     AND v_acl NOT LIKE '%authenticated=%'
     AND NOT has_function_privilege('anon', v_oid, 'EXECUTE')
     AND NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE NOTICE 'op1: find_user_by_email already locked to postgres/service_role; nothing to do';
    RETURN;
  END IF;

  REVOKE EXECUTE ON FUNCTION public.find_user_by_email(text) FROM PUBLIC, anon, authenticated;

  -- Post-apply check (OP-1)
  SELECT p.proacl::text,
         EXISTS (SELECT 1 FROM unnest(p.proacl) a WHERE a::text LIKE '=%')
    INTO v_acl, v_public
  FROM pg_proc p WHERE p.oid = v_oid;
  IF has_function_privilege('anon', v_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR v_public
     OR v_acl IS NULL THEN
    RAISE EXCEPTION 'op1 post-check FAILED: find_user_by_email still executable by anon/authenticated/PUBLIC (acl=%)', v_acl;
  END IF;
  IF NOT has_function_privilege('postgres', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'op1 post-check FAILED: postgres lost EXECUTE (unexpected)';
  END IF;
  RAISE NOTICE 'op1: EXECUTE revoked from PUBLIC/anon/authenticated; postgres+service_role intact (acl=%)', v_acl;
END
$$;

-- OP-1 ROLLBACK (commented — execute manually only if the principal reverses):
--   restores the exact ACL observed 2026-12-04
--   {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
-- GRANT EXECUTE ON FUNCTION public.find_user_by_email(text) TO PUBLIC, anon, authenticated;
-- -- post-rollback check:
-- DO $$ ... assert has_function_privilege('anon', 'public.find_user_by_email(text)', 'EXECUTE')
--             AND has_function_privilege('authenticated', ...) ... ELSE RAISE EXCEPTION ... $$;

-- ============================================================================
-- OP-2 — revoke ALL privileges on the 15 production-only tables from anon and
-- authenticated.  Guarded per table: skipped when absent.  No data is touched,
-- no table is dropped; RLS policies are untouched (separate decision).
-- ============================================================================
DO $$
DECLARE
  t    text;
  tabs text[] := ARRAY[
    'audit_20260927_sent_to_paid', 'boms', 'bom_versions', 'bom_components',
    'inpatient_admissions', 'inpatient_daily_rounds', 'mrp_recommendations',
    'mrp_runs', 'partner_staff', 'production_runs', 'production_run_lines',
    'subscriptions', 'usage_counters', 'work_orders', 'work_order_lines'
  ];
BEGIN
  FOREACH t IN ARRAY tabs LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE NOTICE 'op2: public.% absent; nothing to do', t;
      CONTINUE;
    END IF;

    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);

    -- Post-apply check (OP-2): none of the six privilege types survives for
    -- either role.
    IF has_table_privilege('anon', 'public.' || t, 'SELECT')
       OR has_table_privilege('anon', 'public.' || t, 'INSERT')
       OR has_table_privilege('anon', 'public.' || t, 'UPDATE')
       OR has_table_privilege('anon', 'public.' || t, 'DELETE')
       OR has_table_privilege('anon', 'public.' || t, 'TRIGGER')
       OR has_table_privilege('anon', 'public.' || t, 'REFERENCES')
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       OR has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       OR has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
       OR has_table_privilege('authenticated', 'public.' || t, 'DELETE')
       OR has_table_privilege('authenticated', 'public.' || t, 'TRIGGER')
       OR has_table_privilege('authenticated', 'public.' || t, 'REFERENCES') THEN
      RAISE EXCEPTION 'op2 post-check FAILED: public.% still grants privileges to anon/authenticated', t;
    END IF;
    RAISE NOTICE 'op2: revoked ALL on public.% from anon/authenticated (post-check clean)', t;
  END LOOP;
END
$$;

-- OP-2 ROLLBACK (commented — execute manually only if the principal reverses):
-- restores the observed 2026-12-04 grants: the 11 listed tables had
-- SELECT,INSERT,UPDATE,DELETE,REFERENCES,TRIGGER for BOTH roles; the 4
-- unlisted tables had NO anon/authenticated grants (nothing to restore).
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.boms              TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.bom_versions       TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.bom_components     TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.inpatient_admissions TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.inpatient_daily_rounds TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.mrp_recommendations  TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.mrp_runs           TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.production_runs    TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.production_run_lines TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.work_orders        TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.work_order_lines   TO anon, authenticated;
-- -- post-rollback check: per table, has_table_privilege('anon', t, 'SELECT') must be true again.

-- ============================================================================
-- OP-3 — pin search_path on log_table_change() (R4-F2).  CREATE OR REPLACE
-- with the VERBATIM live body + SET search_path = public, pg_catalog.  The
-- function is not dropped: OID and all 16 attached triggers survive.
-- Guarded: skipped when absent or already pinned to public, pg_catalog.
-- Behaviour note: the body's unqualified `audit_log` reference resolves to
-- public under both the old default search_path ("$user",public — no schema
-- named postgres exists for the definer) and the new pinned one, so the pin
-- changes resolution safety, not semantics.  extensions.digest and auth.uid()
-- are already schema-qualified in the body.
-- ============================================================================
DO $$
DECLARE
  v_pinned boolean;
BEGIN
  IF to_regprocedure('public.log_table_change()') IS NULL THEN
    RAISE NOTICE 'op3: public.log_table_change() absent; nothing to do';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'public.log_table_change()'::regprocedure
      AND EXISTS (
        SELECT 1 FROM unnest(p.proconfig) cfg
        WHERE cfg LIKE 'search_path=%'
          AND cfg = 'search_path=public, pg_catalog'
      )
  ) INTO v_pinned;

  IF v_pinned THEN
    RAISE NOTICE 'op3: log_table_change already pinned to public, pg_catalog; nothing to do';
    RETURN;
  END IF;

  CREATE OR REPLACE FUNCTION public.log_table_change()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_catalog
  AS $fn$
DECLARE
  v_old          jsonb    := NULL;
  v_new          jsonb    := NULL;
  v_resource_id  uuid     := NULL;
  v_business_id  uuid     := NULL;
  v_resource_ref text     := NULL;
  v_changed      text[]   := NULL;
  v_prev_hash    text     := NULL;
  v_entry_hash   text;
  v_now          timestamptz := now();
  v_ip           text;
  v_session_id   text;
  v_user_agent   text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new         := to_jsonb(NEW);
    v_resource_id := (NEW).id;
  ELSIF TG_OP = 'UPDATE' THEN
    v_old         := to_jsonb(OLD);
    v_new         := to_jsonb(NEW);
    v_resource_id := (NEW).id;

    SELECT array_agg(key)
    INTO v_changed
    FROM (
      SELECT key
      FROM jsonb_each(v_new)
      WHERE v_new->key IS DISTINCT FROM v_old->key
    ) t;

  ELSIF TG_OP = 'DELETE' THEN
    v_old         := to_jsonb(OLD);
    v_resource_id := (OLD).id;
  END IF;

  -- businesses is the one table where the row IS the business,
  -- rather than belonging to one via a business_id FK.
  IF TG_TABLE_NAME = 'businesses' THEN
    v_business_id := COALESCE((NEW).id, (OLD).id);
  ELSE
    v_business_id := COALESCE((NEW).business_id, (OLD).business_id);
  END IF;

  v_resource_ref := COALESCE(
    v_new->>'invoice_number',
    v_new->>'entry_number',
    v_new->>'expense_number',
    v_new->>'run_number',
    v_new->>'transfer_number',
    v_new->>'asset_number',
    v_new->>'name',
    v_old->>'invoice_number',
    v_old->>'entry_number',
    v_old->>'expense_number',
    v_old->>'run_number',
    v_old->>'transfer_number',
    v_old->>'asset_number',
    v_old->>'name'
  );

  v_ip         := NULLIF(current_setting('app.client_ip', true), '');
  v_session_id := NULLIF(current_setting('app.session_id', true), '');
  v_user_agent := NULLIF(current_setting('app.user_agent', true), '');

  SELECT entry_hash INTO v_prev_hash
  FROM audit_log
  WHERE business_id   = v_business_id
    AND resource_type = TG_TABLE_NAME
  ORDER BY occurred_at DESC, id DESC
  LIMIT 1;

  v_entry_hash := encode(
    extensions.digest(
      COALESCE(v_prev_hash, 'GENESIS') ||
      '|' || COALESCE(v_resource_id::text, '') ||
      '|' || TG_OP ||
      '|' || COALESCE(v_new::text, '') ||
      '|' || v_now::text,
      'sha256'
    ),
    'hex'
  );

  INSERT INTO audit_log (
    business_id, user_id, event_type, resource_type,
    resource_id, resource_ref, old_values, new_values,
    changed_fields, occurred_at, entry_hash, prev_hash,
    ip_address, session_id, user_agent
  ) VALUES (
    v_business_id,
    auth.uid(),
    TG_OP,
    TG_TABLE_NAME,
    v_resource_id,
    v_resource_ref,
    v_old,
    v_new,
    v_changed,
    v_now,
    v_entry_hash,
    v_prev_hash,
    v_ip::inet,
    v_session_id,
    v_user_agent
  );

  RETURN COALESCE(NEW, OLD);
END;
$fn$;

  -- Post-apply check (OP-3)
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'public.log_table_change()'::regprocedure
      AND EXISTS (
        SELECT 1 FROM unnest(p.proconfig) cfg
        WHERE cfg LIKE 'search_path=%'
      )
  ) THEN
    RAISE EXCEPTION 'op3 post-check FAILED: log_table_change still has no search_path pin';
  END IF;
  IF (SELECT count(*)
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal
        AND p.proname = 'log_table_change'
        AND p.pronamespace = 'public'::regnamespace) = 0 THEN
    RAISE EXCEPTION 'op3 post-check FAILED: expected attached triggers on log_table_change but found none';
  END IF;
  RAISE NOTICE 'op3: log_table_change search_path pinned; attached triggers intact';
END
$$;

-- OP-3 ROLLBACK (commented — execute manually only if the principal reverses;
-- NOTE this restores the vulnerable unpinned state):
--   CREATE OR REPLACE FUNCTION public.log_table_change() RETURNS trigger
--   LANGUAGE plpgsql SECURITY DEFINER AS $fn$ <same verbatim body> $fn$;
--   -- post-rollback check: proconfig IS NULL OR no entry LIKE 'search_path=%'.

-- ============================================================================
-- OP-4 — remove the four patient-data tables from supabase_realtime
-- (round-4 item 4 operation, verbatim intent).  Guarded and idempotent.
-- Degradation after apply (round-4 §4): the healthcare stations lose live
-- cache invalidation for these tables and fall back to their normal
-- refetch/poll cadence (HealthcareWorkspacePage has a 20 s poll); no screen
-- breaks.  MedicalInventoryStation is unaffected.
-- ============================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_visits', 'prescriptions', 'lab_orders', 'radiology_orders']
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
      RAISE NOTICE 'op4: dropped % from supabase_realtime', t;
    ELSE
      RAISE NOTICE 'op4: % not in supabase_realtime; nothing to do', t;
    END IF;
  END LOOP;

  -- Post-apply check (OP-4)
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
      AND tablename IN ('patient_visits', 'prescriptions', 'lab_orders', 'radiology_orders')
  ) THEN
    RAISE EXCEPTION 'op4 post-check FAILED: a patient table is still published to supabase_realtime';
  END IF;
  NOTIFY pgrst, 'reload schema';
  RAISE NOTICE 'op4: publication clean of the four patient tables; PostgREST reload notified';
END
$$;

-- OP-4 ROLLBACK (commented — execute manually only if the principal reverses):
-- ALTER PUBLICATION supabase_realtime ADD TABLE public.patient_visits, public.prescriptions, public.lab_orders, public.radiology_orders;
-- (guard: ADD TABLE errors if already a member — check pg_publication_tables first, add only the absent ones)
-- NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- END OF PREPARED MIGRATION.  Nothing above this line has been executed
-- against production or staging as of 2026-12-04T15:05:36Z.
-- ============================================================================