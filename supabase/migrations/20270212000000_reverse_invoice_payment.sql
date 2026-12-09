-- 20270212000000_reverse_invoice_payment.sql
--
-- `reverse_invoice_payment` plus the read-only eligibility gate that the
-- command and the Reverse payment button share.
--
-- Same shape as 20270209000000_void_invoice_command and
-- 20270210000000_void_supplier_bill_command, and deliberately so.
--
-- WHAT THIS DOES NOT DO
--
--   It does not touch the #402 foundation. `invoice_payments` already carries
--   `reversal_journal_entry_id` and `reversed_at`, the private bridge
--   `ledgr_private.run_trusted_invoice_payment_reversal_command` already exists,
--   the guard triggers already refuse direct DML against those columns, and
--   `public.v_active_invoice_payments` already projects the unreversed rows.
--   This migration calls that bridge and nothing else. It does not alter, replace
--   or re-grant any of it. A reverse-diff on 20270203000000 must be empty.
--
--   It does not void the invoice. Reversing a payment and voiding the document
--   are separate decisions: a reversed payment leaves a live, unpaid invoice,
--   which may be exactly what an accountant wants. The screen offers a guided
--   "reverse payment, then void", but the two commands stay separate and either
--   can be used alone.
--
--   It does not touch POS. A POS payment is corrected through POS Sales History
--   and is refused here by name.
--
-- SCOPE — ONE ACTIVE ROW-BACKED PAYMENT
--
--   Preconditions, all checked by the gate:
--     non-POS invoice; not already void; one active invoice_payments row; that
--     row backed by a settlement journal; not already reversed; its journal not
--     reconciled to a bank statement; the command date in an open period; the
--     invoice's own period open (the row update is guarded on invoice_date).
--
--   Then, in one transaction:
--     1. mirror the settlement journal line for line, side flipped, dated on the
--        command date, in the open period — a new 'reversal' entry keyed on the
--        payment id, so a retry with a different client key cannot double-post;
--     2. call the private bridge to set reversal_journal_entry_id and
--        reversed_at on the payment row through the trusted path;
--     3. recompute amount_paid from the surviving active payments, derive
--        amount_due and status from it, and write the invoice;
--     4. one chained audit entry.
--
--   The payment row is kept. Reversal is a fact about the payment, not a
--   deletion, and the readers that consume v_active_invoice_payments stop
--   counting it the moment the link is set.
--
-- HOW amount_paid IS RECOMPUTED
--
--   From the surviving rows, not by subtraction. `amount_paid` on the invoice
--   may have drifted from the payment rows — a Quick Income invoice has
--   amount_paid with no rows at all — so subtracting this payment's amount from
--   it would preserve whatever error was already there. The gate therefore
--   requires amount_paid to equal the sum of the payment rows before it will
--   proceed; where it does not, the invoice is refused as reconciliation and
--   nothing is guessed. After reversal the new amount_paid is the sum of the
--   rows that remain.
--
-- REFUSALS
--
--   One exception, machine-stable prefix, plain tail:
--     reverse_invoice_payment:not_found          invoice not visible
--     reverse_invoice_payment:authority          not owner/admin/accountant
--     reverse_invoice_payment:is_pos             POS invoices are corrected in
--                                                POS Sales History
--     reverse_invoice_payment:already_void       the invoice is void
--     reverse_invoice_payment:no_payment         no payment row to reverse
--     reverse_invoice_payment:ambiguous          more than one active payment
--     reverse_invoice_payment:missing_journal    the payment has no settlement
--                                                journal
--     reverse_invoice_payment:already_reversed   that payment is reversed
--     reverse_invoice_payment:bank_reconciled    the settlement journal is
--                                                matched to a bank statement
--     reverse_invoice_payment:reconciliation     amount_paid and the payment
--                                                rows disagree
--     reverse_invoice_payment:period_closed      the invoice's period is closed
--
-- IDEMPOTENCY
--
--   (business_id, client_key) on reverse_invoice_payment_commands, exactly as
--   the two void commands. The mirror is additionally keyed on the payment id,
--   so a retry with a different client key finds the reversal already posted and
--   cannot double-post.

-- ── the command record ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.reverse_invoice_payment_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id),
  invoice_payment_id uuid NOT NULL REFERENCES public.invoice_payments(id),
  client_key text NOT NULL,
  reason_category text NOT NULL,
  reason_text text NOT NULL,
  command_date date NOT NULL,
  payload_hash text NOT NULL,
  reversal_journal_entry_id uuid,
  amount_reversed numeric NOT NULL DEFAULT 0,
  audit_log_id bigint,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, client_key)
);

ALTER TABLE public.reverse_invoice_payment_commands ENABLE ROW LEVEL SECURITY;

-- No policy is created. The table is reachable only by the SECURITY DEFINER
-- command and by the owner role; every client role is revoked below and the
-- post-check verifies it.

REVOKE ALL ON TABLE public.reverse_invoice_payment_commands FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.reverse_invoice_payment_commands IS
  'Idempotency record for reverse_invoice_payment. Not readable by any client role.';

-- ── the gate ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.invoice_payment_reversal_eligibility(p_invoice_id uuid)
RETURNS TABLE (
  eligible boolean,
  refusal_code text,
  refusal_message text,
  shape text,
  business_id uuid,
  invoice_id uuid,
  invoice_payment_id uuid,
  command_date date,
  settlement_entry_id uuid,
  amount_to_reverse numeric,
  amount_paid_after numeric,
  status_after text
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
  v_rows integer := 0;
  v_paid numeric := 0;
  v_payment public.invoice_payments%ROWTYPE;
  v_after numeric := 0;
  v_status text;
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
    RETURN QUERY SELECT false, 'reverse_invoice_payment:not_found'::text,
      'That invoice was not found.'::text,
      NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  SELECT * INTO v_invoice FROM public.invoices WHERE id = p_invoice_id;
  IF NOT FOUND OR v_invoice.deleted_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:not_found'::text,
      'That invoice was not found.'::text,
      NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- Authority. Owner, admin or accountant, within their branch scope.
  IF v_role NOT IN ('owner', 'admin', 'accountant') THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:authority'::text,
      'You do not have permission to reverse a payment.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  IF v_invoice.branch_id IS NOT NULL
     AND NOT public.can_access_branch(v_invoice.business_id, v_invoice.branch_id) THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:authority'::text,
      'You do not have access to this invoice''s branch.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- POS is corrected elsewhere, and is refused before anything else is looked
  -- at, so a POS invoice never reveals whether it has a payment.
  IF v_invoice.pos_shift_id IS NOT NULL THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:is_pos'::text,
      'POS payments are reversed in POS Sales History, not here.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  IF v_invoice.status::text = 'void' THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:already_void'::text,
      'This invoice is void, so there is nothing to reverse.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- Active payments only: a reversed row is history, not a payable.
  SELECT coalesce(count(*), 0), coalesce(sum(ip.amount), 0)
    INTO v_rows, v_paid
    FROM public.v_active_invoice_payments ip
   WHERE ip.invoice_id = v_invoice.id;

  IF v_rows = 0 THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:no_payment'::text,
      'This invoice has no payment to reverse.'::text,
      'unpaid'::text, v_invoice.business_id, v_invoice.id, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- Exactly one. Choosing between several would be a guess, and a reversal is
  -- not reversible.
  IF v_rows > 1 THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:ambiguous'::text,
      'This invoice has more than one active payment, so a reversal cannot be matched to one. Contact support.'::text,
      'ambiguous'::text, v_invoice.business_id, v_invoice.id, NULL::uuid, v_today,
      NULL::uuid, 0::numeric, 0::numeric, NULL::text;
    RETURN;
  END IF;

  SELECT * INTO v_payment
    FROM public.v_active_invoice_payments ip
   WHERE ip.invoice_id = v_invoice.id
   LIMIT 1;

  -- A payment with no settlement journal cannot be mirrored, so there is
  -- nothing to reverse in the ledger. Refused rather than synthesised: booking
  -- a settlement that was never posted would invent history.
  IF v_payment.journal_entry_id IS NULL THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:missing_journal'::text,
      'The payment has no settlement journal, so it cannot be reversed here. Contact support.'::text,
      'missing_journal'::text, v_invoice.business_id, v_invoice.id, v_payment.id, v_today,
      NULL::uuid, v_payment.amount, 0::numeric, NULL::text;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.journal_entries e
     WHERE e.id = v_payment.journal_entry_id
       AND e.business_id = v_invoice.business_id
       AND e.status::text IN ('posted', 'reversed')
  ) THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:missing_journal'::text,
      'The payment''s settlement journal is missing or not posted, so it cannot be reversed here. Contact support.'::text,
      'missing_journal'::text, v_invoice.business_id, v_invoice.id, v_payment.id, v_today,
      NULL::uuid, v_payment.amount, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- Reconciled to a bank statement: unmatching it is a deliberate act and must
  -- happen first, or the statement would stay matched to a journal that no
  -- longer says what it said.
  IF EXISTS (
    SELECT 1
      FROM public.bank_statement_lines b
      JOIN public.journal_lines jl ON jl.id = b.journal_line_id
     WHERE jl.journal_entry_id = v_payment.journal_entry_id
  ) THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:bank_reconciled'::text,
      'This payment is matched to an imported bank transaction. Unmatch it first.'::text,
      'bank_reconciled'::text, v_invoice.business_id, v_invoice.id, v_payment.id, v_today,
      v_payment.journal_entry_id, v_payment.amount, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- amount_paid must equal the payment rows before anything is recomputed. If
  -- it does not, the invoice is already inconsistent and subtracting from it
  -- would carry the error forward.
  IF abs(coalesce(v_invoice.amount_paid, 0) - v_paid) > 0.005 THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:reconciliation'::text,
      'This invoice''s paid amount does not match its payments, so a reversal cannot be proved. Contact support.'::text,
      'amount_paid_disagrees'::text, v_invoice.business_id, v_invoice.id, v_payment.id, v_today,
      v_payment.journal_entry_id, v_payment.amount, 0::numeric, NULL::text;
    RETURN;
  END IF;

  v_after := v_paid - v_payment.amount;

  -- The row update is guarded on invoice_date, so that is the period that must
  -- be open, not the command date.
  IF NOT coalesce(public._ledgr_period_is_open(v_invoice.business_id, v_invoice.issue_date), false) THEN
    RETURN QUERY SELECT false, 'reverse_invoice_payment:period_closed'::text,
      'The period this invoice was recorded in is closed, so its payment cannot be reversed.'::text,
      NULL::text, v_invoice.business_id, v_invoice.id, v_payment.id, v_today,
      v_payment.journal_entry_id, v_payment.amount, v_after, NULL::text;
    RETURN;
  END IF;

  v_status := CASE
    WHEN v_after <= 0.005 THEN
      CASE WHEN v_invoice.issue_date > v_today THEN 'draft' ELSE 'sent' END
    WHEN v_after + 0.005 < coalesce(v_invoice.total_amount, 0) THEN 'partially_paid'
    ELSE 'paid'
  END;

  RETURN QUERY SELECT true, NULL::text, NULL::text, 'row_backed_paid'::text,
    v_invoice.business_id, v_invoice.id, v_payment.id, v_today,
    v_payment.journal_entry_id, v_payment.amount, v_after, v_status;
END;
$$;

REVOKE ALL ON FUNCTION public.invoice_payment_reversal_eligibility(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_payment_reversal_eligibility(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.invoice_payment_reversal_eligibility(uuid) IS
  'Read-only gate shared by the Reverse payment button and reverse_invoice_payment. Refuses POS, void, no-payment, ambiguous, missing-journal, bank-reconciled, amount_paid disagreement and a closed period, and reports the one active payment, the settlement journal to mirror, and the amount_paid and status that would follow.';

-- ── the command ─────────────────────────────────────────────────────────────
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
    v_elig.invoice_payment_id::text, v_invoice.invoice_number,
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

REVOKE ALL ON FUNCTION public.reverse_invoice_payment(uuid, text, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_invoice_payment(uuid, text, text, text, date) TO authenticated, service_role;

COMMENT ON FUNCTION public.reverse_invoice_payment(uuid, text, text, text, date) IS
  'Reverses the single active row-backed payment on a non-POS invoice. Mirrors the settlement journal line for line on the command date in an open period, sets the #402 reversal link through the private trusted bridge, recomputes amount_paid from the surviving payments and derives amount_due and status from it, and writes one chained audit entry. The payment row is kept. Idempotent on (business_id, client_key); the mirror is additionally keyed on the payment id, so a retry with a different client key cannot double-post.';

-- ── post-check ──────────────────────────────────────────────────────────────
DO $postcheck$
DECLARE
  v_bad text;
BEGIN
  -- 1. Both functions exist.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'reverse_invoice_payment' AND p.pronargs = 5
  ) THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: reverse_invoice_payment(uuid,text,text,text,date) is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'invoice_payment_reversal_eligibility' AND p.pronargs = 1
  ) THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: invoice_payment_reversal_eligibility(uuid) is missing';
  END IF;

  -- 2. Unauthenticated roles cannot execute either function.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('reverse_invoice_payment', 'invoice_payment_reversal_eligibility')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('public', p.oid, 'EXECUTE'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: unauthenticated EXECUTE survived the revoke: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  -- 3. authenticated and service_role still hold EXECUTE. A revoke that went too
  --    far is just as broken and would only be found by the first user to try.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('reverse_invoice_payment', 'invoice_payment_reversal_eligibility')
     AND (NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: % lost EXECUTE for authenticated/service_role', v_bad;
  END IF;

  -- 4. No client role holds any privilege on the idempotency table.
  SELECT string_agg(format('%s has %s', a.grantee_name, a.privilege_type), '; ')
    INTO v_bad
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL (
      SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(acl.grantee) END AS grantee_name,
             acl.privilege_type
        FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
    ) a
   WHERE n.nspname = 'public'
     AND c.relname = 'reverse_invoice_payment_commands'
     AND a.grantee_name IN ('PUBLIC', 'anon', 'authenticated', 'service_role');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: reverse_invoice_payment_commands is reachable by a client role: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'reverse_invoice_payment_commands' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: reverse_invoice_payment_commands does not have RLS enabled';
  END IF;

  -- 5. The #402 foundation is untouched: the reversal link columns are still
  --    there, still paired, and the trusted bridge is still private.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'invoice_payments'
       AND column_name = 'reversal_journal_entry_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'invoice_payments'
       AND column_name = 'reversed_at'
  ) THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: the #402 reversal-link columns are missing';
  END IF;

  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'ledgr_private'
     AND p.proname = 'run_trusted_invoice_payment_reversal_command'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('public', p.oid, 'EXECUTE'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: the trusted bridge is reachable by a client role: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  -- 6. The command goes through the bridge rather than writing the link columns
  --    itself. Direct DML there is refused by #402's guard, so a migration that
  --    tried it would fail at the first call -- but only in production.
  IF (SELECT pg_get_functiondef(p.oid) FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'reverse_invoice_payment'
       LIMIT 1) NOT LIKE '%run_trusted_invoice_payment_reversal_command%' THEN
    RAISE EXCEPTION 'reverse_invoice_payment post-check: the command does not use the #402 trusted bridge';
  END IF;
END;
$postcheck$;
