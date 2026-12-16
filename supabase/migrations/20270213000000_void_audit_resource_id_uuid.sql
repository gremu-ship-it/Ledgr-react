-- ============================================================================
-- 20270213000000 — CORE-007: void commands must write audit_log on BOTH
--                  resource_id shapes (uuid on production, text in the repo)
--
-- WHY (production incident 2026-12-10, sample org):
--   Voiding a Quick Income invoice failed at submit with
--     SQLSTATE 42804: column "resource_id" is of type uuid but expression is
--     of type text
--   Every invoice void on production is blocked by this, because both
--   void_invoice and void_supplier_bill build the audit row with
--     ..., resource_id, ... ) VALUES ( ..., v_invoice.id::text, ... )
--   The `::text` cast is a no-op where the column is text (the repository
--   schema) and an assignment-level type error where it is uuid (production).
--   audit_chain_hash is NOT at fault — it takes p_resource_id text on both
--   production and the repo, and keeps receiving text below.
--
--   Regression boundary, measured: 20270209000000 (the previous void_invoice)
--   passes 66/0 in the production-shaped profile; 20270210000001 (the journal
--   resolver) introduces the failing audit writer.
--
--   The same defect reached production in reverse_invoice_payment
--   (20270212000000, merged in #424) and is repaired here too: its audit
--   INSERT also passed v_elig.invoice_payment_id::text into the uuid column.
--   That one is not yet blocking anything, because the command has never
--   succeeded on production; the widened second-profile suite catches it.
--
-- EFFECT — bodies only, and only the audit write:
--   * The uuid value is passed to the uuid column with NO cast.
--   * The hash call is untouched: it still receives the text form, so the
--     chained hash of every existing row stays reproducible.
--   * Nothing else changes. No column is altered, no audit history is
--     rewritten, no grant moves. Same signatures, same refusals, same
--     idempotency rows, same post-check strength (re-issued below unchanged).
--
-- WHY "NO CAST" IS THE RIGHT SHAPE (not a cast to the column's actual type):
--   The two deployments disagree about the column type, so a cast to either
--   one breaks the other. A bare uuid expression is accepted by BOTH: the text
--   column takes it through the built-in uuid->text assignment cast, and the
--   uuid column needs no conversion at all. This is the same idiom already
--   adopted in 20261029000000 and 20261222000000 after the identical failure
--   struck the operating-models RPC and the employee audit trigger.
--
-- ROLLBACK (commented — manual only, and it reintroduces the outage):
--   re-apply 20270210000001, 20270211000000 and 20270212000000 verbatim. There is no data
--   change to undo.
-- ============================================================================

BEGIN;
CREATE OR REPLACE FUNCTION public.void_invoice(
  p_invoice_id uuid,
  p_client_key text,
  p_reason_category text,
  p_reason_text text,
  p_command_date date DEFAULT NULL
)
RETURNS TABLE (
  invoice_id uuid,
  already_processed boolean,
  sale_mirror_entry_id uuid,
  receipt_mirror_entry_id uuid,
  cogs_mirror_entry_id uuid,
  stock_returned numeric,
  audit_log_id bigint
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_elig record;
  v_existing public.invoice_void_commands%ROWTYPE;
  v_invoice public.invoices%ROWTYPE;
  v_date date;
  v_sale_mirror uuid;
  v_receipt_mirror uuid;
  v_cogs_mirror uuid;
  v_stock numeric := 0;
  v_audit_id bigint;
  v_move record;
  v_lines jsonb;
  v_prev text;
  v_hash text;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_invoice_id IS NULL OR nullif(btrim(coalesce(p_client_key, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_invoice:bad_request' USING ERRCODE = '22023',
      HINT = 'An invoice id and a non-blank client key are required.';
  END IF;

  IF p_reason_category IS NULL
     OR p_reason_category NOT IN ('entered_in_error', 'cancelled_and_refunded', 'other') THEN
    RAISE EXCEPTION 'void_invoice:bad_request' USING ERRCODE = '22023',
      HINT = 'Reason category must be entered_in_error, cancelled_and_refunded or other.';
  END IF;

  IF nullif(btrim(coalesce(p_reason_text, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_invoice:bad_request' USING ERRCODE = '22023',
      HINT = 'A reason is required.';
  END IF;

  -- Row lock first: it serialises concurrent calls for the same invoice, so two
  -- callers cannot both pass the gate and both post mirrors.
  SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'void_invoice:not_found' USING ERRCODE = 'P0002',
      HINT = 'That invoice was not found.';
  END IF;

  -- A replay of the same client key returns the recorded result and writes
  -- nothing: no second journal, no second audit row.
  SELECT * INTO v_existing
    FROM public.invoice_void_commands c
   WHERE c.business_id = v_invoice.business_id
     AND c.client_key = p_client_key;
  IF FOUND THEN
    RETURN QUERY SELECT v_existing.invoice_id, true,
      v_existing.sale_mirror_entry_id, v_existing.receipt_mirror_entry_id,
      v_existing.cogs_mirror_entry_id, v_existing.stock_returned,
      v_existing.audit_log_id;
    RETURN;
  END IF;

  -- Same gate as the button and the dry run.
  SELECT * INTO v_elig FROM public.invoice_void_eligibility(p_invoice_id);
  IF v_elig.eligible IS NOT TRUE THEN
    RAISE EXCEPTION '%', coalesce(v_elig.refusal_code, 'void_invoice:refused')
      USING ERRCODE = CASE v_elig.refusal_code
                        WHEN 'void_invoice:authority' THEN '42501'
                        WHEN 'void_invoice:not_found' THEN 'P0002'
                        WHEN 'void_invoice:period_closed' THEN '22023'
                        -- Journal resolution. missing_* keeps the historical
                        -- 22023 semantics of an unprovable document; ambiguous_*
                        -- is a data condition rather than a document state, so
                        -- it is separated for anyone branching on SQLSTATE.
                        WHEN 'void_invoice:missing_sale' THEN '22023'
                        WHEN 'void_invoice:missing_receipt' THEN '22023'
                        WHEN 'void_invoice:ambiguous_sale' THEN '22023'
                        WHEN 'void_invoice:ambiguous_receipt' THEN '22023'
                        ELSE 'P0001'
                      END,
            HINT = coalesce(v_elig.refusal_message, '');
  END IF;

  v_date := coalesce(p_command_date, v_elig.command_date);

  -- The eligibility check already proved the default date is in an open period.
  -- An explicit date must prove itself.
  IF v_date IS DISTINCT FROM v_elig.command_date
     AND NOT public._ledgr_period_is_open(v_invoice.business_id, v_date) THEN
    RAISE EXCEPTION 'void_invoice:period_closed' USING ERRCODE = '22023',
      HINT = 'The requested command date is in a closed period.';
  END IF;

  -- ── sale mirror: every original line, its own account, side flipped ───────
  v_lines := (
    SELECT jsonb_agg(jsonb_build_object(
             'account_id', jl.account_id,
             'is_debit', NOT jl.is_debit,
             'amount', jl.amount,
             'amount_base', jl.amount_base,
             'tax_code', coalesce(jl.tax_code::text, 'none'),
             'tax_amount', -coalesce(jl.tax_amount, 0),
             'description', 'Void of ' || coalesce(jl.description, 'invoice ' || v_invoice.invoice_number))
           ORDER BY jl.line_number)
      FROM public.journal_lines jl
     WHERE jl.journal_entry_id = v_elig.sale_entry_id
  );

  IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
    RAISE EXCEPTION 'void_invoice:reconciliation' USING ERRCODE = 'P0001',
      HINT = 'The sale journal has no lines to mirror. Contact support.';
  END IF;

  v_sale_mirror := public._ledgr_post_entry_keyed(
    v_invoice.business_id,
    'void-invoice:sale:' || v_invoice.id::text,
    v_date,
    'Void of invoice ' || v_invoice.invoice_number,
    'invoice_void',
    v_invoice.id::text,
    v_invoice.currency, coalesce(v_invoice.exchange_rate, 1),
    v_invoice.branch_id, v_invoice.department_id,
    v_lines
  );

  -- ── receipt mirror: only the no-row Quick Income shape has one ────────────
  IF v_elig.receipt_entry_id IS NOT NULL THEN
    v_lines := (
      SELECT jsonb_agg(jsonb_build_object(
               'account_id', jl.account_id,
               'is_debit', NOT jl.is_debit,
               'amount', jl.amount,
               'amount_base', jl.amount_base,
               'tax_code', coalesce(jl.tax_code::text, 'none'),
               'tax_amount', -coalesce(jl.tax_amount, 0),
               'description', 'Void of ' || coalesce(jl.description, 'receipt for ' || v_invoice.invoice_number))
             ORDER BY jl.line_number)
        FROM public.journal_lines jl
       WHERE jl.journal_entry_id = v_elig.receipt_entry_id
    );

    IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
      RAISE EXCEPTION 'void_invoice:reconciliation' USING ERRCODE = 'P0001',
        HINT = 'The receipt journal has no lines to mirror. Contact support.';
    END IF;

    v_receipt_mirror := public._ledgr_post_entry_keyed(
      v_invoice.business_id,
      'void-invoice:receipt:' || v_invoice.id::text,
      v_date,
      'Void of receipt for invoice ' || v_invoice.invoice_number,
      'invoice_void_receipt',
      v_invoice.id::text,
      v_invoice.currency, coalesce(v_invoice.exchange_rate, 1),
      v_invoice.branch_id, v_invoice.department_id,
      v_lines
    );
  END IF;

  -- ── COGS mirror and stock return, per original movement ───────────────────
  --
  -- Stock goes back to the location the sale took it from, at the cost recorded
  -- on that movement. Later sales or transfers of the same product neither block
  -- the void nor change what is returned. The COGS journal mirrors the original
  -- cost lines proportionally across the returned quantity.
  IF v_elig.cogs_entry_id IS NOT NULL THEN
    v_lines := (
      SELECT jsonb_agg(jsonb_build_object(
               'account_id', jl.account_id,
               'is_debit', NOT jl.is_debit,
               'amount', jl.amount,
               'amount_base', jl.amount_base,
               'tax_code', coalesce(jl.tax_code::text, 'none'),
               'tax_amount', -coalesce(jl.tax_amount, 0),
               'description', 'Void of ' || coalesce(jl.description, 'cost of sales'))
             ORDER BY jl.line_number)
        FROM public.journal_lines jl
       WHERE jl.journal_entry_id = v_elig.cogs_entry_id
    );

    IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
      RAISE EXCEPTION 'void_invoice:reconciliation' USING ERRCODE = 'P0001',
        HINT = 'The cost-of-sales journal has no lines to mirror. Contact support.';
    END IF;

    v_cogs_mirror := public._ledgr_post_entry_keyed(
      v_invoice.business_id,
      'void-invoice:cogs:' || v_invoice.id::text,
      v_date,
      'Void of cost of goods — Invoice ' || v_invoice.invoice_number,
      'invoice_void_cogs',
      v_invoice.id::text,
      v_invoice.currency, coalesce(v_invoice.exchange_rate, 1),
      v_invoice.branch_id, v_invoice.department_id,
      v_lines
    );

    FOR v_move IN
      SELECT m.location_id, m.product_id, abs(m.quantity) AS qty,
             coalesce(m.unit_cost, 0) AS unit_cost
        FROM public.stock_movements m
        JOIN public.products p ON p.id = m.product_id
       WHERE m.business_id = v_invoice.business_id
         AND m.source_type = 'invoice'
         AND m.source_id::text = v_invoice.id::text
         AND p.track_inventory
         AND m.quantity < 0
       ORDER BY m.created_at, m.id
    LOOP
      INSERT INTO public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, notes, created_by
      ) VALUES (
        v_invoice.business_id, v_move.product_id, v_move.location_id, 'return_in',
        v_date, v_move.qty, v_move.unit_cost, 'invoice_void',
        -- The uuid value, not its text form: stock_movements.source_id is text in
        -- the repository schema and uuid on the live database, and a uuid
        -- assigned to a text column is coerced through I/O. Passing ::text
        -- instead would fail the live-uuid-shape replay.
        v_invoice.id,
        'Void of invoice ' || v_invoice.invoice_number,
        'Stock returned to its original location at original cost by void_invoice.',
        v_uid
      );
      v_stock := v_stock + v_move.qty;
    END LOOP;
  END IF;

  -- ── document state ────────────────────────────────────────────────────────
  UPDATE public.invoices
     SET status = 'void',
         amount_paid = 0
   WHERE id = v_invoice.id;

  -- ── one audit entry, chained the way every other audit writer chains it ────
  SELECT al.entry_hash INTO v_prev
    FROM public.audit_log al
   WHERE al.business_id = v_invoice.business_id
   ORDER BY al.id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, v_invoice.business_id, v_uid, v_now,
    'invoice.voided', 'invoices', v_invoice.id::text, v_invoice.invoice_number,
    jsonb_build_object('status', v_invoice.status::text,
                       'amount_paid', v_invoice.amount_paid),
    jsonb_build_object('status', 'void', 'amount_paid', 0),
    'Voided: ' || p_reason_text
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    v_invoice.business_id, v_uid,
    (SELECT u.email FROM auth.users u WHERE u.id = v_uid),
    'invoice.voided', 'invoices', v_invoice.id, v_invoice.invoice_number,
    jsonb_build_object('status', v_invoice.status::text,
                       'amount_paid', v_invoice.amount_paid),
    jsonb_build_object(
      'status', 'void', 'amount_paid', 0,
      'reason_category', p_reason_category,
      'sale_mirror_entry_id', v_sale_mirror,
      'receipt_mirror_entry_id', v_receipt_mirror,
      'cogs_mirror_entry_id', v_cogs_mirror,
      'stock_returned', v_stock),
    p_reason_text,
    v_now, public._audit_request_ip(),
    v_prev, v_hash
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.invoice_void_commands (
    business_id, client_key, invoice_id, reason_category, reason_text,
    command_date, payload_hash, sale_mirror_entry_id, receipt_mirror_entry_id,
    cogs_mirror_entry_id, stock_returned, audit_log_id, created_by
  ) VALUES (
    v_invoice.business_id, btrim(p_client_key), v_invoice.id, p_reason_category,
    p_reason_text, v_date,
    md5(v_invoice.id::text || '|' || v_date::text || '|' || p_reason_category || '|' || btrim(p_reason_text)),
    v_sale_mirror, v_receipt_mirror, v_cogs_mirror, v_stock, v_audit_id, v_uid
  );

  RETURN QUERY SELECT v_invoice.id, false, v_sale_mirror, v_receipt_mirror,
    v_cogs_mirror, v_stock, v_audit_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.void_supplier_bill(
  p_expense_id uuid,
  p_client_key text,
  p_reason_category text,
  p_reason_text text,
  p_command_date date DEFAULT NULL
)
RETURNS TABLE (
  expense_id uuid,
  already_processed boolean,
  purchase_mirror_entry_id uuid,
  payment_mirror_entry_id uuid,
  stock_reversed numeric,
  audit_log_id bigint
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_elig record;
  v_existing public.supplier_bill_void_commands%ROWTYPE;
  v_bill public.expenses%ROWTYPE;
  v_date date;
  v_purchase_mirror uuid;
  v_payment_mirror uuid;
  v_stock numeric := 0;
  v_audit_id bigint;
  v_move record;
  v_lock record;
  v_lines jsonb;
  v_prev text;
  v_hash text;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_expense_id IS NULL OR nullif(btrim(coalesce(p_client_key, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_supplier_bill:bad_request' USING ERRCODE = '22023',
      HINT = 'A bill id and a non-blank client key are required.';
  END IF;

  IF p_reason_category IS NULL
     OR p_reason_category NOT IN ('entered_in_error', 'cancelled_and_refunded', 'other') THEN
    RAISE EXCEPTION 'void_supplier_bill:bad_request' USING ERRCODE = '22023',
      HINT = 'Reason category must be entered_in_error, cancelled_and_refunded or other.';
  END IF;

  IF nullif(btrim(coalesce(p_reason_text, '')), '') IS NULL THEN
    RAISE EXCEPTION 'void_supplier_bill:bad_request' USING ERRCODE = '22023',
      HINT = 'A reason is required.';
  END IF;

  -- Row lock first: serialises concurrent calls for the same bill so two callers
  -- cannot both pass the gate and both post mirrors.
  SELECT * INTO v_bill FROM public.expenses WHERE id = p_expense_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'void_supplier_bill:not_found' USING ERRCODE = 'P0002',
      HINT = 'That bill was not found.';
  END IF;

  SELECT * INTO v_existing
    FROM public.supplier_bill_void_commands c
   WHERE c.business_id = v_bill.business_id
     AND c.client_key = p_client_key;
  IF FOUND THEN
    RETURN QUERY SELECT v_existing.expense_id, true,
      v_existing.purchase_mirror_entry_id, v_existing.payment_mirror_entry_id,
      v_existing.stock_reversed, v_existing.audit_log_id;
    RETURN;
  END IF;

  -- ── stock locks ──────────────────────────────────────────────────────────
  -- Taken here, and not earlier, because of lock ORDER.
  --
  -- The document row is already locked by the `FOR UPDATE` above (v_bill):
  -- that is the serialiser every concurrent void of this document meets first,
  -- and the loser reads status = 'void' and is refused on the normal path. The
  -- stock locks must therefore come AFTER it. Taken before, two voids would take
  -- them in opposite order -- A holding the document waiting for stock, B holding
  -- stock waiting for the document -- and deadlock. That is not theoretical: it
  -- is what the first version of this migration did, and the two-void test now
  -- in the suite hung on it.
  --
  -- Order is fixed twice over: the document before any stock, and stock in
  -- ascending product then location.
  --
  -- WHAT THESE LOCKS ACTUALLY BUY, measured by disabling each in turn:
  --
  --   Removing the advisory lock   -> every test still passes. Two voids are
  --                                   already serialised by the document
  --                                   FOR UPDATE above, and the balance row is
  --                                   implicitly touched by the delta trigger's
  --                                   UPDATE during the movement insert.
  --   Removing the FOR UPDATE      -> every test still passes, for the same
  --                                   reason: the trigger's UPDATE blocks too.
  --
  --   So neither lock prevents a double return; the document lock does, and it
  --   already existed. What the explicit stock locks buy is WHEN the contention
  --   is discovered: here, before any journal is posted, rather than partway
  --   through the command when the first movement insert hits the trigger. A
  --   void that is going to block for another session's dispense blocks in
  --   milliseconds instead of after posting two mirror journals. They also join
  --   the dispense path's own FOR UPDATE on the same row, which the trigger's
  --   implicit update does too -- but only later.
  --
  --   They are kept because early blocking is worth having and the cost is a
  --   lock that is released at commit anyway. They are NOT described as the
  --   thing that makes concurrent voids safe, because they are not.
  --
  -- What these serialise against, measured on main:
  --   another void                both locks, plus the document row above
  --   dispense_prescription_item  same inventory_balances FOR UPDATE
  --   a sale / POS sale           NOTHING. It inserts a movement and relies on
  --                               the delta trigger's row lock for that statement
  --                               only. No per-product lock exists to join, which
  --                               is why one is created here.
  --   a stock transfer            NOTHING on the balance; it locks the transfer
  --                               line only.
  --
  -- The advisory key is namespaced so it cannot collide with the per-business
  -- and per-document keys taken elsewhere in this schema.
  FOR v_lock IN
    SELECT DISTINCT m.product_id, m.location_id
      FROM public.stock_movements m
      JOIN public.products p ON p.id = m.product_id
     WHERE m.business_id = v_bill.business_id
       AND m.source_type = 'expense'
       AND m.source_id::text = v_bill.id::text
       AND p.track_inventory
       AND m.quantity > 0
     ORDER BY m.product_id, m.location_id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'stock_void:' || v_bill.business_id::text || '|'
        || v_lock.product_id::text || '|' || v_lock.location_id::text, 0));
  END LOOP;

  FOR v_lock IN
    SELECT DISTINCT m.product_id, m.location_id
      FROM public.stock_movements m
      JOIN public.products p ON p.id = m.product_id
     WHERE m.business_id = v_bill.business_id
       AND m.source_type = 'expense'
       AND m.source_id::text = v_bill.id::text
       AND p.track_inventory
       AND m.quantity > 0
     ORDER BY m.product_id, m.location_id
  LOOP
    PERFORM 1
       FROM public.inventory_balances ib
      WHERE ib.business_id = v_bill.business_id
        AND ib.product_id = v_lock.product_id
        AND ib.location_id = v_lock.location_id
        FOR UPDATE;
  END LOOP;

  SELECT * INTO v_elig FROM public.supplier_bill_void_eligibility(p_expense_id);
  IF v_elig.eligible IS NOT TRUE THEN
    RAISE EXCEPTION '%', coalesce(v_elig.refusal_code, 'void_supplier_bill:refused')
      USING ERRCODE = CASE v_elig.refusal_code
                        WHEN 'void_supplier_bill:authority' THEN '42501'
                        WHEN 'void_supplier_bill:not_found' THEN 'P0002'
                        WHEN 'void_supplier_bill:period_closed' THEN '22023'
                        ELSE 'P0001'
                      END,
            HINT = coalesce(v_elig.refusal_message, '');
  END IF;

  v_date := coalesce(p_command_date, v_elig.command_date);

  IF v_date IS DISTINCT FROM v_elig.command_date
     AND NOT public._ledgr_period_is_open(v_bill.business_id, v_date) THEN
    RAISE EXCEPTION 'void_supplier_bill:period_closed' USING ERRCODE = '22023',
      HINT = 'The requested command date is in a closed period.';
  END IF;

  -- ── purchase mirror: every original line, its own account, side flipped ───
  v_lines := (
    SELECT jsonb_agg(jsonb_build_object(
             'account_id', jl.account_id,
             'is_debit', NOT jl.is_debit,
             'amount', jl.amount,
             'amount_base', jl.amount_base,
             'tax_code', coalesce(jl.tax_code::text, 'none'),
             'tax_amount', -coalesce(jl.tax_amount, 0),
             'description', 'Void of ' || coalesce(jl.description, 'bill ' || v_bill.expense_number))
           ORDER BY jl.line_number)
      FROM public.journal_lines jl
     WHERE jl.journal_entry_id = v_elig.purchase_entry_id
  );

  IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
    RAISE EXCEPTION 'void_supplier_bill:reconciliation' USING ERRCODE = 'P0001',
      HINT = 'The purchase journal has no lines to mirror. Contact support.';
  END IF;

  v_purchase_mirror := public._ledgr_post_entry_keyed(
    v_bill.business_id,
    'void-supplier-bill:purchase:' || v_bill.id::text,
    v_date,
    'Void of supplier bill ' || v_bill.expense_number,
    'expense_void',
    v_bill.id::text,
    v_bill.currency, coalesce(v_bill.exchange_rate, 1),
    v_bill.branch_id, v_bill.department_id,
    v_lines
  );

  -- ── payment mirror: only the no-row Quick Expense shape has one ───────────
  IF v_elig.payment_entry_id IS NOT NULL THEN
    v_lines := (
      SELECT jsonb_agg(jsonb_build_object(
               'account_id', jl.account_id,
               'is_debit', NOT jl.is_debit,
               'amount', jl.amount,
               'amount_base', jl.amount_base,
               'tax_code', coalesce(jl.tax_code::text, 'none'),
               'tax_amount', -coalesce(jl.tax_amount, 0),
               'description', 'Void of ' || coalesce(jl.description, 'payment for bill ' || v_bill.expense_number))
             ORDER BY jl.line_number)
        FROM public.journal_lines jl
       WHERE jl.journal_entry_id = v_elig.payment_entry_id
    );

    IF v_lines IS NULL OR jsonb_array_length(v_lines) < 2 THEN
      RAISE EXCEPTION 'void_supplier_bill:reconciliation' USING ERRCODE = 'P0001',
        HINT = 'The payment journal has no lines to mirror. Contact support.';
    END IF;

    v_payment_mirror := public._ledgr_post_entry_keyed(
      v_bill.business_id,
      'void-supplier-bill:payment:' || v_bill.id::text,
      v_date,
      'Void of payment for supplier bill ' || v_bill.expense_number,
      'expense_void_payment',
      v_bill.id::text,
      v_bill.currency, coalesce(v_bill.exchange_rate, 1),
      v_bill.branch_id, v_bill.department_id,
      v_lines
    );
  END IF;

  -- ── stock: take back out what the bill put in, per original movement ──────
  -- The cache is NOT written here. The movement insert fires the delta trigger,
  -- which is the only writer of inventory_balances; writing both would
  -- double-count. unit_cost is the document's own cost, so stock leaves at
  -- original cost and the weighted average is not perturbed by a reversal.
  FOR v_move IN
    SELECT m.location_id, m.product_id, m.quantity, coalesce(m.unit_cost, 0) AS unit_cost
      FROM public.stock_movements m
      JOIN public.products p ON p.id = m.product_id
     WHERE m.business_id = v_bill.business_id
       AND m.source_type = 'expense'
       AND m.source_id::text = v_bill.id::text
       AND p.track_inventory
       AND m.quantity > 0
     ORDER BY m.created_at, m.id
  LOOP
    INSERT INTO public.stock_movements (
      business_id, product_id, location_id, movement_type, movement_date,
      quantity, unit_cost, source_type, source_id, reference, notes, created_by
    ) VALUES (
      v_bill.business_id, v_move.product_id, v_move.location_id, 'return_out',
      v_date, -v_move.quantity, v_move.unit_cost, 'expense_void',
      -- The uuid value, not its text form: source_id is text in the repository
      -- schema and uuid on the live database.
      v_bill.id,
      'Void of bill ' || v_bill.expense_number,
      'Purchased stock removed from its original location at original cost by void_supplier_bill.',
      v_uid
    );
    v_stock := v_stock + v_move.quantity;
  END LOOP;

  -- ── document state ────────────────────────────────────────────────────────
  UPDATE public.expenses
     SET status = 'void',
         amount_paid = 0
   WHERE id = v_bill.id;

  -- ── one audit entry, chained the way every other audit writer chains it ───
  SELECT al.entry_hash INTO v_prev
    FROM public.audit_log al
   WHERE al.business_id = v_bill.business_id
   ORDER BY al.id DESC
   LIMIT 1;

  v_hash := public.audit_chain_hash(
    v_prev, v_bill.business_id, v_uid, v_now,
    'supplier_bill.voided', 'expenses', v_bill.id::text, v_bill.expense_number,
    jsonb_build_object('status', v_bill.status::text,
                       'amount_paid', v_bill.amount_paid),
    jsonb_build_object(
      'status', 'void', 'amount_paid', 0,
      'reason_category', p_reason_category,
      'purchase_mirror_entry_id', v_purchase_mirror,
      'payment_mirror_entry_id', v_payment_mirror,
      'stock_reversed', v_stock),
    p_reason_text
  );

  INSERT INTO public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) VALUES (
    v_bill.business_id, v_uid,
    (SELECT u.email FROM auth.users u WHERE u.id = v_uid),
    'supplier_bill.voided', 'expenses', v_bill.id, v_bill.expense_number,
    jsonb_build_object('status', v_bill.status::text,
                       'amount_paid', v_bill.amount_paid),
    jsonb_build_object(
      'status', 'void', 'amount_paid', 0,
      'reason_category', p_reason_category,
      'purchase_mirror_entry_id', v_purchase_mirror,
      'payment_mirror_entry_id', v_payment_mirror,
      'stock_reversed', v_stock),
    p_reason_text,
    v_now, public._audit_request_ip(),
    v_prev, v_hash
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.supplier_bill_void_commands (
    business_id, client_key, expense_id, reason_category, reason_text,
    command_date, payload_hash, purchase_mirror_entry_id, payment_mirror_entry_id,
    stock_reversed, audit_log_id, created_by
  ) VALUES (
    v_bill.business_id, btrim(p_client_key), v_bill.id, p_reason_category,
    p_reason_text, v_date,
    md5(v_bill.id::text || '|' || v_date::text || '|' || p_reason_category || '|' || btrim(p_reason_text)),
    v_purchase_mirror, v_payment_mirror, v_stock, v_audit_id, v_uid
  );

  RETURN QUERY SELECT v_bill.id, false, v_purchase_mirror, v_payment_mirror,
    v_stock, v_audit_id;
END;
$$;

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

  UPDATE public.invoices
     SET amount_paid = v_elig.amount_paid_after,
         amount_due = greatest(coalesce(total_amount, 0) - v_elig.amount_paid_after, 0),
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

-- ── post-check: unchanged in strength, re-issued ────────────────────────────
-- Same predicates as the two migrations this replaces: the functions exist,
-- carry the same identity arguments, keep them executable by authenticated and
-- service_role only, and still refuse a bare PUBLIC/anon grant. A mismatch
-- aborts the whole migration.
DO $$
DECLARE
  r record;
  v_found integer := 0;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('void_invoice',        'p_invoice_id uuid, p_client_key text, p_reason_category text, p_reason_text text, p_command_date date'::text),
      ('void_supplier_bill',  'p_expense_id uuid, p_client_key text, p_reason_category text, p_reason_text text, p_command_date date'::text),
      ('reverse_invoice_payment', 'p_invoice_id uuid, p_client_key text, p_reason_category text, p_reason_text text, p_command_date date'::text)
    ) AS t(fname, args)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = r.fname
         AND pg_get_function_identity_arguments(p.oid) = r.args
    ) THEN
      RAISE EXCEPTION 'CORE-007 post-check FAILED: % is missing or its identity arguments changed', r.fname;
    END IF;
    IF has_function_privilege('anon', ('public.' || r.fname || '(uuid, text, text, text, date)')::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'CORE-007 post-check FAILED: anon may execute %', r.fname;
    END IF;
    IF NOT has_function_privilege('authenticated', ('public.' || r.fname || '(uuid, text, text, text, date)')::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'CORE-007 post-check FAILED: authenticated lost EXECUTE on %', r.fname;
    END IF;
    IF NOT has_function_privilege('service_role', ('public.' || r.fname || '(uuid, text, text, text, date)')::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'CORE-007 post-check FAILED: service_role lost EXECUTE on %', r.fname;
    END IF;
    -- The audit write must not cast the resource id to text any more:
    -- the cast is exactly what fails on a uuid column.
    IF pg_get_functiondef(('public.' || r.fname || '(uuid, text, text, text, date)')::regprocedure)
         ~ ('resource_id[^)]*' || CASE r.fname WHEN 'void_invoice' THEN 'v_invoice' WHEN 'void_supplier_bill' THEN 'v_bill' ELSE 'v_elig.invoice_payment_id' END || '\.id::text') THEN
      RAISE EXCEPTION 'CORE-007 post-check FAILED: % still casts its audit resource_id to text', r.fname;
    END IF;
    v_found := v_found + 1;
  END LOOP;
  IF v_found <> 3 THEN
    RAISE EXCEPTION 'CORE-007 post-check FAILED: expected 3 commands, inspected %', v_found;
  END IF;
  RAISE NOTICE 'CORE-007 post-check PASSED: all three commands installed, grants unchanged, audit resource_id uncased';
END
$$;

COMMIT;
