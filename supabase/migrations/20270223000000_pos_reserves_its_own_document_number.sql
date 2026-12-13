-- 20270223000000_pos_reserves_its_own_document_number.sql
--
-- THE PROBLEM
--
--   post_pos_sale is gated by can_operate_pos(), which admits 'cashier'
--   directly -- the till role exists to ring up sales. But every sale then
--   reserves its invoice number through public.reserve_next_document_number(),
--   which gates on can_write_business_data(). On production that function lists
--   15 roles and 'cashier' is not one of them, so a cashier reaches the sale,
--   passes the till check, and is refused at the number:
--
--     42501 You do not have permission to record invoice documents for this business.
--
--   Measured on production 2026-12-06: all 7 POS invoices ever created were
--   created by an OWNER. No cashier has ever completed a sale. The defect is
--   latent only because no business has yet put a cashier on a till.
--
-- WHAT THIS DOES
--
--   Splits the numbering from the permission, without loosening either.
--
--   * public.reserve_next_document_number keeps its permission gate, its 42501,
--     its 22023 and its grants exactly, and loses only the increment itself,
--     which moves into the helper. Its BODY therefore changes:
--
--       before (production)  md5 e1c1fa99…  2254 bytes
--       after                md5 1e9071a5…  1108 bytes
--
--     The permission behaviour is unchanged -- every caller it admitted before
--     is admitted now, every caller it refused is still refused -- but the body
--     is not byte-identical and an earlier revision of this comment wrongly said
--     it was. The only structural change is that the UPDATE ... RETURNING block
--     is replaced by a call to the helper.
--   * public._ledgr_reserve_pos_document_number does the numbering: the same
--     UPDATE ... RETURNING on public.businesses that serialises concurrent
--     callers on the row lock, the same prefixing, the same 22023 for an
--     unknown kind and P0002 for a missing business. It has NO client grant --
--     revoked from public, anon and authenticated -- so no client can reach
--     numbering without going through a command that has already checked its
--     own authority.
--   * post_pos_sale calls the internal helper after its existing
--     can_operate_pos check. Nothing else about the sale changes.
--
-- WHY NOT LOOSEN THE PUBLIC FUNCTION
--
--   Adding 'cashier' to can_write_business_data would give every cashier write
--   access to products, prices, accounts, tax settings and accounting periods
--   through 21 RLS policies and 29 functions. The till needs to number a
--   document, not to edit a chart of accounts. The authority to ring up a sale
--   is can_operate_pos; the authority to reserve a sale's number belongs to
--   whoever may ring up the sale.
--
-- WHAT DOES NOT CHANGE
--
--   Refunds and voids do NOT get this treatment. They go through
--   _ledgr_correction_preflight, which requires can_write_business_data AND a
--   manager approval token for anything outside owner/admin/manager. That is
--   the correct shape for a correction and is left alone: see
--   20270224000000 for the role reduction that follows this.

create or replace function public._ledgr_reserve_pos_document_number(
  p_business_id uuid,
  p_kind text
) returns text
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_number integer;
  v_prefix text;
begin
  if p_kind not in ('invoice', 'expense', 'payroll') then
    raise exception 'Unknown document kind %. Expected invoice, expense or payroll.', p_kind
      using errcode = '22023';
  end if;

  -- Atomic read-and-increment. The row lock serialises concurrent callers, so
  -- two users cannot receive the same number.
  if p_kind = 'invoice' then
    update public.businesses
       set invoice_next_number = invoice_next_number + 1,
           updated_at          = now()
     where id = p_business_id
       and deleted_at is null
    returning invoice_next_number - 1, coalesce(invoice_prefix, 'INV')
      into v_number, v_prefix;

  elsif p_kind = 'expense' then
    update public.businesses
       set expense_next_number = expense_next_number + 1,
           updated_at          = now()
     where id = p_business_id
       and deleted_at is null
    returning expense_next_number - 1, coalesce(expense_prefix, 'EXP')
      into v_number, v_prefix;

  else
    update public.businesses
       set payroll_next_number = payroll_next_number + 1,
           updated_at          = now()
     where id = p_business_id
       and deleted_at is null
    returning payroll_next_number - 1, coalesce(payroll_prefix, 'PAY')
      into v_number, v_prefix;
  end if;

  -- Distinguish a genuinely absent business from a permission problem. The
  -- permission case already returned above, so reaching here means no row.
  if v_number is null then
    raise exception 'Business % does not exist or has been deleted.', p_business_id
      using errcode = 'P0002';   -- no_data_found
  end if;

  return v_prefix || '-' || lpad(v_number::text, 4, '0');
end;
$fn$;

create or replace function public.reserve_next_document_number(
  p_business_id uuid,
  p_kind text
) returns text
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_allowed boolean;
begin
  if p_kind not in ('invoice', 'expense', 'payroll') then
    raise exception 'Unknown document kind %. Expected invoice, expense or payroll.', p_kind
      using errcode = '22023';
  end if;

  -- Payroll numbers are reserved only by payroll roles; everything else by the
  -- general writer set. Checked before the row is touched.
  if p_kind = 'payroll' then
    v_allowed := public.can_write_payroll(p_business_id);
  else
    v_allowed := public.can_write_business_data(p_business_id);
  end if;

  if not v_allowed then
    raise exception 'You do not have permission to record % documents for this business.', p_kind
      using errcode = '42501';   -- insufficient_privilege, mapped to UnauthorizedError
  end if;

  -- The till's own path reaches the same locking and numbering through the
  -- internal helper, after post_pos_sale's can_operate_pos check. Same
  -- counter row, same UPDATE ... RETURNING, so one sequence with no gaps and
  -- no duplicates under concurrent sales.
  return public._ledgr_reserve_pos_document_number(p_business_id, p_kind);
end;
$fn$;

-- ── The sale ────────────────────────────────────────────────────────────────
-- One line changes: the reserve it calls. Everything else, including the
-- can_operate_pos gate at the top, is production's body verbatim.

create or replace function public.post_pos_sale(p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_business_id uuid := (p_payload->>'business_id')::uuid;
  v_client_key uuid := (p_payload->>'client_key')::uuid;
  v_invoice jsonb := p_payload->'invoice';
  v_lines jsonb := p_payload->'lines';
  v_payments jsonb := coalesce(p_payload->'payments', '[]'::jsonb);
  v_is_credit boolean := coalesce((p_payload->>'is_credit_sale')::boolean, false);
  v_shift uuid := nullif(p_payload->>'shift_id','')::uuid;
  v_terminal uuid := nullif(p_payload->>'terminal_id','')::uuid;
  v_term record;
  v_shift_row record;
  v_branch_resolved uuid;
  v_late boolean := false;
  v_existing record;
  v_completion jsonb;
  v_contact uuid;
  v_number text;
  v_invoice_id uuid;
  v_incoming_hash text := public._ledgr_pos_payload_hash(p_payload);

  v_total numeric;
  v_subtotal numeric;
  v_discount numeric;
  v_vat numeric;
  v_rate numeric;
  v_currency text;
  v_functional numeric;
  v_paid numeric := 0;

  v_payment jsonb;
  v_payment_key uuid;
  v_payment_id uuid;
  v_tender uuid;

  -- For mismatch field fallback when stored hash is null (pre-P5-A rows)
  v_stored_line_sum numeric;
  v_incoming_line_sum numeric;
  v_stored_line_count bigint;
  v_incoming_line_count bigint;
begin
  -- 1. Authorization. SECURITY DEFINER, so this guard is mandatory, not
  --    decorative.
  if v_business_id is null or not public.can_operate_pos(v_business_id) then
    raise exception 'You do not have permission to record sales for this business.'
      using errcode = '42501';
  end if;

  -- 1b. R08 till-context authority (caller values may narrow a request, they
  --     may never broaden authority). When the request identifies a terminal,
  --     the terminal is authoritative for branch AND shift scope.
  v_branch_resolved := (v_invoice->>'branch_id')::uuid;
  if v_terminal is not null then
    select * into v_term from public.pos_terminals
     where id = v_terminal and business_id = v_business_id;
    if not found then
      raise exception 'Unknown or foreign terminal (R08).' using errcode = '22023';
    end if;
    if not v_term.is_active then
      raise exception 'Terminal is deactivated (R08).' using errcode = '22023';
    end if;
    if not public.can_access_branch(v_business_id, v_term.branch_id) then
      raise exception 'Caller has no access to the terminal''s branch (R08).' using errcode = '42501';
    end if;
    if v_branch_resolved is not null and v_branch_resolved <> v_term.branch_id then
      raise exception 'Payload branch conflicts with the authorised terminal branch (R08).' using errcode = '22023';
    end if;
    v_branch_resolved := v_term.branch_id;
    if v_shift is null and auth.uid() is not null then
      select * into v_shift_row from public.pos_shifts
       where business_id = v_business_id and terminal_id = v_terminal
         and cashier_id = auth.uid() and status = 'open'
       order by opened_at desc limit 1;
      if v_shift_row.id is not null then
        v_shift := v_shift_row.id;
      end if;
    end if;
  elsif v_branch_resolved is not null and not public.can_access_branch(v_business_id, v_branch_resolved) then
    raise exception 'Caller has no access to the requested branch (R08).' using errcode = '42501';
  end if;

  -- 1c. Any explicitly claimed shift must be trusted-state consistent: same
  --     business, in the caller's branch authority, owned by the caller (or a
  --     manager tier acting on record), and — if a terminal is bound — bound
  --     to that terminal. Closed-shift claims are preserved as DEC-08 late
  --     arrivals instead of silent drawer skips.
  if v_shift is not null then
    select * into v_shift_row from public.pos_shifts
     where id = v_shift and business_id = v_business_id;
    if v_shift_row.id is null then
      raise exception 'Unknown or foreign shift (R08).' using errcode = '22023';
    end if;
    if v_terminal is not null and v_shift_row.terminal_id is distinct from v_terminal then
      raise exception 'Claimed shift does not belong to the claimed terminal (R08).' using errcode = '22023';
    end if;
    if v_shift_row.branch_id is not null and not public.can_access_branch(v_business_id, v_shift_row.branch_id) then
      raise exception 'Caller has no access to the shift''s branch (R08).' using errcode = '42501';
    end if;
    if v_shift_row.cashier_id is distinct from auth.uid() and not exists (
         select 1 from public.business_users bu
          where bu.business_id = v_business_id and bu.user_id = auth.uid()
            and bu.is_active = true and bu.role::text in ('owner','admin','manager')) then
      raise exception 'Sales may only be steered onto the caller''s own shift (R08).' using errcode = '42501';
    end if;
    if v_shift_row.status = 'closed' then
      v_late := true;
    end if;
  end if;
  -- RETAIL FIX C (2026-09-27): only read v_shift_row inside the shift branch.
  -- A sale without a shift (no shift_id, no terminal) previously crashed with
  -- 55000 "record v_shift_row is not assigned yet" because the record was
  -- never selected; the till UI does not force a shift before checkout.
  if v_shift is not null then
    v_branch_resolved := coalesce(v_branch_resolved, v_shift_row.branch_id);
  end if;

  -- 2. Idempotency. A replay returns the committed document AND completes it,
  --    because the commit it is retrying may have died between the invoice and
  --    its ledger/stock half (see the header).
  --    P5-A: if the same clientKey was already committed with a materially
  --    different payload, do NOT silently return it — raise mismatch so the
  --    offline queue quarantines (clientKey-payload-mismatch, 22023) and no
  --    second posting occurs (replay-safe).
  if v_client_key is not null then
    select * into v_existing
      from public.invoices
     where business_id = v_business_id and client_key = v_client_key
     limit 1;

    if found then
      -- P5-A mismatch guard: authoritative comparison. Hash when present,
      -- else material field fallback for pre-P5-A rows (NULL hash).
      if v_existing.payload_hash is not null then
        if v_existing.payload_hash is distinct from v_incoming_hash then
          raise exception 'clientKey payload mismatch: the same clientKey (%) was previously committed with a different payload (payload-tampered / clientKey-payload-mismatch). Original id=% total=% vs incoming total=% hash stored % vs incoming %. No second posting.',
            v_client_key, v_existing.id, v_existing.total_amount, (v_invoice->>'total_amount')::numeric, v_existing.payload_hash, v_incoming_hash
            using errcode = '22023';
        end if;
      else
        -- Fallback for pre-P5-A rows without stored hash: compare material fields.
        -- v_total is derived later from v_invoice; compute here for comparison
        -- by reading the same field we will validate below.
        -- Use total_amount first (the financial identity of the sale).
        if v_existing.total_amount is distinct from (v_invoice->>'total_amount')::numeric then
          raise exception 'clientKey payload mismatch: the same clientKey (%) was previously committed with a different total (%) vs incoming (%). payload-tampered / clientKey-payload-mismatch.',
            v_client_key, v_existing.total_amount, (v_invoice->>'total_amount')::numeric
            using errcode = '22023';
        end if;
        -- Also compare lines sum if totals happen to match but lines differ (e.g. discount change).
        -- Lightweight: sum line_total from stored invoice_lines vs incoming v_lines.
        select coalesce(sum(line_total),0) into v_stored_line_sum
          from public.invoice_lines
         where invoice_id = v_existing.id and business_id = v_business_id;
        select coalesce(sum((l->>'line_total')::numeric),0) into v_incoming_line_sum
          from jsonb_array_elements(v_lines) l;
        if v_stored_line_sum is distinct from v_incoming_line_sum then
          raise exception 'clientKey payload mismatch: the same clientKey (%) was previously committed with different lines sum (%) vs incoming (%). payload-tampered / clientKey-payload-mismatch.',
            v_client_key, v_stored_line_sum, v_incoming_line_sum
            using errcode = '22023';
        end if;
        -- Also compare line counts as an additional material signal.
        select count(*) into v_stored_line_count
          from public.invoice_lines
         where invoice_id = v_existing.id and business_id = v_business_id;
        v_incoming_line_count := jsonb_array_length(v_lines);
        if v_stored_line_count is distinct from v_incoming_line_count then
          raise exception 'clientKey payload mismatch: the same clientKey (%) was previously committed with different line count (%) vs incoming (%). payload-tampered / clientKey-payload-mismatch.',
            v_client_key, v_stored_line_count, v_incoming_line_count
            using errcode = '22023';
        end if;
      end if;

      v_completion := public._ledgr_complete_pos_sale(v_business_id, v_existing.id);
      return jsonb_build_object(
        'id', v_existing.id,
        'number', v_existing.invoice_number,
        'journal_entry_id', coalesce(v_existing.journal_entry_id, (v_completion->>'journal_entry_id')::uuid),
        'idempotent', true
      );
    end if;
  end if;

  -- 3. Validate. The RPC is an executor: the client already resolved accounts
  --    and computed VAT/discount/functional amounts.
  if v_invoice is null or jsonb_typeof(v_invoice) <> 'object'
     or v_lines is null or jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) = 0 then
    raise exception 'Malformed POS sale payload.' using errcode = 'P0001';
  end if;

  v_total    := (v_invoice->>'total_amount')::numeric;
  v_subtotal := coalesce((v_invoice->>'subtotal')::numeric, 0);
  v_discount := coalesce((v_invoice->>'discount_amount')::numeric, 0);
  v_vat      := coalesce((v_invoice->>'vat_amount')::numeric, 0);
  v_rate     := coalesce((v_invoice->>'exchange_rate')::numeric, 1);
  v_currency := coalesce(v_invoice->>'original_currency', v_invoice->>'currency');
  v_functional := coalesce((v_invoice->>'functional_amount')::numeric, v_total * v_rate);

  if v_total is null or v_total <= 0 then
    raise exception 'Enter a valid sale total.' using errcode = 'P0001';
  end if;
  if v_rate is null or v_rate <= 0 then
    raise exception 'Enter a valid exchange rate for this sale.' using errcode = 'P0001';
  end if;

  select coalesce(sum((p->>'amount')::numeric), 0)
    into v_paid
    from jsonb_array_elements(v_payments) p;

  if not v_is_credit and abs(v_paid - v_total) > 0.01 then
    raise exception 'Tenders (%) do not settle the sale total (%).',
      round(v_paid, 2), round(v_total, 2) using errcode = 'P0001';
  end if;
  if v_is_credit and jsonb_array_length(v_payments) > 0 then
    raise exception 'A credit sale cannot carry tender lines.' using errcode = 'P0001';
  end if;

  -- 3b. R06 (register 2026-09-23, POS command surface): every caller-supplied
  --     product reference is tenant-validated at the command boundary.
  if exists (
    select 1
      from jsonb_array_elements(v_lines) l
     where nullif(l->>'product_id', '') is not null
       and not exists (
         select 1
           from public.products p
          where p.id = (l->>'product_id')::uuid
            and p.business_id = v_business_id
       )
  ) then
    raise exception 'A sale line references a product that does not belong to this business (R06).'
      using errcode = '22023';
  end if;

  -- H-2 (2026-09-26): server-side arithmetic authority over browser amounts.
  perform public._ledgr_assert_pos_sale_amounts(v_business_id, v_invoice, v_lines);

  -- 4. Plan limit, then the document number (an offline placeholder becomes a
  --    real number here).
  perform public._ledgr_assert_usage_limit(v_business_id);
  v_number := public._ledgr_reserve_pos_document_number(v_business_id, 'invoice');

  -- 5. The customer, resolved or created in SQL so the till needs no direct
  --    write on contacts.
  v_contact := public._ledgr_resolve_sale_contact(
    v_business_id, v_invoice->>'contact_id', coalesce(p_payload->'customer', '{}'::jsonb)
  );

  -- 6. Document + lines. The unique (business_id, client_key) index is the
  --    backstop for a concurrent double-submit. P5-A stores payload_hash.
  begin
    insert into public.invoices (
      business_id, invoice_number, invoice_type, status, contact_id,
      issue_date, due_date, currency, exchange_rate,
      original_currency, original_amount, functional_currency, functional_amount,
      rate_date, rate_is_stale, subtotal, discount_amount, discount_percent,
      taxable_amount, vat_amount, wht_amount, total_amount, amount_paid,
      ar_account_id, revenue_account_id, notes,
      branch_id, department_id, created_by, client_key, pos_shift_id, payload_hash
    ) values (
      v_business_id,
      v_number,
      coalesce(v_invoice->>'invoice_type', 'invoice'),
      -- RETAIL FIX A (2026-09-27): a till sale whose tenders settle the total is
      -- 'paid' at insert. The client posts status 'sent' (buildPosSaleQueuePayload)
      -- and nothing flipped it afterwards, so get_pos_shift_report and
      -- close_pos_shift_command — which derive drawer totals from invoices with
      -- status='paid' — showed ZERO sales and a false variance for every real
      -- till sale. Credit sales and unpaid sales keep the client's status.
      case when not v_is_credit and abs(v_paid - v_total) <= 0.01
             then 'paid'::public.invoice_status
             else coalesce(v_invoice->>'status', 'paid')::public.invoice_status
      end,
      v_contact,
      (v_invoice->>'issue_date')::date,
      coalesce((v_invoice->>'due_date')::date, (v_invoice->>'issue_date')::date),
      coalesce(v_invoice->>'currency', v_currency),
      v_rate,
      v_currency,
      (v_invoice->>'original_amount')::numeric,
      v_invoice->>'functional_currency',
      v_functional,
      (v_invoice->>'rate_date')::date,
      coalesce((v_invoice->>'rate_is_stale')::boolean, false),
      v_subtotal,
      v_discount,
      coalesce((v_invoice->>'discount_percent')::numeric, 0),
      coalesce((v_invoice->>'taxable_amount')::numeric, v_subtotal),
      v_vat,
      coalesce((v_invoice->>'wht_amount')::numeric, 0),
      v_total,
      v_paid,
      (v_invoice->>'ar_account_id')::uuid,
      (v_invoice->>'revenue_account_id')::uuid,
      coalesce(v_invoice->>'notes', v_invoice->>'description'),
      v_branch_resolved,
      (v_invoice->>'department_id')::uuid,
      coalesce(auth.uid(), public._ledgr_try_uuid(v_invoice->>'created_by')),  -- actor, uuid on live DB (2026-09-27)
      v_client_key,
      v_shift,
      v_incoming_hash
    ) returning id into v_invoice_id;
  exception when unique_violation then
    -- Lost a race with a retry of the same sale: fall in behind it,
    -- but P5-A must still enforce mismatch guard before returning idempotent.
    select * into v_existing
      from public.invoices
     where business_id = v_business_id and client_key = v_client_key
     limit 1;
    if not found then
      raise;
    end if;
    -- Same mismatch guard as the idempotency-hit path above (duplicated for the race window).
    if v_existing.payload_hash is not null then
      if v_existing.payload_hash is distinct from v_incoming_hash then
        raise exception 'clientKey payload mismatch (race): the same clientKey (%) was previously committed with a different payload (payload-tampered / clientKey-payload-mismatch). Original id=% hash stored % vs incoming %. No second posting.',
          v_client_key, v_existing.id, v_existing.payload_hash, v_incoming_hash
          using errcode = '22023';
      end if;
    else
      if v_existing.total_amount is distinct from (v_invoice->>'total_amount')::numeric then
        raise exception 'clientKey payload mismatch (race): the same clientKey (%) was previously committed with a different total (%) vs incoming (%). payload-tampered / clientKey-payload-mismatch.',
          v_client_key, v_existing.total_amount, (v_invoice->>'total_amount')::numeric
          using errcode = '22023';
      end if;
      select coalesce(sum(line_total),0) into v_stored_line_sum
        from public.invoice_lines
       where invoice_id = v_existing.id and business_id = v_business_id;
      select coalesce(sum((l->>'line_total')::numeric),0) into v_incoming_line_sum
        from jsonb_array_elements(v_lines) l;
      if v_stored_line_sum is distinct from v_incoming_line_sum then
        raise exception 'clientKey payload mismatch (race): the same clientKey (%) was previously committed with different lines sum (%) vs incoming (%). payload-tampered / clientKey-payload-mismatch.',
          v_client_key, v_stored_line_sum, v_incoming_line_sum
          using errcode = '22023';
      end if;
    end if;
    v_completion := public._ledgr_complete_pos_sale(v_business_id, v_existing.id);
    return jsonb_build_object(
      'id', v_existing.id,
      'number', v_existing.invoice_number,
      'journal_entry_id', coalesce(v_existing.journal_entry_id, (v_completion->>'journal_entry_id')::uuid),
      'idempotent', true
    );
  end;

  insert into public.invoice_lines (
    business_id, invoice_id, line_number, description, quantity, unit_price,
    discount_percent, discount_amount, tax_code, tax_rate, tax_amount, line_total,
    product_id, account_id
  )
  select
    v_business_id, v_invoice_id,
    coalesce((l->>'line_number')::numeric, row_number() over ()),
    l->>'description',
    (l->>'quantity')::numeric,
    (l->>'unit_price')::numeric,
    coalesce((l->>'discount_percent')::numeric, 0),
    coalesce((l->>'discount_amount')::numeric, 0),
    coalesce(l->>'tax_code', 'none')::public.tax_code,
    coalesce((l->>'tax_rate')::numeric, 0),
    coalesce((l->>'tax_amount')::numeric, 0),
    (l->>'line_total')::numeric,
    (l->>'product_id')::uuid,
    (l->>'account_id')::uuid
  from jsonb_array_elements(v_lines) l;

  -- 7. Tenders. Each row carries the key the client minted for it
  --    (deriveClientKey(clientKey, index)); the unique index makes a retry a
  --    no-op, and the stored row id is what the settlement entry is keyed by.
  for v_payment in select * from jsonb_array_elements(v_payments) loop
    v_payment_key := coalesce((v_payment->>'client_key')::uuid, gen_random_uuid());
    -- RETAIL FIX B (2026-09-27): resolve the tender account from the payment
    -- method, mirroring the legacy client rule (resolveTenderAccountId): mobile
    -- money lands on 1125/1126, card/transfer on the first bank account, cash
    -- (and any fallback) on 1110. The client sends no bank_account_id, so the
    -- previous default sent EVERY tender to cash on hand.
    v_tender := public._ledgr_pos_tender_account(
      v_business_id,
      coalesce(v_payment->>'payment_method', 'cash'),
      (v_payment->>'bank_account_id')::uuid);

    insert into public.invoice_payments (
      business_id, invoice_id, amount, currency, exchange_rate,
      original_amount, original_currency, functional_amount,
      payment_date, payment_method, bank_account_id, reference, created_by, client_key
    ) values (
      v_business_id, v_invoice_id, (v_payment->>'amount')::numeric,
      coalesce(v_payment->>'currency', v_currency),
      coalesce((v_payment->>'exchange_rate')::numeric, v_rate),
      coalesce((v_payment->>'original_amount')::numeric, (v_payment->>'amount')::numeric),
      coalesce(v_payment->>'original_currency', v_currency),
      coalesce((v_payment->>'functional_amount')::numeric, (v_payment->>'amount')::numeric),
      coalesce((v_payment->>'payment_date')::date, (v_invoice->>'issue_date')::date),
      coalesce(v_payment->>'payment_method', 'cash')::public.payment_method,
      v_tender,
      v_payment->>'reference',
      coalesce(auth.uid(), public._ledgr_try_uuid(coalesce(v_payment->>'created_by', v_invoice->>'created_by'))),
      v_payment_key
    )
    on conflict (business_id, client_key) do nothing;
  end loop;

  -- 8. Ledger, stock and COGS — the same helper the replay path uses.
  v_completion := public._ledgr_complete_pos_sale(v_business_id, v_invoice_id);

  -- 9. Drawer totals, only while the shift is open: a closed shift has been
  --    counted, explained and signed, and rewriting it afterwards would make
  --    the Z-report disagree with the data behind it. The caller surfaces a
  --    warning when a sale lands after its shift closed (applyShiftTotals).
  if v_shift is not null then
    update public.pos_shifts
       set cash_sales_amount  = cash_sales_amount  + coalesce((p_payload->>'cash_sales')::numeric, 0),
           other_sales_amount = other_sales_amount + coalesce((p_payload->>'other_sales')::numeric, 0),
           total_sales_amount =
             (cash_sales_amount + coalesce((p_payload->>'cash_sales')::numeric, 0))
             + (other_sales_amount + coalesce((p_payload->>'other_sales')::numeric, 0)),
           expected_cash =
             opening_cash
             + (cash_sales_amount + coalesce((p_payload->>'cash_sales')::numeric, 0))
             + cash_in_amount - cash_out_amount - refunds_amount,
           updated_at = now()
     where id = v_shift
       and business_id = v_business_id
       and status = 'open';
  end if;

  -- 9b. DEC-08 late arrival: the sale committed against a shift that is
  --     already closed. The historical close stays untouched; the arrival is
  --     recorded as an append-only adjustment (unique on command key).
  if v_late then
    insert into public.pos_shift_late_adjustments (
      business_id, shift_id, invoice_id, command_key, amount, reason, detected_at
    ) values (
      v_business_id, v_shift, v_invoice_id,
      v_client_key::text || ':late', coalesce(v_total, 0),
      'POS sale posted after the shift closed (offline/reconnect arrival; DEC-08).',
      now()
    ) on conflict (business_id, command_key) do nothing;
  end if;

  return jsonb_build_object(
    'id', v_invoice_id,
    'number', v_number,
    'journal_entry_id', (v_completion->>'journal_entry_id')::uuid,
    'cogs_entry_id', (v_completion->>'cogs_entry_id')::uuid,
    'idempotent', false
  );
end;
$$;

-- The internal helper is unreachable from a client. SECURITY DEFINER functions
-- in this schema are executable by PUBLIC unless revoked, which is why this is
-- an explicit revoke and not an omission.
revoke all on function public._ledgr_reserve_pos_document_number(uuid, text) from public, anon, authenticated;

-- The public function keeps production's grants.
revoke all on function public.reserve_next_document_number(uuid, text) from public, anon;
grant execute on function public.reserve_next_document_number(uuid, text) to authenticated, service_role;

revoke all on function public.post_pos_sale(jsonb) from public, anon, authenticated;

-- ── Post-check ──────────────────────────────────────────────────────────────
-- Fails the migration rather than leaving a half-applied shape.
do $$
declare
  v_internal_exec boolean;
  v_public_exec   boolean;
  v_internal_src  text;
  v_sale_src      text;
  v_public_src    text;
begin
  -- The number is reserved by exactly one implementation.
  select (prosrc) into v_internal_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = '_ledgr_reserve_pos_document_number';
  if v_internal_src is null then
    raise exception '20270223000000 FAILED: _ledgr_reserve_pos_document_number does not exist'
      using errcode = 'raise_exception';
  end if;

  -- It still increments the same counter under the same lock, so numbering stays
  -- contiguous and collision-free.
  if position('invoice_next_number = invoice_next_number + 1' in v_internal_src) = 0
     or position('returning invoice_next_number - 1' in v_internal_src) = 0 then
    raise exception '20270223000000 FAILED: the internal reserve no longer increments the invoice counter atomically'
      using errcode = 'raise_exception';
  end if;

  -- It carries no permission check of its own. If someone adds one, the till
  -- breaks again in exactly the way this migration exists to fix.
  if position('can_write_business_data' in v_internal_src) > 0
     or position('can_operate_pos' in v_internal_src) > 0 then
    raise exception '20270223000000 FAILED: the internal reserve grew a permission check'
      using errcode = 'raise_exception';
  end if;

  -- And it is not reachable by a client role.
  if has_function_privilege('authenticated', 'public._ledgr_reserve_pos_document_number(uuid, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public._ledgr_reserve_pos_document_number(uuid, text)', 'EXECUTE') then
    raise exception '20270223000000 FAILED: a client role can execute the internal reserve'
      using errcode = 'raise_exception';
  end if;

  -- The public function still refuses, and still refuses the same way.
  select prosrc into v_public_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'reserve_next_document_number';
  if position('can_write_business_data' in v_public_src) = 0 then
    raise exception '20270223000000 FAILED: the public reserve lost its permission check'
      using errcode = 'raise_exception';
  end if;
  if position('42501' in v_public_src) = 0 then
    raise exception '20270223000000 FAILED: the public reserve no longer raises 42501'
      using errcode = 'raise_exception';
  end if;
  if has_function_privilege('anon', 'public.reserve_next_document_number(uuid, text)', 'EXECUTE') then
    raise exception '20270223000000 FAILED: anon can execute the public reserve'
      using errcode = 'raise_exception';
  end if;

  -- The sale calls the internal helper, not the permission-gated one.
  select prosrc into v_sale_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'post_pos_sale';
  if position('_ledgr_reserve_pos_document_number' in v_sale_src) = 0 then
    raise exception '20270223000000 FAILED: post_pos_sale does not use the internal reserve'
      using errcode = 'raise_exception';
  end if;
  if position('public.reserve_next_document_number' in v_sale_src) > 0 then
    raise exception '20270223000000 FAILED: post_pos_sale still calls the permission-gated reserve'
      using errcode = 'raise_exception';
  end if;

  -- The till gate is untouched: this grants numbering to the till, not the
  -- sale to everyone.
  if position('can_operate_pos' in v_sale_src) = 0 then
    raise exception '20270223000000 FAILED: post_pos_sale lost its can_operate_pos gate'
      using errcode = 'raise_exception';
  end if;
end $$;
