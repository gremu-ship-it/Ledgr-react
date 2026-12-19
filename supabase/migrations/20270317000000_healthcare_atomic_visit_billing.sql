-- Healthcare-only source-level billing ledger; no shared invoice_lines changes.
CREATE TABLE IF NOT EXISTS public.healthcare_visit_billed_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  visit_id uuid NOT NULL REFERENCES public.patient_visits(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  source_key text NOT NULL CHECK (length(btrim(source_key)) > 0),
  is_copay boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.healthcare_visit_billed_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.healthcare_visit_billed_items FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS idx_hc_visit_billed_source ON public.healthcare_visit_billed_items(business_id,visit_id,source_key);
CREATE INDEX IF NOT EXISTS idx_hc_visit_billed_invoice ON public.healthcare_visit_billed_items(invoice_id);

-- Supplemental invoices are metadata-scoped to visits only. Shared ERP invoices
-- keep the default false and are not affected by either partial index predicate.
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS is_supplemental boolean NOT NULL DEFAULT false;
DROP INDEX IF EXISTS public.uq_invoices_visit_id_active;
CREATE UNIQUE INDEX uq_invoices_visit_id_active
  ON public.invoices (business_id,visit_id)
  WHERE visit_id IS NOT NULL AND is_copay=false AND is_supplemental=false
    AND deleted_at IS NULL AND status NOT IN ('void','credit_note');
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_visit_supplemental_draft
  ON public.invoices (business_id,visit_id)
  WHERE visit_id IS NOT NULL AND is_copay=false AND is_supplemental=true
    AND deleted_at IS NULL AND status='draft';

CREATE OR REPLACE FUNCTION public.create_visit_invoice(
  p_business_id uuid,
  p_visit_id uuid,
  p_invoice jsonb,
  p_lines jsonb,
  p_is_copay boolean DEFAULT false,
  p_client_key uuid DEFAULT NULL,
  p_commission_items jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_invoice public.invoices%ROWTYPE;
  v_existing public.invoices%ROWTYPE;
  v_line jsonb;
  v_commission_item jsonb;
  v_source text;
  v_source_keys text[] := '{}';
  v_final_lines jsonb := '[]'::jsonb;
  v_final_commission jsonb := '[]'::jsonb;
  v_cols text;
  v_vals text;
  v_set text;
  v_line_cols text;
  v_line_vals text;
  v_header jsonb;
  v_lines_with_ids jsonb;
  v_is_supplemental boolean := false;
  v_has_discharged boolean := false;
  v_has_prior boolean := false;
  v_consult numeric := 0;
  v_lab numeric := 0;
  v_pharmacy numeric := 0;
  v_radiology numeric := 0;
  v_procedure numeric := 0;
  v_accommodation numeric := 0;
  v_earned numeric := 0;
  v_contract public.doctor_fee_contracts%ROWTYPE;
  v_earning_id uuid;
  v_rows integer;
  v_category text;
  v_subtotal numeric := 0;
  v_tax numeric := 0;
  v_taxable numeric := 0;
  v_total numeric := 0;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL THEN RAISE EXCEPTION 'Business and visit are required.' USING ERRCODE='22023'; END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'billing_station_write') THEN RAISE EXCEPTION 'Not authorised to create healthcare visit invoices.' USING ERRCODE='42501'; END IF;
  IF p_invoice IS NULL OR jsonb_typeof(p_invoice)<>'object' OR p_lines IS NULL OR jsonb_typeof(p_lines)<>'array'
     OR p_commission_items IS NULL OR jsonb_typeof(p_commission_items)<>'array' THEN RAISE EXCEPTION 'Malformed invoice payload.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_visit FROM public.patient_visits WHERE id=p_visit_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE='P0002'; END IF;
  IF v_visit.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id)
     OR NOT public._hc_invoice_branch_write_allowed(p_business_id,p_visit_id,v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to create an invoice for this visit branch.' USING ERRCODE='42501';
  END IF;
  IF p_client_key IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.invoices WHERE business_id=p_business_id AND client_key=p_client_key FOR UPDATE;
    IF FOUND THEN
      IF v_invoice.visit_id IS DISTINCT FROM p_visit_id OR v_invoice.is_copay IS DISTINCT FROM COALESCE(p_is_copay,false) THEN
        RAISE EXCEPTION 'Invoice idempotency key belongs to a different visit or payer.' USING ERRCODE='22023';
      END IF;
      RETURN jsonb_build_object('invoice',to_jsonb(v_invoice),'lines',COALESCE((SELECT jsonb_agg(to_jsonb(il) ORDER BY il.line_number) FROM public.invoice_lines il WHERE il.business_id=p_business_id AND il.invoice_id=v_invoice.id),'[]'::jsonb),'idempotent',true);
    END IF;
  END IF;
  IF p_invoice->>'business_id' IS DISTINCT FROM p_business_id::text OR p_invoice->>'visit_id' IS DISTINCT FROM p_visit_id::text
     OR (p_invoice->>'branch_id')::uuid IS DISTINCT FROM v_visit.branch_id
     OR COALESCE((p_invoice->>'is_copay')::boolean,false) IS DISTINCT FROM COALESCE(p_is_copay,false)
     OR p_invoice->>'invoice_type' IS DISTINCT FROM 'invoice' OR p_invoice->>'status' IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Invoice header business, visit, branch, payer type, type or status does not match the request.' USING ERRCODE='22023';
  END IF;
  IF p_invoice->>'contact_id' IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.contacts c WHERE c.id=(p_invoice->>'contact_id')::uuid AND c.business_id=p_business_id
  ) THEN RAISE EXCEPTION 'Invoice payer must be a contact in this business.' USING ERRCODE='42501'; END IF;
  IF NULLIF(p_invoice->>'department_id','') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.departments d WHERE d.id=(p_invoice->>'department_id')::uuid AND d.business_id=p_business_id
  ) THEN RAISE EXCEPTION 'Invoice department belongs to another business.' USING ERRCODE='42501'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.patient_admissions pa WHERE pa.business_id=p_business_id AND pa.visit_id=p_visit_id AND pa.status NOT IN ('discharged','cancelled')
  ) THEN RAISE EXCEPTION 'Discharge the patient before creating a visit invoice; inpatient charges are consolidated at discharge.' USING ERRCODE='23514'; END IF;

  SELECT EXISTS(SELECT 1 FROM public.patient_admissions pa WHERE pa.business_id=p_business_id AND pa.visit_id=p_visit_id AND pa.status='discharged') INTO v_has_discharged;
  SELECT * INTO v_existing FROM public.invoices i WHERE i.business_id=p_business_id AND i.visit_id=p_visit_id
    AND i.is_copay=COALESCE(p_is_copay,false) AND i.deleted_at IS NULL AND i.status='draft'
    ORDER BY i.is_supplemental DESC,i.created_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    -- Keep/reuse an existing draft header and replace its lines atomically.
    NULL;
  ELSIF NOT p_is_copay THEN
    SELECT EXISTS(SELECT 1 FROM public.invoices i WHERE i.business_id=p_business_id AND i.visit_id=p_visit_id
      AND i.is_copay=false AND i.deleted_at IS NULL AND i.status NOT IN ('void','credit_note')) INTO v_has_prior;
    IF v_has_prior AND NOT v_has_discharged THEN
      RAISE EXCEPTION 'An active invoice already exists for this visit.' USING ERRCODE='23505';
    END IF;
    v_is_supplemental := v_has_prior AND v_has_discharged;
  ELSE
    IF EXISTS(SELECT 1 FROM public.invoices i WHERE i.business_id=p_business_id AND i.visit_id=p_visit_id
      AND i.is_copay=true AND i.deleted_at IS NULL AND i.status NOT IN ('void','credit_note')) THEN
      RAISE EXCEPTION 'An active co-pay invoice already exists for this visit.' USING ERRCODE='23505';
    END IF;
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_source:=NULLIF(btrim(COALESCE(v_line->>'source_key','')),'');
    IF v_source IS NULL OR v_source=ANY(v_source_keys) THEN RAISE EXCEPTION 'Every invoice line needs a unique source_key.' USING ERRCODE='22023'; END IF;
    v_source_keys:=array_append(v_source_keys,v_source);
    IF NOT p_is_copay AND EXISTS(
      SELECT 1 FROM public.healthcare_visit_billed_items bi JOIN public.invoices oi ON oi.id=bi.invoice_id AND oi.business_id=bi.business_id
       WHERE bi.business_id=p_business_id AND bi.visit_id=p_visit_id AND bi.source_key=v_source AND bi.is_copay=false
         AND oi.deleted_at IS NULL AND oi.status NOT IN ('void','credit_note')
         AND (v_existing.id IS NULL OR bi.invoice_id<>v_existing.id)
    ) OR (NOT p_is_copay AND EXISTS (
      SELECT 1 FROM public.invoices old_invoice JOIN public.invoice_lines old_line
        ON old_line.invoice_id=old_invoice.id AND old_line.business_id=old_invoice.business_id
       WHERE old_invoice.business_id=p_business_id AND old_invoice.visit_id=p_visit_id AND old_invoice.is_copay=false
         AND old_invoice.deleted_at IS NULL AND old_invoice.status NOT IN ('void','credit_note')
         AND old_line.description=v_line->>'description'
         AND (v_existing.id IS NULL OR old_invoice.id<>v_existing.id)
    )) THEN CONTINUE; END IF;
    v_final_lines:=v_final_lines||jsonb_build_array(v_line);
  END LOOP;
  IF jsonb_array_length(v_final_lines)=0 THEN RAISE EXCEPTION 'This visit has no unbilled items for this invoice.' USING ERRCODE='23514'; END IF;
  IF NOT p_is_copay THEN
    FOR v_commission_item IN SELECT value FROM jsonb_array_elements(p_commission_items) LOOP
      v_source:=NULLIF(btrim(COALESCE(v_commission_item->>'source_key','')),'');
      IF v_source=ANY(v_source_keys) AND NOT EXISTS(
        SELECT 1 FROM public.healthcare_visit_billed_items bi JOIN public.invoices oi ON oi.id=bi.invoice_id AND oi.business_id=bi.business_id
         WHERE bi.business_id=p_business_id AND bi.visit_id=p_visit_id AND bi.source_key=v_source AND bi.is_copay=false
           AND oi.deleted_at IS NULL AND oi.status NOT IN ('void','credit_note')
           AND (v_existing.id IS NULL OR bi.invoice_id<>v_existing.id)
      ) AND NOT EXISTS (
        SELECT 1 FROM public.invoices oi JOIN public.invoice_lines ol ON ol.invoice_id=oi.id AND ol.business_id=oi.business_id
         WHERE oi.business_id=p_business_id AND oi.visit_id=p_visit_id AND oi.is_copay=false
           AND oi.deleted_at IS NULL AND oi.status NOT IN ('void','credit_note')
           AND ol.description=v_commission_item->>'description'
           AND (v_existing.id IS NULL OR oi.id<>v_existing.id)
      ) THEN
        v_final_commission:=v_final_commission||jsonb_build_array(v_commission_item);
        v_category:=v_commission_item->>'category';
        CASE v_category
          WHEN 'consultation' THEN v_consult:=v_consult+COALESCE((v_commission_item->>'amount')::numeric,0);
          WHEN 'laboratory' THEN v_lab:=v_lab+COALESCE((v_commission_item->>'amount')::numeric,0);
          WHEN 'pharmacy' THEN v_pharmacy:=v_pharmacy+COALESCE((v_commission_item->>'amount')::numeric,0);
          WHEN 'radiology' THEN v_radiology:=v_radiology+COALESCE((v_commission_item->>'amount')::numeric,0);
          WHEN 'procedure' THEN v_procedure:=v_procedure+COALESCE((v_commission_item->>'amount')::numeric,0);
          WHEN 'accommodation' THEN v_accommodation:=v_accommodation+COALESCE((v_commission_item->>'amount')::numeric,0);
          ELSE NULL;
        END CASE;
      END IF;
    END LOOP;
  END IF;
  SELECT COALESCE(sum((line->>'line_subtotal')::numeric),0),
         COALESCE(sum((line->>'tax_amount')::numeric),0),
         COALESCE(sum(CASE WHEN COALESCE((line->>'tax_amount')::numeric,0)>0 THEN (line->>'line_subtotal')::numeric ELSE 0 END),0),
         COALESCE(sum((line->>'line_total')::numeric),0)
    INTO v_subtotal,v_tax,v_taxable,v_total FROM jsonb_array_elements(v_final_lines) line;
  v_header:=p_invoice||jsonb_build_object('is_supplemental',v_is_supplemental,'is_copay',COALESCE(p_is_copay,false),
    'created_by',auth.uid(),'subtotal',v_subtotal,'taxable_amount',v_taxable,'vat_amount',v_tax,
    'total_amount',v_total,'amount_paid',0,'amount_due',v_total);
  IF p_client_key IS NOT NULL THEN v_header:=v_header||jsonb_build_object('client_key',p_client_key); END IF;
  IF v_existing.id IS NOT NULL THEN
    SELECT string_agg(format('%I = src.%I',a.attname,a.attname),',' ORDER BY a.attnum) INTO v_set
      FROM pg_attribute a WHERE a.attrelid='public.invoices'::regclass AND a.attnum>0 AND NOT a.attisdropped
        AND a.attgenerated='' AND a.attidentity='' AND a.attname NOT IN ('id','business_id','created_at','client_key') AND v_header ? a.attname;
    EXECUTE format('UPDATE public.invoices i SET %s FROM jsonb_populate_record(NULL::public.invoices,$1) src WHERE i.id=$2 AND i.business_id=$3 RETURNING i.*',v_set)
      INTO v_invoice USING v_header,v_existing.id,p_business_id;
    DELETE FROM public.invoice_lines WHERE business_id=p_business_id AND invoice_id=v_invoice.id;
    DELETE FROM public.healthcare_visit_billed_items WHERE business_id=p_business_id AND invoice_id=v_invoice.id;
  ELSE
    IF COALESCE(v_header->>'invoice_number','')='' OR (v_header->>'invoice_number') LIKE 'INV-OFFLINE-%' THEN
      v_header:=v_header||jsonb_build_object('invoice_number',public.reserve_next_document_number(p_business_id,'invoice'));
    END IF;
    SELECT string_agg(format('%I',a.attname),',' ORDER BY a.attnum),string_agg(format('src.%I',a.attname),',' ORDER BY a.attnum)
      INTO v_cols,v_vals FROM pg_attribute a WHERE a.attrelid='public.invoices'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND a.attgenerated='' AND a.attidentity='' AND v_header ? a.attname;
    EXECUTE format('INSERT INTO public.invoices (%s) SELECT %s FROM jsonb_populate_record(NULL::public.invoices,$1) src RETURNING *',v_cols,v_vals)
      INTO v_invoice USING v_header;
  END IF;
  SELECT jsonb_agg((line-'invoice_id'-'business_id'-'source_key'-'billing_category')||jsonb_build_object('business_id',p_business_id,'invoice_id',v_invoice.id))
    INTO v_lines_with_ids FROM jsonb_array_elements(v_final_lines) line;
  SELECT string_agg(format('%I',a.attname),',' ORDER BY a.attnum),string_agg(format('src.%I',a.attname),',' ORDER BY a.attnum)
    INTO v_line_cols,v_line_vals FROM pg_attribute a WHERE a.attrelid='public.invoice_lines'::regclass AND a.attnum>0 AND NOT a.attisdropped
      AND a.attgenerated='' AND a.attidentity='' AND EXISTS(SELECT 1 FROM jsonb_array_elements(v_lines_with_ids) line WHERE line ? a.attname);
  EXECUTE format('INSERT INTO public.invoice_lines (%s) SELECT %s FROM jsonb_populate_recordset(NULL::public.invoice_lines,$1) src',v_line_cols,v_line_vals) USING v_lines_with_ids;
  INSERT INTO public.healthcare_visit_billed_items(business_id,visit_id,invoice_id,source_key,is_copay)
  SELECT p_business_id,p_visit_id,v_invoice.id,line->>'source_key',COALESCE(p_is_copay,false)
    FROM jsonb_array_elements(v_final_lines) line;
  IF p_is_copay THEN
    UPDATE public.patient_visits SET copay_invoice_id=v_invoice.id,updated_at=now() WHERE id=p_visit_id AND business_id=p_business_id AND (copay_invoice_id IS NULL OR copay_invoice_id=v_invoice.id);
  ELSE
    UPDATE public.patient_visits SET invoice_id=COALESCE(invoice_id,v_invoice.id),updated_at=now() WHERE id=p_visit_id AND business_id=p_business_id;
  END IF;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  IF v_rows<>1 THEN RAISE EXCEPTION 'Visit invoice link was not saved.' USING ERRCODE='40001'; END IF;
  IF NOT p_is_copay AND v_visit.attending_doctor_id IS NOT NULL THEN
    SELECT * INTO v_contract FROM public.doctor_fee_contracts c WHERE c.business_id=p_business_id AND c.doctor_id=v_visit.attending_doctor_id AND c.is_active FOR UPDATE;
    IF FOUND THEN
      v_earned:=CASE v_contract.contract_type
        WHEN 'fixed' THEN v_contract.fixed_consultation_fee
        WHEN 'hybrid' THEN greatest(v_contract.fixed_consultation_fee,round(v_consult*v_contract.consultation_share_percent/100,2))
        ELSE round(v_consult*v_contract.consultation_share_percent/100,2) END
        +round((v_lab+v_radiology+v_procedure)*v_contract.lab_procedure_share_percent/100,2)
        +round(v_pharmacy*v_contract.pharmacy_share_percent/100,2);
      IF v_earned>0 THEN
        SELECT id INTO v_earning_id FROM public.doctor_fee_earnings WHERE business_id=p_business_id AND doctor_id=v_visit.attending_doctor_id AND visit_id=p_visit_id AND invoice_id=v_invoice.id FOR UPDATE;
        IF FOUND THEN
          UPDATE public.doctor_fee_earnings SET consultation_amount=v_consult,lab_amount=v_lab,pharmacy_amount=v_pharmacy,radiology_amount=v_radiology,
            procedure_amount=v_procedure,accommodation_amount=v_accommodation,earned_commission=v_earned
           WHERE id=v_earning_id AND business_id=p_business_id;
        ELSE
          INSERT INTO public.doctor_fee_earnings(business_id,doctor_id,visit_id,invoice_id,consultation_amount,lab_amount,pharmacy_amount,radiology_amount,procedure_amount,accommodation_amount,earned_commission,status)
          VALUES(p_business_id,v_visit.attending_doctor_id,p_visit_id,v_invoice.id,v_consult,v_lab,v_pharmacy,v_radiology,v_procedure,v_accommodation,v_earned,'pending');
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('invoice',to_jsonb(v_invoice),'lines',v_lines_with_ids,'is_supplemental',v_is_supplemental,
    'billed_source_keys',to_jsonb(v_source_keys));
END;
$function$;
REVOKE ALL ON FUNCTION public.create_visit_invoice(uuid,uuid,jsonb,jsonb,boolean,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_visit_invoice(uuid,uuid,jsonb,jsonb,boolean,uuid,jsonb) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- Create both payer invoices and the claim as one all-or-nothing transaction.
CREATE OR REPLACE FUNCTION public.create_insurance_visit_billing(
  p_business_id uuid,
  p_visit_id uuid,
  p_insurer_invoice jsonb,
  p_insurer_lines jsonb,
  p_copay_invoice jsonb DEFAULT NULL,
  p_copay_lines jsonb DEFAULT NULL,
  p_claim jsonb DEFAULT NULL,
  p_finalize_insurer boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_visit public.patient_visits%ROWTYPE;
  v_insurer jsonb;
  v_copay jsonb;
  v_finalized jsonb;
  v_claim jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_visit_id IS NULL THEN
    RAISE EXCEPTION 'Business and visit are required.' USING ERRCODE='22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id,'billing_station_write') THEN
    RAISE EXCEPTION 'Not authorised to create healthcare insurance billing.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=p_visit_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient visit not found.' USING ERRCODE='P0002'; END IF;
  IF v_visit.branch_id IS NULL OR NOT public.can_access_healthcare_branch(p_business_id,v_visit.branch_id)
     OR NOT public._hc_invoice_branch_write_allowed(p_business_id,p_visit_id,v_visit.branch_id) THEN
    RAISE EXCEPTION 'Not authorised to bill this visit branch.' USING ERRCODE='42501';
  END IF;
  IF p_insurer_invoice IS NULL OR jsonb_typeof(p_insurer_invoice)<>'object'
     OR p_insurer_lines IS NULL OR jsonb_typeof(p_insurer_lines)<>'array'
     OR p_claim IS NULL OR jsonb_typeof(p_claim)<>'object' THEN
    RAISE EXCEPTION 'Insurer invoice and claim payloads are required.' USING ERRCODE='22023';
  END IF;
  v_insurer:=public.create_visit_invoice(p_business_id,p_visit_id,p_insurer_invoice,p_insurer_lines,false,
      NULLIF(p_insurer_invoice->>'client_key','')::uuid,COALESCE(p_insurer_invoice->'commission_items','[]'::jsonb));
  IF COALESCE(p_finalize_insurer,true) THEN
    v_finalized:=public.finalize_visit_invoice(p_business_id,(v_insurer->'invoice'->>'id')::uuid);
    v_insurer:=v_insurer||jsonb_build_object('finalized',v_finalized);
  END IF;
  IF p_copay_invoice IS NOT NULL THEN
    IF jsonb_typeof(p_copay_invoice)<>'object' OR p_copay_lines IS NULL OR jsonb_typeof(p_copay_lines)<>'array' THEN
      RAISE EXCEPTION 'Co-pay invoice payload is malformed.' USING ERRCODE='22023';
    END IF;
    v_copay:=public.create_visit_invoice(p_business_id,p_visit_id,p_copay_invoice,p_copay_lines,true,
      NULLIF(p_copay_invoice->>'client_key','')::uuid,'[]'::jsonb);
  END IF;
  v_claim:=public.create_claim_for_visit(p_business_id,p_visit_id,
    (p_claim->>'patient_id')::uuid,(p_claim->>'provider_id')::uuid,
    (v_insurer->'invoice'->>'id')::uuid,
    CASE WHEN v_copay IS NULL THEN NULL ELSE (v_copay->'invoice'->>'id')::uuid END,
    p_claim->>'claim_number',p_claim->>'policy_number',p_claim->>'member_id',p_claim->>'pre_auth_code',
    (p_claim->>'total_bill_amount')::numeric,(p_claim->>'patient_copay_amount')::numeric,
    (p_claim->>'insurer_claim_amount')::numeric,p_claim->'items');
  RETURN jsonb_build_object('invoice',v_insurer,'copay_invoice',v_copay,'claim',v_claim);
END;
$function$;
REVOKE ALL ON FUNCTION public.create_insurance_visit_billing(uuid,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_insurance_visit_billing(uuid,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,boolean) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
