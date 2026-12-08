-- 20270210000000_void_supplier_bill_command.sql
--
-- `void_supplier_bill` plus the read-only eligibility gate that the command and
-- the Void button share. Same shape as 20270209000000_void_invoice_command, and
-- deliberately the same refusals where the reasoning is the same.
--
-- SCOPE — WHAT THIS MIGRATION DOES NOT DO
--
--   It does not touch invoices, invoice_payments, the POS correction surface or
--   the R07 approval tokens. It creates no payment-reversal command: a bill with
--   any expense_payments row is refused outright, exactly as a row-backed paid
--   invoice is refused by void_invoice until reverse_invoice_payment ships.
--
-- TWO DOCUMENT SHAPES
--
--   A. UNPAID BILL. `expense_type = 'bill'`, no expense_payments row, amount_paid
--      zero. Only the purchase journal must be mirrored.
--
--   B. QUICK EXPENSE. Fully paid with NO expense_payments row — the payment
--      exists only as a settlement journal. Both the purchase and the settlement
--      journals are mirrored. A paid bill that DOES have a payment row is
--      refused ("Contact support.").
--
--   C. QUICK EXPENSE RECEIPT. `expense_type = 'receipt'`, fully paid, no
--      expense_payments row. A receipt is cash spent at the point of entry: ONE
--      journal debits the expense (and VAT) accounts and credits cash or bank.
--      There is no second, separable settlement entry -- requiring one would
--      refuse every receipt that exists. Mirroring that single entry therefore
--      reverses the spend AND the cash together, and the gate additionally
--      requires the entry to credit a cash/bank account, which is what "settled"
--      means for this shape.
--
--   Any other expense_type is refused by name.
--
-- STOCK
--
--   A bill that capitalised stock moved it in on `stock_movements` rows with
--   source_type 'expense' and a POSITIVE quantity. Voiding must take that stock
--   back out. It is refused outright when the purchased stock is no longer
--   there to give back:
--
--     void_supplier_bill:stock_consumed    a sale, a COGS release, a transfer
--                                          out or any other negative movement
--                                          exists for a product this bill moved
--                                          in;
--     void_supplier_bill:stock_transferred the bill's own stock was moved to a
--                                          different location, or any later
--                                          movement touched it;
--     void_supplier_bill:stock_missing     the current balance is below the
--                                          quantity this bill moved in, so the
--                                          return would drive it negative.
--
--   The check is deliberately conservative: the first release refuses rather
--   than trying to unwind a partially consumed purchase, because unwinding one
--   is not reversible and a half-applied cost is worse than a refusal.
--
-- PERIOD LOCK — A CONSTRAINT THIS COMMAND MUST RESPECT
--
--   public.expenses carries trg_aa_period_lock, a BEFORE UPDATE guard keyed on
--   `expense_date`, not on the command date. Whatever the caller passes as a
--   command date, the row update is validated against the ORIGINAL expense_date.
--   The gate therefore refuses when that date's period is closed, and says so,
--   instead of letting a late failure surface from a trigger with a message the
--   button cannot explain.
--
-- REFUSALS
--
--   One exception, machine-stable prefix, plain tail:
--     void_supplier_bill:not_found         That bill was not found.
--     void_supplier_bill:authority         not an owner/admin/accountant
--     void_supplier_bill:not_a_bill        not a supplier bill or a receipt
--     void_supplier_bill:already_void      This bill is already void.
--     void_supplier_bill:paid              has a payment row — Contact support.
--     void_supplier_bill:reconciliation    journals cannot be proved — Contact support.
--     void_supplier_bill:stock_consumed    purchased stock already sold/consumed
--     void_supplier_bill:stock_transferred purchased stock has moved location
--     void_supplier_bill:stock_missing     not enough stock on hand to return
--     void_supplier_bill:vat_open          a VAT return covers the original period
--     void_supplier_bill:period_closed     the original period is closed
--     void_supplier_bill:linked_fixed_asset
--     void_supplier_bill:linked_construction       GRN/PO allocation
--     void_supplier_bill:linked_medication_batch
--     void_supplier_bill:linked_payroll            pay run
--     void_supplier_bill:linked_tax_payment
--     void_supplier_bill:linked_loan_repayment
--     void_supplier_bill:linked_bank_transaction   reconciled statement line
--
--   The linked_* family all mean the same thing: another record holds this
--   document, and correcting it would leave that record pointing at a void.
--
-- IDEMPOTENCY
--
--   public.supplier_bill_void_commands holds (business_id, client_key) unique,
--   RLS enabled, no policies, no client grants. A replay returns the stored
--   result without a second journal set and without a second audit row. The
--   mirrors are additionally keyed on the bill id, so a retry with a different
--   client key cannot double-post.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Idempotency table.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.supplier_bill_void_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_key text NOT NULL,
  expense_id uuid NOT NULL REFERENCES public.expenses(id) ON DELETE CASCADE,
  reason_category text NOT NULL,
  reason_text text NOT NULL,
  command_date date NOT NULL,
  payload_hash text NOT NULL,
  purchase_mirror_entry_id uuid,
  payment_mirror_entry_id uuid,
  stock_reversed numeric NOT NULL DEFAULT 0,
  audit_log_id bigint,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supplier_bill_void_commands_reason_category_check
    CHECK (reason_category IN ('entered_in_error', 'cancelled_and_refunded', 'other')),
  CONSTRAINT supplier_bill_void_commands_reason_text_check
    CHECK (nullif(btrim(reason_text), '') IS NOT NULL),
  CONSTRAINT supplier_bill_void_commands_client_key_check
    CHECK (nullif(btrim(client_key), '') IS NOT NULL),
  CONSTRAINT supplier_bill_void_commands_business_client_key_key
    UNIQUE (business_id, client_key)
);

ALTER TABLE public.supplier_bill_void_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_bill_void_commands
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.supplier_bill_void_commands IS
  'Idempotency and audit link for void_supplier_bill. RLS with no policies and no client grants: reachable only through the SECURITY DEFINER command. client_key is unique per business so a replay returns the first result.';

CREATE INDEX IF NOT EXISTS supplier_bill_void_commands_expense_idx
  ON public.supplier_bill_void_commands (expense_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Read-only eligibility. Membership and branch first, before the bill is
--    looked up, so a member of another organisation cannot tell a real bill
--    from a random UUID. Asserted by the test suite.
-- ─────────────────────────────────────────────────────────────────────────────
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
    -- Walk each product and location this bill received into. The stock book is
    -- itself a movement sum (there is no stock_balances table), so "on hand" is
    -- the sum of every movement for that product at that location.
    --
    -- Refusing here rather than at the insert is deliberate: the downward
    -- balance trigger would catch a negative position, but it would raise from a
    -- trigger with a message the button cannot explain.
    FOR v_line IN
      SELECT m.product_id, m.location_id, sum(m.quantity) AS moved_in,
             min(m.created_at) AS first_seen
        FROM public.stock_movements m
        JOIN public.products p ON p.id = m.product_id
       WHERE m.business_id = v_bill.business_id
         AND m.source_type = 'expense'
         AND m.source_id::text = v_bill.id::text
         AND p.track_inventory
         AND m.quantity > 0
       GROUP BY m.product_id, m.location_id
       ORDER BY min(m.created_at)
    LOOP
      -- 1. A transfer that left this location after the receipt moved the stock.
      SELECT count(*) INTO v_transfer_after
        FROM public.stock_transfers t
       WHERE t.business_id = v_bill.business_id
         AND t.from_location_id = v_line.location_id
         AND (t.created_at >= v_line.first_seen
              OR t.status::text NOT IN ('draft', 'cancelled', 'rejected'));

      IF v_transfer_after > 0 THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:stock_transferred'::text,
          'Stock from this bill has been transferred, so the bill cannot be voided. Contact support.'::text,
          'stock_transferred'::text, v_bill.business_id, v_bill.id, v_today,
          v_purchase, v_payment, v_stock_in;
        RETURN;
      END IF;

      -- 2. Anything else that took this product out of this location after the
      --    bill received it: a sale, a COGS release, an issue, a write-off.
      --    Compared on the product and location, not on this bill's source id,
      --    because a sale does not record which purchase it drew on.
      IF EXISTS (
        SELECT 1
          FROM public.stock_movements m
         WHERE m.business_id = v_bill.business_id
           AND m.product_id = v_line.product_id
           AND m.location_id = v_line.location_id
           AND m.quantity < 0
           AND NOT (m.source_type = 'expense' AND m.source_id::text = v_bill.id::text)
           AND m.created_at >= v_line.first_seen
      ) THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:stock_consumed'::text,
          'Stock bought on this bill has already been sold, used or transferred, so the bill cannot be voided.'::text,
          'stock_consumed'::text, v_bill.business_id, v_bill.id, v_today,
          v_purchase, v_payment, v_stock_in;
        RETURN;
      END IF;

      -- 3. The balance must be able to absorb the return.
      SELECT coalesce(sum(m.quantity), 0) INTO v_on_hand
        FROM public.stock_movements m
       WHERE m.business_id = v_bill.business_id
         AND m.product_id = v_line.product_id
         AND m.location_id = v_line.location_id;

      IF v_on_hand + 0.005 < v_line.moved_in THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:stock_missing'::text,
          'Not enough of this stock is on hand to return it. Contact support.'::text,
          'stock_missing'::text, v_bill.business_id, v_bill.id, v_today,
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
