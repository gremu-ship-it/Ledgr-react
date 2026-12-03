-- ============================================================================
-- 20270118000000_fix_bed_allocation_uniqueness_and_atomic_adt_rpcs.sql
-- WP-11:
--   1. Fix uq_active_bed_allocation to enforce one active allocation per BED
--      (business_id, bed_id WHERE released_at IS NULL), and keep
--      uq_active_bed_allocation_admission for one active allocation per admission.
--   2. Ship atomic admit_patient_to_bed, transfer_patient_bed, and
--      discharge_patient SECURITY DEFINER RPCs.
-- ============================================================================

DROP INDEX IF EXISTS public.uq_active_bed_allocation;

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_bed_allocation
  ON public.bed_allocations (business_id, bed_id)
  WHERE (released_at IS NULL);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_bed_allocation_admission
  ON public.bed_allocations (business_id, admission_id)
  WHERE (released_at IS NULL);

CREATE OR REPLACE FUNCTION public.admit_patient_to_bed(
  p_business_id             uuid,
  p_visit_id                uuid,
  p_patient_id              uuid,
  p_bed_id                  uuid,
  p_admitting_doctor_id     uuid,
  p_attending_doctor_id     uuid,
  p_admission_reason        text,
  p_expected_discharge_date date DEFAULT NULL,
  p_admitted_at             timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor            uuid := auth.uid();
  v_reason           text := NULLIF(btrim(COALESCE(p_admission_reason, '')), '');
  v_admitted_at      timestamptz := COALESCE(p_admitted_at, now());
  v_bed              record;
  v_admission_number text;
  v_admission_id     uuid;
  v_allocation_id    uuid;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to admit patients.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'inpatient_write') THEN
    RAISE EXCEPTION 'Not authorised to admit patients for this business.' USING ERRCODE = '42501';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Admission reason is required.' USING ERRCODE = '22023';
  END IF;
  IF p_admitting_doctor_id IS NULL OR p_attending_doctor_id IS NULL THEN
    RAISE EXCEPTION 'Admitting and attending doctors are required.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.patient_admissions pa
     WHERE pa.business_id = p_business_id
       AND pa.patient_id = p_patient_id
       AND pa.status = 'admitted'
  ) THEN
    RAISE EXCEPTION 'This patient already has an open inpatient admission.' USING ERRCODE = '23505';
  END IF;

  SELECT hb.id, hb.daily_rate, hb.status, hb.current_admission_id
    INTO v_bed
    FROM public.hospital_beds hb
   WHERE hb.business_id = p_business_id
     AND hb.id = p_bed_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bed not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_bed.status <> 'available' OR v_bed.current_admission_id IS NOT NULL THEN
    RAISE EXCEPTION 'The selected bed is not available.' USING ERRCODE = '23505';
  END IF;

  v_admission_number := public.next_admission_number(p_business_id);

  INSERT INTO public.patient_admissions (
    business_id,
    visit_id,
    patient_id,
    admission_number,
    admitting_doctor_id,
    attending_doctor_id,
    admission_reason,
    admitted_at,
    expected_discharge_date,
    status
  ) VALUES (
    p_business_id,
    p_visit_id,
    p_patient_id,
    v_admission_number,
    p_admitting_doctor_id,
    p_attending_doctor_id,
    v_reason,
    v_admitted_at,
    p_expected_discharge_date,
    'admitted'
  )
  RETURNING id INTO v_admission_id;

  INSERT INTO public.bed_allocations (
    business_id,
    admission_id,
    bed_id,
    assigned_at,
    daily_rate_applied,
    billing_mode
  ) VALUES (
    p_business_id,
    v_admission_id,
    v_bed.id,
    v_admitted_at,
    v_bed.daily_rate,
    'daily'
  )
  RETURNING id INTO v_allocation_id;

  UPDATE public.hospital_beds
     SET status = 'occupied',
         current_admission_id = v_admission_id,
         updated_at = now()
   WHERE id = v_bed.id
     AND business_id = p_business_id;

  RETURN jsonb_build_object(
    'id', v_admission_id,
    'admission_number', v_admission_number,
    'allocation_id', v_allocation_id,
    'bed_id', v_bed.id,
    'status', 'admitted'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.transfer_patient_bed(
  p_business_id    uuid,
  p_admission_id   uuid,
  p_new_bed_id     uuid,
  p_reason         text DEFAULT NULL,
  p_transferred_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor          uuid := auth.uid();
  v_transferred_at timestamptz := COALESCE(p_transferred_at, now());
  v_admission      record;
  v_current_alloc  record;
  v_new_bed        record;
  v_new_alloc_id   uuid;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to transfer patients.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'inpatient_write') THEN
    RAISE EXCEPTION 'Not authorised to transfer patients for this business.' USING ERRCODE = '42501';
  END IF;

  SELECT pa.id, pa.status
    INTO v_admission
    FROM public.patient_admissions pa
   WHERE pa.business_id = p_business_id
     AND pa.id = p_admission_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admission not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_admission.status <> 'admitted' THEN
    RAISE EXCEPTION 'Only admitted patients can be transferred.' USING ERRCODE = '22023';
  END IF;

  SELECT ba.id, ba.bed_id
    INTO v_current_alloc
    FROM public.bed_allocations ba
   WHERE ba.business_id = p_business_id
     AND ba.admission_id = p_admission_id
     AND ba.released_at IS NULL
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This admission has no open bed allocation.' USING ERRCODE = 'P0002';
  END IF;
  IF p_new_bed_id = v_current_alloc.bed_id THEN
    RAISE EXCEPTION 'Select a different bed.' USING ERRCODE = '22023';
  END IF;

  SELECT hb.id, hb.daily_rate, hb.status, hb.current_admission_id
    INTO v_new_bed
    FROM public.hospital_beds hb
   WHERE hb.business_id = p_business_id
     AND hb.id = p_new_bed_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bed not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_new_bed.status <> 'available' OR v_new_bed.current_admission_id IS NOT NULL THEN
    RAISE EXCEPTION 'The selected bed is not available.' USING ERRCODE = '23505';
  END IF;

  UPDATE public.bed_allocations
     SET released_at = v_transferred_at
   WHERE id = v_current_alloc.id
     AND released_at IS NULL;

  UPDATE public.hospital_beds
     SET status = 'cleaning',
         current_admission_id = NULL,
         updated_at = v_transferred_at
   WHERE id = v_current_alloc.bed_id
     AND business_id = p_business_id;

  INSERT INTO public.bed_allocations (
    business_id,
    admission_id,
    bed_id,
    assigned_at,
    daily_rate_applied,
    billing_mode,
    transfer_reason
  ) VALUES (
    p_business_id,
    v_admission.id,
    v_new_bed.id,
    v_transferred_at,
    v_new_bed.daily_rate,
    'daily',
    NULLIF(btrim(COALESCE(p_reason, '')), '')
  )
  RETURNING id INTO v_new_alloc_id;

  UPDATE public.hospital_beds
     SET status = 'occupied',
         current_admission_id = v_admission.id,
         updated_at = v_transferred_at
   WHERE id = v_new_bed.id
     AND business_id = p_business_id;

  RETURN jsonb_build_object(
    'id', v_admission.id,
    'released_allocation_id', v_current_alloc.id,
    'new_allocation_id', v_new_alloc_id,
    'new_bed_id', v_new_bed.id,
    'status', 'admitted'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.discharge_patient(
  p_business_id        uuid,
  p_admission_id       uuid,
  p_discharge_summary  text DEFAULT NULL,
  p_discharge_condition text DEFAULT 'stable',
  p_discharged_at      timestamptz DEFAULT now(),
  p_bed_already_clean  boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor         uuid := auth.uid();
  v_discharged_at timestamptz := COALESCE(p_discharged_at, now());
  v_admission     record;
  v_open_alloc    record;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to discharge patients.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'inpatient_write') THEN
    RAISE EXCEPTION 'Not authorised to discharge patients for this business.' USING ERRCODE = '42501';
  END IF;

  SELECT pa.id, pa.status
    INTO v_admission
    FROM public.patient_admissions pa
   WHERE pa.business_id = p_business_id
     AND pa.id = p_admission_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admission not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_admission.status = 'discharged' THEN
    RAISE EXCEPTION 'This patient is already discharged.' USING ERRCODE = '22023';
  END IF;
  IF v_admission.status = 'cancelled' THEN
    RAISE EXCEPTION 'This admission was cancelled.' USING ERRCODE = '22023';
  END IF;

  SELECT ba.id, ba.bed_id
    INTO v_open_alloc
    FROM public.bed_allocations ba
   WHERE ba.business_id = p_business_id
     AND ba.admission_id = p_admission_id
     AND ba.released_at IS NULL
   FOR UPDATE;

  IF FOUND THEN
    UPDATE public.bed_allocations
       SET released_at = v_discharged_at
     WHERE id = v_open_alloc.id
       AND released_at IS NULL;

    UPDATE public.hospital_beds
       SET status = CASE WHEN COALESCE(p_bed_already_clean, false) THEN 'available' ELSE 'cleaning' END,
           current_admission_id = NULL,
           updated_at = v_discharged_at
     WHERE id = v_open_alloc.bed_id
       AND business_id = p_business_id;
  END IF;

  UPDATE public.patient_admissions
     SET status = 'discharged',
         discharged_at = v_discharged_at,
         discharge_summary = NULLIF(btrim(COALESCE(p_discharge_summary, '')), ''),
         discharge_condition = COALESCE(NULLIF(btrim(COALESCE(p_discharge_condition, '')), ''), 'stable'),
         updated_at = v_discharged_at
   WHERE id = v_admission.id
     AND business_id = p_business_id;

  RETURN jsonb_build_object(
    'id', v_admission.id,
    'released_allocation_id', v_open_alloc.id,
    'released_bed_id', v_open_alloc.bed_id,
    'status', 'discharged'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admit_patient_to_bed(uuid, uuid, uuid, uuid, uuid, uuid, text, date, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admit_patient_to_bed(uuid, uuid, uuid, uuid, uuid, uuid, text, date, timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.transfer_patient_bed(uuid, uuid, uuid, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_patient_bed(uuid, uuid, uuid, text, timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.discharge_patient(uuid, uuid, text, text, timestamptz, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discharge_patient(uuid, uuid, text, text, timestamptz, boolean) TO authenticated, service_role;
