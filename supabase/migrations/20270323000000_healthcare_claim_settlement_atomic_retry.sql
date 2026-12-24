-- Atomic claim lifecycle: all status/settlement writes use locked commands.

BEGIN;

ALTER TABLE public.insurance_claims
  ADD COLUMN IF NOT EXISTS settlement_request_hash text;
ALTER TABLE public.insurance_claims
  DROP CONSTRAINT IF EXISTS insurance_claim_settlement_request_hash_check;
ALTER TABLE public.insurance_claims
  ADD CONSTRAINT insurance_claim_settlement_request_hash_check
  CHECK (settlement_request_hash IS NULL OR settlement_request_hash ~ '^[0-9a-f]{32}$');

CREATE OR REPLACE FUNCTION public.healthcare_claim_mutation_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'Insurance claims are changed only through authorized billing commands.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Insurance claims and their settlement history are retained and cannot be deleted.' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'insurance_claims' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.business_id IS DISTINCT FROM OLD.business_id
       OR NEW.visit_id IS DISTINCT FROM OLD.visit_id
       OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
       OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
       OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
       OR NEW.claim_number IS DISTINCT FROM OLD.claim_number THEN
      RAISE EXCEPTION 'Claim identity, tenant, visit, patient, provider, branch and number are immutable.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.healthcare_claim_mutation_guard() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_healthcare_claim_mutation_guard ON public.insurance_claims;
CREATE TRIGGER trg_healthcare_claim_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.insurance_claims
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_claim_mutation_guard();
DROP TRIGGER IF EXISTS trg_healthcare_claim_item_mutation_guard ON public.insurance_claim_items;
CREATE TRIGGER trg_healthcare_claim_item_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.insurance_claim_items
  FOR EACH ROW EXECUTE FUNCTION public.healthcare_claim_mutation_guard();

-- Remove broad FOR ALL claim policies. Claim creation, transitions and
-- settlement are SECURITY DEFINER commands; authenticated users retain scoped
-- read access only.
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='insurance_claims' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.insurance_claims', p.policyname);
  END LOOP;
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname='public' AND tablename='insurance_claim_items' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.insurance_claim_items', p.policyname);
  END LOOP;
END $$;
DROP POLICY IF EXISTS insurance_claims_select ON public.insurance_claims;
DROP POLICY IF EXISTS insurance_claim_items_select ON public.insurance_claim_items;
CREATE POLICY insurance_claims_select ON public.insurance_claims
  FOR SELECT TO authenticated
  USING (public.can_access_healthcare_station(business_id, 'billing_read')
         AND public.can_access_healthcare_branch(business_id, branch_id));
CREATE POLICY insurance_claim_items_select ON public.insurance_claim_items
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.insurance_claims ic
     WHERE ic.id = insurance_claim_items.claim_id
       AND ic.business_id = insurance_claim_items.business_id
       AND public.can_access_healthcare_station(ic.business_id, 'billing_read')
       AND public.can_access_healthcare_branch(ic.business_id, ic.branch_id)
  ));

CREATE OR REPLACE FUNCTION public.transition_insurance_claim_status(
  p_business_id uuid,
  p_claim_id uuid,
  p_status text,
  p_rejection_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_claim public.insurance_claims%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_rejection_reason, '')), '');
  v_allowed boolean := false;
BEGIN
  IF auth.uid() IS NULL OR p_business_id IS NULL OR p_claim_id IS NULL OR p_status IS NULL
     OR p_status NOT IN ('draft','submitted','under_review','approved','rejected','settled','disputed') THEN
    RAISE EXCEPTION 'Business, claim and a valid status are required.' USING ERRCODE = '22023';
  END IF;
  IF p_status = 'settled' THEN
    RAISE EXCEPTION 'Claims can be settled only through settle_insurance_claim.' USING ERRCODE = '42501';
  END IF;
  IF p_status = 'rejected' AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A rejection reason is required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'billing_station_write') THEN
    RAISE EXCEPTION 'Not authorized to transition insurance claims.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_claim FROM public.insurance_claims
   WHERE id = p_claim_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_claim.branch_id) THEN
    RAISE EXCEPTION 'Not authorized for this claim branch.' USING ERRCODE = '42501';
  END IF;
  IF v_claim.status = p_status THEN RETURN to_jsonb(v_claim); END IF;
  IF v_claim.status = 'settled' OR v_claim.status = 'rejected' THEN
    RAISE EXCEPTION 'A settled or rejected claim is terminal.' USING ERRCODE = '23514';
  END IF;
  v_allowed := CASE v_claim.status
    WHEN 'draft' THEN p_status = 'submitted'
    WHEN 'submitted' THEN p_status IN ('under_review','approved','rejected','disputed')
    WHEN 'under_review' THEN p_status IN ('approved','rejected','disputed')
    WHEN 'approved' THEN p_status IN ('rejected','disputed')
    WHEN 'disputed' THEN p_status IN ('under_review','approved','rejected')
    ELSE false
  END;
  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Invalid claim status transition from % to %.', v_claim.status, p_status USING ERRCODE = '23514';
  END IF;
  UPDATE public.insurance_claims
     SET status = p_status,
         rejection_reason = CASE WHEN p_status = 'rejected' THEN v_reason ELSE NULL END,
         submission_date = CASE WHEN p_status = 'submitted' THEN COALESCE(submission_date, CURRENT_DATE) ELSE submission_date END,
         updated_at = now()
   WHERE id = p_claim_id AND business_id = p_business_id
   RETURNING * INTO v_claim;
  RETURN to_jsonb(v_claim);
END;
$function$;
REVOKE ALL ON FUNCTION public.transition_insurance_claim_status(uuid,uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transition_insurance_claim_status(uuid,uuid,text,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.settle_insurance_claim(
  p_business_id uuid,
  p_claim_id uuid,
  p_settled_amount numeric,
  p_remittance_reference text,
  p_disallowance_reason text DEFAULT NULL,
  p_receivable_account_id uuid DEFAULT NULL,
  p_deposit_account_id uuid DEFAULT NULL,
  p_write_off_account_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_claim public.insurance_claims%ROWTYPE;
  v_provider public.insurance_providers%ROWTYPE;
  v_visit public.patient_visits%ROWTYPE;
  v_inv public.invoices%ROWTYPE;
  v_claim_amt numeric(14,2);
  v_settled numeric(14,2);
  v_disallowance numeric(14,2);
  v_receivable_id uuid;
  v_deposit_id uuid;
  v_write_off_id uuid;
  v_invoice_id uuid;
  v_currency text;
  v_lines jsonb := '[]'::jsonb;
  v_journal_id uuid;
  v_new_paid numeric(14,2);
  v_new_due numeric(14,2);
  v_new_inv_status public.invoice_status;
  v_reason text := NULLIF(btrim(COALESCE(p_disallowance_reason,'')), '');
  v_reference text := NULLIF(btrim(COALESCE(p_remittance_reference,'')), '');
  v_request_hash text;
  v_request jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Authentication required to settle an insurance claim.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_claim_id IS NULL OR p_settled_amount IS NULL OR v_reference IS NULL
     OR p_settled_amount::text IN ('NaN','Infinity','-Infinity') THEN
    RAISE EXCEPTION 'Business, claim, finite settled amount and remittance reference are required.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.can_access_healthcare_station(p_business_id, 'billing_station_write') THEN
    RAISE EXCEPTION 'Not authorized to settle insurance claims for this business.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_claim FROM public.insurance_claims
   WHERE id = p_claim_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim not found.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.can_access_healthcare_branch(p_business_id, v_claim.branch_id) THEN
    RAISE EXCEPTION 'Not authorized to settle a claim outside your healthcare branch.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_provider FROM public.insurance_providers
   WHERE id = v_claim.provider_id AND business_id = p_business_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim payer not found for this business.' USING ERRCODE = '23503'; END IF;

  v_claim_amt := round(COALESCE(v_claim.insurer_claim_amount,0),2);
  v_settled := round(p_settled_amount,2);
  IF v_settled < 0 OR v_settled > v_claim_amt THEN
    RAISE EXCEPTION 'Settlement must be between zero and the insurer claim amount.' USING ERRCODE = '22023';
  END IF;
  v_disallowance := round(v_claim_amt-v_settled,2);
  IF v_disallowance > 0 AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required for the disallowed amount.' USING ERRCODE = '22023';
  END IF;

  v_receivable_id := COALESCE(p_receivable_account_id,v_provider.receivable_account_id);
  v_deposit_id := COALESCE(p_deposit_account_id,v_provider.settlement_account_id);
  v_write_off_id := COALESCE(p_write_off_account_id,v_provider.write_off_account_id);
  IF v_claim_amt > 0 AND (v_receivable_id IS NULL OR v_deposit_id IS NULL) THEN
    RAISE EXCEPTION 'Settlement requires configured receivable and deposit accounts.' USING ERRCODE = '23514';
  END IF;
  IF v_disallowance > 0 AND v_write_off_id IS NULL THEN
    RAISE EXCEPTION 'Settlement requires a write-off account for the disallowed amount.' USING ERRCODE = '23514';
  END IF;
  IF (v_receivable_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.accounts a WHERE a.id=v_receivable_id AND a.business_id=p_business_id
          AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL))
     OR (v_deposit_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.accounts a WHERE a.id=v_deposit_id AND a.business_id=p_business_id
          AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL))
     OR (v_write_off_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.accounts a WHERE a.id=v_write_off_id AND a.business_id=p_business_id
          AND a.is_active IS TRUE AND a.is_group IS FALSE AND a.deleted_at IS NULL)) THEN
    RAISE EXCEPTION 'Settlement accounts must be active, posting accounts in this business.' USING ERRCODE = '23503';
  END IF;

  v_request := jsonb_build_object(
    'settled_amount',v_settled,
    'remittance_reference',v_reference,
    'disallowance_reason',v_reason,
    'receivable_account_id',v_receivable_id,
    'deposit_account_id',v_deposit_id,
    'write_off_account_id',v_write_off_id
  );
  v_request_hash := md5(v_request::text);
  IF v_claim.status = 'settled' THEN
    IF v_claim.settlement_request_hash IS NOT NULL AND v_claim.settlement_request_hash = v_request_hash THEN
      RETURN jsonb_build_object(
        'claim_id',p_claim_id,'invoice_id',v_claim.invoice_id,'status','settled',
        'settled_amount',v_claim.settled_amount,'disallowance_amount',v_claim.disallowance_amount,
        'settlement_journal_entry_id',v_claim.settlement_journal_entry_id,'idempotent',true
      );
    END IF;
    RAISE EXCEPTION 'Claim was already settled with a different request; changed-input retry refused.' USING ERRCODE = '23514';
  END IF;
  IF v_claim.status NOT IN ('approved','disputed') THEN
    RAISE EXCEPTION 'Only an approved or disputed claim can be settled.' USING ERRCODE = '23514';
  END IF;

  -- Lock the linked visit before resolving its invoice. The invoice row and
  -- claim are changed below in this same transaction.
  SELECT * INTO v_visit FROM public.patient_visits
   WHERE id=v_claim.visit_id AND business_id=p_business_id FOR UPDATE;
  IF NOT FOUND OR v_visit.patient_id IS DISTINCT FROM v_claim.patient_id
     OR v_visit.branch_id IS DISTINCT FROM v_claim.branch_id THEN
    RAISE EXCEPTION 'Claim visit, patient or branch linkage is inconsistent.' USING ERRCODE = '23514';
  END IF;
  v_invoice_id := COALESCE(v_claim.invoice_id,v_visit.invoice_id);
  IF v_invoice_id IS NOT NULL THEN
    SELECT * INTO v_inv FROM public.invoices
     WHERE id=v_invoice_id AND business_id=p_business_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Linked claim invoice not found.' USING ERRCODE = '23503'; END IF;
    IF v_inv.visit_id IS DISTINCT FROM v_claim.visit_id OR v_inv.branch_id IS DISTINCT FROM v_claim.branch_id THEN
      RAISE EXCEPTION 'Claim invoice must belong to the same visit and branch.' USING ERRCODE = '23514';
    END IF;
    IF v_inv.status::text IN ('void','credit_note') THEN
      RAISE EXCEPTION 'A void or credit-note invoice cannot be settled as an insurance claim.' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF v_claim_amt > 0 THEN
    IF v_settled > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account_id',v_deposit_id,'is_debit',true,'amount',v_settled,'amount_base',v_settled,
        'description','Insurance remittance ' || v_claim.claim_number));
    END IF;
    IF v_disallowance > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account_id',v_write_off_id,'is_debit',true,'amount',v_disallowance,'amount_base',v_disallowance,
        'description','Claim disallowance ' || v_claim.claim_number));
    END IF;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account_id',v_receivable_id,'is_debit',false,'amount',v_claim_amt,'amount_base',v_claim_amt,
      'description','Clear insurance receivable ' || v_claim.claim_number));
    SELECT COALESCE(NULLIF(b.base_currency,''),'MWK') INTO v_currency
      FROM public.businesses b WHERE b.id=p_business_id;
    v_journal_id := public._ledgr_post_entry_keyed(
      p_business_id,'insurance-claim-settlement:' || p_claim_id::text,CURRENT_DATE,
      'Insurance claim settlement ' || v_claim.claim_number,'insurance_claim',p_claim_id::text,
      COALESCE(v_currency,'MWK'),1,NULL,NULL,v_lines);
    IF v_journal_id IS NULL THEN RAISE EXCEPTION 'Settlement journal was not posted.' USING ERRCODE = '23514'; END IF;
  END IF;

  UPDATE public.insurance_claims
     SET invoice_id=COALESCE(invoice_id,v_invoice_id),
         settled_amount=v_settled,
         approved_amount=v_settled,
         disallowance_amount=GREATEST(0,v_disallowance),
         remittance_reference=v_reference,
         rejection_reason=CASE WHEN v_disallowance>0 THEN v_reason ELSE NULL END,
         status='settled',
         settlement_date=CURRENT_DATE,
         settlement_journal_entry_id=v_journal_id,
         settlement_request_hash=v_request_hash,
         updated_at=now()
   WHERE id=p_claim_id AND business_id=p_business_id;

  IF v_invoice_id IS NOT NULL THEN
    v_new_paid := LEAST(round(COALESCE(v_inv.total_amount,0),2),
      round(COALESCE(v_inv.amount_paid,0)+v_settled+v_disallowance,2));
    v_new_due := GREATEST(0,round(COALESCE(v_inv.total_amount,0)-v_new_paid,2));
    v_new_inv_status := CASE
      WHEN v_new_due<=0 AND round(COALESCE(v_inv.total_amount,0),2)>0 THEN 'paid'::public.invoice_status
      WHEN v_new_paid>0 THEN 'partially_paid'::public.invoice_status
      ELSE v_inv.status
    END;
    UPDATE public.invoices SET amount_paid=v_new_paid,status=v_new_inv_status,updated_at=now()
     WHERE id=v_invoice_id AND business_id=p_business_id;
  END IF;

  RETURN jsonb_build_object(
    'claim_id',p_claim_id,'invoice_id',v_invoice_id,'status','settled',
    'settled_amount',v_settled,'disallowance_amount',GREATEST(0,v_disallowance),
    'settlement_journal_entry_id',v_journal_id,'idempotent',false
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.settle_insurance_claim(uuid,uuid,numeric,text,text,uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_insurance_claim(uuid,uuid,numeric,text,text,uuid,uuid,uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
