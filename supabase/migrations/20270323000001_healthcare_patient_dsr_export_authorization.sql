-- Healthcare Patient Data Subject Rights (DSR) export authorization.
-- A DSR export is a separate, explicit per-user capability. It does not alter
-- clinical roles, station permissions, or ordinary patient/branch RLS.

BEGIN;

DO $preconditions$
DECLARE
  v_missing text[] := ARRAY[]::text[];
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'public.businesses', 'public.business_users', 'public.patients',
    'public.patient_visits', 'public.clinical_consultations',
    'public.clinical_consultation_addenda', 'public.prescriptions',
    'public.prescription_items', 'public.lab_orders', 'public.lab_order_items',
    'public.radiology_orders', 'public.radiology_order_items',
    'public.clinical_procedure_orders', 'public.patient_admissions',
    'public.insurance_claims', 'public.insurance_claim_items',
    'public.healthcare_appointments', 'public.audit_log',
    'public.lab_specimens', 'public.inpatient_care_logs',
    'public.bed_allocations', 'public.dispensation_records'
  ] LOOP
    IF to_regclass(v_name) IS NULL THEN v_missing := array_append(v_missing, v_name); END IF;
  END LOOP;

  FOREACH v_name IN ARRAY ARRAY[
    'public.is_business_member(uuid)',
    'public.can_admin_business_data(uuid)',
    'public.can_access_healthcare_branch(uuid,uuid)',
    'public._ledgr_audit_append(uuid,uuid,text,text,text,uuid,text,jsonb,jsonb,text,inet,timestamptz)',
    'public._audit_request_ip()',
    'public._redact_audit_pii(jsonb)'
  ] LOOP
    IF to_regprocedure(v_name) IS NULL THEN v_missing := array_append(v_missing, v_name); END IF;
  END LOOP;

  FOREACH v_name IN ARRAY ARRAY[
    'patients', 'patient_visits', 'clinical_consultations',
    'clinical_consultation_addenda', 'prescriptions', 'lab_orders',
    'radiology_orders', 'clinical_procedure_orders', 'patient_admissions',
    'insurance_claims', 'healthcare_appointments'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
       WHERE a.attrelid = to_regclass(format('public.%I', v_name))
         AND a.attname = 'branch_id' AND NOT a.attisdropped
    ) THEN
      v_missing := array_append(v_missing, format('public.%s.branch_id', v_name));
    END IF;
    IF v_name <> 'patients' AND NOT EXISTS (
      SELECT 1 FROM pg_attribute a
       WHERE a.attrelid = to_regclass(format('public.%I', v_name))
         AND a.attname = 'patient_id' AND NOT a.attisdropped
    ) THEN
      v_missing := array_append(v_missing, format('public.%s.patient_id', v_name));
    END IF;
  END LOOP;

  -- Parent and child identifiers used by export joins must exist.
  FOREACH v_name IN ARRAY ARRAY[
    'prescriptions.id',
    'lab_orders.id',
    'patient_admissions.id',
    'prescription_items.id'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
       WHERE a.attrelid = to_regclass(format('public.%I', split_part(v_name, '.', 1)))
         AND a.attname = split_part(v_name, '.', 2)
         AND NOT a.attisdropped
    ) THEN
      v_missing := array_append(v_missing, format('public.%s', v_name));
    END IF;
  END LOOP;

  -- Line-item branch access is inherited from the parent row. Require only
  -- columns that actually exist on each line-item table.
  FOREACH v_name IN ARRAY ARRAY[
    'prescription_items.prescription_id',
    'lab_order_items.business_id',
    'lab_order_items.lab_order_id',
    'radiology_order_items.business_id',
    'radiology_order_items.radiology_order_id',
    'insurance_claim_items.business_id',
    'insurance_claim_items.claim_id'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
       WHERE a.attrelid = to_regclass(format('public.%I', split_part(v_name, '.', 1)))
         AND a.attname = split_part(v_name, '.', 2) AND NOT a.attisdropped
    ) THEN
      v_missing := array_append(v_missing, format('public.%s', v_name));
    END IF;
  END LOOP;

  -- These additional patient-owned child records are reached through their
  -- parent rows. Require their own branch_id; parent inheritance is not enough.
  FOREACH v_name IN ARRAY ARRAY[
    'lab_specimens', 'inpatient_care_logs', 'bed_allocations',
    'dispensation_records'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
       WHERE a.attrelid = to_regclass(format('public.%I', v_name))
         AND a.attname = 'branch_id' AND NOT a.attisdropped
    ) THEN
      v_missing := array_append(v_missing, format('public.%s.branch_id', v_name));
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
       WHERE a.attrelid = to_regclass(format('public.%I', v_name))
         AND a.attname = 'business_id' AND NOT a.attisdropped
    ) THEN
      v_missing := array_append(v_missing, format('public.%s.business_id', v_name));
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = to_regclass('public.lab_specimens')
        AND a.attname = 'lab_order_id' AND NOT a.attisdropped) THEN
    v_missing := array_append(v_missing, 'public.lab_specimens.lab_order_id');
  END IF;
  FOREACH v_name IN ARRAY ARRAY['inpatient_care_logs', 'bed_allocations'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = to_regclass(format('public.%I', v_name))
          AND a.attname = 'admission_id' AND NOT a.attisdropped) THEN
      v_missing := array_append(v_missing, format('public.%s.admission_id', v_name));
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = to_regclass('public.dispensation_records')
        AND a.attname = 'prescription_item_id' AND NOT a.attisdropped) THEN
    v_missing := array_append(v_missing, 'public.dispensation_records.prescription_item_id');
  END IF;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION 'Healthcare DSR export migration prerequisites are missing: %',
      array_to_string(v_missing, ', ') USING ERRCODE = 'undefined_object';
  END IF;
END;
$preconditions$;

CREATE TABLE IF NOT EXISTS public.healthcare_patient_dsr_export_grants (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL,
  granted_by     uuid NOT NULL,
  granted_at     timestamptz NOT NULL DEFAULT now(),
  grant_reason   text NOT NULL,
  revoked_at     timestamptz,
  revoked_by     uuid,
  revoked_reason text,
  CONSTRAINT healthcare_dsr_grant_reason_nonempty
    CHECK (length(btrim(grant_reason)) BETWEEN 5 AND 500),
  CONSTRAINT healthcare_dsr_revoke_state_consistent CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revoked_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL
        AND revoked_reason IS NOT NULL AND length(btrim(revoked_reason)) BETWEEN 5 AND 500)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_healthcare_dsr_export_grant_live
  ON public.healthcare_patient_dsr_export_grants (business_id, user_id)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_healthcare_dsr_export_grants_business
  ON public.healthcare_patient_dsr_export_grants (business_id, user_id, granted_at DESC);

COMMENT ON TABLE public.healthcare_patient_dsr_export_grants IS
  'Explicit per-business, per-user authority to export one patient DSR package. No clinical role implies this permission. Revocation is recorded, not deleted.';

ALTER TABLE public.healthcare_patient_dsr_export_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.healthcare_patient_dsr_export_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.healthcare_patient_dsr_export_grants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.healthcare_patient_dsr_export_grants TO authenticated;
DROP POLICY IF EXISTS healthcare_patient_dsr_export_grants_read ON public.healthcare_patient_dsr_export_grants;
CREATE POLICY healthcare_patient_dsr_export_grants_read
  ON public.healthcare_patient_dsr_export_grants
  FOR SELECT TO authenticated
  USING (
    public.is_business_member(business_id)
    AND (user_id = auth.uid() OR public.can_admin_business_data(business_id))
  );

-- Internal capability predicate. It deliberately checks active membership and
-- the explicit grant only; clinical_role and user_role do not confer authority.
CREATE OR REPLACE FUNCTION public._healthcare_patient_dsr_export_granted(
  p_business_id uuid,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT p_business_id IS NOT NULL
     AND p_user_id IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.business_users bu
        WHERE bu.business_id = p_business_id
          AND bu.user_id = p_user_id
          AND bu.is_active IS TRUE
     )
     AND EXISTS (
       SELECT 1 FROM public.healthcare_patient_dsr_export_grants g
        WHERE g.business_id = p_business_id
          AND g.user_id = p_user_id
          AND g.revoked_at IS NULL
     );
$function$;
REVOKE ALL ON FUNCTION public._healthcare_patient_dsr_export_granted(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_export_healthcare_patient_dsr(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT public._healthcare_patient_dsr_export_granted(p_business_id, auth.uid());
$function$;
REVOKE ALL ON FUNCTION public.can_export_healthcare_patient_dsr(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_export_healthcare_patient_dsr(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.healthcare_patient_dsr_export_grants_for(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;
  SELECT bu.role::text INTO v_role
    FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_actor
     AND bu.is_active IS TRUE;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'You are not an active member of this business.' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(g) ORDER BY g.granted_at DESC, g.id)
      FROM public.healthcare_patient_dsr_export_grants g
     WHERE g.business_id = p_business_id
       AND (v_role IN ('owner', 'admin') OR g.user_id = v_actor)
  ), '[]'::jsonb);
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_patient_dsr_export_grants_for(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.healthcare_patient_dsr_export_grants_for(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.grant_healthcare_patient_dsr_export(
  p_business_id uuid,
  p_user_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_id uuid;
  v_email text;
  v_now timestamptz := now();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'A business and target user are required.' USING ERRCODE = '22023';
  END IF;
  SELECT bu.role::text INTO v_role
    FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_actor
     AND bu.is_active IS TRUE;
  IF coalesce(v_role, '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only the business owner or an administrator can grant DSR export permission.'
      USING ERRCODE = '42501';
  END IF;
  IF p_user_id = v_actor THEN
    RAISE EXCEPTION 'DSR export permission must be assigned to another active member.'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.business_users bu
     WHERE bu.business_id = p_business_id
       AND bu.user_id = p_user_id
       AND bu.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'The target must be an active member of this business.' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 5 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A written grant reason of 5 to 500 characters is required.' USING ERRCODE = '22023';
  END IF;

  SELECT g.id INTO v_id
    FROM public.healthcare_patient_dsr_export_grants g
   WHERE g.business_id = p_business_id
     AND g.user_id = p_user_id
     AND g.revoked_at IS NULL;
  IF v_id IS NOT NULL THEN
    RETURN jsonb_build_object('id', v_id, 'idempotent', true);
  END IF;

  INSERT INTO public.healthcare_patient_dsr_export_grants
    (business_id, user_id, granted_by, grant_reason)
  VALUES (p_business_id, p_user_id, v_actor, v_reason)
  RETURNING id INTO v_id;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_actor;
  PERFORM public._ledgr_audit_append(
    p_business_id, v_actor, v_email, 'patient_dsr_export_permission_granted',
    'healthcare_patient_dsr_export_grant', v_id, NULL, NULL,
    public._redact_audit_pii(jsonb_build_object(
      'target_user_id', p_user_id, 'grant_id', v_id, 'reason', v_reason
    )),
    'Explicit patient DSR export permission granted by an active business owner or administrator.',
    public._audit_request_ip(), v_now
  );
  RETURN jsonb_build_object('id', v_id, 'idempotent', false);
END;
$function$;
REVOKE ALL ON FUNCTION public.grant_healthcare_patient_dsr_export(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_healthcare_patient_dsr_export(uuid, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_healthcare_patient_dsr_export(
  p_grant_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_grant public.healthcare_patient_dsr_export_grants%ROWTYPE;
  v_role text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_email text;
  v_now timestamptz := now();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_grant
    FROM public.healthcare_patient_dsr_export_grants
   WHERE id = p_grant_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DSR export grant not found.' USING ERRCODE = '42501';
  END IF;
  SELECT bu.role::text INTO v_role
    FROM public.business_users bu
   WHERE bu.business_id = v_grant.business_id
     AND bu.user_id = v_actor
     AND bu.is_active IS TRUE;
  IF coalesce(v_role, '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Only the business owner or an administrator can revoke DSR export permission.'
      USING ERRCODE = '42501';
  END IF;
  IF v_grant.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('id', v_grant.id, 'idempotent', true);
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 5 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A written revocation reason of 5 to 500 characters is required.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.healthcare_patient_dsr_export_grants
     SET revoked_at = v_now, revoked_by = v_actor, revoked_reason = v_reason
   WHERE id = v_grant.id;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_actor;
  PERFORM public._ledgr_audit_append(
    v_grant.business_id, v_actor, v_email, 'patient_dsr_export_permission_revoked',
    'healthcare_patient_dsr_export_grant', v_grant.id, NULL, NULL,
    public._redact_audit_pii(jsonb_build_object(
      'target_user_id', v_grant.user_id, 'grant_id', v_grant.id, 'reason', v_reason
    )),
    'Explicit patient DSR export permission revoked by an active business owner or administrator.',
    public._audit_request_ip(), v_now
  );
  RETURN jsonb_build_object('id', v_grant.id, 'idempotent', false);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_healthcare_patient_dsr_export(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_healthcare_patient_dsr_export(uuid, text) TO authenticated;

-- Check every branch-attributed row included in the package. A user with a
-- business-wide DSR grant still cannot export records from an inaccessible
-- branch. Root rows and each exported child row are checked against their own
-- branch_id, including records whose branch differs from the parent row.
CREATE OR REPLACE FUNCTION public._healthcare_patient_dsr_branch_access_ok(
  p_business_id uuid,
  p_patient_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  -- Root records must fail closed if branch authorization is false or NULL.
  IF EXISTS (
    SELECT 1 FROM public.patients p
    WHERE p.business_id = p_business_id
      AND p.id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, p.branch_id),
        false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.patient_visits r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.clinical_consultations r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.clinical_consultation_addenda r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.prescriptions r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.lab_orders r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.radiology_orders r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.clinical_procedure_orders r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.patient_admissions r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.insurance_claims r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.healthcare_appointments r
    WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      AND NOT COALESCE(
        public.can_access_healthcare_branch(p_business_id, r.branch_id), false
      )
  ) THEN RETURN false; END IF;

  -- prescription_items has no independent business_id or branch_id.
  -- Its prescription parent is already checked above.

  -- These line-item tables have business_id but inherit branch access
  -- from their respective parent. Reject inconsistent business attribution.
  IF EXISTS (
    SELECT 1
    FROM public.lab_order_items c
    JOIN public.lab_orders r ON r.id = c.lab_order_id
    WHERE r.business_id = p_business_id
      AND r.patient_id = p_patient_id
      AND c.business_id IS DISTINCT FROM r.business_id
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1
    FROM public.radiology_order_items c
    JOIN public.radiology_orders r ON r.id = c.radiology_order_id
    WHERE r.business_id = p_business_id
      AND r.patient_id = p_patient_id
      AND c.business_id IS DISTINCT FROM r.business_id
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1
    FROM public.insurance_claim_items c
    JOIN public.insurance_claims r ON r.id = c.claim_id
    WHERE r.business_id = p_business_id
      AND r.patient_id = p_patient_id
      AND c.business_id IS DISTINCT FROM r.business_id
  ) THEN RETURN false; END IF;

  -- Additional child records have their own branch_id and business_id.
  IF EXISTS (
    SELECT 1
    FROM public.lab_specimens c
    JOIN public.lab_orders r ON r.id = c.lab_order_id
    WHERE r.business_id = p_business_id
      AND r.patient_id = p_patient_id
      AND (
        c.business_id IS DISTINCT FROM r.business_id
        OR NOT COALESCE(
          public.can_access_healthcare_branch(p_business_id, c.branch_id),
          false
        )
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1
    FROM public.inpatient_care_logs c
    JOIN public.patient_admissions r ON r.id = c.admission_id
    WHERE r.business_id = p_business_id
      AND r.patient_id = p_patient_id
      AND (
        c.business_id IS DISTINCT FROM r.business_id
        OR NOT COALESCE(
          public.can_access_healthcare_branch(p_business_id, c.branch_id),
          false
        )
      )
  ) THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1
    FROM public.bed_allocations c
    JOIN public.patient_admissions r ON r.id = c.admission_id
    WHERE r.business_id = p_business_id
      AND r.patient_id = p_patient_id
      AND (
        c.business_id IS DISTINCT FROM r.business_id
        OR NOT COALESCE(
          public.can_access_healthcare_branch(p_business_id, c.branch_id),
          false
        )
      )
  ) THEN RETURN false; END IF;

  -- prescription_items has no business_id. Resolve its parent prescription.
  IF EXISTS (
    SELECT 1
    FROM public.dispensation_records c
    JOIN public.prescription_items i
      ON i.id = c.prescription_item_id
    JOIN public.prescriptions r
      ON r.id = i.prescription_id
    WHERE r.business_id = p_business_id
      AND r.patient_id = p_patient_id
      AND (
        c.business_id IS DISTINCT FROM r.business_id
        OR NOT COALESCE(
          public.can_access_healthcare_branch(p_business_id, c.branch_id),
          false
        )
      )
  ) THEN RETURN false; END IF;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public._healthcare_patient_dsr_branch_access_ok(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- This private audit writer mirrors the existing audit-chain contract. It is
-- called only by the export RPC after all authorization and branch checks pass.
-- A failure aborts the transaction, so the package is never returned unaudited.
CREATE OR REPLACE FUNCTION public._log_healthcare_patient_dsr_export_audit(
  p_business_id uuid,
  p_patient_id uuid,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_email text;
  v_now timestamptz := now();
  v_new_values jsonb := public._redact_audit_pii(
    jsonb_build_object('outcome', 'package_generated', 'reason', p_reason)
  );
  v_notes text := 'Patient DSR package generated by the database and returned to the authenticated application. Browser download completion is not asserted.';
  v_ip inet := public._audit_request_ip();
BEGIN
  IF v_user_id IS NULL OR NOT public._healthcare_patient_dsr_export_granted(p_business_id, v_user_id) THEN
    RAISE EXCEPTION 'DSR export permission is required to write this audit event.' USING ERRCODE = '42501';
  END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_user_id;

  PERFORM public._ledgr_audit_append(
    p_business_id, v_user_id, v_email, 'patient_dsr_exported', 'patient',
    p_patient_id, NULL, NULL, v_new_values, v_notes, v_ip, v_now
  );
END;
$function$;
REVOKE ALL ON FUNCTION public._log_healthcare_patient_dsr_export_audit(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- Failed export requests are recorded by a second client RPC after the
-- export RPC has returned an error. This is a separate transaction, so the
-- denial event survives the failed export transaction's rollback. It records
-- no exception text or clinical payload.
CREATE OR REPLACE FUNCTION public.record_healthcare_patient_dsr_export_failure(
  p_business_id uuid,
  p_patient_id uuid,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_email text;
  v_patient_id uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_now timestamptz := now();
BEGIN
  IF v_actor IS NULL OR p_business_id IS NULL THEN
    RAISE EXCEPTION 'A signed-in business member is required.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.business_users bu
     WHERE bu.business_id = p_business_id
       AND bu.user_id = v_actor
       AND bu.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'An active business membership is required to record this request.' USING ERRCODE = '42501';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 5 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A DSR export reason of 5 to 500 characters is required.' USING ERRCODE = '22023';
  END IF;

  SELECT p.id INTO v_patient_id
    FROM public.patients p
   WHERE p.business_id = p_business_id AND p.id = p_patient_id;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_actor;

  PERFORM public._ledgr_audit_append(
    p_business_id, v_actor, v_email, 'patient_dsr_export_failure_client_reported', 'patient',
    v_patient_id, NULL, NULL,
    public._redact_audit_pii(jsonb_build_object(
      'outcome', 'client_reported_export_failure', 'reason', v_reason
    )),
    'Client-reported Patient DSR export failure. This separate-transaction event records the application report; the database does not independently verify the preceding export outcome.',
    public._audit_request_ip(), v_now
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.record_healthcare_patient_dsr_export_failure(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_healthcare_patient_dsr_export_failure(uuid, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.export_healthcare_patient_dsr_package(
  p_business_id uuid,
  p_patient_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_patient jsonb;
  v_package jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_exported_at timestamptz := now();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_patient_id IS NULL THEN
    RAISE EXCEPTION 'Business and patient identifiers are required.' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 5 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A written DSR export reason of 5 to 500 characters is required.' USING ERRCODE = '22023';
  END IF;
  -- Hold shared locks on membership and the live grant until this transaction
  -- finishes. A concurrent deactivation or revocation therefore cannot race an
  -- export that has already passed authorization.
  PERFORM 1 FROM public.business_users bu
   WHERE bu.business_id = p_business_id
     AND bu.user_id = v_actor
     AND bu.is_active IS TRUE
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You are not an active member of this business.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.healthcare_patient_dsr_export_grants g
   WHERE g.business_id = p_business_id
     AND g.user_id = v_actor
     AND g.revoked_at IS NULL
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You do not have explicit permission to export patient DSR data for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT to_jsonb(p) INTO v_patient
    FROM public.patients p
   WHERE p.business_id = p_business_id AND p.id = p_patient_id;
  IF v_patient IS NULL THEN
    RAISE EXCEPTION 'The patient was not found in this business.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public._healthcare_patient_dsr_branch_access_ok(p_business_id, p_patient_id) THEN
    RAISE EXCEPTION 'The patient has records outside your assigned healthcare branch. The complete DSR export is not authorised.'
      USING ERRCODE = '42501';
  END IF;

  v_package := jsonb_build_object(
    'manifest', jsonb_build_object(
      'exportedAt', v_exported_at,
      'businessId', p_business_id,
      'patientId', p_patient_id,
      'schemaVersion', 1
    ),
    'patient', v_patient,
    'data', jsonb_build_object(
      'patient_visits', COALESCE((
        SELECT jsonb_agg(to_jsonb(r)) FROM public.patient_visits r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'clinical_consultations', COALESCE((
        SELECT jsonb_agg(to_jsonb(r)) FROM public.clinical_consultations r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'clinical_consultation_addenda', COALESCE((
        SELECT jsonb_agg(to_jsonb(r)) FROM public.clinical_consultation_addenda r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'prescriptions', COALESCE((
        SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('items', COALESCE((
          SELECT jsonb_agg(to_jsonb(i) || jsonb_build_object(
            'dispensation_records', COALESCE((
              SELECT jsonb_agg(to_jsonb(d))
                FROM public.dispensation_records d
               WHERE d.prescription_item_id = i.id
                 AND d.business_id = p_business_id
            ), '[]'::jsonb)
          )) FROM public.prescription_items i
           WHERE i.prescription_id = r.id
        ), '[]'::jsonb)))
          FROM public.prescriptions r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'lab_orders', COALESCE((
        SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object(
          'items', COALESCE((
            SELECT jsonb_agg(to_jsonb(i)) FROM public.lab_order_items i
             WHERE i.lab_order_id = r.id AND i.business_id = p_business_id
          ), '[]'::jsonb),
          'specimens', COALESCE((
            SELECT jsonb_agg(to_jsonb(s)) FROM public.lab_specimens s
             WHERE s.lab_order_id = r.id AND s.business_id = p_business_id
          ), '[]'::jsonb)
        ))
          FROM public.lab_orders r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'radiology_orders', COALESCE((
        SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('items', COALESCE((
          SELECT jsonb_agg(to_jsonb(i)) FROM public.radiology_order_items i
           WHERE i.radiology_order_id = r.id AND i.business_id = p_business_id
        ), '[]'::jsonb)))
          FROM public.radiology_orders r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'clinical_procedure_orders', COALESCE((
        SELECT jsonb_agg(to_jsonb(r)) FROM public.clinical_procedure_orders r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'patient_admissions', COALESCE((
        SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object(
          'inpatient_care_logs', COALESCE((
            SELECT jsonb_agg(to_jsonb(c)) FROM public.inpatient_care_logs c
             WHERE c.admission_id = r.id AND c.business_id = p_business_id
          ), '[]'::jsonb),
          'bed_allocations', COALESCE((
            SELECT jsonb_agg(to_jsonb(b)) FROM public.bed_allocations b
             WHERE b.admission_id = r.id AND b.business_id = p_business_id
          ), '[]'::jsonb)
        )) FROM public.patient_admissions r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'insurance_claims', COALESCE((
        SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('items', COALESCE((
          SELECT jsonb_agg(to_jsonb(i)) FROM public.insurance_claim_items i
           WHERE i.claim_id = r.id AND i.business_id = p_business_id
        ), '[]'::jsonb)))
          FROM public.insurance_claims r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb),
      'healthcare_appointments', COALESCE((
        SELECT jsonb_agg(to_jsonb(r)) FROM public.healthcare_appointments r
         WHERE r.business_id = p_business_id AND r.patient_id = p_patient_id
      ), '[]'::jsonb)
    )
  );

  -- The audit insert and package return are one transaction. Any audit failure
  -- raises and rolls back the function call before PostgREST returns the JSON.
  PERFORM public._log_healthcare_patient_dsr_export_audit(p_business_id, p_patient_id, v_reason);
  RETURN v_package;
END;
$function$;
REVOKE ALL ON FUNCTION public.export_healthcare_patient_dsr_package(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_healthcare_patient_dsr_package(uuid, uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
