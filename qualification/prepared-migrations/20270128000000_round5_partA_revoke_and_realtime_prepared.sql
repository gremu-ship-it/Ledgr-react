-- ============================================================================
-- PREPARED — NOT APPLIED.  ROUND-5 PART A (principal approval 2026-12-04:
-- "approved in two parts, applied by me, not by you").  Recorded
-- 2026-12-04T15:40Z.  Applies when the release owner moves this file into
-- supabase/migrations/ inside an approved window.
--
-- PART A SCOPE (principal's words): revoke EXECUTE on find_user_by_email;
-- revoke privileges on the 15 production-only tables; remove the 4 patient
-- tables from the realtime publication.  The search_path pin on
-- log_table_change is PART B (separate file:
-- 20270128000100_round5_partB_log_table_change_search_path_prepared.sql).
-- This file SUPERSEDES and REPLACES:
--   * qualification/prepared-migrations/20270128000000_remove_phi_tables_from_realtime_publication.sql
--     (round-4 item-4 file — deleted per principal decision 2026-12-04; its
--     operation lives here verbatim as OP-3), and
--   * qualification/prepared-migrations/20270128000000_round5_prod_hardening_prepared.sql
--     (round-5 combined file — split into Part A + Part B per the approval.
--     Op-number mapping from the combined file: OP-1 (find_user_by_email
--     revoke) and OP-2 (15-table privilege revoke) live here unchanged as
--     OP-1/OP-2; the combined OP-4 (realtime publication) is renumbered OP-3
--     here; the combined OP-3 (search_path pin, CREATE OR REPLACE approach)
--     moves to Part B, re-implemented as ALTER FUNCTION ... SET search_path
--     per the principal's directive — the body is NOT rewritten).
--
-- PART-A PRECONDITION — COMPLETED ON PRODUCTION, READ-ONLY, 2026-12-04
-- (principal: "First confirm on production (read-only) that no function or
-- view references the 15 tables.").  Full scan of pg_proc.prosrc (ALL
-- schemas), all views/matviews (pg_get_viewdef), pg_policies (qual +
-- with_check), CHECK constraints, and rewrite rules against the 15 table
-- names with word-boundary matching, plus an FK/pg_depend census:
--   * app functions referencing the 15: NONE.
--   * views / material views (0 matviews; 28 user views): NONE.
--   * policies / check constraints / rules on any other object: NONE.
--   * foreign keys: ONLY internal to the 15 (bom_components→bom_versions→
--     boms; work_order_lines/production_runs/mrp_recommendations→work_orders;
--     production_run_lines→production_runs; mrp_recommendations→mrp_runs;
--     inpatient_daily_rounds→inpatient_admissions).  No inbound FKs from
--     outside the set.
--   * triggers ON the 15: NONE.  pg_depend (deptype i/a): only their own
--     indexes, constraints, policies, sequences, row types.
--   * single external hit: realtime.apply_rls (Supabase PLATFORM function,
--     realtime schema) mentions `subscriptions` — platform-internal RLS
--     handling executed with elevated privileges; unaffected by these
--     revokes.  Recorded, no action.
-- ⇒ OP-2's revokes break no known dependent object.  The migration's own
--   post-checks still abort the transaction on any unexpected state.
-- RE-CONFIRMED 2026-12-04 (Stage-1 item 1, fresh read-only prod scan):
--   identical results — single hit realtime.apply_rls (platform), 8 internal
--   FKs only, 0 external FKs, 0 triggers on the 15, 0 matviews, 15/15
--   present.  Record: qualification/round-6-review.md §1.2.
--
-- GUARANTEES: every op guarded (skips absent objects / already-target state);
-- each op has a rollback (commented) and a post-apply check that RAISEs on
-- mismatch; NO table, trigger, or function is dropped.  `supabase db push`
-- applies each migration in one transaction, so a failed post-check leaves
-- no partial state.
--
-- VALIDATION: the split files were executed end-to-end against local
-- embedded PostgreSQL 17.10 reproducing the prod shapes —
-- qualification/artifacts/r5-round5b-validation.mjs +
-- R5-round5b-validation.log (23/23 PASS, incl. pre-shape verification, post-
-- state assertions, Part B body byte-identity, idempotent re-apply, and
-- rollback restoration with Part B = RESET).  The superseded combined file
-- had its own harness: qualification/artifacts/
-- r5-prepared-migration-validation.mjs + R5-prepared-migration-validation.log
-- (14/14 PASS).  Production/staging untouched to date.
-- ============================================================================

-- ============================================================================
-- OP-1 — revoke EXECUTE on find_user_by_email from PUBLIC, anon, authenticated
-- (postgres and service_role kept).  The authenticated revoke is included
-- because round-5 §2a proved ZERO callers (no src/ or Edge-Function reference,
-- no pg_proc.prosrc match in any schema).  Guarded: skipped when the function
-- is absent or already locked.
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
  -- unnest, not string LIKE (aclitem[] text is brace-wrapped, so '={%' never
  -- matches; validated locally 2026-12-04).  proacl NULL means the default
  -- ACL (PUBLIC implicitly executable) → not locked.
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

-- OP-1 ROLLBACK (commented — manual only): restores the exact ACL observed
-- 2026-12-04 {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
-- GRANT EXECUTE ON FUNCTION public.find_user_by_email(text) TO PUBLIC, anon, authenticated;

-- ============================================================================
-- OP-2 — revoke ALL privileges on the 15 production-only tables from anon and
-- authenticated.  Guarded per table (absent → skip).  No data touched, no
-- table dropped.  The 2 inpatient PHI tables' tenant-broken RLS POLICY is
-- NOT changed here (principal decision 2026-12-04: "R4-F3: no policy
-- change") — revoking role grants removes anon/authenticated access regardless
-- of the policy; the policy reshape stays a separate, later decision.
-- Precondition (reference scan): satisfied — see header.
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

-- OP-2 ROLLBACK (commented — manual only): restores the observed 2026-12-04
-- grants — the 11 tables below carried SELECT,INSERT,UPDATE,DELETE,REFERENCES,
-- TRIGGER for BOTH roles; the 4 unlisted tables (audit_20260927_sent_to_paid,
-- partner_staff, subscriptions, usage_counters) carried NO anon/authenticated
-- grants (nothing to restore).
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.boms                TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.bom_versions         TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.bom_components       TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.inpatient_admissions TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.inpatient_daily_rounds TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.mrp_recommendations  TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.mrp_runs             TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.production_runs      TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.production_run_lines TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.work_orders          TO anon, authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER ON TABLE public.work_order_lines     TO anon, authenticated;

-- ============================================================================
-- OP-3 — remove the four patient-data tables from supabase_realtime
-- (round-4 item-4 operation, verbatim intent; round-4 prepared file deleted
-- per principal decision — this is now its only home).  Guarded, idempotent.
-- Degradation after apply: healthcare stations lose live cache invalidation
-- for these tables and fall back to refetch/poll cadence (20 s poll); no
-- screen breaks.  MedicalInventoryStation unaffected.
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
      RAISE NOTICE 'op3: dropped % from supabase_realtime', t;
    ELSE
      RAISE NOTICE 'op3: % not in supabase_realtime; nothing to do', t;
    END IF;
  END LOOP;

  -- Post-apply check (OP-3)
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
      AND tablename IN ('patient_visits', 'prescriptions', 'lab_orders', 'radiology_orders')
  ) THEN
    RAISE EXCEPTION 'op3 post-check FAILED: a patient table is still published to supabase_realtime';
  END IF;
  NOTIFY pgrst, 'reload schema';
  RAISE NOTICE 'op3: publication clean of the four patient tables; PostgREST reload notified';
END
$$;

-- OP-3 ROLLBACK (commented — manual only):
-- ALTER PUBLICATION supabase_realtime ADD TABLE public.patient_visits, public.prescriptions, public.lab_orders, public.radiology_orders;
-- (guard: check pg_publication_tables first; ADD TABLE errors on existing members)
-- NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- END OF PART A.  Nothing in this file has been executed against production
-- or staging as of 2026-12-04T15:40Z.  Apply order when approved:
-- Part A (this file) → Part B (search_path pin) → [later] adoption migration
-- → [later] drop-15 migration.
-- ============================================================================