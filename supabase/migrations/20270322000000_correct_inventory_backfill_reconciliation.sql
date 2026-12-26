-- 20270322000000_correct_inventory_backfill_reconciliation.sql
--
-- Forward-only correction for inventory backfill.
--
-- Key invariants:
--   * Never manufacture opening stock to cover unsupported invoice sales.
--   * Never write inventory_balances directly; stock_movements' canonical
--     delta trigger remains the sole balance writer.
--   * Do not bypass closed accounting periods.
--   * Do not invent a cost from products.purchase_price or a zero fallback.
--   * Preserve the five-column RPC result contract and service-role-only grant.
--
-- IMPORTANT: Historical cost evidence is deliberately restricted to positive,
-- expense-sourced purchase movements at the same inventory location, dated on
-- or before the invoice date. Other inbound movement types are not accepted as
-- cost evidence unless their provenance is separately verified. Current on-hand
-- quantity alone does not prove historical physical existence.

create or replace function public.backfill_and_recalculate_inventory(
  p_business_id uuid default null
)
returns table (
  out_business_id uuid,
  sales_backfilled int,
  purchases_backfilled int,
  adjustments_inserted int,
  balances_updated int
)
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_business_id uuid;
  v_default_loc_id uuid;
  v_location_id uuid;
  v_on_hand numeric;
  v_unit_cost numeric;
  v_sales int;
  v_purchases int;
  v_touched_keys text[];
  v_line record;
  v_inserted_id uuid;
  v_source_id_type text;
begin
  -- Defence in depth. EXECUTE is granted only to service_role below.
  if auth.role() is distinct from 'service_role' then
    if p_business_id is null then
      raise exception 'A business ID is required.' using errcode = '22004';
    end if;
    if not public.can_write_business_data(p_business_id) then
      raise exception 'Not authorized to backfill this business.' using errcode = '42501';
    end if;
  end if;

  -- stock_movements.source_id is TEXT in the repository migration shape and
  -- UUID in production. Keep both write paths explicit: a cast to text is not
  -- assignment-compatible with the production UUID column.
  select format_type(a.atttypid, a.atttypmod)
    into v_source_id_type
    from pg_attribute a
   where a.attrelid = 'public.stock_movements'::regclass
     and a.attname = 'source_id'
     and a.attnum > 0
     and not a.attisdropped;

  for v_business_id in
    select b.id
      from public.businesses b
     where (p_business_id is null or b.id = p_business_id)
       and b.is_active = true
       and b.deleted_at is null
     order by b.id
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_business_id::text, 0));

    v_sales := 0;
    v_purchases := 0;
    v_touched_keys := array[]::text[];

    -- Preserve the established location helper. Ensure an active default
    -- exists only when the business has no active location at all.
    select l.id
      into v_default_loc_id
      from public.inventory_locations l
     where l.business_id = v_business_id
       and l.is_active
       and l.is_default
     order by l.created_at, l.id
     limit 1;

    if v_default_loc_id is null then
      select l.id
        into v_default_loc_id
        from public.inventory_locations l
       where l.business_id = v_business_id
         and l.is_active
       order by l.created_at, l.id
       limit 1;
    end if;

    if v_default_loc_id is null then
      insert into public.inventory_locations
        (business_id, branch_id, code, name, is_default, is_active)
      values
        (v_business_id, null, 'MAIN', 'Main Warehouse', true, true)
      returning id into v_default_loc_id;
    end if;

    ------------------------------------------------------------------------
    -- 1. Backfill eligible expense purchases.
    --    Closed-period rows are deliberately skipped; the period-lock
    --    trigger remains enabled and is never bypassed.
    ------------------------------------------------------------------------
    for v_line in
      select
        e.id as expense_id,
        e.expense_date,
        e.branch_id,
        el.product_id,
        sum(el.quantity)::numeric as quantity,
        case
          when sum(el.quantity) > 0
          then sum(el.quantity * el.unit_price) / sum(el.quantity)
          else null
        end as unit_cost
      from public.expenses e
      join public.expense_lines el
        on el.expense_id = e.id
       and el.business_id = e.business_id
      join public.products p
        on p.id = el.product_id
       and p.business_id = e.business_id
      where e.business_id = v_business_id
        and e.deleted_at is null
        and coalesce(e.status::text, '') not in ('draft', 'void', 'rejected', 'cancelled')
        and p.deleted_at is null
        and p.track_inventory
        and el.product_id is not null
        and el.quantity > 0
        and el.unit_price >= 0
      group by e.id, e.expense_date, e.branch_id, el.product_id
      order by e.expense_date, e.id, el.product_id
    loop
      if not public._ledgr_period_is_open(v_business_id, v_line.expense_date) then
        continue;
      end if;

      -- Resolve the oldest active location assigned to this branch.
      -- If none exists, use the active business default/first-active location.
      -- Keep this deterministic and aligned with the reconciliation view.
      select l.id
        into v_location_id
        from public.inventory_locations l
       where l.business_id = v_business_id
         and l.branch_id = v_line.branch_id
         and l.is_active
       order by l.created_at, l.id
       limit 1;

      v_location_id := coalesce(v_location_id, v_default_loc_id);

      if not exists (
        select 1 from public.inventory_locations l
         where l.id = v_location_id
           and l.business_id = v_business_id
           and l.is_active
      ) then
        v_location_id := v_default_loc_id;
      end if;

      if exists (
        select 1 from public.stock_movements sm
         where sm.business_id = v_business_id
           and sm.source_type = 'expense'
           and sm.source_id::text = v_line.expense_id::text
           and sm.product_id = v_line.product_id
      ) then
        continue;
      end if;

      if v_location_id is null
         or v_line.quantity is null
         or v_line.quantity <= 0
         or v_line.unit_cost is null
         or v_line.unit_cost < 0 then
        continue;
      end if;

      begin
        if coalesce(v_source_id_type, 'text') = 'uuid' then
          insert into public.stock_movements (
            business_id, location_id, product_id, movement_date,
            movement_type, quantity, unit_cost, total_cost,
            source_type, source_id, reference, notes
          )
          values (
            v_business_id, v_location_id, v_line.product_id, v_line.expense_date,
            'purchase', v_line.quantity, v_line.unit_cost,
            v_line.quantity * v_line.unit_cost,
            'expense', v_line.expense_id,
            'EXPENSE-BACKFILL',
            'Backfilled from an eligible recorded expense line; canonical stock trigger applies the balance delta.'
          )
          returning id into v_inserted_id;
        else
          insert into public.stock_movements (
            business_id, location_id, product_id, movement_date,
            movement_type, quantity, unit_cost, total_cost,
            source_type, source_id, reference, notes
          )
          values (
            v_business_id, v_location_id, v_line.product_id, v_line.expense_date,
            'purchase', v_line.quantity, v_line.unit_cost,
            v_line.quantity * v_line.unit_cost,
            'expense', v_line.expense_id::text,
            'EXPENSE-BACKFILL',
            'Backfilled from an eligible recorded expense line; canonical stock trigger applies the balance delta.'
          )
          returning id into v_inserted_id;
        end if;

        -- The stock-movement integrity trigger returns NULL (not an error)
        -- when another writer has already inserted this source movement.
        if found then
          v_purchases := v_purchases + 1;
          v_touched_keys := array_append(
            v_touched_keys,
            v_line.product_id::text || ':' || v_location_id::text
          );
        end if;
      exception
        when sqlstate '22023' then
          if SQLERRM not like 'period-closed:%' then
            raise;
          end if;
      end;
    end loop;

    ------------------------------------------------------------------------
    -- 2. Backfill supported invoice sales only.
    --    Aggregate repeated invoice lines by invoice/product/location.
    --    Require: open period, existing balance row with sufficient current
    --    on-hand, and positive inbound cost evidence at that location dated
    --    no later than the invoice.
    ------------------------------------------------------------------------
    for v_line in
      select
        i.id as invoice_id,
        i.issue_date,
        i.branch_id,
        i.invoice_number,
        il.product_id,
        sum(il.quantity)::numeric as quantity
      from public.invoices i
      join public.invoice_lines il
        on il.invoice_id = i.id
       and il.business_id = i.business_id
      join public.products p
        on p.id = il.product_id
       and p.business_id = i.business_id
      where i.business_id = v_business_id
        and i.deleted_at is null
        and i.status::text not in ('draft', 'void', 'credit_note')
        and i.invoice_type::text <> 'credit_note'
        and p.deleted_at is null
        and p.track_inventory
        and il.product_id is not null
        and il.quantity > 0
      group by i.id, i.issue_date, i.branch_id, i.invoice_number, il.product_id
      order by i.issue_date, i.id, il.product_id
    loop
      if not public._ledgr_period_is_open(v_business_id, v_line.issue_date) then
        continue;
      end if;

      -- Resolve the oldest active location assigned to this branch.
      -- If none exists, use the active business default/first-active location.
      -- Keep this deterministic and aligned with the reconciliation view.
      select l.id
        into v_location_id
        from public.inventory_locations l
       where l.business_id = v_business_id
         and l.branch_id = v_line.branch_id
         and l.is_active
       order by l.created_at, l.id
       limit 1;

      v_location_id := coalesce(v_location_id, v_default_loc_id);

      if not exists (
        select 1 from public.inventory_locations l
         where l.id = v_location_id
           and l.business_id = v_business_id
           and l.is_active
      ) then
        v_location_id := v_default_loc_id;
      end if;

      if exists (
        select 1 from public.stock_movements sm
         where sm.business_id = v_business_id
           and sm.source_type = 'invoice'
           and sm.source_id::text = v_line.invoice_id::text
           and sm.product_id = v_line.product_id
      ) then
        continue;
      end if;

      if v_location_id is null or v_line.quantity is null or v_line.quantity <= 0 then
        continue;
      end if;

      -- Lock and inspect the authoritative balance row. No row means there
      -- is no recorded stock available to support this automatic repair.
      select ib.quantity_on_hand
        into v_on_hand
        from public.inventory_balances ib
       where ib.business_id = v_business_id
         and ib.product_id = v_line.product_id
         and ib.location_id = v_location_id
       for update;

      if not found or coalesce(v_on_hand, 0) < v_line.quantity then
        continue;
      end if;

      -- Historical cost evidence must be positive inbound stock at the same
      -- location and no later than the invoice date. No purchase-price or
      -- zero-cost fallback is permitted.
      select
        sum(sm.quantity * sm.unit_cost) / nullif(sum(sm.quantity), 0)
        into v_unit_cost
        from public.stock_movements sm
       where sm.business_id = v_business_id
         and sm.product_id = v_line.product_id
         and sm.location_id = v_location_id
         and sm.movement_type = 'purchase'
         and sm.source_type = 'expense'
         and sm.quantity > 0
         and sm.unit_cost > 0
         and sm.movement_date <= v_line.issue_date
         and exists (
           select 1
             from public.expenses e
            where e.id::text = sm.source_id::text
              and e.business_id = sm.business_id
              and e.deleted_at is null
              and coalesce(e.status::text, '')
                  not in ('draft', 'void', 'rejected', 'cancelled')
         );

      if v_unit_cost is null or v_unit_cost <= 0 then
        continue;
      end if;

      begin
        if coalesce(v_source_id_type, 'text') = 'uuid' then
          insert into public.stock_movements (
            business_id, location_id, product_id, movement_date,
            movement_type, quantity, unit_cost, total_cost,
            source_type, source_id, reference, notes
          )
          values (
            v_business_id, v_location_id, v_line.product_id, v_line.issue_date,
            'sale', -v_line.quantity, v_unit_cost,
            v_line.quantity * v_unit_cost,
            'invoice', v_line.invoice_id,
            v_line.invoice_number,
            'Backfilled only against recorded on-hand stock and positive inbound cost evidence at this location. This does not independently prove historical physical availability.'
          )
          returning id into v_inserted_id;
        else
          insert into public.stock_movements (
            business_id, location_id, product_id, movement_date,
            movement_type, quantity, unit_cost, total_cost,
            source_type, source_id, reference, notes
          )
          values (
            v_business_id, v_location_id, v_line.product_id, v_line.issue_date,
            'sale', -v_line.quantity, v_unit_cost,
            v_line.quantity * v_unit_cost,
            'invoice', v_line.invoice_id::text,
            v_line.invoice_number,
            'Backfilled only against recorded on-hand stock and positive inbound cost evidence at this location. This does not independently prove historical physical availability.'
          )
          returning id into v_inserted_id;
        end if;

        if found then
          v_sales := v_sales + 1;
          v_touched_keys := array_append(
            v_touched_keys,
            v_line.product_id::text || ':' || v_location_id::text
          );
        end if;
      exception
        when sqlstate '22023' then
          if SQLERRM not like 'period-closed:%' then
            raise;
          end if;
      end;
    end loop;

    out_business_id := v_business_id;
    sales_backfilled := v_sales;
    purchases_backfilled := v_purchases;
    adjustments_inserted := 0;
    select count(distinct k)
      into balances_updated
      from unnest(v_touched_keys) as t(k);
    return next;
  end loop;

  return;
end;
$function$;

revoke all on function public.backfill_and_recalculate_inventory(uuid)
  from public, anon, authenticated;
grant execute on function public.backfill_and_recalculate_inventory(uuid)
  to service_role;

comment on function public.backfill_and_recalculate_inventory(uuid) is
  'Service-role-only, idempotent inventory backfill. Never fabricates opening stock; only inserts sales supported by recorded on-hand and positive same-location inbound cost evidence in an open period. Unsupported sales remain visible in v_inventory_backfill_reconciliation.';

------------------------------------------------------------------------
-- Read-only reconciliation of invoice product quantities that still have
-- no matching invoice stock movement. Security-invoker plus explicit
-- membership/branch/location checks keeps the view tenant scoped.
------------------------------------------------------------------------

create or replace view public.v_inventory_backfill_reconciliation
with (security_invoker = true)
as
with missing_sales as (
  select
    i.business_id,
    i.id as invoice_id,
    i.invoice_number,
    i.issue_date,
    i.branch_id,
    il.product_id,
    p.name as product_name,
    case
      -- Prefer the active location assigned to this invoice's branch.
      -- Resolve it here rather than invoking the internal helper from a
      -- security-invoker view, which would require exposing helper EXECUTE.
      when exists (
        select 1
          from public.inventory_locations lb
         where lb.business_id = i.business_id
           and lb.branch_id = i.branch_id
           and lb.is_active
      )
      then (
        select lb.id
          from public.inventory_locations lb
         where lb.business_id = i.business_id
           and lb.branch_id = i.branch_id
           and lb.is_active
         order by lb.created_at, lb.id
         limit 1
      )
      else coalesce(
        (
          select ld.id
            from public.inventory_locations ld
           where ld.business_id = i.business_id
             and ld.is_active
             and ld.is_default
           order by ld.created_at, ld.id
           limit 1
        ),
        (
          select lf.id
            from public.inventory_locations lf
           where lf.business_id = i.business_id
             and lf.is_active
           order by lf.created_at, lf.id
           limit 1
        )
      )
    end as location_id,
    sum(il.quantity)::numeric as invoice_quantity
  from public.invoices i
  join public.invoice_lines il
    on il.invoice_id = i.id
   and il.business_id = i.business_id
  join public.products p
    on p.id = il.product_id
   and p.business_id = i.business_id
  where i.deleted_at is null
    and i.status::text not in ('draft', 'void', 'credit_note')
    and i.invoice_type::text <> 'credit_note'
    and p.deleted_at is null
    and p.track_inventory
    and il.product_id is not null
    and il.quantity > 0
    and not exists (
      select 1
        from public.stock_movements sm
       where sm.business_id = i.business_id
         and sm.source_type = 'invoice'
         and sm.source_id::text = i.id::text
         and sm.product_id = il.product_id
    )
  group by
    i.business_id, i.id, i.invoice_number, i.issue_date, i.branch_id,
    il.product_id, p.name
),
evidence as (
  select
    ms.*,
    ib.quantity_on_hand,
    case
      when ms.location_id is null then null
      else (
        select sum(sm.quantity * sm.unit_cost) / nullif(sum(sm.quantity), 0)
          from public.stock_movements sm
         where sm.business_id = ms.business_id
           and sm.product_id = ms.product_id
           and sm.location_id = ms.location_id
           and sm.movement_type = 'purchase'
           and sm.source_type = 'expense'
           and sm.quantity > 0
           and sm.unit_cost > 0
           and sm.movement_date <= ms.issue_date
           and exists (
             select 1
               from public.expenses e
              where e.id::text = sm.source_id::text
                and e.business_id = sm.business_id
                and e.deleted_at is null
                and coalesce(e.status::text, '')
                    not in ('draft', 'void', 'rejected', 'cancelled')
           )
      )
    end as historical_inbound_average_cost,
    exists (
      select 1
        from public.accounting_periods ap
       where ap.business_id = ms.business_id
         and ap.is_closed
         and ms.issue_date between ap.period_start and ap.period_end
    ) as period_locked
  from missing_sales ms
  left join public.inventory_balances ib
    on ib.business_id = ms.business_id
   and ib.product_id = ms.product_id
   and ib.location_id = ms.location_id
)
select
  e.business_id,
  e.invoice_id,
  e.invoice_number,
  e.issue_date,
  e.branch_id,
  e.product_id,
  e.product_name,
  e.location_id,
  e.invoice_quantity,
  e.quantity_on_hand,
  greatest(e.invoice_quantity - coalesce(e.quantity_on_hand, 0), 0) as quantity_shortfall,
  e.historical_inbound_average_cost,
  case
    when e.period_locked then 'period_locked'
    when e.location_id is null then 'missing_location'
    when coalesce(e.quantity_on_hand, 0) < e.invoice_quantity then 'insufficient_recorded_stock'
    when e.historical_inbound_average_cost is null
      or e.historical_inbound_average_cost <= 0 then 'missing_historical_cost'
    else 'eligible_for_backfill'
  end as reconciliation_status
from evidence e
where auth.role() = 'service_role'
   or (
     public.is_business_member(e.business_id)
     and public.can_access_branch(e.business_id, e.branch_id)
     and (
       e.location_id is null
       or public.can_access_location(e.business_id, e.location_id)
     )
   );

revoke all on public.v_inventory_backfill_reconciliation from public, anon;
grant select on public.v_inventory_backfill_reconciliation to authenticated, service_role;

comment on view public.v_inventory_backfill_reconciliation is
  'Read-only tenant/branch/location-scoped report of eligible invoice product quantities without matching invoice stock movements. Status distinguishes period lock, missing location, insufficient recorded stock, missing historical inbound cost, and rows otherwise eligible for controlled backfill.';
