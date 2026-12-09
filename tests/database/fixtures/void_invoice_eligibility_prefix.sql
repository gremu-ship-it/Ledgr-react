-- The PRE-FIX invoice_void_eligibility, verbatim from 20270209000000.
--
-- Loaded by void_invoice_journal_resolution.test.js to prove the new
-- post-check still catches the original defect. The check matches CODE, not
-- text, and a check that only greps comments would pass this file — so the
-- negative control has to be the real function body, not a comment mentioning it.
CREATE OR REPLACE FUNCTION public.invoice_void_eligibility(p_invoice_id uuid)
RETURNS TABLE (
  eligible boolean,
  refusal_code text,
  refusal_message text,
  shape text,
  business_id uuid,
  invoice_id uuid,
  command_date date,
  sale_entry_id uuid,
  receipt_entry_id uuid,
  cogs_entry_id uuid,
  stock_to_return numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_invoice public.invoices%ROWTYPE;
  v_role text;
  v_member boolean := false;
  v_today date := current_date;
  v_paid numeric := 0;
  v_rows integer := 0;
  v_sale uuid;
  v_receipt uuid;
  v_cogs uuid;
  v_stock numeric := 0;
  v_open boolean;
BEGIN
  -- Membership first. No invoice lookup happens for a non-member, so the
  -- response cannot differ between a real invoice and an unknown one.
  IF v_uid IS NOT NULL THEN
    SELECT true, bu.role::text INTO v_member, v_role
      FROM public.business_users bu
     WHERE bu.user_id = v_uid
       AND bu.business_id = (SELECT i.business_id FROM public.invoices i WHERE i.id = p_invoice_id)
       AND bu.is_active
     LIMIT 1;
  END IF;

  IF v_member IS DISTINCT FROM true THEN
    RETURN QUERY SELECT false, 'void_invoice:not_found'::text,
      'That invoice was not found.'::text,
      NULL::text, NULL::uuid, NULL::uuid, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'void_invoice:not_found'::text,
      'That invoice was not found.'::text,
      NULL::text, NULL::uuid, NULL::uuid, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- Authority. Owner, admin or accountant, and only within their branch scope.
  IF v_role NOT IN ('owner', 'admin', 'accountant') THEN
    RETURN QUERY SELECT false, 'void_invoice:authority'::text,
      'You do not have permission to void this invoice.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_invoice.branch_id IS NOT NULL
     AND NOT public.can_access_branch(v_invoice.business_id, v_invoice.branch_id) THEN
    RETURN QUERY SELECT false, 'void_invoice:authority'::text,
      'You do not have access to this invoice''s branch.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- POS, construction, claim, credit note: refused before anything else, with
  -- the wording the design note requires.
  IF v_invoice.pos_shift_id IS NOT NULL THEN
    RETURN QUERY SELECT false, 'void_invoice:pos'::text,
      'POS invoices are voided from POS Sales History, not here.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_invoice.invoice_type = 'credit_note' THEN
    RETURN QUERY SELECT false, 'void_invoice:credit_note'::text,
      'Credit notes cannot be voided here. Contact support.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_invoice.status::text = 'void' THEN
    RETURN QUERY SELECT false, 'void_invoice:already_void'::text,
      'This invoice is already void.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- Settlement shape. A payment row of any kind means "row-backed".
  SELECT coalesce(count(*), 0), coalesce(sum(ip.amount), 0)
    INTO v_rows, v_paid
    FROM public.invoice_payments ip
   WHERE ip.invoice_id = v_invoice.id;

  IF v_rows > 0 THEN
    RETURN QUERY SELECT false, 'void_invoice:paid'::text,
      'This invoice has a recorded payment. Contact support.'::text,
      'row_backed_paid'::text, v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_invoice.amount_paid > 0.005 THEN
    -- Fully paid with no payment row: the Quick Income shape. Everything it
    -- owes must be provable, or the command refuses rather than guessing.
    IF v_invoice.total_amount > 0.005
       AND abs(v_invoice.amount_paid - v_invoice.total_amount) > 0.005 THEN
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
        'This invoice''s payment cannot be matched to its journals. Contact support.'::text,
        'partial_no_row'::text, v_invoice.business_id, v_invoice.id, v_today,
        NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
      RETURN;
    END IF;
    -- resolve the sale + receipt pair below
    SELECT e.id INTO v_sale
      FROM public.journal_entries e
     WHERE e.business_id = v_invoice.business_id
       AND e.source_type = 'invoice'
       AND e.source_id::text = v_invoice.id::text
       AND e.status::text = 'posted'
     ORDER BY e.entry_date, e.created_at
     LIMIT 1;

    SELECT e.id INTO v_receipt
      FROM public.journal_entries e
     WHERE e.business_id = v_invoice.business_id
       AND e.source_type IN ('invoice_payment', 'payment')
       AND e.source_id::text = v_invoice.id::text
       AND e.status::text = 'posted'
     ORDER BY e.entry_date, e.created_at
     LIMIT 1;

    IF v_sale IS NULL OR v_receipt IS NULL THEN
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
        'The sale or receipt journal is missing for this invoice. Contact support.'::text,
        'quick_income'::text, v_invoice.business_id, v_invoice.id, v_today,
        v_sale, v_receipt, NULL::uuid, 0::numeric;
      RETURN;
    END IF;
  ELSE
    -- Unpaid: only the sale journal must exist.
    SELECT e.id INTO v_sale
      FROM public.journal_entries e
     WHERE e.business_id = v_invoice.business_id
       AND e.source_type = 'invoice'
       AND e.source_id::text = v_invoice.id::text
       AND e.status::text = 'posted'
     ORDER BY e.entry_date, e.created_at
     LIMIT 1;

    IF v_sale IS NULL THEN
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
        'The sale journal is missing for this invoice. Contact support.'::text,
        'unpaid'::text, v_invoice.business_id, v_invoice.id, v_today,
        NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
      RETURN;
    END IF;
  END IF;

  -- Every tracked line must have its original sale movement, and a costed
  -- movement must have exactly one active, linked COGS entry. Missing stock or
  -- unprovable COGS is a historical-reconciliation refusal, never a void with a
  -- warning: crediting COGS whose debit cannot be proved creates a new mismatch.
  SELECT coalesce(sum(abs(m.quantity)), 0) INTO v_stock
    FROM public.stock_movements m
    JOIN public.products p ON p.id = m.product_id
   WHERE m.business_id = v_invoice.business_id
     AND m.source_type = 'invoice'
     AND m.source_id::text = v_invoice.id::text
     AND p.track_inventory
     AND m.quantity < 0;

  SELECT e.id INTO v_cogs
    FROM public.journal_entries e
   WHERE e.business_id = v_invoice.business_id
     AND e.source_type = 'inventory_cogs'
     AND e.source_id::text = v_invoice.id::text
     AND e.status::text = 'posted'
   ORDER BY e.entry_date, e.created_at
   LIMIT 1;

  IF v_stock > 0.005 AND v_cogs IS NULL THEN
    RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
      'Stock was released for this invoice but its cost entry is missing or unlinked. Contact support.'::text,
      'cogs_missing'::text, v_invoice.business_id, v_invoice.id, v_today,
      v_sale, v_receipt, NULL::uuid, v_stock;
    RETURN;
  END IF;

  -- VAT guard: non-POS only (POS is already refused above). Any non-void return
  -- for the original tax period blocks.
  IF v_invoice.vat_amount > 0.005 THEN
    IF EXISTS (
      SELECT 1 FROM public.tax_returns t
       WHERE t.business_id = v_invoice.business_id
         AND t.tax_code = 'vat_standard'
         AND t.status::text <> 'void'
         AND v_invoice.issue_date BETWEEN t.period_start AND t.period_end
    ) THEN
      RETURN QUERY SELECT false, 'void_invoice:vat_open'::text,
        'A VAT return has been generated for this period. Contact support.'::text,
        NULL::text, v_invoice.business_id, v_invoice.id, v_today,
        v_sale, v_receipt, v_cogs, v_stock;
      RETURN;
    END IF;
  END IF;

  -- The mirror date must land in an open period.
  v_open := public._ledgr_period_is_open(v_invoice.business_id, v_today);
  IF NOT coalesce(v_open, false) THEN
    RETURN QUERY SELECT false, 'void_invoice:period_closed'::text,
      'The current period is closed, so a void cannot be recorded today.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, v_today,
      v_sale, v_receipt, v_cogs, v_stock;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, NULL::text, NULL::text,
    CASE WHEN v_invoice.amount_paid > 0.005 THEN 'quick_income' ELSE 'unpaid' END::text,
    v_invoice.business_id, v_invoice.id, v_today,
    v_sale, v_receipt, v_cogs, v_stock;
END;
$$;
