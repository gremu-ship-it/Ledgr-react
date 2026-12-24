-- Forward-only healthcare lifecycle hardening.
-- Clinical rows are retained, branch-bound and mutated through atomic commands.

BEGIN;

ALTER TABLE public.patient_visits
  ADD COLUMN IF NOT EXISTS results_reviewed_at timestamptz;

-- A patient or visit is a retained clinical record, not an erasable parent.
-- Convert patient/visit cascades to RESTRICT so deleting a parent cannot erase
-- orders, notes, claims or audit history. Business deletion is intentionally
-- subject to the same retained-record safeguard.
DO $$
DECLARE
  fk record;
  definition text;
BEGIN
  FOR fk IN
    SELECT c.conrelid::regclass AS child_table, c.conname, c.oid
      FROM pg_constraint c
     WHERE c.contype = 'f'
       AND c.confrelid IN ('public.patients'::regclass, 'public.patient_visits'::regclass)
       AND c.confdeltype = 'c'
  LOOP
    definition := pg_get_constraintdef(fk.oid);
    definition := regexp_replace(definition, 'ON DELETE CASCADE', 'ON DELETE RESTRICT', 'i');
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.child_table, fk.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', fk.child_table, fk.conname, definition);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.healthcare_patient_integrity_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Patient records are retained clinical records and cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF current_user IN ('anon','authenticated','service_role') THEN
    RAISE EXCEPTION 'Patient registration and edits must use save_healthcare_patient.' USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS NULL OR NEW.business_id IS NULL OR NULLIF(btrim(COALESCE(NEW.mrn, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Patient identity, tenant and MRN are required.' USING ERRCODE = '23502';
  END IF;
  IF NEW.branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.branches br
     WHERE br.id = NEW.branch_id AND br.business_id = NEW.business_id
       AND br.deleted_at IS NULL
       AND (TG_OP = 'UPDATE' AND NEW.branch_id = OLD.branch_id OR br.is_active IS TRUE)
  ) THEN
    RAISE EXCEPTION 'Patient branch must belong to this business and be active when assigned.' USING ERRCODE = '23503';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.mrn IS DISTINCT FROM OLD.mrn THEN
      RAISE EXCEPTION 'Patient identity, tenant and MRN are immutable.' USING ERRCODE = '42501';
    END IF;
    IF NEW.branch_id IS DISTINCT FROM OLD.branch_id AND EXISTS (
      SELECT 1 FROM public.patient_visits pv
       WHERE pv.patient_id = OLD.id AND pv.business_id = OLD.business_id
    ) THEN
      RAISE EXCEPTION 'A patient with retained visit history cannot be reassigned to another branch.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_patient_integrity_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_patient_integrity ON public.patients;
CREATE TRIGGER trg_healthcare_patient_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_patient_integrity_guard();

-- Patient registration and edits use one audited, server-authorized command.
-- Read access remains branch-scoped; raw client mutation policies are removed.
DROP POLICY IF EXISTS patients_write ON public.patients;
DROP POLICY IF EXISTS patients_insert ON public.patients;
DROP POLICY IF EXISTS patients_update ON public.patients;
DROP POLICY IF EXISTS patients_delete ON public.patients;

CREATE OR REPLACE FUNCTION public.save_healthcare_patient(
  p_business_id uuid,
  p_patient_id uuid DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_patient jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_patient public.patients%ROWTYPE;
  v_branch_id uuid := p_branch_id;
  v_first_name text;
  v_last_name text;
  v_gender text;
  v_blood_group text;
  v_billing_type text;
  v_status text;
  v_allergies text[];
  v_conditions text[];
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_patient IS NULL
     OR jsonb_typeof(p_patient) <> 'object' THEN
    RAISE EXCEPTION 'Business and patient data are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.businesses b, LATERAL unnest(COALESCE(b.operating_models, ARRAY[]::text[])) model
     WHERE b.id=p_business_id AND upper(model)='HEALTHCARE'
  ) OR NOT public.can_access_healthcare_station(p_business_id,'patients_write') THEN
    RAISE EXCEPTION 'Not authorized to save patients for this business.' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_patient->'allergies') NOT IN ('array','null') AND p_patient ? 'allergies' THEN
    RAISE EXCEPTION 'Patient allergies must be a list.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_patient->'chronic_conditions') NOT IN ('array','null') AND p_patient ? 'chronic_conditions' THEN
    RAISE EXCEPTION 'Patient chronic conditions must be a list.' USING ERRCODE = '22023';
  END IF;

  IF p_patient_id IS NOT NULL THEN
    SELECT * INTO v_patient FROM public.patients
     WHERE id=p_patient_id AND business_id=p_business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Patient not found.' USING ERRCODE = 'P0002'; END IF;
    IF v_branch_id IS NULL THEN v_branch_id := v_patient.branch_id; END IF;
  END IF;
  IF v_branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,v_branch_id)
     OR NOT EXISTS (SELECT 1 FROM public.branches br WHERE br.id=v_branch_id
       AND br.business_id=p_business_id AND br.is_active IS TRUE AND br.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Select an active healthcare branch you are authorized to access.' USING ERRCODE = '42501';
  END IF;

  v_first_name := NULLIF(btrim(COALESCE(p_patient->>'first_name', CASE WHEN p_patient_id IS NOT NULL THEN v_patient.first_name END, '')),'');
  v_last_name := NULLIF(btrim(COALESCE(p_patient->>'last_name', CASE WHEN p_patient_id IS NOT NULL THEN v_patient.last_name END, '')),'');
  IF v_first_name IS NULL OR v_last_name IS NULL THEN
    RAISE EXCEPTION 'Patient first and last names are required.' USING ERRCODE = '22023';
  END IF;
  v_gender := CASE WHEN p_patient ? 'gender' THEN NULLIF(p_patient->>'gender','')
                   WHEN p_patient_id IS NOT NULL THEN v_patient.gender END;
  IF v_gender IS NOT NULL AND v_gender NOT IN ('male','female','other') THEN
    RAISE EXCEPTION 'Patient gender is invalid.' USING ERRCODE = '22023';
  END IF;
  v_blood_group := CASE WHEN p_patient ? 'blood_group' THEN COALESCE(NULLIF(p_patient->>'blood_group',''),'Unknown')
                        WHEN p_patient_id IS NOT NULL THEN v_patient.blood_group ELSE 'Unknown' END;
  IF v_blood_group NOT IN ('A+','A-','B+','B-','AB+','AB-','O+','O-','Unknown') THEN
    RAISE EXCEPTION 'Patient blood group is invalid.' USING ERRCODE = '22023';
  END IF;
  v_billing_type := CASE WHEN p_patient ? 'billing_type' THEN COALESCE(NULLIF(p_patient->>'billing_type',''),'cash')
                         WHEN p_patient_id IS NOT NULL THEN v_patient.billing_type ELSE 'cash' END;
  IF v_billing_type NOT IN ('cash','insurance','corporate') THEN
    RAISE EXCEPTION 'Patient billing type is invalid.' USING ERRCODE = '22023';
  END IF;
  v_status := CASE WHEN p_patient ? 'status' THEN COALESCE(NULLIF(p_patient->>'status',''),'active')
                   WHEN p_patient_id IS NOT NULL THEN v_patient.status ELSE 'active' END;
  IF v_status NOT IN ('active','inactive','archived') THEN
    RAISE EXCEPTION 'Patient status is invalid.' USING ERRCODE = '22023';
  END IF;
  IF p_patient ? 'allergies' THEN
    v_allergies := CASE WHEN jsonb_typeof(p_patient->'allergies')='array'
      THEN ARRAY(SELECT jsonb_array_elements_text(p_patient->'allergies')) ELSE NULL END;
  ELSIF p_patient_id IS NOT NULL THEN v_allergies := v_patient.allergies;
  END IF;
  IF p_patient ? 'chronic_conditions' THEN
    v_conditions := CASE WHEN jsonb_typeof(p_patient->'chronic_conditions')='array'
      THEN ARRAY(SELECT jsonb_array_elements_text(p_patient->'chronic_conditions')) ELSE NULL END;
  ELSIF p_patient_id IS NOT NULL THEN v_conditions := v_patient.chronic_conditions;
  END IF;

  IF p_patient_id IS NULL THEN
    INSERT INTO public.patients (
      business_id, branch_id, mrn, first_name, last_name, date_of_birth, gender,
      phone, email, address, national_id, blood_group, allergies, chronic_conditions,
      emergency_contact_name, emergency_contact_phone, billing_type,
      insurance_provider, insurance_policy_number, insurance_member_id, status
    ) VALUES (
      p_business_id, v_branch_id,
      public.next_patient_mrn(p_business_id, EXTRACT(YEAR FROM CURRENT_DATE)::integer),
      v_first_name, v_last_name,
      NULLIF(p_patient->>'date_of_birth','')::date, v_gender,
      NULLIF(btrim(COALESCE(p_patient->>'phone','')),''),
      NULLIF(btrim(COALESCE(p_patient->>'email','')),''),
      NULLIF(btrim(COALESCE(p_patient->>'address','')),''),
      NULLIF(btrim(COALESCE(p_patient->>'national_id','')),''),
      v_blood_group, v_allergies, v_conditions,
      NULLIF(btrim(COALESCE(p_patient->>'emergency_contact_name','')),''),
      NULLIF(btrim(COALESCE(p_patient->>'emergency_contact_phone','')),''),
      v_billing_type,
      NULLIF(btrim(COALESCE(p_patient->>'insurance_provider','')),''),
      NULLIF(btrim(COALESCE(p_patient->>'insurance_policy_number','')),''),
      NULLIF(btrim(COALESCE(p_patient->>'insurance_member_id','')),''), v_status
    ) RETURNING * INTO v_patient;
  ELSE
    UPDATE public.patients SET
      branch_id = v_branch_id,
      first_name = v_first_name,
      last_name = v_last_name,
      date_of_birth = CASE WHEN p_patient ? 'date_of_birth' THEN NULLIF(p_patient->>'date_of_birth','')::date ELSE v_patient.date_of_birth END,
      gender = v_gender,
      phone = CASE WHEN p_patient ? 'phone' THEN NULLIF(btrim(COALESCE(p_patient->>'phone','')),'') ELSE v_patient.phone END,
      email = CASE WHEN p_patient ? 'email' THEN NULLIF(btrim(COALESCE(p_patient->>'email','')),'') ELSE v_patient.email END,
      address = CASE WHEN p_patient ? 'address' THEN NULLIF(btrim(COALESCE(p_patient->>'address','')),'') ELSE v_patient.address END,
      national_id = CASE WHEN p_patient ? 'national_id' THEN NULLIF(btrim(COALESCE(p_patient->>'national_id','')),'') ELSE v_patient.national_id END,
      blood_group = v_blood_group,
      allergies = v_allergies,
      chronic_conditions = v_conditions,
      emergency_contact_name = CASE WHEN p_patient ? 'emergency_contact_name' THEN NULLIF(btrim(COALESCE(p_patient->>'emergency_contact_name','')),'') ELSE v_patient.emergency_contact_name END,
      emergency_contact_phone = CASE WHEN p_patient ? 'emergency_contact_phone' THEN NULLIF(btrim(COALESCE(p_patient->>'emergency_contact_phone','')),'') ELSE v_patient.emergency_contact_phone END,
      billing_type = v_billing_type,
      insurance_provider = CASE WHEN p_patient ? 'insurance_provider' THEN NULLIF(btrim(COALESCE(p_patient->>'insurance_provider','')),'') ELSE v_patient.insurance_provider END,
      insurance_policy_number = CASE WHEN p_patient ? 'insurance_policy_number' THEN NULLIF(btrim(COALESCE(p_patient->>'insurance_policy_number','')),'') ELSE v_patient.insurance_policy_number END,
      insurance_member_id = CASE WHEN p_patient ? 'insurance_member_id' THEN NULLIF(btrim(COALESCE(p_patient->>'insurance_member_id','')),'') ELSE v_patient.insurance_member_id END,
      status = v_status,
      updated_at = now()
    WHERE id=p_patient_id AND business_id=p_business_id
    RETURNING * INTO v_patient;
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows<>1 THEN RAISE EXCEPTION 'Patient changed while saving; refresh and retry.' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN to_jsonb(v_patient);
END;
$function$;
REVOKE ALL ON FUNCTION public.save_healthcare_patient(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_healthcare_patient(uuid,uuid,uuid,jsonb) TO authenticated, service_role;

-- Visit creation and lifecycle changes are commands; raw client INSERT/DELETE
-- and sensitive stage/finalization writes are not exposed by PostgREST.
DROP POLICY IF EXISTS "patient_visits_write" ON public.patient_visits;
DROP POLICY IF EXISTS patient_visits_insert ON public.patient_visits;
DROP POLICY IF EXISTS patient_visits_update ON public.patient_visits;
CREATE POLICY patient_visits_update ON public.patient_visits
  FOR UPDATE TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'patients_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'patients_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

CREATE OR REPLACE FUNCTION public.healthcare_patient_visit_integrity_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_patient_business uuid;
  v_patient_branch uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Patient visits are retained clinical records and cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' AND current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Patient visits are created only through an authorized check-in command.' USING ERRCODE = '42501';
  END IF;

  SELECT p.business_id, p.branch_id
    INTO v_patient_business, v_patient_branch
    FROM public.patients p
   WHERE p.id = NEW.patient_id;
  IF NOT FOUND OR v_patient_business IS DISTINCT FROM NEW.business_id THEN
    RAISE EXCEPTION 'Visit patient must belong to the same business.' USING ERRCODE = '23503';
  END IF;
  IF v_patient_branch IS NOT NULL AND NEW.branch_id IS DISTINCT FROM v_patient_branch THEN
    RAISE EXCEPTION 'Visit branch must match the registered patient branch.' USING ERRCODE = '42501';
  END IF;
  IF NEW.branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.branches br
     WHERE br.id = NEW.branch_id AND br.business_id = NEW.business_id
       AND br.is_active IS TRUE AND br.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Visit branch is not an active branch of this business.' USING ERRCODE = '23503';
  END IF;
  IF NEW.meeting_url IS NOT NULL AND (
       NEW.visit_type <> 'telemedicine'
       OR NEW.meeting_url !~ '^https://meet\.jit\.si/Ledgr-[A-Za-z0-9-]+(#config\.prejoinPageEnabled=false)?$'
  ) THEN
    RAISE EXCEPTION 'Telemedicine meetings must use a valid private clinic room URL.' USING ERRCODE = '22023';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
       OR NEW.visit_number IS DISTINCT FROM OLD.visit_number
       OR NEW.visit_date IS DISTINCT FROM OLD.visit_date
       OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
       OR NEW.queue_token IS DISTINCT FROM OLD.queue_token THEN
      RAISE EXCEPTION 'Visit identity, tenant, patient, number, date, type and branch are immutable.' USING ERRCODE = '42501';
    END IF;

    IF current_user IN ('anon', 'authenticated', 'service_role') AND (
         NEW.stage IS DISTINCT FROM OLD.stage
      OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
      OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
      OR NEW.copay_invoice_id IS DISTINCT FROM OLD.copay_invoice_id
      OR NEW.has_pending_lab IS DISTINCT FROM OLD.has_pending_lab
      OR NEW.has_pending_radiology IS DISTINCT FROM OLD.has_pending_radiology
      OR NEW.has_pending_procedure IS DISTINCT FROM OLD.has_pending_procedure
      OR NEW.results_ready_for_review IS DISTINCT FROM OLD.results_ready_for_review
      OR NEW.results_ready_at IS DISTINCT FROM OLD.results_ready_at
      OR NEW.results_reviewed_at IS DISTINCT FROM OLD.results_reviewed_at
      OR NEW.triaged_at IS DISTINCT FROM OLD.triaged_at
      OR NEW.triaged_by IS DISTINCT FROM OLD.triaged_by
      OR NEW.acuity_level IS DISTINCT FROM OLD.acuity_level
      OR NEW.systolic_bp IS DISTINCT FROM OLD.systolic_bp
      OR NEW.diastolic_bp IS DISTINCT FROM OLD.diastolic_bp
      OR NEW.heart_rate IS DISTINCT FROM OLD.heart_rate
      OR NEW.temperature IS DISTINCT FROM OLD.temperature
      OR NEW.respiratory_rate IS DISTINCT FROM OLD.respiratory_rate
      OR NEW.oxygen_saturation IS DISTINCT FROM OLD.oxygen_saturation
      OR NEW.weight_kg IS DISTINCT FROM OLD.weight_kg
      OR NEW.height_cm IS DISTINCT FROM OLD.height_cm
      OR NEW.blood_sugar_mg_dl IS DISTINCT FROM OLD.blood_sugar_mg_dl
      OR NEW.triage_notes IS DISTINCT FROM OLD.triage_notes
      OR NEW.visit_type IS DISTINCT FROM OLD.visit_type
      OR NEW.attending_doctor_id IS DISTINCT FROM OLD.attending_doctor_id
      OR NEW.meeting_url IS DISTINCT FROM OLD.meeting_url
      OR NEW.telemedicine_status IS DISTINCT FROM OLD.telemedicine_status
      OR NEW.telemedicine_started_at IS DISTINCT FROM OLD.telemedicine_started_at
      OR NEW.telemedicine_ended_at IS DISTINCT FROM OLD.telemedicine_ended_at
      OR NEW.telemedicine_notes IS DISTINCT FROM OLD.telemedicine_notes
    ) THEN
      RAISE EXCEPTION 'Visit stage, triage, clinical, telemedicine, diagnostic and billing links must use an authorized healthcare command.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_patient_visit_integrity_guard() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_healthcare_patient_visit_integrity ON public.patient_visits;
CREATE TRIGGER trg_healthcare_patient_visit_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON public.patient_visits
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_patient_visit_integrity_guard();

-- Rebuild healthcare lifecycle RPCs use SECURITY DEFINER and bypass client
-- table policies. Raw client updates/deletes are also blocked by these guards.
CREATE OR REPLACE FUNCTION public.healthcare_lab_order_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Laboratory orders are changed only through authorized clinical commands.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Laboratory orders are retained clinical records and cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (
       NEW.id IS DISTINCT FROM OLD.id
    OR NEW.business_id IS DISTINCT FROM OLD.business_id
    OR NEW.visit_id IS DISTINCT FROM OLD.visit_id
    OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
    OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
    OR (OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at)
  ) THEN
    RAISE EXCEPTION 'Verified laboratory order identity and finalization are immutable.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_lab_order_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_lab_order_mutation_guard ON public.lab_orders;
CREATE TRIGGER trg_healthcare_lab_order_mutation_guard
  BEFORE UPDATE OR DELETE ON public.lab_orders
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_lab_order_mutation_guard();

CREATE OR REPLACE FUNCTION public.healthcare_lab_item_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Laboratory results are changed only through authorized clinical commands.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Laboratory items are retained; remove or rebuild them only through an open-order command.' USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.business_id IS DISTINCT FROM OLD.business_id
     OR NEW.lab_order_id IS DISTINCT FROM OLD.lab_order_id THEN
    RAISE EXCEPTION 'Laboratory item identity, tenant and parent order are immutable.' USING ERRCODE = '42501';
  END IF;
  IF OLD.verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'Verified laboratory results are immutable.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_lab_item_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_lab_item_mutation_guard ON public.lab_order_items;
CREATE TRIGGER trg_healthcare_lab_item_mutation_guard
  BEFORE UPDATE OR DELETE ON public.lab_order_items
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_lab_item_mutation_guard();

CREATE OR REPLACE FUNCTION public.healthcare_lab_specimen_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Laboratory specimens are changed only through authorized clinical commands.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Collected laboratory specimens are retained and cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.business_id IS DISTINCT FROM OLD.business_id
     OR NEW.lab_order_id IS DISTINCT FROM OLD.lab_order_id
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'Laboratory specimen identity, tenant, branch and parent order are immutable.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_lab_specimen_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_lab_specimen_mutation_guard ON public.lab_specimens;
CREATE TRIGGER trg_healthcare_lab_specimen_mutation_guard
  BEFORE UPDATE OR DELETE ON public.lab_specimens
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_lab_specimen_mutation_guard();

-- Diagnostic records are read directly; all creates/updates flow through
-- commands with branch checks and transactional visit reconciliation.
DROP POLICY IF EXISTS "lab_orders_write" ON public.lab_orders;
DROP POLICY IF EXISTS lab_orders_write ON public.lab_orders;
DROP POLICY IF EXISTS lab_order_items_write ON public.lab_order_items;
DROP POLICY IF EXISTS "lab_order_items_write" ON public.lab_order_items;
DROP POLICY IF EXISTS "lab_specimens_write" ON public.lab_specimens;
DROP POLICY IF EXISTS lab_specimens_write ON public.lab_specimens;
DROP POLICY IF EXISTS radiology_orders_write ON public.radiology_orders;
DROP POLICY IF EXISTS "radiology_orders_write" ON public.radiology_orders;
DROP POLICY IF EXISTS radiology_order_items_write ON public.radiology_order_items;
DROP POLICY IF EXISTS "radiology_order_items_write" ON public.radiology_order_items;

CREATE OR REPLACE FUNCTION public.healthcare_radiology_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Radiology orders and reports are changed only through authorized clinical commands.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Radiology orders and reports are retained clinical records and cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'radiology_orders' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.visit_id IS DISTINCT FROM OLD.visit_id
       OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
       OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
       OR NEW.order_number IS DISTINCT FROM OLD.order_number THEN
      RAISE EXCEPTION 'Radiology order identity, tenant, visit, patient, branch and number are immutable.' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_TABLE_NAME = 'radiology_order_items' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.radiology_order_id IS DISTINCT FROM OLD.radiology_order_id THEN
      RAISE EXCEPTION 'Radiology item identity, tenant and parent order are immutable.' USING ERRCODE = '42501';
    END IF;
    IF OLD.status IN ('completed','cancelled') AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'Completed or cancelled radiology reports are final and cannot be changed.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'radiology_orders'
     AND OLD.status IN ('completed','cancelled')
     AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Completed or cancelled radiology orders are final and cannot be changed.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_radiology_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_radiology_order_mutation_guard ON public.radiology_orders;
CREATE TRIGGER trg_healthcare_radiology_order_mutation_guard
  BEFORE UPDATE OR DELETE ON public.radiology_orders
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_radiology_mutation_guard();
DROP TRIGGER IF EXISTS trg_healthcare_radiology_item_mutation_guard ON public.radiology_order_items;
CREATE TRIGGER trg_healthcare_radiology_item_mutation_guard
  BEFORE UPDATE OR DELETE ON public.radiology_order_items
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_radiology_mutation_guard();

-- Replace the permissive lab mutation policies with read-only access. Existing
-- atomic SECURITY DEFINER workflows retain their authorized write path.
DROP POLICY IF EXISTS lab_orders_select ON public.lab_orders;
DROP POLICY IF EXISTS "lab_orders_select" ON public.lab_orders;
CREATE POLICY lab_orders_select ON public.lab_orders
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'lab_read')
         AND public.can_access_healthcare_branch(business_id, branch_id));
DROP POLICY IF EXISTS lab_order_items_select ON public.lab_order_items;
DROP POLICY IF EXISTS "lab_order_items_select" ON public.lab_order_items;
CREATE POLICY lab_order_items_select ON public.lab_order_items
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.lab_orders lo
     WHERE lo.id = lab_order_items.lab_order_id
       AND public.can_access_healthcare_station(lo.business_id, 'lab_read')
       AND public.can_access_healthcare_branch(lo.business_id, lo.branch_id)
  ));
DROP POLICY IF EXISTS lab_specimens_select ON public.lab_specimens;
DROP POLICY IF EXISTS "lab_specimens_select" ON public.lab_specimens;
CREATE POLICY lab_specimens_select ON public.lab_specimens
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'lab_read')
         AND public.can_access_healthcare_branch(business_id, branch_id));

DROP POLICY IF EXISTS radiology_orders_select ON public.radiology_orders;
DROP POLICY IF EXISTS "radiology_orders_select" ON public.radiology_orders;
CREATE POLICY radiology_orders_select ON public.radiology_orders
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'radiology_read')
         AND public.can_access_healthcare_branch(business_id, branch_id));
DROP POLICY IF EXISTS radiology_order_items_select ON public.radiology_order_items;
DROP POLICY IF EXISTS "radiology_order_items_select" ON public.radiology_order_items;
CREATE POLICY radiology_order_items_select ON public.radiology_order_items
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.radiology_orders ro
     WHERE ro.id = radiology_order_items.radiology_order_id
       AND public.can_access_healthcare_station(ro.business_id, 'radiology_read')
       AND public.can_access_healthcare_branch(ro.business_id, ro.branch_id)
  ));

-- Reconciliation is idempotent and never reopens a terminal visit. Results
-- return to the doctor once all tracked diagnostic orders are closed, and stay
-- reviewed until a new diagnostic order is created.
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
  v_has_diagnostics boolean;
  v_ready boolean;
  v_terminal boolean;
  v_rows integer;
BEGIN
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found during diagnostics reconciliation.' USING ERRCODE = 'P0002'; END IF;

  SELECT EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id)
      OR EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id)
      OR EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id)
    INTO v_has_diagnostics;
  SELECT EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id AND lo.status NOT IN ('completed','cancelled')) INTO v_lab;
  SELECT EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id AND ro.status NOT IN ('completed','cancelled')) INTO v_radiology;
  SELECT EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id AND po.status NOT IN ('completed','cancelled')) INTO v_procedure;

  v_terminal := v_visit.stage IN ('completed','cancelled','admitted');
  v_ready := v_has_diagnostics AND NOT (v_lab OR v_radiology OR v_procedure)
             AND NOT v_terminal AND v_visit.results_reviewed_at IS NULL;
  UPDATE public.patient_visits
     SET has_pending_lab = v_lab,
         has_pending_radiology = v_radiology,
         has_pending_procedure = v_procedure,
         stage = CASE
           WHEN v_ready THEN 'results_review'
           WHEN NOT (v_lab OR v_radiology OR v_procedure) THEN stage
           WHEN stage IN ('in_lab','in_radiology') THEN 'in_diagnostics'
           ELSE stage
         END,
         results_ready_for_review = v_ready,
         results_ready_at = CASE WHEN v_ready THEN COALESCE(results_ready_at,now()) ELSE NULL END,
         results_reviewed_at = CASE WHEN v_lab OR v_radiology OR v_procedure THEN NULL ELSE results_reviewed_at END,
         updated_at = now()
   WHERE id=p_visit_id AND business_id=p_business_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Visit changed during diagnostics reconciliation.' USING ERRCODE='40001'; END IF;
  RETURN jsonb_build_object('has_pending_lab',v_lab,'has_pending_radiology',v_radiology,
    'has_pending_procedure',v_procedure,'results_ready_for_review',v_ready);
END;
$function$;
REVOKE ALL ON FUNCTION public._hc_reconcile_visit_diagnostics(uuid,uuid) FROM PUBLIC, anon, authenticated;

-- Lab result entry is a single lock-ordered command: order -> item -> specimen.
CREATE OR REPLACE FUNCTION public.record_lab_result(
  p_business_id uuid,
  p_lab_item_id uuid,
  p_result_value text,
  p_reference_range text,
  p_unit_of_measure text DEFAULT NULL,
  p_min_normal numeric DEFAULT NULL,
  p_max_normal numeric DEFAULT NULL,
  p_critical_low numeric DEFAULT NULL,
  p_critical_high numeric DEFAULT NULL,
  p_technician_notes text DEFAULT NULL,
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
  v_item public.lab_order_items%ROWTYPE;
  v_specimen public.lab_specimens%ROWTYPE;
  v_value text := NULLIF(btrim(COALESCE(p_result_value, '')), '');
  v_numeric_text text;
  v_numeric numeric;
  v_result_status text;
  v_value_upper text;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_lab_item_id IS NULL THEN
    RAISE EXCEPTION 'Business and laboratory item are required.' USING ERRCODE = '22023';
  END IF;
  IF length(COALESCE(p_result_value, '')) > 512 THEN
    RAISE EXCEPTION 'Laboratory result is too long.' USING ERRCODE = '22023';
  END IF;
  IF p_technician_id IS NOT NULL AND p_technician_id <> auth.uid() THEN
    RAISE EXCEPTION 'A result must be attributed to the signed-in laboratory user.' USING ERRCODE = '42501';
  END IF;
  IF p_min_normal IS NOT NULL AND p_max_normal IS NOT NULL AND p_min_normal > p_max_normal THEN
    RAISE EXCEPTION 'The lower reference bound cannot exceed the upper bound.' USING ERRCODE = '22023';
  END IF;
  IF p_critical_low IS NOT NULL AND p_critical_high IS NOT NULL AND p_critical_low > p_critical_high THEN
    RAISE EXCEPTION 'The critical lower bound cannot exceed the upper bound.' USING ERRCODE = '22023';
  END IF;

  SELECT lo.* INTO v_order
    FROM public.lab_orders lo
    JOIN public.lab_order_items li ON li.lab_order_id = lo.id
   WHERE li.id = p_lab_item_id AND li.business_id = p_business_id
     AND lo.business_id = p_business_id
   FOR UPDATE OF lo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Laboratory item not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'lab_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized to enter a result for this laboratory branch.' USING ERRCODE = '42501';
  END IF;
  IF v_order.status NOT IN ('ordered', 'sample_collected') THEN
    RAISE EXCEPTION 'This laboratory order is not open for result entry.' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_item FROM public.lab_order_items
   WHERE id = p_lab_item_id AND business_id = p_business_id
   FOR UPDATE;
  IF NOT FOUND OR v_item.verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'This laboratory result is already verified or no longer available.' USING ERRCODE = '23514';
  END IF;
  IF v_item.specimen_id IS NULL THEN
    RAISE EXCEPTION 'Collect a specimen before entering laboratory results.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_specimen FROM public.lab_specimens
   WHERE id = v_item.specimen_id AND business_id = p_business_id
   FOR UPDATE;
  IF NOT FOUND OR v_specimen.status NOT IN ('collected', 'in_analysis') THEN
    RAISE EXCEPTION 'The attached specimen is not available for result entry.' USING ERRCODE = '23514';
  END IF;

  -- Classification is server-derived. A client cannot label a numeric or
  -- qualitative result as normal to bypass critical/abnormal worklist flags.
  IF v_value IS NULL THEN
    v_result_status := 'pending';
  ELSE
    v_numeric_text := v_value;
    IF v_numeric_text ~ '^[+-]?[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?$' THEN
      v_numeric_text := replace(v_numeric_text, ',', '');
    ELSIF v_numeric_text ~ '^[+-]?[0-9]+,[0-9]{1,2}$' THEN
      v_numeric_text := replace(v_numeric_text, ',', '.');
    END IF;

    IF v_numeric_text ~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$' THEN
      v_numeric := v_numeric_text::numeric;
      IF (p_critical_low IS NOT NULL AND v_numeric <= p_critical_low)
         OR (p_critical_high IS NOT NULL AND v_numeric >= p_critical_high) THEN
        v_result_status := 'critical';
      ELSIF (p_min_normal IS NOT NULL AND v_numeric < p_min_normal)
         OR (p_max_normal IS NOT NULL AND v_numeric > p_max_normal) THEN
        v_result_status := 'abnormal';
      ELSE
        v_result_status := 'normal';
      END IF;
    ELSE
      v_value_upper := upper(v_value);
      IF v_value_upper ~ '(^|[^[:alnum:]])(CRITICAL|PANIC)([^[:alnum:]]|$)' THEN
        v_result_status := 'critical';
      ELSIF v_value_upper ~ '(^|[^[:alnum:]])(NON[- ]?REACTIVE|NOT DETECTED|NEGATIVE|NORMAL)([^[:alnum:]]|$)' THEN
        v_result_status := 'normal';
      ELSIF v_value_upper ~ '(^|[^[:alnum:]])(POSITIVE|REACTIVE|ABNORMAL|DETECTED)([^[:alnum:]]|$)' THEN
        v_result_status := 'abnormal';
      ELSE
        v_result_status := 'normal';
      END IF;
    END IF;
  END IF;

  UPDATE public.lab_order_items
     SET result_value = v_value,
         reference_range = NULLIF(btrim(COALESCE(p_reference_range, '')), ''),
         result_status = v_result_status,
         unit_of_measure = NULLIF(btrim(COALESCE(p_unit_of_measure, '')), ''),
         min_normal = p_min_normal,
         max_normal = p_max_normal,
         critical_low = p_critical_low,
         critical_high = p_critical_high,
         technician_notes = NULLIF(btrim(COALESCE(p_technician_notes, '')), ''),
         technician_id = COALESCE(p_technician_id, auth.uid()),
         completed_at = CASE WHEN v_result_status = 'pending' THEN NULL ELSE now() END,
         updated_at = now()
   WHERE id = v_item.id AND business_id = p_business_id AND verified_at IS NULL
   RETURNING * INTO v_item;
  IF NOT FOUND THEN RAISE EXCEPTION 'Laboratory result changed during entry; refresh and retry.' USING ERRCODE = '40001'; END IF;

  IF v_result_status <> 'pending' AND v_specimen.status = 'collected' THEN
    UPDATE public.lab_specimens SET status = 'in_analysis', updated_at = now()
     WHERE id = v_specimen.id AND business_id = p_business_id AND status = 'collected';
  END IF;
  RETURN to_jsonb(v_item);
END;
$function$;
REVOKE ALL ON FUNCTION public.record_lab_result(uuid,uuid,text,text,text,numeric,numeric,numeric,numeric,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_lab_result(uuid,uuid,text,text,text,numeric,numeric,numeric,numeric,text,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_lab_specimen_status(
  p_business_id uuid,
  p_specimen_id uuid,
  p_status text,
  p_rejection_reason text DEFAULT NULL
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
  v_reason text := NULLIF(btrim(COALESCE(p_rejection_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_specimen_id IS NULL OR p_status IS NULL
     OR p_status NOT IN ('in_analysis', 'rejected') THEN
    RAISE EXCEPTION 'Business, specimen and a valid specimen status are required.' USING ERRCODE = '22023';
  END IF;
  IF p_status = 'rejected' AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required when rejecting a specimen.' USING ERRCODE = '22023';
  END IF;

  SELECT lo.* INTO v_order
    FROM public.lab_orders lo
    JOIN public.lab_specimens ls ON ls.lab_order_id = lo.id
   WHERE ls.id = p_specimen_id AND ls.business_id = p_business_id
     AND lo.business_id = p_business_id
   FOR UPDATE OF lo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Laboratory specimen not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'lab_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized to update this laboratory specimen.' USING ERRCODE = '42501';
  END IF;
  IF v_order.status NOT IN ('ordered', 'sample_collected') THEN
    RAISE EXCEPTION 'This laboratory order is closed.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_specimen FROM public.lab_specimens
   WHERE id = p_specimen_id AND business_id = p_business_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Laboratory specimen not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_specimen.status = p_status
     AND (p_status <> 'rejected' OR v_specimen.rejection_reason = v_reason) THEN
    RETURN to_jsonb(v_specimen);
  END IF;
  IF p_status = 'in_analysis' AND v_specimen.status <> 'collected' THEN
    RAISE EXCEPTION 'Only a collected specimen can enter analysis.' USING ERRCODE = '23514';
  END IF;
  IF p_status = 'rejected' AND v_specimen.status NOT IN ('collected', 'in_analysis') THEN
    RAISE EXCEPTION 'Only a collected or in-analysis specimen can be rejected.' USING ERRCODE = '23514';
  END IF;

  UPDATE public.lab_specimens
     SET status = p_status,
         rejection_reason = CASE WHEN p_status = 'rejected' THEN v_reason ELSE NULL END,
         updated_at = now()
   WHERE id = v_specimen.id AND business_id = p_business_id
   RETURNING * INTO v_specimen;
  RETURN to_jsonb(v_specimen);
END;
$function$;
REVOKE ALL ON FUNCTION public.update_lab_specimen_status(uuid,uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_lab_specimen_status(uuid,uuid,text,text) TO authenticated, service_role;

-- Atomic radiology requisition, report sign-off, status changes and visit loopback.
CREATE OR REPLACE FUNCTION public.create_radiology_order(
  p_business_id uuid,
  p_visit_id uuid,
  p_patient_id uuid,
  p_doctor_id uuid,
  p_items jsonb,
  p_clinical_indication text DEFAULT NULL,
  p_urgency text DEFAULT 'routine'
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_order public.radiology_orders%ROWTYPE;
  v_item jsonb;
  v_modality text;
  v_name text;
  v_price numeric;
  v_count integer;
  v_year integer := EXTRACT(YEAR FROM CURRENT_DATE)::integer;
  v_max bigint;
  v_next bigint;
  v_number text;
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL
     OR p_patient_id IS NULL OR p_doctor_id IS NULL OR p_items IS NULL
     OR jsonb_typeof(p_items) <> 'array' OR p_urgency IS NULL
     OR p_urgency NOT IN ('routine', 'urgent', 'stat') THEN
    RAISE EXCEPTION 'Business, visit, patient, doctor, valid urgency and scan items are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'radiology_write') THEN
    RAISE EXCEPTION 'Not authorized to order imaging for this business.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id AND patient_id = p_patient_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE = 'P0002'; END IF;
  IF v_visit.stage IN ('completed', 'cancelled', 'admitted') THEN
    RAISE EXCEPTION 'Imaging cannot be ordered for a closed or admitted visit.' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.business_users bu
     WHERE bu.business_id=p_business_id AND bu.user_id=p_doctor_id
       AND bu.is_active IS TRUE AND bu.clinical_role IN ('clinician','medical_director')
  ) THEN
    RAISE EXCEPTION 'The ordering doctor must be an active clinician in this business.' USING ERRCODE = '42501';
  END IF;
  IF v_visit.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this radiology branch.' USING ERRCODE = '42501';
  END IF;
  IF jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 50 THEN
    RAISE EXCEPTION 'A radiology order must contain between one and fifty scans.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(MAX(substring(order_number FROM '[0-9]+$')::bigint), 0)
    INTO v_max FROM public.radiology_orders
   WHERE business_id = p_business_id AND order_number ~ ('^RAD-' || v_year::text || '-[0-9]+$');
  v_next := public._hc_reserve_document_counter(p_business_id, 'radiology_order', 'business', v_year::text, v_max);
  v_number := 'RAD-' || v_year::text || '-' || lpad(v_next::text, 4, '0');

  INSERT INTO public.radiology_orders (
    business_id, branch_id, visit_id, patient_id, doctor_id, order_number,
    status, urgency, clinical_indication, ordered_at
  ) VALUES (
    p_business_id, v_visit.branch_id, p_visit_id, p_patient_id, p_doctor_id, v_number,
    'ordered', p_urgency, NULLIF(btrim(COALESCE(p_clinical_indication, '')), ''), now()
  ) RETURNING * INTO v_order;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_modality := v_item->>'modality';
    v_name := NULLIF(btrim(COALESCE(v_item->>'procedureName', v_item->>'procedure_name', '')), '');
    v_price := COALESCE(NULLIF(COALESCE(v_item->>'unitPrice', v_item->>'unit_price', ''), '')::numeric, 0);
    IF v_modality IS NULL OR v_modality NOT IN ('xray', 'ultrasound', 'ct', 'mri', 'ecg', 'echo', 'mammography', 'other')
       OR v_name IS NULL OR length(v_name) > 200 OR v_price < 0
       OR v_price::text IN ('NaN','Infinity','-Infinity') THEN
      RAISE EXCEPTION 'Every scan requires a supported modality, name and finite non-negative price.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.radiology_order_items (
      radiology_order_id, business_id, modality, procedure_name, body_site, unit_price, status
    ) VALUES (
      v_order.id, p_business_id, v_modality, v_name,
      NULLIF(btrim(COALESCE(v_item->>'bodySite', v_item->>'body_site', '')), ''), v_price, 'pending'
    );
  END LOOP;

  UPDATE public.patient_visits
     SET has_pending_radiology = true,
         results_ready_for_review = false,
         results_ready_at = NULL,
         results_reviewed_at = NULL,
         stage = 'in_radiology',
         updated_at = now()
   WHERE id = v_visit.id AND business_id = p_business_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Visit changed while creating the radiology order.' USING ERRCODE = '40001'; END IF;

  RETURN to_jsonb(v_order) || jsonb_build_object(
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.created_at, i.id)
                         FROM public.radiology_order_items i WHERE i.radiology_order_id = v_order.id), '[]'::jsonb));
END;
$function$;
REVOKE ALL ON FUNCTION public.create_radiology_order(uuid,uuid,uuid,uuid,jsonb,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_radiology_order(uuid,uuid,uuid,uuid,jsonb,text,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_radiology_findings(
  p_business_id uuid,
  p_item_id uuid,
  p_findings text,
  p_impression text,
  p_recommendations text DEFAULT NULL,
  p_image_urls jsonb DEFAULT '[]'::jsonb,
  p_radiologist_id uuid DEFAULT NULL,
  p_technician_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.radiology_orders%ROWTYPE;
  v_item public.radiology_order_items%ROWTYPE;
  v_urls text[] := ARRAY[]::text[];
  v_url jsonb;
  v_open integer;
  v_order_completed boolean := false;
  v_reconcile jsonb;
  v_findings text := NULLIF(btrim(COALESCE(p_findings, '')), '');
  v_impression text := NULLIF(btrim(COALESCE(p_impression, '')), '');
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_item_id IS NULL
     OR v_findings IS NULL OR v_impression IS NULL
     OR p_image_urls IS NULL OR jsonb_typeof(p_image_urls) <> 'array' THEN
    RAISE EXCEPTION 'Business, item, findings, impression and image list are required.' USING ERRCODE = '22023';
  END IF;
  IF (p_radiologist_id IS NOT NULL AND p_radiologist_id <> auth.uid())
     OR (p_technician_id IS NOT NULL AND p_technician_id <> auth.uid()) THEN
    RAISE EXCEPTION 'Radiology reports must be attributed to the signed-in user.' USING ERRCODE = '42501';
  END IF;
  FOR v_url IN SELECT value FROM jsonb_array_elements(p_image_urls) LOOP
    IF jsonb_typeof(v_url) <> 'string' OR NULLIF(btrim(v_url #>> '{}'), '') IS NULL THEN
      RAISE EXCEPTION 'Radiology image references must be non-empty strings.' USING ERRCODE = '22023';
    END IF;
    v_urls := array_append(v_urls, btrim(v_url #>> '{}'));
  END LOOP;
  IF array_length(v_urls, 1) > 50 THEN
    RAISE EXCEPTION 'A radiology report can contain at most 50 image references.' USING ERRCODE = '22023';
  END IF;

  SELECT ro.* INTO v_order
    FROM public.radiology_orders ro
    JOIN public.radiology_order_items ri ON ri.radiology_order_id = ro.id
   WHERE ri.id = p_item_id AND ri.business_id = p_business_id
     AND ro.business_id = p_business_id
   FOR UPDATE OF ro;
  IF NOT FOUND THEN RAISE EXCEPTION 'Radiology order item not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'radiology_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized to report for this radiology branch.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_item FROM public.radiology_order_items
   WHERE id = p_item_id AND business_id = p_business_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Radiology order item not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_item.status = 'completed' THEN
    IF v_item.findings IS DISTINCT FROM v_findings
       OR v_item.impression IS DISTINCT FROM v_impression
       OR v_item.recommendations IS DISTINCT FROM NULLIF(btrim(COALESCE(p_recommendations, '')), '')
       OR v_item.image_urls IS DISTINCT FROM v_urls
       OR v_item.radiologist_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'This radiology report is already signed; changed-input retry refused.' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF v_order.status NOT IN ('ordered', 'scheduled', 'in_progress')
       OR v_item.status = 'cancelled' THEN
      RAISE EXCEPTION 'This radiology order item is closed for reporting.' USING ERRCODE = '23514';
    END IF;
    UPDATE public.radiology_order_items
       SET findings = v_findings,
           impression = v_impression,
           recommendations = NULLIF(btrim(COALESCE(p_recommendations, '')), ''),
           image_urls = v_urls,
           radiologist_id = auth.uid(),
           technician_id = COALESCE(p_technician_id, auth.uid()),
           status = 'completed',
           performed_at = COALESCE(performed_at, now()),
           reported_at = now(),
           updated_at = now()
     WHERE id = v_item.id AND business_id = p_business_id
       AND status IN ('pending', 'scheduled', 'in_progress')
     RETURNING * INTO v_item;
    IF NOT FOUND THEN RAISE EXCEPTION 'Radiology item changed while signing the report.' USING ERRCODE = '40001'; END IF;
  END IF;

  SELECT count(*)::integer INTO v_open
    FROM public.radiology_order_items
   WHERE radiology_order_id = v_order.id AND business_id = p_business_id
     AND status NOT IN ('completed', 'cancelled');
  IF v_open = 0 AND v_order.status <> 'completed' THEN
    UPDATE public.radiology_orders
       SET status = 'completed', completed_at = COALESCE(completed_at, now()), updated_at = now()
     WHERE id = v_order.id AND business_id = p_business_id
       AND status IN ('ordered', 'scheduled', 'in_progress')
     RETURNING * INTO v_order;
    IF NOT FOUND THEN RAISE EXCEPTION 'Radiology order changed while completing it.' USING ERRCODE = '40001'; END IF;
    v_order_completed := true;
    v_reconcile := public._hc_reconcile_visit_diagnostics(p_business_id, v_order.visit_id);
  ELSE
    v_order_completed := v_order.status = 'completed';
  END IF;

  RETURN jsonb_build_object(
    'item', to_jsonb(v_item),
    'order_id', v_order.id,
    'order_completed', v_order_completed,
    'order', to_jsonb(v_order),
    'diagnostics', v_reconcile
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.record_radiology_findings(uuid,uuid,text,text,text,jsonb,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_radiology_findings(uuid,uuid,text,text,text,jsonb,uuid,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.complete_radiology_order(
  p_business_id uuid,
  p_order_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.radiology_orders%ROWTYPE;
  v_open integer;
  v_reconcile jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_order_id IS NULL THEN
    RAISE EXCEPTION 'Business and radiology order are required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.radiology_orders
   WHERE id = p_order_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Radiology order not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'radiology_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized to complete this radiology order.' USING ERRCODE = '42501';
  END IF;
  IF v_order.status = 'completed' THEN RETURN to_jsonb(v_order); END IF;
  IF v_order.status NOT IN ('ordered', 'scheduled', 'in_progress') THEN
    RAISE EXCEPTION 'This radiology order is not open.' USING ERRCODE = '23514';
  END IF;
  SELECT count(*)::integer INTO v_open FROM public.radiology_order_items
   WHERE radiology_order_id = v_order.id AND business_id = p_business_id
     AND status NOT IN ('completed', 'cancelled');
  IF v_open > 0 OR NOT EXISTS (
    SELECT 1 FROM public.radiology_order_items WHERE radiology_order_id = v_order.id AND business_id = p_business_id
  ) THEN
    RAISE EXCEPTION 'All radiology items must be completed or cancelled before order completion.' USING ERRCODE = '23514';
  END IF;
  UPDATE public.radiology_orders
     SET status = 'completed', completed_at = COALESCE(completed_at, now()), updated_at = now()
   WHERE id = v_order.id AND business_id = p_business_id
   RETURNING * INTO v_order;
  v_reconcile := public._hc_reconcile_visit_diagnostics(p_business_id, v_order.visit_id);
  RETURN to_jsonb(v_order) || jsonb_build_object('diagnostics', v_reconcile);
END;
$function$;
REVOKE ALL ON FUNCTION public.complete_radiology_order(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_radiology_order(uuid,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_radiology_order_status(
  p_business_id uuid,
  p_order_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.radiology_orders%ROWTYPE;
  v_reconcile jsonb;
BEGIN
  IF p_status = 'completed' THEN
    RETURN public.complete_radiology_order(p_business_id, p_order_id);
  END IF;
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_order_id IS NULL OR p_status IS NULL
     OR p_status NOT IN ('ordered', 'scheduled', 'in_progress', 'cancelled') THEN
    RAISE EXCEPTION 'Business, order and a valid status are required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_order FROM public.radiology_orders
   WHERE id = p_order_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Radiology order not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'radiology_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'Not authorized to update this radiology order.' USING ERRCODE = '42501';
  END IF;
  IF v_order.status = p_status THEN RETURN to_jsonb(v_order); END IF;
  IF v_order.status NOT IN ('ordered', 'scheduled', 'in_progress') THEN
    RAISE EXCEPTION 'A closed radiology order cannot change status.' USING ERRCODE = '23514';
  END IF;
  IF (v_order.status = 'ordered' AND p_status NOT IN ('scheduled', 'in_progress', 'cancelled'))
     OR (v_order.status = 'scheduled' AND p_status NOT IN ('in_progress', 'cancelled'))
     OR (v_order.status = 'in_progress' AND p_status <> 'cancelled') THEN
    RAISE EXCEPTION 'Invalid radiology status transition from % to %.', v_order.status, p_status USING ERRCODE = '23514';
  END IF;
  UPDATE public.radiology_orders SET status = p_status, updated_at = now()
   WHERE id = v_order.id AND business_id = p_business_id
   RETURNING * INTO v_order;
  IF p_status = 'cancelled' THEN
    UPDATE public.radiology_order_items SET status = 'cancelled', updated_at = now()
     WHERE radiology_order_id = v_order.id AND business_id = p_business_id
       AND status NOT IN ('completed', 'cancelled');
    v_reconcile := public._hc_reconcile_visit_diagnostics(p_business_id, v_order.visit_id);
  END IF;
  RETURN to_jsonb(v_order) || jsonb_build_object('diagnostics', v_reconcile);
END;
$function$;
REVOKE ALL ON FUNCTION public.update_radiology_order_status(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_radiology_order_status(uuid,uuid,text) TO authenticated, service_role;

-- Check-in allocates business-wide visit and queue counters in the same
-- transaction as the visit insert. Raw patient_visits INSERT is not granted.
CREATE OR REPLACE FUNCTION public.create_healthcare_visit(
  p_business_id uuid,
  p_patient_id uuid,
  p_branch_id uuid,
  p_visit_type text DEFAULT 'outpatient',
  p_visit_date date DEFAULT CURRENT_DATE,
  p_acuity_level text DEFAULT NULL,
  p_attending_doctor_id uuid DEFAULT NULL,
  p_meeting_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_patient public.patients%ROWTYPE;
  v_visit public.patient_visits%ROWTYPE;
  v_year integer;
  v_max bigint;
  v_visit_number text;
  v_queue_max bigint;
  v_queue_token text;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_patient_id IS NULL OR p_branch_id IS NULL
     OR p_visit_date IS NULL OR p_visit_type IS NULL
     OR p_visit_type NOT IN ('outpatient','emergency','follow_up','routine_checkup','in_person','telemedicine','home_visit')
     OR (p_acuity_level IS NOT NULL AND p_acuity_level NOT IN ('emergency','urgent','priority','routine')) THEN
    RAISE EXCEPTION 'Business, patient, branch and valid visit data are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.businesses b, LATERAL unnest(COALESCE(b.operating_models, ARRAY[]::text[])) model
     WHERE b.id = p_business_id AND upper(model) = 'HEALTHCARE'
  ) OR NOT public.can_access_healthcare_station(p_business_id, 'patients_write') THEN
    RAISE EXCEPTION 'Not authorized to check in patients for this business.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.branches br WHERE br.id = p_branch_id AND br.business_id = p_business_id
      AND br.is_active IS TRUE AND br.deleted_at IS NULL
  ) OR NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'Not authorized to check in at this healthcare branch.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_patient FROM public.patients
   WHERE id = p_patient_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_patient.status <> 'active' THEN
    RAISE EXCEPTION 'An active patient in this business is required.' USING ERRCODE = 'P0002';
  END IF;
  IF v_patient.branch_id IS NOT NULL AND v_patient.branch_id <> p_branch_id THEN
    RAISE EXCEPTION 'The visit branch must match the patient registration branch.' USING ERRCODE = '42501';
  END IF;
  IF p_attending_doctor_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.business_users bu
     WHERE bu.business_id = p_business_id AND bu.user_id = p_attending_doctor_id
       AND bu.is_active IS TRUE AND bu.clinical_role IN ('clinician','medical_director')
  ) THEN
    RAISE EXCEPTION 'The assigned doctor must be an active clinician in this business.' USING ERRCODE = '42501';
  END IF;

  v_year := EXTRACT(YEAR FROM p_visit_date)::integer;
  SELECT COALESCE(MAX(substring(visit_number FROM '[0-9]+$')::bigint), 0)
    INTO v_max FROM public.patient_visits
   WHERE business_id = p_business_id AND visit_number ~ ('^VST-' || v_year::text || '-[0-9]+$');
  v_visit_number := 'VST-' || v_year::text || '-' || lpad(public._hc_reserve_document_counter(
    p_business_id, 'visit_number', 'business', v_year::text, v_max)::text, 4, '0');

  SELECT COALESCE(MAX(substring(queue_token FROM '[0-9]+$')::bigint), 0)
    INTO v_queue_max FROM public.patient_visits
   WHERE business_id = p_business_id AND visit_date = p_visit_date AND queue_token ~ '^Q-[0-9]+$';
  v_queue_token := 'Q-' || lpad(public._hc_reserve_document_counter(
    p_business_id, 'queue_token', 'business', p_visit_date::text, v_queue_max)::text, 3, '0');

  INSERT INTO public.patient_visits (
    business_id, branch_id, patient_id, visit_number, visit_date, visit_type, stage,
    queue_token, acuity_level, attending_doctor_id, meeting_url, telemedicine_status
  ) VALUES (
    p_business_id, p_branch_id, p_patient_id, v_visit_number, p_visit_date, p_visit_type, 'registered',
    v_queue_token, p_acuity_level, p_attending_doctor_id, p_meeting_url, 'waiting'
  ) RETURNING * INTO v_visit;
  RETURN to_jsonb(v_visit) || jsonb_build_object('patient', to_jsonb(v_patient));
END;
$function$;
REVOKE ALL ON FUNCTION public.create_healthcare_visit(uuid,uuid,uuid,text,date,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_healthcare_visit(uuid,uuid,uuid,text,date,text,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_healthcare_triage(
  p_business_id uuid,
  p_visit_id uuid,
  p_acuity text,
  p_vitals jsonb,
  p_notes text DEFAULT NULL,
  p_triaged_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_patient jsonb;
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_acuity IS NULL
     OR p_acuity NOT IN ('emergency','urgent','priority','routine')
     OR p_vitals IS NULL OR jsonb_typeof(p_vitals) <> 'object' THEN
    RAISE EXCEPTION 'Business, visit, acuity and vitals are required.' USING ERRCODE = '22023';
  END IF;
  IF p_triaged_by IS NOT NULL AND p_triaged_by <> v_actor THEN
    RAISE EXCEPTION 'Triage must be attributed to the signed-in nurse.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'triage_write') THEN
    RAISE EXCEPTION 'Not authorized to triage this business.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this patient branch.' USING ERRCODE = '42501';
  END IF;
  IF v_visit.stage NOT IN ('registered','triaged') THEN
    RAISE EXCEPTION 'Triage is only available before the visit enters clinical diagnostics or treatment.' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_each(p_vitals) v WHERE v.value <> 'null'::jsonb AND v.value <> '""'::jsonb) THEN
    RAISE EXCEPTION 'Record at least one vital sign.' USING ERRCODE = '22023';
  END IF;
  IF NULLIF(p_vitals->>'systolic_bp','') IS NOT NULL AND (p_vitals->>'systolic_bp')::numeric NOT BETWEEN 40 AND 300
     OR NULLIF(p_vitals->>'diastolic_bp','') IS NOT NULL AND (p_vitals->>'diastolic_bp')::numeric NOT BETWEEN 20 AND 200
     OR NULLIF(p_vitals->>'heart_rate','') IS NOT NULL AND (p_vitals->>'heart_rate')::numeric NOT BETWEEN 20 AND 300
     OR NULLIF(p_vitals->>'temperature','') IS NOT NULL AND (p_vitals->>'temperature')::numeric NOT BETWEEN 25 AND 45
     OR NULLIF(p_vitals->>'respiratory_rate','') IS NOT NULL AND (p_vitals->>'respiratory_rate')::numeric NOT BETWEEN 5 AND 80
     OR NULLIF(p_vitals->>'oxygen_saturation','') IS NOT NULL AND (p_vitals->>'oxygen_saturation')::numeric NOT BETWEEN 0 AND 100
     OR NULLIF(p_vitals->>'weight_kg','') IS NOT NULL AND (p_vitals->>'weight_kg')::numeric NOT BETWEEN 0.1 AND 500
     OR NULLIF(p_vitals->>'height_cm','') IS NOT NULL AND (p_vitals->>'height_cm')::numeric NOT BETWEEN 20 AND 300
     OR NULLIF(p_vitals->>'blood_sugar_mg_dl','') IS NOT NULL AND (p_vitals->>'blood_sugar_mg_dl')::numeric NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'One or more vital signs are outside supported clinical ranges.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.patient_visits SET
    acuity_level = p_acuity,
    systolic_bp = NULLIF(p_vitals->>'systolic_bp','')::integer,
    diastolic_bp = NULLIF(p_vitals->>'diastolic_bp','')::integer,
    heart_rate = NULLIF(p_vitals->>'heart_rate','')::integer,
    temperature = NULLIF(p_vitals->>'temperature','')::numeric,
    respiratory_rate = NULLIF(p_vitals->>'respiratory_rate','')::integer,
    oxygen_saturation = NULLIF(p_vitals->>'oxygen_saturation','')::numeric,
    weight_kg = NULLIF(p_vitals->>'weight_kg','')::numeric,
    height_cm = NULLIF(p_vitals->>'height_cm','')::numeric,
    blood_sugar_mg_dl = NULLIF(p_vitals->>'blood_sugar_mg_dl','')::numeric,
    triage_notes = NULLIF(btrim(COALESCE(p_notes,'')),''),
    triaged_at = now(), triaged_by = v_actor, stage = 'triaged', updated_at = now()
   WHERE id = v_visit.id AND business_id = p_business_id
   RETURNING * INTO v_visit;
  SELECT to_jsonb(p) INTO v_patient FROM public.patients p WHERE p.id = v_visit.patient_id;
  RETURN to_jsonb(v_visit) || jsonb_build_object('patient', v_patient);
END;
$function$;
REVOKE ALL ON FUNCTION public.record_healthcare_triage(uuid,uuid,text,jsonb,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_healthcare_triage(uuid,uuid,text,jsonb,text,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ensure_healthcare_telemedicine_room(
  p_business_id uuid,
  p_visit_id uuid,
  p_meeting_url text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL
     OR p_meeting_url IS NULL
     OR p_meeting_url !~ '^https://meet\.jit\.si/Ledgr-[A-Za-z0-9-]+(#config\.prejoinPageEnabled=false)?$'
     OR NOT public.can_write_clinical_notes(p_business_id) THEN
    RAISE EXCEPTION 'An authorized clinician and valid private telemedicine room are required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=p_visit_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE='P0002'; END IF;
  IF v_visit.visit_type <> 'telemedicine'
     OR NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this telemedicine visit.' USING ERRCODE='42501';
  END IF;
  IF v_visit.meeting_url IS NULL THEN
    UPDATE public.patient_visits SET meeting_url=p_meeting_url, updated_at=now()
     WHERE id=p_visit_id AND business_id=p_business_id RETURNING * INTO v_visit;
  END IF;
  RETURN to_jsonb(v_visit) || jsonb_build_object(
    'patient',(SELECT to_jsonb(p) FROM public.patients p WHERE p.id=v_visit.patient_id));
END;
$function$;
REVOKE ALL ON FUNCTION public.ensure_healthcare_telemedicine_room(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_healthcare_telemedicine_room(uuid,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_healthcare_telemedicine_status(
  p_business_id uuid,
  p_visit_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_status IS NULL
     OR p_status NOT IN ('waiting','link_sent','in_call','completed','cancelled')
     OR NOT public.can_write_clinical_notes(p_business_id) THEN
    RAISE EXCEPTION 'Business, visit, valid telemedicine status and clinician permission are required.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=p_visit_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE='P0002'; END IF;
  IF v_visit.visit_type <> 'telemedicine'
     OR NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this telemedicine visit.' USING ERRCODE='42501';
  END IF;
  IF v_visit.stage IN ('completed','cancelled','admitted') THEN
    RAISE EXCEPTION 'A closed visit cannot change telemedicine status.' USING ERRCODE='23514';
  END IF;
  IF v_visit.telemedicine_status = p_status THEN RETURN to_jsonb(v_visit); END IF;
  IF v_visit.telemedicine_status IN ('completed','cancelled') THEN
    RAISE EXCEPTION 'A completed or cancelled telemedicine session is terminal.' USING ERRCODE='23514';
  END IF;
  IF p_status='link_sent' AND v_visit.meeting_url IS NULL THEN
    RAISE EXCEPTION 'Create the private meeting room before sending its link.' USING ERRCODE='23514';
  END IF;
  IF p_status='in_call' AND (v_visit.meeting_url IS NULL OR v_visit.telemedicine_status NOT IN ('waiting','link_sent')) THEN
    RAISE EXCEPTION 'Start a telemedicine call only from a waiting or link-sent session with a meeting room.' USING ERRCODE='23514';
  END IF;
  IF p_status='completed' AND v_visit.telemedicine_status <> 'in_call' THEN
    RAISE EXCEPTION 'Only an active telemedicine call can be completed.' USING ERRCODE='23514';
  END IF;
  IF p_status='waiting' AND v_visit.telemedicine_status <> 'waiting' THEN
    RAISE EXCEPTION 'Telemedicine status cannot be reset to waiting.' USING ERRCODE='23514';
  END IF;
  IF p_status='cancelled' AND v_visit.telemedicine_status NOT IN ('waiting','link_sent','in_call') THEN
    RAISE EXCEPTION 'This telemedicine session cannot be cancelled.' USING ERRCODE='23514';
  END IF;
  UPDATE public.patient_visits SET
    telemedicine_status=p_status,
    telemedicine_started_at=CASE WHEN p_status='in_call' THEN COALESCE(telemedicine_started_at,now()) ELSE telemedicine_started_at END,
    telemedicine_ended_at=CASE WHEN p_status='completed' THEN COALESCE(telemedicine_ended_at,now()) ELSE telemedicine_ended_at END,
    updated_at=now()
   WHERE id=p_visit_id AND business_id=p_business_id RETURNING * INTO v_visit;
  RETURN to_jsonb(v_visit) || jsonb_build_object(
    'patient',(SELECT to_jsonb(p) FROM public.patients p WHERE p.id=v_visit.patient_id));
END;
$function$;
REVOKE ALL ON FUNCTION public.update_healthcare_telemedicine_status(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_healthcare_telemedicine_status(uuid,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_healthcare_telemedicine_notes(
  p_business_id uuid,
  p_visit_id uuid,
  p_notes text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL
     OR length(COALESCE(p_notes,'')) > 20000
     OR NOT public.can_write_clinical_notes(p_business_id) THEN
    RAISE EXCEPTION 'Business, visit, valid notes and clinician permission are required.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=p_visit_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE='P0002'; END IF;
  IF v_visit.visit_type <> 'telemedicine'
     OR NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this telemedicine visit.' USING ERRCODE='42501';
  END IF;
  IF v_visit.stage IN ('completed','cancelled','admitted') THEN
    RAISE EXCEPTION 'A closed visit cannot be edited.' USING ERRCODE='23514';
  END IF;
  UPDATE public.patient_visits SET telemedicine_notes=COALESCE(p_notes,''),updated_at=now()
   WHERE id=p_visit_id AND business_id=p_business_id RETURNING * INTO v_visit;
  RETURN to_jsonb(v_visit) || jsonb_build_object(
    'patient',(SELECT to_jsonb(p) FROM public.patients p WHERE p.id=v_visit.patient_id));
END;
$function$;
REVOKE ALL ON FUNCTION public.save_healthcare_telemedicine_notes(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_healthcare_telemedicine_notes(uuid,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_healthcare_consultation(
  p_business_id uuid,
  p_visit_id uuid,
  p_patient_id uuid,
  p_doctor_id uuid,
  p_consultation_id uuid,
  p_chief_complaint text,
  p_history_of_present_illness text,
  p_physical_examination text,
  p_diagnosis text,
  p_icd10_code text,
  p_treatment_plan text,
  p_doctor_notes text,
  p_follow_up_date date,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_consult public.clinical_consultations%ROWTYPE;
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_patient_id IS NULL
     OR p_doctor_id IS NULL OR p_doctor_id <> auth.uid()
     OR NULLIF(btrim(COALESCE(p_chief_complaint,'')),'') IS NULL
     OR NULLIF(btrim(COALESCE(p_diagnosis,'')),'') IS NULL
     OR p_status IS NULL OR p_status NOT IN ('draft','signed')
     OR NOT public.can_write_clinical_notes(p_business_id) THEN
    RAISE EXCEPTION 'A signed-in clinician, visit, patient, complaint, diagnosis and valid consultation status are required.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=p_visit_id AND business_id=p_business_id AND patient_id=p_patient_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found for this business and patient.' USING ERRCODE='P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id)
     OR v_visit.stage IN ('completed','cancelled','admitted') THEN
    RAISE EXCEPTION 'Not authorized to save a consultation for this patient visit.' USING ERRCODE='42501';
  END IF;

  IF p_consultation_id IS NOT NULL THEN
    SELECT * INTO v_consult FROM public.clinical_consultations
     WHERE id=p_consultation_id AND business_id=p_business_id AND visit_id=p_visit_id
       AND patient_id=p_patient_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Clinical consultation not found for this visit.' USING ERRCODE='P0002'; END IF;
    IF v_consult.status='signed' OR v_consult.signed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Signed clinical consultation notes are immutable; append an addendum.' USING ERRCODE='42501';
    END IF;
    UPDATE public.clinical_consultations SET
      doctor_id=p_doctor_id,
      chief_complaint=btrim(p_chief_complaint),
      history_of_present_illness=NULLIF(btrim(COALESCE(p_history_of_present_illness,'')),''),
      physical_examination=NULLIF(btrim(COALESCE(p_physical_examination,'')),''),
      diagnosis=btrim(p_diagnosis),
      icd10_code=NULLIF(btrim(COALESCE(p_icd10_code,'')),''),
      treatment_plan=NULLIF(btrim(COALESCE(p_treatment_plan,'')),''),
      doctor_notes=NULLIF(btrim(COALESCE(p_doctor_notes,'')),''),
      follow_up_date=p_follow_up_date,
      status=p_status, updated_at=now()
     WHERE id=p_consultation_id AND business_id=p_business_id RETURNING * INTO v_consult;
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows<>1 THEN RAISE EXCEPTION 'Consultation changed while saving.' USING ERRCODE='40001'; END IF;
  ELSE
    INSERT INTO public.clinical_consultations(
      business_id,visit_id,patient_id,doctor_id,chief_complaint,history_of_present_illness,
      physical_examination,diagnosis,icd10_code,treatment_plan,doctor_notes,follow_up_date,status
    ) VALUES (
      p_business_id,p_visit_id,p_patient_id,p_doctor_id,btrim(p_chief_complaint),
      NULLIF(btrim(COALESCE(p_history_of_present_illness,'')),''),
      NULLIF(btrim(COALESCE(p_physical_examination,'')),''),btrim(p_diagnosis),
      NULLIF(btrim(COALESCE(p_icd10_code,'')),''),NULLIF(btrim(COALESCE(p_treatment_plan,'')),''),
      NULLIF(btrim(COALESCE(p_doctor_notes,'')),''),p_follow_up_date,p_status
    ) RETURNING * INTO v_consult;
  END IF;

  UPDATE public.patient_visits SET attending_doctor_id=p_doctor_id,updated_at=now()
   WHERE id=p_visit_id AND business_id=p_business_id RETURNING * INTO v_visit;
  RETURN jsonb_build_object('consultation',to_jsonb(v_consult),'visit',to_jsonb(v_visit));
END;
$function$;
REVOKE ALL ON FUNCTION public.save_healthcare_consultation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,date,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_healthcare_consultation(uuid,uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,date,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reconcile_healthcare_visit_diagnostics(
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
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL
     OR NOT (
       public.can_access_healthcare_station(p_business_id, 'lab_write')
       OR public.can_access_healthcare_station(p_business_id, 'radiology_write')
       OR public.can_access_healthcare_station(p_business_id, 'procedure_write')
     ) THEN
    RAISE EXCEPTION 'Not authorized to reconcile clinical diagnostics.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this patient branch.' USING ERRCODE = '42501';
  END IF;
  RETURN public._hc_reconcile_visit_diagnostics(p_business_id, p_visit_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.reconcile_healthcare_visit_diagnostics(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_healthcare_visit_diagnostics(uuid,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.review_healthcare_visit_results(
  p_business_id uuid,
  p_visit_id uuid,
  p_next_stage text DEFAULT 'with_doctor'
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_next_stage IS DISTINCT FROM 'with_doctor'
     OR NOT public.can_write_clinical_notes(p_business_id) THEN
    RAISE EXCEPTION 'Only an authorized clinician can review diagnostic results.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id = p_visit_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this patient branch.' USING ERRCODE = '42501';
  END IF;
  IF v_visit.stage = 'with_doctor' AND NOT v_visit.results_ready_for_review THEN
    RETURN to_jsonb(v_visit);
  END IF;
  IF v_visit.stage <> 'results_review' OR NOT v_visit.results_ready_for_review
     OR EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id AND lo.status NOT IN ('completed','cancelled'))
     OR EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id AND ro.status NOT IN ('completed','cancelled'))
     OR EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id AND po.status NOT IN ('completed','cancelled')) THEN
    RAISE EXCEPTION 'Complete all diagnostics before reviewing results.' USING ERRCODE = '23514';
  END IF;
  UPDATE public.patient_visits SET stage='with_doctor', results_ready_for_review=false,
    results_reviewed_at=COALESCE(results_reviewed_at,now()), updated_at=now()
   WHERE id=p_visit_id AND business_id=p_business_id RETURNING * INTO v_visit;
  RETURN to_jsonb(v_visit);
END;
$function$;
REVOKE ALL ON FUNCTION public.review_healthcare_visit_results(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_healthcare_visit_results(uuid,uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.advance_healthcare_visit_stage(
  p_business_id uuid,
  p_visit_id uuid,
  p_stage text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_allowed boolean := false;
  v_has_diagnostics boolean;
  v_has_open_diagnostics boolean;
  v_has_active_invoice boolean;
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_stage IS NULL
     OR p_stage NOT IN ('registered','triaged','with_doctor','in_lab','in_radiology','in_diagnostics','results_review','at_pharmacy','in_billing','admitted','completed','cancelled') THEN
    RAISE EXCEPTION 'Business, visit and valid stage are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT (public.can_access_healthcare_station(p_business_id,'patients_write')
          OR public.can_access_healthcare_station(p_business_id,'billing_station_write')) THEN
    RAISE EXCEPTION 'Not authorized to advance this healthcare visit.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=p_visit_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this patient branch.' USING ERRCODE = '42501';
  END IF;
  IF v_visit.stage = p_stage THEN RETURN to_jsonb(v_visit); END IF;
  IF v_visit.stage IN ('completed','cancelled') THEN
    RAISE EXCEPTION 'A closed visit cannot be advanced.' USING ERRCODE = '23514';
  END IF;
  IF v_visit.stage = 'admitted' THEN
    RAISE EXCEPTION 'Discharge the patient through Admissions before advancing this visit.' USING ERRCODE = '23514';
  END IF;
  IF p_stage = 'results_review' THEN
    RAISE EXCEPTION 'Use the authorized clinician results-review workflow for this transition.' USING ERRCODE = '42501';
  END IF;
  IF p_stage = 'admitted' THEN
    RAISE EXCEPTION 'Create or discharge the patient through Admissions before changing this visit stage.' USING ERRCODE = '42501';
  END IF;

  IF p_stage IN ('completed','cancelled') THEN
    IF p_stage='completed' AND NOT public.can_access_healthcare_station(p_business_id,'billing_station_write') THEN
      RAISE EXCEPTION 'Only an authorized billing user can complete a healthcare visit.' USING ERRCODE = '42501';
    END IF;
    IF p_stage='cancelled' AND NOT public.can_access_healthcare_station(p_business_id,'patients_write') THEN
      RAISE EXCEPTION 'Not authorized to cancel this healthcare visit.' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM public.patient_admissions pa WHERE pa.business_id=p_business_id
        AND pa.visit_id=p_visit_id AND pa.status NOT IN ('discharged','cancelled')) THEN
      RAISE EXCEPTION 'Discharge the patient through Admissions before closing this visit.' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id AND lo.status NOT IN ('completed','cancelled'))
       OR EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id AND ro.status NOT IN ('completed','cancelled'))
       OR EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id AND po.status NOT IN ('completed','cancelled')) THEN
      RAISE EXCEPTION 'Complete or cancel all diagnostics and procedures before closing this visit.' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id)
       OR EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id)
       OR EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id) THEN
      IF v_visit.results_ready_for_review OR v_visit.results_reviewed_at IS NULL THEN
        RAISE EXCEPTION 'Review completed diagnostic results before closing this visit.' USING ERRCODE = '23514';
      END IF;
    END IF;
    SELECT EXISTS (SELECT 1 FROM public.invoices i WHERE i.business_id=p_business_id AND i.visit_id=p_visit_id
       AND i.deleted_at IS NULL AND i.status NOT IN ('void','credit_note')) INTO v_has_active_invoice;
    IF p_stage='completed' AND NOT v_has_active_invoice THEN
      RAISE EXCEPTION 'Complete billing for this visit before marking it completed.' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.business_id=p_business_id AND i.visit_id=p_visit_id
       AND i.deleted_at IS NULL AND i.status NOT IN ('void','credit_note')
       AND (i.status='draft' OR COALESCE(i.amount_due,0)>0.01)) THEN
      RAISE EXCEPTION 'Finalize and settle all linked invoices before closing this visit.' USING ERRCODE = '23514';
    END IF;
    UPDATE public.patient_visits SET stage=p_stage,
      completed_at=COALESCE(completed_at,now()), updated_at=now()
     WHERE id=p_visit_id AND business_id=p_business_id RETURNING * INTO v_visit;
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows<>1 THEN RAISE EXCEPTION 'Visit changed during lifecycle finalization.' USING ERRCODE='40001'; END IF;
    RETURN to_jsonb(v_visit);
  END IF;

  v_allowed := CASE v_visit.stage
    WHEN 'registered' THEN p_stage = 'triaged'
    WHEN 'triaged' THEN p_stage = 'with_doctor'
    WHEN 'with_doctor' THEN p_stage IN ('in_lab','in_radiology','in_diagnostics','at_pharmacy','in_billing')
    WHEN 'in_lab' THEN p_stage IN ('in_radiology','in_diagnostics','at_pharmacy','in_billing')
    WHEN 'in_radiology' THEN p_stage IN ('in_lab','in_diagnostics','at_pharmacy','in_billing')
    WHEN 'in_diagnostics' THEN p_stage IN ('in_lab','in_radiology','at_pharmacy','in_billing')
    WHEN 'at_pharmacy' THEN p_stage = 'in_billing'
    ELSE false
  END;
  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Invalid healthcare visit stage transition from % to %.',v_visit.stage,p_stage USING ERRCODE='23514';
  END IF;
  IF p_stage='triaged' AND (v_visit.triaged_at IS NULL OR v_visit.acuity_level IS NULL) THEN
    RAISE EXCEPTION 'Record triage vitals and acuity before advancing the visit.' USING ERRCODE='23514';
  END IF;

  IF p_stage='in_lab' AND NOT EXISTS (
    SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id
      AND lo.status NOT IN ('completed','cancelled')
  ) THEN RAISE EXCEPTION 'Create an open laboratory order before routing this visit to the lab.' USING ERRCODE='23514'; END IF;
  IF p_stage='in_radiology' AND NOT EXISTS (
    SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id
      AND ro.status NOT IN ('completed','cancelled')
  ) THEN RAISE EXCEPTION 'Create an open radiology order before routing this visit to imaging.' USING ERRCODE='23514'; END IF;
  IF p_stage='in_diagnostics' AND NOT (
       EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id AND lo.status NOT IN ('completed','cancelled'))
    OR EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id AND ro.status NOT IN ('completed','cancelled'))
    OR EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id AND po.status NOT IN ('completed','cancelled'))
  ) THEN RAISE EXCEPTION 'At least one open diagnostic or procedure order is required.' USING ERRCODE='23514'; END IF;

  IF p_stage IN ('at_pharmacy','in_billing') THEN
    SELECT EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id)
        OR EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id)
        OR EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id)
      INTO v_has_diagnostics;
    SELECT EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id AND lo.status NOT IN ('completed','cancelled'))
        OR EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id AND ro.status NOT IN ('completed','cancelled'))
        OR EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id AND po.status NOT IN ('completed','cancelled'))
      INTO v_has_open_diagnostics;
    IF v_has_open_diagnostics THEN
      RAISE EXCEPTION 'Complete all open diagnostic and procedure orders before routing this visit onward.' USING ERRCODE='23514';
    END IF;
    IF v_has_diagnostics AND (v_visit.results_ready_for_review OR v_visit.results_reviewed_at IS NULL) THEN
      RAISE EXCEPTION 'Review completed diagnostic results before routing this visit onward.' USING ERRCODE='23514';
    END IF;
  END IF;

  UPDATE public.patient_visits SET
    stage=p_stage,
    has_pending_lab=EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.business_id=p_business_id AND lo.visit_id=p_visit_id AND lo.status NOT IN ('completed','cancelled')),
    has_pending_radiology=EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.business_id=p_business_id AND ro.visit_id=p_visit_id AND ro.status NOT IN ('completed','cancelled')),
    has_pending_procedure=EXISTS (SELECT 1 FROM public.clinical_procedure_orders po WHERE po.business_id=p_business_id AND po.visit_id=p_visit_id AND po.status NOT IN ('completed','cancelled')),
    results_ready_for_review=false,
    results_ready_at=NULL,
    results_reviewed_at=CASE WHEN p_stage IN ('in_lab','in_radiology','in_diagnostics') THEN NULL ELSE results_reviewed_at END,
    updated_at=now()
   WHERE id=p_visit_id AND business_id=p_business_id RETURNING * INTO v_visit;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  IF v_rows<>1 THEN RAISE EXCEPTION 'Visit changed during stage advancement.' USING ERRCODE='40001'; END IF;
  RETURN to_jsonb(v_visit);
END;
$function$;
REVOKE ALL ON FUNCTION public.advance_healthcare_visit_stage(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.advance_healthcare_visit_stage(uuid,uuid,text) TO authenticated, service_role;

-- Verification identity is server-attributed; callers cannot sign results on
-- behalf of another laboratory user. The order, items, and visit loopback stay
-- in one transaction.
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
  v_actor uuid := auth.uid();
  v_order public.lab_orders%ROWTYPE;
  v_item_count integer;
  v_pending integer;
  v_rows integer;
  v_reconcile jsonb;
BEGIN
  IF v_actor IS NULL OR p_business_id IS NULL OR p_lab_order_id IS NULL THEN
    RAISE EXCEPTION 'Business and lab order are required.' USING ERRCODE = '22023';
  END IF;
  IF p_technician_id IS NOT NULL AND p_technician_id <> v_actor THEN
    RAISE EXCEPTION 'Laboratory verification must be attributed to the signed-in user.' USING ERRCODE = '42501';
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
  PERFORM 1 FROM public.lab_order_items
   WHERE lab_order_id = v_order.id AND business_id = p_business_id FOR UPDATE;
  SELECT count(*)::integer,
         count(*) FILTER (WHERE result_status = 'pending')::integer
    INTO v_item_count, v_pending
    FROM public.lab_order_items
   WHERE lab_order_id = v_order.id AND business_id = p_business_id;
  IF v_item_count = 0 THEN RAISE EXCEPTION 'This order has no laboratory tests.' USING ERRCODE = '23514'; END IF;
  IF v_pending > 0 THEN
    RAISE EXCEPTION '% laboratory result(s) are still pending.', v_pending USING ERRCODE = '23514';
  END IF;
  UPDATE public.lab_order_items
     SET verified_at = now(), technician_id = v_actor, updated_at = now()
   WHERE lab_order_id = v_order.id AND business_id = p_business_id
     AND verified_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> v_item_count THEN
    RAISE EXCEPTION 'Not all laboratory results were verified.' USING ERRCODE = '40001';
  END IF;
  UPDATE public.lab_orders
     SET status = 'completed', verified_at = now(), verified_by = v_actor, updated_at = now()
   WHERE id = v_order.id AND business_id = p_business_id
     AND status IN ('ordered','sample_collected') AND verified_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Lab order changed during verification.' USING ERRCODE = '40001'; END IF;
  v_reconcile := public._hc_reconcile_visit_diagnostics(p_business_id, v_order.visit_id);
  RETURN to_jsonb(v_order) || jsonb_build_object(
    'status','completed','verified_at',now(),'diagnostics',v_reconcile,
    'items',(SELECT COALESCE(jsonb_agg(to_jsonb(i) ORDER BY i.created_at,i.id),'[]'::jsonb)
               FROM public.lab_order_items i WHERE i.lab_order_id = v_order.id));
END;
$function$;
REVOKE ALL ON FUNCTION public.verify_lab_order(uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_lab_order(uuid,uuid,uuid) TO authenticated, service_role;

-- Shared products remain writable for non-healthcare inventory. Healthcare
-- catalogue rows use role-scoped commands so a pharmacist cannot alter a
-- generic master record and no caller can bypass the catalogue role rules.
CREATE OR REPLACE FUNCTION public.can_manage_healthcare_catalogue(
  p_business_id uuid,
  p_delete boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_role text;
  v_clinical_role text;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.user_profiles up WHERE up.id=auth.uid() AND up.is_platform_admin IS TRUE) THEN
    RETURN true;
  END IF;
  SELECT bu.role::text,bu.clinical_role INTO v_role,v_clinical_role
    FROM public.business_users bu
   WHERE bu.business_id=p_business_id AND bu.user_id=auth.uid() AND bu.is_active IS TRUE
   LIMIT 1;
  IF v_role IS NULL THEN RETURN false; END IF;
  IF p_delete THEN RETURN v_role IN ('owner','admin'); END IF;
  RETURN v_role IN ('owner','admin')
      OR (v_role NOT IN ('viewer','auditor') AND v_clinical_role IN ('pharmacist','medical_director'));
END;
$function$;
REVOKE ALL ON FUNCTION public.can_manage_healthcare_catalogue(uuid,boolean) FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.healthcare_catalogue_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.healthcare_item_type IS NOT NULL THEN
      RAISE EXCEPTION 'Healthcare catalogue entries are deactivated through an authorized admin command.' USING ERRCODE='42501';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.healthcare_item_type IS NOT NULL AND current_user IN ('anon','authenticated','service_role') THEN
      RAISE EXCEPTION 'Healthcare catalogue entries must be created through save_healthcare_catalogue_item.' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.healthcare_item_type IS NOT NULL OR NEW.healthcare_item_type IS NOT NULL THEN
    IF current_user IN ('anon','authenticated','service_role') THEN
      RAISE EXCEPTION 'Healthcare catalogue entries must be changed through authorized catalogue commands.' USING ERRCODE='42501';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.business_id IS DISTINCT FROM OLD.business_id THEN
      RAISE EXCEPTION 'Healthcare catalogue item identity and business are immutable.' USING ERRCODE='42501';
    END IF;
    IF NEW.healthcare_item_type IS NULL THEN
      RAISE EXCEPTION 'Healthcare catalogue entries cannot be converted into generic products.' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_catalogue_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_catalogue_mutation_guard ON public.products;
CREATE TRIGGER trg_healthcare_catalogue_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_catalogue_mutation_guard();

CREATE OR REPLACE FUNCTION public.save_healthcare_catalogue_item(
  p_business_id uuid,
  p_item_id uuid,
  p_item jsonb,
  p_currency text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_product public.products%ROWTYPE;
  v_name text;
  v_kind text;
  v_currency public.currency_code;
  v_sales_tax public.tax_code;
  v_purchase_tax public.tax_code;
  v_department uuid;
  v_sale_price numeric;
  v_purchase_price numeric;
  v_reorder numeric;
  v_track boolean;
  v_active boolean;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_item IS NULL OR jsonb_typeof(p_item)<>'object' THEN
    RAISE EXCEPTION 'Business and catalogue item data are required.' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.businesses b
      WHERE b.id=p_business_id AND EXISTS (
        SELECT 1 FROM unnest(COALESCE(b.operating_models,ARRAY[]::text[])) model
         WHERE upper(model)='HEALTHCARE'))
     OR NOT public.can_manage_healthcare_catalogue(p_business_id,false) THEN
    RAISE EXCEPTION 'Only an active pharmacist, medical director or administrator may manage the healthcare catalogue.' USING ERRCODE='42501';
  END IF;
  v_name := NULLIF(btrim(COALESCE(p_item->>'name','')),'');
  v_kind := p_item->>'healthcare_item_type';
  IF v_name IS NULL OR length(v_name)>200 OR v_kind IS NULL OR v_kind NOT IN ('drug','supply','service','product') THEN
    RAISE EXCEPTION 'A valid catalogue name and item type are required.' USING ERRCODE='22023';
  END IF;
  v_sale_price := COALESCE(NULLIF(p_item->>'sale_price','')::numeric,0);
  v_purchase_price := COALESCE(NULLIF(p_item->>'purchase_price','')::numeric,0);
  v_reorder := NULLIF(p_item->>'reorder_level','')::numeric;
  IF v_sale_price::text IN ('NaN','Infinity','-Infinity') OR v_purchase_price::text IN ('NaN','Infinity','-Infinity')
     OR (v_reorder IS NOT NULL AND v_reorder::text IN ('NaN','Infinity','-Infinity'))
     OR v_sale_price<0 OR v_purchase_price<0 OR (v_reorder IS NOT NULL AND v_reorder<0) THEN
    RAISE EXCEPTION 'Catalogue prices and reorder levels must be finite and non-negative.' USING ERRCODE='22023';
  END IF;
  v_track := CASE WHEN v_kind='service' THEN false WHEN v_kind='drug' THEN true
                  ELSE COALESCE(NULLIF(p_item->>'track_inventory','')::boolean,true) END;
  v_active := COALESCE(NULLIF(p_item->>'is_active','')::boolean,true);
  IF NOT v_active AND NOT public.can_manage_healthcare_catalogue(p_business_id,true)
     AND (p_item_id IS NULL OR EXISTS (
       SELECT 1 FROM public.products p
        WHERE p.id=p_item_id AND p.business_id=p_business_id AND p.is_active IS TRUE
     )) THEN
    RAISE EXCEPTION 'Only an administrator can deactivate a healthcare catalogue item.' USING ERRCODE='42501';
  END IF;
  v_department := NULLIF(p_item->>'department_id','')::uuid;
  IF v_department IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.departments d WHERE d.id=v_department AND d.business_id=p_business_id
  ) THEN
    RAISE EXCEPTION 'The selected cost centre does not belong to this business.' USING ERRCODE='23503';
  END IF;
  v_currency := COALESCE(NULLIF(p_currency,''),(SELECT b.base_currency::text FROM public.businesses b WHERE b.id=p_business_id),'MWK')::public.currency_code;

  IF p_item_id IS NULL THEN
    v_sales_tax := COALESCE(NULLIF(p_item->>'sales_tax_code','')::public.tax_code,'vat_exempt'::public.tax_code);
    v_purchase_tax := COALESCE(NULLIF(p_item->>'purchase_tax_code','')::public.tax_code,'none'::public.tax_code);
    INSERT INTO public.products(
      business_id,currency,name,sku,description,healthcare_item_type,product_type,is_dispensable,
      strength,dosage_form,unit_of_measure,sale_price,purchase_price,purchase_tax_code,sales_tax_code,
      track_inventory,reorder_level,department_id,is_active
    ) VALUES (
      p_business_id,v_currency,v_name,NULLIF(btrim(COALESCE(p_item->>'sku','')),''),
      NULLIF(btrim(COALESCE(p_item->>'description','')),''),v_kind,
      CASE WHEN v_kind='service' THEN 'service' ELSE 'trading_good' END,
      (v_kind='drug' AND v_active),
      CASE WHEN v_kind='drug' THEN NULLIF(btrim(COALESCE(p_item->>'strength','')),'') ELSE NULL END,
      CASE WHEN v_kind='drug' THEN NULLIF(btrim(COALESCE(p_item->>'dosage_form','')),'') ELSE NULL END,
      COALESCE(NULLIF(btrim(COALESCE(p_item->>'unit_of_measure','')),''),'each'),
      v_sale_price,v_purchase_price,v_purchase_tax,v_sales_tax,v_track,v_reorder,v_department,v_active
    ) RETURNING * INTO v_product;
  ELSE
    SELECT * INTO v_product FROM public.products
     WHERE id=p_item_id AND business_id=p_business_id AND healthcare_item_type IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Healthcare catalogue item not found.' USING ERRCODE='P0002'; END IF;
    -- Reclassification changes pharmacy/stock semantics. Do not detach a
    -- product from existing batch, movement, or non-zero balance history;
    -- resolve legacy inventory explicitly before changing its healthcare kind.
    IF v_product.healthcare_item_type IS DISTINCT FROM v_kind AND (
      EXISTS (SELECT 1 FROM public.medication_batches mb
               WHERE mb.business_id=p_business_id AND mb.product_id=p_item_id)
      OR EXISTS (SELECT 1 FROM public.stock_movements sm
                  WHERE sm.business_id=p_business_id AND sm.product_id=p_item_id)
      OR EXISTS (SELECT 1 FROM public.inventory_balances ib
                  WHERE ib.business_id=p_business_id AND ib.product_id=p_item_id
                    AND (COALESCE(ib.quantity_on_hand,0)<>0 OR COALESCE(ib.quantity_reserved,0)<>0))
    ) THEN
      RAISE EXCEPTION 'A healthcare catalogue item with stock history cannot be reclassified; resolve its inventory first.'
        USING ERRCODE='23514';
    END IF;
    IF p_item ? 'purchase_tax_code' THEN
      v_purchase_tax := COALESCE(NULLIF(p_item->>'purchase_tax_code','')::public.tax_code,v_product.purchase_tax_code);
    ELSE
      v_purchase_tax := v_product.purchase_tax_code;
    END IF;
    IF p_item ? 'sales_tax_code' THEN
      v_sales_tax := COALESCE(NULLIF(p_item->>'sales_tax_code','')::public.tax_code,v_product.sales_tax_code);
    ELSE
      v_sales_tax := v_product.sales_tax_code;
    END IF;
    UPDATE public.products SET
      name=v_name,sku=NULLIF(btrim(COALESCE(p_item->>'sku','')),''),
      description=NULLIF(btrim(COALESCE(p_item->>'description','')),''),
      healthcare_item_type=v_kind,
      product_type=CASE WHEN v_kind='service' THEN 'service' ELSE 'trading_good' END,
      is_dispensable=(v_kind='drug' AND v_active),
      strength=CASE WHEN v_kind='drug' THEN NULLIF(btrim(COALESCE(p_item->>'strength','')),'') ELSE NULL END,
      dosage_form=CASE WHEN v_kind='drug' THEN NULLIF(btrim(COALESCE(p_item->>'dosage_form','')),'') ELSE NULL END,
      unit_of_measure=COALESCE(NULLIF(btrim(COALESCE(p_item->>'unit_of_measure','')),''),'each'),
      sale_price=v_sale_price,purchase_price=v_purchase_price,
      purchase_tax_code=v_purchase_tax,sales_tax_code=v_sales_tax,
      track_inventory=v_track,reorder_level=v_reorder,department_id=v_department,
      is_active=v_active,updated_at=now()
     WHERE id=p_item_id AND business_id=p_business_id RETURNING * INTO v_product;
  END IF;
  RETURN to_jsonb(v_product);
END;
$function$;
REVOKE ALL ON FUNCTION public.save_healthcare_catalogue_item(uuid,uuid,jsonb,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_healthcare_catalogue_item(uuid,uuid,jsonb,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.deactivate_healthcare_catalogue_item(
  p_business_id uuid,
  p_item_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_product public.products%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_item_id IS NULL
     OR NOT public.can_manage_healthcare_catalogue(p_business_id,true) THEN
    RAISE EXCEPTION 'Only an active business administrator can deactivate catalogue items.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_product FROM public.products
   WHERE id=p_item_id AND business_id=p_business_id AND healthcare_item_type IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Healthcare catalogue item not found.' USING ERRCODE='P0002'; END IF;
  UPDATE public.products SET is_active=false,is_dispensable=false,updated_at=now()
   WHERE id=p_item_id AND business_id=p_business_id RETURNING * INTO v_product;
  RETURN to_jsonb(v_product);
END;
$function$;
REVOKE ALL ON FUNCTION public.deactivate_healthcare_catalogue_item(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deactivate_healthcare_catalogue_item(uuid,uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
