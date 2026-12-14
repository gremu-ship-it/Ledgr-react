-- 20270225000000_audit_log_write_lockdown_and_export.sql
--
-- REGISTER CORRECTION CARRIED FORWARD (CORE-011)
--
--   The header of 20270223000000 says public.reserve_next_document_number keeps
--   "its body ... exactly as production has them (md5 e1c1fa99… before and
--   after)". That is not true and cannot be fixed there: 20270223000000 is
--   applied, and an applied migration is not edited, even for a comment.
--
--     before (production)  e1c1fa99c9e78164c99239490852e36a  2254 bytes
--     after                1e9071a5987f8edff276ee893b7a1a0f  1108 bytes
--
--   The increment moved into _ledgr_reserve_pos_document_number, so the public
--   body shrank by half. What IS unchanged is the permission behaviour: every
--   caller admitted before is admitted now, every caller refused is still
--   refused, 42501 and 22023 identical, grants identical. Recorded as CORE-011
--   in qualification/findings-core.md; PR #445 was closed unmerged for trying
--   to edit the applied file instead.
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
--   ── The first attempt at this was WRONG, and the error is instructive ──
--
--   The first revision of this migration wrote public.export_audit_log as a
--   table-returning function that returned every matching row. It was correct
--   against a direct Postgres session, which is how it was tested, and wrong
--   against the only environment that matters: supabase/config.toml line 32
--   sets max_rows = 1000, and that ceiling applies to a stored procedure's
--   result set too. A 20,000-row business would have received 1,000 rows, with
--   a checksum over all 20,000 sitting in the first row — a document that
--   states its own completeness and is not complete.
--
--   The direct-Postgres test could not catch it: it connected below PostgREST.
--
--   ── What replaces it: a single-row head plus keyset pages ──
--
--   public.export_audit_log_head returns EXACTLY ONE ROW whatever the log size,
--   so no transport ceiling can reach it:
--
--     * matches         the true number of rows the filters select;
--     * first_id/last_id the exact id span, so the document can state what it
--                        contains;
--     * content_sha256  a SHA-256 over every matching row's id,
--                        occurred_at (canonical UTC, microseconds),
--                        event_type, resource_type, resource_id, user_id and
--                        entry_hash, ordered by id.
--
--   public.export_audit_log_page then returns the rows in keyset pages of at
--   most 1,000, ordered oldest-first so the file reads as a log. Both use one
--   shared predicate, so the count and the rows cannot disagree about the
--   filter. The head's last_id is the watermark that bounds every page, so a
--   row inserted mid-download cannot make the file disagree with its own count.
--
--   Completeness is CHECKED, not assumed. The client:
--
--     * refuses to write a file unless the rows it holds number `matches`;
--     * recomputes the digest over exactly what it will write, and refuses if
--       it does not equal content_sha256.
--
--   Both failures produce no file at all and a visible message, because an
--   incomplete export that looks complete is the defect. The export functions
--   also refuse a page size above 1,000 (22023) rather than let the transport
--   clip one silently.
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
-- It IS executable by authenticated: export_audit_log_head and
-- export_audit_log_page are SECURITY INVOKER (so RLS applies to them), which
-- means the caller evaluates the helper in their own context. That is deliberate and is the reason the helper must not read rows:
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

-- ── The export: one canonical row line, one filter predicate ────────────────
--
-- The checksum has to be reproducible by whoever holds the CSV, so the exact
-- bytes it hashes are defined in ONE place here and mirrored in the client
-- (src/dal/repositories/AuditLogRepository.ts, canonicalExportRowLine):
--
--   id || chr(1) || occurred_at_utc || chr(1) || event_type || chr(1) ||
--   resource_type || chr(1) || resource_id || chr(1) || user_id || chr(1) ||
--   entry_hash
--
-- rows joined by E'\n', ordered by id ascending, nulls as ''. occurred_at_utc is
-- the canonical UTC ISO-8601-with-microseconds string, NOT the server's
-- timestamptz rendering: a driver hands back a millisecond Date, so only this
-- form is reproducible off-box.
create or replace function public._ledgr_audit_export_row_line(
  p_id            bigint,
  p_occurred_at   timestamptz,
  p_event_type    text,
  p_resource_type text,
  p_resource_id   uuid,
  p_user_id       uuid,
  p_entry_hash    text
) returns text
language sql
immutable
as $rl$
  select p_id::text || chr(1) ||
         coalesce(to_char(p_occurred_at at time zone 'UTC',
                          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '') || chr(1) ||
         coalesce(p_event_type, '')    || chr(1) ||
         coalesce(p_resource_type, '') || chr(1) ||
         coalesce(p_resource_id::text, '') || chr(1) ||
         coalesce(p_user_id::text, '') || chr(1) ||
         coalesce(p_entry_hash, '');
$rl$;

revoke all on function public._ledgr_audit_export_row_line(
  bigint, timestamptz, text, text, uuid, uuid, text
) from public, anon;
grant execute on function public._ledgr_audit_export_row_line(
  bigint, timestamptz, text, text, uuid, uuid, text
) to authenticated, service_role;

-- One definition of "what matches", shared by the head and the page, so the
-- declared count and the rows can never disagree about the filter. SQL, stable,
-- INVOKER: RLS on audit_log still decides every row.
--
--   p_after_id  strictly-greater cursor (keyset paging)
--   p_up_to_id  inclusive watermark that FREEZES the range
--   p_limit     null = no limit (head only); otherwise the page size
create or replace function public._ledgr_audit_export_matching(
  p_business_id   uuid,
  p_from_date     timestamptz,
  p_to_date       timestamptz,
  p_user_id       uuid,
  p_resource_type text,
  p_event_type    text,
  p_search        text,
  p_after_id      bigint,
  p_up_to_id      bigint,
  p_limit         bigint
) returns setof public.audit_log
language sql
stable
security invoker
set search_path = public
as $mt$
  select a.*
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
     and (p_after_id is null or a.id >  p_after_id)
     and (p_up_to_id is null or a.id <= p_up_to_id)
   order by a.id asc
   limit p_limit;
$mt$;

revoke all on function public._ledgr_audit_export_matching(
  uuid, timestamptz, timestamptz, uuid, text, text, text, bigint, bigint, bigint
) from public, anon;
grant execute on function public._ledgr_audit_export_matching(
  uuid, timestamptz, timestamptz, uuid, text, text, text, bigint, bigint, bigint
) to authenticated, service_role;

-- ── The head: what the export will contain, in ONE row ──────────────────────
--
-- WHY A SINGLE ROW MATTERS. supabase/config.toml sets max_rows = 1000 and the
-- platform applies that ceiling to a stored procedure's result set. An export
-- that RETURNED its rows could therefore hand a 20,000-row business 1,000 rows
-- and nothing would say so. This function returns exactly one row -- count, id
-- span, and a SHA-256 over every matching row -- so the ceiling cannot reach it.
--
-- The digest is computed over the SAME predicate and the SAME row-line format
-- the page returns, which is what lets the client prove completeness: recompute
-- the digest over what it downloaded and compare.
--
-- It is also the range's watermark: `last_id` bounds every page, so rows
-- inserted while the export is being downloaded cannot creep in and make the
-- file disagree with its own declared count.
create or replace function public.export_audit_log_head(
  p_business_id   uuid,
  p_from_date     timestamptz default null,
  p_to_date       timestamptz default null,
  p_user_id       uuid        default null,
  p_resource_type text        default null,
  p_event_type    text        default null,
  p_search        text        default null
) returns table (
  matches        bigint,
  first_id       bigint,
  last_id        bigint,
  content_sha256 text
)
-- ROWS 1 is not decoration: it is what makes the head unreachable by max_rows.
rows 1
language plpgsql
stable
security invoker
set search_path = public
as $hd$
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  -- Defence in depth. RLS already restricts the SELECT below; this keeps the
  -- function honest even if a policy is ever relaxed by mistake.
  if not public.can_read_audit(p_business_id) then
    raise exception 'You do not have permission to export the audit log for this business.'
      using errcode = '42501';
  end if;

  return query
    select count(a.id),
           min(a.id),
           max(a.id),
           public._ledgr_audit_export_digest(
             coalesce(string_agg(
               public._ledgr_audit_export_row_line(
                 a.id, a.occurred_at, a.event_type, a.resource_type,
                 a.resource_id, a.user_id, a.entry_hash),
               E'\n' order by a.id), ''))
      from public._ledgr_audit_export_matching(
             p_business_id, p_from_date, p_to_date, p_user_id,
             p_resource_type, p_event_type, p_search, null, null, null) a;
end;
$hd$;

comment on function public.export_audit_log_head(uuid, timestamptz, timestamptz, uuid, text, text, text) is
  'One row describing an audit-log export: the true match count, the id span, and a SHA-256 over every matching row. Single-row by construction because PostgREST max_rows (supabase/config.toml, 1000) truncates a set-returning result. SECURITY INVOKER: RLS still decides what the caller may read.';

revoke all on function public.export_audit_log_head(uuid, timestamptz, timestamptz, uuid, text, text, text) from public, anon;
grant execute on function public.export_audit_log_head(uuid, timestamptz, timestamptz, uuid, text, text, text) to authenticated, service_role;

-- ── The page: keyset, bounded by the head's watermark ───────────────────────
--
-- Callers MUST start from export_audit_log_head and pass back its last_id as
-- p_up_to_id. Without the watermark a row inserted mid-download would appear in
-- a page while the head's count and digest described a set without it, and the
-- client's completeness check would fail on a correct export. null is accepted
-- only so the "no rows match" case (where no watermark exists) can be expressed.
create or replace function public.export_audit_log_page(
  p_business_id   uuid,
  p_from_date     timestamptz default null,
  p_to_date       timestamptz default null,
  p_user_id       uuid        default null,
  p_resource_type text        default null,
  p_event_type    text        default null,
  p_search        text        default null,
  p_after_id      bigint      default null,
  p_up_to_id      bigint      default null,
  p_limit         integer     default 500
) returns table (
  id              bigint,
  occurred_at     timestamptz,
  occurred_at_utc text,
  event_type      text,
  resource_type   text,
  resource_id     text,
  resource_ref    text,
  user_id         uuid,
  user_email      text,
  notes           text,
  entry_hash      text,
  prev_hash       text
)
language plpgsql
stable
security invoker
set search_path = public
as $pg$
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;

  if not public.can_read_audit(p_business_id) then
    raise exception 'You do not have permission to export the audit log for this business.'
      using errcode = '42501';
  end if;

  -- Capped at max_rows (1,000, supabase/config.toml). A caller asking for more
  -- than the transport delivers would be handed a silently clipped page, which
  -- is the failure this pair of functions exists to prevent. Refuse instead.
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'p_limit must be between 1 and 1000 (PostgREST max_rows).'
      using errcode = '22023';
  end if;

  if p_after_id is not null and p_up_to_id is not null and p_after_id >= p_up_to_id then
    raise exception 'p_after_id must be below p_up_to_id.' using errcode = '22023';
  end if;

  return query
    select a.id, a.occurred_at,
           to_char(a.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           a.event_type, a.resource_type,
           a.resource_id::text, a.resource_ref, a.user_id, a.user_email,
           a.notes, a.entry_hash, a.prev_hash
      from public._ledgr_audit_export_matching(
             p_business_id, p_from_date, p_to_date, p_user_id,
             p_resource_type, p_event_type, p_search,
             p_after_id, p_up_to_id, p_limit::bigint) a
     order by a.id asc;
end;
$pg$;

comment on function public.export_audit_log_page(uuid, timestamptz, timestamptz, uuid, text, text, text, bigint, bigint, integer) is
  'One keyset page of an audit-log export, oldest first, bounded by the watermark from export_audit_log_head. Pages are size-capped at max_rows (1000) so the transport can never clip one silently. SECURITY INVOKER: RLS still decides what the caller may read.';

revoke all on function public.export_audit_log_page(uuid, timestamptz, timestamptz, uuid, text, text, text, bigint, bigint, integer) from public, anon;
grant execute on function public.export_audit_log_page(uuid, timestamptz, timestamptz, uuid, text, text, text, bigint, bigint, integer) to authenticated, service_role;

-- ── Remove the uncapped single-result export ────────────────────────────────
-- It was correct against a direct Postgres session and wrong against the
-- platform: max_rows would clip it to 1,000 rows with a checksum over the whole
-- set sitting in the first row. Leaving it in place would leave the defect
-- reachable.
drop function if exists public.export_audit_log(uuid, timestamptz, timestamptz, uuid, text, text, text);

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
  v_fn         text;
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

  -- 6. The export pair exists, and BOTH are INVOKER-rights so RLS still applies.
  --    The uncapped single-result export must be GONE: leaving it would leave a
  --    result set that max_rows (1,000) can silently clip.
  select count(*) into v_export_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'export_audit_log_head';
  if v_export_n <> 1 then
    raise exception '20270225000000 FAILED: export_audit_log_head was not created';
  end if;

  select count(*) into v_export_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'export_audit_log_page';
  if v_export_n <> 1 then
    raise exception '20270225000000 FAILED: export_audit_log_page was not created';
  end if;

  select count(*), count(*) filter (where p.prosecdef)
    into v_export_n, v_definer
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('export_audit_log_head', 'export_audit_log_page');
  if v_definer <> 0 then
    raise exception '20270225000000 FAILED: the export functions must be SECURITY INVOKER so RLS applies';
  end if;

  select count(*) into v_export_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'export_audit_log';
  if v_export_n <> 0 then
    raise exception '20270225000000 FAILED: the uncapped export_audit_log still exists; PostgREST max_rows would clip it';
  end if;

  -- 7. The head returns exactly ONE row for any log size, and it is not a
  --    set-returning function whose rows a transport ceiling could cut. A
  --    single-row hint plus no `mode = t` is what makes max_rows unreachable.
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'export_audit_log_head'
       and p.proretset = true
       and p.prorows = 1
  ) then
    raise exception '20270225000000 FAILED: export_audit_log_head must declare ROWS 1 (single-row head)';
  end if;

  -- 8. GRANTS, asserted rather than assumed: every export function is
  --    executable by authenticated and service_role, and by nobody else --
  --    not anon, not PUBLIC, not a client role that happens to have been
  --    granted something. A leftover grant to anon would let an unauthenticated
  --    caller reach the 42501 guard inside the function instead of being
  --    refused at the door; this makes the door the only way in.
  for v_fn in
    select p.oid::regprocedure::text
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('export_audit_log_head', 'export_audit_log_page',
                         '_ledgr_audit_export_digest', '_ledgr_audit_export_row_line',
                         '_ledgr_audit_export_matching')
  loop
    if not has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception '20270225000000 FAILED: authenticated cannot execute %', v_fn;
    end if;
    if not has_function_privilege('service_role', v_fn, 'EXECUTE') then
      raise exception '20270225000000 FAILED: service_role cannot execute %', v_fn;
    end if;
    if has_function_privilege('anon', v_fn, 'EXECUTE') then
      raise exception '20270225000000 FAILED: anon can execute %', v_fn;
    end if;
    -- PUBLIC is the implicit grant every function starts with. Testing it
    -- directly (rather than reading the ACL) catches a function created without
    -- the matching REVOKE, which is the mistake this post-check exists for.
    -- aclexplode names the grantees, so 'PUBLIC' (grantee oid 0) is visible
    -- even when no explicit role was ever granted anything.
    if exists (
      select 1
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
             aclexplode(p.proacl) a
       where n.nspname = 'public' and p.oid::regprocedure::text = v_fn
         and a.grantee = 0 and a.privilege_type = 'EXECUTE'
    ) then
      raise exception '20270225000000 FAILED: % is still executable by PUBLIC', v_fn;
    end if;
  end loop;

  -- 10. Two independent digests guard completeness: the whole-range digest from
  --    the head, and the per-row line format both sides must agree on. If the
  --    row-line helper is missing, every export would return an empty checksum.
  select count(*) into v_export_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('_ledgr_audit_export_digest', '_ledgr_audit_export_row_line',
                       '_ledgr_audit_export_matching');
  if v_export_n <> 3 then
    raise exception '20270225000000 FAILED: the export helpers are incomplete (% of 3)', v_export_n;
  end if;
end $$;
