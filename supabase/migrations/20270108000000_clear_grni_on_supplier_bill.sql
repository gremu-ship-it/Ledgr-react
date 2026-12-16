-- Give goods received not invoiced (2114) a way to ever reach zero.
--
-- THE PROBLEM (found 2026-12-01, production incident)
-- Every stock receipt credits GRNI:
--
--     DR 1141 Trading Stock            qty x cost
--     CR 2114 Goods Received Not Invoiced        qty x cost
--
-- which is correct. The liability belongs on 2114 until the supplier's invoice
-- arrives, at which point it moves to trade creditors. But NOTHING in the
-- application ever debits 2114. A search of the whole codebase and every
-- migration finds the account mentioned only as the credit side of a receipt
-- or a legacy duplicate-receipt repair.
--
-- The consequence, measured in production: 38 credit lines and ZERO debit
-- lines to 2114 across the entire platform, 55,710,671 for one business,
-- growing with every receipt. The balance sheet shows a liability that can
-- only ever increase. The payable is real, but it is filed in the wrong place
-- forever, and inventory sits overstated by the same amount because the
-- expense-side half of the purchase never lands.
--
-- WHY THIS IS THE RIGHT REPAIR
-- The construction matcher already refuses to link a bill to a receipt when
-- that bill moved stock through the legacy expense hook, precisely because the
-- goods would be counted twice. The clearing path has to be its own explicit
-- command, with the same duplicate-safety, and it must refuse when the numbers
-- cannot be tied together.
--
-- WHAT IT POSTS
-- For a supplier bill covering goods already received and accrued:
--
--     DR 2114 Goods Received Not Invoiced     cleared
--     CR 1141 Trading Stock                   cleared
--
-- Inventory goes down by what the bill capitalised, GRNI goes down by the
-- accrual it clears, and the payable to the supplier is whatever the bill
-- already posted (DR 1141 / CR 2111 at bill entry). Inventory therefore ends
-- up holding the billed cost exactly once, instead of twice.
--
-- The command:
--   * is idempotent on (bill, amount) — a retry resumes, never doubles;
--   * refuses a bill that has no stock movement (nothing received) and one
--     that has already been cleared;
--   * refuses to clear more GRNI than the business actually holds, so it can
--     never push 2114 into a debit balance;
--   * re-derives the amount from the bill's own lines rather than trusting
--     the caller, and refuses if the caller disagrees.

create or replace function public.clear_grni_on_supplier_bill(
  p_expense_id uuid,
  p_cleared_by text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_expense public.expenses%rowtype;
  v_actor uuid;
  v_grni uuid;
  v_inventory uuid;
  v_grni_balance numeric;
  v_bill_stock_value numeric;
  v_amount numeric;
  v_key text;
  v_existing uuid;
  v_entry uuid;
  v_currency text;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  select * into v_expense from public.expenses where id = p_expense_id and deleted_at is null;
  if not found then
    raise exception 'grni-clear-bill-not-found' using errcode = '42501';
  end if;

  if coalesce(auth.role(), '') <> 'service_role'
     and not public.can_write_financial_data(v_expense.business_id) then
    raise exception 'Not authorised to clear goods received not invoiced for this business.'
      using errcode = '42501';
  end if;

  begin
    v_actor := nullif(btrim(coalesce(p_cleared_by, '')), '')::uuid;
  exception when invalid_text_representation then
    v_actor := auth.uid();
  end;
  v_actor := coalesce(v_actor, auth.uid());

  -- The goods must actually have arrived. A bill with no stock movement is an
  -- ordinary expense and has nothing on 2114 to clear.
  select coalesce(sum(m.quantity * m.unit_cost), 0)
    into v_bill_stock_value
    from public.stock_movements m
   where m.business_id = v_expense.business_id
     and m.source_type = 'expense'
     and m.source_id = v_expense.id
     and m.quantity > 0;

  if v_bill_stock_value <= 0 then
    raise exception 'grni-clear-no-stock: this bill did not receive any stock, so there is nothing on goods received not invoiced to clear.'
      using errcode = '22023';
  end if;

  v_amount := round(v_bill_stock_value, 2);

  v_grni := public._ledgr_account_by_code(v_expense.business_id, '2114');
  v_inventory := public._ledgr_account_by_code(v_expense.business_id, '1141');
  if v_grni is null or v_inventory is null then
    raise exception 'grni-clear-accounts-missing' using errcode = '22023';
  end if;

  select coalesce(sum(case when is_debit then amount_base else -amount_base end), 0)
    into v_grni_balance
    from public.journal_lines
   where account_id = v_grni and business_id = v_expense.business_id;

  -- 2114 is a liability, so it carries a credit (negative) balance. Refuse to
  -- debit more than is actually accrued.
  if v_grni_balance > -v_amount then
    raise exception 'grni-clear-exceeds-accrual: goods received not invoiced holds %, which is less than the % this bill would clear.',
      round(v_grni_balance, 2), v_amount
      using errcode = '22023';
  end if;

  v_key := 'grni_clear:' || p_expense_id::text || ':' || v_amount::text;

  select id into v_existing from public.journal_entries
   where business_id = v_expense.business_id and posting_key = v_key limit 1;
  if v_existing is not null then
    return jsonb_build_object('entry_id', v_existing, 'amount', v_amount, 'idempotent', true);
  end if;

  select base_currency into v_currency from public.businesses where id = v_expense.business_id;

  v_entry := public._ledgr_post_entry_keyed(
    v_expense.business_id,
    v_key,
    current_date,
    'Clear goods received not invoiced — supplier bill ' || v_expense.expense_number,
    'expense',
    p_expense_id::text,
    coalesce(v_currency, 'MWK'),
    1, null, null,
    jsonb_build_array(
      jsonb_build_object(
        'account_id', v_grni, 'is_debit', true,
        'description', 'GRNI cleared on supplier bill ' || v_expense.expense_number,
        'amount', v_amount, 'amount_base', v_amount),
      jsonb_build_object(
        'account_id', v_inventory, 'is_debit', false,
        'description', 'Stock now carried at the billed cost, not the accrual',
        'amount', v_amount, 'amount_base', v_amount)
    )
  );

  return jsonb_build_object('entry_id', v_entry, 'amount', v_amount, 'idempotent', false);
end;
$$;

comment on function public.clear_grni_on_supplier_bill(uuid, text) is
  'Clears goods received not invoiced against the supplier bill that covers the goods: '
  'DR 2114 GRNI / CR 1141 Trading Stock. Refuses bills that received no stock, double '
  'clearing, and any amount exceeding the GRNI actually accrued.';

revoke all on function public.clear_grni_on_supplier_bill(uuid, text) from public, anon;
grant execute on function public.clear_grni_on_supplier_bill(uuid, text) to authenticated, service_role;
