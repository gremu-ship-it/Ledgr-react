-- ============================================================================
-- Read-only journal document-control eligibility for the reversal UI.
--
-- The browser must not infer invoice/supplier-bill lifecycle links from journal
-- fields. This server-owned predicate uses the same document-link shapes as
-- the generic reversal guard, while reverse_journal_entry remains the
-- authoritative, race-safe write-time enforcement point.
-- ============================================================================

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

  -- SECURITY DEFINER lets this predicate inspect document links consistently
  -- despite RLS on source tables. Reapply the generic reversal command's
  -- financial-write and branch checks before disclosing the classification.
  SELECT * INTO v_journal
  FROM public.journal_entries
  WHERE id = p_journal_entry_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry % was not found.', p_journal_entry_id
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.can_write_financial_data(v_journal.business_id) THEN
    RAISE EXCEPTION 'You do not have permission to inspect reversal eligibility for this journal entry.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT (
    public.is_platform_admin(v_user_id)
    OR public.can_access_branch(v_journal.business_id, v_journal.branch_id)
  ) THEN
    RAISE EXCEPTION 'You do not have access to the journal entry branch.'
      USING ERRCODE = '42501';
  END IF;

  -- This is deliberately server-side. The UI receives only this boolean and
  -- never copies invoice, bill, payment, header, or posting-key link rules.
  RETURN
    EXISTS (
      SELECT 1
      FROM public.invoices i
      WHERE i.business_id = v_journal.business_id
        AND (
          i.id::text = v_journal.source_id::text
          OR i.journal_entry_id = v_journal.id
          OR (
            v_journal.posting_key IS NOT NULL
            AND (
              v_journal.posting_key = 'invoice:' || i.id::text
              OR v_journal.posting_key LIKE 'invoice:' || i.id::text || ':%'
            )
          )
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.invoice_payments ip
      WHERE ip.business_id = v_journal.business_id
        AND ip.journal_entry_id = v_journal.id
    )
    OR EXISTS (
      SELECT 1
      FROM public.expenses e
      WHERE e.business_id = v_journal.business_id
        AND (
          e.id::text = v_journal.source_id::text
          OR e.journal_entry_id = v_journal.id
          OR (
            v_journal.posting_key IS NOT NULL
            AND (
              v_journal.posting_key = 'expense:' || e.id::text
              OR v_journal.posting_key LIKE 'expense:' || e.id::text || ':%'
            )
          )
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.expense_payments ep
      WHERE ep.business_id = v_journal.business_id
        AND ep.journal_entry_id = v_journal.id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.is_journal_entry_document_controlled(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_journal_entry_document_controlled(uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.is_journal_entry_document_controlled(uuid) IS
  'Read-only, server-authorized UI eligibility predicate. Returns whether a journal is linked to an invoice or supplier-bill lifecycle; reverse_journal_entry remains the authoritative write-time guard.';
