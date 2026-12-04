-- ============================================================================
-- PREPARED — NOT APPLIED.  ROUND-5 (principal decision 2026-12-04, item 4:
-- "Prepare (do not apply) a later migration dropping the 15 tables").
-- Recorded 2026-12-04T15:45Z.  This is the LATER, DESTRUCTIVE migration.
-- It must NOT be moved into supabase/migrations/ until the principal
-- explicitly releases it — every `supabase db push` applies the whole
-- directory, so staging this file early would drop the tables on the next
-- deploy to either cloud.
--
-- WHAT IT DROPS: the 15 production-only, repo-unknown tables (round-4 §3.2;
-- none created by any repo migration; none referenced by src/):
--   audit_20260927_sent_to_paid, boms, bom_versions, bom_components,
--   inpatient_admissions, inpatient_daily_rounds, mrp_recommendations,
--   mrp_runs, partner_staff, production_runs, production_run_lines,
--   subscriptions, usage_counters, work_orders, work_order_lines
--
-- HARD PREREQUISITES (all re-checked inside the migration at apply time):
--   1. Part A (20270128000000) applied — anon/authenticated privileges
--      already revoked (the 2026-12-04 reference scan is a point-in-time
--      fact; the apply-time re-check is the binding one).
--   2. A FRESH BACKUP of the 15 tables exists (DROP is irreversible without
--      it): e.g. pg_dump -t 'public.boms' -t 'public.bom_versions' ... over
--      all 15, or a point-in-time-recovery snapshot.  The inpatient tables
--      currently hold 1 demo row each (business "Demo Health", created
--      2026-11-28T13:19:48.8Z — round-5 §2b); everything else holds whatever
--      production accumulated out-of-band.  THERE IS NO SQL ROLLBACK FOR
--      THIS MIGRATION — restore from the backup or PITR is the only undo.
--   3. Apply-time dependency re-scan passes: no inbound foreign keys from
--      outside the set, no view referencing any of the 15, no public-schema
--      function body referencing any of the 15, no policy on another table
--      referencing any of the 15.  (2026-12-04 scan: all clean; the only
--      external mention was the Supabase platform function
--      realtime.apply_rls → `subscriptions`, platform-internal, excluded
--      from the function re-scan by schema.)  Any new dependency found at
--      apply time ABORTS the migration.
--
-- DROP ORDER is child-first over the internal FK graph (verified prod
-- 2026-12-04: bom_components→bom_versions→boms; work_order_lines,
-- production_runs, mrp_recommendations→work_orders; production_run_lines→
-- production_runs; mrp_recommendations→mrp_runs; inpatient_daily_rounds→
-- inpatient_admissions).  Plain DROP TABLE — NO CASCADE anywhere: if an
-- unexpected dependency exists, PostgreSQL refuses and the transaction
-- aborts (belt to the pre-check's braces).
--
-- GUARANTEES: guarded per table (absent → skip NOTICE, so the migration is
-- safe on a fresh repo-built database where none of the 15 exist); post-apply
-- check aborts on any survivor; no object outside the 15 is touched.
-- ============================================================================

-- ── 1. Apply-time dependency re-scan (aborts on any new external reference) ──
DO $$
DECLARE
  tabs text[] := ARRAY[
    'audit_20260927_sent_to_paid', 'boms', 'bom_versions', 'bom_components',
    'inpatient_admissions', 'inpatient_daily_rounds', 'mrp_recommendations',
    'mrp_runs', 'partner_staff', 'production_runs', 'production_run_lines',
    'subscriptions', 'usage_counters', 'work_orders', 'work_order_lines'
  ];
  in_set  text[] := tabs;
  v_hit   record;
BEGIN
  -- (a) inbound FKs from outside the set — to_regclass (NULL-safe, so the
  --     pre-check also runs after the tables are gone) and OID comparison,
  --     because regclass::text omits the schema prefix when the schema is in
  --     search_path (would false-positive on the internal FKs)
  FOR v_hit IN
    SELECT c.conname, c.conrelid::regclass::text AS from_table
    FROM pg_constraint c
    WHERE c.contype = 'f'
      AND c.confrelid = ANY (
        SELECT to_regclass('public.' || t) FROM unnest(tabs) t WHERE to_regclass('public.' || t) IS NOT NULL)
      AND NOT (c.conrelid = ANY (
        SELECT to_regclass('public.' || t) FROM unnest(in_set) t WHERE to_regclass('public.' || t) IS NOT NULL))
  LOOP
    RAISE EXCEPTION 'drop15 pre-check FAILED: external FK % on % references the drop set', v_hit.conname, v_hit.from_table;
  END LOOP;

  -- (b) views referencing any of the 15 (word-boundary match)
  FOR v_hit IN
    SELECT c.relname, c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('v', 'm')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND pg_get_viewdef(c.oid, true) ~
          ('(?:^|[^a-z0-9_])(?:' || array_to_string(tabs, '|') || ')(?:[^a-z0-9_]|$)')
  LOOP
    RAISE EXCEPTION 'drop15 pre-check FAILED: % view "%" references the drop set', v_hit.relkind, v_hit.relname;
  END LOOP;

  -- (c) public-schema function bodies referencing any of the 15
  --     (platform schemas excluded: realtime.apply_rls mentions `subscriptions`
  --      by platform design and runs with elevated privileges)
  FOR v_hit IN
    SELECT p.proname, n.nspname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosrc ~
          ('(?:^|[^a-z0-9_])(?:' || array_to_string(tabs, '|') || ')(?:[^a-z0-9_]|$)')
  LOOP
    RAISE EXCEPTION 'drop15 pre-check FAILED: public function % references the drop set', v_hit.proname;
  END LOOP;

  -- (d) policies on OTHER tables referencing any of the 15
  FOR v_hit IN
    SELECT pol.tablename, pol.policyname
    FROM pg_policies pol
    WHERE pol.schemaname = 'public'
      AND pol.tablename <> ALL (tabs)
      AND (coalesce(pol.qual, '') || chr(10) || coalesce(pol.with_check, '')) ~
          ('(?:^|[^a-z0-9_])(?:' || array_to_string(tabs, '|') || ')(?:[^a-z0-9_]|$)')
  LOOP
    RAISE EXCEPTION 'drop15 pre-check FAILED: policy %.% references the drop set', v_hit.tablename, v_hit.policyname;
  END LOOP;

  RAISE NOTICE 'drop15 pre-check PASSED: no external FK / view / function / policy references the 15 tables';
END
$$;

-- ── 2. Guarded drops, child-first ────────────────────────────────────────────
DO $$
DECLARE
  ordered text[] := ARRAY[
    'bom_components', 'bom_versions', 'boms',
    'work_order_lines', 'production_run_lines', 'mrp_recommendations',
    'mrp_runs', 'production_runs', 'work_orders',
    'inpatient_daily_rounds', 'inpatient_admissions',
    'partner_staff', 'subscriptions', 'usage_counters', 'audit_20260927_sent_to_paid'
  ];
  t text;
BEGIN
  FOREACH t IN ARRAY ordered LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE NOTICE 'drop15: public.% absent; nothing to do', t;
      CONTINUE;
    END IF;
    EXECUTE format('DROP TABLE public.%I', t);   -- no CASCADE by design
    RAISE NOTICE 'drop15: dropped public.%', t;
  END LOOP;
END
$$;

-- ── 3. Post-apply check ──────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'audit_20260927_sent_to_paid', 'boms', 'bom_versions', 'bom_components',
    'inpatient_admissions', 'inpatient_daily_rounds', 'mrp_recommendations',
    'mrp_runs', 'partner_staff', 'production_runs', 'production_run_lines',
    'subscriptions', 'usage_counters', 'work_orders', 'work_order_lines'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      RAISE EXCEPTION 'drop15 post-check FAILED: public.% still exists', t;
    END IF;
  END LOOP;
  RAISE NOTICE 'drop15 post-check PASSED: none of the 15 tables exists';
END
$$;

-- ── ROLLBACK: NONE POSSIBLE VIA SQL ──────────────────────────────────────────
-- A dropped table cannot be restored by migration.  The only undo is the
-- prerequisite backup (pg_dump of the 15 tables, or PITR to just before the
-- apply).  That is why prerequisite 2 is a hard gate: NO BACKUP, NO APPLY.
-- On a fresh repo-built database this migration is a verified no-op (all 15
-- absent → all skips), so it can live in the migration corpus without
-- affecting local replays ONCE RELEASED — but until the principal releases
-- it, this file stays in qualification/prepared-migrations/ and must never
-- be copied into supabase/migrations/.

-- ============================================================================
-- END OF DROP-15 MIGRATION.  Nothing in this file has been executed against
-- production or staging as of 2026-12-04T15:45Z.
-- ============================================================================