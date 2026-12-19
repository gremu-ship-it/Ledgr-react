-- Atomic insurance claims, discharge-to-billing transition and split-payer close guard.
-- The TypeScript claim model already emits accommodation, so align the existing
-- item check with the valid product category rather than rejecting inpatient claims.
ALTER TABLE public.insurance_claim_items
  DROP CONSTRAINT IF EXISTS insurance_claim_items_service_category_check;
ALTER TABLE public.insurance_claim_items
  ADD CONSTRAINT insurance_claim_items_service_category_check
  CHECK (service_category IN ('consultation','medication','laboratory','procedure','accommodation','other'));

CREATE OR REPLACE FUNCTION public.create_claim_for_visit(
  p_business_id uuid,
  p_visit_id uuid,
  p_patient_id uuid,
  p_provider_id uuid,
  p_invoice_id uuid DEFAULT NULL,
  p_copay_invoice_id uuid DEFAULT NULL,
  p_claim_number text DEFAULT NULL,
  p_policy_number text DEFAULT NULL,
  p_member_id text DEFAULT NULL,
  p_pre_auth_code text DEFAULT NULL,
  p_total_bill_amount numeric DEFAULT NULL,
  p_patient_copay_amount numeric DEFAULT 0,
  p_insurer_claim_amount numeric DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_invoice record;
  v_copay_invoice record;
  v_claim public.insurance_claims%ROWTYPE;
  v_claim_number text;
  v_item jsonb;
  v_item_count integer;
  v_inserted integer := 0;
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL OR p_patient_id IS NULL OR p_provider_id IS NULL THEN
    RAISE EXCEPTION 'Business, visit, patient and provider are required.' USING ERRCODE='22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'billing_station_write') THEN
    RAISE EXCEPTION 'Not authorised to create insurance claims.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=p_visit_id AND business_id=p_business_id AND patient_id=p_patient_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found for this business/patient.' USING ERRCODE='P0002'; END IF;
  IF v_visit.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to create a claim for this visit branch.' USING ERRCODE='42501';
  END IF;
  IF p_invoice_id IS NOT NULL THEN
    SELECT id,visit_id,branch_id,business_id INTO v_invoice FROM public.invoices
     WHERE id=p_invoice_id AND business_id=p_business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Claim invoice not found for this business.' USING ERRCODE='P0002'; END IF;
    IF v_invoice.visit_id IS DISTINCT FROM p_visit_id OR v_invoice.branch_id IS DISTINCT FROM v_visit.branch_id THEN
      RAISE EXCEPTION 'Claim invoice must belong to this visit and branch.' USING ERRCODE='23514';
    END IF;
  END IF;
  IF p_copay_invoice_id IS NOT NULL THEN
    SELECT id,visit_id,branch_id,business_id INTO v_copay_invoice FROM public.invoices
     WHERE id=p_copay_invoice_id AND business_id=p_business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Co-pay invoice not found for this business.' USING ERRCODE='P0002'; END IF;
    IF v_copay_invoice.branch_id IS DISTINCT FROM v_visit.branch_id OR NOT EXISTS (
      SELECT 1 FROM public.patient_visits pv WHERE pv.id=p_visit_id AND pv.business_id=p_business_id
        AND (pv.copay_invoice_id=p_copay_invoice_id OR v_copay_invoice.visit_id=p_visit_id)
    ) THEN RAISE EXCEPTION 'Co-pay invoice must belong to this visit and branch.' USING ERRCODE='23514'; END IF;
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)=0 THEN
    RAISE EXCEPTION 'A claim needs at least one billable line.' USING ERRCODE='22023';
  END IF;
  SELECT count(*)::integer INTO v_item_count FROM jsonb_array_elements(p_items);
  IF p_total_bill_amount IS NULL OR p_total_bill_amount<0 OR COALESCE(p_patient_copay_amount,0)<0
     OR p_insurer_claim_amount IS NULL OR p_insurer_claim_amount<0
     OR abs((COALESCE(p_patient_copay_amount,0)+p_insurer_claim_amount)-p_total_bill_amount)>=0.01 THEN
    RAISE EXCEPTION 'Claim split amounts are invalid or do not balance.' USING ERRCODE='22023';
  END IF;
  v_claim_number:=COALESCE(NULLIF(btrim(p_claim_number),''),public.next_claim_number(p_business_id));
  INSERT INTO public.insurance_claims (
    business_id,branch_id,visit_id,patient_id,provider_id,invoice_id,copay_invoice_id,claim_number,
    policy_number,member_id,pre_auth_code,total_bill_amount,patient_copay_amount,insurer_claim_amount,status,submission_date
  ) VALUES (
    p_business_id,v_visit.branch_id,p_visit_id,p_patient_id,p_provider_id,p_invoice_id,p_copay_invoice_id,v_claim_number,
    NULLIF(btrim(COALESCE(p_policy_number,'')),''),NULLIF(btrim(COALESCE(p_member_id,'')),''),
    NULLIF(btrim(COALESCE(p_pre_auth_code,'')),''),p_total_bill_amount,COALESCE(p_patient_copay_amount,0),
    p_insurer_claim_amount,'submitted',CURRENT_DATE
  ) RETURNING * INTO v_claim;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF NULLIF(btrim(COALESCE(v_item->>'description','')), '') IS NULL
       OR COALESCE((v_item->>'grossAmount')::numeric,-1)<0
       OR COALESCE((v_item->>'patientShare')::numeric,-1)<0
       OR COALESCE((v_item->>'insurerShare')::numeric,-1)<0
       OR abs(((v_item->>'patientShare')::numeric+(v_item->>'insurerShare')::numeric)-(v_item->>'grossAmount')::numeric)>=0.01 THEN
      RAISE EXCEPTION 'Claim item is invalid or its shares do not balance.' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.insurance_claim_items (business_id,claim_id,service_category,item_description,gross_amount,patient_share,insurer_share,status)
    VALUES (p_business_id,v_claim.id,v_item->>'category',btrim(v_item->>'description'),
      (v_item->>'grossAmount')::numeric,(v_item->>'patientShare')::numeric,(v_item->>'insurerShare')::numeric,'approved');
    v_inserted:=v_inserted+1;
  END LOOP;
  IF v_inserted<>v_item_count THEN RAISE EXCEPTION 'Not all claim lines were created.' USING ERRCODE='40001'; END IF;
  RETURN to_jsonb(v_claim)||jsonb_build_object('items',COALESCE((SELECT jsonb_agg(to_jsonb(ci) ORDER BY ci.created_at,ci.id)
    FROM public.insurance_claim_items ci WHERE ci.claim_id=v_claim.id AND ci.business_id=p_business_id),'[]'::jsonb));
END;
$function$;
REVOKE ALL ON FUNCTION public.create_claim_for_visit(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,numeric,numeric,numeric,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_claim_for_visit(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,numeric,numeric,numeric,jsonb) TO authenticated, service_role;

-- Keep the 20270124000000 signature, defaults, ADT behavior and ACLs while
-- locking and advancing the linked OPD visit into its billing queue on discharge.
CREATE OR REPLACE FUNCTION public.discharge_patient(
  p_business_id uuid,
  p_admission_id uuid,
  p_discharge_summary text DEFAULT NULL,
  p_discharge_condition text DEFAULT 'stable',
  p_discharged_at timestamptz DEFAULT now(),
  p_bed_already_clean boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_discharged_at timestamptz := COALESCE(p_discharged_at,now());
  v_admission record;
  v_open_alloc record;
  v_visit public.patient_visits%ROWTYPE;
  v_rows integer;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'You must be signed in to discharge patients.' USING ERRCODE='42501'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'inpatient_write') THEN RAISE EXCEPTION 'Not authorised to discharge patients for this business.' USING ERRCODE='42501'; END IF;
  SELECT pa.id,pa.status,pa.branch_id,pa.visit_id,pa.patient_id INTO v_admission
    FROM public.patient_admissions pa WHERE pa.business_id=p_business_id AND pa.id=p_admission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Admission not found.' USING ERRCODE='P0002'; END IF;
  IF v_admission.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,v_admission.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to discharge patients in this branch.' USING ERRCODE='42501';
  END IF;
  IF v_admission.status='discharged' THEN RAISE EXCEPTION 'This patient is already discharged.' USING ERRCODE='22023'; END IF;
  IF v_admission.status='cancelled' THEN RAISE EXCEPTION 'This admission was cancelled.' USING ERRCODE='22023'; END IF;
  IF v_admission.visit_id IS NOT NULL THEN
    SELECT * INTO v_visit FROM public.patient_visits
     WHERE id=v_admission.visit_id AND business_id=p_business_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Linked visit not found for this business.' USING ERRCODE='P0002'; END IF;
    IF v_visit.branch_id IS NULL OR v_visit.branch_id IS DISTINCT FROM v_admission.branch_id
       OR NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id) THEN
      RAISE EXCEPTION 'Not authorised for the linked visit branch.' USING ERRCODE='42501';
    END IF;
  END IF;
  SELECT ba.id,ba.bed_id INTO v_open_alloc FROM public.bed_allocations ba
   WHERE ba.business_id=p_business_id AND ba.admission_id=p_admission_id AND ba.released_at IS NULL FOR UPDATE;
  IF FOUND THEN
    UPDATE public.bed_allocations SET released_at=v_discharged_at WHERE id=v_open_alloc.id AND released_at IS NULL;
    UPDATE public.hospital_beds SET status=CASE WHEN COALESCE(p_bed_already_clean,false) THEN 'available' ELSE 'cleaning' END,
      current_admission_id=NULL,updated_at=v_discharged_at WHERE id=v_open_alloc.bed_id AND business_id=p_business_id;
  END IF;
  UPDATE public.patient_admissions SET status='discharged',discharged_at=v_discharged_at,
    discharge_summary=NULLIF(btrim(COALESCE(p_discharge_summary,'')),''),
    discharge_condition=COALESCE(NULLIF(btrim(COALESCE(p_discharge_condition,'')),''),'stable'),updated_at=v_discharged_at
   WHERE id=v_admission.id AND business_id=p_business_id;
  IF v_admission.visit_id IS NOT NULL AND v_visit.stage<>'completed' THEN
    UPDATE public.patient_visits SET stage='in_billing',updated_at=v_discharged_at
     WHERE id=v_admission.visit_id AND business_id=p_business_id AND stage='admitted';
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows<>1 THEN RAISE EXCEPTION 'Linked visit was not in admitted stage during discharge.' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN jsonb_build_object('id',v_admission.id,'released_allocation_id',v_open_alloc.id,
    'released_bed_id',v_open_alloc.bed_id,'status','discharged');
END;
$function$;
REVOKE ALL ON FUNCTION public.discharge_patient(uuid,uuid,text,text,timestamptz,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discharge_patient(uuid,uuid,text,text,timestamptz,boolean) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- Keep the 20270311000000 finalize/payment signature, security checks,
-- invoice-to-visit equality guard and Phase 1 payment locks.
CREATE OR REPLACE FUNCTION public.finalize_and_pay_visit_invoice(
  p_business_id uuid,
  p_visit_id uuid,
  p_invoice_id uuid,
  p_payment jsonb,
  p_client_key uuid,
  p_mark_visit_completed boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fin jsonb;
  v_inv_visit_id uuid;
  v_visit_branch_id uuid;
  v_pay_payload jsonb;
  v_pay_res jsonb;
  v_inv_json jsonb;
  v_status text;
  v_amount_paid numeric;
  v_amount_due numeric;
  v_should_complete boolean;
BEGIN
  IF p_visit_id IS NULL THEN
    RAISE EXCEPTION 'Visit ID is required.' USING ERRCODE = '22023';
  END IF;

  -- Lock and authorize the target visit before finalizing or recording payment.
  SELECT pv.branch_id
    INTO v_visit_branch_id
    FROM public.patient_visits pv
   WHERE pv.id = p_visit_id
     AND pv.business_id = p_business_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Patient visit not found for this business.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'billing_station_write')
     OR NOT public.can_access_healthcare_branch(p_business_id, v_visit_branch_id) THEN
    RAISE EXCEPTION 'Not authorised to finalize and pay this visit invoice.' USING ERRCODE = '42501';
  END IF;

  -- Finalize invoice & post AR GL atomically (the invoice RPC locks/authenticates it).
  v_fin := public.finalize_visit_invoice(p_business_id, p_invoice_id);

  -- An invoice must be explicitly linked to exactly this visit.
  v_inv_visit_id := nullif(v_fin->'invoice'->>'visit_id', '')::uuid;
  IF v_inv_visit_id IS NULL OR v_inv_visit_id <> p_visit_id THEN
    RAISE EXCEPTION 'Invoice % does not belong to visit %.', p_invoice_id, p_visit_id
      USING ERRCODE = '22023';
  END IF;

  -- 2. Record payment & settlement journal inside the same transaction.
  v_pay_payload := jsonb_build_object(
      'currency', coalesce(nullif(btrim(v_fin->'invoice'->>'currency'), ''), 'MWK'),
      'exchange_rate', coalesce(nullif((v_fin->'invoice'->>'exchange_rate')::numeric, 0), 1),
      'original_currency', coalesce(
        nullif(btrim(v_fin->'invoice'->>'original_currency'), ''),
        nullif(btrim(v_fin->'invoice'->>'currency'), ''),
        'MWK'
      ),
      'original_amount', (p_payment->>'amount')::numeric,
      'functional_currency', coalesce(
        nullif(btrim(v_fin->'invoice'->>'functional_currency'), ''),
        nullif(btrim(v_fin->'invoice'->>'currency'), ''),
        'MWK'
      ),
      'functional_amount', (p_payment->>'amount')::numeric
        * coalesce(nullif((v_fin->'invoice'->>'exchange_rate')::numeric, 0), 1),
      'payment_date', current_date::text,
      'rate_date', current_date::text,
      'rate_is_stale', false
    )
    || (coalesce(p_payment, '{}'::jsonb) - 'business_id' - 'invoice_id')
    || jsonb_build_object('business_id', p_business_id, 'invoice_id', p_invoice_id);
  v_pay_res := public.record_invoice_payment(v_pay_payload, p_client_key);

  v_inv_json := v_pay_res->'invoice';
  v_status := coalesce(v_inv_json->>'status', 'paid');
  v_amount_paid := coalesce((v_inv_json->>'amount_paid')::numeric, 0);
  v_amount_due := coalesce(
    (v_inv_json->>'amount_due')::numeric,
    greatest(0, coalesce((v_inv_json->>'total_amount')::numeric, 0) - v_amount_paid)
  );
  v_should_complete := coalesce(p_mark_visit_completed, true)
    AND (v_status = 'paid' OR v_amount_due <= 0.01)
    AND NOT EXISTS (
      SELECT 1 FROM public.patient_admissions pa
       WHERE pa.business_id = p_business_id AND pa.visit_id = p_visit_id
         AND pa.status NOT IN ('discharged', 'cancelled')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.invoices other_invoice
       WHERE other_invoice.business_id = p_business_id
         AND other_invoice.visit_id = p_visit_id
         AND other_invoice.id <> p_invoice_id
         AND other_invoice.deleted_at IS NULL
         AND other_invoice.status NOT IN ('void', 'cancelled', 'credit_note')
         AND (other_invoice.status = 'draft' OR COALESCE(other_invoice.amount_due, 0) > 0)
    );

  -- 3. Advance visit stage when settled.
  IF v_should_complete THEN
    UPDATE public.patient_visits
       SET stage = 'completed',
           completed_at = coalesce(completed_at, now()),
           updated_at = now()
     WHERE id = p_visit_id
       AND business_id = p_business_id;
  END IF;

  RETURN jsonb_build_object(
    'invoice_id', p_invoice_id,
    'status', v_status,
    'amount_paid', v_amount_paid,
    'amount_due', v_amount_due,
    'visit_completed', v_should_complete,
    'ar_journal_entry_id', v_fin->>'journal_entry_id',
    'payment_journal_entry_id', v_pay_res->>'journal_entry_id',
    'payment', v_pay_res->'payment',
    'invoice', v_inv_json,
    'idempotent', coalesce((v_pay_res->>'idempotent')::boolean, false)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_and_pay_visit_invoice(uuid,uuid,uuid,jsonb,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_and_pay_visit_invoice(uuid,uuid,uuid,jsonb,uuid,boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
