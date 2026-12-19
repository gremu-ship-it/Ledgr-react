-- Persistent healthcare document counters and transactional appointment check-in.
-- Counter rows are advanced in the transaction that issues each number; unlike
-- advisory-xact-lock + MAX(), reservations survive the HTTP round-trip to INSERT.
CREATE TABLE IF NOT EXISTS public.healthcare_document_counters (
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  counter_name text NOT NULL,
  scope_key text NOT NULL DEFAULT 'business',
  period_key text NOT NULL,
  last_value bigint NOT NULL CHECK (last_value > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, counter_name, scope_key, period_key)
);
ALTER TABLE public.healthcare_document_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.healthcare_document_counters FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._hc_reserve_document_counter(
  p_business_id uuid,
  p_counter_name text,
  p_scope_key text,
  p_period_key text,
  p_existing_max bigint
)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_value bigint;
BEGIN
  INSERT INTO public.healthcare_document_counters AS counters (
    business_id, counter_name, scope_key, period_key, last_value, updated_at
  ) VALUES (
    p_business_id, p_counter_name, p_scope_key, p_period_key,
    GREATEST(COALESCE(p_existing_max, 0), 0) + 1, now()
  )
  ON CONFLICT (business_id, counter_name, scope_key, period_key)
  DO UPDATE SET
    last_value = GREATEST(counters.last_value, EXCLUDED.last_value - 1) + 1,
    updated_at = now()
  RETURNING last_value INTO v_value;
  RETURN v_value;
END;
$function$;
REVOKE ALL ON FUNCTION public._hc_reserve_document_counter(uuid,text,text,text,bigint) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.next_patient_mrn(
  p_business_id uuid,
  p_year integer DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::integer
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_prefix text := 'PAT-' || p_year::text || '-';
  v_max bigint;
  v_next bigint;
BEGIN
  IF p_business_id IS NULL OR p_year IS NULL OR p_year NOT BETWEEN 2000 AND 9999
     OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[])))
     OR NOT public.can_access_healthcare_station(p_business_id, 'patients_write') THEN
    RAISE EXCEPTION 'Not authorised to allocate a patient MRN.' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(MAX(substring(mrn FROM '[0-9]+$')::bigint), 0)
    INTO v_max FROM public.patients
   WHERE business_id = p_business_id AND mrn LIKE v_prefix || '%'
     AND mrn ~ ('^PAT-' || p_year::text || '-[0-9]+$');
  v_next := public._hc_reserve_document_counter(p_business_id, 'mrn', 'business', p_year::text, v_max);
  RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$function$;
REVOKE ALL ON FUNCTION public.next_patient_mrn(uuid,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_patient_mrn(uuid,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.next_patient_visit_number(
  p_business_id uuid,
  p_branch_id uuid,
  p_year integer DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::integer
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_prefix text := 'VST-' || p_year::text || '-';
  v_max bigint;
  v_next bigint;
BEGIN
  IF p_business_id IS NULL OR p_branch_id IS NULL OR p_year IS NULL OR p_year NOT BETWEEN 2000 AND 9999
     OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[])))
     OR NOT public.can_access_healthcare_station(p_business_id, 'patients_write')
     OR NOT EXISTS (
       SELECT 1 FROM public.branches br
        WHERE br.id = p_branch_id AND br.business_id = p_business_id
          AND br.is_active IS TRUE AND br.deleted_at IS NULL
     )
     OR NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'Not authorised to allocate a visit number for this branch.' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(MAX(substring(visit_number FROM '[0-9]+$')::bigint), 0)
    INTO v_max FROM public.patient_visits
   WHERE business_id = p_business_id AND visit_number LIKE v_prefix || '%'
     AND visit_number ~ ('^VST-' || p_year::text || '-[0-9]+$');
  -- Visit numbers are business-scoped because uq_patient_visits_business_number
  -- is unique on (business_id, visit_number), across branches.
  v_next := public._hc_reserve_document_counter(p_business_id, 'visit_number', 'business', p_year::text, v_max);
  RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$function$;
REVOKE ALL ON FUNCTION public.next_patient_visit_number(uuid,uuid,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_patient_visit_number(uuid,uuid,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.next_healthcare_queue_token(
  p_business_id uuid,
  p_branch_id uuid,
  p_visit_date date DEFAULT CURRENT_DATE
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_max bigint;
  v_next bigint;
BEGIN
  IF p_business_id IS NULL OR p_branch_id IS NULL OR p_visit_date IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[])))
     OR NOT public.can_access_healthcare_station(p_business_id, 'patients_write')
     OR NOT EXISTS (
       SELECT 1 FROM public.branches br
        WHERE br.id = p_branch_id AND br.business_id = p_business_id
          AND br.is_active IS TRUE AND br.deleted_at IS NULL
     )
     OR NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'Not authorised to allocate a queue token for this branch.' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(MAX(substring(queue_token FROM '[0-9]+$')::bigint), 0)
    INTO v_max FROM public.patient_visits
   WHERE business_id = p_business_id AND visit_date = p_visit_date
     AND queue_token ~ '^Q-[0-9]+$';
  -- Queue token uniqueness is business/date-wide, not branch-specific.
  v_next := public._hc_reserve_document_counter(
    p_business_id, 'queue_token', 'business', p_visit_date::text, v_max);
  RETURN 'Q-' || lpad(v_next::text, 3, '0');
END;
$function$;
REVOKE ALL ON FUNCTION public.next_healthcare_queue_token(uuid,uuid,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_healthcare_queue_token(uuid,uuid,date) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.next_claim_number(p_business_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_year integer := EXTRACT(YEAR FROM CURRENT_DATE)::integer;
  v_prefix text := 'CLM-' || EXTRACT(YEAR FROM CURRENT_DATE)::integer::text || '-';
  v_max bigint;
  v_next bigint;
BEGIN
  IF p_business_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[])))
     OR NOT public.can_access_healthcare_station(p_business_id, 'billing_station_write') THEN
    RAISE EXCEPTION 'Not authorised to create claims for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(MAX(substring(claim_number FROM '[0-9]+$')::bigint), 0)
    INTO v_max FROM public.insurance_claims
   WHERE business_id = p_business_id AND claim_number LIKE v_prefix || '%'
     AND claim_number ~ ('^CLM-' || v_year::text || '-[0-9]+$');
  v_next := public._hc_reserve_document_counter(p_business_id, 'claim_number', 'business', v_year::text, v_max);
  RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$function$;
REVOKE ALL ON FUNCTION public.next_claim_number(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_claim_number(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.next_specimen_barcode(p_business_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_year integer := EXTRACT(YEAR FROM CURRENT_DATE)::integer;
  v_prefix text := 'SMP-' || EXTRACT(YEAR FROM CURRENT_DATE)::integer::text || '-';
  v_max bigint;
  v_next bigint;
BEGIN
  IF p_business_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[])))
     OR NOT public.can_access_healthcare_station(p_business_id, 'lab_station_write') THEN
    RAISE EXCEPTION 'Not authorised to generate specimen barcodes for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(MAX(substring(specimen_barcode FROM '[0-9]+$')::bigint), 0)
    INTO v_max FROM public.lab_specimens
   WHERE business_id = p_business_id AND specimen_barcode LIKE v_prefix || '%'
     AND specimen_barcode ~ ('^SMP-' || v_year::text || '-[0-9]+$');
  v_next := public._hc_reserve_document_counter(p_business_id, 'specimen_barcode', 'business', v_year::text, v_max);
  RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$function$;
REVOKE ALL ON FUNCTION public.next_specimen_barcode(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_specimen_barcode(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.check_in_appointment(
  p_business_id uuid,
  p_appointment_id uuid,
  p_branch_id uuid DEFAULT NULL,
  p_meeting_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_appointment public.healthcare_appointments%ROWTYPE;
  v_patient public.patients%ROWTYPE;
  v_visit public.patient_visits%ROWTYPE;
  v_branch_id uuid;
  v_visit_number text;
  v_queue_token text;
  v_visit_date date := CURRENT_DATE;
  v_rows integer;
  v_visit_type text;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_appointment_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id
                    AND 'HEALTHCARE' = ANY(COALESCE(b.operating_models, ARRAY[]::text[])))
     OR NOT public.can_access_healthcare_station(p_business_id, 'patients_write') THEN
    RAISE EXCEPTION 'Not authorised to check in this appointment.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_appointment
    FROM public.healthcare_appointments
   WHERE id = p_appointment_id AND business_id = p_business_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Appointment not found for this business.' USING ERRCODE = 'P0002';
  END IF;

  IF v_appointment.status = 'checked_in' AND v_appointment.visit_id IS NOT NULL THEN
    SELECT * INTO v_visit FROM public.patient_visits
     WHERE id = v_appointment.visit_id AND business_id = p_business_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Checked-in appointment has no valid linked visit.' USING ERRCODE = '23503';
    END IF;
    IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN
      RAISE EXCEPTION 'Not authorised to access this appointment branch.' USING ERRCODE = '42501';
    END IF;
    RETURN to_jsonb(v_visit) || jsonb_build_object(
      'patient', (SELECT to_jsonb(p) FROM public.patients p WHERE p.id = v_visit.patient_id));
  END IF;
  IF v_appointment.status NOT IN ('scheduled', 'confirmed') THEN
    RAISE EXCEPTION 'Cannot check in an appointment with status "%".', v_appointment.status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_patient FROM public.patients
   WHERE id = v_appointment.patient_id AND business_id = p_business_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Appointment patient not found for this business.' USING ERRCODE = 'P0002';
  END IF;
  v_branch_id := COALESCE(v_appointment.branch_id, v_patient.branch_id, p_branch_id);
  IF v_branch_id IS NULL THEN
    SELECT (array_agg(br.id ORDER BY br.created_at, br.id))[1], count(*)::integer
      INTO v_branch_id, v_rows
      FROM public.branches br
     WHERE br.business_id = p_business_id
       AND br.is_active IS TRUE AND br.deleted_at IS NULL;
    IF v_rows <> 1 THEN v_branch_id := NULL; END IF;
  END IF;
  IF v_branch_id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.branches br
        WHERE br.id = v_branch_id AND br.business_id = p_business_id
          AND br.is_active IS TRUE AND br.deleted_at IS NULL
     )
     OR NOT public.can_access_healthcare_branch(p_business_id, v_branch_id) THEN
    RAISE EXCEPTION 'A permitted healthcare branch is required to check in this appointment.' USING ERRCODE = '42501';
  END IF;

  v_visit_date := CURRENT_DATE;
  v_visit_number := public.next_patient_visit_number(p_business_id, v_branch_id, EXTRACT(YEAR FROM v_visit_date)::integer);
  v_queue_token := public.next_healthcare_queue_token(p_business_id, v_branch_id, v_visit_date);
  v_visit_type := CASE
    WHEN v_appointment.visit_type IN ('outpatient', 'emergency', 'follow_up', 'routine_checkup', 'in_person', 'telemedicine', 'home_visit')
      THEN v_appointment.visit_type
    ELSE 'outpatient'
  END;

  INSERT INTO public.patient_visits (
    business_id, branch_id, patient_id, visit_number, visit_date, visit_type,
    stage, queue_token, attending_doctor_id, triage_notes, meeting_url,
    telemedicine_status
  ) VALUES (
    p_business_id, v_branch_id, v_patient.id, v_visit_number, v_visit_date, v_visit_type,
    'registered', v_queue_token, v_appointment.doctor_id, v_appointment.reason,
    p_meeting_url, CASE WHEN v_visit_type = 'telemedicine' THEN 'waiting' ELSE 'waiting' END
  ) RETURNING * INTO v_visit;

  UPDATE public.healthcare_appointments
     SET status = 'checked_in', visit_id = v_visit.id, updated_at = now()
   WHERE id = v_appointment.id AND business_id = p_business_id
     AND status IN ('scheduled', 'confirmed');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Appointment changed while checking in; no check-in was committed.' USING ERRCODE = '40001';
  END IF;

  RETURN to_jsonb(v_visit) || jsonb_build_object('patient', to_jsonb(v_patient));
END;
$function$;
REVOKE ALL ON FUNCTION public.check_in_appointment(uuid,uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_in_appointment(uuid,uuid,uuid,text) TO authenticated, service_role;
