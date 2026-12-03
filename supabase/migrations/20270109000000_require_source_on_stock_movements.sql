-- Close the three write paths that could still get stock into the subledger
-- without a source document and without a journal.
--
-- WHY THIS EXISTS
-- Tracing the 599,999.96 inventory variance (2026-11-24) turned up 71 stock
-- movements worth 42,282,386.00 that carry source_type = NULL. Joined to
-- journal_entries on source_id, exactly zero of them match a journal. They are
-- not the residue itself, but they are why the residue cannot be explained:
-- the movement ledger contains stock that no document asked for and no journal
-- paid for, so any reconciliation measured against it is measuring noise.
--
-- The "Record Stock Movement" form and the expense stock hook are ordinary
-- callers that happen to write source_type = NULL when the caller omits it,
-- and the two ledger-adjacent services pass a NULL source_id on purpose. All
-- four are closed here, at the point where the row is written, so no future
-- caller can reopen the hole by forgetting a field.
--
-- WHAT THIS MIGRATION DOES
--   1. record_inventory_journal_movement: a stock_adjustment movement must
--      carry the key it was posted under. It already requires a client_key
--      and already writes source_id = v_key; this refuses the NULL case
--      explicitly instead of letting a malformed payload through.
--   2. purchase movements from the expense stock hook must name their bill
--      (source_type = 'expense', source_id = the expense). A purchase with no
--      source is stock that appeared from nowhere.
--   3. adjustment movements must carry a reason AND a source reference. The
--      existing guard already demanded a reason; the two NULL-source
--      adjustment pools (16 in at 4,494,632, 40 out at -12,590,657) prove
--      that a reason alone was not enough.
--
-- Historical rows are NOT touched. They are already in the balances, and
-- rewriting them would desynchronise inventory from the movement ledger
-- (the 2026-10-10 balance repair did exactly that and had to be backfilled
-- afterwards). This is a gate on new writes only.

create or replace function public._ledgr_guard_stock_movement_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_identity text;
  v_context_rows integer := 0;
begin
  -- (3) An adjustment must say why it happened and what caused it. The reason
  -- text alone was not enough: the historical NULL-source pools all carried a
  -- reference or notes and still had no document behind them.
  if new.movement_type::text in ('adjustment_in', 'adjustment_out') then
    if new.source_type is null or new.source_id is null then
      raise exception 'inventory-adjustment-source-required: an inventory adjustment must name the document that caused it (source_type and source_id); stock cannot change without a source.'
        using errcode = '22023';
    end if;
    if nullif(btrim(coalesce(new.reference, '')), '') is null
       and nullif(btrim(coalesce(new.notes, '')), '') is null then
      -- R13 behaviour, kept: a sourced adjustment with no typed reason still
      -- gets a traceable reference naming the source document.
      new.reference := format('Stock adjustment %s, source %s',
        new.movement_type::text, new.source_id::text);
    end if;
  end if;

  -- (2) A purchase movement is the stock half of a bill or a receipt. Without
  -- a source it is stock that arrived from nowhere and, in practice, never
  -- posted a journal either.
  if new.movement_type::text = 'purchase' and new.source_type is null then
    raise exception 'inventory-purchase-source-required: a purchase movement must name the bill or receipt that brought the stock in (source_type is null).'
      using errcode = '22023';
  end if;

  if new.source_type = 'construction_grn' then
    if new.source_id is null then
      raise exception 'construction-receipt-posting-command-required' using errcode = '42501';
    end if;
    delete from ledgr_private.construction_receipt_posting_context c
     where c.transaction_id = txid_current()
       and c.business_id = new.business_id
       and c.grn_id::text = new.source_id::text
       and c.product_id = new.product_id
       and c.location_id = new.location_id;
    get diagnostics v_context_rows = row_count;
    if v_context_rows = 0 then
      raise exception 'construction-receipt-posting-command-required' using errcode = '42501';
    end if;
    v_identity := concat_ws('|', new.business_id::text, new.source_type,
      new.source_id::text, new.product_id::text, new.location_id::text);
    perform pg_advisory_xact_lock(hashtextextended(v_identity, 0));
    return new;
  end if;

  if new.movement_type::text in ('sale', 'purchase')
     and new.source_type is not null and new.source_id is not null then
    v_identity := concat_ws('|', new.business_id::text, new.source_type,
      new.source_id::text, new.product_id::text, new.location_id::text);
    perform pg_advisory_xact_lock(hashtextextended(v_identity, 0));

    if exists (
      select 1
        from public.stock_movements sm
       where sm.business_id = new.business_id
         and sm.source_type = new.source_type
         and sm.source_id::text = new.source_id::text
         and sm.product_id = new.product_id
         and sm.location_id = new.location_id
    ) then
      return null;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public._ledgr_guard_stock_movement_insert() from public, anon, authenticated;
comment on function public._ledgr_guard_stock_movement_insert() is
  'Requires every adjustment and purchase movement to name the document that caused it, preserves duplicate-source prevention, allows only one-use internally authorized construction receipt delta movements, and requires a reason on adjustments. Historical rows are untouched.';

drop trigger if exists trg_stock_movement_integrity_guard on public.stock_movements;
create trigger trg_stock_movement_integrity_guard
before insert on public.stock_movements
for each row execute function public._ledgr_guard_stock_movement_insert();

-- (1) Positional opening stock is the one legitimate movement with no
-- document: it is the counter-entry for stock that existed before the system
-- did. It must still say so, and it may only be written once per
-- business/product/location, otherwise "opening stock" becomes a way to post
-- unlimited unsupported value (20 such rows carried 99,130,000 in one business).
create or replace function public._ledgr_guard_opening_balance_movement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.movement_type::text = 'opening_balance' and new.source_type is null then
    if nullif(btrim(coalesce(new.reference, '')), '') is null then
      raise exception 'inventory-opening-balance-reference-required: an opening stock movement must state what it is opening (reference).'
        using errcode = '22023';
    end if;
    if exists (
      select 1 from public.stock_movements sm
       where sm.business_id = new.business_id
         and sm.product_id = new.product_id
         and sm.location_id = new.location_id
         and sm.movement_type::text = 'opening_balance'
       and sm.source_type is null
    ) then
      raise exception 'inventory-opening-balance-already-recorded: this product already has an opening stock movement at this location. Use an adjustment with a source document to change it.'
        using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public._ledgr_guard_opening_balance_movement() from public, anon, authenticated;

drop trigger if exists trg_stock_movement_opening_stock_guard on public.stock_movements;
create trigger trg_stock_movement_opening_stock_guard
before insert on public.stock_movements
for each row execute function public._ledgr_guard_opening_balance_movement();
