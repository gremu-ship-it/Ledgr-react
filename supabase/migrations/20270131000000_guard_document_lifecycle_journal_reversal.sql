-- ============================================================================
-- Guard generic journal reversals for document-controlled lifecycle entries.
--
-- A generic ledger reversal can only reverse journal rows. Invoice/bill source
-- documents, payments, and stock movements have their own lifecycle state. A
-- browser call to reverse_journal_entry therefore used to commit the ledger
-- mirror first and then rely on later client round trips to update those
-- source records. Any failed follow-up left a half-reversal.
--
-- This migration leaves manually entered journals reversible, but rejects a
-- generic reversal when the original entry is linked to an invoice or supplier
-- bill. It covers direct sale/bill entries, invoice COGS entries, settlement
-- journals, and legacy header/posting-key links.
--
-- A deliberately private bridge is supplied for an already-authorised,
-- document-specific SECURITY DEFINER command that can make every companion
-- mutation atomically. The privilege marker is a row keyed to this backend,
-- transaction, and original entry. It is not an RPC argument, has no grants to
-- client roles, and is deleted before the bridge returns.
-- ============================================================================

-- `ledgr_private` was introduced for other one-use command contexts. Restate
-- the boundary here so this migration remains safe on a reconstructed schema
-- and its marker never becomes part of the API-exposed `public` catalog.
CREATE SCHEMA IF NOT EXISTS ledgr_private;
REVOKE ALL ON SCHEMA ledgr_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS ledgr_private.journal_command_context (
  backend_pid integer NOT NULL,
  transaction_id bigint NOT NULL,
  original_journal_entry_id uuid NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (backend_pid, transaction_id, original_journal_entry_id)
);

ALTER TABLE ledgr_private.journal_command_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE ledgr_private.journal_command_context FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE ledgr_private.journal_command_context IS
  'Private transaction-local marker for an authorised document-lifecycle command invoking reverse_journal_entry. No client role receives table or bridge execution privileges.';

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

  -- Direct `source_id` links cover issuance/bill and COGS rows. Header and
  -- payment links cover legacy records and settlement rows whose source fields
  -- were incomplete. Posting-key checks preserve the known keyed COGS/payment
  -- shapes without trusting a client-provided classification.
  SELECT
    EXISTS (
      SELECT 1
      FROM public.invoices i
      WHERE i.business_id = v_original.business_id
        AND (
          i.id::text = v_original.source_id::text
          OR i.journal_entry_id = v_original.id
          OR (
            v_original.posting_key IS NOT NULL
            AND (
              v_original.posting_key = 'invoice:' || i.id::text
              OR v_original.posting_key LIKE 'invoice:' || i.id::text || ':%'
            )
          )
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.invoice_payments ip
      WHERE ip.business_id = v_original.business_id
        AND ip.journal_entry_id = v_original.id
    )
    OR EXISTS (
      SELECT 1
      FROM public.expenses e
      WHERE e.business_id = v_original.business_id
        AND (
          e.id::text = v_original.source_id::text
          OR e.journal_entry_id = v_original.id
          OR (
            v_original.posting_key IS NOT NULL
            AND (
              v_original.posting_key = 'expense:' || e.id::text
              OR v_original.posting_key LIKE 'expense:' || e.id::text || ':%'
            )
          )
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.expense_payments ep
      WHERE ep.business_id = v_original.business_id
        AND ep.journal_entry_id = v_original.id
    )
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

CREATE OR REPLACE FUNCTION ledgr_private.run_trusted_journal_command(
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
  v_result jsonb;
BEGIN
  -- This function deliberately has no grants. A public SECURITY DEFINER
  -- document command may call it only after it has checked its own authority
  -- and will make all document/payment/stock changes in the same transaction.
  INSERT INTO ledgr_private.journal_command_context (
    backend_pid, transaction_id, original_journal_entry_id
  ) VALUES (
    pg_backend_pid(), txid_current(), p_original_id
  ) ON CONFLICT DO NOTHING;

  BEGIN
    SELECT public.reverse_journal_entry(
      p_original_id,
      p_entry_number,
      p_reversal_date,
      p_reason
    ) INTO v_result;
  EXCEPTION WHEN OTHERS THEN
    DELETE FROM ledgr_private.journal_command_context
    WHERE backend_pid = pg_backend_pid()
      AND transaction_id = txid_current()
      AND original_journal_entry_id = p_original_id;
    RAISE;
  END;

  DELETE FROM ledgr_private.journal_command_context
  WHERE backend_pid = pg_backend_pid()
    AND transaction_id = txid_current()
    AND original_journal_entry_id = p_original_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION ledgr_private.run_trusted_journal_command(uuid, text, date, text)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION ledgr_private.run_trusted_journal_command(uuid, text, date, text) IS
  'Private bridge for an authorised SECURITY DEFINER document-lifecycle command. It establishes and clears the non-client-callable transaction marker consumed by reverse_journal_entry.';
