-- ============================================================================
-- PREPARED — NOT APPLIED.  Round-4 item 4 (prepared 2026-12-04, recorded in
-- qualification/round-4-production-reconciliation.md §4).
--
-- WHY THIS FILE SITS OUTSIDE supabase/migrations/
--   `supabase db push` applies every file under supabase/migrations/ on the
--   next Deploy run (staging: automatic on push to main; production: on the
--   next v* tag / workflow_dispatch).  Committing this file to that directory
--   would apply it at an uncontrolled moment.  Per the round-4 directive it is
--   PREPARED BUT NOT APPLIED: moving it into supabase/migrations/ (and letting
--   a deploy carry it) is a release-owner action with a scheduled window, not
--   something the qualification session may trigger.
--
-- WHAT IT DOES (production AND staging, identical effect)
--   Removes the four patient-data tables from the `supabase_realtime`
--   publication so their WAL rows stop being broadcast to realtime clients:
--     public.patient_visits
--     public.prescriptions
--     public.lab_orders
--     public.radiology_orders
--   Verified live 2026-12-04: the publication carries exactly 7 tables in both
--   clouds (lab_orders, medication_batches, patient_visits, prescriptions,
--   products, radiology_orders, stock_movements), all with table replica
--   identity 'd' (DEFAULT — primary-key-only payloads).  4 of the 7 hold
--   patient data; the round-3 premise "none hold patient data" was FALSE.
--
-- DEPENDENT SCREENS (degradation after apply — see round-4 doc §4 table)
--   All subscribe via useHealthcareRealtime (src/hooks/useHealthcareRealtime.ts)
--   or a direct channel, and only invalidate React Query caches on events:
--     * HealthcareWorkspacePage.tsx:279  — patient_visits queue; HAS a 20 s
--       poll fallback (comment in source), degrades gracefully.
--     * TriageStation.tsx:105            — patient_visits.
--     * TelemedicineStation.tsx:63       — patient_visits.
--     * PharmacyStation.tsx:73           — prescriptions + patient_visits.
--     * LabStation.tsx:81                — lab_orders + patient_visits.
--     * RadiologyStation.tsx:91          — radiology_orders + patient_visits.
--     * HealthcarePlatformDashboard.tsx:187 — default ['patient_visits'].
--     * MedicalInventoryStation.tsx:95   — medication_batches/stock_movements/
--       products: UNAFFECTED (none of the four tables is in its list).
--   After apply, these screens lose live cache invalidation for the removed
--   tables and fall back to their normal refetch/poll cadence.  No screen
--   breaks; freshness degrades.  A follow-up may add explicit polling where a
--   station needs it (product decision — out of scope here).
--
-- IDEMPOTENCY: safe to run repeatedly; tables absent from the publication are
--   skipped with a NOTICE instead of raising.
-- ============================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_visits', 'prescriptions', 'lab_orders', 'radiology_orders']
  LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
      RAISE NOTICE 'round-4 item 4: dropped % from supabase_realtime', t;
    ELSE
      RAISE NOTICE 'round-4 item 4: % not in supabase_realtime; nothing to do', t;
    END IF;
  END LOOP;
END
$$;

-- Force PostgREST/Realtime to re-read the publication instead of serving a
-- stale schema cache (same convention as 20270123000000/20270126000000).
NOTIFY pgrst, 'reload schema';