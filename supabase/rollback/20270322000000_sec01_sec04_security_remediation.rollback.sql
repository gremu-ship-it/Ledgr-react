-- ROLLBACK for 20270322000000_sec01_sec04_security_remediation.sql
-- Run only if the migration is being intentionally reverted after incident
-- review. This restores the previous broad delete policy and RPC grant.
-- WARNING: this re-enables clinical DELETE for authenticated roles and
-- re-exposes the legacy one-argument anomaly RPC. Prefer a forward fix.

BEGIN;

-- Remove newly-added audit triggers.
DROP TRIGGER IF EXISTS trg_audit_inpatient_care_logs ON public.inpatient_care_logs;
DROP TRIGGER IF EXISTS trg_audit_clinical_procedure_orders ON public.clinical_procedure_orders;
DROP TRIGGER IF EXISTS trg_audit_insurance_claim_items ON public.insurance_claim_items;
DROP TRIGGER IF EXISTS trg_audit_prescription_items ON public.prescription_items;
DROP TRIGGER IF EXISTS trg_audit_radiology_order_items ON public.radiology_order_items;
DROP TRIGGER IF EXISTS trg_audit_lab_specimens ON public.lab_specimens;

-- Remove the prescription_items tenant-key helper after its audit trigger.
DROP TRIGGER IF EXISTS trg_00_prescription_items_business_id ON public.prescription_items;
DROP FUNCTION IF EXISTS public.set_prescription_item_business_id();
ALTER TABLE public.prescription_items
  DROP CONSTRAINT IF EXISTS prescription_items_business_id_fkey;
DROP INDEX IF EXISTS public.idx_prescription_items_business_id;
ALTER TABLE public.prescription_items
  DROP COLUMN IF EXISTS business_id;

-- Restore prior FOR ALL policies from the pre-migration definitions.
-- These are exact policy predicates observed in the live schema at review time.
DROP POLICY IF EXISTS patients_insert_only ON public.patients;
DROP POLICY IF EXISTS patients_update_only ON public.patients;
CREATE POLICY patients_write ON public.patients FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'patients_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'patients_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS patient_visits_insert_only ON public.patient_visits;
DROP POLICY IF EXISTS patient_visits_update_only ON public.patient_visits;
CREATE POLICY patient_visits_write ON public.patient_visits FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'patients_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'patients_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS prescriptions_insert_only ON public.prescriptions;
DROP POLICY IF EXISTS prescriptions_update_only ON public.prescriptions;
CREATE POLICY prescriptions_write ON public.prescriptions FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'prescription_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'prescription_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS prescription_items_insert_only ON public.prescription_items;
DROP POLICY IF EXISTS prescription_items_update_only ON public.prescription_items;
CREATE POLICY prescription_items_write ON public.prescription_items FOR ALL TO authenticated
 USING (EXISTS (SELECT 1 FROM public.prescriptions p WHERE p.id=prescription_items.prescription_id AND public.can_access_healthcare_station(p.business_id,'prescription_write') AND public.can_access_healthcare_branch(p.business_id,p.branch_id)))
 WITH CHECK (EXISTS (SELECT 1 FROM public.prescriptions p WHERE p.id=prescription_items.prescription_id AND public.can_access_healthcare_station(p.business_id,'prescription_write') AND public.can_access_healthcare_branch(p.business_id,p.branch_id)));

DROP POLICY IF EXISTS lab_orders_insert_only ON public.lab_orders;
DROP POLICY IF EXISTS lab_orders_update_only ON public.lab_orders;
CREATE POLICY lab_orders_write ON public.lab_orders FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'lab_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'lab_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS lab_order_items_insert_only ON public.lab_order_items;
DROP POLICY IF EXISTS lab_order_items_update_only ON public.lab_order_items;
CREATE POLICY lab_order_items_write ON public.lab_order_items FOR ALL TO authenticated
 USING (EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.id=lab_order_items.lab_order_id AND public.can_access_healthcare_station(lo.business_id,'lab_write') AND public.can_access_healthcare_branch(lo.business_id,lo.branch_id)))
 WITH CHECK (EXISTS (SELECT 1 FROM public.lab_orders lo WHERE lo.id=lab_order_items.lab_order_id AND public.can_access_healthcare_station(lo.business_id,'lab_write') AND public.can_access_healthcare_branch(lo.business_id,lo.branch_id)));

DROP POLICY IF EXISTS lab_specimens_insert_only ON public.lab_specimens;
DROP POLICY IF EXISTS lab_specimens_update_only ON public.lab_specimens;
CREATE POLICY lab_specimens_write ON public.lab_specimens FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'lab_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'lab_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS radiology_orders_insert_only ON public.radiology_orders;
DROP POLICY IF EXISTS radiology_orders_update_only ON public.radiology_orders;
CREATE POLICY radiology_orders_write ON public.radiology_orders FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'radiology_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'radiology_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS radiology_order_items_insert_only ON public.radiology_order_items;
DROP POLICY IF EXISTS radiology_order_items_update_only ON public.radiology_order_items;
CREATE POLICY radiology_order_items_write ON public.radiology_order_items FOR ALL TO authenticated
 USING (EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.id=radiology_order_items.radiology_order_id AND public.can_access_healthcare_station(ro.business_id,'radiology_write') AND public.can_access_healthcare_branch(ro.business_id,ro.branch_id)))
 WITH CHECK (EXISTS (SELECT 1 FROM public.radiology_orders ro WHERE ro.id=radiology_order_items.radiology_order_id AND public.can_access_healthcare_station(ro.business_id,'radiology_write') AND public.can_access_healthcare_branch(ro.business_id,ro.branch_id)));

DROP POLICY IF EXISTS patient_admissions_insert_only ON public.patient_admissions;
DROP POLICY IF EXISTS patient_admissions_update_only ON public.patient_admissions;
CREATE POLICY patient_admissions_modify ON public.patient_admissions FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'inpatient_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'inpatient_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS inpatient_care_logs_insert_only ON public.inpatient_care_logs;
DROP POLICY IF EXISTS inpatient_care_logs_update_only ON public.inpatient_care_logs;
CREATE POLICY inpatient_care_logs_modify ON public.inpatient_care_logs FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'inpatient_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'inpatient_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS clinical_procedure_orders_insert_only ON public.clinical_procedure_orders;
DROP POLICY IF EXISTS clinical_procedure_orders_update_only ON public.clinical_procedure_orders;
CREATE POLICY clinical_procedure_orders_write ON public.clinical_procedure_orders FOR ALL TO authenticated
 USING (public.can_access_healthcare_station(business_id,'procedure_write') AND public.can_access_healthcare_branch(business_id,branch_id))
 WITH CHECK (public.can_access_healthcare_station(business_id,'procedure_write') AND public.can_access_healthcare_branch(business_id,branch_id));

DROP POLICY IF EXISTS insurance_claim_items_insert_only ON public.insurance_claim_items;
DROP POLICY IF EXISTS insurance_claim_items_update_only ON public.insurance_claim_items;
CREATE POLICY insurance_claim_items_modify ON public.insurance_claim_items FOR ALL TO authenticated
 USING (EXISTS (SELECT 1 FROM public.insurance_claims ic WHERE ic.id=insurance_claim_items.claim_id AND public.can_access_healthcare_station(ic.business_id,'billing_write') AND public.can_access_healthcare_branch(ic.business_id,ic.branch_id)))
 WITH CHECK (EXISTS (SELECT 1 FROM public.insurance_claims ic WHERE ic.id=insurance_claim_items.claim_id AND public.can_access_healthcare_station(ic.business_id,'billing_write') AND public.can_access_healthcare_branch(ic.business_id,ic.branch_id)));

-- Re-enable the exact legacy overload only if rollback is deliberate.
DO $$
BEGIN
  IF to_regprocedure('public.run_ai_anomaly_scan(uuid)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.run_ai_anomaly_scan(uuid) TO authenticated';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
