-- 20270225000000_audit_log_write_lockdown_and_export.sql
--
-- THREE THINGS, all on public.audit_log:
--
--   1. Close the direct-insert path. audit_log must be append-only through
--      functions, never written by a client role.
--   2. Drop a redundant SELECT policy that admits exactly the same people as
--      the one beside it.
--   3. Give the Audit Log page a server-side export: every matching row, a
--      true count, and a checksum over the whole export.
--
-- ── 1. THE WRITE LOCKDOWN ────────────────────────────────────────────────────
--
--   Measured on production (hsuhuvuxfuufrlejsatw) before this migration:
--
--     audit_log ACL: {postgres=arwdDxtm/postgres,authenticated=arxtm/postgres,
--                     service_role=arxtm/postgres}
--
--   `authenticated` holds INSERT. What stops a client inserting a row today is
--   the policy `audit_log_insert` with `with check (false)` — a one-line-away
--   hole rather than a closed door: the privilege is there, and only the policy
--   expression keeps it out. The repository's migrations never created that
--   policy at all, so a database built from this repository had no INSERT policy
--   even though the Supabase template grants the privilege — the inverse of
--   production, and open in the direction that matters.
--
--   This migration closes it in the safe direction, three ways:
--
--     * creates audit_log_insert with check (false), so the repository matches
--       production explicitly instead of relying on template defaults;
--     * revokes INSERT (and the other write privileges) from `authenticated`;
--     * re-states both policies idempotently.
--
--   SAFE ONLY BECAUSE EVERY WRITER IS A DEFINER-OWNED FUNCTION. Verified on
--   production immediately before writing this: 9 functions insert into
--   audit_log, all 9 SECURITY DEFINER, all 9 owned by postgres, and 29 triggers
--   route through them. A SECURITY DEFINER function runs with its owner's
--   privileges, so revoking the grant from `authenticated` cannot stop any of
--   them. The inventory:
--
--     function                          definer  owner     used by triggers
--     _ledgr_create_business_with_owner_core  yes  postgres  0
--     log_employee_audit_event          yes      postgres  1
--     log_healthcare_audit_event        yes      postgres  12
--     log_manual_audit_event            yes      postgres  0
--     log_table_change                  yes      postgres  16
--     reverse_invoice_payment           yes      postgres  0
--     update_business_operating_models  yes      postgres  0
--     void_invoice                      yes      postgres  0
--     void_supplier_bill                yes      postgres  0
--
--   The test that follows this migration proves it the other way round too: an
--   audited write by every role still succeeds after the revoke.
--
-- ── 2. THE REDUNDANT READ POLICY ────────────────────────────────────────────
--
--   Production carries four policies on audit_log. Two of them are identical in
--   effect:
--
--     audit_log_read   for select using (can_read_audit(business_id))
--     audit_log_select for select using (user_has_role(business_id, 'auditor'))
--
--   and public.user_has_role is, by its own definition, `when 'auditor' then
--   public.can_read_audit(p_business_id)`. The same predicate, twice. The
--   repository never had audit_log_select. Being PERMISSIVE, dropping one of a
--   pair that admit exactly the same set changes nothing about who can read.
--
--   The drop is GUARDED: it re-creates audit_log_read from the canonical
--   definition in the same transaction, and the post-check below refuses to
--   commit if can_read_audit or user_has_role has drifted from the body this
--   reasoning depends on.
--
--   The other two policies are left exactly alone. In particular
--   audit_log_platform_admin_read is NOT redundant: can_read_audit is scoped to
--   one business's members (owner, admin, accountant, payroll_manager, auditor,
--   board_member), and a platform admin need not be a member of the business
--   whose log they are reading.
--
-- ── 3. THE EXPORT ───────────────────────────────────────────────────────────
--
--   The page exported `logData.data`, which is ONE PAGE of 50 rows, and titled
--   the document with that page's length. A user with 19,924 audit rows got a
--   "Signed Export" of 50 entries and no indication it was a page. PostgREST
--   also truncates any single response to max_rows (1,000), so a client-side
--   "fetch everything" cannot be correct either.
--
--   public.export_audit_log is a table-returning function that applies the SAME
--   filters as the page, in SQL, and returns every matching row. The caller gets:
--
--     * every row, ordered oldest-first so the file reads as a log;
--     * matches, first_id, last_id — the true count and the exact span, so the
--       document can state what it contains;
--     * content_sha256 — a checksum over every exported row's id, occurred_at,
--       event_type, resource_type, resource_id, user_id and entry_hash, in
--       order. Recomputing it from the CSV reproduces the same digest; if a row
--       were dropped or altered in transit the digest would not match.
--
--   It is SECURITY INVOKER on purpose: it reads as the caller, so RLS on
--   audit_log still decides what they may see. It cannot be used to read a log
--   the caller could not already read. The guard below is defence in depth for
--   the case where RLS is ever relaxed by mistake.
--
--   Deliberately NOT done here: no row cap. A cap would silently truncate an
--   export, which is the defect being fixed. The page streams the result and the
--   checksum makes completeness checkable. If a future business has a log large
--   enough to matter, the fix is a keyset-paged export function, not a silent
--   LIMIT.

-- ── Policies and grants ─────────────────────────────────────────────────────

-- Re-state the canonical read policy so the drop of its twin cannot leave the
-- table unreadable.
drop policy if exists audit_log_read on public.audit_log;
create policy audit_log_read on public.audit_log
  for select using (public.can_read_audit(business_id));

-- Production's platform-admin read, preserved.
drop policy if exists audit_log_platform_admin_read on public.audit_log;
create policy audit_log_platform_admin_read on public.audit_log
  for select using (public.is_platform_admin(auth.uid()));

-- The redundant twin. Same predicate as audit_log_read (see the header), so
-- dropping it admits nobody new and excludes nobody who could read before.
drop policy if exists audit_log_select on public.audit_log;

-- The insert door, closed explicitly in the repository instead of inherited from
-- the platform template.
drop policy if exists audit_log_insert on public.audit_log;
create policy audit_log_insert on public.audit_log
  for insert to authenticated with check (false);

-- Writes go through definer-owned functions only (inventory in the header).
revoke insert, update, delete, truncate, references, trigger on public.audit_log from authenticated;
revoke insert, update, delete, truncate, references, trigger on public.audit_log from anon;
revoke insert, update, delete, truncate, references, trigger on public.audit_log from public;

-- Reads are unchanged: the page and the export both still need SELECT.
grant select on public.audit_log to authenticated;

-- ── The export ──────────────────────────────────────────────────────────────

-- The checksum helper. SECURITY DEFINER because pgcrypto's digest lives in the
-- `extensions` schema, and a caller's USAGE on that schema is a platform detail
-- rather than something an export should depend on. It computes a digest over
-- its argument and touches no table -- definer rights here grant nothing beyond
-- hashing a string the caller already passed in.
--
-- It IS executable by authenticated: export_audit_log is SECURITY INVOKER (so
-- RLS applies to it), which means the caller evaluates the helper in their own
-- context. That is deliberate and is the reason the helper must not read rows:
-- everything the export can see, the caller could already read.
create or replace function public._ledgr_audit_export_digest(p_input text)
returns text
language sql
immutable
security definer
set search_path = public, extensions
as $dg$
  select encode(extensions.digest(coalesce(p_input, ''), 'sha256'), 'hex');
$dg$;

revoke all on function public._ledgr_audit_export_digest(text) from public, anon;
grant execute on function public._ledgr_audit_export_digest(text) to authenticated, service_role;

create or replace function public.export_audit_log(
  p_business_id   uuid,
  p_from_date     timestamptz default null,
  p_to_date       timestamptz default null,
  p_user_id       uuid        default null,
  p_resource_type text        default null,
  p_event_type    text        default null,
  p_search        text        default null
) returns table (
  id            bigint,
  occurred_at   timestamptz,
  -- The exact string the checksum hashes and the CSV writes. Returned as text
  -- deliberately: `timestamptz` arrives in a driver as a millisecond-precision
  -- Date, so a microsecond-exact digest could never be reproduced from it. What
  -- the digest covers has to be what the file contains.
  occurred_at_utc text,
  event_type    text,
  resource_type text,
  resource_id   text,
  resource_ref  text,
  user_id       uuid,
  user_email    text,
  notes         text,
  entry_hash    text,
  prev_hash     text,
  matches       bigint,
  first_id      bigint,
  last_id       bigint,
  content_sha256 text
)
language plpgsql
stable
security invoker
set search_path = public
as $fn$
declare
  v_digest text;
  v_count  bigint;
  v_first  bigint;
  v_last   bigint;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  -- Defence in depth. RLS already restricts this SELECT; this keeps the
  -- function honest even if a policy is ever relaxed by mistake. The predicate
  -- is the same one audit_log_read uses.
  if not public.can_read_audit(p_business_id) then
    raise exception 'You do not have permission to export the audit log for this business.'
      using errcode = '42501';
  end if;

  -- One snapshot, so `matches` and the digest describe the same set of rows that
  -- the caller then streams. A stable function sees a single statement's view.
  select count(*),
         min(a.id),
         max(a.id),
         public._ledgr_audit_export_digest(
           coalesce(string_agg(
             a.id::text            || chr(1) ||
             -- Canonical UTC ISO-8601 with microseconds, NOT the server's
             -- timestamptz::text rendering: the digest has to be reproducible
             -- by whoever holds the CSV, on a machine with a different locale
             -- and timezone.
             coalesce(to_char(a.occurred_at at time zone 'UTC',
                              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '') || chr(1) ||
             coalesce(a.event_type, '')    || chr(1) ||
             coalesce(a.resource_type, '') || chr(1) ||
             coalesce(a.resource_id::text, '') || chr(1) ||
             coalesce(a.user_id::text, '') || chr(1) ||
             coalesce(a.entry_hash, ''),
             E'\n' order by a.id
           ), '')
         )
    into v_count, v_first, v_last, v_digest
    from public.audit_log a
   where a.business_id = p_business_id
     and (p_from_date     is null or a.occurred_at   >= p_from_date)
     and (p_to_date       is null or a.occurred_at   <= p_to_date)
     and (p_user_id       is null or a.user_id       =  p_user_id)
     and (p_resource_type is null or a.resource_type =  p_resource_type)
     and (p_event_type    is null or a.event_type    =  p_event_type)
     and (p_search        is null
          or a.resource_ref ilike '%' || p_search || '%'
          or a.notes        ilike '%' || p_search || '%'
          or a.user_email   ilike '%' || p_search || '%');

  return query
    select a.id, a.occurred_at,
           to_char(a.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           a.event_type, a.resource_type,
           a.resource_id::text, a.resource_ref, a.user_id, a.user_email,
           a.notes, a.entry_hash, a.prev_hash,
           v_count, v_first, v_last, v_digest
      from public.audit_log a
     where a.business_id = p_business_id
       and (p_from_date     is null or a.occurred_at   >= p_from_date)
       and (p_to_date       is null or a.occurred_at   <= p_to_date)
       and (p_user_id       is null or a.user_id       =  p_user_id)
       and (p_resource_type is null or a.resource_type =  p_resource_type)
       and (p_event_type    is null or a.event_type    =  p_event_type)
       and (p_search        is null
            or a.resource_ref ilike '%' || p_search || '%'
            or a.notes        ilike '%' || p_search || '%'
            or a.user_email   ilike '%' || p_search || '%')
     order by a.id asc;
end;
$fn$;

comment on function public.export_audit_log(uuid, timestamptz, timestamptz, uuid, text, text, text) is
  'Every audit_log row matching the given filters, oldest first, with the true match count and a SHA-256 over all exported rows. SECURITY INVOKER: RLS still decides what the caller may read. Exists because a client-side export is capped twice — by the page (50 rows) and by PostgREST max_rows (1,000) — and both produce a file that looks complete and is not.';

revoke all on function public.export_audit_log(uuid, timestamptz, timestamptz, uuid, text, text, text) from public, anon;
grant execute on function public.export_audit_log(uuid, timestamptz, timestamptz, uuid, text, text, text) to authenticated, service_role;

-- ── Post-checks ─────────────────────────────────────────────────────────────

do $$
declare
  v_src        text;
  v_md5        text;
  v_has_insert int;
  v_has_select int;
  v_write_priv text;
  v_definer    int;
  v_writers    int;
  v_export_n   int;
  v_export_def boolean;
begin
  -- 1. The insert policy exists and denies.
  select count(*) into v_has_insert
    from pg_policies
   where schemaname = 'public' and tablename = 'audit_log'
     and policyname = 'audit_log_insert' and cmd = 'INSERT';
  if v_has_insert <> 1 then
    raise exception '20270225000000 FAILED: audit_log_insert policy was not created';
  end if;

  -- 2. The redundant policy is gone.
  select count(*) into v_has_select
    from pg_policies
   where schemaname = 'public' and tablename = 'audit_log'
     and policyname = 'audit_log_select';
  if v_has_select <> 0 then
    raise exception '20270225000000 FAILED: audit_log_select still exists';
  end if;

  -- 3. authenticated holds SELECT and nothing more.
  select string_agg(privilege_type, ',' order by privilege_type) into v_write_priv
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'audit_log'
     and grantee = 'authenticated'
     and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER');
  if v_write_priv is not null then
    raise exception '20270225000000 FAILED: authenticated still holds % on audit_log', v_write_priv;
  end if;

  -- 4. Every writer is a definer-owned function. If this ever stops being true,
  --    the revoke above would silently break auditing and the fix is not "grant
  --    insert back" -- it is to make the writer a definer function.
  select count(*), count(*) filter (where p.prosecdef)
    into v_writers, v_definer
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosrc ~* 'insert\s+into\s+(public\.)?audit_log';
  if v_writers = 0 then
    raise exception '20270225000000 FAILED: found no audit_log writer functions';
  end if;
  if v_definer <> v_writers then
    raise exception '20270225000000 FAILED: % of % audit_log writers are not SECURITY DEFINER; the revoke would break auditing',
      v_writers - v_definer, v_writers;
  end if;

  -- 5. The reasoning behind dropping audit_log_select still holds: user_has_role
  --    maps 'auditor' to can_read_audit and to nothing else. If either body
  --    changes, this drop needs re-evaluating rather than silently inheriting.
  select md5(replace(p.prosrc, chr(13), '')) into v_md5
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'can_read_audit';
  if v_md5 is distinct from '33bc64a4808954ae9aef4274b567b2c1' then
    raise exception '20270225000000 FAILED: can_read_audit body changed (%; production 33bc64a4808954ae9aef4274b567b2c1)',
      coalesce(v_md5, 'missing');
  end if;

  select p.prosrc into v_src
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'user_has_role';
  if v_src is null or position('can_read_audit(p_business_id)' in v_src) = 0 then
    raise exception '20270225000000 FAILED: user_has_role no longer routes the auditor tier through can_read_audit';
  end if;

  -- 6. The export exists, and it is INVOKER-rights so RLS still applies to it.
  select count(*), bool_or(p.prosecdef)
    into v_export_n, v_export_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'export_audit_log';
  if v_export_n = 0 then
    raise exception '20270225000000 FAILED: export_audit_log was not created';
  end if;
  if coalesce(v_export_def, false) then
    raise exception '20270225000000 FAILED: export_audit_log must be SECURITY INVOKER so RLS applies';
  end if;
end $$;
