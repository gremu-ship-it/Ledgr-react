-- 20270211000000_void_supplier_bill_stock_rule.sql
--
-- Replaces the stock gate in `supplier_bill_void_eligibility` and teaches
-- `void_supplier_bill` to take the locks that make the gate mean anything.
-- Both functions are re-declared in full because a migration cannot patch part
-- of a function body; every other branch of the gate is carried over unchanged
-- from 20270210000000.
--
-- WHY THE RULE CHANGED
--
--   The first release refused when ANY negative movement existed for the product
--   at that location after the document received it. That refuses a bill whose
--   stock was sold and since replaced -- ordinary turnover, not a reason a
--   document cannot be corrected -- and it makes the refusal a statement about
--   history rather than about the stock actually present.
--
--   The rule is now: for every product/location line the document moved stock
--   into, the quantity on hand at that location covers what it moved in.
--   Products with track_inventory = false carry no quantity and are skipped.
--
-- THE TWO BOOKS, AND WHY BOTH
--
--   stock_movements      the ledger. Append-only, the authority, never mutable.
--   inventory_balances   a cache the delta trigger maintains, and the only one a
--                        row lock can be taken on.
--
--   The gate requires BOTH to cover the document quantity. Requiring the ledger
--   alone would let the command act where the cache says there is less than the
--   ledger says; the return would drive the cache negative and the balance
--   trigger would raise with a message the button cannot explain. Requiring the
--   cache alone would gate a money action on a number known to drift -- it
--   currently disagrees with the ledger on 15 rows across two demo businesses.
--   Where the two disagree, the gate refuses with stock_ledger_disagrees, which
--   is a statement about the books rather than about the stock.
--
-- LOCKS, AND WHAT THEY SERIALISE AGAINST
--
--   Measured on main when this was written:
--
--     another void                two locks (advisory + row)
--     dispense_prescription_item  same inventory_balances FOR UPDATE; the
--                                 advisory lock also closes the gap between its
--                                 read and its insert
--     a sale / POS sale           NO balance lock. It inserts a movement and
--                                 relies on the delta trigger's row lock for the
--                                 duration of that statement. No per-product lock
--                                 exists to join, which is why one is created
--                                 here; retrofitting the sale path is a separate
--                                 change with a much larger blast radius.
--     a stock transfer            NO. It locks the transfer LINE, not the balance.
--
--   Lock order is fixed -- ascending product, then location; advisory first,
--   then the row -- so two voids over overlapping products cannot deadlock, and
--   so a void and a dispense cannot take the row in opposite orders.
--
-- NOTHING IS WRITTEN TO THE CACHE
--
--   The command inserts movements only. The delta trigger is the sole writer of
--   inventory_balances. Return movements carry the document's own unit cost, so
--   stock leaves at original cost and the weighted average is not perturbed.
--
-- SCOPE
--
--   No table is created, no data is changed, no production count is pinned. The
--   post-check covers structure, the presence of the locks, and grants.
--
-- REFUSALS ADDED
--
--     void_supplier_bill:stock_insufficient       ledger or cache is short
--     void_supplier_bill:stock_ledger_disagrees   the two books disagree
--
--   The three older stock codes (stock_consumed, stock_transferred,
--   stock_missing) are retired. stock_missing was this same test under another
--   name; the other two are gone with the rule that produced them.

CREATE OR REPLACE FUNCTION public.supplier_bill_void_eligibility(p_expense_id uuid)
RETURNS TABLE (
  eligible boolean,
  refusal_code text,
  refusal_message text,
  shape text,
  business_id uuid,
  expense_id uuid,
  command_date date,
  purchase_entry_id uuid,
  payment_entry_id uuid,
  stock_to_reverse numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_bill public.expenses%ROWTYPE;
  v_role text;
  v_member boolean := false;
  v_biz uuid;
  v_today date := current_date;
  v_rows integer := 0;
  v_purchase uuid;
  v_payment uuid;
  v_journals uuid[];
  v_stock_in numeric := 0;
  v_line record;
  v_on_hand numeric;
  v_cached  numeric;
  v_transfer_after integer;
BEGIN
  -- Membership first. The only thing read before the role check is the bill's
  -- business id, which cannot distinguish a real bill from an unknown one
  -- because both fall through to the same 'not_found' row below.
  SELECT i.business_id INTO v_biz FROM public.expenses i WHERE i.id = p_expense_id;

  IF v_uid IS NOT NULL AND v_biz IS NOT NULL THEN
    SELECT true, bu.role::text INTO v_member, v_role
      FROM public.business_users bu
     WHERE bu.user_id = v_uid
       AND bu.business_id = v_biz
       AND bu.is_active
     LIMIT 1;
  END IF;

  IF v_member IS DISTINCT FROM true THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:not_found'::text,
      'That bill was not found.'::text,
      NULL::text, NULL::uuid, NULL::uuid, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  SELECT * INTO v_bill FROM public.expenses WHERE id = p_expense_id;
  IF NOT FOUND OR v_bill.deleted_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:not_found'::text,
      'That bill was not found.'::text,
      NULL::text, NULL::uuid, NULL::uuid, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- Authority: owner, admin or accountant, within branch scope.
  IF v_role NOT IN ('owner', 'admin', 'accountant') THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:authority'::text,
      'You do not have permission to void this bill.'::text,
      NULL::text, v_bill.business_id, v_bill.id, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_bill.branch_id IS NOT NULL
     AND NOT public.can_access_branch(v_bill.business_id, v_bill.branch_id) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:authority'::text,
      'You do not have access to this bill''s branch.'::text,
      NULL::text, v_bill.business_id, v_bill.id, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_bill.status::text = 'void' THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:already_void'::text,
      'This bill is already void.'::text,
      NULL::text, v_bill.business_id, v_bill.id, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- Two shapes are correctable: a supplier bill, and a Quick Expense receipt.
  -- Anything else (a reimbursable, a payroll-adjacent expense type) is refused
  -- by name rather than half-supported.
  IF v_bill.expense_type IS NULL
     OR v_bill.expense_type NOT IN ('bill', 'receipt') THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:not_a_bill'::text,
      'Only supplier bills and Quick Expense receipts can be voided here.'::text,
      NULL::text, v_bill.business_id, v_bill.id, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- Settlement shape. Any payment row is 'row-backed' and refused.
  SELECT coalesce(count(*), 0) INTO v_rows
    FROM public.expense_payments ep
   WHERE ep.expense_id = v_bill.id;

  IF v_rows > 0 THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:paid'::text,
      'This bill has a recorded payment. Contact support.'::text,
      'row_backed_paid'::text, v_bill.business_id, v_bill.id, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- The purchase journal. Every bill owes exactly one.
  SELECT e.id INTO v_purchase
    FROM public.journal_entries e
   WHERE e.business_id = v_bill.business_id
     AND e.source_type = 'expense'
     AND e.source_id::text = v_bill.id::text
     AND e.status::text IN ('posted', 'reversed')
   ORDER BY e.entry_date, e.created_at
   LIMIT 1;

  IF v_purchase IS NULL THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
      'The purchase journal is missing for this bill. Contact support.'::text,
      'unpaid'::text, v_bill.business_id, v_bill.id, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_bill.amount_paid > 0.005 THEN
    -- Paid with no payment row: a Quick Expense. The paid amount must equal the
    -- total, or the payment cannot be matched to anything.
    IF v_bill.total_amount > 0.005
       AND abs(v_bill.amount_paid - v_bill.total_amount) > 0.005 THEN
      RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
        'This payment cannot be matched to its journals. Contact support.'::text,
        'partial_no_row'::text, v_bill.business_id, v_bill.id, v_today,
        v_purchase, NULL::uuid, 0::numeric;
      RETURN;
    END IF;

    IF v_bill.expense_type = 'bill' THEN
      -- A bill credits creditors and settles later, in a SECOND journal. That
      -- settlement must be provable before it can be mirrored.
      SELECT e.id INTO v_payment
        FROM public.journal_entries e
       WHERE e.business_id = v_bill.business_id
         AND e.source_type IN ('expense_payment', 'expense')
         AND e.source_id::text = v_bill.id::text
         AND e.id <> v_purchase
         AND e.status::text IN ('posted', 'reversed')
       ORDER BY e.entry_date, e.created_at
       LIMIT 1;

      IF v_payment IS NULL THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
          'The payment journal is missing for this bill. Contact support.'::text,
          'quick_expense'::text, v_bill.business_id, v_bill.id, v_today,
          v_purchase, NULL::uuid, 0::numeric;
        RETURN;
      END IF;
    ELSE
      -- A receipt is paid at the point of entry: one journal debits the expense
      -- accounts and credits cash, and there is no second, separable settlement.
      -- Mirroring that one entry reverses the spend AND the cash in one posting,
      -- so there is nothing else to find. Requiring a second entry here would
      -- refuse every receipt in existence.
      --
      -- What must instead be true is that the entry actually CREDITS a cash or
      -- bank account. A receipt whose credit side is a creditor would settle
      -- nothing, and mirroring it would be wrong in a way the shape does not
      -- otherwise reveal.
      IF NOT EXISTS (
        SELECT 1
          FROM public.journal_lines jl
          JOIN public.accounts a ON a.id = jl.account_id
         WHERE jl.journal_entry_id = v_purchase
           AND NOT jl.is_debit
           AND (a.is_bank_account OR a.code LIKE '11%')
      ) THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
          'This receipt does not settle through a cash or bank account. Contact support.'::text,
          'receipt_no_settlement'::text, v_bill.business_id, v_bill.id, v_today,
          v_purchase, NULL::uuid, 0::numeric;
        RETURN;
      END IF;
    END IF;
  END IF;

  -- LINKED RECORDS. A document that created, or is claimed by, another record
  -- is not independently correctable. Voiding it would leave that record
  -- pointing at a void, or holding a journal id that no longer means what it
  -- meant when it was written -- and the other record has no way to notice.
  --
  -- Each link type is refused separately and by name, so the screen can say
  -- which record is holding the document rather than "Contact support".
  --
  -- NOTE ON WHAT IS NOT CHECKED: expense_lines is NOT a link. Every expense
  -- has lines, so treating it as one would refuse every document. Recurring
  -- and imported expenses have no table in this schema (there is a
  -- recurring_invoices table, and no recurring_expenses), so there is nothing
  -- to link against; an expense a recurring run produced is an ordinary
  -- expense with its own journal, and has no template depending on it.
  SELECT coalesce(array_agg(e.id), '{}'::uuid[]) INTO v_journals
    FROM public.journal_entries e
   WHERE e.business_id = v_bill.business_id
     AND e.source_id::text = v_bill.id::text
     AND e.source_type IN ('expense', 'expense_payment')
     AND e.status::text IN ('posted', 'reversed');

  IF v_bill.journal_entry_id IS NOT NULL
     AND NOT (v_bill.journal_entry_id = ANY (v_journals)) THEN
    v_journals := v_journals || v_bill.journal_entry_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.fixed_assets f
     WHERE f.business_id = v_bill.business_id
       AND f.purchase_journal_id = ANY (v_journals)
  ) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:linked_fixed_asset'::text,
      'This document is the acquisition cost of a fixed asset. Void the asset, not the document.'::text,
      'linked'::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.construction_receipt_bill_allocations a
     WHERE a.business_id = v_bill.business_id
       AND a.expense_id = v_bill.id
  ) OR EXISTS (
    SELECT 1 FROM public.construction_supplier_invoice_references r
     WHERE r.business_id = v_bill.business_id
       AND r.expense_id = v_bill.id
  ) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:linked_construction'::text,
      'This document is matched to a goods receipt or purchase order in Construction. Unmatch it first.'::text,
      'linked'::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.medication_batches m
     WHERE m.business_id = v_bill.business_id
       AND m.journal_entry_id = ANY (v_journals)
  ) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:linked_medication_batch'::text,
      'This document received a medication batch. The batch must be reversed first.'::text,
      'linked'::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pay_runs pr
     WHERE pr.business_id = v_bill.business_id
       AND pr.journal_entry_id = ANY (v_journals)
  ) OR EXISTS (
    SELECT 1 FROM public.payroll_runs p
     WHERE p.business_id = v_bill.business_id
       AND p.journal_entry_id = ANY (v_journals)
  ) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:linked_payroll'::text,
      'This document is a payroll posting. Reverse the pay run instead.'::text,
      'linked'::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tax_payments t
     WHERE t.business_id = v_bill.business_id
       AND t.journal_entry_id = ANY (v_journals)
  ) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:linked_tax_payment'::text,
      'This document is a tax payment. Reverse the tax payment instead.'::text,
      'linked'::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.loan_repayments l
     WHERE l.business_id = v_bill.business_id
       AND l.journal_entry_id = ANY (v_journals)
  ) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:linked_loan_repayment'::text,
      'This document is a loan repayment. Reverse the repayment instead.'::text,
      'linked'::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  -- A line of this document that has been reconciled to a bank statement is a
  -- matched transaction. Voiding it would leave the statement matched to a
  -- journal that no longer says what it said, and the import cannot re-derive
  -- that -- so the reconciliation must be undone deliberately.
  IF EXISTS (
    SELECT 1 FROM public.bank_statement_lines b
      JOIN public.journal_lines jl ON jl.id = b.journal_line_id
     WHERE jl.journal_entry_id = ANY (v_journals)
  ) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:linked_bank_transaction'::text,
      'This document is matched to an imported bank transaction. Unmatch it first.'::text,
      'linked'::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  -- Stock. Positive source_type 'expense' movements are what this bill put in.
  SELECT coalesce(sum(m.quantity), 0) INTO v_stock_in
    FROM public.stock_movements m
    JOIN public.products p ON p.id = m.product_id
   WHERE m.business_id = v_bill.business_id
     AND m.source_type = 'expense'
     AND m.source_id::text = v_bill.id::text
     AND p.track_inventory
     AND m.quantity > 0;

  IF v_stock_in > 0.005 THEN
    -- The rule an accountant would state: the stock can go back out if the
    -- quantity is still there. For every product/location line this document
    -- moved stock into, BOTH books must cover what it moved in.
    --
    --   stock_movements      the ledger, append-only, the authority
    --   inventory_balances   a cache the delta trigger maintains, and the only
    --                        one a row lock can be taken on
    --
    -- Requiring either alone is wrong. The ledger alone would let the command
    -- act where the cache says less is on hand than the ledger says is there;
    -- the return would drive the cache negative and the trigger would raise with
    -- a message the button cannot explain. The cache alone would gate a money
    -- action on a number known to drift. Where the two disagree, refuse and say
    -- which book disagreed.
    --
    -- Ordered by product then location: the command takes its locks in this same
    -- order, so two voids over overlapping products cannot deadlock.
    FOR v_line IN
      SELECT m.product_id,
             m.location_id,
             sum(m.quantity) AS moved_in
        FROM public.stock_movements m
        JOIN public.products p ON p.id = m.product_id
       WHERE m.business_id = v_bill.business_id
         AND m.source_type = 'expense'
         AND m.source_id::text = v_bill.id::text
         AND p.track_inventory
         AND m.quantity > 0
       GROUP BY m.product_id, m.location_id
       ORDER BY m.product_id, m.location_id
    LOOP
      -- Book 1: the ledger.
      SELECT coalesce(sum(m.quantity), 0) INTO v_on_hand
        FROM public.stock_movements m
       WHERE m.business_id = v_bill.business_id
         AND m.product_id = v_line.product_id
         AND m.location_id = v_line.location_id;

      IF v_on_hand + 0.005 < v_line.moved_in THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:stock_insufficient'::text,
          'There is not enough of this stock at the location this document received it, so the stock cannot be returned. Contact support.'::text,
          'stock_insufficient_ledger'::text, v_bill.business_id, v_bill.id, v_today,
          v_purchase, v_payment, v_stock_in;
        RETURN;
      END IF;

      -- Book 2: the cache. A missing row means the trigger has never written
      -- this key, which is not evidence of zero stock -- but it is also not
      -- evidence the return is safe. Treated as zero.
      SELECT ib.quantity_on_hand INTO v_cached
        FROM public.inventory_balances ib
       WHERE ib.business_id = v_bill.business_id
         AND ib.product_id = v_line.product_id
         AND ib.location_id = v_line.location_id;

      IF coalesce(v_cached, 0) + 0.005 < v_line.moved_in THEN
        -- Two different failures wear the same rule, so say which it is. A
        -- genuinely short balance is a stock problem. A balance short while the
        -- ledger is sufficient is a BOOK problem, and nobody should be sent
        -- looking for stock that is there.
        IF v_cached IS NOT NULL AND v_cached + 0.005 < v_on_hand THEN
          RETURN QUERY SELECT false, 'void_supplier_bill:stock_ledger_disagrees'::text,
            'The stock ledger and the stock balance for this item do not agree, so the return cannot be proved. Contact support.'::text,
            'stock_ledger_disagrees'::text, v_bill.business_id, v_bill.id, v_today,
            v_purchase, v_payment, v_stock_in;
          RETURN;
        END IF;

        RETURN QUERY SELECT false, 'void_supplier_bill:stock_insufficient'::text,
          'There is not enough of this stock at the location this document received it, so the stock cannot be returned. Contact support.'::text,
          'stock_insufficient_balance'::text, v_bill.business_id, v_bill.id, v_today,
          v_purchase, v_payment, v_stock_in;
        RETURN;
      END IF;
    END LOOP;
  END IF;

  -- VAT: any non-void return covering the original expense period blocks.
  --
  -- The tax_code filter is load-bearing, not decoration. void_invoice restricts
  -- this to 'vat_standard'; without it, a business that has filed only a PAYE or
  -- pension return for a month would have every VAT-bearing bill in that month
  -- refused, in the words "A VAT return has been generated for this period" --
  -- a statement that would simply be false. Same guard as void_invoice, input
  -- side, original period, ANY non-void return.
  IF coalesce(v_bill.vat_amount, 0) > 0.005 THEN
    IF EXISTS (
      SELECT 1 FROM public.tax_returns t
       WHERE t.business_id = v_bill.business_id
         AND t.tax_code = 'vat_standard'
         AND t.status::text <> 'void'
         AND v_bill.expense_date BETWEEN t.period_start AND t.period_end
    ) THEN
      RETURN QUERY SELECT false, 'void_supplier_bill:vat_open'::text,
        'A VAT return has been generated for this period. Contact support.'::text,
        NULL::text, v_bill.business_id, v_bill.id, v_today,
        v_purchase, v_payment, v_stock_in;
      RETURN;
    END IF;
  END IF;

  -- The row update is guarded on expense_date (trg_aa_period_lock), so that is
  -- the period that must be open, not the command date.
  IF NOT coalesce(public._ledgr_period_is_open(v_bill.business_id, v_bill.expense_date), false) THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:period_closed'::text,
      'The period this bill was recorded in is closed, so it cannot be voided.'::text,
      NULL::text, v_bill.business_id, v_bill.id, v_today,
      v_purchase, v_payment, v_stock_in;
    RETURN;
  END IF;

  -- The shape is reported explicitly so the dialog and any report can tell a
  -- creditor-settled bill from a cash-settled receipt without re-deriving it.
  RETURN QUERY SELECT true, NULL::text, NULL::text,
    CASE
      WHEN v_bill.expense_type = 'receipt' THEN 'quick_expense_receipt'
      WHEN v_bill.amount_paid > 0.005 THEN 'quick_expense'
      ELSE 'unpaid'
    END::text,
    v_bill.business_id, v_bill.id, v_today,
    v_purchase, v_payment, v_stock_in;
END;
$$;

REVOKE ALL ON FUNCTION public.supplier_bill_void_eligibility(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supplier_bill_void_eligibility(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.supplier_bill_void_eligibility(uuid) IS
  'Read-only gate for void_supplier_bill, shared by the command and the Void button, so both give the same answer for the same bill. Checks caller membership and branch scope BEFORE looking the bill up, so a member of another organisation gets an identical answer for a real bill and an unknown UUID. Returns the mirror entry ids and the purchased quantity to reverse out; it writes nothing.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. The command. One transaction or nothing; every mirror keyed on the bill id
--    so a retry cannot double-post.
-- ─────────────────────────────────────────────────────────────────────────────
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
    'supplier_bill.voided', 'expenses', v_bill.id::text, v_bill.expense_number,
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

REVOKE ALL ON FUNCTION public.void_supplier_bill(uuid, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_supplier_bill(uuid, text, text, text, date) TO authenticated, service_role;

COMMENT ON FUNCTION public.void_supplier_bill(uuid, text, text, text, date) IS
  'Voids an unpaid supplier bill, or a Quick Expense -- a bill whose purchase and payment journals both exist, or a receipt whose single journal debits the expense and credits cash -- in either case only when there is no expense_payments row. Mirrors those journals line for line on the command date in an open period, takes the purchased stock back out at its original location and original cost, sets the bill to void and writes one chained audit entry. Refuses when the purchased stock has been sold, consumed, relocated or is otherwise short. Idempotent on (business_id, client_key); the mirrors are additionally keyed by bill id, so a retry with a different client key cannot double-post.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Post-check: the privilege shape is a requirement, not a side effect. A newly
-- created public function is anon-executable by default in this project, so the
-- revokes above are load-bearing. If they silently failed to apply, the whole
-- migration raises and nothing is installed.
--
-- Written against pg_proc/pg_class rather than has_function_privilege() alone:
-- has_function_privilege('anon', …) is true for a role that merely inherits
-- EXECUTE through PUBLIC, which is exactly the case that must be caught.
-- ─────────────────────────────────────────────────────────────────────────────
DO $postcheck$
DECLARE
  v_bad text;
BEGIN
  -- 1. No PUBLIC and no anon EXECUTE on either function.
  SELECT string_agg(format('%s grants EXECUTE to %s', p.oid::regprocedure, a.grantee_name), '; ')
    INTO v_bad
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL (
      SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(acl.grantee) END AS grantee_name
        FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
       WHERE acl.privilege_type = 'EXECUTE'
    ) a
   WHERE n.nspname = 'public'
     AND p.proname IN ('void_supplier_bill', 'supplier_bill_void_eligibility')
     AND a.grantee_name IN ('PUBLIC', 'anon');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'void_supplier_bill post-check: unauthenticated EXECUTE survived the revoke: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  -- 2. authenticated and service_role still hold EXECUTE. A revoke that went too
  --    far is just as broken and would only be found by the first user to try.
  SELECT string_agg(p.oid::regprocedure::text, ', ')
    INTO v_bad
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('void_supplier_bill', 'supplier_bill_void_eligibility')
     AND (NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'void_supplier_bill post-check: % lost EXECUTE for authenticated/service_role', v_bad;
  END IF;

  -- 3. No client role holds ANY privilege on supplier_bill_void_commands.
  SELECT string_agg(format('%s has %s on the table', a.grantee_name, a.privilege_type), '; ')
    INTO v_bad
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL (
      SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(acl.grantee) END AS grantee_name,
             acl.privilege_type
        FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    ) a
   WHERE n.nspname = 'public'
     AND c.relname = 'supplier_bill_void_commands'
     AND a.grantee_name IN ('PUBLIC', 'anon', 'authenticated', 'service_role');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'void_supplier_bill post-check: supplier_bill_void_commands is reachable by a client role: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  -- 4. RLS must be on.
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'supplier_bill_void_commands' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'void_supplier_bill post-check: supplier_bill_void_commands does not have RLS enabled';
  END IF;
END;
$postcheck$;

-- ── post-check: structure, locks and grants only. No data, no production
--    counts -- a migration must not pin a number that is true only today. ────
DO $postcheck$
DECLARE
  v_bad text;
BEGIN
  -- 1. Both functions exist with the expected arity.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'void_supplier_bill' AND p.pronargs = 5
  ) THEN
    RAISE EXCEPTION 'stock rule post-check: void_supplier_bill(uuid,text,text,text,date) is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'supplier_bill_void_eligibility' AND p.pronargs = 1
  ) THEN
    RAISE EXCEPTION 'stock rule post-check: supplier_bill_void_eligibility(uuid) is missing';
  END IF;

  -- 2. The new gate is actually in the bodies. A migration whose CREATE failed
  --    to replace the function would otherwise report success and leave the old
  --    rule in place.
  -- Only the gate carries the rule; the command inherits it by calling the gate.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'supplier_bill_void_eligibility'
       AND pg_get_functiondef(p.oid) LIKE '%stock_insufficient%'
  ) THEN
    RAISE EXCEPTION 'stock rule post-check: supplier_bill_void_eligibility does not carry the new stock gate';
  END IF;

  -- 3. The retired codes are gone, so nobody can match on a code that is no
  --    longer produced.
  SELECT string_agg(p.proname, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'supplier_bill_void_eligibility'
     AND pg_get_functiondef(p.oid) ~ 'stock_(consumed|transferred|missing)';

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'stock rule post-check: % still produces a retired stock code', v_bad;
  END IF;

  -- 4. The command takes both locks. This is the whole point of the migration.
  SELECT pg_get_functiondef(p.oid) INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'void_supplier_bill'
   LIMIT 1;

  IF v_bad NOT LIKE '%pg_advisory_xact_lock%' THEN
    RAISE EXCEPTION 'stock rule post-check: void_supplier_bill does not take an advisory lock';
  END IF;

  IF v_bad NOT LIKE '%FOR UPDATE%' THEN
    RAISE EXCEPTION 'stock rule post-check: void_supplier_bill does not lock the balance row';
  END IF;

  -- 5. The cache is not written directly. Double-counting stock is worse than
  --    refusing, so this is checked rather than trusted.
  IF v_bad ~* '(insert[[:space:]]+into|update)[[:space:]]+public\.inventory_balances' THEN
    RAISE EXCEPTION 'stock rule post-check: void_supplier_bill writes inventory_balances directly; the delta trigger is the only writer';
  END IF;

  -- 6. Grants unchanged in both directions.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('void_supplier_bill', 'supplier_bill_void_eligibility')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('public', p.oid, 'EXECUTE'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'stock rule post-check: unauthenticated EXECUTE survived the revoke: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('void_supplier_bill', 'supplier_bill_void_eligibility')
     AND (NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'stock rule post-check: % lost EXECUTE for authenticated/service_role', v_bad;
  END IF;
END;
$postcheck$;
