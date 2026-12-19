-- Healthcare-only authorization hardening. Shared DEC-03 can_access_branch,
-- financial helpers and non-healthcare invoice policies are intentionally unchanged.
-- Explicit healthcare authorization function definitions. These are copied
-- from the latest in-repo definitions and changed here without runtime source
-- rewriting.
CREATE OR REPLACE FUNCTION public.can_access_healthcare_branch(
  p_business_id uuid,
  p_branch_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user_id       uuid := auth.uid();
  v_role          text;
  v_clinical_role text;
  v_branch_id     uuid;
BEGIN
  IF v_user_id IS NULL OR p_business_id IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_profiles up
     WHERE up.id = v_user_id AND up.is_platform_admin IS TRUE
  ) THEN
    RETURN true;
  END IF;

  SELECT bu.role::text, bu.clinical_role, bu.branch_id
    INTO v_role, v_clinical_role, v_branch_id
    FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_user_id
     AND bu.is_active IS TRUE
   LIMIT 1;

  IF v_role IS NULL THEN
    RETURN false;
  END IF;

  IF v_role IN ('owner', 'admin') OR v_clinical_role = 'medical_director' THEN
    RETURN true;
  END IF;

  IF v_branch_id IS NULL THEN
    RETURN false;
  END IF;

  RETURN p_branch_id IS NOT NULL AND p_branch_id = v_branch_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.can_access_healthcare_branch(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_healthcare_branch(uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.can_access_healthcare_station(
  p_business_id uuid,
  p_station text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
  v_clinical_role text;
BEGIN
  IF v_user_id IS NULL OR p_business_id IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_profiles up
     WHERE up.id = v_user_id AND up.is_platform_admin IS TRUE
  ) THEN
    RETURN true;
  END IF;

  SELECT bu.role::text, bu.clinical_role
    INTO v_role, v_clinical_role
    FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_user_id
     AND bu.is_active IS TRUE
   LIMIT 1;

  IF v_role IS NULL THEN
    RETURN false;
  END IF;

  IF v_role IN ('owner', 'admin') THEN
    RETURN true;
  END IF;

  -- Non-clinical memberships (accountant, auditor, viewer, manager, cashier, ...)
  -- have zero clinical writes and zero healthcare PHI reads.
  IF v_clinical_role IS NULL THEN
    RETURN false;
  END IF;

  -- Read-only base roles cannot be elevated by a clinical profile.
  IF p_station LIKE '%_write' AND v_role IN ('viewer', 'auditor') THEN
    RETURN false;
  END IF;
  IF v_clinical_role = 'billing_clerk'
     AND v_role NOT IN ('owner', 'admin', 'accountant', 'sales_clerk') THEN
    RETURN false;
  END IF;

  IF v_clinical_role = 'medical_director' THEN
    RETURN true;
  END IF;

  CASE p_station
    WHEN 'patients_read' THEN
      RETURN v_clinical_role IN (
        'reception', 'nurse', 'clinician', 'lab_tech', 'radiologist', 'pharmacist', 'billing_clerk'
      );
    WHEN 'patients_write' THEN
      RETURN v_clinical_role IN ('reception', 'nurse', 'clinician', 'billing_clerk');
    WHEN 'triage_write' THEN
      RETURN v_clinical_role IN ('nurse', 'clinician');
    WHEN 'procedure_read' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse', 'billing_clerk');
    WHEN 'procedure_write' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse');
    WHEN 'lab_read' THEN
      RETURN v_clinical_role IN ('clinician', 'lab_tech', 'billing_clerk');
    WHEN 'lab_write', 'lab_station_write' THEN
      RETURN v_clinical_role IN ('clinician', 'lab_tech');
    WHEN 'radiology_read' THEN
      RETURN v_clinical_role IN ('clinician', 'radiologist', 'billing_clerk');
    WHEN 'radiology_write' THEN
      RETURN v_clinical_role IN ('clinician', 'radiologist');
    WHEN 'pharmacy_read' THEN
      RETURN v_clinical_role IN ('clinician', 'pharmacist', 'billing_clerk');
    WHEN 'pharmacy_write' THEN
      RETURN v_clinical_role = 'pharmacist';
    WHEN 'prescription_write' THEN
      RETURN v_clinical_role IN ('clinician', 'medical_director');
    WHEN 'inpatient_read' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse', 'billing_clerk');
    WHEN 'inpatient_write' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse');
    WHEN 'billing_read' THEN
      RETURN v_clinical_role = 'billing_clerk';
    WHEN 'billing_write', 'billing_station_write' THEN
      RETURN v_clinical_role IN ('billing_clerk');
    WHEN 'commissions_read' THEN
      RETURN v_clinical_role = 'billing_clerk';
    WHEN 'commissions_write' THEN
      RETURN v_clinical_role IN ('billing_clerk');
    ELSE
      RETURN v_clinical_role IN ('clinician', 'nurse');
  END CASE;
END;
$function$;
REVOKE ALL ON FUNCTION public.can_access_healthcare_station(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_healthcare_station(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.can_read_clinical_notes(p_business_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
  v_clinical_role text;
BEGIN
  IF v_user_id IS NULL OR p_business_id IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_profiles up
     WHERE up.id = v_user_id AND up.is_platform_admin IS TRUE
  ) THEN
    RETURN true;
  END IF;

  SELECT bu.role::text, bu.clinical_role
    INTO v_role, v_clinical_role
    FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_user_id
     AND bu.is_active IS TRUE
   LIMIT 1;

  IF v_role IS NULL THEN
    RETURN false;
  END IF;

  IF v_role = 'auditor' THEN
    RETURN false;
  END IF;

  IF v_role IN ('owner', 'admin') THEN
    RETURN true;
  END IF;

  IF v_clinical_role IS NOT NULL THEN
    RETURN v_clinical_role IN (
      'clinician', 'nurse', 'medical_director', 'pharmacist', 'lab_tech', 'radiologist'
    );
  END IF;

  -- Non-clinical roles (accountant, auditor, viewer, manager, ...) cannot read
  -- SOAP notes or diagnoses when clinical_role IS NULL.
  RETURN false;
END;
$function$;
REVOKE ALL ON FUNCTION public.can_read_clinical_notes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_clinical_notes(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.can_write_clinical_notes(p_business_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
  v_clinical_role text;
BEGIN
  IF v_user_id IS NULL OR p_business_id IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_profiles up
     WHERE up.id = v_user_id AND up.is_platform_admin IS TRUE
  ) THEN
    RETURN true;
  END IF;

  SELECT bu.role::text, bu.clinical_role
    INTO v_role, v_clinical_role
    FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_user_id
     AND bu.is_active IS TRUE
   LIMIT 1;

  IF v_role IS NULL THEN
    RETURN false;
  END IF;

  IF v_role IN ('owner', 'admin') THEN
    RETURN true;
  END IF;

  IF v_role IN ('viewer', 'auditor') THEN
    RETURN false;
  END IF;

  IF v_clinical_role IS NOT NULL THEN
    RETURN v_clinical_role IN ('clinician', 'medical_director');
  END IF;

  -- Non-clinical roles (including accountant) cannot write clinical notes.
  RETURN false;
END;
$function$;
REVOKE ALL ON FUNCTION public.can_write_clinical_notes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_write_clinical_notes(uuid) TO authenticated, service_role;

-- Prescribing is distinct from dispensing: clinicians may author visit
-- prescriptions and their lines, while only pharmacists may dispense or
-- receive stock through pharmacy_write.
DROP POLICY IF EXISTS prescriptions_write ON public.prescriptions;
CREATE POLICY prescriptions_write ON public.prescriptions
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'prescription_write')
         AND public.can_access_healthcare_branch(business_id, branch_id))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'prescription_write')
              AND public.can_access_healthcare_branch(business_id, branch_id));
DROP POLICY IF EXISTS prescription_items_write ON public.prescription_items;
CREATE POLICY prescription_items_write ON public.prescription_items
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.prescriptions p
                  WHERE p.id = prescription_items.prescription_id
                    AND public.can_access_healthcare_station(p.business_id, 'prescription_write')
                    AND public.can_access_healthcare_branch(p.business_id, p.branch_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.prescriptions p
                       WHERE p.id = prescription_items.prescription_id
                         AND public.can_access_healthcare_station(p.business_id, 'prescription_write')
                         AND public.can_access_healthcare_branch(p.business_id, p.branch_id)));

-- Tighten the patients policies only after the previous migration safely
-- backfills sole-branch patients. Apply the same branch predicate to both
-- visibility and every write path (including UPDATE destination rows).
DROP POLICY IF EXISTS patients_select ON public.patients;
DROP POLICY IF EXISTS patients_write ON public.patients;
CREATE POLICY patients_select ON public.patients
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_read')
         AND public.can_access_healthcare_branch(business_id, branch_id));
CREATE POLICY patients_write ON public.patients
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_write')
         AND public.can_access_healthcare_branch(business_id, branch_id))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'patients_write')
              AND public.can_access_healthcare_branch(business_id, branch_id));

NOTIFY pgrst, 'reload schema';
