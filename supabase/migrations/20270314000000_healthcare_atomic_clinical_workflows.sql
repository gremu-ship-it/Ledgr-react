-- Atomic healthcare clinical, lab and procedure workflows. All writes lock their
-- owning visit/order and run under one transaction with station + branch checks.

CREATE OR REPLACE FUNCTION public.save_visit_prescription(
  p_business_id uuid,
  p_visit_id uuid,
  p_patient_id uuid,
  p_doctor_id uuid,
  p_notes text,
  p_items jsonb,
  p_safety_override_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_prescription public.prescriptions%ROWTYPE;
  v_item jsonb;
  v_items_count integer;
  v_existing_id uuid;
  v_rows integer;
  v_reason text := NULLIF(btrim(COALESCE(p_safety_override_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_patient_id IS NULL
     OR p_doctor_id IS NULL OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Business, visit, patient, doctor and prescription items are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'prescription_write') THEN
    RAISE EXCEPTION 'Not authorised to prescribe for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_visit.patient_id <> p_patient_id THEN
    RAISE EXCEPTION 'Patient visit not found for this business/patient.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to prescribe for this visit branch.' USING ERRCODE = '42501';
  END IF;

  SELECT p.id INTO v_existing_id
    FROM public.prescriptions p
   WHERE p.business_id = p_business_id AND p.visit_id = p_visit_id
     AND p.status IN ('pending', 'partially_dispensed')
   ORDER BY p.created_at DESC, p.id DESC LIMIT 1 FOR UPDATE;
  IF v_existing_id IS NOT NULL THEN
    SELECT * INTO v_prescription FROM public.prescriptions WHERE id = v_existing_id FOR UPDATE;
    IF v_prescription.status <> 'pending' OR EXISTS (
      SELECT 1 FROM public.prescription_items i
       WHERE i.prescription_id = v_existing_id
         AND (i.is_dispensed IS TRUE OR COALESCE(i.quantity_dispensed, 0) > 0)
    ) THEN
      RAISE EXCEPTION 'A partially or fully dispensed prescription cannot be overwritten.' USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_items_count FROM jsonb_array_elements(p_items);
  IF v_items_count = 0 THEN
    IF v_existing_id IS NOT NULL THEN
      DELETE FROM public.prescription_items WHERE prescription_id = v_existing_id;
      DELETE FROM public.prescriptions WHERE id = v_existing_id AND business_id = p_business_id AND status = 'pending';
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN RAISE EXCEPTION 'Pending prescription changed while clearing it.' USING ERRCODE = '40001'; END IF;
    END IF;
    RETURN NULL;
  END IF;

  IF v_existing_id IS NULL THEN
    INSERT INTO public.prescriptions (
      business_id, visit_id, patient_id, doctor_id, status, notes,
      safety_confirmed_by, safety_override_reason
    ) VALUES (
      p_business_id, p_visit_id, p_patient_id, p_doctor_id, 'pending',
      NULLIF(btrim(COALESCE(p_notes, '')), ''), NULL, v_reason
    ) RETURNING * INTO v_prescription;
  ELSE
    UPDATE public.prescriptions
       SET doctor_id = p_doctor_id,
           notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
           updated_at = now(),
           safety_confirmed_by = NULL,
           safety_confirmed_at = NULL,
           safety_override_reason = v_reason,
           safety_warnings = NULL
     WHERE id = v_existing_id AND business_id = p_business_id AND status = 'pending';
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'Pending prescription changed while saving.' USING ERRCODE = '40001'; END IF;
    DELETE FROM public.prescription_items WHERE prescription_id = v_existing_id;
    v_prescription.id := v_existing_id;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF NULLIF(btrim(COALESCE(v_item->>'medication_name', '')), '') IS NULL
       OR NULLIF(btrim(COALESCE(v_item->>'dosage', '')), '') IS NULL
       OR NULLIF(btrim(COALESCE(v_item->>'frequency', '')), '') IS NULL THEN
      RAISE EXCEPTION 'Every prescription item requires medication, dosage and frequency.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.prescription_items (
      prescription_id, product_id, medication_name, dosage, frequency,
      duration_days, quantity, unit_price, instructions, is_dispensed
    ) VALUES (
      v_prescription.id,
      NULLIF(v_item->>'product_id', '')::uuid,
      btrim(v_item->>'medication_name'), btrim(v_item->>'dosage'), btrim(v_item->>'frequency'),
      GREATEST(1, COALESCE(NULLIF(v_item->>'duration_days', '')::integer, 1)),
      GREATEST(1, COALESCE(NULLIF(v_item->>'quantity', '')::integer, 1)),
      GREATEST(0, COALESCE(NULLIF(v_item->>'unit_price', '')::numeric, 0)),
      NULLIF(v_item->>'instructions', ''), false
    );
  END LOOP;

  -- Re-stamp after the final medication set exists; safety triggers validate it.
  IF v_reason IS NOT NULL THEN
    UPDATE public.prescriptions
       SET safety_confirmed_by = NULL, safety_override_reason = v_reason, updated_at = now()
     WHERE id = v_prescription.id AND business_id = p_business_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'Prescription safety confirmation could not be stamped.' USING ERRCODE = '40001'; END IF;
  END IF;
  SELECT * INTO v_prescription FROM public.prescriptions WHERE id = v_prescription.id;
  RETURN to_jsonb(v_prescription) || jsonb_build_object(
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.created_at, i.id)
                        FROM public.prescription_items i WHERE i.prescription_id = v_prescription.id), '[]'::jsonb));
END;
$function$;
REVOKE ALL ON FUNCTION public.save_visit_prescription(uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_visit_prescription(uuid,uuid,uuid,uuid,text,jsonb,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_visit_lab_order(
  p_business_id uuid,
  p_visit_id uuid,
  p_patient_id uuid,
  p_doctor_id uuid,
  p_clinical_indication text,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_order public.lab_orders%ROWTYPE;
  v_existing_id uuid;
  v_item jsonb;
  v_items_count integer;
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_patient_id IS NULL
     OR p_doctor_id IS NULL OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Business, visit, patient, doctor and lab items are required.' USING ERRCODE = '22023';
  END IF;
  -- `lab_write` matches lab_orders/lab_order_items RLS and preserves clinician ordering.
  IF NOT public.can_access_healthcare_station(p_business_id, 'lab_write') THEN
    RAISE EXCEPTION 'Not authorised to order laboratory tests for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_visit.patient_id <> p_patient_id THEN
    RAISE EXCEPTION 'Patient visit not found for this business/patient.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to order laboratory tests for this visit branch.' USING ERRCODE = '42501';
  END IF;

  SELECT lo.id INTO v_existing_id FROM public.lab_orders lo
   WHERE lo.business_id = p_business_id AND lo.visit_id = p_visit_id AND lo.status = 'ordered'
   ORDER BY lo.created_at DESC, lo.id DESC LIMIT 1 FOR UPDATE;
  IF v_existing_id IS NOT NULL THEN
    PERFORM 1 FROM public.lab_orders WHERE id = v_existing_id AND business_id = p_business_id FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.lab_order_items i
       WHERE i.lab_order_id = v_existing_id
         AND (i.specimen_id IS NOT NULL OR i.verified_at IS NOT NULL
              OR i.result_value IS NOT NULL OR i.result_status <> 'pending')
    ) THEN
      RAISE EXCEPTION 'A lab order with collected specimens or results cannot be overwritten.' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT count(*)::integer INTO v_items_count FROM jsonb_array_elements(p_items);
  IF v_items_count = 0 THEN
    IF v_existing_id IS NOT NULL THEN
      DELETE FROM public.lab_order_items WHERE lab_order_id = v_existing_id AND business_id = p_business_id;
      DELETE FROM public.lab_orders WHERE id = v_existing_id AND business_id = p_business_id AND status = 'ordered';
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN RAISE EXCEPTION 'Lab order changed while clearing it.' USING ERRCODE = '40001'; END IF;
    END IF;
    RETURN NULL;
  END IF;

  IF v_existing_id IS NULL THEN
    INSERT INTO public.lab_orders (business_id, visit_id, patient_id, doctor_id, status, clinical_indication, branch_id)
    VALUES (p_business_id, p_visit_id, p_patient_id, p_doctor_id, 'ordered',
            NULLIF(btrim(COALESCE(p_clinical_indication, '')), ''), v_visit.branch_id)
    RETURNING * INTO v_order;
  ELSE
    UPDATE public.lab_orders
       SET doctor_id = p_doctor_id,
           clinical_indication = NULLIF(btrim(COALESCE(p_clinical_indication, '')), ''),
           updated_at = now()
     WHERE id = v_existing_id AND business_id = p_business_id AND status = 'ordered'
     RETURNING * INTO v_order;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'Lab order changed while saving.' USING ERRCODE = '40001'; END IF;
    DELETE FROM public.lab_order_items WHERE lab_order_id = v_existing_id AND business_id = p_business_id;
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF NULLIF(btrim(COALESCE(v_item->>'test_name', '')), '') IS NULL THEN
      RAISE EXCEPTION 'Every laboratory item requires a test name.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.lab_order_items (business_id, lab_order_id, test_name, test_code, unit_price, result_status)
    VALUES (p_business_id, v_order.id, btrim(v_item->>'test_name'), NULLIF(btrim(v_item->>'test_code'), ''),
            GREATEST(0, COALESCE(NULLIF(v_item->>'unit_price', '')::numeric, 0)), 'pending');
  END LOOP;
  RETURN to_jsonb(v_order) || jsonb_build_object(
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.created_at, i.id)
                        FROM public.lab_order_items i WHERE i.lab_order_id = v_order.id), '[]'::jsonb));
END;
$function$;
REVOKE ALL ON FUNCTION public.save_visit_lab_order(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_visit_lab_order(uuid,uuid,uuid,uuid,text,jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.collect_lab_specimen(
  p_business_id uuid,
  p_lab_order_id uuid,
  p_specimen_type text,
  p_notes text DEFAULT NULL,
  p_specimen_barcode text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.lab_orders%ROWTYPE;
  v_specimen public.lab_specimens%ROWTYPE;
  v_barcode text := NULLIF(btrim(COALESCE(p_specimen_barcode, '')), '');
  v_year integer := EXTRACT(YEAR FROM CURRENT_DATE)::integer;
  v_max bigint;
  v_next bigint;
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_lab_order_id IS NULL
     OR p_specimen_type NOT IN ('blood','urine','stool','sputum','swab','tissue','other') THEN
    RAISE EXCEPTION 'Business, lab order and a valid specimen type are required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.lab_orders
   WHERE id = p_lab_order_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Laboratory order not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'lab_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to collect specimens for this lab order.' USING ERRCODE = '42501';
  END IF;
  IF v_order.status NOT IN ('ordered', 'sample_collected') THEN
    RAISE EXCEPTION 'This lab order is not open for specimen collection.' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.lab_order_items i
                  WHERE i.lab_order_id = v_order.id AND i.business_id = p_business_id
                    AND (i.specimen_id IS NULL OR EXISTS (
                      SELECT 1 FROM public.lab_specimens old_s
                       WHERE old_s.id = i.specimen_id AND old_s.status = 'rejected'))) THEN
    RAISE EXCEPTION 'No uncollected or rejected laboratory items remain on this order.' USING ERRCODE = '23514';
  END IF;
  IF v_barcode IS NULL THEN
    SELECT COALESCE(MAX(substring(specimen_barcode FROM '[0-9]+$')::bigint), 0)
      INTO v_max FROM public.lab_specimens
     WHERE business_id = p_business_id AND specimen_barcode LIKE 'SMP-' || v_year::text || '-%'
       AND specimen_barcode ~ ('^SMP-' || v_year::text || '-[0-9]+$');
    v_next := public._hc_reserve_document_counter(p_business_id, 'specimen_barcode', 'business', v_year::text, v_max);
    v_barcode := 'SMP-' || v_year::text || '-' || lpad(v_next::text, 4, '0');
  ELSIF v_barcode !~ '^SMP-[0-9]{4}-[0-9]+$' THEN
    RAISE EXCEPTION 'Specimen barcode has an invalid format.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.lab_specimens (
    business_id, branch_id, lab_order_id, specimen_barcode, specimen_type,
    status, collected_at, collected_by, notes
  ) VALUES (
    p_business_id, v_order.branch_id, v_order.id, v_barcode, p_specimen_type,
    'collected', now(), auth.uid(), NULLIF(btrim(COALESCE(p_notes, '')), '')
  ) RETURNING * INTO v_specimen;

  UPDATE public.lab_order_items i
     SET specimen_id = v_specimen.id, updated_at = now()
   WHERE i.lab_order_id = v_order.id AND i.business_id = p_business_id
     AND (i.specimen_id IS NULL OR EXISTS (
       SELECT 1 FROM public.lab_specimens old_s WHERE old_s.id = i.specimen_id AND old_s.status = 'rejected'));
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN RAISE EXCEPTION 'No laboratory items were linked to the collected specimen.' USING ERRCODE = '40001'; END IF;
  UPDATE public.lab_orders SET status = 'sample_collected', updated_at = now()
   WHERE id = v_order.id AND business_id = p_business_id AND status IN ('ordered','sample_collected');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Laboratory order changed during specimen collection.' USING ERRCODE = '40001'; END IF;
  RETURN to_jsonb(v_specimen);
END;
$function$;
REVOKE ALL ON FUNCTION public.collect_lab_specimen(uuid,uuid,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collect_lab_specimen(uuid,uuid,text,text,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._hc_reconcile_visit_diagnostics(
  p_business_id uuid,
  p_visit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_lab boolean;
  v_radiology boolean;
  v_procedure boolean;
  v_ready boolean;
  v_rows integer;
BEGIN
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found during diagnostics reconciliation.' USING ERRCODE = 'P0002'; END IF;
  SELECT EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id = p_business_id AND lo.visit_id = p_visit_id AND lo.status NOT IN ('completed','cancelled')) INTO v_lab;
  SELECT EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id = p_business_id AND ro.visit_id = p_visit_id AND ro.status NOT IN ('completed','cancelled')) INTO v_radiology;
  SELECT EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id = p_business_id AND po.visit_id = p_visit_id AND po.status NOT IN ('completed','cancelled')) INTO v_procedure;
  v_ready := NOT (v_lab OR v_radiology OR v_procedure);
  UPDATE public.patient_visits
     SET has_pending_lab = v_lab,
         has_pending_radiology = v_radiology,
         has_pending_procedure = v_procedure,
         stage = CASE WHEN v_ready THEN 'results_review'
                      WHEN stage = 'in_lab' THEN 'in_diagnostics' ELSE stage END,
         results_ready_for_review = v_ready,
         results_ready_at = CASE WHEN v_ready THEN COALESCE(results_ready_at, now()) ELSE NULL END,
         updated_at = now()
   WHERE id = p_visit_id AND business_id = p_business_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Visit changed during diagnostics reconciliation.' USING ERRCODE = '40001'; END IF;
  RETURN jsonb_build_object('has_pending_lab',v_lab,'has_pending_radiology',v_radiology,
    'has_pending_procedure',v_procedure,'results_ready_for_review',v_ready);
END;
$function$;
REVOKE ALL ON FUNCTION public._hc_reconcile_visit_diagnostics(uuid,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.verify_lab_order(
  p_business_id uuid,
  p_lab_order_id uuid,
  p_technician_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.lab_orders%ROWTYPE;
  v_item_count integer;
  v_pending integer;
  v_rows integer;
  v_reconcile jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_lab_order_id IS NULL THEN
    RAISE EXCEPTION 'Business and lab order are required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.lab_orders
   WHERE id = p_lab_order_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Laboratory order not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'lab_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to verify this lab order.' USING ERRCODE = '42501';
  END IF;
  IF v_order.status NOT IN ('ordered','sample_collected') THEN
    RAISE EXCEPTION 'This laboratory order is not open for verification.' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.lab_order_items WHERE lab_order_id = v_order.id AND business_id = p_business_id FOR UPDATE;
  SELECT count(*)::integer, count(*) FILTER (WHERE result_status = 'pending')::integer
    INTO v_item_count, v_pending FROM public.lab_order_items
   WHERE lab_order_id = v_order.id AND business_id = p_business_id;
  IF v_item_count = 0 THEN RAISE EXCEPTION 'This order has no laboratory tests.' USING ERRCODE = '23514'; END IF;
  IF v_pending > 0 THEN RAISE EXCEPTION '% laboratory result(s) are still pending.', v_pending USING ERRCODE = '23514'; END IF;
  UPDATE public.lab_order_items SET verified_at = now(), technician_id = COALESCE(p_technician_id, auth.uid()), updated_at = now()
   WHERE lab_order_id = v_order.id AND business_id = p_business_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> v_item_count THEN RAISE EXCEPTION 'Not all lab items were verified.' USING ERRCODE = '40001'; END IF;
  UPDATE public.lab_orders SET status = 'completed', verified_at = now(), verified_by = COALESCE(p_technician_id, auth.uid()), updated_at = now()
   WHERE id = v_order.id AND business_id = p_business_id AND status IN ('ordered','sample_collected');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Lab order changed during verification.' USING ERRCODE = '40001'; END IF;
  v_reconcile := public._hc_reconcile_visit_diagnostics(p_business_id, v_order.visit_id);
  RETURN to_jsonb(v_order) || jsonb_build_object('status','completed','verified_at',now(), 'diagnostics',v_reconcile,
    'items',(SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.created_at,i.id),'[]'::jsonb)
               FROM public.lab_order_items i WHERE i.lab_order_id = v_order.id));
END;
$function$;
REVOKE ALL ON FUNCTION public.verify_lab_order(uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_lab_order(uuid,uuid,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_clinical_procedure_order(
  p_business_id uuid,
  p_visit_id uuid,
  p_patient_id uuid,
  p_doctor_id uuid,
  p_procedure_name text,
  p_procedure_code text DEFAULT NULL,
  p_category text DEFAULT 'other',
  p_unit_price numeric DEFAULT 0,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_order public.clinical_procedure_orders%ROWTYPE;
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_patient_id IS NULL
     OR p_doctor_id IS NULL OR NULLIF(btrim(COALESCE(p_procedure_name,'')),'') IS NULL THEN
    RAISE EXCEPTION 'Business, visit, patient, doctor and procedure name are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'procedure_write') THEN
    RAISE EXCEPTION 'Not authorised to order procedures for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_visit.patient_id <> p_patient_id THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN RAISE EXCEPTION 'Not authorised for this procedure branch.' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.clinical_procedure_orders (
    business_id, branch_id, visit_id, patient_id, doctor_id, procedure_code,
    procedure_name, category, status, unit_price, notes
  ) VALUES (
    p_business_id, v_visit.branch_id, p_visit_id, p_patient_id, p_doctor_id,
    NULLIF(btrim(COALESCE(p_procedure_code,'')),''), btrim(p_procedure_name),
    COALESCE(NULLIF(p_category,''),'other'), 'ordered', GREATEST(COALESCE(p_unit_price,0),0),
    NULLIF(btrim(COALESCE(p_notes,'')),'')
  ) RETURNING * INTO v_order;
  UPDATE public.patient_visits SET has_pending_procedure = true, updated_at = now()
   WHERE id = p_visit_id AND business_id = p_business_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Visit changed while creating procedure order.' USING ERRCODE = '40001'; END IF;
  RETURN to_jsonb(v_order);
END;
$function$;
REVOKE ALL ON FUNCTION public.create_clinical_procedure_order(uuid,uuid,uuid,uuid,text,text,text,numeric,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_clinical_procedure_order(uuid,uuid,uuid,uuid,text,text,text,numeric,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.complete_clinical_procedure_order(
  p_business_id uuid,
  p_procedure_id uuid,
  p_performed_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.clinical_procedure_orders%ROWTYPE;
  v_reconcile jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_procedure_id IS NULL THEN
    RAISE EXCEPTION 'Business and procedure order are required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.clinical_procedure_orders
   WHERE id = p_procedure_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procedure order not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'procedure_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to complete this procedure order.' USING ERRCODE = '42501';
  END IF;
  IF v_order.status NOT IN ('ordered','in_progress') THEN
    RAISE EXCEPTION 'Procedure order is not open for completion.' USING ERRCODE = '23514';
  END IF;
  UPDATE public.clinical_procedure_orders
     SET status = 'completed', performed_by = COALESCE(p_performed_by, auth.uid()),
         performed_at = now(), updated_at = now()
   WHERE id = v_order.id AND business_id = p_business_id AND status IN ('ordered','in_progress')
   RETURNING * INTO v_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'Procedure order changed while completing it.' USING ERRCODE = '40001'; END IF;
  v_reconcile := public._hc_reconcile_visit_diagnostics(p_business_id, v_order.visit_id);
  RETURN to_jsonb(v_order) || jsonb_build_object('diagnostics',v_reconcile);
END;
$function$;
REVOKE ALL ON FUNCTION public.complete_clinical_procedure_order(uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_clinical_procedure_order(uuid,uuid,uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
