-- A bank payment must debit a bank account, not Cash on Hand.
--
-- THE DEFECT
-- record_expense_payment and record_invoice_payment both settle like this:
--
--     v_cash := coalesce(v_pay.bank_account_id, <account 1110 Cash on Hand>);
--
-- The fallback is right for a cash payment and wrong for every other method.
-- The bill-entry form hard-codes payment_method = 'bank_transfer' with
-- bank_account_id = NULL, and the payment dialog only binds a bank account if
-- the user picks one. Both therefore post a bank transfer against 1110, and in
-- production a 2,500,000 bank transfer sits in Cash on Hand. The drawer then
-- overstates cash and the bank balance is understated by the same amount, at
-- every shift close, with nothing on screen to say why.
--
-- THE FIX
-- Resolve the settlement account from the payment method, in the same order
-- the POS till already uses (resolveTenderAccountId, posService.ts):
--
--     explicit bank_account_id            -> that account
--     airtel_money                        -> 1125, else first bank, else 1110
--     tnm_mpamba                          -> 1126, else first bank, else 1110
--     card / cheque / bank_transfer / …   -> first bank account, else 1110
--     cash                                -> 1110
--
-- A method-driven lookup only fires when the caller left bank_account_id
-- empty, so an explicit choice always wins and nothing that already posted a
-- bank account is affected. History is not re-posted: this changes where future
-- settlements land, nothing else.

create or replace function public._ledgr_resolve_settlement_account(
  p_business_id uuid,
  p_payment jsonb
)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_method text;
  v_account uuid;
begin
  v_account := nullif(p_payment->>'bank_account_id', '')::uuid;
  if v_account is not null then
    return v_account;
  end if;

  v_method := lower(coalesce(p_payment->>'payment_method', 'cash'));

  if v_method = 'cash' then
    return public._ledgr_account_by_code(p_business_id, '1110');
  end if;

  if v_method in ('airtel_money', 'tnm_mpamba') then
    v_account := public._ledgr_account_by_code(
      p_business_id, case when v_method = 'airtel_money' then '1125' else '1126' end);
    if v_account is not null then
      return v_account;
    end if;
  end if;

  -- Everything else that is not cash left the bank/float: card, cheque,
  -- bank_transfer, mobile_money, other. The first bank account is the same
  -- account the till uses for those tenders.
  select a.id into v_account
    from public.accounts a
   where a.business_id = p_business_id
     and a.is_bank_account
     and not a.is_group
     and a.deleted_at is null
   order by a.code
   limit 1;
  if v_account is not null then
    return v_account;
  end if;

  -- Nothing configured: fall back to cash exactly as before rather than
  -- failing a payment that has already been taken.
  return public._ledgr_account_by_code(p_business_id, '1110');
end;
$$;

comment on function public._ledgr_resolve_settlement_account(uuid, jsonb) is
  'Settlement account for a payment: explicit bank_account_id wins, then the method (cash -> 1110, airtel_money -> 1125, tnm_mpamba -> 1126, every other non-cash -> first bank account), then 1110. Mirrors resolveTenderAccountId in src/services/posService.ts.';

revoke all on function public._ledgr_resolve_settlement_account(uuid, jsonb) from public, anon, authenticated;

-- Point both settlement commands at the resolver. Each function is otherwise
-- reproduced verbatim from 20261011000002_ic_atomic_payment_commands.sql; the
-- only change is the single v_cash assignment.
do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.record_expense_payment(jsonb, uuid)'::regprocedure) into v_def;
  if v_def is null then
    raise exception 'record_expense_payment is missing; cannot repoint its settlement account';
  end if;
  v_def := replace(v_def,
    'coalesce(v_pay.bank_account_id, public._ledgr_account_by_code(v_exp.business_id, ''1110''))',
    'public._ledgr_resolve_settlement_account(v_exp.business_id, to_jsonb(v_pay))');
  if v_def not like '%_ledgr_resolve_settlement_account(v_exp.business_id%' then
    raise exception 'record_expense_payment no longer matches the expected settlement line; not silently skipping the bank-account fix';
  end if;
  execute v_def;

  select pg_get_functiondef('public.record_invoice_payment(jsonb, uuid)'::regprocedure) into v_def;
  if v_def is null then
    raise exception 'record_invoice_payment is missing; cannot repoint its settlement account';
  end if;
  v_def := replace(v_def,
    'coalesce(v_pay.bank_account_id, public._ledgr_account_by_code(v_inv.business_id, ''1110''))',
    'public._ledgr_resolve_settlement_account(v_inv.business_id, to_jsonb(v_pay))');
  if v_def not like '%_ledgr_resolve_settlement_account(v_inv.business_id%' then
    raise exception 'record_invoice_payment no longer matches the expected settlement line; not silently skipping the bank-account fix';
  end if;
  execute v_def;
end;
$$;
