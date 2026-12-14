-- 20270226000000_approval_token_cap_thirty_minutes.sql
--
-- APPROVAL TOKENS: 30 MINUTES MAXIMUM, 15 MINUTES BY DEFAULT.
--
-- ── What was wrong ──────────────────────────────────────────────────────────
--
--   Two token-minting functions let the CALLER choose the lifetime, and the
--   only ceiling was 240 minutes — four hours:
--
--     public.request_pos_approval        least(p_ttl_minutes, 240)
--     public.request_pos_price_override  least(coalesce(p_ttl_minutes, 15), 240)
--
--   The default was already 15 in both, which is right. The ceiling was the
--   problem: an approval is a supervisor standing beside a till and saying yes
--   to this void, this refund, or this price. It is not a standing permission.
--   A four-hour window outlives the shift it was granted on, survives the
--   supervisor going home, and turns "she approved this refund" into "she was
--   in the building at some point this afternoon".
--
--   So: default 15, maximum 30, for both functions. A request above the ceiling
--   is REFUSED rather than silently shortened.
--
-- ── Why refuse instead of clamp ─────────────────────────────────────────────
--
--   Silently clamping is what produced the 240-minute window in the first
--   place: the caller asked for 480 and got 240 with no signal, so the ledger
--   records an expiry that no one agreed to and the client cannot tell that its
--   request was rewritten. A refusal is an error the caller can see and fix.
--
--   The refusal is 22023 (invalid_parameter_value), the repository's existing
--   code for a malformed argument, and it matches how p_action and p_kind are
--   already refused three lines later.
--
--   It also has to be a refusal rather than a clip for a second reason: this
--   function returns `expires_at`, and callers show it. Returning a time the
--   caller did not ask for, without saying so, is a lie in the UI.
--
-- ── What is NOT changed ─────────────────────────────────────────────────────
--
--   * The default stays 15 minutes. Nothing that calls these with no TTL
--     argument changes behaviour.
--   * Both call sites in the app already pass 15 explicitly
--     (src/services/posCorrectionRpc.ts:99, posPriceOverrideRpc.ts:39), so the
--     ceiling change is invisible to them.
--   * Gates, error codes, token generation, authorisation and consumption are
--     untouched. Only the lifetime arithmetic changes.
--   * The lower bound stays 1 minute.
--
-- ── Carried forward: CORE-011 ───────────────────────────────────────────────
--
--   The header of 20270223000000 says public.reserve_next_document_number keeps
--   "its body ... exactly as production has them (md5 e1c1fa99… before and
--   after)". That is not true and cannot be corrected there: 20270223000000 is
--   applied, and an applied migration is not edited, even for a comment.
--
--     before (production)  e1c1fa99c9e78164c99239490852e36a  2254 bytes
--     after                1e9071a5987f8edff276ee893b7a1a0f  1108 bytes
--
--   The increment moved into _ledgr_reserve_pos_document_number, so the public
--   body shrank by half. What IS unchanged is the permission behaviour: every
--   caller admitted before is admitted now, every caller refused is still
--   refused, 42501 and 22023 identical, grants identical. Recorded as CORE-011
--   in qualification/findings-core.md. This note is repeated here because the
--   correction has to travel with each new migration until it is no longer
--   useful to a reader -- it cannot live in the file it corrects.

-- ── The shared ceiling ──────────────────────────────────────────────────────
--
-- One constant, so the two functions cannot drift apart again and a future
-- change has one place to make. IMMUTABLE and STABLE-arg-free: it is a literal.
create or replace function public._ledgr_approval_ttl_minutes(p_requested integer)
returns integer
language plpgsql
immutable
set search_path = public
as $ttl$
declare
  v_default constant integer := 15;
  v_max     constant integer := 30;
begin
  -- No argument: the default. Explicit null: also the default, which is what
  -- `p_ttl_minutes integer default 15` cannot express on its own for a caller
  -- that passes null deliberately.
  if p_requested is null then
    return v_default;
  end if;

  if p_requested < 1 then
    raise exception 'An approval token must last at least 1 minute (asked for %).', p_requested
      using errcode = '22023';
  end if;

  -- Refused, not clamped. See the header.
  if p_requested > v_max then
    raise exception 'An approval token may last at most % minutes (asked for %).', v_max, p_requested
      using errcode = '22023';
  end if;

  return p_requested;
end;
$ttl$;

comment on function public._ledgr_approval_ttl_minutes(integer) is
  'The approval-token lifetime policy: 30 minutes maximum, 15 minutes by default, 1 minute minimum. Refuses a request outside the range with 22023 rather than silently clamping it, because both minting functions return expires_at and a silent rewrite puts a time in the caller''s UI that no one agreed to.';

revoke all on function public._ledgr_approval_ttl_minutes(integer) from public, anon;
grant execute on function public._ledgr_approval_ttl_minutes(integer) to authenticated, service_role;

-- ── request_pos_approval ────────────────────────────────────────────────────
--
-- Only the TTL line changes. The body below is otherwise byte-identical to the
-- applied definition in 20270224000000; the read-only-first gate compared it
-- against production before this file was written:
--
--   production  ef656f7773337a2eebd3a4a4935fe3f2  1821 bytes
--   repository  355fc31c544600a1dc713507aa0023a8  1820 bytes (body between the
--               $fn$ delimiters, without the leading newline pg_proc stores)
--   with the stored leading newline the two are identical: ef656f77… / 1821.
create or replace function public.request_pos_approval(
  p_business_id uuid,
  p_action text,
  p_document_id uuid,
  p_amount numeric default null,
  p_reason text default null,
  p_ttl_minutes integer default 15
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $fn$
declare
  v_user uuid := auth.uid();
  v_doc record;
  v_row record;
  v_ttl integer;
begin
  if v_user is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;
  -- Anyone the till admits may ASK for an approval. Asking is not authorising:
  -- authorize_pos_approval() re-derives the approver's role from the live
  -- session and admits only owner, admin or manager, and
  -- _ledgr_consume_pos_approval() refuses a token that was never authorized.
  --
  -- The old gate was the general write tier, which refused a cashier the
  -- ability to request the very approval a cashier needs to refund or void.
  if not public.can_operate_pos(p_business_id) then
    raise exception 'You do not have permission to request approvals for this business.'
        using errcode = '42501';
  end if;
  if p_action not in ('void_sale','refund_sale') then
    raise exception 'Unknown approval action: %. Allowed: void_sale, refund_sale.', p_action
        using errcode = '22023';
  end if;
  select * into v_doc from public.invoices where id = p_document_id and business_id = p_business_id;
  if not found then
    raise exception 'Approval documents must belong to the caller organisation.' using errcode = '22023';
  end if;
  -- 30 minutes maximum, 15 by default. Refused, not clamped: see
  -- _ledgr_approval_ttl_minutes and this migration's header.
  v_ttl := public._ledgr_approval_ttl_minutes(p_ttl_minutes);
  insert into public.pos_approvals (business_id, action, document_id, amount, requested_by, expires_at)
  values (p_business_id, p_action, p_document_id, p_amount, v_user, now() + (v_ttl || ' minutes')::interval)
  returning id, token, action, document_id, amount, expires_at, created_at into v_row;
  return jsonb_build_object('id', v_row.id, 'token', v_row.token, 'action', v_row.action,
    'document_id', v_row.document_id, 'amount', v_row.amount, 'expires_at', v_row.expires_at,
    'created_at', v_row.created_at, 'status', 'requested');
end;
$fn$;

grant execute on function public.request_pos_approval(uuid, text, uuid, numeric, text, integer) to authenticated;
revoke all on function public.request_pos_approval(uuid, text, uuid, numeric, text, integer) from public, anon;

-- ── request_pos_price_override ──────────────────────────────────────────────
--
-- Same change, same reasoning. Only the TTL line differs from the applied
-- definition.
create or replace function public.request_pos_price_override(
  p_business_id uuid, p_kind text, p_product_id uuid default null,
  p_unit_price numeric default null, p_max_discount_percent numeric default null,
  p_reason text default null, p_ttl_minutes integer default 15
) returns jsonb
language plpgsql volatile security definer set search_path = public
as $fn$
declare
  v_user uuid := auth.uid();
  v_row public.pos_price_overrides%rowtype;
  v_ttl integer;
begin
  if v_user is null then raise exception 'You must be signed in.' using errcode = '42501'; end if;
  if p_business_id is null or not public.can_operate_pos(p_business_id) then
    raise exception 'You do not have permission to use the till for this business.' using errcode = '42501';
  end if;
  if p_kind not in ('price','discount') then
    raise exception 'Unknown override kind %.', p_kind using errcode = '22023';
  end if;
  if p_kind = 'price' and (p_unit_price is null or p_unit_price < 0 or not exists (
       select 1 from public.products where id = p_product_id and business_id = p_business_id)) then
    raise exception 'A price override needs a product of this business and a non-negative price.' using errcode = '22023';
  end if;
  if p_kind = 'discount' and (p_max_discount_percent is null or p_max_discount_percent <= 0 or p_max_discount_percent > 100) then
    raise exception 'A discount override needs a percentage between 0 and 100.' using errcode = '22023';
  end if;
  -- 30 minutes maximum, 15 by default. Refused, not clamped.
  v_ttl := public._ledgr_approval_ttl_minutes(p_ttl_minutes);
  insert into public.pos_price_overrides (business_id, kind, product_id, unit_price, max_discount_percent,
      reason, requested_by, expires_at)
  values (p_business_id, p_kind, case when p_kind = 'price' then p_product_id end,
      case when p_kind = 'price' then round(p_unit_price, 2) end,
      case when p_kind = 'discount' then p_max_discount_percent end,
      nullif(btrim(coalesce(p_reason, '')), ''), v_user,
      now() + (v_ttl || ' minutes')::interval)
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'token', v_row.token, 'kind', v_row.kind,
    'product_id', v_row.product_id, 'unit_price', v_row.unit_price,
    'max_discount_percent', v_row.max_discount_percent, 'expires_at', v_row.expires_at, 'status', 'requested');
end;
$fn$;

grant execute on function public.request_pos_price_override(uuid, text, uuid, numeric, numeric, text, integer) to authenticated;
revoke all on function public.request_pos_price_override(uuid, text, uuid, numeric, numeric, text, integer) from public, anon;

-- ── Post-check ──────────────────────────────────────────────────────────────
do $$
declare
  v_src   text;
  v_md5   text;
  v_probe integer;
begin
  -- 1. Neither minting function may still compute its own ceiling. A surviving
  --    `least(... 240)` is exactly the defect, so the check is on the absence of
  --    the arithmetic, not on the presence of the call.
  select string_agg(p.proname, ',') into v_src
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('request_pos_approval', 'request_pos_price_override')
     and p.prosrc ~* 'least\s*\([^)]*240';
  if v_src is not null then
    raise exception '20270226000000 FAILED: % still clamps to a 240-minute ceiling', v_src;
  end if;

  -- 2. Both go through the policy function.
  select count(*) into v_probe
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('request_pos_approval', 'request_pos_price_override')
     and p.prosrc like '%_ledgr_approval_ttl_minutes%';
  if v_probe <> 2 then
    raise exception '20270226000000 FAILED: % of 2 minting functions consult the TTL policy', v_probe;
  end if;

  -- 3. The policy itself answers as specified. Executed, not read.
  if public._ledgr_approval_ttl_minutes(null) <> 15 then
    raise exception '20270226000000 FAILED: the default TTL is not 15 minutes';
  end if;
  if public._ledgr_approval_ttl_minutes(15) <> 15 then
    raise exception '20270226000000 FAILED: 15 minutes was not accepted as 15';
  end if;
  if public._ledgr_approval_ttl_minutes(30) <> 30 then
    raise exception '20270226000000 FAILED: 30 minutes (the maximum) was not accepted';
  end if;
  begin
    perform public._ledgr_approval_ttl_minutes(31);
    raise exception '20270226000000 FAILED: 31 minutes was accepted; the maximum is 30';
  exception when sqlstate '22023' then
    null; -- expected
  end;
  begin
    perform public._ledgr_approval_ttl_minutes(240);
    raise exception '20270226000000 FAILED: the old 240-minute window is still accepted';
  exception when sqlstate '22023' then
    null; -- expected
  end;
  begin
    perform public._ledgr_approval_ttl_minutes(0);
    raise exception '20270226000000 FAILED: a zero-minute token was accepted';
  exception when sqlstate '22023' then
    null; -- expected
  end;

  -- 4. Both functions are still definer-owned, so minting keeps working for a
  --    cashier after the earlier write lockdown.
  select count(*) into v_probe
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('request_pos_approval', 'request_pos_price_override')
     and p.prosecdef;
  if v_probe <> 2 then
    raise exception '20270226000000 FAILED: a minting function is no longer SECURITY DEFINER';
  end if;

  -- 5. Grants unchanged: authenticated may mint, anon may not.
  if not has_function_privilege('authenticated', 'public.request_pos_approval(uuid,text,uuid,numeric,text,integer)', 'EXECUTE') then
    raise exception '20270226000000 FAILED: authenticated cannot request an approval';
  end if;
  if has_function_privilege('anon', 'public.request_pos_approval(uuid,text,uuid,numeric,text,integer)', 'EXECUTE') then
    raise exception '20270226000000 FAILED: anon can request an approval';
  end if;
end $$;
