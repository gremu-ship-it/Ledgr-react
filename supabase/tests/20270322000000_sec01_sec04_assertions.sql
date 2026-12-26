-- Read-only post-migration assertions. Run with psql -v ON_ERROR_STOP=1.
DO $$
DECLARE
  v_count integer;
  v_table text;
  v_tables text[] := ARRAY[
    'patients','patient_visits','prescriptions','prescription_items',
    'lab_orders','lab_order_items','lab_specimens','radiology_orders',
    'radiology_order_items','patient_admissions','inpatient_care_logs',
    'clinical_procedure_orders','insurance_claim_items'
  ];
BEGIN
  IF to_regprocedure('public.run_ai_anomaly_scan(uuid)') IS NOT NULL
     AND has_function_privilege(
       'authenticated',
       to_regprocedure('public.run_ai_anomaly_scan(uuid)'),
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'SEC-01 FAIL: authenticated can execute legacy overload';
  END IF;

  FOREACH v_table IN ARRAY v_tables LOOP
    SELECT count(*) INTO v_count
    FROM pg_policy p
    JOIN pg_class c ON c.oid=p.polrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=v_table
      AND p.polcmd IN ('*','d')
      AND 'authenticated'::regrole::oid=ANY(p.polroles);
    IF v_count <> 0 THEN
      RAISE EXCEPTION 'SEC-02 FAIL: authenticated ALL/DELETE policy remains on public.%', v_table;
    END IF;

    SELECT count(*) INTO v_count
    FROM pg_policy p
    JOIN pg_class c ON c.oid=p.polrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=v_table
      AND p.polcmd IN ('a','w')
      AND 'authenticated'::regrole::oid=ANY(p.polroles);
    IF v_count <> 2 THEN
      RAISE EXCEPTION 'SEC-02 FAIL: expected INSERT and UPDATE policies on public.%', v_table;
    END IF;

    SELECT count(*) INTO v_count
    FROM pg_trigger t
    JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=v_table
      AND t.tgname='trg_audit_'||v_table AND NOT t.tgisinternal;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'SEC-03 FAIL: audit trigger missing on public.%', v_table;
    END IF;
  END LOOP;

  RAISE NOTICE 'SEC-01..03 PASS: legacy RPC revoked; clinical write policies split; audit triggers present.';
END $$;
