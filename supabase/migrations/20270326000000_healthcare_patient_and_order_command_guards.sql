-- Preserve cross-site legacy patient identity while tightening healthcare
-- command boundaries for branchless records and diagnostic/procedure orders.

BEGIN;

-- Branchless historical patients may have visits at several branches. Their
-- branch_id must remain NULL; only users with organisation-wide branch access
-- may edit that shared demographic row. Branch-local users cannot promote one
-- historical visit's branch into the patient's permanent registration scope.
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

  IF v_branch_id IS NULL THEN
    -- A NULL branch is valid only when preserving an existing legacy patient
    -- and the caller is already authorised organisation-wide. This also keeps
    -- null-branch patients invisible to branch-only members under patients_select.
    IF p_patient_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,NULL) THEN
      RAISE EXCEPTION 'Select an active healthcare branch you are authorized to access.' USING ERRCODE = '42501';
    END IF;
  ELSIF NOT public.can_access_healthcare_branch(p_business_id,v_branch_id)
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

-- A visit row lock serializes order creation/replacement against lifecycle
-- transitions. Existing result/dispense completion remains possible, but an
-- order-payload change cannot be smuggled through by changing status too.
CREATE OR REPLACE FUNCTION public.healthcare_order_visit_stage_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_business_id uuid;
  v_visit_id uuid;
  v_stage text;
  v_check_stage boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_business_id := OLD.business_id;
    v_visit_id := OLD.visit_id;
    v_check_stage := true;
  ELSE
    v_business_id := NEW.business_id;
    v_visit_id := NEW.visit_id;
    v_check_stage := TG_OP = 'INSERT';
    IF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.business_id IS DISTINCT FROM OLD.business_id
         OR NEW.visit_id IS DISTINCT FROM OLD.visit_id
         OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
         OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
        RAISE EXCEPTION 'Clinical order identity, tenant, branch and visit are immutable.' USING ERRCODE = '23514';
      END IF;
      IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
        v_check_stage := true;
      ELSE
        -- A pure workflow transition (e.g. collected -> completed or ordered
        -- -> dispensed) may finish on a terminal visit. Any simultaneous edit
        -- to authored order fields is a replacement and must still check stage.
        v_check_stage := CASE TG_TABLE_NAME
          WHEN 'prescriptions' THEN
            (to_jsonb(NEW) - ARRAY['status','dispensed_at','dispensed_by','updated_at'])
              IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status','dispensed_at','dispensed_by','updated_at'])
          WHEN 'lab_orders' THEN
            (to_jsonb(NEW) - ARRAY['status','verified_at','verified_by','updated_at'])
              IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status','verified_at','verified_by','updated_at'])
          WHEN 'clinical_procedure_orders' THEN
            (to_jsonb(NEW) - ARRAY['status','performed_by','performed_at','updated_at'])
              IS DISTINCT FROM
            (to_jsonb(OLD) - ARRAY['status','performed_by','performed_at','updated_at'])
          ELSE true
        END;
      END IF;
    END IF;
  END IF;

  IF NOT v_check_stage THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  SELECT pv.stage::text INTO v_stage
    FROM public.patient_visits pv
   WHERE pv.id = v_visit_id AND pv.business_id = v_business_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Patient visit not found for the clinical order.' USING ERRCODE = 'P0002';
  END IF;
  IF v_stage IN ('completed','cancelled','admitted') THEN
    RAISE EXCEPTION 'Orders cannot be added or replaced on a closed or admitted visit.' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_order_visit_stage_guard() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_healthcare_order_visit_stage_guard ON public.prescriptions;
CREATE TRIGGER trg_healthcare_order_visit_stage_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.prescriptions
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_order_visit_stage_guard();
DROP TRIGGER IF EXISTS trg_healthcare_order_visit_stage_guard ON public.lab_orders;
CREATE TRIGGER trg_healthcare_order_visit_stage_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.lab_orders
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_order_visit_stage_guard();
DROP TRIGGER IF EXISTS trg_healthcare_order_visit_stage_guard ON public.clinical_procedure_orders;
CREATE TRIGGER trg_healthcare_order_visit_stage_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.clinical_procedure_orders
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_order_visit_stage_guard();

-- Prescription authoring and dispensing also have atomic command paths. Raw
-- header/item DML would allow a clinician to mark medication dispensed without
-- the pharmacy stock, movement and COGS transaction, so expose read-only rows.
DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT tablename, policyname
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('prescriptions','prescription_items')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END $$;
DROP POLICY IF EXISTS prescriptions_select ON public.prescriptions;
CREATE POLICY prescriptions_select ON public.prescriptions
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
DROP POLICY IF EXISTS prescription_items_select ON public.prescription_items;
CREATE POLICY prescription_items_select ON public.prescription_items
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.prescriptions p
     WHERE p.id = prescription_items.prescription_id
       AND public.can_access_healthcare_station(p.business_id, 'pharmacy_read')
       AND public.can_access_healthcare_branch(p.business_id, p.branch_id)
  ));

CREATE OR REPLACE FUNCTION public.healthcare_prescription_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon','authenticated','service_role') THEN
    RAISE EXCEPTION 'Prescription headers and items are changed only through authorized clinical commands.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_prescription_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_prescription_mutation_guard ON public.prescriptions;
CREATE TRIGGER trg_healthcare_prescription_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.prescriptions
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_prescription_mutation_guard();
DROP TRIGGER IF EXISTS trg_healthcare_prescription_mutation_guard ON public.prescription_items;
CREATE TRIGGER trg_healthcare_prescription_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.prescription_items
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_prescription_mutation_guard();

-- Procedure creation/completion already uses SECURITY DEFINER commands. Raw
-- authenticated/service-role writes skip those atomic visit reconciliation and
-- attribution checks, so retain branch-scoped reads and remove all DML policies.
DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT policyname
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'clinical_procedure_orders'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.clinical_procedure_orders', p.policyname);
  END LOOP;
END $$;
DROP POLICY IF EXISTS clinical_procedure_orders_select ON public.clinical_procedure_orders;
CREATE POLICY clinical_procedure_orders_select ON public.clinical_procedure_orders
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'procedure_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

CREATE OR REPLACE FUNCTION public.healthcare_clinical_procedure_order_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Clinical procedure orders are retained records and cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF current_user IN ('anon','authenticated','service_role') THEN
    RAISE EXCEPTION 'Clinical procedure orders are changed only through authorized clinical commands.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.performed_by IS DISTINCT FROM OLD.performed_by
     AND NEW.performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'A procedure completion must be attributed to the signed-in user.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_clinical_procedure_order_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_clinical_procedure_order_mutation_guard ON public.clinical_procedure_orders;
CREATE TRIGGER trg_healthcare_clinical_procedure_order_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.clinical_procedure_orders
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_clinical_procedure_order_mutation_guard();

-- Dispensation records are generated inside dispense_prescription_item; raw
-- insert/delete or clinical-field edits could forge stock leaving the pharmacy.
-- The service retains one narrow compatibility write: link the journal entry
-- after legacy clients post COGS separately. Allow only a first-time link to
-- the matching business/source entry, and no other column changes.
DROP POLICY IF EXISTS "dispensation_records_write" ON public.dispensation_records;
DROP POLICY IF EXISTS dispensation_records_write ON public.dispensation_records;
DROP POLICY IF EXISTS dispensation_records_link_journal ON public.dispensation_records;
CREATE POLICY dispensation_records_link_journal ON public.dispensation_records
  FOR UPDATE TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

CREATE OR REPLACE FUNCTION public.healthcare_dispensation_record_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP IN ('INSERT','DELETE') THEN
    IF current_user IN ('anon','authenticated','service_role') THEN
      RAISE EXCEPTION 'Dispensation records are created only by dispense_prescription_item and cannot be deleted.' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF current_user = 'service_role' THEN
    RAISE EXCEPTION 'Service-role writes must use the authorized pharmacy command.' USING ERRCODE = '42501';
  END IF;
  IF current_user IN ('anon','authenticated') THEN
    IF (to_jsonb(NEW) - 'journal_entry_id') IS DISTINCT FROM (to_jsonb(OLD) - 'journal_entry_id') THEN
      RAISE EXCEPTION 'Dispensation details are immutable; only the pharmacy COGS journal link may be added.' USING ERRCODE = '42501';
    END IF;
    IF NEW.journal_entry_id IS NOT DISTINCT FROM OLD.journal_entry_id THEN
      RETURN NEW;
    END IF;
    IF OLD.journal_entry_id IS NOT NULL OR NEW.journal_entry_id IS NULL THEN
      RAISE EXCEPTION 'A dispensation journal link may only be added once.' USING ERRCODE = '42501';
    END IF;
    IF auth.uid() IS NULL
       OR NOT public.can_access_healthcare_station(OLD.business_id, 'pharmacy_write')
       OR NOT public.can_access_healthcare_branch(OLD.business_id, OLD.branch_id) THEN
      RAISE EXCEPTION 'Not authorized to link this dispensation to pharmacy COGS.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.journal_entries je
       WHERE je.id = NEW.journal_entry_id
         AND je.business_id = OLD.business_id
         AND je.source_type = 'dispensation'
         AND je.source_id::text = OLD.id::text
         AND je.posting_key = 'dispense:' || OLD.id::text || ':cogs'
         AND je.status = 'posted'
    ) THEN
      RAISE EXCEPTION 'The journal entry must belong to this dispensation.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_dispensation_record_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_dispensation_record_mutation_guard ON public.dispensation_records;
CREATE TRIGGER trg_healthcare_dispensation_record_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.dispensation_records
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_dispensation_record_mutation_guard();

NOTIFY pgrst, 'reload schema';
COMMIT;
