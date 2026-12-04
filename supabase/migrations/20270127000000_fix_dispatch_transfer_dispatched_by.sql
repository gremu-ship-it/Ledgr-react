-- Dispatching an approved stock transfer must not write to a column that has
-- never existed.
--
-- THE PROBLEM (found 2026-12-04, live: TRF-0006-CS6S, Lilongwe -> Blantyre)
-- 20270107000000_stock_transfer_uses_source_average_cost.sql redefined
-- `dispatch_stock_transfer_atomically` and its closing UPDATE also set
--
--     dispatched_by = v_actor
--
-- `public.stock_transfers` has no `dispatched_by` column — it records actors
-- as `requested_by` / `approved_by` / `received_by` (and the dispatching user
-- is already recorded on the stock movements the RPC writes, via
-- `created_by`). Every earlier version of this function (20261130000000,
-- 20261224000003, 20261224000004) closed with status / dispatched_at /
-- updated_at only. The rewrite also dropped `updated_at = now()`.
--
-- Result: every dispatch of an approved transfer died at that UPDATE with
--
--     column "dispatched_by" of relation "stock_transfers" does not exist  (42703)
--
-- and the transfer could never leave 'approved'. The RPC is a single
-- transaction, so the failed dispatch rolled back cleanly — no stock moved
-- and no partial rows were left behind — but the document was stuck.
--
-- THE FIX
-- Recreate the function with the costing behaviour from 20270107000000 kept
-- byte-for-byte (both legs valued at the SOURCE location's weighted-average
-- cost, falling back to the line's recorded unit cost) and the closing UPDATE
-- restored to the schema that exists: status / dispatched_at / updated_at.
-- Nothing else changes.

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
         updated_at = now()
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
