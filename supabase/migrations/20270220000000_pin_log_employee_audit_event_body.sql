-- 20270220000000_pin_log_employee_audit_event_body.sql
--
-- Pin the employee audit trigger function to production's body, and prove the
-- repository's file of record already reproduces it.
--
-- WHAT THIS MIGRATION FOUND
--
--   The task was to adopt production's log_employee_audit_event body. There is
--   nothing to adopt. 20261222000000_fix_employee_audit_resource_id_type.sql
--   already installs a body that hashes to exactly production's value:
--
--     md5(prosrc)      dfbdf9e4397f8c213bc1157a04e99302
--     length(prosrc)   1971
--
--   measured read-only on production (hsuhuvuxfuufrlejsatw) 2026-12-06, and
--   measured again on a local replay of this corpus. They are the same bytes,
--   not merely equivalent ones.
--
--   This is recorded because the opposite was believed going in, on the
--   strength of a comparison that had already lost the newline it was comparing:
--   extracting the body from the file by searching for the two-character string
--   "AS $function$" plus a newline steps over the very byte that makes the two
--   sides equal. $function$ is a dollar quote, not a format — nothing is
--   stripped, so a newline immediately after the opening tag is the body's
--   first byte and is part of prosrc. Measured against the file's real body
--   (everything after the tag, newline included), the repository was already at
--   production's hash. The "divergence" was the measurement.
--
--   Worth stating plainly rather than shipping a no-op replacement with a
--   confident header: a one-byte difference is exactly the kind that looks like
--   adoption and is instead a drift. A first draft of this migration inserted a
--   second newline after the opening tag and installed a 1972-byte body
--   (md5 04b9443d06f3fdae3624802f693663cd) — a real change, in the wrong
--   direction, caught by the check below before it left the branch.
--
-- SO WHAT DOES THIS MIGRATION DO
--
--   It replaces nothing. It asserts, at apply time, that the body production
--   runs is the body this corpus installs. That closes a gap the repository
--   otherwise leaves open: nothing in the tree would notice if an edit to
--   20261222000000 — or to any later migration that redefines this function —
--   changed the trigger every audit row depends on. A test suite that reads the
--   installed body can be skipped; a migration cannot.
--
--   Fail-closed, and on production a no-op: production's bytes are what is
--   already installed, so this migration only reads.
--
-- WHAT IS ASSERTED
--
--   (a) The installed body hashes to production's value at production's length,
--       so a drift fails the migration rather than changing the audit trail
--       silently.
--   (b) The 42804 fix is present, in both directions: the resource id stays
--       uuid-typed for the audit_log insert and is cast to text only for
--       audit_chain_hash. A body that hashes correctly but lost this cannot
--       pass — and this is the property that matters, because a text resource
--       id is what made every employee INSERT raise 42804 inside an AFTER
--       trigger before 20261222000000.
--   (c) The trigger that calls it is still attached to public.employees and
--       still covers INSERT, UPDATE and DELETE, so the checks above cannot pass
--       against a function nothing calls.
--
--   A missing function or trigger fails the migration rather than passing
--   vacuously.

do $$
declare
  v_md5 text;
  v_len integer;
  v_src text;
  v_trigger text;
  v_events integer;
begin
  select md5(p.prosrc), length(p.prosrc), p.prosrc
    into v_md5, v_len, v_src
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'log_employee_audit_event';

  if v_md5 is null then
    raise exception '20270220000000 FAILED: log_employee_audit_event absent from public'
      using errcode = 'undefined_function';
  end if;

  -- (a) production's bytes, exactly.
  if v_md5 <> 'dfbdf9e4397f8c213bc1157a04e99302' or v_len <> 1971 then
    raise exception '20270220000000 FAILED: installed body md5 % (length %), expected dfbdf9e4397f8c213bc1157a04e99302 (1971)',
      v_md5, v_len
      using errcode = 'raise_exception';
  end if;

  -- (b) the 42804 fix survives, in both directions.
  if position('v_resource_id uuid' in v_src) = 0 then
    raise exception '20270220000000 FAILED: resource id is no longer uuid-typed'
      using errcode = 'raise_exception';
  end if;

  if position('v_resource_id::text' in v_src) = 0 then
    raise exception '20270220000000 FAILED: audit_chain_hash no longer receives the resource id as text'
      using errcode = 'raise_exception';
  end if;

  if position('v_resource_id text' in v_src) > 0 then
    raise exception '20270220000000 FAILED: resource id reverted to text, which reintroduces 42804 on the audit_log insert'
      using errcode = 'raise_exception';
  end if;

  -- (c) the trigger that calls it is still attached, fires per row, and covers
  -- every operation, so the checks above are not asserting about dead code.
  select t.tgname || ':' || pg_get_triggerdef(t.oid),
         (case when position('INSERT' in pg_get_triggerdef(t.oid)) > 0 then 1 else 0 end)
       + (case when position('UPDATE' in pg_get_triggerdef(t.oid)) > 0 then 1 else 0 end)
       + (case when position('DELETE' in pg_get_triggerdef(t.oid)) > 0 then 1 else 0 end)
    into v_trigger, v_events
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace nc on nc.oid = c.relnamespace
   where nc.nspname = 'public'
     and c.relname = 'employees'
     and not t.tgisinternal
     and position('log_employee_audit_event' in pg_get_triggerdef(t.oid)) > 0
   limit 1;

  if v_trigger is null then
    raise exception '20270220000000 FAILED: no trigger on public.employees invokes log_employee_audit_event'
      using errcode = 'raise_exception';
  end if;

  if v_events <> 3 then
    raise exception '20270220000000 FAILED: the employee audit trigger no longer covers all three row events: %', v_trigger
      using errcode = 'raise_exception';
  end if;
end
$$;
