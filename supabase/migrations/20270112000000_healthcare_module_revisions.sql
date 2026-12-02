-- ============================================================================
-- 20270112000000_healthcare_module_revisions.sql
-- Healthcare revisions across billing/co-pay, doctor commission categories,
-- pharmacy stock & COGS bridge, inpatient MAR/vitals logs, appointment
-- scheduling, and clinical role-based access control (clinical_role).
-- ============================================================================

-- ── 1. Insurance split-billing patient co-pay invoice links ─────────────────
ALTER TABLE public.patient_visits
  ADD COLUMN IF NOT EXISTS copay_invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL;

ALTER TABLE public.insurance_claims
  ADD COLUMN IF NOT EXISTS copay_invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_patient_visits_copay_invoice
  ON public.patient_visits (copay_invoice_id)
  WHERE copay_invoice_id IS NOT NULL;

-- ── 2. Doctor fee earnings breakdown (radiology, procedures, accommodation) ─
ALTER TABLE public.doctor_fee_earnings
  ADD COLUMN IF NOT EXISTS radiology_amount NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (radiology_amount >= 0);

ALTER TABLE public.doctor_fee_earnings
  ADD COLUMN IF NOT EXISTS procedure_amount NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (procedure_amount >= 0);

ALTER TABLE public.doctor_fee_earnings
  ADD COLUMN IF NOT EXISTS accommodation_amount NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (accommodation_amount >= 0);

-- ── 3. Pharmacy stock & GL bridge ───────────────────────────────────────────
ALTER TABLE public.dispensation_records
  ADD COLUMN IF NOT EXISTS journal_entry_id UUID REFERENCES public.journal_entries(id) ON DELETE SET NULL;

ALTER TABLE public.medication_batches
  ADD COLUMN IF NOT EXISTS journal_entry_id UUID REFERENCES public.journal_entries(id) ON DELETE SET NULL;

-- Update dispense_prescription_item to also sync inventory_balances/stock_movements
-- when the medication is linked to an inventory-tracked product and a default
-- location with available subledger stock exists, and return productId + unitCost
-- + cogsAmount so the pharmacy service can post Dr COGS / Cr Pharmacy Inventory.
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
  v_actor              uuid := auth.uid();
  v_quantity           numeric(14, 2) := round(COALESCE(p_quantity, 0), 2);
  v_item               record;
  v_batch              record;
  v_remaining          numeric(14, 2);
  v_open_items         integer;
  v_item_dispensed     boolean;
  v_item_remaining     numeric(14, 2);
  v_prescription_state text;
  v_visit_id           uuid;
  v_visit_stage        text;
  v_dispensation_id    uuid;
  v_product_id         uuid;
  v_unit_cost          numeric(14, 2) := 0;
  v_cogs_amount        numeric(14, 2) := 0;
  v_location_id        uuid;
  v_subledger_qty      numeric(14, 2) := 0;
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
         prescription.visit_id
    INTO v_item
    FROM public.prescription_items AS item
    JOIN public.prescriptions AS prescription ON prescription.id = item.prescription_id
   WHERE item.id = p_prescription_item_id
     AND prescription.business_id = p_business_id
   FOR UPDATE OF item, prescription;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Prescription item not found.' USING ERRCODE = 'P0002';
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

  IF EXISTS (
    SELECT 1
      FROM public.medication_batches AS earlier
     WHERE earlier.business_id = p_business_id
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
    business_id, prescription_item_id, batch_id, quantity_dispensed,
    unit_price, dispensed_by, notes
  ) VALUES (
    p_business_id, v_item.id, v_batch.id, v_quantity,
    COALESCE(v_item.unit_price, 0), v_actor, NULLIF(btrim(COALESCE(p_notes, '')), '')
  )
  RETURNING id INTO v_dispensation_id;

  -- Sync inventory subledger when a product and default warehouse location carry stock.
  IF v_product_id IS NOT NULL THEN
    SELECT il.id
      INTO v_location_id
      FROM public.inventory_locations AS il
     WHERE il.business_id = p_business_id
       AND il.is_active = true
     ORDER BY il.is_default DESC, il.created_at ASC
     LIMIT 1;

    IF v_location_id IS NOT NULL THEN
      SELECT COALESCE(ib.quantity_on_hand, 0)
        INTO v_subledger_qty
        FROM public.inventory_balances AS ib
       WHERE ib.business_id = p_business_id
         AND ib.product_id = v_product_id
         AND ib.location_id = v_location_id;

      IF COALESCE(v_subledger_qty, 0) >= v_quantity THEN
        INSERT INTO public.stock_movements (
          business_id,
          product_id,
          location_id,
          movement_type,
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
    'quantityDispensed', v_quantity,
    'batchQuantityRemaining', v_remaining,
    'prescriptionStatus', v_prescription_state,
    'itemFullyDispensed', v_item_dispensed,
    'quantityRemainingOnItem', GREATEST(v_item_remaining, 0),
    'visitStage', COALESCE(v_visit_stage, 'at_pharmacy')
  );
END;
$function$;

-- ── 4. Inpatient MAR & scheduled vital-signs logs ───────────────────────────
ALTER TABLE public.inpatient_care_logs
  DROP CONSTRAINT IF EXISTS inpatient_care_logs_log_type_check;
ALTER TABLE public.inpatient_care_logs
  ADD CONSTRAINT inpatient_care_logs_log_type_check
  CHECK (log_type IN (
    'doctor_round',
    'nurse_note',
    'dietary',
    'physiotherapy',
    'incident',
    'medication_admin',
    'vital_signs'
  ));

ALTER TABLE public.inpatient_care_logs
  ADD COLUMN IF NOT EXISTS medication_name TEXT,
  ADD COLUMN IF NOT EXISTS dose_given TEXT,
  ADD COLUMN IF NOT EXISTS route TEXT,
  ADD COLUMN IF NOT EXISTS administered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS vitals_snapshot JSONB;

-- ── 5. Appointment Scheduling & Doctor Calendar ─────────────────────────────
CREATE TABLE IF NOT EXISTS public.healthcare_appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  doctor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL,
  appointment_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME,
  visit_type TEXT NOT NULL DEFAULT 'in_person'
    CHECK (visit_type IN (
      'outpatient', 'emergency', 'follow_up', 'routine_checkup',
      'in_person', 'telemedicine', 'home_visit'
    )),
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'confirmed', 'checked_in', 'completed', 'no_show', 'cancelled')),
  reason TEXT,
  notes TEXT,
  reminder_channel TEXT NOT NULL DEFAULT 'none'
    CHECK (reminder_channel IN ('none', 'sms', 'whatsapp')),
  reminder_sent_at TIMESTAMPTZ,
  visit_id UUID REFERENCES public.patient_visits(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_healthcare_appointments_schedule
  ON public.healthcare_appointments (business_id, appointment_date, start_time);
CREATE INDEX IF NOT EXISTS idx_healthcare_appointments_doctor
  ON public.healthcare_appointments (business_id, doctor_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_healthcare_appointments_patient
  ON public.healthcare_appointments (business_id, patient_id, appointment_date DESC);

DROP TRIGGER IF EXISTS trg_healthcare_appointments_updated_at ON public.healthcare_appointments;
CREATE TRIGGER trg_healthcare_appointments_updated_at
  BEFORE UPDATE ON public.healthcare_appointments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ── 6. Clinical RBAC & Privacy Hardening (clinical_role on business_users) ──
ALTER TABLE public.business_users
  ADD COLUMN IF NOT EXISTS clinical_role TEXT;

ALTER TABLE public.business_users
  DROP CONSTRAINT IF EXISTS business_users_clinical_role_check;
ALTER TABLE public.business_users
  ADD CONSTRAINT business_users_clinical_role_check
  CHECK (
    clinical_role IS NULL OR clinical_role IN (
      'reception',
      'nurse',
      'clinician',
      'lab_tech',
      'radiologist',
      'pharmacist',
      'billing_clerk',
      'medical_director'
    )
  );

CREATE OR REPLACE FUNCTION public.get_clinical_role(p_business_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
BEGIN
  IF v_user_id IS NULL OR p_business_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT bu.clinical_role
    INTO v_role
    FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_user_id
     AND bu.is_active IS TRUE
   LIMIT 1;

  RETURN v_role;
END;
$$;

CREATE OR REPLACE FUNCTION public.can_read_clinical_notes(p_business_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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

  -- Explicit clinical roles enforce strict privacy: reception & billing clerks
  -- cannot inspect clinical SOAP notes or diagnoses.
  IF v_clinical_role IS NOT NULL THEN
    RETURN v_clinical_role IN (
      'clinician', 'nurse', 'medical_director', 'pharmacist', 'lab_tech', 'radiologist'
    );
  END IF;

  -- Legacy / non-clinical-role fallback: executive & oversight roles retain
  -- read access; cashiers, sales clerks, and warehouse/stock roles are blocked.
  RETURN v_role IN ('owner', 'admin', 'accountant', 'auditor', 'manager', 'board_member');
END;
$$;

CREATE OR REPLACE FUNCTION public.can_write_clinical_notes(p_business_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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

  IF v_clinical_role IS NOT NULL THEN
    RETURN v_clinical_role IN ('clinician', 'medical_director');
  END IF;

  RETURN v_role IN ('owner', 'admin', 'accountant');
END;
$$;

CREATE OR REPLACE FUNCTION public.can_access_healthcare_station(
  p_business_id uuid,
  p_station text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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

  -- When clinical_role is unset, preserve the existing financial-role matrix
  -- (while blocking non-healthcare cashiers/stock clerks on clinical write ops).
  IF v_clinical_role IS NULL THEN
    IF p_station LIKE '%_write' THEN
      RETURN public.can_write_financial_data(p_business_id);
    END IF;
    RETURN public.can_read_financial_data(p_business_id);
  END IF;

  IF v_clinical_role = 'medical_director' OR v_role IN ('owner', 'admin') THEN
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
    WHEN 'lab_read' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse', 'lab_tech', 'billing_clerk');
    WHEN 'lab_write' THEN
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
    ELSE
      RETURN v_clinical_role IN ('clinician', 'nurse');
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION public.get_clinical_role(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_read_clinical_notes(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_write_clinical_notes(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_access_healthcare_station(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_clinical_role(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_read_clinical_notes(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_write_clinical_notes(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_access_healthcare_station(uuid, text) TO authenticated, service_role;

-- Apply granular clinical RLS on sensitive tables
DROP POLICY IF EXISTS "clinical_consultations_select" ON public.clinical_consultations;
DROP POLICY IF EXISTS "clinical_consultations_write" ON public.clinical_consultations;
CREATE POLICY "clinical_consultations_select" ON public.clinical_consultations
  FOR SELECT TO authenticated
  USING (public.can_read_clinical_notes(business_id));
CREATE POLICY "clinical_consultations_write" ON public.clinical_consultations
  FOR ALL TO authenticated
  USING (public.can_write_clinical_notes(business_id))
  WITH CHECK (public.can_write_clinical_notes(business_id));

DROP POLICY IF EXISTS "patients_select" ON public.patients;
DROP POLICY IF EXISTS "patients_write" ON public.patients;
CREATE POLICY "patients_select" ON public.patients
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_read'));
CREATE POLICY "patients_write" ON public.patients
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'patients_write'));

DROP POLICY IF EXISTS "patient_visits_select" ON public.patient_visits;
DROP POLICY IF EXISTS "patient_visits_write" ON public.patient_visits;
CREATE POLICY "patient_visits_select" ON public.patient_visits
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_read'));
CREATE POLICY "patient_visits_write" ON public.patient_visits
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'patients_write'));

DROP POLICY IF EXISTS "prescriptions_select" ON public.prescriptions;
DROP POLICY IF EXISTS "prescriptions_write" ON public.prescriptions;
CREATE POLICY "prescriptions_select" ON public.prescriptions
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'pharmacy_read'));
CREATE POLICY "prescriptions_write" ON public.prescriptions
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'pharmacy_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'pharmacy_write'));

DROP POLICY IF EXISTS "prescription_items_select" ON public.prescription_items;
DROP POLICY IF EXISTS "prescription_items_write" ON public.prescription_items;
CREATE POLICY "prescription_items_select" ON public.prescription_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
       WHERE p.id = prescription_items.prescription_id
         AND public.can_access_healthcare_station(p.business_id, 'pharmacy_read')
    )
  );
CREATE POLICY "prescription_items_write" ON public.prescription_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
       WHERE p.id = prescription_items.prescription_id
         AND public.can_access_healthcare_station(p.business_id, 'pharmacy_write')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
       WHERE p.id = prescription_items.prescription_id
         AND public.can_access_healthcare_station(p.business_id, 'pharmacy_write')
    )
  );

DROP POLICY IF EXISTS "lab_orders_select" ON public.lab_orders;
DROP POLICY IF EXISTS "lab_orders_write" ON public.lab_orders;
CREATE POLICY "lab_orders_select" ON public.lab_orders
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'lab_read'));
CREATE POLICY "lab_orders_write" ON public.lab_orders
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'lab_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'lab_write'));

DROP POLICY IF EXISTS "lab_order_items_select" ON public.lab_order_items;
DROP POLICY IF EXISTS "lab_order_items_write" ON public.lab_order_items;
CREATE POLICY "lab_order_items_select" ON public.lab_order_items
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.lab_orders lo
       WHERE lo.id = lab_order_items.lab_order_id
         AND public.can_access_healthcare_station(lo.business_id, 'lab_read')
    )
  );
CREATE POLICY "lab_order_items_write" ON public.lab_order_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.lab_orders lo
       WHERE lo.id = lab_order_items.lab_order_id
         AND public.can_access_healthcare_station(lo.business_id, 'lab_write')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.lab_orders lo
       WHERE lo.id = lab_order_items.lab_order_id
         AND public.can_access_healthcare_station(lo.business_id, 'lab_write')
    )
  );

DROP POLICY IF EXISTS "radiology_orders_select" ON public.radiology_orders;
DROP POLICY IF EXISTS "radiology_orders_write" ON public.radiology_orders;
CREATE POLICY "radiology_orders_select" ON public.radiology_orders
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'radiology_read'));
CREATE POLICY "radiology_orders_write" ON public.radiology_orders
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'radiology_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'radiology_write'));

DROP POLICY IF EXISTS "radiology_order_items_select" ON public.radiology_order_items;
DROP POLICY IF EXISTS "radiology_order_items_write" ON public.radiology_order_items;
CREATE POLICY "radiology_order_items_select" ON public.radiology_order_items
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'radiology_read'));
CREATE POLICY "radiology_order_items_write" ON public.radiology_order_items
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'radiology_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'radiology_write'));

DROP POLICY IF EXISTS "inpatient_care_logs_select" ON public.inpatient_care_logs;
DROP POLICY IF EXISTS "inpatient_care_logs_modify" ON public.inpatient_care_logs;
CREATE POLICY "inpatient_care_logs_select" ON public.inpatient_care_logs
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_read'));
CREATE POLICY "inpatient_care_logs_modify" ON public.inpatient_care_logs
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'inpatient_write'));

ALTER TABLE public.healthcare_appointments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "healthcare_appointments_select" ON public.healthcare_appointments;
DROP POLICY IF EXISTS "healthcare_appointments_write" ON public.healthcare_appointments;
CREATE POLICY "healthcare_appointments_select" ON public.healthcare_appointments
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_read'));
CREATE POLICY "healthcare_appointments_write" ON public.healthcare_appointments
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'patients_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'patients_write'));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.healthcare_appointments TO authenticated;
