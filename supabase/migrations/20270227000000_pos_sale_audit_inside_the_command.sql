-- 20270227000000_pos_sale_audit_inside_the_command.sql
--
-- THE POS SALE'S AUDIT ENTRY IS WRITTEN BY THE SALE, IN THE SALE'S TRANSACTION
--
-- ── The defect ──────────────────────────────────────────────────────────────
--
--   post_pos_sale wrote nothing to audit_log. The entry came from a separate
--   client call issued AFTER the RPC had committed:
--
--     src/services/posService.ts  logPosSaleAudit()
--       supabase.rpc('log_manual_audit_event', { p_event_type: 'pos_sale', ... })
--
--   wrapped in retryNonCritical, its failure reduced to a warning. A sale could
--   post, hand over a receipt, and leave no audit row.
--
--   Measured read-only on production (hsuhuvuxfuufrlejsatw) before this change:
--
--     * 7 invoices with pos_shift_id not null exist, in ONE business
--       (d38e4ce8-324b-4d27-b42d-74c25c5288a7, Demo company Ltd), created
--       2026-11-23/24.
--     * ZERO audit_log rows with event_type = 'pos_sale', for every business.
--     * all 7 POS invoices were created by 487334df-a057-45c3-b088-85e6c0a6aeb3,
--       whose role in that business is 'owner'.
--
--   Each of the 7 carries exactly 4 audit rows, all event_type INSERT/UPDATE
--   written by the log_table_change trigger -- mechanical row history, not a
--   pos_sale event. No POS sale has ever produced one.
--
--   The mechanism is NOT established. An earlier draft of this header said the
--   till's call was refused 42501 by log_manual_audit_event's write tier. That
--   cannot be true for these 7 rows: the actor was an owner, who passes
--   can_write_business_data and always did. Whether the client call failed, or
--   never ran, is not observable from the data. What IS established is the
--   outcome: 7 POS invoices, 0 pos_sale entries.
--
-- ── The fix ─────────────────────────────────────────────────────────────────
--
--   post_pos_sale writes one 'pos_sale' entry itself, after the sale is
--   complete, in the sale's transaction.
--
--   It calls the shared chain-and-insert tail (below), which log_manual_audit_event
--   also calls. That tail is the ONE definition of:
--     * the previous hash for the business      (order by id desc limit 1)
--     * audit_chain_hash over the row's fields
--     * the insert of the chained row, with prev_hash / entry_hash / occurred_at
--   Both callers keep their own authorisation, validation and redaction; only
--   the tail is shared.
--
--   The entry is built from what the command itself just wrote (the invoice id
--   and the number the command reserved), so it cannot disagree with the
--   invoice it names. A sale that could choose its own resource_ref or total
--   could write an audit row that disagrees with the document.
--
-- ── Chains and idempotency ──────────────────────────────────────────────────
--
--   * The new row is a business-wide audit_chain_hash row: prev_hash is the
--     latest entry for the business whatever its event_type, entry_hash from
--     audit_chain_hash. That is the scheme verify_audit_chain checks (CORE-005:
--     the verifier is itself broken on production -- see the register -- and
--     log_table_change writes a second, incompatible scheme).
--   * The idempotent-replay path returns the EXISTING invoice without re-running
--     the sale. The audit call sits after that early return, so replaying a
--     clientKey appends nothing. There is no unique constraint on audit_log
--     that could catch a duplicate, which is why position is the guarantee and
--     why the post-check below asserts it.
--
-- ── Scope ───────────────────────────────────────────────────────────────────
--
--   * pos_refund and pos_void are NOT covered. They remain client-side
--     writes (src/services/posService.ts, the legacy path). Backlog.
--   * No backfill: 7 historical POS invoices have no entry and cannot be given
--     one that was never written -- inventing rows in an append-only,
--     hash-chained ledger would falsify it.
--   * The client call in logPosSaleAudit is NOT removed. It is scoped to
--     commitPosSaleDocumentsLegacy, the offline/demo path that has no server
--     command to write its entry. The RPC path returns from
--     loadCommittedPosSale before reaching it, so an RPC sale gets exactly one
--     entry -- the server's.
--
-- ── Carried forward: CORE-011 ───────────────────────────────────────────────
--
--   The header of 20270223000000 said reserve_next_document_number kept "its
--   body ... exactly as production has them (md5 e1c1fa99... before and after)".
--   It did not: 2254 bytes became 1108. Applied migrations are never edited; the
--   correction lives in qualification/findings-core.md as CORE-011.

-- ── The shared chain-and-insert tail ────────────────────────────────────────
--
-- Given an already-authorized, already-redacted entry, resolve the business's
-- previous hash, hash the row, and insert it chained. SECURITY DEFINER because
-- audit_log takes no client INSERT since 20270225000000.
--
-- Grants: EXECUTE is revoked from PUBLIC, anon and authenticated. The ONLY
-- callers are two SECURITY DEFINER functions in this schema, which execute it
-- with the owner's privilege; no client role needs or gets it.
create or replace function public._ledgr_audit_append(
  p_business_id   uuid,
  p_user_id       uuid,
  p_user_email    text,
  p_event_type    text,
  p_resource_type text,
  p_resource_id   uuid,
  p_resource_ref  text,
  p_old_values    jsonb,
  p_new_values    jsonb,
  p_notes         text,
  p_ip            inet,
  p_occurred_at   timestamptz
) returns text
language plpgsql
volatile
security definer
set search_path = public
as $fn$
declare
  v_prev text;
  v_hash text;
begin
  select entry_hash into v_prev
    from public.audit_log
   where business_id = p_business_id
   order by id desc
   limit 1;

  v_hash := public.audit_chain_hash(
    v_prev, p_business_id, p_user_id, p_occurred_at, p_event_type, p_resource_type,
    p_resource_id::text, p_resource_ref, p_old_values, p_new_values, p_notes
  );

  insert into public.audit_log (
    business_id, user_id, user_email, event_type, resource_type, resource_id,
    resource_ref, old_values, new_values, notes, occurred_at, ip_address,
    prev_hash, entry_hash
  ) values (
    p_business_id, p_user_id, p_user_email, p_event_type, p_resource_type,
    p_resource_id, p_resource_ref, p_old_values, p_new_values, p_notes,
    p_occurred_at, p_ip, v_prev, v_hash
  );

  return v_hash;
end;
$fn$;

comment on function public._ledgr_audit_append(uuid, uuid, text, text, text, uuid, text, jsonb, jsonb, text, inet, timestamptz) is
  'The one chain-and-insert tail for audit_log: resolve the business''s previous hash, compute audit_chain_hash over the row, insert it chained. Shared by log_manual_audit_event and _ledgr_pos_audit_entry. SECURITY DEFINER; no client role may execute it.';

revoke all on function public._ledgr_audit_append(uuid, uuid, text, text, text, uuid, text, jsonb, jsonb, text, inet, timestamptz)
  from public, anon, authenticated;

-- ── The till-audit entry writer ─────────────────────────────────────────────
--
-- A sale's entry, from the values the sale just wrote. Authorises nothing new:
-- it is revoked from every client role and only the sale command calls it.
create or replace function public._ledgr_pos_audit_entry(
  p_business_id   uuid,
  p_event_type    text,
  p_resource_id   uuid,
  p_resource_ref  text,
  p_new_values    jsonb,
  p_notes         text
) returns void
language plpgsql
volatile
security definer
set search_path = public
as $fn$
declare
  v_user  uuid := auth.uid();
  v_email text;
  v_now   timestamptz := now();
begin
  if v_user is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  if p_event_type is null
     or p_event_type not in ('pos_sale', 'pos_refund', 'pos_void') then
    raise exception 'A till audit entry must be pos_sale, pos_refund or pos_void (got %).', p_event_type
      using errcode = '22023';
  end if;

  if p_resource_id is null or not exists (
    select 1 from public.invoices
     where id = p_resource_id and business_id = p_business_id
  ) then
    raise exception 'A till audit entry must name an invoice in this business.' using errcode = '22023';
  end if;

  select email into v_email from auth.users where id = v_user;

  perform public._ledgr_audit_append(
    p_business_id, v_user, v_email, p_event_type, 'invoices', p_resource_id,
    p_resource_ref, null::jsonb, public._redact_audit_pii(p_new_values), p_notes,
    public._audit_request_ip(), v_now
  );
end;
$fn$;

comment on function public._ledgr_pos_audit_entry(uuid, text, uuid, text, jsonb, text) is
  'Appends one hash-chained till audit entry (pos_sale / pos_refund / pos_void) for an invoice, via the shared _ledgr_audit_append tail. Called by post_pos_sale inside its own transaction. SECURITY DEFINER; no client role may execute it.';

revoke all on function public._ledgr_pos_audit_entry(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated;

-- ── log_manual_audit_event, refactored onto the shared tail ─────────────────
--
-- Behaviour is unchanged: same signature, same gates, same 42501/22023, same
-- redaction, same ordering, same row. Only the tail (chain lookup, hash,
-- insert) is delegated. Any difference is asserted by the test that ships with
-- this PR.
create or replace function public.log_manual_audit_event(
  p_business_id uuid,
  p_event_type text,
  p_resource_type text,
  p_resource_id text,
  p_resource_ref text default null,
  p_old_values jsonb default null,
  p_new_values jsonb default null,
  p_notes text default null
) returns void
language plpgsql
volatile
security definer
set search_path = public
as $fn$
DECLARE
  v_user_id uuid := auth.uid();
  v_email text;
  v_now timestamptz := now();
  v_resource_id uuid;
  v_old_values jsonb := public._redact_audit_pii(p_old_values);
  v_new_values jsonb := public._redact_audit_pii(p_new_values);
  v_ip inet := public._audit_request_ip();
  v_till_event_ok boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.' USING errcode = '42501';
  END IF;
  -- The till writes its own audit rows through this function (a sale's
  -- pos_sale entry, a refund's pos_refund entry), so gating it on the
  -- master-data write tier meant a cashier completed a sale and wrote no audit
  -- row -- the entry the audit trail exists to hold. The authority to describe
  -- what you just did is the authority to do it, which is can_operate_pos.
  --
  -- Nothing widens: the tenant check below still refuses a caller outside this
  -- business, the PII redaction still runs, and the hash chain still links to
  -- the previous entry. Only the role list behind the gate changes.
  IF NOT (public.can_write_business_data(p_business_id) OR public.can_operate_pos(p_business_id)) THEN
    RAISE EXCEPTION 'You do not have permission to write audit entries for this business.'
      USING errcode = '42501';
  END IF;

  -- A caller who reaches this function ONLY through the till -- i.e. the till
  -- gate is true and the master-data write tier is not -- may write the three
  -- entries the till itself produces. Nobody else's history.
  --
  -- Without this a cashier could write any event type the table accepts:
  -- 'period_locked', 'journal_entry_reversed', an 'invoice_voided' against a
  -- document they never touched. The row is hash-chained and permanent, and the
  -- audit trail is the record of who did what, so the authority to append to it
  -- must not exceed the authority to act.
  --
  -- The three are exactly the till's own writes (src/services/posService.ts):
  --   pos_sale   1000    pos_refund 1380    pos_void 1495
  -- Every other caller -- journal reversal, period close/unlock, back-office --
  -- holds the write tier and is unaffected.
  IF NOT public.can_write_business_data(p_business_id) THEN
    -- The boolean is assigned first so the check is null-safe without an
    -- "is null" test on the argument: `null = ANY(...)` is NULL, and an IF over
    -- NULL would fall through and admit a null event type. coalesce on the
    -- local, not on the parameter, also keeps the generated RPC signature at
    -- `p_event_type: string` (the repo's type generator reads the body).
    v_till_event_ok := p_event_type = ANY (ARRAY['pos_sale', 'pos_refund', 'pos_void']);
    IF NOT coalesce(v_till_event_ok, false) THEN
      RAISE EXCEPTION 'The till may record pos_sale, pos_refund and pos_void audit entries only (got %).', p_event_type
        USING errcode = '42501';
    END IF;
  END IF;

  -- audit_log.resource_id is uuid on production and text in this repository.
  -- Validate once, in words: a malformed id must not surface as a driver-level
  -- 22P02, and it must not enter the chain, which is hashed over the raw text so
  -- existing hashes keep verifying. Assigning the uuid into a text column is a
  -- valid assignment cast, so one expression serves both shapes.
  BEGIN
    v_resource_id := nullif(btrim(p_resource_id), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'The resource id must be a valid identifier.' USING ERRCODE = '22023';
  END;

  SELECT email INTO v_email FROM auth.users WHERE id = v_user_id;
  PERFORM public._ledgr_audit_append(
    p_business_id, v_user_id, v_email, p_event_type, p_resource_type, v_resource_id,
    p_resource_ref, v_old_values, v_new_values, p_notes, v_ip, v_now
  );
END;
$fn$;

-- ── post_pos_sale, with the audit write inside the transaction ──────────────
--
-- Body carried forward VERBATIM from 20270223000000, which is byte-identical to
-- production (md5 7d7f8a50309eec30930482e9c6c8f0d5, 22218 bytes, CRLF-normalised
-- and including the stored leading newline). The ONLY change is the inserted
-- audit block after the idempotent-replay return: no existing line is edited,
-- removed or reordered.
create or replace function public.post_pos_sale(p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $fn$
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

  -- THE SALE'S AUDIT ENTRY, INSIDE THE SALE. Written here rather than by the
  -- client so that a sale which committed cannot be missing its row: the
  -- client's call is a second transaction that may never happen. Placed after
  -- the idempotent-replay return above, so replaying a clientKey appends
  -- nothing.
  --
  -- Every identifying value comes from what the sale just wrote -- the invoice
  -- id and the number the command reserved -- so the entry cannot disagree
  -- with the invoice it names.
  perform public._ledgr_pos_audit_entry(
    v_business_id,
    'pos_sale',
    v_invoice_id,
    v_number,
    jsonb_build_object(
      'invoiceId', v_invoice_id,
      'invoiceNumber', v_number,
      'branchId', v_branch_resolved,
      'shiftId', v_shift,
      'terminalId', v_terminal,
      'total', v_total,
      'cashSales', (p_payload->>'cash_sales')::numeric,
      'otherSales', (p_payload->>'other_sales')::numeric,
      'isCreditSale', v_is_credit,
      'itemsCount', jsonb_array_length(v_lines)
    ),
    'POS sale ' || v_number || ' posted by the till command'
  );

  return jsonb_build_object(
    'id', v_invoice_id,
    'number', v_number,
    'journal_entry_id', (v_completion->>'journal_entry_id')::uuid,
    'cogs_entry_id', (v_completion->>'cogs_entry_id')::uuid,
    'idempotent', false
  );
end;
$fn$;

revoke all on function public.post_pos_sale(jsonb) from public, anon, authenticated;

-- ── Post-check ──────────────────────────────────────────────────────────────
do $$
declare
  v_sale_src   text;
  v_lm_src     text;
  v_helper_src text;
  v_entry_at   int;
  v_replay_at  int;
begin
  -- The shared tail exists, is definer-owned, and no client role may execute it.
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_ledgr_audit_append' and p.prosecdef
  ) then
    raise exception '20270227000000 FAILED: _ledgr_audit_append must be SECURITY DEFINER';
  end if;
  if has_function_privilege('authenticated',
       'public._ledgr_audit_append(uuid,uuid,text,text,text,uuid,text,jsonb,jsonb,text,inet,timestamptz)', 'EXECUTE')
     or has_function_privilege('anon',
       'public._ledgr_audit_append(uuid,uuid,text,text,text,uuid,text,jsonb,jsonb,text,inet,timestamptz)', 'EXECUTE') then
    raise exception '20270227000000 FAILED: a client role can execute _ledgr_audit_append';
  end if;

  -- Both callers use the tail.
  select prosrc into v_lm_src
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'log_manual_audit_event';
  if position('_ledgr_audit_append' in v_lm_src) = 0 then
    raise exception '20270227000000 FAILED: log_manual_audit_event does not use _ledgr_audit_append';
  end if;

  select prosrc into v_sale_src
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'post_pos_sale';
  if position('_ledgr_pos_audit_entry' in v_sale_src) = 0 then
    raise exception '20270227000000 FAILED: post_pos_sale does not write its audit entry';
  end if;

  select prosrc into v_helper_src
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = '_ledgr_pos_audit_entry';
  if position('_ledgr_audit_append' in v_helper_src) = 0 then
    raise exception '20270227000000 FAILED: _ledgr_pos_audit_entry does not use _ledgr_audit_append';
  end if;

  -- The audit call sits AFTER the idempotent-replay return.
  v_entry_at  := position('_ledgr_pos_audit_entry' in v_sale_src);
  v_replay_at := position('''idempotent'', true' in v_sale_src);
  if v_replay_at = 0 then
    raise exception '20270227000000 FAILED: the idempotent replay return is missing';
  end if;
  if v_entry_at < v_replay_at then
    raise exception '20270227000000 FAILED: the audit call precedes the idempotency guard';
  end if;

  -- _ledgr_pos_audit_entry is itself unreachable by a client role.
  if has_function_privilege('authenticated',
       'public._ledgr_pos_audit_entry(uuid,text,uuid,text,jsonb,text)', 'EXECUTE')
     or has_function_privilege('anon',
       'public._ledgr_pos_audit_entry(uuid,text,uuid,text,jsonb,text)', 'EXECUTE') then
    raise exception '20270227000000 FAILED: a client role can execute _ledgr_pos_audit_entry';
  end if;

  -- post_pos_sale keeps its till gate.
  if position('can_operate_pos' in v_sale_src) = 0 then
    raise exception '20270227000000 FAILED: post_pos_sale lost its can_operate_pos gate';
  end if;
end $$;
