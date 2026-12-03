-- ============================================================================
-- 20270120000000_healthcare_triage_trigger_audit_and_force_rls.sql
-- WP-08a:
--   1. DEF-02b (P0): Enforce triage_write via BEFORE UPDATE trigger on
--      public.patient_visits for clinical vitals, triage metadata, and
--      restricted clinical stage transitions.
--   2. DEF-10d (P1): Attach PHI-redacted hash-chained trg_audit_* triggers
--      to core healthcare clinical tables.
--   3. DEF-14 (P2): Enable FORCE ROW LEVEL SECURITY across all 24 healthcare
--      PHI and clinical operational tables.
-- ============================================================================

-- ── 1. DEF-02b: patient_visits triage & clinical stage guard ────────────────
CREATE OR REPLACE FUNCTION public.enforce_patient_visits_triage_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
DECLARE
  v_has_triage_write boolean;
  v_has_billing_write boolean;
  v_has_patients_write boolean;
  v_triage_notes_changed boolean;
  v_clinical_vitals_changed boolean;
BEGIN
  -- Trusted SECURITY DEFINER RPCs (e.g. dispense_prescription_item,
  -- admit_patient_to_bed, discharge_patient) and service_role bypass.
  IF current_user IN ('postgres', 'service_role', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  v_has_triage_write := public.can_access_healthcare_station(NEW.business_id, 'triage_write');
  IF v_has_triage_write THEN
    RETURN NEW;
  END IF;

  v_clinical_vitals_changed :=
       NEW.systolic_bp       IS DISTINCT FROM OLD.systolic_bp
    OR NEW.diastolic_bp      IS DISTINCT FROM OLD.diastolic_bp
    OR NEW.heart_rate        IS DISTINCT FROM OLD.heart_rate
    OR NEW.temperature       IS DISTINCT FROM OLD.temperature
    OR NEW.respiratory_rate  IS DISTINCT FROM OLD.respiratory_rate
    OR NEW.oxygen_saturation IS DISTINCT FROM OLD.oxygen_saturation
    OR NEW.weight_kg         IS DISTINCT FROM OLD.weight_kg
    OR NEW.height_cm         IS DISTINCT FROM OLD.height_cm
    OR NEW.blood_sugar_mg_dl IS DISTINCT FROM OLD.blood_sugar_mg_dl
    OR NEW.acuity_level      IS DISTINCT FROM OLD.acuity_level
    OR NEW.triaged_at        IS DISTINCT FROM OLD.triaged_at
    OR NEW.triaged_by        IS DISTINCT FROM OLD.triaged_by;

  IF v_clinical_vitals_changed THEN
    RAISE EXCEPTION
      'Only triage-authorized clinical staff may alter vital signs or triage assessment.'
      USING ERRCODE = '42501';
  END IF;

  -- Allow reception checkInAppointment to copy appointment.reason once onto an
  -- untriaged registered visit; block any subsequent edit to triage_notes.
  v_triage_notes_changed := NEW.triage_notes IS DISTINCT FROM OLD.triage_notes;
  IF v_triage_notes_changed THEN
    IF NOT (
      OLD.triaged_at IS NULL
      AND OLD.triage_notes IS NULL
      AND OLD.stage = 'registered'
      AND NEW.stage = 'registered'
      AND public.can_access_healthcare_station(NEW.business_id, 'patients_write')
    ) THEN
      RAISE EXCEPTION
        'Only triage-authorized clinical staff may modify triage notes.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.stage IS DISTINCT FROM OLD.stage THEN
    v_has_billing_write := public.can_access_healthcare_station(NEW.business_id, 'billing_write');
    v_has_patients_write := public.can_access_healthcare_station(NEW.business_id, 'patients_write');

    IF v_has_billing_write AND NEW.stage IN ('in_billing', 'completed') THEN
      RETURN NEW;
    END IF;

    IF v_has_patients_write
       AND NEW.stage = 'cancelled'
       AND OLD.stage IN ('registered', 'triaged') THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION
      'Only triage-authorized clinical staff may advance clinical visit stages.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_patient_visits_triage_write ON public.patient_visits;
CREATE TRIGGER trg_enforce_patient_visits_triage_write
  BEFORE UPDATE ON public.patient_visits
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_patient_visits_triage_write();

-- ── 2. DEF-10d: PHI-redacted clinical audit triggers ────────────────────────
CREATE OR REPLACE FUNCTION public._redact_healthcare_audit_phi(p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $function$
DECLARE
  v_key text;
  v_out jsonb;
BEGIN
  IF p_data IS NULL THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_data) <> 'object' THEN
    RETURN p_data;
  END IF;

  v_out := public._redact_audit_pii(p_data);
  FOREACH v_key IN ARRAY ARRAY[
    'first_name', 'last_name', 'phone', 'email', 'address',
    'emergency_contact_name', 'emergency_contact_phone',
    'allergies', 'chronic_conditions',
    'chief_complaint', 'history_of_present_illness', 'physical_examination',
    'diagnosis', 'treatment_plan', 'doctor_notes',
    'triage_notes', 'telemedicine_notes', 'instructions', 'notes',
    'result_value', 'technician_notes', 'findings', 'impression',
    'note', 'admission_reason', 'discharge_summary', 'reason'
  ]
  LOOP
    IF v_out ? v_key THEN
      v_out := v_out || jsonb_build_object(v_key, '[REDACTED]');
    END IF;
  END LOOP;

  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public.log_healthcare_audit_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_row_json jsonb;
  v_business_id uuid;
  v_user_id uuid := auth.uid();
  v_email text;
  v_now timestamptz := now();
  v_prev text;
  v_hash text;
  v_old_values jsonb;
  v_new_values jsonb;
  v_event_type text;
  v_resource_id uuid;
  v_resource_ref text;
  v_ip inet := public._audit_request_ip();
BEGIN
  v_row_json := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_business_id := NULLIF(v_row_json ->> 'business_id', '')::uuid;
  v_resource_id := NULLIF(v_row_json ->> 'id', '')::uuid;

  IF v_business_id IS NULL OR v_resource_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  v_resource_ref := COALESCE(
    NULLIF(v_row_json ->> 'mrn', ''),
    NULLIF(v_row_json ->> 'visit_number', ''),
    NULLIF(v_row_json ->> 'claim_number', ''),
    NULLIF(v_row_json ->> 'admission_number', ''),
    NULLIF(v_row_json ->> 'order_number', '')
  );

  IF TG_OP = 'INSERT' THEN
    v_old_values := NULL;
    v_new_values := public._redact_healthcare_audit_phi(to_jsonb(NEW));
    v_event_type := TG_TABLE_NAME || '_created';
  ELSIF TG_OP = 'UPDATE' THEN
    v_old_values := public._redact_healthcare_audit_phi(to_jsonb(OLD));
    v_new_values := public._redact_healthcare_audit_phi(to_jsonb(NEW));
    v_event_type := TG_TABLE_NAME || '_updated';
  ELSE
    v_old_values := public._redact_healthcare_audit_phi(to_jsonb(OLD));
    v_new_values := NULL;
    v_event_type := TG_TABLE_NAME || '_deleted';
  END IF;

  IF v_user_id IS NOT NULL THEN
    SELECT email INTO v_email FROM auth.users WHERE id = v_user_id;
  END IF;

  SELECT entry_hash INTO v_prev
    FROM public.audit_log
   WHERE business_id = v_business_id
   ORDER BY id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, v_business_id, v_user_id, v_now, v_event_type, TG_TABLE_NAME,
    v_resource_id::text, v_resource_ref, v_old_values, v_new_values, NULL
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    v_business_id, v_user_id, v_email, v_event_type, TG_TABLE_NAME, v_resource_id,
    v_resource_ref, v_old_values, v_new_values, NULL, v_now, v_ip,
    v_prev, v_hash
  );

  RETURN COALESCE(NEW, OLD);
END;
$function$;

REVOKE ALL ON FUNCTION public._redact_healthcare_audit_phi(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.log_healthcare_audit_event() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_audit_patients ON public.patients;
CREATE TRIGGER trg_audit_patients
  AFTER INSERT OR UPDATE OR DELETE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_patient_visits ON public.patient_visits;
CREATE TRIGGER trg_audit_patient_visits
  AFTER INSERT OR UPDATE OR DELETE ON public.patient_visits
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_clinical_consultations ON public.clinical_consultations;
CREATE TRIGGER trg_audit_clinical_consultations
  AFTER INSERT OR UPDATE OR DELETE ON public.clinical_consultations
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_prescriptions ON public.prescriptions;
CREATE TRIGGER trg_audit_prescriptions
  AFTER INSERT OR UPDATE OR DELETE ON public.prescriptions
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_lab_orders ON public.lab_orders;
CREATE TRIGGER trg_audit_lab_orders
  AFTER INSERT OR UPDATE OR DELETE ON public.lab_orders
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_lab_order_items ON public.lab_order_items;
CREATE TRIGGER trg_audit_lab_order_items
  AFTER INSERT OR UPDATE OR DELETE ON public.lab_order_items
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_dispensation_records ON public.dispensation_records;
CREATE TRIGGER trg_audit_dispensation_records
  AFTER INSERT OR UPDATE OR DELETE ON public.dispensation_records
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_insurance_claims ON public.insurance_claims;
CREATE TRIGGER trg_audit_insurance_claims
  AFTER INSERT OR UPDATE OR DELETE ON public.insurance_claims
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_patient_admissions ON public.patient_admissions;
CREATE TRIGGER trg_audit_patient_admissions
  AFTER INSERT OR UPDATE OR DELETE ON public.patient_admissions
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_radiology_orders ON public.radiology_orders;
CREATE TRIGGER trg_audit_radiology_orders
  AFTER INSERT OR UPDATE OR DELETE ON public.radiology_orders
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

DROP TRIGGER IF EXISTS trg_audit_healthcare_appointments ON public.healthcare_appointments;
CREATE TRIGGER trg_audit_healthcare_appointments
  AFTER INSERT OR UPDATE OR DELETE ON public.healthcare_appointments
  FOR EACH ROW EXECUTE FUNCTION public.log_healthcare_audit_event();

-- ── 3. DEF-14: FORCE ROW LEVEL SECURITY on all 24 healthcare tables ─────────
ALTER TABLE public.patients FORCE ROW LEVEL SECURITY;
ALTER TABLE public.patient_visits FORCE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_consultations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.prescriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.prescription_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lab_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lab_order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lab_specimens FORCE ROW LEVEL SECURITY;
ALTER TABLE public.medication_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dispensation_records FORCE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_providers FORCE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_claim_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_fee_contracts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_fee_earnings FORCE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_wards FORCE ROW LEVEL SECURITY;
ALTER TABLE public.hospital_beds FORCE ROW LEVEL SECURITY;
ALTER TABLE public.patient_admissions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.bed_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.inpatient_care_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.radiology_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.radiology_order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_procedure_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.healthcare_appointments FORCE ROW LEVEL SECURITY;
