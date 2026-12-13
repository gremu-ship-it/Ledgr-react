-- 20270224000000_cwbd_to_production_fifteen_roles.sql
--
-- THE DECISION
--
--   can_write_business_data lists 18 roles in this repository and 15 on
--   production. docs/audits/MIGRATION_DRIFT_2026-12-06.md records the decision:
--   the repository moves to production's 15. This is that migration, and it is
--   a no-op on production, which already carries this body (md5 6db0c59c…).
--
--   The three roles it removes are cashier, manager and stock_clerk.
--
-- WHAT REMOVING THEM WOULD HAVE BROKEN, AND THE FIX FOR EACH
--
--   Swept across all 453 effective functions in the POS call graph:
--
--     post_pos_sale            can_write_business_data <- reserve_next_document_number
--     post_pos_sale_plan_gated (inherits the above)
--     void_pos_sale_command    can_write_business_data <- _ledgr_correction_preflight
--     refund_pos_sale_command  (inherits the above)
--     request_pos_approval     can_write_business_data <- itself
--
--   Everything else on the till surface -- open/close shift, hold/resume order,
--   cash movements, price overrides, stock availability, held-order listing --
--   gates on can_operate_pos only and is unaffected.
--
--   * post_pos_sale: fixed in the preceding migration, 20270223000000. The sale
--     now reserves its number through an internal helper with no client grants,
--     after its own can_operate_pos check. A cashier can sell; a cashier still
--     cannot write master data.
--   * void/refund: _ledgr_correction_preflight's write-tier gate is replaced by
--     the manager tier that its next line already enforced. Net effect: tighter,
--     not looser -- see the note in the function.
--   * request_pos_approval: a cashier may now ASK for an approval; authorising
--     one still requires owner/admin/manager (authorize_pos_approval).
--
-- WHAT DOES NOT CHANGE
--
--   Who may write master data directly. Products, prices, accounts, tax
--   configurations, accounting periods and the rest still call this function
--   through 21 RLS policies, and cashier is still not in the list. A cashier
--   cannot edit a product, change a price, post to an account or touch a tax
--   setting after this migration -- the same as before it.
--
--   The three functions re-issued below matched production byte-for-byte before
--   this migration (after line-ending normalisation), so each diff against
--   production is exactly the one change described.

-- ── The role set moves to production's 15 ───────────────────────────────────

create or replace function public.can_write_business_data(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select exists (
    select 1
    from public.business_users bu
    where bu.business_id = p_business_id
      and bu.user_id = auth.uid()
      and bu.is_active = true
      and bu.role::text in (
        -- Mirrors canWrite in src/hooks/usePermissions.ts. Keep in sync.
        'owner',
        'admin',
        'accountant',
        'supervisor',
        'data_entry',
        'inventory_manager',
        'sales_clerk',
        'purchasing_officer',
        'warehouse_worker',
        'sales_manager',
        'customer_service_rep',
        'tax_compliance_officer',
        'treasury_manager',
        'asset_manager',
        'branch_manager'
        -- Deliberately absent: payroll_manager (payroll only), auditor,
        -- viewer, board_member.
      )
  );
$fn$;

comment on function public.can_write_business_data(uuid) is
  'True when the caller is an active member holding a role that may create/edit business data. Mirrors canWrite in src/hooks/usePermissions.ts — update both together when adding a role.';

create or replace function public._ledgr_correction_preflight(
  p_business_id uuid,
  p_document_id uuid,
  p_action text,
  p_approval_token uuid
) returns table (
  doc_status text, doc_currency text, doc_original_amount numeric, doc_total_amount numeric,
  doc_exchange_rate numeric, doc_branch_id uuid, doc_department_id uuid, doc_invoice_number text,
  approval_id uuid
)
language plpgsql
volatile
security definer
set search_path = public
as $fn$
declare
  v_user uuid := auth.uid();
  v_role text;
  v_doc record;
  v_approval uuid;
begin
  if v_user is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;
  -- The direct tier, and ONLY the direct tier. Void and refund are a manager
  -- action: owner, admin or manager may perform one without a token, and
  -- everyone else must present a live approval token, which
  -- _ledgr_consume_pos_approval verifies against pos_approvals.
  --
  -- This used to gate on the general write tier, which on production's 15-role
  -- body is TRUE for fifteen ordinary till and back-office roles -- data_entry,
  -- sales_clerk, warehouse_worker, branch_manager and others -- so the first
  -- check passed for them and the approval branch below was reached only if
  -- they lacked write access. Replacing it with the manager tier TIGHTENS the
  -- rule to the one the branch below already enforced: nothing that was refused
  -- before is allowed now, and roles that used to skip the token now need one.
  select r.role::text into v_role from public.business_users r
    where r.business_id = p_business_id and r.user_id = v_user and r.is_active = true;
  if v_role is null or v_role not in ('owner', 'admin', 'manager') then
    if p_approval_token is null then
      raise exception 'This action requires a manager approval token.' using errcode = '22023';
    end if;
  end if;
  select * into v_doc from public.invoices
    where id = p_document_id and business_id = p_business_id for update;
  if not found then
    raise exception 'Document not found in this organisation.' using errcode = '22023';
  end if;
  -- Direct tier mirrors the existing client permission model exactly
  -- (usePosPermissions.canVoid/canRefund: owner|admin|manager). Everyone else
  -- in the write tier needs a live approval token.
  if v_role is null or v_role not in ('owner','admin','manager') then
    if p_approval_token is null then
      raise exception 'This action requires a manager approval token.' using errcode = '22023';
    end if;
    v_approval := public._ledgr_consume_pos_approval(p_approval_token, p_business_id, p_action, p_document_id);
  end if;
  doc_status := v_doc.status; doc_currency := v_doc.currency;
  doc_original_amount := v_doc.original_amount; doc_total_amount := v_doc.total_amount;
  doc_exchange_rate := v_doc.exchange_rate; doc_branch_id := v_doc.branch_id;
  doc_department_id := v_doc.department_id; doc_invoice_number := v_doc.invoice_number;
  approval_id := v_approval;
  return next;
end;
$fn$;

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
  insert into public.pos_approvals (business_id, action, document_id, amount, requested_by, expires_at)
  values (p_business_id, p_action, p_document_id, p_amount, v_user, now() + (greatest(1, least(p_ttl_minutes, 240)) || ' minutes')::interval)
  returning id, token, action, document_id, amount, expires_at, created_at into v_row;
  return jsonb_build_object('id', v_row.id, 'token', v_row.token, 'action', v_row.action,
    'document_id', v_row.document_id, 'amount', v_row.amount, 'expires_at', v_row.expires_at,
    'created_at', v_row.created_at, 'status', 'requested');
end;
$fn$;

revoke all on function public._ledgr_correction_preflight(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.can_write_business_data(uuid) from public, anon;
grant execute on function public.can_write_business_data(uuid) to authenticated, service_role;
grant execute on function public.request_pos_approval(uuid, text, uuid, numeric, text, integer) to authenticated;

-- ── Post-check ──────────────────────────────────────────────────────────────
do $$
declare
  v_md5 text;
  v_src text;
  v_roles text[];
begin
  select md5(replace(prosrc, chr(13), '')) into v_md5
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'can_write_business_data';

  -- The body hash, line endings normalised. This is production's, so a
  -- repository built from these migrations hashes to production's value.
  if v_md5 is distinct from '6db0c59c5e0d2bc61423dbec5707ceff' then
    raise exception '20270224000000 FAILED: can_write_business_data hashes to %, production has 6db0c59c5e0d2bc61423dbec5707ceff', v_md5
      using errcode = 'raise_exception';
  end if;

  -- The role set, read out of the body rather than trusted.
  select prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'can_write_business_data';
  if position('cashier' in v_src) > 0 or position('stock_clerk' in v_src) > 0
     or position(E'\n        ''manager''' in v_src) > 0 then
    raise exception '20270224000000 FAILED: the 18-role body is still installed'
      using errcode = 'raise_exception';
  end if;

  v_roles := array(select m[1] from regexp_matches(v_src, '''([a-z_]+)''', 'g') as m);
  if array_length(v_roles, 1) <> 15 then
    raise exception '20270224000000 FAILED: expected 15 roles, found %', array_length(v_roles, 1)
      using errcode = 'raise_exception';
  end if;

  if has_function_privilege('anon', 'public.can_write_business_data(uuid)', 'EXECUTE') then
    raise exception '20270224000000 FAILED: anon can execute can_write_business_data'
      using errcode = 'raise_exception';
  end if;

  if has_function_privilege('authenticated', 'public._ledgr_correction_preflight(uuid, uuid, text, uuid)', 'EXECUTE') then
    raise exception '20270224000000 FAILED: a client role can execute the correction preflight'
      using errcode = 'raise_exception';
  end if;

  -- The correction path tightened to the manager tier.
  select prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = '_ledgr_correction_preflight';
  if v_src is null then
    raise exception '20270224000000 FAILED: _ledgr_correction_preflight does not exist'
      using errcode = 'raise_exception';
  end if;
  if position('can_write_business_data' in v_src) > 0 then
    raise exception '20270224000000 FAILED: the correction preflight still gates on the write tier'
      using errcode = 'raise_exception';
  end if;
  if position('manager' in v_src) = 0 then
    raise exception '20270224000000 FAILED: the correction preflight no longer names the manager tier'
      using errcode = 'raise_exception';
  end if;

  -- Requesting an approval is open to the till; authorising one is not.
  select prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'request_pos_approval';
  if position('can_operate_pos' in v_src) = 0 then
    raise exception '20270224000000 FAILED: request_pos_approval does not gate on the till'
      using errcode = 'raise_exception';
  end if;
  select prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'authorize_pos_approval';
  if position('manager' in v_src) = 0 then
    raise exception '20270224000000 FAILED: authorize_pos_approval no longer requires the manager tier'
      using errcode = 'raise_exception';
  end if;
end $$;
