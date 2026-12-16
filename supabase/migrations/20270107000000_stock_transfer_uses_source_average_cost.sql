-- Stock transfers must move value out at the cost the stock carries, not at the
-- cost the transfer document happens to record.
--
-- THE PROBLEM (found 2026-12-01, production incident)
-- `dispatch_stock_transfer_atomically` writes both legs of a transfer at the
-- same `unit_cost`:
--
--     transfer_out  -qty @ line unit_cost     (removes value from the source)
--     transfer_in   +qty @ line unit_cost     (adds value to the destination)
--
-- It looks balanced, and for a transfer raised from the receiving shop's own
-- average it would be. But the line cost is taken from the transfer request,
-- while the subledger trigger credits the SOURCE at the source location's
-- average_cost and prices the DESTINATION from the `unit_cost` we hand it.
-- When those two differ, the source and destination are credited and debited
-- by different amounts and nothing records the difference:
--
--   TRF-XXXX  15 x Sample Item, unit_cost 50,000 -> 750,000
--             source Branch A avg 50,000, destination Branch B avg 50,732.60
--   TRF-XXXY  25 x Sample Item, unit_cost 50,000 -> 1,250,000
--             source Main Warehouse avg 50,000, destination 50,732.60
--
-- Transfers never posted a journal at all (stock_transfer has no GL lines in
-- this business), so the value disappeared from one location's subledger and
-- appeared in another's with no ledger entry either way.
--
-- THE FIX
-- The outbound leg is valued at the source location's current average cost —
-- the same rule as a write-off, and for the same reason: that is the value the
-- subledger actually gives up. The inbound leg is valued at whatever the
-- outbound leg was worth, so the pair is exactly self-cancelling and the
-- destination is credited with precisely what the source was relieved of.
--
-- The line's recorded unit_cost is still used when the source has no average
-- cost yet (never received there), so behaviour is unchanged in that case.
--
-- No GL posting is introduced here. A transfer between two locations of the
-- same business is not a ledger event — both locations report into the same
-- 1141 — so the only requirement is that the subledger hands off exactly the
-- value it takes away, which this migration guarantees.

create or replace function public.dispatch_stock_transfer_atomically(
  p_transfer_id uuid,
  p_dispatched_by text,
  p_lines jsonb
)
returns public.stock_transfers
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_transfer public.stock_transfers%rowtype;
  v_line jsonb;
  v_transfer_line public.stock_transfer_lines%rowtype;
  v_line_id uuid;
  v_quantity numeric;
  v_actor text;
  v_line_count integer;
  v_distinct_line_count integer;
  v_positive_count integer := 0;
  v_existing_count integer;
  v_product_group record;
  v_source_avg numeric;
  v_leg_cost numeric;
  v_uuid_columns boolean;
  v_source_id_is_uuid boolean;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'inventory-transfer-auth-required' using errcode = '42501';
  end if;

  select * into v_transfer
    from public.stock_transfers
   where id = p_transfer_id
   for update;
  if not found then
    raise exception 'inventory-transfer-not-found' using errcode = '42501';
  end if;
  if coalesce(auth.role(), '') <> 'service_role' and not (
    public.can_write_business_data(v_transfer.business_id)
    and public.can_access_location(v_transfer.business_id, v_transfer.from_location_id)
    and public.can_access_location(v_transfer.business_id, v_transfer.to_location_id)
  ) then
    raise exception 'inventory-transfer-not-found' using errcode = '42501';
  end if;
  if v_transfer.status::text in ('dispatched', 'received') then
    return v_transfer;
  end if;
  if v_transfer.status::text <> 'approved' then
    raise exception 'stock-transfer-not-approved' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'stock-transfer-lines-required' using errcode = '22023';
  end if;

  select count(*), count(distinct nullif(line->>'line_id', '')::uuid)
    into v_line_count, v_distinct_line_count
    from jsonb_array_elements(p_lines) line;
  if v_line_count <> v_distinct_line_count then
    raise exception 'stock-transfer-duplicate-line' using errcode = '22023';
  end if;
  if v_line_count <> (
    select count(*) from public.stock_transfer_lines where transfer_id = p_transfer_id
  ) then
    raise exception 'stock-transfer-lines-mismatch' using errcode = '22023';
  end if;

  v_actor := nullif(btrim(coalesce(p_dispatched_by, '')), '');

  -- stock_movements.source_id / created_by are uuid on current installs; this
  -- keeps the function working on an install where they are still text.
  select format_type(a.atttypid, a.atttypmod) = 'uuid'
    into v_source_id_is_uuid
    from pg_attribute a
   where a.attrelid = 'public.stock_movements'::regclass
     and a.attname = 'source_id'
     and a.attnum > 0 and not a.attisdropped;
  v_uuid_columns := coalesce(v_source_id_is_uuid, true);

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_line_id := nullif(v_line->>'line_id', '')::uuid;
    v_quantity := coalesce((v_line->>'quantity_dispatched')::numeric, 0);
    if v_quantity < 0 then
      raise exception 'stock-transfer-invalid-quantity' using errcode = '22023';
    end if;

    select * into v_transfer_line
      from public.stock_transfer_lines
     where id = v_line_id and transfer_id = p_transfer_id
     for update;
    if not found then
      raise exception 'stock-transfer-line-not-found' using errcode = '42501';
    end if;

    update public.stock_transfer_lines
       set quantity_dispatched = v_quantity
     where id = v_line_id;
    if v_quantity > 0 then
      v_positive_count := v_positive_count + 1;
    end if;
  end loop;

  if v_positive_count = 0 then
    raise exception 'stock-transfer-invalid-quantity' using errcode = '22023';
  end if;

  -- Collapse repeated product rows within the transfer into one movement per
  -- product and location. Weighted unit cost preserves the value of all lines.
  for v_product_group in
    select product_id,
           sum(quantity_dispatched) as quantity,
           sum(quantity_dispatched * unit_cost) / nullif(sum(quantity_dispatched), 0) as unit_cost
      from public.stock_transfer_lines
     where transfer_id = p_transfer_id and coalesce(quantity_dispatched, 0) > 0
     group by product_id
  loop
    -- THE FIX: relieve the source at the cost the source actually carries.
    select b.average_cost into v_source_avg
      from public.inventory_balances b
     where b.business_id = v_transfer.business_id
       and b.product_id = v_product_group.product_id
       and b.location_id = v_transfer.from_location_id;

    v_leg_cost := case
      when v_source_avg is not null and v_source_avg > 0 then v_source_avg
      else v_product_group.unit_cost
    end;

    if v_uuid_columns then
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.from_location_id,
        'transfer_out', current_date, -v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id, v_transfer.transfer_number, nullif(v_actor, '')::uuid,
        p_transfer_id
      );
      -- The destination is credited with exactly what the source gave up.
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.to_location_id,
        'transfer_in', current_date, v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id, v_transfer.transfer_number, nullif(v_actor, '')::uuid,
        p_transfer_id
      );
    else
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.from_location_id,
        'transfer_out', current_date, -v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id::text, v_transfer.transfer_number, v_actor,
        p_transfer_id
      );
      insert into public.stock_movements (
        business_id, product_id, location_id, movement_type, movement_date,
        quantity, unit_cost, source_type, source_id, reference, created_by,
        transfer_id
      ) values (
        v_transfer.business_id, v_product_group.product_id, v_transfer.to_location_id,
        'transfer_in', current_date, v_product_group.quantity, v_leg_cost,
        'stock_transfer', p_transfer_id::text, v_transfer.transfer_number, v_actor,
        p_transfer_id
      );
    end if;
  end loop;

  update public.stock_transfers
     set status = 'dispatched',
         dispatched_at = now(),
         dispatched_by = v_actor
   where id = p_transfer_id
  returning * into v_transfer;

  return v_transfer;
end;
$$;

comment on function public.dispatch_stock_transfer_atomically(uuid, text, jsonb) is
  'Dispatches an approved stock transfer. Both legs are valued at the SOURCE location''s '
  'current weighted-average cost, so the destination is credited with exactly the value the '
  'source was relieved of. The transfer line''s recorded unit cost is only the fallback when '
  'the source has no average cost yet.';

revoke all on function public.dispatch_stock_transfer_atomically(uuid, text, jsonb) from public, anon;
grant execute on function public.dispatch_stock_transfer_atomically(uuid, text, jsonb)
  to authenticated, service_role;
