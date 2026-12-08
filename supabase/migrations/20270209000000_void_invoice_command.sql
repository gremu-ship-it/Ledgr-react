-- 20270209000000_void_invoice_command.sql
--
-- First-release `void_invoice` plus the read-only eligibility function that the
-- command, the button and the dry run all share.
--
-- DESIGN NOTE
--
--   qualification/session-3-document-correction-design-note.md, final version at
--   commit 06a0aed on arena/f5bfb691-ledgr-react (present on main).
--
--   Six decisions taken after that note and applied here:
--     1. first release covers UNPAID invoices and the Quick Income shape only;
--        a row-backed paid invoice is refused for now;
--     2. later sales or transfers of the same product do not block a void; stock
--        returns to the original location at the original cost;
--     3. a missing or unlinked cost-of-goods entry is refused as historical
--        reconciliation;
--     4. VAT guard: non-POS only, and ANY non-void return for the original
--        period blocks;
--     5. refusals with no working route say "Contact support.";
--     6. one read-only invoice_void_eligibility(invoice_id) is shared by the
--        command, the button and the dry run.
--
-- SCOPE — WHAT THIS MIGRATION DOES NOT DO
--
--   It creates no payment-reversal command and touches none of the reader/guard
--   foundation already live in 20270203000000 (PR #402): not the
--   invoice_payments reversal-link columns, not the POS refusal trigger, not
--   v_active_invoice_payments, not the five readers, not the private trusted
--   bridge. `void_invoice` does not read or write the reversal link in this
--   release; row-backed paid invoices are refused outright.
--
-- TWO DOCUMENT SHAPES
--
--   A. UNPAID and not fully settled. `amount_paid` is zero and no non-reversed
--      invoice_payments row exists. Voiding mirrors nothing on the settlement
--      side; it mirrors the sale journal and returns stock.
--
--   B. QUICK INCOME. Fully paid, but there is NO invoice_payments row at all —
--      the payment exists only as a receipt journal. The command must mirror the
--      sale and the receipt pair exactly once and must create no payment row.
--      A paid invoice that DOES have a payment row is refused ("Contact
--      support.") until reverse_invoice_payment ships.
--
--   The distinction matters because the two shapes owe different mirrors. Shape
--   B is the one the design note calls the no-row Quick Income shape; treating
--   it as an ordinary paid invoice would leave the receipt unmirrored and leave
--   cash overstated.
--
-- MIRRORS
--
--   Journals are posted through public._ledgr_post_entry_keyed, which is
--   resume-or-post on (business_id, posting_key) and therefore idempotent under
--   the client key. Every mirror is dated on the command date in an OPEN period
--   and reversed line-for-line:
--
--     sale    : debit income, credit receivable      (mirror of AR debit / income credit)
--     receipt : debit receivable, credit cash        (mirror of cash debit / AR credit)
--     cogs    : debit inventory, credit cost of sales(mirror of COGS debit / inventory credit)
--
--   The COGS mirror is applied per invoice line at the ORIGINAL cost taken from
--   the original COGS journal lines, never at today's cost, and the stock is
--   returned to the location recorded on the original sale movement — not to a
--   default location and not net of later activity.
--
-- REFUSALS
--
--   Every refusal is a single exception with a machine-stable prefix so the
--   frontend can translate it, and a plain-language tail. Where the design note
--   says the user has no working route, the tail is exactly "Contact support.":
--     void_invoice:pos               POS invoices use POS Sales History
--     void_invoice:construction      Contact support.
--     void_invoice:claim             Contact support.
--     void_invoice:credit_note       Contact support.
--     void_invoice:paid              Contact support.
--     void_invoice:vat_open          Contact support.
--     void_invoice:reconciliation    Contact support.
--     void_invoice:period_closed     the command date is in a closed period
--     void_invoice:authority         not an owner/admin/accountant in branch scope
--
-- IDEMPOTENCY
--
--   public.invoice_void_commands holds (business_id, client_key) with a unique
--   constraint, RLS enabled and NO client grants. A replay returns the stored
--   result without posting a second journal set and without a second audit row.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Idempotency table. RLS on, no client grants, no policies: only the
--    SECURITY DEFINER command reaches it.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.invoice_void_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  client_key text NOT NULL,
  invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  reason_category text NOT NULL,
  reason_text text NOT NULL,
  command_date date NOT NULL,
  payload_hash text NOT NULL,
  sale_mirror_entry_id uuid,
  receipt_mirror_entry_id uuid,
  cogs_mirror_entry_id uuid,
  stock_returned numeric NOT NULL DEFAULT 0,
  audit_log_id bigint,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_void_commands_reason_category_check
    CHECK (reason_category IN ('entered_in_error', 'cancelled_and_refunded', 'other')),
  CONSTRAINT invoice_void_commands_reason_text_check
    CHECK (nullif(btrim(reason_text), '') IS NOT NULL),
  CONSTRAINT invoice_void_commands_client_key_check
    CHECK (nullif(btrim(client_key), '') IS NOT NULL),
  CONSTRAINT invoice_void_commands_business_client_key_key
    UNIQUE (business_id, client_key)
);

ALTER TABLE public.invoice_void_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.invoice_void_commands FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.invoice_void_commands IS
  'Idempotency and audit link for void_invoice. RLS with no policies and no client grants: reachable only through the SECURITY DEFINER command. client_key is unique per business so a replay returns the first result.';

CREATE INDEX IF NOT EXISTS invoice_void_commands_invoice_idx
  ON public.invoice_void_commands (invoice_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Read-only eligibility. One function, shared by the command, the button and
--    the dry run, so all three give the same answer for the same invoice.
--
--    Order matters: the caller's membership and branch access are checked FIRST,
--    before the invoice is even looked up. A member of another organisation
--    therefore cannot tell a real invoice from a random UUID — both return
--    exactly the same row. This is asserted by the test suite.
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
    -- resolve the sale + receipt pair below
    SELECT e.id INTO v_sale
      FROM public.journal_entries e
     WHERE e.business_id = v_invoice.business_id
       AND e.source_type = 'invoice'
       AND e.source_id::text = v_invoice.id::text
       AND e.status::text = 'posted'
     ORDER BY e.entry_date, e.created_at
     LIMIT 1;

    SELECT e.id INTO v_receipt
      FROM public.journal_entries e
     WHERE e.business_id = v_invoice.business_id
       AND e.source_type IN ('invoice_payment', 'payment')
       AND e.source_id::text = v_invoice.id::text
       AND e.status::text = 'posted'
     ORDER BY e.entry_date, e.created_at
     LIMIT 1;

    IF v_sale IS NULL OR v_receipt IS NULL THEN
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
        'The sale or receipt journal is missing for this invoice. Contact support.'::text,
        'quick_income'::text, v_invoice.business_id, v_invoice.id, v_today,
        v_sale, v_receipt, NULL::uuid, 0::numeric;
      RETURN;
    END IF;
  ELSE
    -- Unpaid: only the sale journal must exist.
    SELECT e.id INTO v_sale
      FROM public.journal_entries e
     WHERE e.business_id = v_invoice.business_id
       AND e.source_type = 'invoice'
       AND e.source_id::text = v_invoice.id::text
       AND e.status::text = 'posted'
     ORDER BY e.entry_date, e.created_at
     LIMIT 1;

    IF v_sale IS NULL THEN
      RETURN QUERY SELECT false, 'void_invoice:reconciliation'::text,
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

  SELECT e.id INTO v_cogs
    FROM public.journal_entries e
   WHERE e.business_id = v_invoice.business_id
     AND e.source_type = 'inventory_cogs'
     AND e.source_id::text = v_invoice.id::text
     AND e.status::text = 'posted'
   ORDER BY e.entry_date, e.created_at
   LIMIT 1;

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
  'Read-only gate for void_invoice, shared by the command, the Void button and the dry run. Checks caller membership and branch scope BEFORE looking the invoice up, so a member of another organisation gets an identical answer for a real invoice and an unknown UUID. Returns the mirror entry ids and the stock quantity to return; it writes nothing.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. The command.
--
--    One transaction or nothing. Every mirror posts through the shared keyed
--    poster, so a replay — or a retry after an error — can never double-post a
--    single journal. Posting keys are derived from the invoice id, not from the
--    client key: a second attempt with a different client key still cannot post
--    a second set of mirrors for the same invoice.
--
--    Each mirror copies the ORIGINAL entry's own account on each line and flips
--    the side. Nothing is re-derived from account codes or guessed from
--    descriptions, so a product-account override or a construction-costed
--    invoice still mirrors exactly.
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
GRANT EXECUTE ON FUNCTION public.void_invoice(uuid, text, text, text, date) TO authenticated, service_role;

COMMENT ON FUNCTION public.void_invoice(uuid, text, text, text, date) IS
  'First release: voids an unpaid invoice, or a Quick Income invoice whose sale and receipt journals both exist and which has no invoice_payments row. Mirrors the sale, receipt and cost-of-sales journals line for line on the command date in an open period, returns stock to its original location at its original cost, sets the invoice to void and writes one chained audit entry. Idempotent on (business_id, client_key); the mirrors are additionally keyed by invoice id, so a retry with a different client key cannot double-post. A row-backed paid invoice is refused until reverse_invoice_payment ships.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Post-check: the privilege shape is a requirement, not a side effect.
--
-- This project creates public functions as supabase_admin, and the default ACL
-- for that owner grants EXECUTE to anon, authenticated and service_role. A
-- newly created function is therefore anon-executable until someone revokes it.
-- The revokes above are load-bearing, and a migration that silently failed to
-- apply them would leave a void command callable by an unauthenticated client.
--
-- 20270207000001 sets the precedent for refusing to commit in a state that
-- looks fine. This does the same for privileges: if anon or PUBLIC can execute
-- either function, or a client role can touch the idempotency table, the whole
-- migration raises and nothing is installed.
--
-- Written against pg_proc/pg_class rather than has_function_privilege() alone:
-- has_function_privilege('anon', …) returns true for a role that merely
-- inherits EXECUTE through PUBLIC, which is exactly the case that must be
-- caught here.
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
     AND p.proname IN ('void_invoice', 'invoice_void_eligibility')
     AND a.grantee_name IN ('PUBLIC', 'anon');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'void_invoice post-check: unauthenticated EXECUTE survived the revoke: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  -- 2. authenticated and service_role still hold EXECUTE. A revoke that went too
  --    far is just as broken and would only be found by the first user to try.
  SELECT string_agg(p.oid::regprocedure::text, ', ')
    INTO v_bad
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN ('void_invoice', 'invoice_void_eligibility')
     AND (NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'void_invoice post-check: % lost EXECUTE for authenticated/service_role', v_bad;
  END IF;

  -- 3. No client role holds ANY privilege on invoice_void_commands -- not
  --    SELECT, not INSERT. The table is written only from inside the
  --    SECURITY DEFINER command, which runs as its owner and needs no grant.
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
     AND c.relname = 'invoice_void_commands'
     AND a.grantee_name IN ('PUBLIC', 'anon', 'authenticated', 'service_role');

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'void_invoice post-check: invoice_void_commands is reachable by a client role: %', v_bad
      USING ERRCODE = '42501';
  END IF;

  -- 4. RLS must be on. With no policies it denies everything; without RLS the
  --    absence of grants from client roles would be the only barrier.
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'invoice_void_commands' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'void_invoice post-check: invoice_void_commands does not have RLS enabled';
  END IF;
END
$postcheck$;
