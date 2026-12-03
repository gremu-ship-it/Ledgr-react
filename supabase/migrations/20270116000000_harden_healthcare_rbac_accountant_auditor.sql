-- ============================================================================
-- 20270116000000_harden_healthcare_rbac_accountant_auditor.sql
-- WP-04 (DEF-02): Gate healthcare PHI reads for auditor/viewer and remove
-- accountant clinical writes & clinical note reads across all 24 healthcare
-- tables. Owners, admins, and medical_director retain full clinical authority
-- (cross-site rows remain informational until WP-15).
-- ============================================================================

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

  -- Auditors never hold clinical write authority.
  IF p_station LIKE '%_write' AND v_role = 'auditor' THEN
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
      RETURN v_clinical_role IN ('clinician', 'nurse', 'lab_tech', 'billing_clerk');
    WHEN 'lab_write', 'lab_station_write' THEN
      RETURN v_clinical_role IN ('clinician', 'lab_tech');
    WHEN 'radiology_read' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse', 'radiologist', 'billing_clerk');
    WHEN 'radiology_write' THEN
      RETURN v_clinical_role IN ('clinician', 'radiologist');
    WHEN 'pharmacy_read' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse', 'pharmacist', 'billing_clerk');
    WHEN 'pharmacy_write' THEN
      RETURN v_clinical_role IN ('clinician', 'pharmacist');
    WHEN 'inpatient_read' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse', 'pharmacist', 'billing_clerk');
    WHEN 'inpatient_write' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse');
    WHEN 'billing_read' THEN
      RETURN v_clinical_role IN ('billing_clerk', 'reception', 'clinician', 'pharmacist');
    WHEN 'billing_write', 'billing_station_write' THEN
      RETURN v_clinical_role IN ('billing_clerk');
    WHEN 'commissions_read' THEN
      RETURN v_clinical_role IN ('billing_clerk', 'clinician');
    WHEN 'commissions_write' THEN
      RETURN v_clinical_role IN ('billing_clerk');
    ELSE
      RETURN v_clinical_role IN ('clinician', 'nurse');
  END CASE;
END;
$function$;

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

  IF v_role = 'auditor' THEN
    RETURN false;
  END IF;

  IF v_clinical_role IS NOT NULL THEN
    RETURN v_clinical_role IN ('clinician', 'medical_director');
  END IF;

  -- Non-clinical roles (including accountant) cannot write clinical notes.
  RETURN false;
END;
$function$;
