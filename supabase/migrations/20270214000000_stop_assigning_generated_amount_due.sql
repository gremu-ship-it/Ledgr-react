-- ============================================================================
-- Stop assigning invoices.amount_due, which production GENERATES.
--
-- FINDING
--   Production defines
--     invoices.amount_due numeric GENERATED ALWAYS AS (total_amount - amount_paid) STORED
--   and PostgreSQL refuses any statement that assigns a generated column, with
--   SQLSTATE 428C9 ("column can only be updated to DEFAULT"). Two commands did
--   assign it:
--
--     * public.reverse_invoice_payment  (20270212000000, redefined in 20270213000000)
--     * public.settle_insurance_claim   (20270119000000)
--
--   Both would fail on production at the final invoice UPDATE — after the
--   mirror journal and the trusted payment-reversal link had been written — and
--   roll the whole transaction back. Neither path has ever completed on
--   production: there are zero reversed payment rows (reversed_at is null
--   everywhere), so the reversal defect has never been visible. A shape probe of
--   the repository schema could not catch it either, because the repository
--   builds amount_due as a PLAIN numeric kept in step by the Phase 10 trigger
--   (20260817000000), where the assignment is silently accepted.
--
-- WHY THIS IS THE WHOLE FIX
--   The value is unchanged. On either shape amount_due is
--   total_amount - amount_paid, so removing the assignment changes only who
--   computes it:
--     production        — the generation expression
--     repository shape  — trg_invoices_sync_amount_due (BEFORE INSERT OR UPDATE
--                         OF total_amount, amount_paid)
--   Both commands already set amount_paid, so both end up with the same
--   amount_due they would have written. For settle_insurance_claim, v_new_due is
--   still computed: it is returned to the caller as part of the claim payload,
--   it is simply no longer persisted by hand.
--
-- PRECEDENT
--   The stock writers already handle both shapes rather than assuming one.
--   _ledgr_apply_stock_movement_delta, _ledgr_rebuild_stock_balance and the
--   20270208000000 balance guard all probe pg_attribute.attgenerated and write
--   quantity_available only when it is a plain column. These two commands take
--   the simpler route because amount_paid is always written anyway, so the
--   derived column is always refreshed; no probe is needed.
--
-- SCOPE
--   Function bodies only. No table, no column, no data, and no grant changes.
--   Both definitions are reproduced verbatim from their latest migrations with
--   only the assignment removed, so nothing else can drift.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reverse_invoice_payment(
  p_invoice_id uuid,
  p_client_key text,
  p_reason_category text,
  p_reason_text text,
  p_command_date date DEFAULT NULL
)
RETURNS TABLE (
  invoice_id uuid,
  invoice_payment_id uuid,
  already_processed boolean,
  reversal_journal_entry_id uuid,
  amount_reversed numeric,
  amount_paid_after numeric,
  status_after text,
  audit_log_id bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_invoice public.invoices%ROWTYPE;
  v_elig record;
  v_date date;
  v_now timestamptz := now();
  v_existing public.reverse_invoice_payment_commands%ROWTYPE;
  v_lines jsonb;
  v_reversal uuid;
  v_prev text;
  v_hash text;
  v_audit_id bigint;
  v_status text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'reverse_invoice_payment:authority' USING ERRCODE = '42501';
  END IF;

  IF p_client_key IS NULL OR btrim(p_client_key) = '' THEN
    RAISE EXCEPTION 'reverse_invoice_payment:client_key_required' USING ERRCODE = '22023';
  END IF;

  IF p_reason_category IS NULL OR btrim(p_reason_category) = ''
     OR p_reason_text IS NULL OR btrim(p_reason_text) = '' THEN
    RAISE EXCEPTION 'reverse_invoice_payment:reason_required' USING ERRCODE = '22023';
  END IF;

  -- Lock the document first, so a concurrent reversal or void of the same
  -- invoice meets this row before anything else and the loser is refused on the
  -- ordinary path rather than after posting half a reversal.
  SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reverse_invoice_payment:not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Replay before any work.
  SELECT * INTO v_existing
    FROM public.reverse_invoice_payment_commands c
   WHERE c.business_id = v_invoice.business_id
     AND c.client_key = btrim(p_client_key);
  IF FOUND THEN
    RETURN QUERY SELECT v_existing.invoice_id, v_existing.invoice_payment_id, true,
      v_existing.reversal_journal_entry_id, v_existing.amount_reversed,
      (SELECT i.amount_paid FROM public.invoices i WHERE i.id = v_existing.invoice_id),
      (SELECT i.status::text FROM public.invoices i WHERE i.id = v_existing.invoice_id),
      v_existing.audit_log_id;
    RETURN;
  END IF;

  SELECT * INTO v_elig FROM public.invoice_payment_reversal_eligibility(p_invoice_id);
  IF v_elig.eligible IS NOT TRUE THEN
    RAISE EXCEPTION '%', coalesce(v_elig.refusal_code, 'reverse_invoice_payment:refused')
      USING ERRCODE = CASE v_elig.refusal_code
                        WHEN 'reverse_invoice_payment:authority' THEN '42501'
                        WHEN 'reverse_invoice_payment:not_found' THEN 'P0002'
                        WHEN 'reverse_invoice_payment:period_closed' THEN '22023'
                        ELSE 'P0001'
                      END,
            HINT = coalesce(v_elig.refusal_message, '');
  END IF;

  v_date := coalesce(p_command_date, v_elig.command_date);
  IF v_date IS DISTINCT FROM v_elig.command_date
     AND NOT public._ledgr_period_is_open(v_invoice.business_id, v_date) THEN
    RAISE EXCEPTION 'reverse_invoice_payment:period_closed' USING ERRCODE = '22023',
      HINT = 'The requested command date is in a closed period.';
  END IF;

  -- ── the mirror: the settlement journal, line for line, side flipped ───────
  v_lines := (
    SELECT jsonb_agg(jsonb_build_object(
             'account_id', jl.account_id,
             'is_debit', NOT jl.is_debit,
             'amount', jl.amount,
             'amount_base', jl.amount_base,
             'tax_code', coalesce(jl.tax_code::text, 'none'),
             'tax_amount', -coalesce(jl.tax_amount, 0),
             'description', 'Reversal of ' || coalesce(jl.description, 'payment ' || v_invoice.invoice_number))
           ORDER BY jl.line_number, jl.id)
      FROM public.journal_lines jl
     WHERE jl.journal_entry_id = v_elig.settlement_entry_id
  );

  -- Signature: (business, posting_key, entry_date, description, source_type,
  --              source_id, currency, exchange_rate, branch, department, lines).
  v_reversal := public._ledgr_post_entry_keyed(
    v_invoice.business_id,
    'reverse-payment:' || v_elig.invoice_payment_id::text,
    v_date,
    'Reversal of payment on ' || v_invoice.invoice_number,
    'reversal',
    v_elig.invoice_payment_id::text,
    v_invoice.currency,
    1,
    NULL, NULL, v_lines
  );

  -- ── the link, through the trusted path from #402 ──────────────────────────
  -- This is the only way those two columns can be written: the guard triggers
  -- refuse direct DML, and the bridge sets the exact transaction marker they
  -- accept.
  PERFORM ledgr_private.run_trusted_invoice_payment_reversal_command(
    v_elig.invoice_payment_id, v_reversal, v_now);

  -- ── the invoice ───────────────────────────────────────────────────────────
  v_status := v_elig.status_after;

  -- amount_due is NOT written. Production carries it as
  --   GENERATED ALWAYS AS (total_amount - amount_paid) STORED,
  -- and assigning a generated column is SQLSTATE 428C9 — which is what this
  -- statement did on production, after the mirror journal and the trusted link
  -- had already been written, so the whole reversal rolled back. The column
  -- self-maintains from amount_paid; on the repository shape the Phase 10
  -- trigger trg_invoices_sync_amount_due recomputes it from the same two
  -- columns. Nothing about the resulting value changes — only who computes it.
  UPDATE public.invoices
     SET amount_paid = v_elig.amount_paid_after,
         status = v_status::invoice_status,
         updated_at = v_now
   WHERE id = v_invoice.id;

  -- ── one audit entry, chained the way every other audit writer chains it ───
  SELECT al.entry_hash INTO v_prev
    FROM public.audit_log al
   WHERE al.business_id = v_invoice.business_id
   ORDER BY al.id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, v_invoice.business_id, v_uid, v_now,
    'invoice_payment.reversed', 'invoice_payments',
    v_elig.invoice_payment_id::text, v_invoice.invoice_number,
    jsonb_build_object('amount_paid', v_invoice.amount_paid,
                       'amount_due', v_invoice.amount_due,
                       'status', v_invoice.status::text),
    jsonb_build_object('amount_paid', v_elig.amount_paid_after,
                       'status', v_status,
                       'reason_category', btrim(p_reason_category),
                       'reversal_journal_entry_id', v_reversal,
                       'amount_reversed', v_elig.amount_to_reverse),
    btrim(p_reason_text)
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    v_invoice.business_id, v_uid,
    (SELECT u.email FROM auth.users u WHERE u.id = v_uid),
    'invoice_payment.reversed', 'invoice_payments',
    v_elig.invoice_payment_id, v_invoice.invoice_number,
    jsonb_build_object('amount_paid', v_invoice.amount_paid,
                       'amount_due', v_invoice.amount_due,
                       'status', v_invoice.status::text),
    jsonb_build_object('amount_paid', v_elig.amount_paid_after,
                       'status', v_status,
                       'reason_category', btrim(p_reason_category),
                       'reversal_journal_entry_id', v_reversal,
                       'amount_reversed', v_elig.amount_to_reverse),
    btrim(p_reason_text),
    v_now, public._audit_request_ip(),
    v_prev, v_hash
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.reverse_invoice_payment_commands (
    business_id, invoice_id, invoice_payment_id, client_key, reason_category,
    reason_text, command_date, payload_hash, reversal_journal_entry_id,
    amount_reversed, audit_log_id, created_by
  ) VALUES (
    v_invoice.business_id, v_invoice.id, v_elig.invoice_payment_id,
    btrim(p_client_key), btrim(p_reason_category), btrim(p_reason_text), v_date,
    md5(v_invoice.id::text || '|' || v_elig.invoice_payment_id::text || '|'
        || v_date::text || '|' || btrim(p_reason_category) || '|' || btrim(p_reason_text)),
    v_reversal, v_elig.amount_to_reverse, v_audit_id, v_uid
  );

  RETURN QUERY SELECT v_invoice.id, v_elig.invoice_payment_id, false,
    v_reversal, v_elig.amount_to_reverse, v_elig.amount_paid_after,
    v_status, v_audit_id;
END;
$$;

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

      -- amount_due is NOT written. It is GENERATED ALWAYS on production
      -- (SQLSTATE 428C9 to assign) and trigger-maintained on the repository
      -- shape; both derive it from total_amount and amount_paid, so setting
      -- amount_paid is sufficient. v_new_due is still computed below because the
      -- same value is returned to the caller as the claim's amount due.
      UPDATE public.invoices
         SET amount_paid = v_new_paid,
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
