-- ============================================================================
-- 20270121000000_healthcare_atomic_invoice_finalize_and_pay.sql
-- WP-05 (DEF-04a + DEF-04a-RPC):
--   1. public.finalize_visit_invoice(p_business_id uuid, p_invoice_id uuid):
--      Locks the invoice, enforces billing_write + sales + branch + business
--      write authority, posts the balanced AR journal entry (Dr 1131 Debtors /
--      Cr Revenue per line department/account + optional discount 4130 & VAT 2121)
--      idempotently under posting_key = 'invoice:' || id || ':sale', and marks
--      the invoice 'sent' in ONE atomic transaction. trg_aa_period_lock rolls
--      everything back if the invoice issue_date falls in a closed period.
--   2. public.finalize_and_pay_visit_invoice(p_business_id uuid, p_visit_id uuid,
--      p_invoice_id uuid, p_payment jsonb, p_client_key uuid,
--      p_mark_visit_completed boolean):
--      Wraps finalize_visit_invoice + record_invoice_payment + optional
--      patient_visits stage='completed' transition in ONE atomic transaction so
--      no partial 'sent' invoice, missing AR GL, or orphaned payment can commit.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.finalize_visit_invoice(
  p_business_id uuid,
  p_invoice_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_inv public.invoices%ROWTYPE;
  v_posting_key text;
  v_entry_id uuid;
  v_debtors uuid;
  v_revenue uuid;
  v_discount_acc uuid;
  v_vat_payable uuid;
  v_rate numeric;
  v_currency text;
  v_doc_label text;
  v_is_credit_note boolean;
  v_total numeric;
  v_total_base numeric;
  v_subtotal numeric;
  v_subtotal_base numeric;
  v_discount numeric;
  v_discount_base numeric;
  v_gross_subtotal numeric;
  v_gross_base numeric;
  v_vat numeric;
  v_vat_base numeric;
  v_has_line_depts boolean := false;
  v_line_sum numeric := 0;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_line_no integer := 0;
  v_debits numeric := 0;
  v_credits numeric := 0;
  v_grp record;
  v_source_id_type text;
  v_source_uuid uuid;
  v_source_text text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required to finalize an invoice.' USING ERRCODE = '42501';
  END IF;
  IF p_business_id IS NULL OR p_invoice_id IS NULL THEN
    RAISE EXCEPTION 'Business and invoice IDs are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_inv
    FROM public.invoices
   WHERE id = p_invoice_id
     AND business_id = p_business_id
     AND deleted_at IS NULL
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found or you lack permission to finalize it.' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    public.can_access_healthcare_station(v_inv.business_id, 'billing_write')
    AND public.can_write_sales_data(v_inv.business_id)
    AND public.can_access_branch(v_inv.business_id, v_inv.branch_id)
    AND public.can_write_business_data(v_inv.business_id)
  ) THEN
    RAISE EXCEPTION 'Not authorised to finalize healthcare invoices for this business.'
      USING ERRCODE = '42501';
  END IF;

  IF v_inv.status::text IN ('void', 'credit_note') THEN
    RAISE EXCEPTION 'Cannot finalize a % invoice.', v_inv.status USING ERRCODE = '23514';
  END IF;

  v_posting_key := 'invoice:' || v_inv.id::text || ':sale';

  IF v_inv.status::text <> 'draft' THEN
    SELECT je.id INTO v_entry_id
      FROM public.journal_entries je
     WHERE je.business_id = v_inv.business_id
       AND je.posting_key = v_posting_key
     LIMIT 1;

    RETURN jsonb_build_object(
      'invoice', to_jsonb(v_inv),
      'journal_entry_id', coalesce(v_entry_id, v_inv.journal_entry_id),
      'idempotent', true
    );
  END IF;

  -- Check if an AR receivable entry was already posted under the deterministic key.
  SELECT je.id INTO v_entry_id
    FROM public.journal_entries je
   WHERE je.business_id = v_inv.business_id
     AND je.posting_key = v_posting_key
   LIMIT 1;

  IF v_entry_id IS NULL THEN
    v_debtors := public._ledgr_account_by_code(v_inv.business_id, '1131');
    IF v_inv.revenue_account_id IS NOT NULL THEN
      v_revenue := public._ledgr_assert_account(v_inv.revenue_account_id, v_inv.business_id, 'invoice revenue');
    ELSE
      v_revenue := public._ledgr_account_by_code(v_inv.business_id, '4112');
    END IF;

    v_is_credit_note := coalesce(v_inv.invoice_type, 'invoice') = 'credit_note';
    v_doc_label := CASE WHEN v_is_credit_note THEN 'Credit note ' ELSE 'Invoice ' END || v_inv.invoice_number;
    v_currency := coalesce(nullif(btrim(v_inv.original_currency), ''), nullif(btrim(v_inv.currency), ''), 'MWK');
    v_rate := coalesce(nullif(v_inv.exchange_rate, 0), 1);

    v_total := abs(coalesce(v_inv.total_amount, 0));
    v_total_base := abs(coalesce(v_inv.functional_amount, v_total * v_rate));
    v_subtotal := abs(coalesce(v_inv.subtotal, v_total));
    v_subtotal_base := round((v_subtotal * v_rate)::numeric, 2);
    v_discount := abs(coalesce(v_inv.discount_amount, 0));
    v_discount_base := round((v_discount * v_rate)::numeric, 2);
    v_gross_subtotal := v_subtotal + v_discount;
    v_gross_base := round((v_gross_subtotal * v_rate)::numeric, 2);
    v_vat := abs(coalesce(v_inv.vat_amount, 0));
    v_vat_base := round((v_vat * v_rate)::numeric, 2);

    -- Check for line-level department attribution when there is no header discount.
    IF v_discount <= 0.005 THEN
      SELECT
        exists (
          SELECT 1
            FROM public.invoice_lines il
           WHERE il.invoice_id = v_inv.id
             AND il.department_id IS NOT NULL
        ),
        coalesce(
          sum(abs(coalesce(il.line_subtotal, il.line_total - coalesce(il.tax_amount, 0)))),
          0
        )
        INTO v_has_line_depts, v_line_sum
        FROM public.invoice_lines il
       WHERE il.invoice_id = v_inv.id;
    END IF;

    v_lines := jsonb_build_array(
      jsonb_build_object(
        'account_id', v_debtors,
        'description', v_doc_label || ' — receivable',
        'is_debit', NOT v_is_credit_note,
        'amount', v_total,
        'amount_base', v_total_base,
        'tax_code', 'none',
        'tax_amount', 0,
        'branch_id', v_inv.branch_id,
        'department_id', v_inv.department_id
      )
    );

    IF v_has_line_depts AND abs(v_line_sum - v_subtotal) <= 0.02 THEN
      FOR v_grp IN
        SELECT
          coalesce(il.account_id, v_revenue) AS account_id,
          coalesce(il.department_id, v_inv.department_id) AS department_id,
          round(
            sum(abs(coalesce(il.line_subtotal, il.line_total - coalesce(il.tax_amount, 0))))::numeric,
            2
          ) AS amt,
          min(il.description) AS first_desc
          FROM public.invoice_lines il
         WHERE il.invoice_id = v_inv.id
         GROUP BY 1, 2
         ORDER BY 1, 2
      LOOP
        IF coalesce(v_grp.amt, 0) <= 0.005 THEN
          CONTINUE;
        END IF;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'account_id', public._ledgr_assert_account(v_grp.account_id, v_inv.business_id, 'invoice line revenue'),
            'description', v_doc_label || ' — ' || coalesce(nullif(btrim(v_grp.first_desc), ''), 'revenue'),
            'is_debit', v_is_credit_note,
            'amount', v_grp.amt,
            'amount_base', round((v_grp.amt * v_rate)::numeric, 2),
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_grp.department_id
          )
        );
      END LOOP;
    ELSIF v_discount > 0.005 THEN
      BEGIN
        v_discount_acc := public._ledgr_account_by_code(v_inv.business_id, '4130');
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'account_id', v_revenue,
            'description', v_doc_label || ' — revenue (gross)',
            'is_debit', v_is_credit_note,
            'amount', v_gross_subtotal,
            'amount_base', v_gross_base,
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_inv.department_id
          ),
          jsonb_build_object(
            'account_id', v_discount_acc,
            'description', v_doc_label || ' — discount allowed',
            'is_debit', NOT v_is_credit_note,
            'amount', v_discount,
            'amount_base', v_discount_base,
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_inv.department_id
          )
        );
      EXCEPTION WHEN OTHERS THEN
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'account_id', v_revenue,
            'description', v_doc_label || ' — revenue',
            'is_debit', v_is_credit_note,
            'amount', v_subtotal,
            'amount_base', v_subtotal_base,
            'tax_code', 'none',
            'tax_amount', 0,
            'branch_id', v_inv.branch_id,
            'department_id', v_inv.department_id
          )
        );
      END;
    ELSE
      v_lines := v_lines || jsonb_build_array(
        jsonb_build_object(
          'account_id', v_revenue,
          'description', v_doc_label || ' — revenue',
          'is_debit', v_is_credit_note,
          'amount', v_subtotal,
          'amount_base', v_subtotal_base,
          'tax_code', 'none',
          'tax_amount', 0,
          'branch_id', v_inv.branch_id,
          'department_id', v_inv.department_id
        )
      );
    END IF;

    IF v_vat > 0.005 THEN
      v_vat_payable := public._ledgr_account_by_code(v_inv.business_id, '2121');
      v_lines := v_lines || jsonb_build_array(
        jsonb_build_object(
          'account_id', v_vat_payable,
          'description', v_doc_label || ' — VAT',
          'is_debit', v_is_credit_note,
          'amount', v_vat,
          'amount_base', v_vat_base,
          'tax_code', 'vat_standard',
          'tax_amount', v_vat_base,
          'branch_id', v_inv.branch_id,
          'department_id', v_inv.department_id
        )
      );
    END IF;

    IF jsonb_array_length(v_lines) < 2 THEN
      RAISE EXCEPTION 'Invoice % has no balanced journal lines to post.', v_inv.invoice_number
        USING ERRCODE = '22023';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
      IF (v_line->>'is_debit')::boolean THEN
        v_debits := v_debits + (v_line->>'amount_base')::numeric;
      ELSE
        v_credits := v_credits + (v_line->>'amount_base')::numeric;
      END IF;
    END LOOP;

    IF abs(v_debits - v_credits) > 0.01 OR v_debits <= 0 THEN
      RAISE EXCEPTION 'Unbalanced AR journal entry for invoice %: debits % != credits %.',
        v_inv.invoice_number, round(v_debits, 2), round(v_credits, 2)
        USING ERRCODE = 'P0001';
    END IF;

    SELECT c.data_type INTO v_source_id_type
      FROM information_schema.columns c
     WHERE c.table_schema = 'public'
       AND c.table_name = 'journal_entries'
       AND c.column_name = 'source_id';

    v_source_uuid := v_inv.id;
    v_source_text := v_inv.id::text;

    -- trg_aa_period_lock fires here: a closed period refuses the whole command.
    IF coalesce(v_source_id_type, 'text') = 'uuid' THEN
      INSERT INTO public.journal_entries (
        business_id, entry_number, entry_date, description,
        source_type, source_id, currency, exchange_rate, branch_id, department_id,
        status, posting_key, created_by, posted_at, posted_by
      ) VALUES (
        v_inv.business_id,
        public.next_journal_entry_number(v_inv.business_id),
        coalesce(v_inv.issue_date, current_date),
        v_doc_label,
        'invoice',
        v_source_uuid,
        v_currency,
        v_rate,
        v_inv.branch_id,
        v_inv.department_id,
        'posted',
        v_posting_key,
        v_user,
        now(),
        v_user
      )
      RETURNING id INTO v_entry_id;
    ELSE
      INSERT INTO public.journal_entries (
        business_id, entry_number, entry_date, description,
        source_type, source_id, currency, exchange_rate, branch_id, department_id,
        status, posting_key, created_by, posted_at, posted_by
      ) VALUES (
        v_inv.business_id,
        public.next_journal_entry_number(v_inv.business_id),
        coalesce(v_inv.issue_date, current_date),
        v_doc_label,
        'invoice',
        v_source_text,
        v_currency,
        v_rate,
        v_inv.branch_id,
        v_inv.department_id,
        'posted',
        v_posting_key,
        v_user,
        now(),
        v_user
      )
      RETURNING id INTO v_entry_id;
    END IF;

    v_line_no := 0;
    FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
      v_line_no := v_line_no + 1;
      INSERT INTO public.journal_lines (
        journal_entry_id, business_id, line_number, account_id, description,
        is_debit, amount, amount_base, currency, exchange_rate,
        tax_code, tax_amount, reconciled, branch_id, department_id
      ) VALUES (
        v_entry_id,
        v_inv.business_id,
        v_line_no,
        public._ledgr_assert_account((v_line->>'account_id')::uuid, v_inv.business_id, 'journal'),
        v_line->>'description',
        (v_line->>'is_debit')::boolean,
        (v_line->>'amount')::numeric,
        (v_line->>'amount_base')::numeric,
        v_currency,
        v_rate,
        coalesce(nullif(v_line->>'tax_code', ''), 'none')::public.tax_code,
        coalesce((v_line->>'tax_amount')::numeric, 0),
        false,
        nullif(v_line->>'branch_id', '')::uuid,
        nullif(v_line->>'department_id', '')::uuid
      );
    END LOOP;
  END IF;

  UPDATE public.invoices
     SET status = 'sent',
         journal_entry_id = coalesce(journal_entry_id, v_entry_id),
         updated_at = now()
   WHERE id = v_inv.id
   RETURNING * INTO v_inv;

  RETURN jsonb_build_object(
    'invoice', to_jsonb(v_inv),
    'journal_entry_id', v_entry_id,
    'idempotent', false
  );
END;
$$;

COMMENT ON FUNCTION public.finalize_visit_invoice(uuid, uuid) IS
  'WP-05 (DEF-04a): Atomically transitions a draft healthcare invoice to sent and posts its balanced AR journal entry (with department attribution and trg_aa_period_lock enforcement).';
REVOKE ALL ON FUNCTION public.finalize_visit_invoice(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_visit_invoice(uuid, uuid) TO authenticated;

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
SET search_path = public
AS $$
DECLARE
  v_fin jsonb;
  v_inv_visit_id uuid;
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

  -- 1. Finalize invoice & post AR GL atomically (acquires FOR UPDATE lock + auth + period lock).
  v_fin := public.finalize_visit_invoice(p_business_id, p_invoice_id);

  -- Confirm the visit belongs to the same business and matches the invoice when linked.
  v_inv_visit_id := nullif(v_fin->'invoice'->>'visit_id', '')::uuid;
  IF v_inv_visit_id IS NOT NULL AND v_inv_visit_id <> p_visit_id THEN
    RAISE EXCEPTION 'Invoice % does not belong to visit %.', p_invoice_id, p_visit_id
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.patient_visits pv
     WHERE pv.id = p_visit_id
       AND pv.business_id = p_business_id
  ) THEN
    RAISE EXCEPTION 'Patient visit not found for this business.' USING ERRCODE = '42501';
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
    AND (v_status = 'paid' OR v_amount_due <= 0.01);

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

COMMENT ON FUNCTION public.finalize_and_pay_visit_invoice(uuid, uuid, uuid, jsonb, uuid, boolean) IS
  'WP-05 (DEF-04a-RPC): Atomically finalizes a healthcare invoice (AR GL + sent), records payment (record_invoice_payment + settlement GL), and marks the patient visit completed in a single transaction.';
REVOKE ALL ON FUNCTION public.finalize_and_pay_visit_invoice(uuid, uuid, uuid, jsonb, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_and_pay_visit_invoice(uuid, uuid, uuid, jsonb, uuid, boolean) TO authenticated;
