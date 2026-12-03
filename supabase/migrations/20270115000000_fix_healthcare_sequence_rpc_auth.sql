-- ============================================================================
-- 20270115000000_fix_healthcare_sequence_rpc_auth.sql
-- WP-17 (DEF-16): Replace base-role/financial authorization checks in
-- next_specimen_barcode, next_claim_number, and next_admission_number with
-- clinical station authority (lab_station_write / billing_station_write /
-- triage_write), rejecting viewer, auditor, accountant, and anon callers.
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

  IF v_clinical_role IS NULL THEN
    IF p_station IN ('lab_station_write', 'billing_station_write', 'triage_write') THEN
      RETURN false;
    END IF;
    IF p_station LIKE '%_write' THEN
      RETURN public.can_write_financial_data(p_business_id);
    END IF;
    RETURN public.can_read_financial_data(p_business_id);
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

CREATE OR REPLACE FUNCTION public.next_specimen_barcode(p_business_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user   uuid := auth.uid();
  v_prefix text := 'SMP-' || to_char(CURRENT_DATE, 'YYYY') || '-';
  v_next   integer;
BEGIN
  IF v_user IS NULL OR NOT public.can_access_healthcare_station(p_business_id, 'lab_station_write') THEN
    RAISE EXCEPTION 'Not authorised to generate specimen barcodes for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(MAX(substring(specimen_barcode FROM '[0-9]+$')::integer), 0) + 1
    INTO v_next
    FROM public.lab_specimens
   WHERE business_id = p_business_id
     AND specimen_barcode LIKE v_prefix || '%';

  RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$function$;

CREATE OR REPLACE FUNCTION public.next_claim_number(p_business_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user   uuid := auth.uid();
  v_year   integer := extract(year FROM current_date)::integer;
  v_prefix text := 'CLM-' || v_year::text || '-';
  v_next   integer;
BEGIN
  IF v_user IS NULL OR NOT public.can_access_healthcare_station(p_business_id, 'billing_station_write') THEN
    RAISE EXCEPTION 'Not authorised to create claims for this business.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':' || v_year::text, 0));

  SELECT COALESCE(MAX(
           NULLIF(regexp_replace(claim_number, '^CLM-[0-9]{4}-', ''), '')::integer
         ), 0) + 1
    INTO v_next
    FROM public.insurance_claims
   WHERE business_id = p_business_id
     AND claim_number LIKE v_prefix || '%'
     AND claim_number ~ '^CLM-[0-9]{4}-[0-9]+$';

  RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$function$;

CREATE OR REPLACE FUNCTION public.next_admission_number(p_business_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user   uuid := auth.uid();
  v_year   integer := extract(year FROM current_date)::integer;
  v_prefix text := 'ADM-' || v_year::text || '-';
  v_next   integer;
BEGIN
  IF v_user IS NULL OR NOT public.can_access_healthcare_station(p_business_id, 'triage_write') THEN
    RAISE EXCEPTION 'Not authorised to admit patients for this business.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':ADM:' || v_year::text, 0));

  SELECT COALESCE(MAX(
           NULLIF(regexp_replace(admission_number, '^ADM-[0-9]{4}-', ''), '')::integer
         ), 0) + 1
    INTO v_next
    FROM public.patient_admissions
   WHERE business_id = p_business_id
     AND admission_number LIKE v_prefix || '%'
     AND admission_number ~ '^ADM-[0-9]{4}-[0-9]+$';

  RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$function$;

REVOKE ALL ON FUNCTION public.next_specimen_barcode(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_specimen_barcode(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.next_claim_number(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_claim_number(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.next_admission_number(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_admission_number(uuid) TO authenticated, service_role;
