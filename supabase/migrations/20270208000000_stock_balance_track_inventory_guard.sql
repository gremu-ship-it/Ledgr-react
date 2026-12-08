-- 20270208000000_stock_balance_track_inventory_guard.sql
--
-- Adopt production's body of the stock-balance trigger function into the
-- repository. Production diverged from every commit by an out-of-band edit:
-- its version skips balance propagation for products whose track_inventory is
-- false. On production this migration is a no-op -- it writes a body that is
-- already installed. On any database built from the migrations it removes a
-- real defect: a service line (track_inventory = false) that records a stock
-- movement would otherwise create a phantom inventory_balances row.
--
-- DIRECTION OF THE FIX
--
--   Production is the safer of the two, so the repository adopts production's
--   body rather than the other way round. Contrast can_write_business_data,
--   where production is narrower and the repository moves down to it: the
--   criterion is which state is correct, not which side is production.
--
-- WHAT CHANGED
--
--   The only behavioural difference is the guard at the top:
--
--     select coalesce(track_inventory, true)
--       into v_track_inventory
--       from public.products
--      where id = coalesce(NEW.product_id, OLD.product_id);
--
--     if v_track_inventory = false then
--         if tg_op = 'DELETE' then return old; end if;
--         return new;
--     end if;
--
--   Everything below it is identical to 20260928000001's logic -- the INSERT
--   path, the net-delta handling for UPDATE/DELETE, the weighted average, the
--   generated-column probe. The body here is production's verbatim, including
--   its CRLF line endings, because the post-check below compares md5(prosrc)
--   and prosrc preserves the stored line endings.
--
-- NO-OP ON PRODUCTION
--
--   md5(prosrc) measured read-only on production 2026-12-08:
--     2ec6d80f64ebe9d9caaed271ca72a5d0, length 3831.
--   create or replace writes the same body production already runs, so the
--   only effect there is a new function version with identical prosrc.
--
-- POST-CHECK
--
--   Asserts the installed body hashes to production's value. A later edit to
--   this file that does not reproduce the same bytes fails the migration
--   instead of silently shipping a different trigger.

create or replace function public._ledgr_apply_stock_movement_balance()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
    v_balance record;
    v_new_on_hand numeric;
    v_new_avg numeric;
    v_quantity_available_is_generated boolean := false;
    v_track_inventory boolean;
begin
    -- Guard: skip balance updates for products that don't track inventory
    -- (services, non-inventory items). Movements are still recorded for audit.
    select coalesce(track_inventory, true)
      into v_track_inventory
      from public.products
     where id = coalesce(NEW.product_id, OLD.product_id);

    if v_track_inventory = false then
        if tg_op = 'DELETE' then return old; end if;
        return new;
    end if;

    if tg_op <> 'INSERT' then
        if tg_op = 'DELETE' then
            perform public._ledgr_apply_stock_movement_delta(
                old.business_id, old.product_id, old.location_id, -old.quantity, null, null
            );
            return old;
        end if;
        if new.business_id = old.business_id
           and new.product_id = old.product_id
           and new.location_id = old.location_id then
            if new.quantity <> old.quantity then
                perform public._ledgr_apply_stock_movement_delta(
                    new.business_id, new.product_id, new.location_id,
                    new.quantity - old.quantity, new.unit_cost, coalesce(new.created_at, now())
                );
            end if;
        else
            perform public._ledgr_apply_stock_movement_delta(
                old.business_id, old.product_id, old.location_id, -old.quantity, null, null
            );
            perform public._ledgr_apply_stock_movement_delta(
                new.business_id, new.product_id, new.location_id,
                new.quantity, new.unit_cost, coalesce(new.created_at, now())
            );
        end if;
        return new;
    end if;

    insert into public.inventory_balances
        (business_id, product_id, location_id, quantity_on_hand, quantity_reserved, average_cost, last_movement_at)
    values
        (NEW.business_id, NEW.product_id, NEW.location_id, 0, 0, 0, now())
    on conflict (business_id, product_id, location_id) do nothing;

    select *
      into v_balance
      from public.inventory_balances
     where business_id = NEW.business_id
       and product_id = NEW.product_id
       and location_id = NEW.location_id
     for update;

    if not found then
        raise exception 'Stock balance row unavailable for business %, product %, location %',
            NEW.business_id, NEW.product_id, NEW.location_id
          using errcode = 'check_violation';
    end if;

    v_new_on_hand := coalesce(v_balance.quantity_on_hand, 0) + coalesce(NEW.quantity, 0);

    if coalesce(NEW.quantity, 0) > 0
       and coalesce(NEW.unit_cost, 0) > 0
       and v_new_on_hand > 0 then
        v_new_avg := (coalesce(v_balance.quantity_on_hand, 0) * coalesce(v_balance.average_cost, 0)
                      + coalesce(NEW.quantity, 0) * coalesce(NEW.unit_cost, 0))
                     / v_new_on_hand;
    else
        v_new_avg := coalesce(v_balance.average_cost, 0);
    end if;

    update public.inventory_balances
       set quantity_on_hand = v_new_on_hand,
           average_cost = v_new_avg,
           last_movement_at = now()
     where id = v_balance.id;

    select exists (
      select 1 from pg_attribute
       where attrelid = 'public.inventory_balances'::regclass
         and attname = 'quantity_available'
         and attgenerated = 's'
    ) into v_quantity_available_is_generated;

    if not v_quantity_available_is_generated then
      update public.inventory_balances
         set quantity_available = v_new_on_hand - coalesce(v_balance.quantity_reserved, 0)
       where id = v_balance.id;
    end if;

    return NEW;
end;
$function$;

-- Post-check (a): the installed body must hash to production's value.
-- Post-check (b): the track_inventory guard must be present in the installed
-- body, so a file that hashes correctly but lost the guard cannot pass.
do $$
declare
  v_md5 text;
  v_len integer;
  v_src text;
begin
  select md5(p.prosrc), length(p.prosrc), p.prosrc
    into v_md5, v_len, v_src
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = '_ledgr_apply_stock_movement_balance';

  if v_md5 is null then
    raise exception '20270208000000 post-check FAILED: _ledgr_apply_stock_movement_balance absent after replacement'
      using errcode = 'undefined_function';
  end if;

  if v_md5 <> '2ec6d80f64ebe9d9caaed271ca72a5d0' then
    raise exception '20270208000000 post-check FAILED: body md5 % (length %), expected 2ec6d80f64ebe9d9caaed271ca72a5d0 (3831)',
      v_md5, v_len
      using errcode = 'raise_exception';
  end if;

  if position('v_track_inventory' in v_src) = 0 then
    raise exception '20270208000000 post-check FAILED: track_inventory guard missing from the installed body'
      using errcode = 'raise_exception';
  end if;
end
$$;
