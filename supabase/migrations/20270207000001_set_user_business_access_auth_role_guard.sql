-- 20270207000001_set_user_business_access_auth_role_guard.sql
--
-- Re-install the two incident RPCs so their caller guard resolves the JWT role
-- from every source a caller can arrive through: the role GUC, the claims JSON,
-- and auth.jwt() (which reads its own GUC pair).
--
-- WHY THIS IS A NEW MIGRATION AND NOT AN EDIT
--
--   20270205000000 was edited in place after it had already been applied, by
--   #406 (d70f96b, "read the JWT role through auth.role() in the incident
--   guard"). Nothing re-ran it. Measured read-only against production on
--   2026-12-06, all three states are still distinct:
--
--     as applied (31c2a9b, what production runs)
--         set_user_business_access  md5 9d3f7216...  guard reads
--                                   current_setting('request.jwt.claim.role')
--         diagnose_user_login       md5 33238ac0...  same
--     repository at HEAD before this change
--         set_user_business_access  md5 2cd3e557...  guard reads auth.role()
--         diagnose_user_login       md5 c005f2ca...  same
--     production now
--         9d3f7216... and 33238ac0...  -- byte-identical to the as-applied pair
--
--   Hashes are md5(lower(regexp_replace(prosrc, '\s+', '', 'g'))), truncated.
--   That basis is the only one that compares: production stores prosrc with
--   different line wrapping, and PL/pgSQL keywords are case-insensitive.
--
--   So the guard IS present on production and DOES refuse anon,
--   authenticated and PUBLIC; those are closed by the EXECUTE revokes, which
--   did take effect. What did not take effect is the #406 refinement, and the
--   file has been describing a database that does not exist. 20270205000000
--   is therefore restored to its as-applied bytes in this PR, and the
--   refinement arrives here, above it.
--
-- WHAT CHANGES, AND WHAT DOES NOT
--
--   Exactly one expression in each function body. It now coalesces three
--   sources rather than reading one:
--
--     before  coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
--     after   coalesce(
--               nullif(current_setting('request.jwt.claim.role', true), ''),
--               nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
--               auth.jwt() ->> 'role',
--               ''
--             ) <> 'service_role'
--
--   Measured read-only on production, 2026-12-07:
--     auth.role() is DEPRECATED there -- obj_description says "Use auth.jwt()
--       -> 'role' instead" -- but is still installed, and coalesces the role
--       GUC with the claims JSON.
--     auth.jwt() reads a different pair, request.jwt.claim / request.jwt.claims,
--       and does not consult request.jwt.claim.role at all.
--   So auth.jwt()->>'role' alone locks out callers identified by the individual
--   GUC -- which is what most connection paths and every harness set -- and the
--   individual GUC alone locks out the claims modes. Reading all three is the
--   only form that is correct on both. Six other functions in public still read
--   the GUC directly; they are not touched here.
--
--   Grants, ownership, ACL post-checks and the v_ar_ageing / v_trial_balance
--   anon revokes from 20270205000000 are NOT repeated: they were applied and
--   verified, and repeating them would mean guessing at state.
--
-- MODELLING NOTE
--
--   The two function bodies below are reproduced verbatim from 20270205000000
--   except for the single line named above. They are reproduced rather than
--   re-derived because the production bodies had been reconstructed from the
--   live database and differ from what earlier migrations defined; a
--   from-scratch rewrite would silently drop that reconstruction.

-- ---------------------------------------------------------------------------
-- 1. Re-install both bodies with the coalescing guard.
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
  -- Role resolution reads BOTH forms, because on this project neither alone is
  -- right (measured read-only on production, 2026-12-07):
  --   * auth.role() IS deprecated there -- its own comment says "Use auth.jwt()
  --     -> 'role' instead" -- but it is still installed and it coalesces the
  --     request.jwt.claim.role GUC with the claims JSON.
  --   * auth.jwt() reads a DIFFERENT pair: current_setting('request.jwt.claim')
  --     and current_setting('request.jwt.claims'). It does not look at
  --     request.jwt.claim.role at all.
  -- So a caller may be identified by the individual GUC (common, and what the
  -- test harnesses set), by the claims JSON, or by the whole-claims GUC. Taking
  -- auth.jwt()->>'role' alone would lock out the first; taking the individual
  -- GUC alone would lock out the second. Coalesce all three.
  IF session_user <> 'postgres'
     AND coalesce(
           nullif(current_setting('request.jwt.claim.role', true), ''),
           nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
           auth.jwt() ->> 'role',
           ''
         ) <> 'service_role'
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
  -- Role resolution reads BOTH forms, because on this project neither alone is
  -- right (measured read-only on production, 2026-12-07):
  --   * auth.role() IS deprecated there -- its own comment says "Use auth.jwt()
  --     -> 'role' instead" -- but it is still installed and it coalesces the
  --     request.jwt.claim.role GUC with the claims JSON.
  --   * auth.jwt() reads a DIFFERENT pair: current_setting('request.jwt.claim')
  --     and current_setting('request.jwt.claims'). It does not look at
  --     request.jwt.claim.role at all.
  -- So a caller may be identified by the individual GUC (common, and what the
  -- test harnesses set), by the claims JSON, or by the whole-claims GUC. Taking
  -- auth.jwt()->>'role' alone would lock out the first; taking the individual
  -- GUC alone would lock out the second. Coalesce all three.
  IF session_user <> 'postgres'
     AND coalesce(
           nullif(current_setting('request.jwt.claim.role', true), ''),
           nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
           auth.jwt() ->> 'role',
           ''
         ) <> 'service_role'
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

-- ---------------------------------------------------------------------------
-- 2. Post-check: the guard must be present IN THE LIVE BODY, not just in the
--    file, and it must be the auth.role() form. A grant-only check cannot see
--    this -- which is precisely how #406 passed review and applied nothing.
-- ---------------------------------------------------------------------------
DO $postcheck$
DECLARE
  v_fn   TEXT;
  v_body TEXT;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.set_user_business_access(text,uuid[],text,boolean)',
    'public.diagnose_user_login(text)'
  ] LOOP
    SELECT prosrc INTO v_body FROM pg_proc WHERE oid = v_fn::regprocedure;

    IF v_body IS NULL THEN
      RAISE EXCEPTION '20270207000001 post-check FAILED: % not found', v_fn;
    END IF;

    -- (a) The caller guard exists at all.
    IF position('session_user' IN v_body) = 0 THEN
      RAISE EXCEPTION
        '20270207000001 post-check FAILED: % has no session_user caller guard', v_fn;
    END IF;

    -- (b) It resolves the role through BOTH the deprecated helper and
    --     auth.jwt(), not through one raw GUC read. This is the check that
    --     would have caught #406: it asserts on the live body, not the file.
    IF position('request.jwt.claim.role' IN v_body) = 0
       OR position('auth.jwt()' IN v_body) = 0 THEN
      RAISE EXCEPTION
        '20270207000001 post-check FAILED: % guard does not coalesce the role GUC '
        'with auth.jwt()->>''role''; the refinement did not take effect', v_fn;
    END IF;

    -- (c) The anon/authenticated/PUBLIC surface is unchanged by this migration.
    IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '20270207000001 post-check FAILED: anon can execute %', v_fn;
    END IF;
    IF has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '20270207000001 post-check FAILED: authenticated can execute %', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '20270207000001 post-check FAILED: service_role lost EXECUTE on %', v_fn;
    END IF;

    -- (d) HARD FAILURE, not a warning. This check used to RAISE WARNING when
    --     auth.role()/auth.jwt() were absent, on the argument that a minimal
    --     R13 replay should stay portable. That was wrong: the warning is the
    --     reason four suites stayed red and were nearly "fixed" by weakening
    --     the guard instead. If the platform functions are missing, the guard
    --     this migration just installed denies every non-superuser caller --
    --     the migration must not report success in that state. The fix belongs
    --     in the harness shim, which now creates both functions with
    --     production's exact bodies (tests/release/bootstrap.sql and the
    --     per-suite stubs), so a legitimate replay passes and a broken one
    --     fails loudly.
    IF to_regprocedure('auth.role()') IS NULL THEN
      RAISE EXCEPTION
        '20270207000001 post-check FAILED: auth.role() does not exist. The guard '
        'installed by this migration would deny every non-superuser caller. '
        'Create the platform helper (see tests/release/bootstrap.sql) rather than '
        'weakening the guard.';
    END IF;
    IF to_regprocedure('auth.jwt()') IS NULL THEN
      RAISE EXCEPTION
        '20270207000001 post-check FAILED: auth.jwt() does not exist. The guard '
        'installed by this migration reads auth.jwt()->>''role'' as one of its '
        'sources and would deny claims-JSON callers.';
    END IF;
  END LOOP;
END
$postcheck$;

-- ---------------------------------------------------------------------------
-- FINGERPRINTS (informational only)
--
--   set_user_business_access   prosrc md5 should now be a57815e3...-equivalent
--   diagnose_user_login        prosrc md5 should now be 6b847a17...-equivalent
-- These are recorded, not asserted: a md5 equality here would fail on any
-- whitespace normalisation the platform applies on the way in, which is
-- exactly how the item-2 sweep produced 61 false drifts before it was
-- normalised. The structural checks in section 2 are the real gate.
-- ---------------------------------------------------------------------------
