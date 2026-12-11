-- ─────────────────────────────────────────────────────────────────────────────
-- void_supplier_bill resolver + the shared cash-account rule
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Three things, one migration, no schema change (one new function, no table).
--
-- 1. THE CASH-ACCOUNT RULE MOVES INTO ONE HELPER.
--
--    "Is this a cash or bank account?" was answered differently in two places,
--    and neither answer was the one the rest of the product uses:
--
--      void_supplier_bill (receipt arm)   is_bank_account OR code LIKE '11%'
--      _ledgr_invoice_void_journals       any asset that is not AR or inventory
--
--    `code LIKE '11%'` is a prefix, not a list. Production carries 1100 Current
--    Assets, 1120 Bank Accounts, 1130 Accounts Receivable, 1131 Trade Debtors,
--    1132 Other Debtors, 1134 WHT Recoverable, 1140 Inventories, 1150 Prepaid
--    Expenses and 1160 Short-term Investments under 11xx — every one of them
--    admitted as a "cash or bank account" by that test. A Quick Expense receipt
--    that credited Accounts Payable 2110 would still be voided, because the test
--    never looked at what the credit side actually was.
--
--    The product already has the right rule, written three times by hand in
--    v_cash_flow_* and the AI cash views:
--
--        is_bank_account OR code IN ('1110','1115','1125','1126')
--
--    That is: flagged as a bank account, or one of the four cash and
--    mobile-money codes (Cash on Hand, Petty Cash, Airtel Money, TNM Mpamba).
--    It is now `ledgr_private._ledgr_is_cash_account(public.accounts)`, and it
--    requires account_type = 'asset' so a flagged EXPENSE account can never be
--    a tender — production carries 5121/5122 as expense accounts with
--    is_bank_account = true, and the old flag-only test accepted them.
--
--    Applied to BOTH commands: void_supplier_bill and the invoice resolver.
--
-- 2. REVERSED JOURNALS ARE EXCLUDED, AND NOTHING IS REDUCED TO LIMIT 1.
--
--    The supplier-bill gate found the purchase journal, the payment journal and
--    the linked-record set each with `ORDER BY entry_date, created_at LIMIT 1`
--    over a filter that let `status = 'reversed'` through. That is three
--    separate defects on documents that in production carry both a 'posted'
--    entry and its 'reversed' original:
--
--      * the purchase could resolve to the REVERSED original rather than the
--        live one, and the command would post a mirror of an entry that has
--        already been mirrored — cash out twice;
--      * the settlement could resolve to a reversed payment;
--      * two live journals of one role silently collapsed to the earlier one
--        instead of being reported.
--
--    The invoice resolver was rebuilt this way in 20270215000000 and is the
--    template: every candidate entry carries a named `exclusion`, only
--    unexcluded rows reach a role, and the count per role decides refuse /
--    proceed. Exactly one live sale and exactly one live settlement, or the
--    document is not correctable and the screen says which.
--
--    Exclusions, each in exactly one place:
--      not_posted      status <> 'posted'
--      reversal_source source_type = 'reversal'
--      reversal_mirror a mirror of one of this bill's own void commands, so a
--                      retry after a partial void cannot resolve the mirror as
--                      the thing to mirror again
--
--    Note what is NOT excluded and why: a settlement `source_type` of
--    'expense_payment' AND 'expense' are both accepted, because save_quick_
--    expense writes the single cash-settled entry tagged 'expense'. That is why
--    the settlement is found by "is not the purchase" rather than by
--    source_type, and it is also why a second 'expense'-tagged entry that is not
--    the purchase counts as a second settlement and is refused as ambiguous
--    rather than picked.
--
-- 3. THE COMMAND RESOLVES AND MIRRORS THE SAME PAIR THE GATE REPORTED.
--
--    The command re-runs the gate inside its own transaction and mirrors
--    v_elig.purchase_entry_id / payment_entry_id, so it inherits all of the
--    above without a second copy of the rules.
--
-- REFUSALS
--
--   Two new codes, both reconciliation-family because both mean "the ledger
--   does not say what it must for this to be correctable":
--
--     void_supplier_bill:reconciliation   shape 'ambiguous_purchase'
--       This bill has N live purchase journals, so the void cannot tell which
--       one to reverse. Contact support.
--
--     void_supplier_bill:reconciliation   shape 'ambiguous_payment'
--       This bill has N live payment journals, so the void cannot tell which
--       one to reverse. Contact support.
--
--   No existing refusal code, message, shape or return column changes.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. The shared cash-account rule.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS ledgr_private;

CREATE OR REPLACE FUNCTION ledgr_private._ledgr_is_cash_account(p_account public.accounts)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  -- The one definition. Kept in SQL so it inlines into the calling plan, and
  -- kept IMMUTABLE because it reads only the row it is handed.
  --
  --   account_type = 'asset'   a flagged expense account is not a tender
  --   is_bank_account          the flag the bank-account picker sets
  --   code IN (...)            the four cash and mobile-money accounts
  --
  -- 1110 Cash on Hand, 1115 Petty Cash, 1125 Airtel Money, 1126 TNM Mpamba.
  -- These are the codes the cash-flow views already treat as cash. A bank
  -- account the business added itself is caught by is_bank_account, not by its
  -- code, which is why the list does not need to grow with every new bank.
  SELECT p_account.account_type::text = 'asset'
     AND (
       coalesce(p_account.is_bank_account, false)
       OR p_account.code IN ('1110', '1115', '1125', '1126')
     );
$$;

REVOKE ALL ON FUNCTION ledgr_private._ledgr_is_cash_account(public.accounts)
  FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION ledgr_private._ledgr_is_cash_account(public.accounts) IS
  'The single cash-or-bank-account test: an ASSET account that is flagged as a bank account or carries one of the cash and mobile-money codes 1110/1115/1125/1126. Used by void_supplier_bill and the invoice void resolver so the two cannot disagree, and so a prefix such as 11% can never again admit receivables, inventory or prepayments as a tender.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. The invoice resolver, re-issued to use the shared rule.
-- ─────────────────────────────────────────────────────────────────────────────
-- Re-issued from the CURRENT body (post-CORE-007), not from 20270215000000:
-- that file has since been superseded, and rebuilding from it would have
-- silently reverted the audit resource_id fix in 20270213000000. The receipt
-- arm is the only change; everything else is byte-identical to the running
-- definition.
CREATE OR REPLACE FUNCTION public._ledgr_invoice_void_journals(p_business_id uuid, p_invoice_id uuid)
 RETURNS TABLE(sale_entry_id uuid, receipt_entry_id uuid, cogs_entry_id uuid, sale_candidates integer, receipt_candidates integer, cogs_candidates integer, journal_refusal text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_ar CONSTANT text := '1131';
  v_settlement_prefix text := 'invoice:' || p_invoice_id::text || ':settlement:';
BEGIN
  sale_entry_id := NULL;
  receipt_entry_id := NULL;
  cogs_entry_id := NULL;
  sale_candidates := 0;
  receipt_candidates := 0;
  cogs_candidates := 0;

  -- One pass, and the exclusion is named rather than implied: `candidate`
  -- records WHY an entry is out of the running, and `live` is everything with no
  -- reason. An invoice may mirror only `live`.
  --
  --   not_posted       the entry never posted, so there is nothing to mirror.
  --                    A reversal written by reverse_journal_entry leaves the
  --                    ORIGINAL at 'reversed' and the MIRROR at 'posted', so
  --                    this catches the original in that pair.
  --
  --   reversal_source  the entry's own source_type is 'reversal' — what both
  --                    reverse_invoice_payment and reverse_journal_entry write,
  --                    and what catches the mirror in that same pair.
  --
  --   reversal_mirror  the entry is the reversal_journal_entry_id recorded on
  --                    one of this invoice's payment rows. This is the #402
  --                    link, and it is authoritative even if a historical
  --                    writer used a different source_type.
  --
  --   reversed_settlement
  --                    the entry is the journal_entry_id of a payment that HAS
  --                    been reversed. The settlement itself is still 'posted' —
  --                    the reversal did not rewrite it, it posted a mirror — so
  --                    without this test the settlement of a reversed payment
  --                    keeps resolving as a receipt and the void posts a
  --                    SECOND mirror of cash that has already come back.
  --
  -- The last three are what the owner's rule names: a reversed settlement
  -- journal, and its mirror, never resolve as a sale or a receipt.
  --
  -- Without them, a reversal mirror on a record_invoice_payment settlement
  -- classifies as a RECEIPT (cash-debit / AR-credit) and the void posts a third
  -- entry mirroring it, taking cash back out of a document whose cash the
  -- reversal already returned.
  WITH candidate AS (
    SELECT e.id,
           e.posting_key,
           CASE
             WHEN e.status::text <> 'posted' THEN 'not_posted'
             WHEN coalesce(e.source_type, '') = 'reversal' THEN 'reversal_source'
             WHEN EXISTS (
                    SELECT 1
                      FROM public.invoice_payments ip
                     WHERE ip.invoice_id = p_invoice_id
                       AND ip.business_id = p_business_id
                       AND ip.reversal_journal_entry_id = e.id
                  ) THEN 'reversal_mirror'
             WHEN EXISTS (
                    SELECT 1
                      FROM public.invoice_payments ip
                     WHERE ip.invoice_id = p_invoice_id
                       AND ip.business_id = p_business_id
                       AND ip.journal_entry_id = e.id
                       AND ip.reversal_journal_entry_id IS NOT NULL
                  ) THEN 'reversed_settlement'
           END AS exclusion
      FROM public.journal_entries e
     WHERE e.business_id = p_business_id
       AND e.source_id::text = p_invoice_id::text
  ),
  live AS (
    SELECT id, posting_key
      FROM candidate
     WHERE exclusion IS NULL
  ),
  j AS (
    SELECT e.id,
           e.posting_key,
           CASE
             WHEN EXISTS (SELECT 1 FROM public.journal_lines l
                            JOIN public.accounts a ON a.id = l.account_id
                           WHERE l.journal_entry_id = e.id
                             AND l.is_debit AND a.code = c_ar)
              AND EXISTS (SELECT 1 FROM public.journal_lines l
                            JOIN public.accounts a ON a.id = l.account_id
                           WHERE l.journal_entry_id = e.id
                             AND NOT l.is_debit AND a.account_type::text = 'income')
               THEN 'sale'
             WHEN EXISTS (SELECT 1 FROM public.journal_lines l
                            JOIN public.accounts a ON a.id = l.account_id
                           WHERE l.journal_entry_id = e.id
                             AND l.is_debit
                             AND ledgr_private._ledgr_is_cash_account(a))
              AND EXISTS (SELECT 1 FROM public.journal_lines l
                            JOIN public.accounts a ON a.id = l.account_id
                           WHERE l.journal_entry_id = e.id
                             AND NOT l.is_debit AND a.code = c_ar)
               THEN 'receipt'
           END AS role
      FROM live e
  ),
  classified AS (
    SELECT * FROM j WHERE role IS NOT NULL
  ),
  sale_pool AS (
    SELECT id,
           (posting_key IS NOT NULL AND posting_key NOT LIKE v_settlement_prefix || '%') AS keyed
      FROM classified WHERE role = 'sale'
  ),
  receipt_pool AS (
    SELECT id,
           (posting_key IS NOT NULL AND posting_key LIKE v_settlement_prefix || '%') AS keyed
      FROM classified WHERE role = 'receipt'
  ),
  sale_pick AS (
    SELECT coalesce(
             (array_agg(id ORDER BY id) FILTER (WHERE keyed))[1],
             (array_agg(id ORDER BY id) FILTER (WHERE NOT keyed))[1]
           ) AS id,
           count(*) FILTER (WHERE keyed) AS keyed_n,
           count(*) FILTER (WHERE NOT keyed) AS unkeyed_n
      FROM sale_pool
  ),
  receipt_pick AS (
    SELECT coalesce(
             (array_agg(id ORDER BY id) FILTER (WHERE keyed))[1],
             (array_agg(id ORDER BY id) FILTER (WHERE NOT keyed))[1]
           ) AS id,
           count(*) FILTER (WHERE keyed) AS keyed_n,
           count(*) FILTER (WHERE NOT keyed) AS unkeyed_n
      FROM receipt_pool
  )
  SELECT sp.id,
         rp.id,
         (sp.keyed_n + sp.unkeyed_n)::integer,
         (rp.keyed_n + rp.unkeyed_n)::integer
    INTO sale_entry_id, receipt_entry_id, sale_candidates, receipt_candidates
    FROM sale_pick sp, receipt_pick rp;

  -- ── Cost of goods ─────────────────────────────────────────────────────────
  -- Same exclusion, expressed through the same two tests: 'not_posted' by the
  -- status filter, 'reversal_source' because a reversal is never stamped
  -- source_type 'inventory_cogs'. 'reversal_mirror' and 'reversed_settlement'
  -- cannot apply — neither points at a COGS entry — so they are deliberately
  -- not repeated here. Keeping a redundant copy of one arm was what made the
  -- post-check unable to tell a live exclusion from a dead one.
  SELECT count(*), (array_agg(e.id ORDER BY e.id))[1]
    INTO cogs_candidates, cogs_entry_id
    FROM public.journal_entries e
   WHERE e.business_id = p_business_id
     AND e.source_type = 'inventory_cogs'
     AND e.source_id::text = p_invoice_id::text
     AND e.status::text = 'posted';

  IF sale_candidates = 0 THEN
    journal_refusal := 'void_invoice:missing_sale';
  ELSIF sale_candidates > 1 THEN
    journal_refusal := 'void_invoice:ambiguous_sale';
  ELSIF receipt_candidates > 1 THEN
    journal_refusal := 'void_invoice:ambiguous_receipt';
  END IF;

  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public._ledgr_invoice_void_journals(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._ledgr_invoice_void_journals(uuid, uuid) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. void_supplier_bill's gate, and its command unchanged.
-- ─────────────────────────────────────────────────────────────────────────────
-- The gate is re-issued from the CURRENT body, with the cash rule, the two
-- live-entry resolvers and the linked-record set changed. The command is
-- reproduced verbatim from the current definition so the audit resource_id
-- fix in 20270213000000 is preserved -- it passes v_bill.id with no cast, which
-- is the only shape accepted by both the text column in this repository and the
-- uuid column in production.
CREATE OR REPLACE FUNCTION public.supplier_bill_void_eligibility(p_expense_id uuid)
 RETURNS TABLE(eligible boolean, refusal_code text, refusal_message text, shape text, business_id uuid, expense_id uuid, command_date date, purchase_entry_id uuid, payment_entry_id uuid, stock_to_reverse numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_bill public.expenses%ROWTYPE;
  v_role text;
  v_member boolean := false;
  v_biz uuid;
  v_today date := current_date;
  v_rows integer := 0;
  v_purchase uuid;
  v_purchase_n integer := 0;
  v_payment uuid;
  v_payment_n integer := 0;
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

  -- ── The purchase journal: exactly one LIVE entry ──────────────────────────
  --
  -- This used to be `status IN ('posted','reversed') ... ORDER BY ... LIMIT 1`.
  -- Both halves were wrong. A 'reversed' original is a real row in production
  -- (reverse_journal_entry leaves the original at 'reversed' and posts a
  -- mirror), so the scan could land on the reversed one and the command would
  -- post a second mirror of an entry that had already been mirrored -- cash out
  -- twice. And LIMIT 1 meant two live purchase journals were decided by
  -- entry_date rather than reported, so the void silently reversed whichever
  -- was older.
  --
  -- Now every candidate is excluded by name, only unexcluded rows count, and
  -- the count decides: zero is missing, more than one is ambiguous, and
  -- neither is ever reduced to a single pick.
  WITH candidate AS (
    SELECT e.id,
           CASE
             WHEN e.status::text <> 'posted' THEN 'not_posted'
             WHEN coalesce(e.source_type, '') = 'reversal' THEN 'reversal_source'
             WHEN EXISTS (
                    SELECT 1
                      FROM public.supplier_bill_void_commands c
                     WHERE c.business_id = v_bill.business_id
                       AND c.expense_id = v_bill.id
                       AND (c.purchase_mirror_entry_id = e.id
                            OR c.payment_mirror_entry_id = e.id)
                  ) THEN 'reversal_mirror'
           END AS exclusion
      FROM public.journal_entries e
     WHERE e.business_id = v_bill.business_id
       AND e.source_type = 'expense'
       AND e.source_id::text = v_bill.id::text
  ),
  live AS (SELECT id FROM candidate WHERE exclusion IS NULL)
  SELECT count(*)::integer, (array_agg(id ORDER BY id))[1]
    INTO v_purchase_n, v_purchase
    FROM live;

  IF v_purchase IS NULL THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
      'The purchase journal is missing for this bill. Contact support.'::text,
      'unpaid'::text, v_bill.business_id, v_bill.id, v_today,
      NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  IF v_purchase_n > 1 THEN
    RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
      format('This bill has %s live purchase journals, so the void cannot tell which one to reverse. Contact support.', v_purchase_n)::text,
      'ambiguous_purchase'::text, v_bill.business_id, v_bill.id, v_today,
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
      -- Same rule as the purchase: exactly one live settlement, or refuse.
      -- `source_type IN ('expense_payment','expense')` is kept deliberately --
      -- save_quick_expense tags its single cash-settled entry 'expense', so the
      -- settlement is identified by "is not the purchase" and not by
      -- source_type. That is also why a second live 'expense' entry that is not
      -- the purchase counts as a second settlement and is refused rather than
      -- picked.
      WITH candidate AS (
        SELECT e.id,
               CASE
                 WHEN e.status::text <> 'posted' THEN 'not_posted'
                 WHEN coalesce(e.source_type, '') = 'reversal' THEN 'reversal_source'
                 WHEN EXISTS (
                        SELECT 1
                          FROM public.supplier_bill_void_commands c
                         WHERE c.business_id = v_bill.business_id
                           AND c.expense_id = v_bill.id
                           AND (c.purchase_mirror_entry_id = e.id
                                OR c.payment_mirror_entry_id = e.id)
                      ) THEN 'reversal_mirror'
               END AS exclusion
          FROM public.journal_entries e
         WHERE e.business_id = v_bill.business_id
           AND e.source_type IN ('expense_payment', 'expense')
           AND e.source_id::text = v_bill.id::text
           AND e.id <> v_purchase
      ),
      live AS (SELECT id FROM candidate WHERE exclusion IS NULL)
      SELECT count(*)::integer, (array_agg(id ORDER BY id))[1]
        INTO v_payment_n, v_payment
        FROM live;

      IF v_payment IS NULL THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
          'The payment journal is missing for this bill. Contact support.'::text,
          'quick_expense'::text, v_bill.business_id, v_bill.id, v_today,
          v_purchase, NULL::uuid, 0::numeric;
        RETURN;
      END IF;

      IF v_payment_n > 1 THEN
        RETURN QUERY SELECT false, 'void_supplier_bill:reconciliation'::text,
          format('This bill has %s live payment journals, so the void cannot tell which one to reverse. Contact support.', v_payment_n)::text,
          'ambiguous_payment'::text, v_bill.business_id, v_bill.id, v_today,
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
           AND ledgr_private._ledgr_is_cash_account(a)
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
  -- Reversed originals are excluded here too. This set is what the linked_*
  -- refusals test against, and a link held by a journal that has already been
  -- reversed is history: the record it points at was settled by the mirror, not
  -- by the original. Including 'reversed' made every linked check answer for an
  -- entry the command would never mirror.
  SELECT coalesce(array_agg(e.id), '{}'::uuid[]) INTO v_journals
    FROM public.journal_entries e
   WHERE e.business_id = v_bill.business_id
     AND e.source_id::text = v_bill.id::text
     AND e.source_type IN ('expense', 'expense_payment')
     AND e.status::text = 'posted'
     AND coalesce(e.source_type, '') <> 'reversal';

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
$function$;


CREATE OR REPLACE FUNCTION public.void_supplier_bill(p_expense_id uuid, p_client_key text, p_reason_category text, p_reason_text text, p_command_date date DEFAULT NULL::date)
 RETURNS TABLE(expense_id uuid, already_processed boolean, purchase_mirror_entry_id uuid, payment_mirror_entry_id uuid, stock_reversed numeric, audit_log_id bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

REVOKE ALL ON FUNCTION public.supplier_bill_void_eligibility(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supplier_bill_void_eligibility(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.void_supplier_bill(uuid, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_supplier_bill(uuid, text, text, text, date) TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Post-check.
-- ─────────────────────────────────────────────────────────────────────────────
-- Asserts the bodies this migration just wrote, matching on CODE rather than on
-- prose: comments are stripped first, and the assertions name whole SQL
-- constructs (a helper call, a refusal shape) rather than marker strings that a
-- comment could satisfy.
DO $postcheck$
DECLARE
  v_helper text;
  v_res text;
  v_gate text;
  v_cmd text;
  v_bad text;
BEGIN
  -- Comments are stripped here too. Without that, the helper's own prose --
  -- "account_type = 'asset'   a flagged expense account is not a tender" --
  -- satisfies the 'asset' test after the code has dropped it, which is the
  -- exact failure mode a marker-based check has.
  SELECT regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') INTO v_helper
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'ledgr_private' AND p.proname = '_ledgr_is_cash_account';
  SELECT regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') INTO v_res
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = '_ledgr_invoice_void_journals';
  SELECT regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') INTO v_gate
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'supplier_bill_void_eligibility';
  SELECT regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') INTO v_cmd
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'void_supplier_bill';

  IF v_helper IS NULL OR v_res IS NULL OR v_gate IS NULL OR v_cmd IS NULL THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: a function body is missing';
  END IF;

  -- 1. The helper is the rule, and it is asset-only.
  IF v_helper NOT LIKE '%is_bank_account%'
     OR v_helper NOT LIKE '%1110%'
     OR v_helper NOT LIKE '%1115%'
     OR v_helper NOT LIKE '%1125%'
     OR v_helper NOT LIKE '%1126%'
     OR v_helper NOT LIKE '%''asset''%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the cash helper is not the documented rule';
  END IF;

  -- 2. Both commands call the helper, and neither keeps the old prefix test.
  IF v_res NOT LIKE '%_ledgr_is_cash_account%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the invoice resolver does not use the shared cash rule';
  END IF;
  IF v_gate NOT LIKE '%_ledgr_is_cash_account%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the supplier-bill gate does not use the shared cash rule';
  END IF;
  IF v_res LIKE '%code NOT IN (c_ar, c_inventory)%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the invoice resolver keeps the old asset-shape receipt test';
  END IF;
  IF v_gate LIKE '%code LIKE ''11%%''' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the supplier-bill gate keeps the 11%% prefix test';
  END IF;

  -- 3. No journal lookup is reduced to LIMIT 1.
  --
  --    Asserted on the construct, not on a comment. The one legitimate LIMIT 1
  --    in these bodies is the membership lookup ("is there a business_users row
  --    for me at all"), a boolean existence test that cannot choose between two
  --    journals, so LIMIT 1 as such is not the thing to forbid.
  --    Production's body carried this ordering on both the purchase and the
  --    settlement lookup. No legitimate path orders journal candidates at all,
  --    so the ordering itself is the construct to assert on.
  IF v_gate LIKE '%ORDER BY e.entry_date, e.created_at%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the gate still orders journal candidates and takes the first';
  END IF;

  -- 4. Both roles resolve through a named exclusion and refuse on ambiguity.
  IF v_gate NOT LIKE '%ambiguous_purchase%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the gate cannot report more than one live purchase';
  END IF;
  IF v_gate NOT LIKE '%ambiguous_payment%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the gate cannot report more than one live settlement';
  END IF;
  IF v_gate NOT LIKE '%THEN ''not_posted''%'
     OR v_gate NOT LIKE '%THEN ''reversal_source''%'
     OR v_gate NOT LIKE '%THEN ''reversal_mirror''%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the gate does not exclude unreleased, reversal and mirror entries by name';
  END IF;

  -- 5. A reversed original is no longer part of the linked-record set.
  IF v_gate LIKE '%status::text IN (''posted'', ''reversed'')%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the gate still treats a reversed journal as live';
  END IF;

  -- 6. The invoice resolver keeps every exclusion it had. Only its receipt arm
  --    changed, and that arm is the helper call asserted above.
  IF v_res NOT LIKE '%THEN ''reversal_mirror''%'
     OR v_res NOT LIKE '%THEN ''reversed_settlement''%'
     OR v_res NOT LIKE '%THEN ''reversal_source''%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the invoice resolver lost an exclusion';
  END IF;

  -- 7. Authority is unchanged on all four entrypoints.
  FOR v_bad IN
    SELECT f.name
      FROM (VALUES
        ('public._ledgr_invoice_void_journals(uuid, uuid)'),
        ('public.supplier_bill_void_eligibility(uuid)'),
        ('public.void_supplier_bill(uuid, text, text, text, date)'),
        ('ledgr_private._ledgr_is_cash_account(public.accounts)')
      ) AS f(name)
  LOOP
    IF has_function_privilege('anon', v_bad, 'EXECUTE') THEN
      RAISE EXCEPTION 'void_supplier_bill resolver post-check: anon can execute %', v_bad;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('authenticated', 'public.void_supplier_bill(uuid, text, text, text, date)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.supplier_bill_void_eligibility(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public._ledgr_invoice_void_journals(uuid, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: a withdrawn authenticated grant';
  END IF;
  IF has_function_privilege('authenticated', 'ledgr_private._ledgr_is_cash_account(public.accounts)', 'EXECUTE') THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the private helper is reachable by authenticated';
  END IF;

  -- 8. The command resolves through the gate rather than re-deriving the pair.
  IF v_cmd NOT LIKE '%supplier_bill_void_eligibility%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the command does not resolve through the gate';
  END IF;

  -- 9. CORE-007 is preserved. 20270213000000 fixed the void audit writers by
  --    passing the id with NO cast, because the column is text in this
  --    repository and uuid in production. Re-issuing either command from an
  --    earlier migration would silently restore the ::text cast and break every
  --    void on production, so it is asserted here.
  --    Only the INSERT is asserted: the hash call keeps ::text on purpose,
  --    because audit_chain_hash takes p_resource_id text on both deployments and
  --    the stored hashes have to stay reproducible. A correct body therefore
  --    carries BOTH shapes -- 'expenses', v_bill.id::text, in the hash call and
  --    'expenses', v_bill.id, in the INSERT -- and losing either one is the
  --    regression, in opposite directions.
  IF v_cmd NOT LIKE '%''expenses'', v_bill.id::text,%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the command changed the audit hash input';
  END IF;
  IF v_cmd NOT LIKE '%''expenses'', v_bill.id,%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the command reverted the CORE-007 audit fix';
  END IF;
  --    _ledgr_invoice_void_journals writes no audit row (the writer is
  --    void_invoice, which this migration does not touch), so CORE-007 applies
  --    to the supplier-bill command only.
  IF v_res NOT LIKE '%journal_refusal%' THEN
    RAISE EXCEPTION 'void_supplier_bill resolver post-check: the invoice resolver lost its refusal output';
  END IF;
END;
$postcheck$;
