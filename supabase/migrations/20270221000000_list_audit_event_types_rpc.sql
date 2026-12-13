-- 20270221000000_list_audit_event_types_rpc.sql
--
-- An audit-log filter that lists the event types actually present.
--
-- WHY THIS IS A FUNCTION AND NOT A QUERY
--
--   The Audit Log page's Action filter used to offer four hardcoded values, so a
--   row of any other type could be read but never filtered for. The obvious fix
--   is to read the distinct values from audit_log in the client:
--
--     .from('audit_log').select('event_type').eq('business_id', …)
--
--   That does not work, and it fails silently. PostgREST has no DISTINCT, so
--   the client asks for one column of every matching row; `max_rows` in
--   supabase/config.toml is 1000, so it silently receives the first 1000 and
--   nothing else. Measured read-only on production 2026-12-06: the busiest
--   business holds 19,924 audit rows carrying 9 distinct event types, and the
--   first 1000 rows carry 6 of them. The dropdown would have offered 6, dropped
--   `UPDATE` and `journal_entry_reversed` — two of the four values the old
--   hardcoded list did offer — and left 7,740 rows (39%) unfilterable. A fix
--   that makes the filter worse is worse than no fix, and nothing in the UI
--   would have shown it.
--
--   Reading the same way as getDistinctResourceTypes and getDistinctUsers is the
--   same mistake; both carry this ceiling today and are follow-ups, not part of
--   this change.
--
-- WHAT THIS FUNCTION IS
--
--   stable, security INVOKER. Invoker, not definer: the caller's own RLS policy
--   on audit_log (audit_log_read, via can_read_audit) applies to the read, so
--   this function cannot become a way around it, and it needs no privilege of
--   its own to be safe.
--
--   The explicit can_read_audit guard in front of the query is still there, so a
--   caller who may not read the audit log is refused with 42501 rather than
--   receiving an empty array. An empty array is indistinguishable from a
--   business with no audit rows, and the two mean very different things.
--
--   GRANTS: EXECUTE for authenticated and service_role only, revoked from
--   PUBLIC and anon. anon has no legitimate path here and never had one for the
--   underlying table either (REVOKE ALL ON public.audit_log FROM anon).
--
--   SECURITY INVOKER NEEDS THE CALLER TO HOLD SELECT ON THE TABLE.
--
--   RLS policies filter rows; they do not grant access, and an invoker function
--   runs with the caller's table privileges. Measured read-only on production
--   2026-12-06: authenticated holds SELECT on public.audit_log and anon does not
--   -- Supabase's default schema privileges, which this corpus never reproduces.
--   A database built from these migrations therefore has NO table grant at all,
--   and an invoker function reading audit_log fails there with
--   "permission denied for table audit_log" before RLS is consulted. That is why
--   the grant below is part of this migration: without it the function works on
--   production and fails on every repo-built database, including CI.
--
--   The grant does not widen who can SEE audit rows. RLS stays enabled and
--   audit_log_read (can_read_audit) still decides, row by row; anon is still
--   revoked. It restores the privilege production already grants.
--
-- POST-CHECK
--
--   Asserts the function exists with the properties above (invokerrights,
--   volatility, the guard present in the body) and that the ACL is what was
--   asked for: anon and PUBLIC false, authenticated and service_role true. The
--   migration fails rather than shipping a function with the wrong security
--   mode or a wider grant than intended.

create or replace function public.list_audit_event_types(p_business_id uuid)
returns text[]
language plpgsql
stable
security invoker
set search_path = public
as $function$
declare
  v_types text[];
begin
  if p_business_id is null then
    raise exception 'list_audit_event_types: a business id is required'
      using errcode = 'invalid_parameter_value';
  end if;

  -- Explicit refusal, not an empty result: 42501 means "not yours to read",
  -- [] means "this business has no audit rows yet".
  if not public.can_read_audit(p_business_id) then
    raise exception 'list_audit_event_types: not permitted to read this audit log'
      using errcode = 'insufficient_privilege';
  end if;

  select coalesce(array_agg(t order by t), array[]::text[])
    into v_types
    from (select distinct event_type as t
            from public.audit_log
           where business_id = p_business_id
             and event_type is not null) s;

  return v_types;
end;
$function$;

comment on function public.list_audit_event_types(uuid) is
  'Distinct audit_log.event_type values for one business, for the Audit Log Action filter. security invoker, so the caller''s RLS applies; refuses with 42501 when the caller may not read that audit log.';

-- Restore the table privilege production grants and this corpus never did, so
-- the invoker function can reach the table at all. RLS still decides the rows.
grant select on public.audit_log to authenticated;

revoke all on function public.list_audit_event_types(uuid) from public, anon;
grant execute on function public.list_audit_event_types(uuid) to authenticated, service_role;

do $$
declare
  v_secdef boolean;
  v_volatile "char";
  v_src text;
begin
  select p.prosecdef, p.provolatile, p.prosrc
    into v_secdef, v_volatile, v_src
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'list_audit_event_types'
     and pg_get_function_identity_arguments(p.oid) = 'p_business_id uuid';

  if v_src is null then
    raise exception '20270221000000 FAILED: list_audit_event_types(uuid) absent after creation'
      using errcode = 'undefined_function';
  end if;

  if v_secdef then
    raise exception '20270221000000 FAILED: list_audit_event_types is SECURITY DEFINER; it must run with the caller''s RLS'
      using errcode = 'raise_exception';
  end if;

  if v_volatile <> 's' then
    raise exception '20270221000000 FAILED: list_audit_event_types is not STABLE (provolatile %)', v_volatile
      using errcode = 'raise_exception';
  end if;

  if position('can_read_audit' in v_src) = 0 then
    raise exception '20270221000000 FAILED: list_audit_event_types no longer refuses with 42501 before reading'
      using errcode = 'raise_exception';
  end if;

  if not has_table_privilege('authenticated', 'public.audit_log', 'SELECT') then
    raise exception '20270221000000 FAILED: authenticated cannot SELECT public.audit_log, so the invoker function cannot read it'
      using errcode = 'raise_exception';
  end if;

  if has_table_privilege('anon', 'public.audit_log', 'SELECT') then
    raise exception '20270221000000 FAILED: anon holds SELECT on public.audit_log'
      using errcode = 'raise_exception';
  end if;

  if has_function_privilege('anon', 'public.list_audit_event_types(uuid)', 'EXECUTE') then
    raise exception '20270221000000 FAILED: anon can execute list_audit_event_types'
      using errcode = 'raise_exception';
  end if;

  if not has_function_privilege('authenticated', 'public.list_audit_event_types(uuid)', 'EXECUTE') then
    raise exception '20270221000000 FAILED: authenticated cannot execute list_audit_event_types'
      using errcode = 'raise_exception';
  end if;

  if not has_function_privilege('service_role', 'public.list_audit_event_types(uuid)', 'EXECUTE') then
    raise exception '20270221000000 FAILED: service_role cannot execute list_audit_event_types'
      using errcode = 'raise_exception';
  end if;
end
$$;
