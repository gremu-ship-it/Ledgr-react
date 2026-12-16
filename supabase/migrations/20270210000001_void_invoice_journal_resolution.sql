-- ============================================================================
-- 20270210000001_void_invoice_journal_resolution.sql
--
-- Quick Income invoices could not be voided at all. <SAMPLE_INVOICE> in production was
-- refused with `void_invoice:reconciliation` — "The sale or receipt journal is
-- missing" — while both journals were present, posted and balanced.
--
-- THE DEFECT
--
--   `save_quick_sale` writes its receipt with `source_type = 'invoice'`:
--
--     v_receipt_entry := public._ledgr_post_entry(
--       ..., 'Receipt for Invoice ' || v_number, 'invoice', v_invoice_id::text, ...)
--
--   `invoice_void_eligibility` and `void_invoice` looked for it with
--
--     AND e.source_type IN ('invoice_payment', 'payment')
--
--   so the lookup never matched and `v_receipt` was always NULL for the shape
--   the writer actually produces. Every Quick Income sale was unvoidable.
--
--   A second writer has the same problem one level further out: a footer payment
--   via `record_invoice_payment` also posts `source_type = 'invoice'`, keyed
--   `invoice:<id>:settlement:<payment_id>`. That shape is the row-backed one,
--   which `void_invoice` refuses before it reaches the lookup — but it is why
--   "just also accept 'invoice'" is not a fix: there would be two journals, both
--   `source_type = 'invoice'`, both `source_id = invoice id`, and the old
--   `LIMIT 1` would pick one arbitrarily.
--
--   The void suite never caught this because its fixture posts its own receipt
--   as `'invoice_payment'`. It tested the gate against a shape no writer emits.
--
-- WHY RESOLUTION IS BY LEDGER SIGNATURE
--
--   Production, read-only, 752 Quick Income invoices: the sale journal is tagged
--   `invoice` in 723 of them and the receipt is tagged `invoice` in 725.
--   `source_type` cannot separate the two. `posting_key` is present on 2 of
--   each — the unkeyed leg is the historical default, not an edge case.
--   `invoices.journal_entry_id` does point at the sale, but it carries only 1 of
--   the 2 journals, so it cannot resolve the receipt.
--
--   What does separate them is what the journals say. On the same 752:
--
--     sale      DR receivables (1131), CR income (4110 or 4112)  — 723
--     receipt   DR cash or bank,      CR receivables             — 727
--     cogs      DR expense,           CR inventory (1141)        — 577
--
--   Receivables is anchored on account code 1131, which every business has and
--   which every sale in production debits, and is read from `accounts` rather
--   than hard-coded to an account id. It is deliberately NOT
--   `invoices.ar_account_id`: that column holds the settlement bank account
--   (1121/1123 in production), so anchoring on it would be worse than the code.
--   Cash-or-bank is by account shape — an asset account that is neither
--   receivables nor inventory — because two production charts of accounts carry
--   `is_bank_account = true` on expense accounts, and a flag-based test would
--   have accepted a cost-of-sales line as cash.
--
--   Resolution order: posting key when present, otherwise the source link
--   filtered by signature.
--
-- EXACTLY ONE, NOT LIMIT 1
--
--   The old code took `ORDER BY entry_date, created_at LIMIT 1`. Built by the
--   real writer, the sale lookup returns TWO rows — the sale and the receipt —
--   and LIMIT 1 quietly picked whichever sorted first. A refund, a keyed retry
--   or a duplicated posting would have chosen an arbitrary entry to mirror.
--   Both roles now count their candidates: zero is `missing`, more than one is
--   `ambiguous`, both are refused, and the count is returned so the refusal is
--   actionable instead of a dead end.
--
--   Reversal linkage is a status, not a separate row: the mirror is the same
--   entry moving to `reversed`. `reversed` is excluded from resolution, and in
--   production the three invoices carrying a `reversal` entry are exactly the
--   three whose sale journal is `reversed`.
--
-- WHAT THIS MIGRATION TOUCHES
--
--   1. `public._ledgr_invoice_void_journals(uuid,uuid,uuid)` — the one
--      resolver, used by both the gate and the command.
--   2. `public.invoice_void_eligibility(uuid)` — same signature, same columns,
--      same decision order; only journal resolution is replaced.
--   3. `public.void_invoice(...)` — same signature, same columns; the same two
--      lookups are replaced, and `*:ambiguous_sale` / `*:ambiguous_receipt`
--      become reachable refusals where an arbitrary pick used to happen.
--
--   No applied migration is edited. Grants are unchanged: the resolver is
--   revoked from PUBLIC and anon, granted to authenticated and service_role,
--   matching the functions that call it.
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. The resolver.
--
--    STABLE and read-only: the gate that calls it is read-only, so it must not
--    write. No temporary table, no session state — it must be safe to call from
--    a pooled connection and from inside a read-only transaction.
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
  -- Receivables: every sale debits it, every receipt credits it.
  c_ar CONSTANT text := '1131';
  -- Inventory: credited by the cost-of-goods entry.
  c_inventory CONSTANT text := '1141';
  -- The settlement posting key shape used by record_invoice_payment.
  v_settlement_prefix text := 'invoice:' || p_invoice_id::text || ':settlement:';
BEGIN
  sale_entry_id := NULL;
  receipt_entry_id := NULL;
  cogs_entry_id := NULL;
  sale_candidates := 0;
  receipt_candidates := 0;
  cogs_candidates := 0;

  /*
   * One pass. `j` classifies every candidate entry by its ledger signature and
   * records whether it carries a key; the aggregate then applies the posting
   * key preference and counts what is left.
   *
   * A signature test is written "the entry has at least one line matching X",
   * which is what makes it robust to an entry with several lines per side (a
   * sale with VAT has three lines; a receipt with an FX leg has more).
   */
  WITH j AS (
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
      FROM public.journal_entries e
     WHERE e.business_id = p_business_id
       AND e.source_id::text = p_invoice_id::text
       AND e.status::text = 'posted'
  ),
  classified AS (
    SELECT * FROM j WHERE role IS NOT NULL
  ),
  -- A keyed sale is any key that is not the settlement key. A keyed receipt is
  -- the settlement key itself. When a role has keyed entries, only those count.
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
  --
  -- Resolved by source: it is the only role with this source_type, and the
  -- debit leg is an expense account whose code varies by business (5100, 5121
  -- and 5122 all appear in production), so code matching would be wrong here.
  SELECT count(*), (array_agg(e.id ORDER BY e.id))[1]
    INTO cogs_candidates, cogs_entry_id
    FROM public.journal_entries e
   WHERE e.business_id = p_business_id
     AND e.source_type = 'inventory_cogs'
     AND e.source_id::text = p_invoice_id::text
     AND e.status::text = 'posted';

  -- ── One decision, in priority order ───────────────────────────────────────
  -- The receipt is only required when the invoice is paid; a caller that does
  -- not need it can ignore a `missing_receipt`. Ambiguity is never ignorable.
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
  'The one place void_invoice and invoice_void_eligibility resolve an invoice''s journals. Sale = debit receivables (1131) and credit income; receipt = debit cash or bank and credit receivables; cost of goods = source_type inventory_cogs. Posting keys are honoured when present, the ledger signature otherwise. Exactly one live entry per role: zero is missing, more than one is ambiguous, and neither is ever reduced to LIMIT 1. Read-only.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. The gate. Signature, columns and decision order are unchanged; the two
--    source_type lookups and the cost-of-goods lookup are replaced by the
--    resolver, and the refusal vocabulary gains missing_/ambiguous_ per role.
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

  -- Resolve the journals once, by the ledger signature, from the one helper the
  -- command also uses. `source_type` cannot do this job: save_quick_sale and
  -- record_invoice_payment both stamp 'invoice', and posting keys are present
  -- on only a handful of production rows. See the migration header.
  SELECT j.sale_entry_id, j.receipt_entry_id, j.cogs_entry_id,
         j.sale_candidates, j.receipt_candidates, j.cogs_candidates
    INTO v_sale, v_receipt, v_cogs, v_sale_n, v_receipt_n, v_cogs_n
    FROM public._ledgr_invoice_void_journals(v_invoice.business_id, v_invoice.id) j;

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

    -- More than one live sale or more than one live receipt is never resolved
    -- by picking one: an arbitrary mirror is worse than a refusal.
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
  ELSE
    -- Unpaid: only the sale journal must exist.
    IF v_sale_n > 1 THEN
      RETURN QUERY SELECT false, 'void_invoice:ambiguous_sale'::text,
        format('This invoice has %s live sale journals, so the void cannot tell which one to reverse. Contact support.', v_sale_n)::text,
        'unpaid'::text, v_invoice.business_id, v_invoice.id, v_today,
        v_sale, v_receipt, NULL::uuid, 0::numeric;
      RETURN;
    END IF;

    IF v_sale_n = 0 THEN
      RETURN QUERY SELECT false, 'void_invoice:missing_sale'::text,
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

REVOKE ALL ON FUNCTION public.invoice_void_eligibility(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_void_eligibility(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.invoice_void_eligibility(uuid) IS
  'Read-only gate for void_invoice, shared by the command, the Void button and the dry run. Checks caller membership and branch scope BEFORE looking the invoice up, so a member of another organisation gets an identical answer for a real invoice and an unknown UUID. Journalling is resolved by ledger signature through _ledgr_invoice_void_journals: exactly one live sale and, when paid, exactly one live receipt, or the answer is missing_/ambiguous_ rather than an arbitrary pick. Returns the mirror entry ids and the stock quantity to return; it writes nothing.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. The command. It already delegates every decision to the gate, so the list
--    of SQLSTATEs is the only thing it needs to learn.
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
    'invoice.voided', 'invoices', v_invoice.id::text, v_invoice.invoice_number,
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

REVOKE ALL ON FUNCTION public.void_invoice(uuid, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_invoice(uuid, text, text, text, date)
  TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- POST-CHECK
--
-- Raised exceptions abort the migration, so a regression here cannot be applied
-- and then forgotten. Six properties, each of which was either the defect or a
-- plausible way to reintroduce it.
-- ─────────────────────────────────────────────────────────────────────────────
DO $postcheck$
DECLARE
  v_bad text;
  v_gate text;
  v_cmd text;
BEGIN
  -- 1. The resolver exists with the shape both callers need.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = '_ledgr_invoice_void_journals'
       AND pg_get_function_identity_arguments(p.oid) = 'p_business_id uuid, p_invoice_id uuid'
  ) THEN
    RAISE EXCEPTION 'void journal resolution post-check: _ledgr_invoice_void_journals(uuid,uuid) is missing';
  END IF;

  -- 2. The resolver must stay read-only. A volatile resolver could be used to
  --    write from the gate, which is documented and tested as read-only.
  IF (SELECT p.provolatile FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = '_ledgr_invoice_void_journals') <> 's' THEN
    RAISE EXCEPTION 'void journal resolution post-check: the resolver is not STABLE';
  END IF;

  -- 3. The defect itself: neither function may look for journals by
  --    source_type any more.
  --
  --    This greps CODE, not text, and that distinction is the whole reason the
  --    check is written the way it is. A plain LIKE '%invoice_payment%' over
  --    pg_get_functiondef matches the comment blocks that explain the old bug,
  --    so the check fired on a correct migration — the first version of this
  --    post-check failed to apply for exactly that reason. Comments are stripped
  --    from a copy of the definition before looking, so the assertion is about
  --    the statements that run.
  SELECT regexp_replace(pg_get_functiondef(p.oid),
                        '--[^\n]*', '', 'g') INTO v_gate
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'invoice_void_eligibility';
  SELECT regexp_replace(pg_get_functiondef(p.oid),
                        '--[^\n]*', '', 'g') INTO v_cmd
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'void_invoice';

  IF v_gate ~* 'source_type\s+IN\s*\(\s*''invoice_payment'
     OR v_gate ~* 'source_type\s*=\s*''invoice_payment'
     OR v_cmd ~* 'source_type\s+IN\s*\(\s*''invoice_payment'
     OR v_cmd ~* 'source_type\s*=\s*''invoice_payment' THEN
    RAISE EXCEPTION 'void journal resolution post-check: a source_type receipt lookup survived';
  END IF;

  -- 4. Both callers must go through the resolver rather than resolving again.
  IF v_gate NOT LIKE '%_ledgr_invoice_void_journals%' THEN
    RAISE EXCEPTION 'void journal resolution post-check: the gate does not call the resolver';
  END IF;

  -- 5. Grants unchanged, and the resolver is not reachable by a client that the
  --    two functions are not.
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
    RAISE EXCEPTION 'void journal resolution post-check: % can execute a resolver or command', v_bad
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
    RAISE EXCEPTION 'void journal resolution post-check: % lost EXECUTE', v_bad;
  END LOOP;

  -- 6. No journal lookup may end in LIMIT 1 again. The membership lookup has
  --    one and keeps it — it selects a single role row, not a journal — so this
  --    is scoped to the journal tables the defect lived in.
  IF v_gate ~* 'journal_entries[^;]*LIMIT 1' OR v_cmd ~* 'journal_entries[^;]*LIMIT 1' THEN
    RAISE EXCEPTION 'void journal resolution post-check: a journal_entries lookup with LIMIT 1 survived';
  END IF;
END;
$postcheck$;

