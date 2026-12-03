-- 20270113000000_healthcare_clinical_rbac_and_invitations.sql
--
-- Extends Clinical RBAC end-to-end across invitations, acceptance, and all
-- healthcare operational RLS policies so team members invited or assigned as
-- Doctor/Clinician, Nurse, Pharmacist, Lab Tech, Radiologist, Reception,
-- Billing Clerk, or Medical Director receive exact least-privilege database access.

BEGIN;

-- ── 1. Persist clinical_role on business_invitations ──────────────────────────
ALTER TABLE public.business_invitations
  ADD COLUMN IF NOT EXISTS clinical_role TEXT;

ALTER TABLE public.business_invitations
  DROP CONSTRAINT IF EXISTS business_invitations_clinical_role_check;
ALTER TABLE public.business_invitations
  ADD CONSTRAINT business_invitations_clinical_role_check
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

-- Keep R01 invitation write guard aligned with clinical_role mutations.
CREATE OR REPLACE FUNCTION public.r01_guard_invitation_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  actor_role public.user_role;
  target_business uuid;
BEGIN
  IF current_user = 'service_role'
     OR current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = tg_relid)) THEN
    IF tg_op = 'DELETE' THEN RETURN old; END IF;
    IF tg_op = 'INSERT' OR row(new.business_id, new.role, new.clinical_role, new.invited_by)
                           IS DISTINCT FROM row(old.business_id, old.role, old.clinical_role, old.invited_by) THEN
      new.role_assignment_authorized := EXISTS (
        SELECT 1 FROM public.business_users bu
        WHERE bu.business_id = new.business_id
          AND bu.user_id = new.invited_by
          AND bu.is_active
          AND bu.role IN ('owner', 'admin')
          AND (new.role NOT IN ('owner', 'admin') OR bu.role = 'owner')
      );
    ELSE
      new.role_assignment_authorized := old.role_assignment_authorized AND new.role_assignment_authorized;
    END IF;
    RETURN new;
  END IF;

  IF current_user <> 'authenticated' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Invitation mutation is not authorized.' USING errcode = '42501';
  END IF;

  IF tg_op = 'INSERT' THEN target_business := new.business_id;
  ELSE target_business := old.business_id; END IF;

  actor_role := public.current_user_role(target_business);
  IF actor_role IS NULL OR actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Invitations require an active owner or admin.' USING errcode = '42501';
  END IF;

  IF tg_op <> 'INSERT' THEN
    IF old.role IN ('owner', 'admin') AND actor_role <> 'owner' THEN
      RAISE EXCEPTION 'Only an owner can change an elevated invitation.' USING errcode = '42501';
    END IF;
    IF tg_op = 'DELETE' THEN RETURN old; END IF;
    IF row(new.id, new.business_id) IS DISTINCT FROM row(old.id, old.business_id) THEN
      RAISE EXCEPTION 'Invitation identity cannot be relocated.' USING errcode = '42501';
    END IF;
  END IF;

  IF new.role IN ('owner', 'admin') AND actor_role <> 'owner' THEN
    RAISE EXCEPTION 'Only an owner can assign owner or admin.' USING errcode = '42501';
  END IF;

  IF tg_op = 'INSERT' THEN
    IF new.invited_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Invitation issuer must be the authorizing actor.' USING errcode = '42501';
    END IF;
  ELSIF (new.role IS DISTINCT FROM old.role
         OR new.clinical_role IS DISTINCT FROM old.clinical_role
         OR new.invited_by IS DISTINCT FROM old.invited_by)
        AND new.invited_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'A changed role must identify its authorizing actor.' USING errcode = '42501';
  END IF;

  IF tg_op = 'INSERT' THEN
    new.role_assignment_authorized := true;
  ELSIF new.role IS DISTINCT FROM old.role
        OR new.clinical_role IS DISTINCT FROM old.clinical_role
        OR new.invited_by IS DISTINCT FROM old.invited_by THEN
    new.role_assignment_authorized := true;
  ELSIF new.role_assignment_authorized IS DISTINCT FROM old.role_assignment_authorized THEN
    RAISE EXCEPTION 'Invitation eligibility is managed by the authorization boundary.' USING errcode = '42501';
  END IF;

  RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION public.r01_guard_invitation_write() FROM PUBLIC, anon, authenticated;

-- Propagate clinical_role when an invitation is accepted under R01 locks.
CREATE OR REPLACE FUNCTION public.accept_invitation_membership(
  p_invitation_id uuid,
  p_recipient_id uuid,
  p_expected_invitation jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  inv public.business_invitations;
  expected_inv public.business_invitations;
  issuer_role public.user_role;
  target_role public.user_role;
  target_active boolean;
  business_name text;
  changed integer;
BEGIN
  IF p_recipient_id IS NULL OR p_expected_invitation IS NULL
     OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_recipient_id) THEN
    RAISE EXCEPTION 'Invitation authorization cannot be established.' USING errcode = '42501';
  END IF;

  SELECT * INTO inv FROM public.business_invitations WHERE id = p_invitation_id FOR UPDATE;
  IF NOT FOUND OR inv.expires_at < now() THEN
    RAISE EXCEPTION 'Invitation not found or expired.' USING errcode = 'P0002';
  END IF;
  IF inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation already accepted.' USING errcode = '55000';
  END IF;

  SELECT name INTO business_name FROM public.businesses
    WHERE id = inv.business_id AND is_active AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This business is no longer active.' USING errcode = 'P0002';
  END IF;

  expected_inv := jsonb_populate_record(null::public.business_invitations, p_expected_invitation);
  IF row(inv.id, inv.business_id, inv.role, inv.clinical_role, inv.invited_by, inv.email, inv.phone, inv.expires_at, inv.token)
     IS DISTINCT FROM
     row(expected_inv.id, expected_inv.business_id, expected_inv.role, expected_inv.clinical_role, expected_inv.invited_by,
         expected_inv.email, expected_inv.phone, expected_inv.expires_at, expected_inv.token) THEN
    RAISE EXCEPTION 'Invitation changed; authorization must be checked again.' USING errcode = '42501';
  END IF;

  IF NOT inv.role_assignment_authorized OR inv.invited_by IS NULL THEN
    RAISE EXCEPTION 'Invitation authorization cannot be established. Request an authorized reissue.' USING errcode = '42501';
  END IF;

  SELECT bu.role INTO issuer_role
    FROM public.business_users bu JOIN auth.users au ON au.id = bu.user_id
   WHERE bu.business_id = inv.business_id AND bu.user_id = inv.invited_by AND bu.is_active
     AND (to_jsonb(au)->>'deleted_at') IS NULL
     AND coalesce((to_jsonb(au)->>'banned_until')::timestamptz, '-infinity'::timestamptz) <= now()
   FOR SHARE OF bu, au;

  IF issuer_role IS NULL OR issuer_role NOT IN ('owner', 'admin')
     OR (inv.role IN ('owner', 'admin') AND issuer_role <> 'owner') THEN
    RAISE EXCEPTION 'Issuer is no longer authorized to assign this role.' USING errcode = '42501';
  END IF;

  SELECT role, is_active INTO target_role, target_active FROM public.business_users
   WHERE business_id = inv.business_id AND user_id = p_recipient_id FOR UPDATE;
  IF NOT coalesce(target_active, false) AND target_role = 'owner' AND issuer_role <> 'owner' THEN
    RAISE EXCEPTION 'Only an owner can change an owner membership.' USING errcode = '42501';
  END IF;

  INSERT INTO public.user_profiles(id, full_name)
  SELECT u.id, coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''),
    nullif(btrim(u.raw_user_meta_data->>'name'), ''), nullif(split_part(u.email, '@', 1), ''), 'Team member')
  FROM auth.users u WHERE u.id = p_recipient_id
  ON CONFLICT (id) DO NOTHING;

  IF target_active THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_member', true,
      'business_id', inv.business_id,
      'role', target_role,
      'clinical_role', inv.clinical_role,
      'business_name', business_name
    );
  END IF;

  INSERT INTO public.business_users(
    business_id, user_id, role, clinical_role, is_active, accepted_at, invited_by, invited_at, created_at, updated_at
  )
  VALUES(
    inv.business_id, p_recipient_id, inv.role, inv.clinical_role, true, now(), inv.invited_by, inv.invited_at, now(), now()
  )
  ON CONFLICT (business_id, user_id) DO UPDATE SET
    role = excluded.role,
    clinical_role = excluded.clinical_role,
    is_active = true,
    accepted_at = coalesce(business_users.accepted_at, now()),
    invited_by = excluded.invited_by,
    invited_at = excluded.invited_at,
    updated_at = now()
  WHERE NOT business_users.is_active AND (business_users.role <> 'owner' OR issuer_role = 'owner');

  GET diagnostics changed = row_count;
  IF changed <> 1 THEN
    RAISE EXCEPTION 'Membership changed; authorization must be checked again.' USING errcode = '42501';
  END IF;

  UPDATE public.business_invitations SET accepted_at = now(), accepted_by = p_recipient_id WHERE id = inv.id;

  RETURN jsonb_build_object(
    'success', true,
    'business_id', inv.business_id,
    'role', inv.role,
    'clinical_role', inv.clinical_role,
    'business_name', business_name
  );
END;
$$;
REVOKE ALL ON FUNCTION public.accept_invitation_membership(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_invitation_membership(uuid, uuid, jsonb) TO service_role;

-- ── 2. Complete station coverage in can_access_healthcare_station ─────────────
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
    WHEN 'procedure_read' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse', 'billing_clerk');
    WHEN 'procedure_write' THEN
      RETURN v_clinical_role IN ('clinician', 'nurse');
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
    WHEN 'billing_read' THEN
      RETURN v_clinical_role IN ('billing_clerk', 'reception', 'clinician', 'pharmacist');
    WHEN 'billing_write' THEN
      RETURN v_clinical_role IN ('billing_clerk');
    WHEN 'commissions_read' THEN
      RETURN v_clinical_role IN ('billing_clerk', 'clinician');
    WHEN 'commissions_write' THEN
      RETURN v_clinical_role IN ('billing_clerk');
    ELSE
      RETURN v_clinical_role IN ('clinician', 'nurse');
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_healthcare_station(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_healthcare_station(uuid, text) TO authenticated, service_role;

-- ── 3. Align remaining healthcare operational tables with clinical RLS ────────
DROP POLICY IF EXISTS "clinical_procedure_orders_select" ON public.clinical_procedure_orders;
DROP POLICY IF EXISTS "clinical_procedure_orders_write" ON public.clinical_procedure_orders;
CREATE POLICY "clinical_procedure_orders_select" ON public.clinical_procedure_orders
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'procedure_read'));
CREATE POLICY "clinical_procedure_orders_write" ON public.clinical_procedure_orders
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'procedure_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'procedure_write'));

DROP POLICY IF EXISTS "medication_batches_select" ON public.medication_batches;
DROP POLICY IF EXISTS "medication_batches_write" ON public.medication_batches;
CREATE POLICY "medication_batches_select" ON public.medication_batches
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'pharmacy_read'));
CREATE POLICY "medication_batches_write" ON public.medication_batches
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'pharmacy_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'pharmacy_write'));

DROP POLICY IF EXISTS "dispensation_records_select" ON public.dispensation_records;
DROP POLICY IF EXISTS "dispensation_records_write" ON public.dispensation_records;
CREATE POLICY "dispensation_records_select" ON public.dispensation_records
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'pharmacy_read'));
CREATE POLICY "dispensation_records_write" ON public.dispensation_records
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'pharmacy_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'pharmacy_write'));

DROP POLICY IF EXISTS "lab_specimens_select" ON public.lab_specimens;
DROP POLICY IF EXISTS "lab_specimens_write" ON public.lab_specimens;
CREATE POLICY "lab_specimens_select" ON public.lab_specimens
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'lab_read'));
CREATE POLICY "lab_specimens_write" ON public.lab_specimens
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'lab_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'lab_write'));

DROP POLICY IF EXISTS "hospital_wards_select" ON public.hospital_wards;
DROP POLICY IF EXISTS "hospital_wards_modify" ON public.hospital_wards;
CREATE POLICY "hospital_wards_select" ON public.hospital_wards
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_read'));
CREATE POLICY "hospital_wards_modify" ON public.hospital_wards
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'inpatient_write'));

DROP POLICY IF EXISTS "hospital_beds_select" ON public.hospital_beds;
DROP POLICY IF EXISTS "hospital_beds_modify" ON public.hospital_beds;
CREATE POLICY "hospital_beds_select" ON public.hospital_beds
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_read'));
CREATE POLICY "hospital_beds_modify" ON public.hospital_beds
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'inpatient_write'));

DROP POLICY IF EXISTS "patient_admissions_select" ON public.patient_admissions;
DROP POLICY IF EXISTS "patient_admissions_modify" ON public.patient_admissions;
CREATE POLICY "patient_admissions_select" ON public.patient_admissions
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_read'));
CREATE POLICY "patient_admissions_modify" ON public.patient_admissions
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'inpatient_write'));

DROP POLICY IF EXISTS "bed_allocations_select" ON public.bed_allocations;
DROP POLICY IF EXISTS "bed_allocations_modify" ON public.bed_allocations;
CREATE POLICY "bed_allocations_select" ON public.bed_allocations
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_read'));
CREATE POLICY "bed_allocations_modify" ON public.bed_allocations
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'inpatient_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'inpatient_write'));

DROP POLICY IF EXISTS "insurance_providers_select" ON public.insurance_providers;
DROP POLICY IF EXISTS "insurance_providers_modify" ON public.insurance_providers;
CREATE POLICY "insurance_providers_select" ON public.insurance_providers
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'billing_read'));
CREATE POLICY "insurance_providers_modify" ON public.insurance_providers
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'billing_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'billing_write'));

DROP POLICY IF EXISTS "insurance_claims_select" ON public.insurance_claims;
DROP POLICY IF EXISTS "insurance_claims_modify" ON public.insurance_claims;
CREATE POLICY "insurance_claims_select" ON public.insurance_claims
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'billing_read'));
CREATE POLICY "insurance_claims_modify" ON public.insurance_claims
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'billing_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'billing_write'));

DROP POLICY IF EXISTS "insurance_claim_items_select" ON public.insurance_claim_items;
DROP POLICY IF EXISTS "insurance_claim_items_modify" ON public.insurance_claim_items;
CREATE POLICY "insurance_claim_items_select" ON public.insurance_claim_items
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'billing_read'));
CREATE POLICY "insurance_claim_items_modify" ON public.insurance_claim_items
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'billing_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'billing_write'));

DROP POLICY IF EXISTS "doctor_fee_contracts_select" ON public.doctor_fee_contracts;
DROP POLICY IF EXISTS "doctor_fee_contracts_modify" ON public.doctor_fee_contracts;
CREATE POLICY "doctor_fee_contracts_select" ON public.doctor_fee_contracts
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'commissions_read'));
CREATE POLICY "doctor_fee_contracts_modify" ON public.doctor_fee_contracts
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'commissions_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'commissions_write'));

DROP POLICY IF EXISTS "doctor_fee_earnings_select" ON public.doctor_fee_earnings;
DROP POLICY IF EXISTS "doctor_fee_earnings_modify" ON public.doctor_fee_earnings;
CREATE POLICY "doctor_fee_earnings_select" ON public.doctor_fee_earnings
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'commissions_read'));
CREATE POLICY "doctor_fee_earnings_modify" ON public.doctor_fee_earnings
  FOR ALL TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'commissions_write'))
  WITH CHECK (public.can_access_healthcare_station(business_id, 'commissions_write'));

COMMIT;
