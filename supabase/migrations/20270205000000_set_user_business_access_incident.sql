-- 20270205000000_set_user_business_access_incident.sql
--
-- INCIDENT 2026-12-06 — unauthenticated provisioning RPC.
--
-- public.set_user_business_access(...) and public.diagnose_user_login(...) are
-- SECURITY DEFINER and owned by postgres (BYPASSRLS). Both were reachable by
-- `anon`, i.e. by anyone holding the publishable key, with no authentication.
--
-- Why the earlier revokes did not hold:
--
--   20260728000003 and 20260728000004 revoked these functions from `public`
--   and from `authenticated`, then granted EXECUTE to `service_role`. They
--   never revoked from `anon`. Supabase's bootstrap sets default privileges
--   that GRANT EXECUTE ON FUNCTIONS TO anon, so every function created in
--   public starts with a DIRECT anon grant. `REVOKE ... FROM PUBLIC` removes
--   the implicit PUBLIC grant; it does not remove a role's own grant. The
--   measured ACL on production was
--     {postgres=X/postgres,anon=X/postgres,service_role=X/postgres}
--   for both functions.
--
-- Impact while open (measured, no writes attempted):
--   * set_user_business_access: INSERT/UPDATE public.business_users as owner.
--     It resolves a target by email or user id and performs no auth.uid()
--     check, so an anonymous caller could create a membership — or promote
--     themselves to `owner` — on any existing business. It also supports
--     p_revoke_others, which deactivates every other membership of the target.
--   * diagnose_user_login: returns a user's email, id, email_confirmed_at,
--     banned_until and the name/id/role of every business they belong to, for
--     any address supplied. Unauthenticated user enumeration.
--
-- The owner revoked anon EXECUTE on both functions on production on
-- 2026-12-06 (recorded in authorization.md). Section 1 makes the repository
-- the source of that state. Sections 2-3 add a caller guard so the functions
-- remain closed even if the grant is re-created, and so a signed-in
-- non-admin cannot reach them either.
--
-- Body provenance: the function bodies below are the production bodies
-- verbatim (md5 3fb8e8d63cd70782e7fb986dd6d9135e / 4315 chars and
-- d1236a44ec7806d868ff96b060152200 / 3571 chars), with only the caller guard
-- inserted as the first statement. There is no drift to preserve.
--
-- NOT in this migration, by decision: the other eight anon-executable
-- SECURITY DEFINER functions (the _ledgr_* internal RPCs) and the two
-- trigger-only functions. Each is reachable through PUBLIC as well as through
-- a direct anon grant, so a REVOKE ... FROM anon alone would NOT close them;
-- several are invoked by AFTER triggers whose firing role is the writer, which
-- may be anon. They are listed for the designed PR.
--
-- ROLLBACK (restores the pre-incident state exactly — do not run this):
--   ALTER FUNCTION public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN)
--     OWNER TO postgres;
--   ALTER FUNCTION public.diagnose_user_login(TEXT) OWNER TO postgres;
--   GRANT EXECUTE ON FUNCTION public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN)
--     TO anon;   -- reopens the incident; recorded only for completeness
--   GRANT EXECUTE ON FUNCTION public.diagnose_user_login(TEXT) TO anon;
--   -- and re-create both bodies from
--   --   20260728000004_replace_eagle_assign_with_safe_access.sql
--   --   20260728000003_fix_user_business_provisioning.sql
--   -- with the caller-guard block removed.
--
-- Verified locally (tests/database/anon_rpc_incident.test.js):
--   anon EXECUTE refused on both; authenticated non-admin refused on both;
--   service_role still executes both; platform admin still executes both;
--   sign-up, invitation acceptance, login and the partner-host landing work.

-- ---------------------------------------------------------------------------
-- 1. REVOKE the direct anon grant (matches the production action).
-- ---------------------------------------------------------------------------

REVOKE EXECUTE ON FUNCTION public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN)
  FROM anon;
REVOKE EXECUTE ON FUNCTION public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN)
  FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.diagnose_user_login(TEXT) FROM anon;
REVOKE EXECUTE ON FUNCTION public.diagnose_user_login(TEXT) FROM PUBLIC;

-- Post-check: neither function may remain executable by anon. Written against
-- the live catalog rather than the ACL text, so it also catches a grant that
-- arrives through PUBLIC or through a role anon is a member of.
DO $postcheck$
DECLARE
  v_fn TEXT;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.set_user_business_access(text,uuid[],text,boolean)',
    'public.diagnose_user_login(text)'
  ] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '20270205000000 post-check FAILED: anon can still execute %', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '20270205000000 post-check FAILED: service_role lost EXECUTE on %', v_fn;
    END IF;
  END LOOP;
END
$postcheck$;

-- ---------------------------------------------------------------------------
-- 2. set_user_business_access — production body + caller guard.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_user_business_access(
  p_user_email_or_id  TEXT,
  p_business_ids      UUID[],
  p_role              TEXT    DEFAULT 'viewer',
  p_revoke_others     BOOLEAN DEFAULT false
)
RETURNS TABLE (out_business_id UUID, out_business_name TEXT, out_role TEXT, out_action TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_user_id     UUID;
  v_role_enum   user_role;
  v_biz_id      UUID;
  v_invalid     UUID[];
  v_revoked     INT := 0;
BEGIN
  -- Incident 2026-12-06: anon held an explicit EXECUTE grant on this function.
  -- Supabase's default privileges for functions grant EXECUTE to anon on every
  -- function created in public, and the original
  --   REVOKE ALL ... FROM public / FROM authenticated
  -- did not remove that direct anon grant (revoking from PUBLIC does not touch
  -- a role's own grant). The ACL is revoked in section 1 below; this check is
  -- the second layer, so the function stays closed if the grant is ever
  -- re-created, and so a signed-in non-admin cannot reach it either.
  -- session_user, NOT current_user: inside SECURITY DEFINER current_user is the
  -- function owner (postgres), so a current_user test would always pass.
  -- auth.role() rather than reading request.jwt.claim.role directly: on this
  -- project auth.role() itself prefers the request.jwt.claim.role GUC and falls
  -- back to request.jwt.claims JSON, and the GoTrue/Gotrue-compat layer sets
  -- the claims JSON for some connection modes. Reading the GUC directly would
  -- miss those and treat a service-role call as unauthorised.
  IF session_user <> 'postgres'
     AND coalesce(auth.role(), '') <> 'service_role'
     AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'set_user_business_access is restricted to the service role or a platform admin.';
  END IF;
  IF p_business_ids IS NULL OR array_length(p_business_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'p_business_ids must contain at least one business id.';
  END IF;

  -- Validate the role against the live enum, and list the real options on
  -- failure rather than the stale hardcoded list the old function printed.
  BEGIN
    v_role_enum := p_role::user_role;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Invalid role "%". Valid roles: %',
      p_role,
      (SELECT string_agg(e.enumlabel, ', ' ORDER BY e.enumsortorder)
         FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'user_role');
  END;

  -- Resolve the user by UUID or email.
  IF p_user_email_or_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO v_user_id FROM auth.users WHERE id = p_user_email_or_id::UUID;
  ELSE
    SELECT id INTO v_user_id FROM auth.users
     WHERE LOWER(email) = LOWER(TRIM(p_user_email_or_id));
  END IF;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'User "%" was not found in auth.users.', p_user_email_or_id;
  END IF;

  -- Reject the whole call if ANY target business is missing/inactive/deleted.
  -- The app filters those out, so a membership pointing at one would be
  -- invisible and would look like the grant silently failed.
  SELECT array_agg(t.id) INTO v_invalid
    FROM unnest(p_business_ids) AS t(id)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.businesses b
      WHERE b.id = t.id AND b.is_active = true AND b.deleted_at IS NULL
   );

  IF v_invalid IS NOT NULL THEN
    RAISE EXCEPTION
      'These business ids do not exist, are inactive, or are soft-deleted: %. '
      'No changes were made.', v_invalid;
  END IF;

  -- Grant/reactivate each target business first, so the revoke step below can
  -- never transiently leave the user with nothing.
  FOREACH v_biz_id IN ARRAY p_business_ids LOOP
    RETURN QUERY
    WITH prior AS (
      SELECT bu.id, bu.is_active
        FROM public.business_users bu
       WHERE bu.business_id = v_biz_id AND bu.user_id = v_user_id
    ),
    upsert AS (
      INSERT INTO public.business_users (
        business_id, user_id, role, is_active, accepted_at, created_at, updated_at
      )
      VALUES (v_biz_id, v_user_id, v_role_enum, true, now(), now(), now())
      ON CONFLICT (business_id, user_id) DO UPDATE
        SET role        = EXCLUDED.role,
            is_active   = true,
            -- Preserve the original acceptance timestamp; the old function
            -- left it untouched on conflict, so rows reactivated after an
            -- invite could keep a NULL accepted_at.
            accepted_at = COALESCE(business_users.accepted_at, now()),
            updated_at  = now()
      RETURNING business_id
    )
    SELECT
      v_biz_id,
      b.name::TEXT,
      p_role::TEXT,
      (CASE
         WHEN NOT EXISTS (SELECT 1 FROM prior)          THEN 'created'
         WHEN (SELECT p.is_active FROM prior p)         THEN 'updated'
         ELSE 'reactivated'
       END)::TEXT
    FROM upsert u
    JOIN public.businesses b ON b.id = u.business_id;
  END LOOP;

  -- Opt-in exclusivity. Only reachable once the grants above have succeeded.
  IF p_revoke_others THEN
    UPDATE public.business_users
       SET is_active = false, updated_at = now()
     WHERE user_id = v_user_id
       AND NOT (business_id = ANY (p_business_ids))
       AND is_active = true;
    GET DIAGNOSTICS v_revoked = ROW_COUNT;

    -- Belt and braces: verify the user still has somewhere to land. If not,
    -- abort the whole transaction rather than lock them out.
    IF NOT EXISTS (
      SELECT 1
        FROM public.business_users bu
        JOIN public.businesses b ON b.id = bu.business_id
       WHERE bu.user_id = v_user_id
         AND bu.is_active = true
         AND b.is_active = true
         AND b.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION
        'Aborted: revoking other memberships would leave user % with no '
        'visible business, locking them out of the app.', p_user_email_or_id;
    END IF;

    RAISE NOTICE 'Deactivated % other membership(s) for %.',
      v_revoked, p_user_email_or_id;
  END IF;
END;
$$;

-- Re-assert the ACL: CREATE OR REPLACE does not touch the ACL, but making the
-- intent explicit keeps this file safe to copy without the earlier revoke.
REVOKE EXECUTE ON FUNCTION public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN)
  FROM anon, PUBLIC, authenticated;
GRANT  EXECUTE ON FUNCTION public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN)
  TO service_role;

COMMENT ON FUNCTION public.set_user_business_access(TEXT, UUID[], TEXT, BOOLEAN) IS
  'Trusted provisioning RPC. service_role or platform admin only (guarded in body, '
  'EXECUTE revoked from anon/PUBLIC/authenticated) after the 2026-12-06 incident.';

-- ---------------------------------------------------------------------------
-- 3. diagnose_user_login — production body + caller guard.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.diagnose_user_login(p_user_email_or_id TEXT)
RETURNS TABLE (check_name TEXT, status TEXT, detail TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_user_id       UUID;
  v_email         TEXT;
  v_confirmed_at  TIMESTAMPTZ;
  v_banned_until  TIMESTAMPTZ;
  v_visible_count INT;
  v_total_count   INT;
BEGIN
  -- Incident 2026-12-06: anon held an explicit EXECUTE grant on this function.
  -- Supabase's default privileges for functions grant EXECUTE to anon on every
  -- function created in public, and the original
  --   REVOKE ALL ... FROM public / FROM authenticated
  -- did not remove that direct anon grant (revoking from PUBLIC does not touch
  -- a role's own grant). The ACL is revoked in section 1 below; this check is
  -- the second layer, so the function stays closed if the grant is ever
  -- re-created, and so a signed-in non-admin cannot reach it either.
  -- session_user, NOT current_user: inside SECURITY DEFINER current_user is the
  -- function owner (postgres), so a current_user test would always pass.
  -- auth.role() rather than reading request.jwt.claim.role directly: on this
  -- project auth.role() itself prefers the request.jwt.claim.role GUC and falls
  -- back to request.jwt.claims JSON, and the GoTrue/Gotrue-compat layer sets
  -- the claims JSON for some connection modes. Reading the GUC directly would
  -- miss those and treat a service-role call as unauthorised.
  IF session_user <> 'postgres'
     AND coalesce(auth.role(), '') <> 'service_role'
     AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'diagnose_user_login is restricted to the service role or a platform admin.';
  END IF;
  IF p_user_email_or_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id, email, email_confirmed_at, banned_until
      INTO v_user_id, v_email, v_confirmed_at, v_banned_until
      FROM auth.users WHERE id = p_user_email_or_id::UUID;
  ELSE
    SELECT id, email, email_confirmed_at, banned_until
      INTO v_user_id, v_email, v_confirmed_at, v_banned_until
      FROM auth.users WHERE LOWER(email) = LOWER(TRIM(p_user_email_or_id));
  END IF;

  IF v_user_id IS NULL THEN
    RETURN QUERY SELECT
      'auth.users'::TEXT, 'FAIL'::TEXT,
      format('No user matches "%s".', p_user_email_or_id);
    RETURN;
  END IF;

  RETURN QUERY SELECT
    'auth.users'::TEXT, 'OK'::TEXT,
    format('Found %s (%s).', v_email, v_user_id);

  -- Supabase rejects signInWithPassword with "Email not confirmed" when a
  -- dashboard-created user was never marked confirmed.
  RETURN QUERY SELECT
    'email_confirmed'::TEXT,
    (CASE WHEN v_confirmed_at IS NOT NULL THEN 'OK' ELSE 'FAIL' END)::TEXT,
    (CASE WHEN v_confirmed_at IS NOT NULL
          THEN format('Confirmed at %s.', v_confirmed_at)
          ELSE 'NOT confirmed — login fails with "Email not confirmed". '
               'Tick "Auto Confirm User" in the dashboard, or run: '
               'update auth.users set email_confirmed_at = now() where id = ''' || v_user_id || ''';'
     END)::TEXT;

  RETURN QUERY SELECT
    'not_banned'::TEXT,
    (CASE WHEN v_banned_until IS NULL OR v_banned_until < now() THEN 'OK' ELSE 'FAIL' END)::TEXT,
    COALESCE('Banned until ' || v_banned_until, 'Not banned.')::TEXT;

  RETURN QUERY SELECT
    'user_profiles'::TEXT,
    (CASE WHEN EXISTS (SELECT 1 FROM public.user_profiles WHERE id = v_user_id)
          THEN 'OK' ELSE 'WARN' END)::TEXT,
    (CASE WHEN EXISTS (SELECT 1 FROM public.user_profiles WHERE id = v_user_id)
          THEN 'Profile row present.'
          ELSE 'No user_profiles row. Not fatal, but name/language/admin flags '
               'will be empty. grant_user_business_access() creates one.'
     END)::TEXT;

  SELECT count(*) INTO v_total_count
    FROM public.business_users WHERE user_id = v_user_id;

  -- This predicate is the exact one the app uses.
  SELECT count(*) INTO v_visible_count
    FROM public.business_users bu
    JOIN public.businesses b ON b.id = bu.business_id
   WHERE bu.user_id = v_user_id
     AND bu.is_active = true
     AND b.is_active = true
     AND b.deleted_at IS NULL;

  RETURN QUERY SELECT
    'visible_memberships'::TEXT,
    (CASE WHEN v_visible_count > 0 THEN 'OK' ELSE 'FAIL' END)::TEXT,
    format(
      '%s of %s membership row(s) are visible to the app. %s',
      v_visible_count, v_total_count,
      CASE WHEN v_visible_count = 0
           THEN 'User signs in but is redirected to /create-business. '
                'Fix with grant_user_business_access().'
           ELSE '' END
    );

  RETURN QUERY
    SELECT
      'membership'::TEXT,
      (CASE WHEN bu.is_active AND b.is_active AND b.deleted_at IS NULL
            THEN 'OK' ELSE 'HIDDEN' END)::TEXT,
      format(
        'business=%s (%s) role=%s bu.is_active=%s b.is_active=%s b.deleted_at=%s',
        b.name, b.id, bu.role, bu.is_active, b.is_active,
        COALESCE(b.deleted_at::TEXT, 'null')
      )
    FROM public.business_users bu
    JOIN public.businesses b ON b.id = bu.business_id
   WHERE bu.user_id = v_user_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.diagnose_user_login(TEXT)
  FROM anon, PUBLIC, authenticated;
GRANT  EXECUTE ON FUNCTION public.diagnose_user_login(TEXT) TO service_role;

COMMENT ON FUNCTION public.diagnose_user_login(TEXT) IS
  'Service-role login diagnostics. service_role or platform admin only (guarded in '
  'body, EXECUTE revoked from anon/PUBLIC/authenticated) after the 2026-12-06 incident.';

-- ---------------------------------------------------------------------------
-- 4. Latent hygiene, carried along deliberately: anon SELECT on two views.
--    Both are already security_invoker (20260815000002), and anon holds no
--    SELECT on their base tables, so this grant cannot reach a row today —
--    measured: `set local role anon; select count(*) from v_ar_ageing` fails
--    with 42501 on public.invoices. Revoked so the grant cannot become live if
--    a base table is ever granted to anon.
-- ---------------------------------------------------------------------------

DO $views$
DECLARE
  v_view TEXT;
BEGIN
  FOREACH v_view IN ARRAY ARRAY['v_ar_ageing', 'v_trial_balance'] LOOP
    IF to_regclass(format('public.%I', v_view)) IS NULL THEN
      RAISE NOTICE '20270205000000: public.% absent; anon revoke skipped', v_view;
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, PUBLIC', v_view);
    IF has_table_privilege('anon', format('public.%I', v_view), 'SELECT') THEN
      RAISE EXCEPTION '20270205000000 post-check FAILED: anon can still select public.%', v_view;
    END IF;
    IF NOT has_table_privilege('authenticated', format('public.%I', v_view), 'SELECT') THEN
      RAISE NOTICE '20270205000000: authenticated has no SELECT on public.% (grant-free database; nothing to preserve)', v_view;
    END IF;
  END LOOP;
END
$views$;
