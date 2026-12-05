-- ============================================================================
-- Read-only journal document-control eligibility for the reversal UI.
--
-- The browser must not infer invoice/supplier-bill lifecycle links from journal
-- fields. The private predicate below is the one canonical database rule used
-- by both the generic reversal guard and the UI's read-only eligibility RPC.
-- reverse_journal_entry remains the authoritative, race-safe write-time guard.
-- ============================================================================

-- This internal predicate is intentionally not client-callable. It contains
-- every invoice/supplier-bill, payment, header-link, and posting-key shape that
-- document-controls a journal. The two public-facing callers authorize first.
CREATE OR REPLACE FUNCTION ledgr_private.is_journal_entry_document_controlled(
  p_journal_entry_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.journal_entries j
    WHERE j.id = p_journal_entry_id
      AND (
        EXISTS (
          SELECT 1
          FROM public.invoices i
          WHERE i.business_id = j.business_id
            AND (
              i.id::text = j.source_id::text
              OR i.journal_entry_id = j.id
              OR (
                j.posting_key IS NOT NULL
                AND (
                  j.posting_key = 'invoice:' || i.id::text
                  OR j.posting_key LIKE 'invoice:' || i.id::text || ':%'
                )
              )
            )
        )
        OR EXISTS (
          SELECT 1
          FROM public.invoice_payments ip
          WHERE ip.business_id = j.business_id
            AND ip.journal_entry_id = j.id
        )
        OR EXISTS (
          SELECT 1
          FROM public.expenses e
          WHERE e.business_id = j.business_id
            AND (
              e.id::text = j.source_id::text
              OR e.journal_entry_id = j.id
              OR (
                j.posting_key IS NOT NULL
                AND (
                  j.posting_key = 'expense:' || e.id::text
                  OR j.posting_key LIKE 'expense:' || e.id::text || ':%'
                )
              )
            )
        )
        OR EXISTS (
          SELECT 1
          FROM public.expense_payments ep
          WHERE ep.business_id = j.business_id
            AND ep.journal_entry_id = j.id
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION ledgr_private.is_journal_entry_document_controlled(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION ledgr_private.is_journal_entry_document_controlled(uuid) IS
  'Private canonical document-lifecycle predicate for journal reversals. It is only callable from authorized SECURITY DEFINER commands.';

-- Replace the already-live guard definition only to delegate its link predicate
-- to the private helper above. Its validation, authority, trusted-command
-- marker, journal writes, return shape, and grants remain unchanged.
CREATE OR REPLACE FUNCTION public.reverse_journal_entry(
  p_original_id uuid,
  p_entry_number text,
  p_reversal_date date,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_original public.journal_entries%ROWTYPE;
  v_reversal_id uuid;
  v_period_id uuid;
  v_line record;
  v_line_number integer := 0;
  v_total_debits numeric := 0;
  v_total_credits numeric := 0;
  v_trusted_document_command boolean := false;
  v_document_lifecycle_managed boolean := false;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to reverse a journal entry.'
      USING ERRCODE = '42501';
  END IF;
  IF p_entry_number IS NULL OR btrim(p_entry_number) = '' THEN
    RAISE EXCEPTION 'A journal entry number is required for the reversal.'
      USING ERRCODE = '22023';
  END IF;
  IF p_reversal_date IS NULL THEN
    RAISE EXCEPTION 'A reversal date is required.' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'A reason is required to reverse a journal entry.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_original
  FROM public.journal_entries
  WHERE id = p_original_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry % was not found.', p_original_id
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_write_financial_data(v_original.business_id) THEN
    RAISE EXCEPTION 'You do not have permission to reverse journal entries for this business.'
      USING ERRCODE = '42501';
  END IF;
  IF NOT (
    public.is_platform_admin(v_user_id)
    OR public.can_access_branch(v_original.business_id, v_original.branch_id)
  ) THEN
    RAISE EXCEPTION 'You do not have access to the journal entry branch.'
      USING ERRCODE = '42501';
  END IF;
  IF v_original.status <> 'posted' THEN
    RAISE EXCEPTION 'Only posted journal entries can be reversed (current status: %).', v_original.status
      USING ERRCODE = '55000';
  END IF;
  IF v_original.reversed_by IS NOT NULL THEN
    RAISE EXCEPTION 'Journal entry % has already been reversed.', p_original_id
      USING ERRCODE = '55000';
  END IF;
  IF v_original.reversal_of IS NOT NULL THEN
    RAISE EXCEPTION 'A reversal journal entry cannot itself be reversed.'
      USING ERRCODE = '55000';
  END IF;

  -- Only the private bridge below can create this marker. Matching the current
  -- backend and transaction prevents a marker from being replayed by a later
  -- request after a pooled connection is reused.
  SELECT EXISTS (
    SELECT 1
    FROM ledgr_private.journal_command_context c
    WHERE c.backend_pid = pg_backend_pid()
      AND c.transaction_id = txid_current()
      AND c.original_journal_entry_id = v_original.id
  ) INTO v_trusted_document_command;

  -- The canonical link predicate is private and shared with the read-only UI
  -- eligibility RPC. The generic command remains the authoritative,
  -- transaction-safe enforcement point immediately before it writes.
  SELECT ledgr_private.is_journal_entry_document_controlled(v_original.id)
  INTO v_document_lifecycle_managed;

  IF v_document_lifecycle_managed AND NOT v_trusted_document_command THEN
    RAISE EXCEPTION
      'This journal is controlled by an invoice or supplier bill and cannot be reversed on its own. For a POS sale, use POS Void or Refund. For a non-POS invoice or supplier bill, the safe atomic document-void or payment-reversal action is not available yet.'
      USING ERRCODE = '55000';
  END IF;

  SELECT ap.id INTO v_period_id
  FROM public.accounting_periods ap
  WHERE ap.business_id = v_original.business_id
    AND p_reversal_date BETWEEN ap.period_start AND ap.period_end
  ORDER BY ap.period_start DESC
  LIMIT 1;

  INSERT INTO public.journal_entries (
    business_id, branch_id, department_id, entry_number, entry_date,
    description, source_type, source_id, currency, exchange_rate,
    status, reversal_of, created_by, period_id
  ) VALUES (
    v_original.business_id, v_original.branch_id, v_original.department_id,
    btrim(p_entry_number), p_reversal_date,
    'Reversal of ' || v_original.entry_number || ': ' || COALESCE(v_original.description, ''),
    'reversal', v_original.source_id, v_original.currency, v_original.exchange_rate,
    'draft', v_original.id, v_user_id, v_period_id
  ) RETURNING id INTO v_reversal_id;

  FOR v_line IN
    SELECT *
    FROM public.journal_lines
    WHERE journal_entry_id = v_original.id
      AND business_id = v_original.business_id
    ORDER BY line_number
  LOOP
    v_line_number := v_line_number + 1;
    INSERT INTO public.journal_lines (
      business_id, journal_entry_id, line_number, account_id, description,
      is_debit, amount, amount_base, currency, exchange_rate,
      original_currency, original_amount, rate_date, rate_is_stale,
      tax_code, tax_amount, branch_id, department_id, reconciled
    ) VALUES (
      v_original.business_id, v_reversal_id, v_line_number, v_line.account_id,
      'Reversal of: ' || COALESCE(v_line.description, v_original.description, 'journal entry'),
      NOT v_line.is_debit, v_line.amount, v_line.amount_base, v_line.currency,
      v_line.exchange_rate, v_line.original_currency, v_line.original_amount,
      v_line.rate_date, v_line.rate_is_stale, v_line.tax_code, v_line.tax_amount,
      v_line.branch_id, v_line.department_id, false
    );

    IF NOT v_line.is_debit THEN
      v_total_debits := v_total_debits + v_line.amount_base;
    ELSE
      v_total_credits := v_total_credits + v_line.amount_base;
    END IF;
  END LOOP;

  IF v_line_number < 2 OR ABS(v_total_debits - v_total_credits) > 0.005 THEN
    RAISE EXCEPTION 'Reversal journal entry does not balance.' USING ERRCODE = '23514';
  END IF;

  UPDATE public.journal_entries
  SET status = 'posted', posted_by = v_user_id, posted_at = now()
  WHERE id = v_reversal_id
    AND business_id = v_original.business_id
    AND status = 'draft';

  UPDATE public.journal_entries
  SET status = 'reversed', reversed_by = v_reversal_id
  WHERE id = v_original.id
    AND business_id = v_original.business_id
    AND status = 'posted'
    AND reversed_by IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry % was already reversed.', p_original_id
      USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object('reversalJournalEntryId', v_reversal_id);
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_journal_entry(uuid, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_journal_entry(uuid, text, date, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.reverse_journal_entry(uuid, text, date, text) IS
  'Reverses a standalone posted journal atomically. Invoice- and supplier-bill-controlled entries are refused unless an internal, authorised document-lifecycle command establishes the private transaction marker.';

-- Browser-facing read-only wrapper. It grants no authorization: it first
-- restricts the lookup to journals the caller could reverse, then delegates the
-- classification to the private canonical predicate. An out-of-organisation
-- UUID and a random UUID therefore have the same P0002 result and message.
CREATE OR REPLACE FUNCTION public.is_journal_entry_document_controlled(
  p_journal_entry_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_journal public.journal_entries%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to inspect journal reversal eligibility.'
      USING ERRCODE = '42501';
  END IF;

  -- SECURITY DEFINER lets the wrapper classify all legacy source-link shapes,
  -- but this predicate must disclose nothing about journals outside the
  -- caller's financial-write and branch scope.
  SELECT j.* INTO v_journal
  FROM public.journal_entries j
  WHERE j.id = p_journal_entry_id
    AND public.can_write_financial_data(j.business_id)
    AND (
      public.is_platform_admin(v_user_id)
      OR public.can_access_branch(j.business_id, j.branch_id)
    );

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry was not found or is not available for reversal eligibility.'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN ledgr_private.is_journal_entry_document_controlled(v_journal.id);
END;
$$;

REVOKE ALL ON FUNCTION public.is_journal_entry_document_controlled(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_journal_entry_document_controlled(uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.is_journal_entry_document_controlled(uuid) IS
  'Read-only, server-authorized UI eligibility predicate. It delegates to the private canonical document-control rule and returns whether a journal is linked to an invoice or supplier-bill lifecycle; reverse_journal_entry remains the authoritative write-time guard.';
