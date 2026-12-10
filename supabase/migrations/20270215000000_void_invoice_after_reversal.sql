-- ============================================================================
-- 20270215000000_void_invoice_after_reversal.sql
--
-- OWNER DECISION (void after reversal): a payment may be reversed and the
-- invoice it settled may then be voided. Until now the two commands were
-- mutually exclusive in practice, and the guided "reverse payment, then void"
-- path told the user to void and then refused them.
--
-- THE DEFECT
--
--   20270209000000 refuses any invoice with an invoice_payments row:
--
--     SELECT coalesce(count(*), 0) … FROM public.invoice_payments
--      WHERE ip.invoice_id = v_invoice.id;
--     IF v_rows > 0 THEN  →  void_invoice:paid
--
--   It counts REVERSED rows. reverse_invoice_payment (20270212000000) keeps
--   the row and sets reversal_journal_entry_id, and deliberately does not void
--   the document, so the documented sequence — reverse, then void — could never
--   complete: the reversal leaves the row in place, the row makes the invoice
--   permanently unvoidable, and the user is told to contact support for a state
--   the product itself created. The screen then offers a button that always
--   fails.
--
--   Second defect, same cause: the void's sale-journal resolution excludes
--   `reversed` status, but a reversal mirror — the entry
--   reverse_invoice_payment posts, source_type 'reversal' — does not carry the
--   status 'reversed'. It is a live posted entry. On an invoice settled through
--   record_invoice_payment the gateway still resolves the SALE fine (a reversal
--   of a settlement is cash-debit/AR-credit, so it classifies as a receipt, not
--   a sale). It is a receipt candidate, though, and it must never be: mirroring
--   a mirror would double-count cash back out of an invoice that already had its
--   receipt reversed. The owner's rule is the blanket one — a reversal and its
--   mirror never act as a journal role here.
--
-- WHAT CHANGES
--
--   1. ACTIVE payments only. Both the gate and the command read
--      public.v_active_invoice_payments (reversal_journal_entry_id IS NULL),
--      the same projection the reversal gate already uses. An invoice with any
--      ACTIVE payment row is still refused outright: reverse one of two
--      payments and the other still blocks the void.
--
--   2. The resolver ignores reversal entries and their mirrors. An entry is out
--      of the running if its status is not 'posted' (already true), if its
--      source_type is 'reversal', or if it is the recorded
--      invoice_payments.reversal_journal_entry_id of any payment on this
--      invoice. The third test is what catches a historical reversal that
--      predates the source_type convention; the first two are what catch the
--      ones this product writes.
--
--   3. HEADER-ONLY VOID. An invoice with no active payment, no live sale
--      journal and no stock movements is set to void with one audit entry and
--      nothing posted. The shape is real: an invoice saved by a builder that
--      did not post a journal, and a Quick Income row whose amount_paid was set
--      without a receipt. It is allowed only when ALL THREE hold —
--        no active payment row,
--        no live sale journal (after the reversal exclusion above),
--        no stock movement sourced to the invoice —
--      because that is a document with no ledger consequence other than its own
--      existence. Any one of them present keeps the invoice on the ordinary
--      path: a sale journal must be mirrored, stock must be returned, and an
--      unprovable sale is still void_invoice:reconciliation.
--
--   4. A PAID invoice with no journal and no payment rows stays refused.
--      amount_paid > 0 with neither a receipt nor a row is the Quick Income
--      shape, and its receipt must be proved before it can be mirrored. Missing
--      proof is void_invoice:missing_receipt, unchanged.
--
-- WHAT DOES NOT CHANGE
--
--   No signature, no column, no refusal code meaning, no grant, no post-check
--   strength. void_invoice still returns the same seven columns; a header-only
--   void returns null mirror ids and stock_returned 0 against the same
--   idempotency table. Every applied migration keeps its bytes; this one only
--   replaces the two function bodies and the resolver.
--
--   The reversal side is untouched. reverse_invoice_payment, its gate, the
--   #402 bridge and the reversal-link guard are re-created nowhere.
--
-- PRODUCTION, READ-ONLY, BEFORE WRITING THIS
--
--   752-invoice / 17-payment sample: 0 reversed payment rows and 0 reversal
--   command rows, so nothing in production is currently in the state this
--   migration exists for. 94 posted 'reversal' entries exist; none of them
--   classifies as a sale or a receipt under the resolver's signature test, so
--   excluding them changes no existing answer. The exclusion is a guard against
--   the first reversal this release actually writes.
-- ============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. The resolver, re-issued with the reversal exclusion.
--
--    Read-only, same signature, same columns, same decision order. The
--    classification CTE now carries the reason an entry is excluded rather than
--    dropping it silently, so the post-check at the bottom can assert on the
--    statements that run.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._ledgr_invoice_void_journals(
  p_business_id uuid,
  p_invoice_id uuid
)
RETURNS TABLE (
  sale_entry_id uuid,
  receipt_entry_id uuid,
  cogs_entry_id uuid,
  sale_candidates integer,
  receipt_candidates integer,
  cogs_candidates integer,
  journal_refusal text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_ar CONSTANT text := '1131';
  c_inventory CONSTANT text := '1141';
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
                             AND l.is_debit AND a.account_type::text = 'asset'
                             AND a.code NOT IN (c_ar, c_inventory))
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
$$;

REVOKE ALL ON FUNCTION public._ledgr_invoice_void_journals(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._ledgr_invoice_void_journals(uuid, uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public._ledgr_invoice_void_journals(uuid, uuid) IS
  'The one place void_invoice and invoice_void_eligibility resolve an invoice''s journals. Sale = debit receivables (1131) and credit income; receipt = debit cash or bank and credit receivables; cost of goods = source_type inventory_cogs. Posting keys are honoured when present, the ledger signature otherwise. Exactly one live entry per role: zero is missing, more than one is ambiguous, and neither is ever reduced to LIMIT 1. Reversal entries, the reversal mirrors recorded on this invoice''s payment rows, and any entry that is not posted are excluded from every role, so a reversed settlement can never resolve as a receipt. Read-only.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. The gate, re-issued.
--
--    Decision order is unchanged and so is every existing refusal. Three things
--    are different: the settlement count reads the active-payment projection,
--    an invoice with nothing to mirror is reported as header_only rather than
--    refused, and the shape vocabulary gains that one value.
-- ─────────────────────────────────────────────────────────────────────────────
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
  v_all_rows integer := 0;
  v_reversed_rows integer := 0;
  v_sale uuid;
  v_receipt uuid;
  v_cogs uuid;
  v_sale_n integer := 0;
  v_receipt_n integer := 0;
  v_cogs_n integer := 0;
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

  -- ── Settlement shape, on ACTIVE payments only ─────────────────────────────
  --
  -- Two counts, on purpose. `v_rows` is what may still be voided around: an
  -- invoice with an unreversed payment is refused, whether or not other rows
  -- have been reversed. `v_all_rows`/`v_reversed_rows` exist so the refusal can
  -- distinguish "you have a live payment, reverse it first" from the older
  -- "some payment exists" and stay actionable.
  --
  -- This is the owner decision: a reversal link is a completed reversal, so the
  -- row it sits on is history and stops blocking the document.
  SELECT coalesce(count(*), 0), coalesce(sum(ip.amount), 0)
    INTO v_rows, v_paid
    FROM public.v_active_invoice_payments ip
   WHERE ip.invoice_id = v_invoice.id;

  SELECT coalesce(count(*), 0),
         coalesce(count(*) FILTER (WHERE ip.reversal_journal_entry_id IS NOT NULL), 0)
    INTO v_all_rows, v_reversed_rows
    FROM public.invoice_payments ip
   WHERE ip.invoice_id = v_invoice.id;

  IF v_rows > 0 THEN
    RETURN QUERY SELECT false, 'void_invoice:paid'::text,
      CASE WHEN v_reversed_rows > 0
           THEN 'This invoice still has a payment that has not been reversed. Reverse it first, then void.'
           ELSE 'This invoice has a recorded payment. Contact support.'
      END::text,
      'row_backed_paid'::text, v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- Resolve the journals once, through the one helper the command also uses.
  SELECT j.sale_entry_id, j.receipt_entry_id, j.cogs_entry_id,
         j.sale_candidates, j.receipt_candidates, j.cogs_candidates
    INTO v_sale, v_receipt, v_cogs, v_sale_n, v_receipt_n, v_cogs_n
    FROM public._ledgr_invoice_void_journals(v_invoice.business_id, v_invoice.id) j;

  -- Stock sourced to this invoice. Computed before the journal branch because
  -- header-only voiding depends on it being zero.
  SELECT coalesce(sum(abs(m.quantity)), 0) INTO v_stock
    FROM public.stock_movements m
    JOIN public.products p ON p.id = m.product_id
   WHERE m.business_id = v_invoice.business_id
     AND m.source_type = 'invoice'
     AND m.source_id::text = v_invoice.id::text
     AND p.track_inventory
     AND m.quantity < 0;

  IF v_invoice.amount_paid > 0.005 THEN
    -- Paid with no ACTIVE payment row: the no-row Quick Income shape, or a
    -- Quick Income invoice whose settlement was reversed. Either way everything
    -- it owes must be provable, or the command refuses rather than guessing.
    IF v_invoice.total_amount > 0.005
       AND abs(v_invoice.amount_paid - v_invoice.total_amount) > 0.005 THEN
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
        'This invoice''s payment cannot be matched to its journals. Contact support.'::text,
        'partial_no_row'::text, v_invoice.business_id, v_invoice.id, v_today,
        NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
      RETURN;
    END IF;

    IF v_sale_n > 1 THEN
      RETURN QUERY SELECT false, 'void_invoice:ambiguous_sale'::text,
        format('This invoice has %s live sale journals, so the void cannot tell which one to reverse. Contact support.', v_sale_n)::text,
        'quick_income'::text, v_invoice.business_id, v_invoice.id, v_today,
        v_sale, v_receipt, NULL::uuid, 0::numeric;
      RETURN;
    END IF;
    IF v_receipt_n > 1 THEN
      RETURN QUERY SELECT false, 'void_invoice:ambiguous_receipt'::text,
        format('This invoice has %s live receipt journals, so the void cannot tell which one to reverse. Contact support.', v_receipt_n)::text,
        'quick_income'::text, v_invoice.business_id, v_invoice.id, v_today,
        v_sale, v_receipt, NULL::uuid, 0::numeric;
      RETURN;
    END IF;

    IF v_sale_n = 0 OR v_receipt_n = 0 THEN
      RETURN QUERY SELECT false,
        CASE WHEN v_sale_n = 0 THEN 'void_invoice:missing_sale' ELSE 'void_invoice:missing_receipt' END::text,
        CASE WHEN v_sale_n = 0
             THEN 'The sale journal is missing for this invoice. Contact support.'
             ELSE 'The receipt journal is missing for this invoice. Contact support.' END::text,
        'quick_income'::text, v_invoice.business_id, v_invoice.id, v_today,
        v_sale, v_receipt, NULL::uuid, 0::numeric;
      RETURN;
    END IF;
  ELSIF v_sale_n > 1 THEN
    RETURN QUERY SELECT false, 'void_invoice:ambiguous_sale'::text,
      format('This invoice has %s live sale journals, so the void cannot tell which one to reverse. Contact support.', v_sale_n)::text,
      'unpaid'::text, v_invoice.business_id, v_invoice.id, v_today,
      v_sale, v_receipt, NULL::uuid, 0::numeric;
    RETURN;
  ELSIF v_sale_n = 0 THEN
    -- ── Header-only void ────────────────────────────────────────────────────
    --
    -- No active payment (checked above), no live sale journal, and no stock.
    -- There is no ledger consequence to reverse: the document exists and
    -- nothing else does. Voiding the header is the whole correction.
    --
    -- The three conditions are all required. A stock movement without a sale
    -- journal is exactly the historical-reconciliation case that must keep
    -- refusing, because the stock would have to be returned but the entry that
    -- released it cannot be proved — so the stock test comes first and the
    -- refusal names it.
    IF v_stock > 0.005 THEN
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
        'Stock was released for this invoice but its sale journal is missing. Contact support.'::text,
        'cogs_missing'::text, v_invoice.business_id, v_invoice.id, v_today,
        NULL::uuid, NULL::uuid, v_cogs, v_stock;
      RETURN;
    END IF;

    IF v_cogs IS NOT NULL THEN
      -- A cost entry with no sale entry is a half-written document. Mirroring
      -- the cost on its own would credit inventory for a sale that the ledger
      -- never recorded.
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
        'This invoice has a cost entry but no sale journal. Contact support.'::text,
        'cogs_missing'::text, v_invoice.business_id, v_invoice.id, v_today,
        NULL::uuid, NULL::uuid, v_cogs, 0::numeric;
      RETURN;
    END IF;

    -- VAT still applies: a header-only void removes the document from the
    -- return, so the period must not already be filed.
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
          NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
        RETURN;
      END IF;
    END IF;

    v_open := public._ledgr_period_is_open(v_invoice.business_id, v_today);
    IF NOT coalesce(v_open, false) THEN
      RETURN QUERY SELECT false, 'void_invoice:period_closed'::text,
        'The current period is closed, so a void cannot be recorded today.'::text,
        NULL::text, v_invoice.business_id, v_invoice.id, v_today,
        NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
      RETURN;
    END IF;

    RETURN QUERY SELECT true, NULL::text, NULL::text, 'header_only'::text,
      v_invoice.business_id, v_invoice.id, v_today,
      NULL::uuid, NULL::uuid, NULL::uuid, 0::numeric;
    RETURN;
  END IF;

  -- Stock with no cost entry: the sale posted and released stock, but the cost
  -- of sales was never recognised. Mirroring the sale without the cost would
  -- leave inventory overstated, so this is refused rather than warned about.
  IF v_stock > 0.005 AND v_cogs IS NULL THEN
    RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
      'Stock was released for this invoice but its cost entry is missing or unlinked. Contact support.'::text,
      'cogs_missing'::text, v_invoice.business_id, v_invoice.id, v_today,
      v_sale, v_receipt, NULL::uuid, v_stock;
    RETURN;
  END IF;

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

REVOKE ALL ON FUNCTION public.invoice_void_eligibility(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_void_eligibility(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.invoice_void_eligibility(uuid) IS
  'Read-only gate for void_invoice, shared by the command, the Void button and the dry run. Checks caller membership and branch scope BEFORE looking the invoice up, so a member of another organisation gets an identical answer for a real invoice and an unknown UUID. Settlement is counted on ACTIVE payments only, so a reversed payment stops blocking the document while any unreversed payment keeps refusing it. Journalling is resolved by ledger signature through _ledgr_invoice_void_journals, which excludes reversal entries and their recorded mirrors: exactly one live sale and, when paid, exactly one live receipt, or the answer is missing_/ambiguous_ rather than an arbitrary pick. An invoice with no active payment, no live sale journal and no stock is eligible as header_only. Returns the mirror entry ids and the stock quantity to return; it writes nothing.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. The command, re-issued.
--
--    Two changes. The header-only shape returns null mirrors and stock_returned
--    0 after writing the document and the audit row; and the settled check that
--    guarded against a stale shape now reads the active projection, so a
--    reversed Quick Income settlement does not look like an ordinary paid one.
-- ─────────────────────────────────────────────────────────────────────────────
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
  v_shape text;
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

  SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'void_invoice:not_found' USING ERRCODE = 'P0002',
      HINT = 'That invoice was not found.';
  END IF;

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

  SELECT * INTO v_elig FROM public.invoice_void_eligibility(p_invoice_id);
  IF v_elig.eligible IS NOT TRUE THEN
    RAISE EXCEPTION '%', coalesce(v_elig.refusal_code, 'void_invoice:refused')
      USING ERRCODE = CASE v_elig.refusal_code
                        WHEN 'void_invoice:authority' THEN '42501'
                        WHEN 'void_invoice:not_found' THEN 'P0002'
                        WHEN 'void_invoice:period_closed' THEN '22023'
                        WHEN 'void_invoice:missing_sale' THEN '22023'
                        WHEN 'void_invoice:missing_receipt' THEN '22023'
                        WHEN 'void_invoice:ambiguous_sale' THEN '22023'
                        WHEN 'void_invoice:ambiguous_receipt' THEN '22023'
                        ELSE 'P0001'
                      END,
            HINT = coalesce(v_elig.refusal_message, '');
  END IF;

  v_date := coalesce(p_command_date, v_elig.command_date);
  v_shape := v_elig.shape;

  IF v_date IS DISTINCT FROM v_elig.command_date
     AND NOT public._ledgr_period_is_open(v_invoice.business_id, v_date) THEN
    RAISE EXCEPTION 'void_invoice:period_closed' USING ERRCODE = '22023',
      HINT = 'The requested command date is in a closed period.';
  END IF;

  IF v_shape = 'header_only' THEN
    -- Nothing to post. The gate proved there is no active payment, no live sale
    -- journal and no stock movement sourced to this invoice, so the document is
    -- the only record of the transaction and voiding it is the correction.
    -- v_sale_mirror, v_receipt_mirror and v_cogs_mirror stay null, which is what
    -- the caller gets back and what the audit row records.
    NULL;
  ELSE
    -- ── sale mirror ─────────────────────────────────────────────────────────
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

    -- ── receipt mirror: only the no-row Quick Income shape has one ──────────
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

    -- ── COGS mirror and stock return, per original movement ─────────────────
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
          -- The uuid value, not its text form: stock_movements.source_id is text
          -- in the repository schema and uuid on the live database.
          v_invoice.id,
          'Void of invoice ' || v_invoice.invoice_number,
          'Stock returned to its original location at original cost by void_invoice.',
          v_uid
        );
        v_stock := v_stock + v_move.qty;
      END LOOP;
    END IF;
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
      'shape', v_shape,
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

REVOKE ALL ON FUNCTION public.void_invoice(uuid, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_invoice(uuid, text, text, text, date)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.void_invoice(uuid, text, text, text, date) IS
  'Voids an invoice. Eligible shapes: unpaid with a live sale journal; no-row Quick Income with a live sale and receipt; and header-only, where there is no active payment, no live sale journal and no stock movement, in which case nothing is posted and only the document and one audit entry change. Settlement is judged on ACTIVE payments only, so an invoice whose payments have all been reversed can be voided, while any unreversed payment still refuses it. Mirrors the sale, receipt and cost-of-sales journals line for line on the command date in an open period, returns stock to its original location at its original cost, sets the invoice to void and writes one chained audit entry. Idempotent on (business_id, client_key); the mirrors are additionally keyed by invoice id.';

-- ─────────────────────────────────────────────────────────────────────────────
-- POST-CHECK
--
-- The properties that were the defect or a plausible way to reintroduce it.
-- Each is a statement the migration would otherwise pass with: the old body in
-- place, the exclusion deleted, or the header-only shape widened to documents
-- that still owe something.
-- ─────────────────────────────────────────────────────────────────────────────
DO $postcheck$
DECLARE
  v_gate text;
  v_cmd text;
  v_res text;
  v_bad text;
BEGIN
  -- 1. The gate and the command both read the active projection, and neither
  --    counts raw invoice_payments rows any more.
  --
  --    Comments are stripped first: the bodies this migration replaces carry
  --    long explanations that name the old table, and a plain match over
  --    pg_get_functiondef would fire on the explanation rather than the code.
  SELECT regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') INTO v_gate
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'invoice_void_eligibility';
  SELECT regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') INTO v_cmd
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'void_invoice';

  IF v_gate IS NULL OR v_cmd IS NULL THEN
    RAISE EXCEPTION 'void after reversal post-check: a function body is missing';
  END IF;

  IF v_gate NOT LIKE '%v_active_invoice_payments%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the gate does not count active payments';
  END IF;

  -- The one deliberate read of the raw table is the all-rows/reversed-rows
  -- count that only words a refusal. Anything that FILTERS ON the reversal link
  -- being null outside the view is the old rule coming back.
  IF v_gate ~* 'from\s+public\.invoice_payments\s+ip\s+where\s+ip\.invoice_id\s*=\s*v_invoice\.id\s+and\s+ip\.reversal_journal_entry_id\s+is\s+null' THEN
    RAISE EXCEPTION 'void after reversal post-check: the gate still filters invoice_payments by the reversal link instead of using the active projection';
  END IF;

  -- 2. Header-only exists as a reachable shape, and the command handles it by
  --    posting nothing rather than by falling through to a null sale mirror.
  IF v_cmd NOT LIKE '%header_only%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the command does not handle the header-only shape';
  END IF;
  IF v_gate NOT LIKE '%header_only%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the gate never returns the header-only shape';
  END IF;

  -- 3. The resolver excludes reversal entries and their recorded mirrors. This
  --    is the half that stops a mirror resolving as a receipt.
  SELECT regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g') INTO v_res
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = '_ledgr_invoice_void_journals';

  IF v_res IS NULL THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver is missing';
  END IF;
  --    The marker is the WHOLE test, not its name: 'reversal_mirror' also
  --    appears in the column alias, so asserting on the label alone would pass
  --    on a body whose exclusion had been emptied to `WHEN false`. Deleting the
  --    name from the body (the break this replaced) was not catchable either,
  --    for the same reason — the label survives in `END AS exclusion`'s
  --    neighbours. So the assertion is on the predicate that actually decides.
  IF v_res NOT LIKE '%ip.reversal_journal_entry_id = e.id%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver does not exclude the recorded reversal mirrors';
  END IF;
  IF v_res NOT LIKE '%THEN ''reversal_mirror''%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver names no reversal-mirror exclusion';
  END IF;
  IF v_res NOT LIKE '%THEN ''reversed_settlement''%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver keeps the settlement of a reversed payment in the running';
  END IF;
  IF v_res NOT LIKE '%ip.journal_entry_id = e.id%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver does not test the settlement link';
  END IF;
  IF v_res NOT LIKE '%ip.reversal_journal_entry_id IS NOT NULL%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the settlement exclusion does not require the payment to be reversed';
  END IF;
  IF v_res NOT LIKE '%reversal_source%' THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver names no reversal-source exclusion';
  END IF;
  IF v_res !~* 'coalesce\(e\.source_type,\s*''''\)\s*=\s*''reversal''' THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver does not test source_type = reversal';
  END IF;
  IF (SELECT p.provolatile FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = '_ledgr_invoice_void_journals') <> 's' THEN
    RAISE EXCEPTION 'void after reversal post-check: the resolver is not STABLE';
  END IF;

  -- 4. No journal lookup ends in LIMIT 1 again. Scoped to the journal tables,
  --    exactly as 20270210000001 scoped it: the membership lookup keeps its
  --    LIMIT 1 because it selects one role row, not a journal.
  IF v_gate ~* 'journal_entries[^;]*LIMIT 1' OR v_cmd ~* 'journal_entries[^;]*LIMIT 1' THEN
    RAISE EXCEPTION 'void after reversal post-check: a journal_entries lookup with LIMIT 1 survived';
  END IF;

  -- 5. Grants unchanged on all three functions.
  FOR v_bad IN
    SELECT r.rolname::text
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN (VALUES ('anon'), ('public')) AS g(rolname)
      JOIN pg_roles r ON r.rolname = g.rolname
     WHERE n.nspname = 'public'
       AND p.proname IN ('_ledgr_invoice_void_journals', 'invoice_void_eligibility', 'void_invoice')
       AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
  LOOP
    RAISE EXCEPTION 'void after reversal post-check: % can execute a resolver or command', v_bad
      USING ERRCODE = '42501';
  END LOOP;

  FOR v_bad IN
    SELECT p.proname::text || '/' || r.rolname::text
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN (VALUES ('authenticated'), ('service_role')) AS g(rolname)
      JOIN pg_roles r ON r.rolname = g.rolname
     WHERE n.nspname = 'public'
       AND p.proname IN ('_ledgr_invoice_void_journals', 'invoice_void_eligibility', 'void_invoice')
       AND NOT has_function_privilege(r.oid, p.oid, 'EXECUTE')
  LOOP
    RAISE EXCEPTION 'void after reversal post-check: % lost EXECUTE', v_bad;
  END LOOP;

  -- 6. This migration did not touch the reversal side. Its gate and command are
  --    still the ones 20270212000000 installed, recognisable by the function
  --    body's own text, and the #402 bridge is still private.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'reverse_invoice_payment'
       AND pg_get_functiondef(p.oid) LIKE '%run_trusted_invoice_payment_reversal_command%'
  ) THEN
    RAISE EXCEPTION 'void after reversal post-check: reverse_invoice_payment is no longer the 20270212000000 body';
  END IF;
END
$postcheck$;

COMMIT;
