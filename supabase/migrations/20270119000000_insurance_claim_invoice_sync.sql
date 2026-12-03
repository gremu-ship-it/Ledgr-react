-- WP-10: Ensure submitted insurance claims stay linked to their visit/insurer
-- AR invoice (tie-out) and settle_insurance_claim atomically posts the
-- settlement journal, marks the claim settled, and updates claim.invoice_id.

-- 1. Backfill invoice_id on existing insurance claims when the visit already
--    carries an active primary invoice.
UPDATE public.insurance_claims AS ic
   SET invoice_id = COALESCE(
         pv.invoice_id,
         (
           SELECT inv.id
             FROM public.invoices AS inv
            WHERE inv.business_id = ic.business_id
              AND inv.visit_id = ic.visit_id
              AND inv.is_copay = false
              AND inv.deleted_at IS NULL
              AND inv.status::text NOT IN ('void', 'credit_note')
            ORDER BY inv.created_at ASC
            LIMIT 1
         )
       ),
       updated_at = now()
  FROM public.patient_visits AS pv
 WHERE pv.id = ic.visit_id
   AND pv.business_id = ic.business_id
   AND ic.invoice_id IS NULL
   AND COALESCE(
         pv.invoice_id,
         (
           SELECT inv.id
             FROM public.invoices AS inv
            WHERE inv.business_id = ic.business_id
              AND inv.visit_id = ic.visit_id
              AND inv.is_copay = false
              AND inv.deleted_at IS NULL
              AND inv.status::text NOT IN ('void', 'credit_note')
            ORDER BY inv.created_at ASC
            LIMIT 1
         )
       ) IS NOT NULL;

-- 2. Auto-link invoice_id on insert/update when a claim omits it but the visit
--    already has a primary AR invoice, and validate tenant ownership.
CREATE OR REPLACE FUNCTION public._ledgr_insurance_claim_link_invoice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_invoice_id uuid;
BEGIN
  IF NEW.invoice_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.invoices AS inv
       WHERE inv.id = NEW.invoice_id
         AND inv.business_id = NEW.business_id
         AND inv.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Insurance claim invoice % does not belong to business %.',
        NEW.invoice_id, NEW.business_id
        USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.visit_id IS NOT NULL THEN
    SELECT pv.invoice_id
      INTO v_invoice_id
      FROM public.patient_visits AS pv
     WHERE pv.id = NEW.visit_id
       AND pv.business_id = NEW.business_id;

    IF v_invoice_id IS NULL THEN
      SELECT inv.id
        INTO v_invoice_id
        FROM public.invoices AS inv
       WHERE inv.business_id = NEW.business_id
         AND inv.visit_id = NEW.visit_id
         AND inv.is_copay = false
         AND inv.deleted_at IS NULL
         AND inv.status::text NOT IN ('void', 'credit_note')
       ORDER BY inv.created_at ASC
       LIMIT 1;
    END IF;

    IF v_invoice_id IS NOT NULL THEN
      NEW.invoice_id := v_invoice_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_insurance_claims_link_invoice ON public.insurance_claims;
CREATE TRIGGER trg_insurance_claims_link_invoice
  BEFORE INSERT OR UPDATE OF invoice_id, visit_id, status
  ON public.insurance_claims
  FOR EACH ROW
  EXECUTE FUNCTION public._ledgr_insurance_claim_link_invoice();

-- 3. Atomic insurance claim settlement RPC:
--    - Enforces billing_station_write or financial write authority
--    - Posts balanced settlement journal idempotently via _ledgr_post_entry_keyed
--    - Marks insurance_claims settled
--    - Synchronises claim.invoice_id (amount_paid, amount_due, status)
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
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_claim public.insurance_claims%rowtype;
  v_provider public.insurance_providers%rowtype;
  v_settled numeric;
  v_claim_amt numeric;
  v_disallowance numeric;
  v_receivable_id uuid;
  v_deposit_id uuid;
  v_write_off_id uuid;
  v_currency text;
  v_lines jsonb := '[]'::jsonb;
  v_journal_id uuid;
  v_invoice_id uuid;
  v_inv public.invoices%rowtype;
  v_inv_paid_delta numeric;
  v_new_paid numeric;
  v_new_due numeric;
  v_new_inv_status public.invoice_status;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Authentication required to settle an insurance claim.' USING ERRCODE = '42501';
  END IF;

  IF p_business_id IS NULL OR p_claim_id IS NULL THEN
    RAISE EXCEPTION 'Business and claim ids are required.' USING ERRCODE = '22023';
  END IF;

  IF NOT (
    public.can_access_healthcare_station(p_business_id, 'billing_station_write')
    OR public.can_write_financial_data(p_business_id)
  ) THEN
    RAISE EXCEPTION 'Not authorised to settle insurance claims for this business.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_claim
    FROM public.insurance_claims
   WHERE id = p_claim_id
     AND business_id = p_business_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Claim not found.' USING ERRCODE = '22023';
  END IF;

  IF v_claim.status = 'settled' THEN
    RAISE EXCEPTION 'This claim has already been settled.' USING ERRCODE = '22023';
  END IF;

  v_claim_amt := round(COALESCE(v_claim.insurer_claim_amount, 0), 2);
  v_settled := round(COALESCE(p_settled_amount, 0), 2);

  IF v_settled < 0 THEN
    RAISE EXCEPTION 'A settlement cannot be negative.' USING ERRCODE = '22023';
  END IF;

  IF v_settled > v_claim_amt THEN
    RAISE EXCEPTION 'The settled amount cannot exceed the insurer claim.' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(btrim(COALESCE(p_remittance_reference, '')), '') IS NULL THEN
    RAISE EXCEPTION 'A remittance reference is required.' USING ERRCODE = '22023';
  END IF;

  v_disallowance := round(v_claim_amt - v_settled, 2);

  SELECT *
    INTO v_provider
    FROM public.insurance_providers
   WHERE id = v_claim.provider_id
     AND business_id = p_business_id;

  v_receivable_id := COALESCE(p_receivable_account_id, v_provider.receivable_account_id);
  v_deposit_id := COALESCE(p_deposit_account_id, v_provider.settlement_account_id);
  v_write_off_id := COALESCE(p_write_off_account_id, v_provider.write_off_account_id);

  IF v_receivable_id IS NOT NULL AND v_deposit_id IS NOT NULL THEN
    IF v_disallowance > 0 AND v_write_off_id IS NULL THEN
      RAISE EXCEPTION 'Select a write-off account for the disallowed amount.' USING ERRCODE = '22023';
    END IF;

    IF v_settled > 0 THEN
      v_lines := v_lines || jsonb_build_object(
        'account_id', v_deposit_id,
        'is_debit', true,
        'amount', v_settled,
        'amount_base', v_settled,
        'description', 'Insurance remittance ' || v_claim.claim_number
      );
    END IF;

    IF v_disallowance > 0 THEN
      v_lines := v_lines || jsonb_build_object(
        'account_id', v_write_off_id,
        'is_debit', true,
        'amount', v_disallowance,
        'amount_base', v_disallowance,
        'description', 'Claim disallowance ' || v_claim.claim_number
      );
    END IF;

    IF v_claim_amt > 0 THEN
      v_lines := v_lines || jsonb_build_object(
        'account_id', v_receivable_id,
        'is_debit', false,
        'amount', v_claim_amt,
        'amount_base', v_claim_amt,
        'description', 'Clear insurance receivable ' || v_claim.claim_number
      );
    END IF;

    IF jsonb_array_length(v_lines) >= 2 THEN
      SELECT COALESCE(NULLIF(b.base_currency, ''), 'MWK')
        INTO v_currency
        FROM public.businesses AS b
       WHERE b.id = p_business_id;

      v_journal_id := public._ledgr_post_entry_keyed(
        p_business_id,
        'insurance-claim-settlement:' || p_claim_id::text,
        current_date,
        'Insurance claim settlement ' || v_claim.claim_number,
        'insurance_claim',
        p_claim_id::text,
        COALESCE(v_currency, 'MWK'),
        1,
        NULL,
        NULL,
        v_lines
      );
    END IF;
  END IF;

  v_invoice_id := v_claim.invoice_id;
  IF v_invoice_id IS NULL AND v_claim.visit_id IS NOT NULL THEN
    SELECT pv.invoice_id
      INTO v_invoice_id
      FROM public.patient_visits AS pv
     WHERE pv.id = v_claim.visit_id
       AND pv.business_id = p_business_id;
  END IF;

  UPDATE public.insurance_claims
     SET invoice_id = COALESCE(invoice_id, v_invoice_id),
         settled_amount = v_settled,
         approved_amount = v_settled,
         disallowance_amount = GREATEST(0, v_disallowance),
         remittance_reference = btrim(p_remittance_reference),
         rejection_reason = CASE WHEN v_disallowance > 0 THEN p_disallowance_reason ELSE NULL END,
         status = 'settled',
         settlement_date = current_date,
         settlement_journal_entry_id = COALESCE(v_journal_id, settlement_journal_entry_id),
         updated_at = now()
   WHERE id = p_claim_id
     AND business_id = p_business_id;

  IF v_invoice_id IS NOT NULL THEN
    SELECT *
      INTO v_inv
      FROM public.invoices
     WHERE id = v_invoice_id
       AND business_id = p_business_id
       AND deleted_at IS NULL
     FOR UPDATE;

    IF FOUND AND v_inv.status::text NOT IN ('void', 'credit_note') THEN
      v_inv_paid_delta := round(v_settled + GREATEST(0, v_disallowance), 2);
      v_new_paid := LEAST(
        round(COALESCE(v_inv.total_amount, 0), 2),
        round(COALESCE(v_inv.amount_paid, 0) + v_inv_paid_delta, 2)
      );
      v_new_due := GREATEST(0, round(COALESCE(v_inv.total_amount, 0) - v_new_paid, 2));
      v_new_inv_status := CASE
        WHEN v_new_due <= 0 AND round(COALESCE(v_inv.total_amount, 0), 2) > 0 THEN 'paid'::public.invoice_status
        WHEN v_new_paid > 0 THEN 'partially_paid'::public.invoice_status
        ELSE v_inv.status
      END;

      UPDATE public.invoices
         SET amount_paid = v_new_paid,
             amount_due = v_new_due,
             status = v_new_inv_status,
             updated_at = now()
       WHERE id = v_invoice_id
         AND business_id = p_business_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'claim_id', p_claim_id,
    'invoice_id', v_invoice_id,
    'status', 'settled',
    'settled_amount', v_settled,
    'disallowance_amount', GREATEST(0, v_disallowance),
    'settlement_journal_entry_id', v_journal_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_insurance_claim(uuid, uuid, numeric, text, text, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_insurance_claim(uuid, uuid, numeric, text, text, uuid, uuid, uuid) TO authenticated;
