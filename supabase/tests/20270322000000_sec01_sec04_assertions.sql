-- Post-migration assertions plus a transaction-rolled-back synthetic cascade test.
-- Run only on local/staging with psql -v ON_ERROR_STOP=1; no test rows persist.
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

  -- prescription_items must carry a durable tenant key for cascade auditing.
  SELECT count(*) INTO v_count
    FROM pg_attribute
   WHERE attrelid = 'public.prescription_items'::regclass
     AND attname = 'business_id'
     AND attnotnull
     AND NOT attisdropped;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: prescription_items.business_id missing or nullable';
  END IF;

  SELECT count(*) INTO v_count
    FROM pg_constraint
   WHERE conrelid = 'public.prescription_items'::regclass
     AND conname = 'prescription_items_business_id_fkey'
     AND contype = 'f';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: prescription_items.business_id FK missing';
  END IF;

  SELECT count(*) INTO v_count
    FROM pg_trigger
   WHERE tgrelid = 'public.prescription_items'::regclass
     AND tgname = 'trg_00_prescription_items_business_id'
     AND NOT tgisinternal;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: prescription_items tenant-key trigger missing';
  END IF;

  RAISE NOTICE 'SEC-01..03 PASS: legacy RPC revoked; clinical write policies split; audit triggers present.';
END $$;


-- Prove that child INSERT/UPDATE and parent ON DELETE CASCADE each create
-- business-attributed audit entries. Everything is rolled back at the end.
BEGIN;
DO $$
DECLARE
  v_business_id uuid;
  v_patient_id uuid := gen_random_uuid();
  v_visit_id uuid := gen_random_uuid();
  v_prescription_id uuid := gen_random_uuid();
  v_item_id uuid := gen_random_uuid();
  v_mrn text := 'SEC03-' || gen_random_uuid()::text;
  v_visit_number text := 'SEC03-' || gen_random_uuid()::text;
  v_count integer;
BEGIN
  SELECT id INTO v_business_id
    FROM public.businesses
   ORDER BY created_at, id
   LIMIT 1;

  IF v_business_id IS NULL THEN
    RAISE EXCEPTION 'SEC-03 cascade test requires at least one seeded business';
  END IF;

  INSERT INTO public.patients (id, business_id, mrn, first_name, last_name)
  VALUES (v_patient_id, v_business_id, v_mrn, 'Synthetic', 'AuditTest');

  INSERT INTO public.patient_visits (id, business_id, patient_id, visit_number)
  VALUES (v_visit_id, v_business_id, v_patient_id, v_visit_number);

  INSERT INTO public.prescriptions (
    id, business_id, visit_id, patient_id, doctor_id, status
  ) VALUES (
    v_prescription_id, v_business_id, v_visit_id, v_patient_id, gen_random_uuid(), 'pending'
  );

  -- Deliberately omit business_id: the BEFORE trigger must derive it.
  INSERT INTO public.prescription_items (
    id, prescription_id, medication_name, dosage, frequency,
    duration_days, quantity, unit_price, is_dispensed, quantity_dispensed
  ) VALUES (
    v_item_id, v_prescription_id, 'SEC03 synthetic audit test',
    'test dose', 'once daily', 1, 1, 0, false, 0
  );

  SELECT count(*) INTO v_count
    FROM public.prescription_items
   WHERE id = v_item_id AND business_id = v_business_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: prescription_items business_id was not derived from parent';
  END IF;

  SELECT count(*) INTO v_count
    FROM public.audit_log
   WHERE business_id = v_business_id
     AND resource_type = 'prescription_items'
     AND resource_id = v_item_id
     AND event_type = 'prescription_items_created';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: prescription item INSERT was not audited';
  END IF;

  UPDATE public.prescription_items
     SET quantity = 2, business_id = gen_random_uuid()
   WHERE id = v_item_id;

  SELECT count(*) INTO v_count
    FROM public.prescription_items
   WHERE id = v_item_id AND business_id = v_business_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: caller-supplied business_id was not overwritten from parent';
  END IF;

  SELECT count(*) INTO v_count
    FROM public.audit_log
   WHERE business_id = v_business_id
     AND resource_type = 'prescription_items'
     AND resource_id = v_item_id
     AND event_type = 'prescription_items_updated';
  IF v_count < 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: prescription item UPDATE was not audited';
  END IF;

  -- This exercises the real FK cascade path. The child audit trigger must use
  -- OLD.business_id and must not need to SELECT the already-deleted parent.
  DELETE FROM public.prescriptions WHERE id = v_prescription_id;

  SELECT count(*) INTO v_count
    FROM public.audit_log
   WHERE business_id = v_business_id
     AND resource_type = 'prescription_items'
     AND resource_id = v_item_id
     AND event_type = 'prescription_items_deleted'
     AND old_values ->> 'business_id' = v_business_id::text;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-03 FAIL: cascading prescription DELETE was not business-attributed in audit log';
  END IF;

  RAISE NOTICE 'SEC-03 PASS: prescription item INSERT, UPDATE and parent-cascade DELETE audited with business attribution.';
END $$;
ROLLBACK;
