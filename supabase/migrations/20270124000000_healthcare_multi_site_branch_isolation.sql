-- ============================================================================
-- 20270124000000_healthcare_multi_site_branch_isolation.sql
-- WP-15 (DEF-03): Full multi-site branch_id isolation across Healthcare schema,
-- RLS policies, parent->child branch inheritance triggers, and clinical RPCs.
-- ============================================================================

BEGIN;

-- ── 1. Add branch_id columns + indexes across healthcare tables ───────────────
ALTER TABLE public.patients
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.patient_visits
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.clinical_consultations
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.prescriptions
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.lab_orders
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.lab_specimens
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.medication_batches
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.dispensation_records
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.hospital_wards
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.hospital_beds
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.patient_admissions
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.bed_allocations
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.inpatient_care_logs
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.radiology_orders
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.clinical_procedure_orders
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.healthcare_appointments
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.insurance_claims
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;
ALTER TABLE public.doctor_fee_earnings
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_hc_patients_branch
  ON public.patients (business_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_hc_visits_branch
  ON public.patient_visits (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_consultations_branch
  ON public.clinical_consultations (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_prescriptions_branch
  ON public.prescriptions (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_lab_orders_branch
  ON public.lab_orders (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_medication_batches_branch
  ON public.medication_batches (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_hospital_wards_branch
  ON public.hospital_wards (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_hospital_beds_branch
  ON public.hospital_beds (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_patient_admissions_branch
  ON public.patient_admissions (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_radiology_orders_branch
  ON public.radiology_orders (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_procedure_orders_branch
  ON public.clinical_procedure_orders (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_appointments_branch
  ON public.healthcare_appointments (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_insurance_claims_branch
  ON public.insurance_claims (business_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_hc_doctor_earnings_branch
  ON public.doctor_fee_earnings (business_id, branch_id);

-- ── 2. Branch inheritance & tenant validation trigger ─────────────────────────
CREATE OR REPLACE FUNCTION public._hc_sync_branch_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_parent_branch_id uuid;
BEGIN
  IF NEW.branch_id IS NULL THEN
    CASE TG_TABLE_NAME
      WHEN 'clinical_consultations', 'prescriptions', 'lab_orders',
           'radiology_orders', 'clinical_procedure_orders', 'insurance_claims',
           'doctor_fee_earnings' THEN
        IF NEW.visit_id IS NOT NULL THEN
          SELECT pv.branch_id INTO v_parent_branch_id
            FROM public.patient_visits pv
           WHERE pv.id = NEW.visit_id AND pv.business_id = NEW.business_id;
          NEW.branch_id := v_parent_branch_id;
        END IF;
      WHEN 'patient_admissions' THEN
        IF NEW.visit_id IS NOT NULL THEN
          SELECT pv.branch_id INTO v_parent_branch_id
            FROM public.patient_visits pv
           WHERE pv.id = NEW.visit_id AND pv.business_id = NEW.business_id;
          NEW.branch_id := v_parent_branch_id;
        END IF;
      WHEN 'hospital_beds' THEN
        IF NEW.ward_id IS NOT NULL THEN
          SELECT hw.branch_id INTO v_parent_branch_id
            FROM public.hospital_wards hw
           WHERE hw.id = NEW.ward_id AND hw.business_id = NEW.business_id;
          NEW.branch_id := v_parent_branch_id;
        END IF;
      WHEN 'bed_allocations' THEN
        IF NEW.bed_id IS NOT NULL THEN
          SELECT COALESCE(hb.branch_id, hw.branch_id) INTO v_parent_branch_id
            FROM public.hospital_beds hb
            LEFT JOIN public.hospital_wards hw ON hw.id = hb.ward_id
           WHERE hb.id = NEW.bed_id AND hb.business_id = NEW.business_id;
          NEW.branch_id := v_parent_branch_id;
        END IF;
      WHEN 'inpatient_care_logs' THEN
        IF NEW.admission_id IS NOT NULL THEN
          SELECT pa.branch_id INTO v_parent_branch_id
            FROM public.patient_admissions pa
           WHERE pa.id = NEW.admission_id AND pa.business_id = NEW.business_id;
          NEW.branch_id := v_parent_branch_id;
        END IF;
      WHEN 'lab_specimens' THEN
        IF NEW.lab_order_id IS NOT NULL THEN
          SELECT lo.branch_id INTO v_parent_branch_id
            FROM public.lab_orders lo
           WHERE lo.id = NEW.lab_order_id AND lo.business_id = NEW.business_id;
          NEW.branch_id := v_parent_branch_id;
        END IF;
      WHEN 'dispensation_records' THEN
        IF NEW.batch_id IS NOT NULL THEN
          SELECT mb.branch_id INTO v_parent_branch_id
            FROM public.medication_batches mb
           WHERE mb.id = NEW.batch_id AND mb.business_id = NEW.business_id;
          NEW.branch_id := v_parent_branch_id;
        END IF;
      ELSE
        NULL;
    END CASE;
  END IF;

  IF NEW.branch_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.branches br
       WHERE br.id = NEW.branch_id
         AND br.business_id = NEW.business_id
         AND br.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Branch % does not belong to this healthcare business.', NEW.branch_id
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._hc_sync_branch_id() FROM PUBLIC, anon;

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'patients',
    'patient_visits',
    'clinical_consultations',
    'prescriptions',
    'lab_orders',
    'lab_specimens',
    'medication_batches',
    'dispensation_records',
    'hospital_wards',
    'hospital_beds',
    'patient_admissions',
    'bed_allocations',
    'inpatient_care_logs',
    'radiology_orders',
    'clinical_procedure_orders',
    'healthcare_appointments',
    'insurance_claims',
    'doctor_fee_earnings'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_hc_sync_branch_id ON public.%I', v_table);
    EXECUTE format(
      'CREATE TRIGGER trg_hc_sync_branch_id BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public._hc_sync_branch_id()',
      v_table
    );
  END LOOP;
END
$$;

-- ── 3. Healthcare branch-isolation RLS predicate ──────────────────────────────
-- Org-wide principals (platform admin, owner, admin, medical_director, or any
-- active clinical member with business_users.branch_id IS NULL) access all
-- sites of the business. Site-assigned staff (business_users.branch_id IS NOT
-- NULL) are strictly isolated to rows matching their assigned branch_id.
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
    RETURN true;
  END IF;

  RETURN p_branch_id IS NOT NULL AND p_branch_id = v_branch_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.can_access_healthcare_branch(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_healthcare_branch(uuid, uuid) TO authenticated, service_role;

-- ── 4. Enforce branch isolation on operational healthcare RLS policies ────────
DROP POLICY IF EXISTS "clinical_consultations_select" ON public.clinical_consultations;
DROP POLICY IF EXISTS "clinical_consultations_write" ON public.clinical_consultations;
CREATE POLICY "clinical_consultations_select" ON public.clinical_consultations
  FOR SELECT TO authenticated
  USING (
    public.can_read_clinical_notes(business_id)
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "clinical_consultations_write" ON public.clinical_consultations
  FOR ALL TO authenticated
  USING (
    public.can_write_clinical_notes(business_id)
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_write_clinical_notes(business_id)
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "patient_visits_select" ON public.patient_visits;
DROP POLICY IF EXISTS "patient_visits_write" ON public.patient_visits;
CREATE POLICY "patient_visits_select" ON public.patient_visits
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'patients_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "patient_visits_write" ON public.patient_visits
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'patients_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'patients_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "prescriptions_select" ON public.prescriptions;
DROP POLICY IF EXISTS "prescriptions_write" ON public.prescriptions;
CREATE POLICY "prescriptions_select" ON public.prescriptions
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "prescriptions_write" ON public.prescriptions
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "prescription_items_select" ON public.prescription_items;
DROP POLICY IF EXISTS "prescription_items_write" ON public.prescription_items;
CREATE POLICY "prescription_items_select" ON public.prescription_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
       WHERE p.id = prescription_items.prescription_id
         AND public.can_access_healthcare_station(p.business_id, 'pharmacy_read')
         AND public.can_access_healthcare_branch(p.business_id, p.branch_id)
    )
  );
CREATE POLICY "prescription_items_write" ON public.prescription_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
       WHERE p.id = prescription_items.prescription_id
         AND public.can_access_healthcare_station(p.business_id, 'pharmacy_write')
         AND public.can_access_healthcare_branch(p.business_id, p.branch_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
       WHERE p.id = prescription_items.prescription_id
         AND public.can_access_healthcare_station(p.business_id, 'pharmacy_write')
         AND public.can_access_healthcare_branch(p.business_id, p.branch_id)
    )
  );

DROP POLICY IF EXISTS "lab_orders_select" ON public.lab_orders;
DROP POLICY IF EXISTS "lab_orders_write" ON public.lab_orders;
CREATE POLICY "lab_orders_select" ON public.lab_orders
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'lab_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "lab_orders_write" ON public.lab_orders
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'lab_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'lab_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "lab_order_items_select" ON public.lab_order_items;
DROP POLICY IF EXISTS "lab_order_items_write" ON public.lab_order_items;
CREATE POLICY "lab_order_items_select" ON public.lab_order_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.lab_orders lo
       WHERE lo.id = lab_order_items.lab_order_id
         AND public.can_access_healthcare_station(lo.business_id, 'lab_read')
         AND public.can_access_healthcare_branch(lo.business_id, lo.branch_id)
    )
  );
CREATE POLICY "lab_order_items_write" ON public.lab_order_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.lab_orders lo
       WHERE lo.id = lab_order_items.lab_order_id
         AND public.can_access_healthcare_station(lo.business_id, 'lab_write')
         AND public.can_access_healthcare_branch(lo.business_id, lo.branch_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.lab_orders lo
       WHERE lo.id = lab_order_items.lab_order_id
         AND public.can_access_healthcare_station(lo.business_id, 'lab_write')
         AND public.can_access_healthcare_branch(lo.business_id, lo.branch_id)
    )
  );

DROP POLICY IF EXISTS "lab_specimens_select" ON public.lab_specimens;
DROP POLICY IF EXISTS "lab_specimens_write" ON public.lab_specimens;
CREATE POLICY "lab_specimens_select" ON public.lab_specimens
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'lab_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "lab_specimens_write" ON public.lab_specimens
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'lab_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'lab_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "medication_batches_select" ON public.medication_batches;
DROP POLICY IF EXISTS "medication_batches_write" ON public.medication_batches;
CREATE POLICY "medication_batches_select" ON public.medication_batches
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "medication_batches_write" ON public.medication_batches
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "dispensation_records_select" ON public.dispensation_records;
DROP POLICY IF EXISTS "dispensation_records_write" ON public.dispensation_records;
CREATE POLICY "dispensation_records_select" ON public.dispensation_records
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "dispensation_records_write" ON public.dispensation_records
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'pharmacy_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "hospital_wards_select" ON public.hospital_wards;
DROP POLICY IF EXISTS "hospital_wards_modify" ON public.hospital_wards;
CREATE POLICY "hospital_wards_select" ON public.hospital_wards
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "hospital_wards_modify" ON public.hospital_wards
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "hospital_beds_select" ON public.hospital_beds;
DROP POLICY IF EXISTS "hospital_beds_modify" ON public.hospital_beds;
CREATE POLICY "hospital_beds_select" ON public.hospital_beds
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "hospital_beds_modify" ON public.hospital_beds
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "patient_admissions_select" ON public.patient_admissions;
DROP POLICY IF EXISTS "patient_admissions_modify" ON public.patient_admissions;
CREATE POLICY "patient_admissions_select" ON public.patient_admissions
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "patient_admissions_modify" ON public.patient_admissions
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "bed_allocations_select" ON public.bed_allocations;
DROP POLICY IF EXISTS "bed_allocations_modify" ON public.bed_allocations;
CREATE POLICY "bed_allocations_select" ON public.bed_allocations
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "bed_allocations_modify" ON public.bed_allocations
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "inpatient_care_logs_select" ON public.inpatient_care_logs;
DROP POLICY IF EXISTS "inpatient_care_logs_modify" ON public.inpatient_care_logs;
CREATE POLICY "inpatient_care_logs_select" ON public.inpatient_care_logs
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "inpatient_care_logs_modify" ON public.inpatient_care_logs
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'inpatient_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "radiology_orders_select" ON public.radiology_orders;
DROP POLICY IF EXISTS "radiology_orders_write" ON public.radiology_orders;
CREATE POLICY "radiology_orders_select" ON public.radiology_orders
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'radiology_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "radiology_orders_write" ON public.radiology_orders
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'radiology_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'radiology_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "radiology_order_items_select" ON public.radiology_order_items;
DROP POLICY IF EXISTS "radiology_order_items_write" ON public.radiology_order_items;
CREATE POLICY "radiology_order_items_select" ON public.radiology_order_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.radiology_orders ro
       WHERE ro.id = radiology_order_items.radiology_order_id
         AND public.can_access_healthcare_station(ro.business_id, 'radiology_read')
         AND public.can_access_healthcare_branch(ro.business_id, ro.branch_id)
    )
  );
CREATE POLICY "radiology_order_items_write" ON public.radiology_order_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.radiology_orders ro
       WHERE ro.id = radiology_order_items.radiology_order_id
         AND public.can_access_healthcare_station(ro.business_id, 'radiology_write')
         AND public.can_access_healthcare_branch(ro.business_id, ro.branch_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.radiology_orders ro
       WHERE ro.id = radiology_order_items.radiology_order_id
         AND public.can_access_healthcare_station(ro.business_id, 'radiology_write')
         AND public.can_access_healthcare_branch(ro.business_id, ro.branch_id)
    )
  );

DROP POLICY IF EXISTS "clinical_procedure_orders_select" ON public.clinical_procedure_orders;
DROP POLICY IF EXISTS "clinical_procedure_orders_write" ON public.clinical_procedure_orders;
CREATE POLICY "clinical_procedure_orders_select" ON public.clinical_procedure_orders
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'procedure_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "clinical_procedure_orders_write" ON public.clinical_procedure_orders
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'procedure_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'procedure_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "healthcare_appointments_select" ON public.healthcare_appointments;
DROP POLICY IF EXISTS "healthcare_appointments_write" ON public.healthcare_appointments;
CREATE POLICY "healthcare_appointments_select" ON public.healthcare_appointments
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'patients_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "healthcare_appointments_write" ON public.healthcare_appointments
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'patients_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'patients_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "insurance_claims_select" ON public.insurance_claims;
DROP POLICY IF EXISTS "insurance_claims_modify" ON public.insurance_claims;
CREATE POLICY "insurance_claims_select" ON public.insurance_claims
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'billing_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "insurance_claims_modify" ON public.insurance_claims
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'billing_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'billing_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

DROP POLICY IF EXISTS "insurance_claim_items_select" ON public.insurance_claim_items;
DROP POLICY IF EXISTS "insurance_claim_items_modify" ON public.insurance_claim_items;
CREATE POLICY "insurance_claim_items_select" ON public.insurance_claim_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.insurance_claims ic
       WHERE ic.id = insurance_claim_items.claim_id
         AND public.can_access_healthcare_station(ic.business_id, 'billing_read')
         AND public.can_access_healthcare_branch(ic.business_id, ic.branch_id)
    )
  );
CREATE POLICY "insurance_claim_items_modify" ON public.insurance_claim_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.insurance_claims ic
       WHERE ic.id = insurance_claim_items.claim_id
         AND public.can_access_healthcare_station(ic.business_id, 'billing_write')
         AND public.can_access_healthcare_branch(ic.business_id, ic.branch_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.insurance_claims ic
       WHERE ic.id = insurance_claim_items.claim_id
         AND public.can_access_healthcare_station(ic.business_id, 'billing_write')
         AND public.can_access_healthcare_branch(ic.business_id, ic.branch_id)
    )
  );

DROP POLICY IF EXISTS "doctor_fee_earnings_select" ON public.doctor_fee_earnings;
DROP POLICY IF EXISTS "doctor_fee_earnings_modify" ON public.doctor_fee_earnings;
CREATE POLICY "doctor_fee_earnings_select" ON public.doctor_fee_earnings
  FOR SELECT TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'commissions_read')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );
CREATE POLICY "doctor_fee_earnings_modify" ON public.doctor_fee_earnings
  FOR ALL TO authenticated
  USING (
    public.can_access_healthcare_station(business_id, 'commissions_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  )
  WITH CHECK (
    public.can_access_healthcare_station(business_id, 'commissions_write')
    AND public.can_access_healthcare_branch(business_id, branch_id)
  );

-- ── 5. Branch-aware receive_medication_batch RPC (drop old 11-arg overload) ───
DROP FUNCTION IF EXISTS public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text
);

CREATE OR REPLACE FUNCTION public.receive_medication_batch(
  p_business_id       uuid,
  p_medication_name   text,
  p_batch_number      text,
  p_quantity_received numeric,
  p_expiry_date       date,
  p_product_id        uuid DEFAULT NULL,
  p_unit_cost         numeric DEFAULT 0,
  p_received_date     date DEFAULT CURRENT_DATE,
  p_supplier_name     text DEFAULT NULL,
  p_storage_location  text DEFAULT NULL,
  p_notes             text DEFAULT NULL,
  p_branch_id         uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor                uuid := auth.uid();
  v_medication_name      text := NULLIF(btrim(COALESCE(p_medication_name, '')), '');
  v_batch_number         text := NULLIF(btrim(COALESCE(p_batch_number, '')), '');
  v_quantity             numeric(14, 2) := round(COALESCE(p_quantity_received, 0), 2);
  v_unit_cost            numeric(14, 3) := round(COALESCE(p_unit_cost, 0), 3);
  v_received_date        date := COALESCE(p_received_date, CURRENT_DATE);
  v_product_id           uuid := p_product_id;
  v_location_id          uuid;
  v_inventory_account_id uuid;
  v_grni_account_id      uuid;
  v_department_id        uuid;
  v_currency             text := 'MWK';
  v_total_cost           numeric(14, 2);
  v_journal_entry_id     uuid;
  v_batch                public.medication_batches%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to receive medication.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL THEN
    RAISE EXCEPTION 'A business is required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'pharmacy_write') THEN
    RAISE EXCEPTION 'You do not have permission to receive pharmacy stock for this business.'
      USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, p_branch_id) THEN
    RAISE EXCEPTION 'You do not have permission to receive pharmacy stock for this branch.'
      USING ERRCODE = '42501';
  END IF;
  IF p_branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.branches br
     WHERE br.id = p_branch_id
       AND br.business_id = p_business_id
       AND br.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Branch % does not belong to this business.', p_branch_id USING ERRCODE = '22023';
  END IF;
  IF v_medication_name IS NULL THEN
    RAISE EXCEPTION 'A medication name is required.' USING ERRCODE = '22023';
  END IF;
  IF v_batch_number IS NULL THEN
    RAISE EXCEPTION 'A batch number is required.' USING ERRCODE = '22023';
  END IF;
  IF p_expiry_date IS NULL THEN
    RAISE EXCEPTION 'An expiry date is required.' USING ERRCODE = '22023';
  END IF;
  IF p_expiry_date <= CURRENT_DATE THEN
    RAISE EXCEPTION 'This batch has already expired and cannot be received.'
      USING ERRCODE = '22023';
  END IF;
  IF v_quantity <= 0 THEN
    RAISE EXCEPTION 'Received quantity must be greater than zero.' USING ERRCODE = '22023';
  END IF;
  IF v_unit_cost < 0 THEN
    RAISE EXCEPTION 'Unit cost cannot be negative.' USING ERRCODE = '22023';
  END IF;

  IF v_product_id IS NOT NULL THEN
    SELECT p.id
      INTO v_product_id
      FROM public.products AS p
     WHERE p.id = v_product_id
       AND p.business_id = p_business_id
       AND p.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked medication product was not found in this business.'
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    SELECT p.id
      INTO v_product_id
      FROM public.products AS p
     WHERE p.business_id = p_business_id
       AND lower(btrim(p.name)) = lower(v_medication_name)
       AND p.deleted_at IS NULL
     ORDER BY p.is_active DESC, p.created_at ASC
     LIMIT 1;
  END IF;

  INSERT INTO public.medication_batches (
    business_id,
    branch_id,
    product_id,
    medication_name,
    batch_number,
    quantity_received,
    quantity_on_hand,
    unit_cost,
    expiry_date,
    received_date,
    supplier_name,
    storage_location,
    notes,
    created_by
  ) VALUES (
    p_business_id,
    p_branch_id,
    v_product_id,
    v_medication_name,
    v_batch_number,
    v_quantity,
    v_quantity,
    round(v_unit_cost, 2),
    p_expiry_date,
    v_received_date,
    NULLIF(btrim(COALESCE(p_supplier_name, '')), ''),
    NULLIF(btrim(COALESCE(p_storage_location, '')), ''),
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    v_actor
  )
  RETURNING * INTO v_batch;

  IF v_product_id IS NOT NULL THEN
    IF p_branch_id IS NOT NULL THEN
      SELECT il.id
        INTO v_location_id
        FROM public.inventory_locations AS il
       WHERE il.business_id = p_business_id
         AND il.branch_id = p_branch_id
         AND il.is_active = true
       ORDER BY il.is_default DESC, il.created_at ASC
       LIMIT 1;
    END IF;

    IF v_location_id IS NULL THEN
      SELECT il.id
        INTO v_location_id
        FROM public.inventory_locations AS il
       WHERE il.business_id = p_business_id
         AND il.is_active = true
       ORDER BY il.is_default DESC, il.created_at ASC
       LIMIT 1;
    END IF;

    IF v_location_id IS NOT NULL THEN
      INSERT INTO public.stock_movements (
        business_id,
        product_id,
        location_id,
        movement_type,
        movement_date,
        quantity,
        unit_cost,
        reference,
        notes,
        source_type,
        source_id,
        created_by
      ) VALUES (
        p_business_id,
        v_product_id,
        v_location_id,
        'purchase',
        v_received_date,
        v_quantity,
        round(v_unit_cost, 2),
        'BATCH-' || v_batch_number,
        'Medication batch received: ' || v_medication_name,
        'medication_batch',
        v_batch.id,
        v_actor
      );
    END IF;
  END IF;

  v_total_cost := round(v_quantity * v_unit_cost, 2);
  IF v_total_cost > 0 THEN
    IF v_product_id IS NOT NULL THEN
      SELECT p.inventory_account_id, p.department_id
        INTO v_inventory_account_id, v_department_id
        FROM public.products AS p
       WHERE p.id = v_product_id
         AND p.business_id = p_business_id;
    END IF;

    IF v_inventory_account_id IS NULL THEN
      SELECT a.id INTO v_inventory_account_id
        FROM public.accounts AS a
       WHERE a.business_id = p_business_id
         AND a.code = '1141'
         AND a.is_active = true
         AND a.is_group = false
         AND a.deleted_at IS NULL
       LIMIT 1;
    END IF;

    SELECT a.id INTO v_grni_account_id
      FROM public.accounts AS a
     WHERE a.business_id = p_business_id
       AND a.code = '2114'
       AND a.is_active = true
       AND a.is_group = false
       AND a.deleted_at IS NULL
     LIMIT 1;

    IF v_inventory_account_id IS NOT NULL AND v_grni_account_id IS NOT NULL THEN
      SELECT COALESCE(NULLIF(b.base_currency, ''), 'MWK')
        INTO v_currency
        FROM public.businesses AS b
       WHERE b.id = p_business_id;

      v_journal_entry_id := public._ledgr_post_entry_keyed(
        p_business_id,
        'med_batch:' || v_batch.id::text || ':receipt',
        v_received_date,
        'Pharmacy stock receipt: ' || v_medication_name || ' (' || v_batch_number || ')',
        'medication_batch',
        v_batch.id::text,
        COALESCE(v_currency, 'MWK'),
        1,
        p_branch_id,
        v_department_id,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', v_inventory_account_id,
            'description', 'Pharmacy inventory received (' || v_batch_number || ')',
            'is_debit', true,
            'amount', v_total_cost,
            'amount_base', v_total_cost,
            'branch_id', p_branch_id,
            'department_id', v_department_id
          ),
          jsonb_build_object(
            'account_id', v_grni_account_id,
            'description', 'GRNI — ' || v_medication_name || ' (' || v_batch_number || ')',
            'is_debit', false,
            'amount', v_total_cost,
            'amount_base', v_total_cost,
            'branch_id', p_branch_id,
            'department_id', v_department_id
          )
        )
      );

      UPDATE public.medication_batches
         SET journal_entry_id = v_journal_entry_id,
             updated_at = now()
       WHERE id = v_batch.id
         AND business_id = p_business_id
       RETURNING * INTO v_batch;
    END IF;
  END IF;

  RETURN to_jsonb(v_batch);
END;
$function$;

REVOKE ALL ON FUNCTION public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_medication_batch(
  uuid, text, text, numeric, date, uuid, numeric, date, text, text, text, uuid
) TO authenticated;

-- ── 6. Branch-aware dispense_prescription_item RPC ────────────────────────────
CREATE OR REPLACE FUNCTION public.dispense_prescription_item(
  p_business_id          uuid,
  p_prescription_item_id uuid,
  p_batch_id             uuid,
  p_quantity             numeric,
  p_notes                text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor                uuid := auth.uid();
  v_quantity             numeric(14, 2) := round(COALESCE(p_quantity, 0), 2);
  v_item                 record;
  v_batch                record;
  v_remaining            numeric(14, 2);
  v_open_items           integer;
  v_item_dispensed       boolean;
  v_item_remaining       numeric(14, 2);
  v_prescription_state   text;
  v_visit_id             uuid;
  v_visit_stage          text;
  v_effective_branch_id  uuid;
  v_dispensation_id      uuid;
  v_product_id           uuid;
  v_unit_cost            numeric(14, 2) := 0;
  v_cogs_amount          numeric(14, 2) := 0;
  v_location_id          uuid;
  v_subledger_qty        numeric(14, 2) := 0;
  v_inventory_account_id uuid;
  v_cogs_account_id      uuid;
  v_department_id        uuid;
  v_currency             text := 'MWK';
  v_journal_entry_id     uuid;
  v_movement_date        date := now()::date;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to dispense medication.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_prescription_item_id IS NULL OR p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Business, prescription item and batch are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'pharmacy_write') THEN
    RAISE EXCEPTION 'You do not have access to dispense for this business.' USING ERRCODE = '42501';
  END IF;
  IF v_quantity <= 0 THEN
    RAISE EXCEPTION 'Dispensing quantity must be greater than zero.' USING ERRCODE = '22023';
  END IF;

  SELECT item.id,
         item.prescription_id,
         item.product_id,
         item.medication_name,
         item.quantity,
         item.quantity_dispensed,
         item.unit_price,
         item.is_dispensed,
         prescription.status AS prescription_status,
         prescription.visit_id,
         prescription.branch_id AS prescription_branch_id
    INTO v_item
    FROM public.prescription_items AS item
    JOIN public.prescriptions AS prescription ON prescription.id = item.prescription_id
   WHERE item.id = p_prescription_item_id
     AND prescription.business_id = p_business_id
   FOR UPDATE OF item, prescription;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Prescription item not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_item.prescription_branch_id) THEN
    RAISE EXCEPTION 'You do not have access to dispense for this branch.' USING ERRCODE = '42501';
  END IF;
  IF v_item.is_dispensed THEN
    RAISE EXCEPTION 'This prescription item has already been dispensed.' USING ERRCODE = '23505';
  END IF;
  IF v_item.prescription_status NOT IN ('pending', 'partially_dispensed') THEN
    RAISE EXCEPTION 'This prescription is no longer open for dispensing.' USING ERRCODE = '22023';
  END IF;
  IF v_quantity > round(v_item.quantity - COALESCE(v_item.quantity_dispensed, 0), 2) THEN
    RAISE EXCEPTION 'Quantity % exceeds the % still owed on this line.',
      v_quantity, round(v_item.quantity - COALESCE(v_item.quantity_dispensed, 0), 2)
      USING ERRCODE = '22023';
  END IF;

  v_visit_id := v_item.visit_id;
  SELECT visit.stage INTO v_visit_stage
    FROM public.patient_visits AS visit
   WHERE visit.id = v_visit_id
     AND visit.business_id = p_business_id;

  SELECT batch.id,
         batch.branch_id,
         batch.product_id,
         batch.medication_name,
         batch.quantity_on_hand,
         batch.unit_cost,
         batch.expiry_date
    INTO v_batch
    FROM public.medication_batches AS batch
   WHERE batch.id = p_batch_id
     AND batch.business_id = p_business_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Medication batch not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_batch.branch_id) THEN
    RAISE EXCEPTION 'You do not have access to batches in this branch.' USING ERRCODE = '42501';
  END IF;
  IF v_item.prescription_branch_id IS NOT NULL
     AND v_batch.branch_id IS NOT NULL
     AND v_item.prescription_branch_id <> v_batch.branch_id THEN
    RAISE EXCEPTION 'Batch belongs to a different clinic branch than the prescription.' USING ERRCODE = '22023';
  END IF;
  v_effective_branch_id := COALESCE(v_batch.branch_id, v_item.prescription_branch_id);

  IF v_batch.expiry_date <= CURRENT_DATE THEN
    RAISE EXCEPTION 'Batch % expired on %.', v_batch.medication_name, v_batch.expiry_date
      USING ERRCODE = '22023';
  END IF;
  IF lower(btrim(v_batch.medication_name)) <> lower(btrim(v_item.medication_name)) THEN
    RAISE EXCEPTION 'Batch % does not match the prescribed medication %.',
      v_batch.medication_name, v_item.medication_name
      USING ERRCODE = '22023';
  END IF;
  IF v_batch.quantity_on_hand < v_quantity THEN
    RAISE EXCEPTION 'Insufficient stock: % on hand, % requested.',
      v_batch.quantity_on_hand, v_quantity
      USING ERRCODE = '22023';
  END IF;

  -- FEFO check scoped to the same branch (or NULL branch in single-site clinics).
  IF EXISTS (
    SELECT 1
      FROM public.medication_batches AS earlier
     WHERE earlier.business_id = p_business_id
       AND earlier.branch_id IS NOT DISTINCT FROM v_batch.branch_id
       AND lower(btrim(earlier.medication_name)) = lower(btrim(v_item.medication_name))
       AND earlier.id <> v_batch.id
       AND earlier.quantity_on_hand > 0
       AND earlier.expiry_date > CURRENT_DATE
       AND earlier.expiry_date < v_batch.expiry_date
  ) THEN
    RAISE EXCEPTION 'Use the earliest-expiring batch of % first.', v_item.medication_name
      USING ERRCODE = '22023';
  END IF;

  v_remaining := round(v_batch.quantity_on_hand - v_quantity, 2);
  v_product_id := COALESCE(v_batch.product_id, v_item.product_id);
  IF v_product_id IS NULL THEN
    SELECT p.id
      INTO v_product_id
      FROM public.products AS p
     WHERE p.business_id = p_business_id
       AND p.deleted_at IS NULL
       AND lower(btrim(p.name)) = lower(btrim(v_item.medication_name))
     ORDER BY p.is_active DESC, p.created_at ASC
     LIMIT 1;
  END IF;

  v_unit_cost := round(COALESCE(v_batch.unit_cost, 0), 2);
  IF v_unit_cost = 0 AND v_product_id IS NOT NULL THEN
    SELECT round(COALESCE(p.purchase_price, p.cost_price, 0), 2)
      INTO v_unit_cost
      FROM public.products AS p
     WHERE p.id = v_product_id
       AND p.business_id = p_business_id;
    v_unit_cost := COALESCE(v_unit_cost, 0);
  END IF;
  v_cogs_amount := round(v_quantity * v_unit_cost, 2);

  UPDATE public.medication_batches
     SET quantity_on_hand = v_remaining,
         product_id = COALESCE(product_id, v_product_id),
         updated_at = now()
   WHERE id = v_batch.id;

  INSERT INTO public.dispensation_records (
    business_id, branch_id, prescription_item_id, batch_id, quantity_dispensed,
    unit_price, dispensed_by, notes
  ) VALUES (
    p_business_id, v_effective_branch_id, v_item.id, v_batch.id, v_quantity,
    COALESCE(v_item.unit_price, 0), v_actor, NULLIF(btrim(COALESCE(p_notes, '')), '')
  )
  RETURNING id INTO v_dispensation_id;

  IF v_product_id IS NOT NULL THEN
    IF v_effective_branch_id IS NOT NULL THEN
      SELECT il.id
        INTO v_location_id
        FROM public.inventory_locations AS il
       WHERE il.business_id = p_business_id
         AND il.branch_id = v_effective_branch_id
         AND il.is_active = true
       ORDER BY il.is_default DESC, il.created_at ASC
       LIMIT 1;
    END IF;

    IF v_location_id IS NULL THEN
      SELECT il.id
        INTO v_location_id
        FROM public.inventory_locations AS il
       WHERE il.business_id = p_business_id
         AND il.is_active = true
       ORDER BY il.is_default DESC, il.created_at ASC
       LIMIT 1;
    END IF;

    IF v_location_id IS NOT NULL THEN
      SELECT COALESCE(ib.quantity_on_hand, 0)
        INTO v_subledger_qty
        FROM public.inventory_balances AS ib
       WHERE ib.business_id = p_business_id
         AND ib.product_id = v_product_id
         AND ib.location_id = v_location_id
       FOR UPDATE;

      IF COALESCE(v_subledger_qty, 0) >= v_quantity THEN
        INSERT INTO public.stock_movements (
          business_id,
          product_id,
          location_id,
          movement_type,
          movement_date,
          quantity,
          unit_cost,
          reference,
          notes,
          source_type,
          source_id,
          created_by
        ) VALUES (
          p_business_id,
          v_product_id,
          v_location_id,
          'sale',
          v_movement_date,
          -v_quantity,
          v_unit_cost,
          'RX-' || left(v_dispensation_id::text, 8),
          'Pharmacy dispense: ' || v_item.medication_name,
          'dispensation',
          v_dispensation_id,
          v_actor
        );
      END IF;
    END IF;
  END IF;

  IF v_cogs_amount > 0 THEN
    IF v_product_id IS NOT NULL THEN
      SELECT p.inventory_account_id, p.cogs_account_id, p.department_id
        INTO v_inventory_account_id, v_cogs_account_id, v_department_id
        FROM public.products AS p
       WHERE p.id = v_product_id
         AND p.business_id = p_business_id;
    END IF;

    IF v_inventory_account_id IS NULL THEN
      SELECT a.id INTO v_inventory_account_id
        FROM public.accounts AS a
       WHERE a.business_id = p_business_id
         AND a.code = '1141'
         AND a.is_active = true
         AND a.is_group = false
         AND a.deleted_at IS NULL
       LIMIT 1;
    END IF;

    IF v_cogs_account_id IS NULL THEN
      SELECT a.id INTO v_cogs_account_id
        FROM public.accounts AS a
       WHERE a.business_id = p_business_id
         AND a.code = '5100'
         AND a.is_active = true
         AND a.is_group = false
         AND a.deleted_at IS NULL
       LIMIT 1;
    END IF;

    IF v_inventory_account_id IS NOT NULL AND v_cogs_account_id IS NOT NULL THEN
      SELECT COALESCE(NULLIF(b.base_currency, ''), 'MWK')
        INTO v_currency
        FROM public.businesses AS b
       WHERE b.id = p_business_id;

      v_journal_entry_id := public._ledgr_post_entry_keyed(
        p_business_id,
        'dispense:' || v_dispensation_id::text || ':cogs',
        v_movement_date,
        CASE
          WHEN NULLIF(btrim(COALESCE(p_notes, '')), '') IS NOT NULL
            THEN 'Cost of drugs dispensed — ' || btrim(p_notes)
          ELSE 'Cost of drugs dispensed (' || left(v_dispensation_id::text, 8) || ')'
        END,
        'dispensation',
        v_dispensation_id::text,
        COALESCE(v_currency, 'MWK'),
        1,
        v_effective_branch_id,
        v_department_id,
        jsonb_build_array(
          jsonb_build_object(
            'account_id', v_cogs_account_id,
            'description', 'Cost of Drugs Dispensed',
            'is_debit', true,
            'amount', v_cogs_amount,
            'amount_base', v_cogs_amount,
            'branch_id', v_effective_branch_id,
            'department_id', v_department_id
          ),
          jsonb_build_object(
            'account_id', v_inventory_account_id,
            'description', 'Pharmacy Inventory relieved on dispense',
            'is_debit', false,
            'amount', v_cogs_amount,
            'amount_base', v_cogs_amount,
            'branch_id', v_effective_branch_id,
            'department_id', v_department_id
          )
        )
      );

      UPDATE public.dispensation_records
         SET journal_entry_id = v_journal_entry_id
       WHERE id = v_dispensation_id
         AND business_id = p_business_id;
    END IF;
  END IF;

  UPDATE public.prescription_items
     SET quantity_dispensed = round(quantity_dispensed + v_quantity, 2),
         is_dispensed = (quantity_dispensed + v_quantity >= quantity),
         product_id = COALESCE(product_id, v_product_id),
         dispensed_at = CASE
           WHEN quantity_dispensed + v_quantity >= quantity THEN now()
           ELSE dispensed_at
         END
   WHERE id = v_item.id
   RETURNING is_dispensed, round(quantity - quantity_dispensed, 2)
     INTO v_item_dispensed, v_item_remaining;

  SELECT COUNT(*)::integer
    INTO v_open_items
    FROM public.prescription_items
   WHERE prescription_id = v_item.prescription_id
     AND is_dispensed = false;

  IF v_open_items = 0 THEN
    UPDATE public.prescriptions
       SET status = 'dispensed',
           dispensed_at = now(),
           dispensed_by = v_actor
     WHERE id = v_item.prescription_id
     RETURNING status INTO v_prescription_state;

    IF v_visit_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
        FROM public.prescriptions AS other
        JOIN public.prescription_items AS other_item
          ON other_item.prescription_id = other.id
       WHERE other.visit_id = v_visit_id
         AND other.business_id = p_business_id
         AND other.id <> v_item.prescription_id
         AND other.status IN ('pending', 'partially_dispensed')
         AND other_item.is_dispensed = false
    ) THEN
      UPDATE public.patient_visits
         SET stage = 'in_billing'
       WHERE id = v_visit_id
         AND business_id = p_business_id
         AND stage NOT IN ('in_billing', 'admitted', 'completed', 'cancelled')
       RETURNING stage INTO v_visit_stage;
    END IF;
  ELSE
    UPDATE public.prescriptions
       SET status = 'partially_dispensed'
     WHERE id = v_item.prescription_id
     RETURNING status INTO v_prescription_state;
  END IF;

  RETURN jsonb_build_object(
    'dispensationId', v_dispensation_id,
    'prescriptionItemId', v_item.id,
    'batchId', v_batch.id,
    'productId', v_product_id,
    'unitCost', v_unit_cost,
    'cogsAmount', v_cogs_amount,
    'journalEntryId', v_journal_entry_id,
    'quantityDispensed', v_quantity,
    'batchQuantityRemaining', v_remaining,
    'prescriptionStatus', v_prescription_state,
    'itemFullyDispensed', v_item_dispensed,
    'quantityRemainingOnItem', GREATEST(v_item_remaining, 0),
    'visitStage', COALESCE(v_visit_stage, 'at_pharmacy'),
    'branchId', v_effective_branch_id
  );
END;
$function$;

-- ── 7. Branch-aware Inpatient ADT RPCs ────────────────────────────────────────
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
  v_visit_branch_id  uuid;
  v_effective_branch uuid;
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

  IF p_visit_id IS NOT NULL THEN
    SELECT pv.branch_id INTO v_visit_branch_id
      FROM public.patient_visits pv
     WHERE pv.id = p_visit_id AND pv.business_id = p_business_id;
  END IF;

  SELECT hb.id, hb.daily_rate, hb.status, hb.current_admission_id,
         COALESCE(hb.branch_id, hw.branch_id) AS branch_id
    INTO v_bed
    FROM public.hospital_beds hb
    LEFT JOIN public.hospital_wards hw ON hw.id = hb.ward_id
   WHERE hb.business_id = p_business_id
     AND hb.id = p_bed_id
   FOR UPDATE OF hb;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bed not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_visit_branch_id IS NOT NULL AND v_bed.branch_id IS NOT NULL
     AND v_visit_branch_id <> v_bed.branch_id THEN
    RAISE EXCEPTION 'Selected bed belongs to a different clinic branch than the visit.' USING ERRCODE = '22023';
  END IF;
  v_effective_branch := COALESCE(v_bed.branch_id, v_visit_branch_id);

  IF NOT public.can_access_healthcare_branch(p_business_id, v_effective_branch) THEN
    RAISE EXCEPTION 'Not authorised to admit patients for this branch.' USING ERRCODE = '42501';
  END IF;
  IF v_bed.status <> 'available' OR v_bed.current_admission_id IS NOT NULL THEN
    RAISE EXCEPTION 'The selected bed is not available.' USING ERRCODE = '23505';
  END IF;

  v_admission_number := public.next_admission_number(p_business_id);

  INSERT INTO public.patient_admissions (
    business_id,
    branch_id,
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
    v_effective_branch,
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
    branch_id,
    admission_id,
    bed_id,
    assigned_at,
    daily_rate_applied,
    billing_mode
  ) VALUES (
    p_business_id,
    v_effective_branch,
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
    'branch_id', v_effective_branch,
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

  SELECT pa.id, pa.status, pa.branch_id
    INTO v_admission
    FROM public.patient_admissions pa
   WHERE pa.business_id = p_business_id
     AND pa.id = p_admission_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admission not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_admission.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to transfer patients in this branch.' USING ERRCODE = '42501';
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

  SELECT hb.id, hb.daily_rate, hb.status, hb.current_admission_id,
         COALESCE(hb.branch_id, hw.branch_id) AS branch_id
    INTO v_new_bed
    FROM public.hospital_beds hb
    LEFT JOIN public.hospital_wards hw ON hw.id = hb.ward_id
   WHERE hb.business_id = p_business_id
     AND hb.id = p_new_bed_id
   FOR UPDATE OF hb;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bed not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_new_bed.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to transfer to a bed in this branch.' USING ERRCODE = '42501';
  END IF;
  IF v_admission.branch_id IS NOT NULL AND v_new_bed.branch_id IS NOT NULL
     AND v_admission.branch_id <> v_new_bed.branch_id THEN
    RAISE EXCEPTION 'Target bed belongs to a different clinic branch.' USING ERRCODE = '22023';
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
    branch_id,
    admission_id,
    bed_id,
    assigned_at,
    daily_rate_applied,
    billing_mode,
    transfer_reason
  ) VALUES (
    p_business_id,
    COALESCE(v_new_bed.branch_id, v_admission.branch_id),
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

  SELECT pa.id, pa.status, pa.branch_id
    INTO v_admission
    FROM public.patient_admissions pa
   WHERE pa.business_id = p_business_id
     AND pa.id = p_admission_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admission not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_admission.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to discharge patients in this branch.' USING ERRCODE = '42501';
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

COMMIT;
