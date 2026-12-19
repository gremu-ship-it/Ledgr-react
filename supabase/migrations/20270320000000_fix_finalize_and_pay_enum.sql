-- Forward repair: invoice_status has no 'cancelled' value; void/cancelled
-- lifecycle states are represented by void and credit_note in this enum.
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
         AND other_invoice.status NOT IN ('void', 'credit_note')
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
