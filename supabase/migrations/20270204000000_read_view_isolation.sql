-- ============================================================================
-- 20270204000000 — read-view isolation for business_members, v_asset_register,
--                  v_reorder_alerts
-- ============================================================================
--
-- WHAT THIS CHANGES
--   Three views in the public schema were created without SECURITY INVOKER, so
--   they executed with their owner's rights (postgres, BYPASSRLS) and RLS on
--   their underlying tables was never applied. Every statement below is
--   wrapped so it does nothing when its view is absent.
--
--   1. REVOKE ALL ... FROM anon, PUBLIC on all three views.
--   2. REVOKE INSERT, UPDATE, DELETE, TRUNCATE ... FROM authenticated on
--      business_members only. That view projects a single base table and is
--      auto-updatable, so a write grant on it is a write path into
--      public.business_users that runs as the view owner: RLS is not applied
--      and public.r01_guard_membership_write() takes its owner early-return,
--      so neither the policies nor the membership guard can see the caller.
--      The other two views are multi-relation/LEFT JOIN projections and are
--      not auto-updatable; their write grants are inert and are left alone so
--      this migration stays inside its stated scope.
--   3. ALTER VIEW ... SET (security_invoker = true) on all three views.
--
-- VERDICT EVIDENCE (measured read-only against production, 2026-12-06)
--   * Every underlying table has RLS enabled, authenticated holds SELECT on it,
--     and carries a member-read policy:
--       business_members  -> business_users (bu_select, Users can read own
--                            memberships, business_users_member_read,
--                            business_users_platform_admin_read,
--                            business_users_accept_invitation)
--       v_asset_register  -> fixed_assets, asset_categories, branches,
--                            departments (*_member_read + *_platform_admin_read)
--       v_reorder_alerts  -> inventory_balances, products, inventory_locations
--                            (*_member_read + *_platform_admin_read)
--   * No policy on business_users references business_members, and every
--     policy predicate that needs membership goes through a SECURITY DEFINER
--     helper (is_business_member, user_has_role, can_admin_business_data,
--     is_platform_admin). No self-reference, so business_members cannot
--     recurse under RLS.
--   * No view references any of the three, and only _mfg_wo_actor /
--     _mfg_wo_writer (both SECURITY DEFINER, owner postgres, search_path
--     pinned) read business_members. Definer routes keep working unchanged.
--
-- SCOPE
--   v_ar_ageing, v_trial_balance, the function EXECUTE revokes, and any
--   default-privilege change are deliberately NOT in this file.
--
-- IDEMPOTENT / REPLAYABLE
--   REVOKE of a privilege that is not held is a no-op, ALTER VIEW ... SET
--   (security_invoker = true) re-applies cleanly, and to_regclass() guards the
--   absent case. Re-running this file changes nothing.
-- ============================================================================

-- ────────────────────────────────────────────────────────────────────────────
-- 1. anon and PUBLIC lose all access to the three views.
-- ────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v text;
  views text[] := ARRAY['business_members', 'v_asset_register', 'v_reorder_alerts'];
BEGIN
  FOREACH v IN ARRAY views LOOP
    IF to_regclass(format('public.%I', v)) IS NULL THEN
      RAISE NOTICE '20270204000000: public.% absent; revoke skipped', v;
      CONTINUE;
    END IF;

    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, PUBLIC', v);
  END LOOP;
END
$$;

-- ────────────────────────────────────────────────────────────────────────────
-- 2. business_members stops being a write path for signed-in callers.
-- ────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_had_select boolean;
BEGIN
  IF to_regclass('public.business_members') IS NULL THEN
    RAISE NOTICE '20270204000000: public.business_members absent; write revoke skipped';
    RETURN;
  END IF;

  -- Recorded BEFORE the revoke so the check below holds on every database:
  -- the hosted project grants SELECT here through its public-schema default
  -- privileges, while a fresh local database deliberately grants nothing.
  v_had_select := has_table_privilege('authenticated', 'public.business_members', 'SELECT');

  REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.business_members FROM authenticated;

  -- Post-apply check: the four write privileges must be gone.
  IF has_table_privilege('authenticated', 'public.business_members', 'INSERT')
     OR has_table_privilege('authenticated', 'public.business_members', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.business_members', 'DELETE')
     OR has_table_privilege('authenticated', 'public.business_members', 'TRUNCATE') THEN
    RAISE EXCEPTION
      '20270204000000 post-check FAILED: authenticated still holds a write privilege on public.business_members';
  END IF;

  -- ...and the read privilege must be exactly as this revoke found it.
  IF has_table_privilege('authenticated', 'public.business_members', 'SELECT') <> v_had_select THEN
    RAISE EXCEPTION
      '20270204000000 post-check FAILED: authenticated SELECT on public.business_members changed';
  END IF;
END
$$;

-- ────────────────────────────────────────────────────────────────────────────
-- 3. The three views run with the caller's rights, so RLS applies.
-- ────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v text;
  views text[] := ARRAY['business_members', 'v_asset_register', 'v_reorder_alerts'];
BEGIN
  FOREACH v IN ARRAY views LOOP
    IF to_regclass(format('public.%I', v)) IS NULL THEN
      RAISE NOTICE '20270204000000: public.% absent; security_invoker skipped', v;
      CONTINUE;
    END IF;

    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', v);

    IF NOT EXISTS (
      SELECT 1
        FROM pg_class c
       WHERE c.oid = to_regclass(format('public.%I', v))
         AND 'security_invoker=true' = ANY (coalesce(c.reloptions, ARRAY[]::text[]))
    ) THEN
      RAISE EXCEPTION '20270204000000 post-check FAILED: public.% is not security_invoker', v;
    END IF;
  END LOOP;
END
$$;

-- ============================================================================
-- ROLLBACK (manual, reviewed, not run by the deploy)
-- ============================================================================
-- Restores the state measured on production immediately before this migration
-- was applied: no anon/PUBLIC grants on any of the three views,
-- authenticated holding SELECT REFERENCES TRIGGER MAINTAIN on
-- business_members (its write privileges were removed separately and are NOT
-- restored here), authenticated holding SELECT INSERT UPDATE DELETE
-- REFERENCES TRIGGER on the other two, and no security_invoker on any of them.
--
-- ALTER VIEW public.business_members   RESET (security_invoker);
-- ALTER VIEW public.v_asset_register   RESET (security_invoker);
-- ALTER VIEW public.v_reorder_alerts   RESET (security_invoker);
--
-- GRANT SELECT, REFERENCES, TRIGGER, MAINTAIN ON TABLE public.business_members TO authenticated;
-- GRANT SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRIGGER
--   ON TABLE public.v_asset_register, public.v_reorder_alerts TO authenticated;
--
-- anon and PUBLIC held nothing on these three views at apply time, so there is
-- nothing to hand back for them. Note that an unqualified
-- `GRANT ... ON ... TO public` would also re-grant to anon through its PUBLIC
-- membership: the rollback above names `authenticated` only, on purpose.
-- ============================================================================
