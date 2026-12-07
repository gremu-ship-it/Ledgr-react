-- 20270207000000_drop_anon_self_insert_membership_policy.sql
--
-- Remove `bu_insert_self`, an INSERT policy on public.business_users that
-- admits `anon` with no check at all, and confirm the membership INSERT
-- surface is exactly the admin policy the repository defines.
--
-- MEASURED DRIFT (read-only against production, 2026-12-06)
--
--   Production carries 11 policies on public.business_users. Staging carries 5.
--   The 5 are the ones this repository defines
--   (20260815000003_phase8b_rls_policies.sql):
--
--     business_users_member_read          SELECT  roles {public}
--     business_users_platform_admin_read  SELECT  roles {public}
--     business_users_admin_write          INSERT  roles {public}  WITH CHECK can_admin_business_data(business_id)
--     business_users_admin_update         UPDATE  roles {public}
--     business_users_admin_delete         DELETE  roles {public}
--
--   The 6 extra exist only on production, and 4 of them appear nowhere in git
--   history (`git log -S` finds no commit; a repo-wide grep finds no match):
--
--     bu_insert_self        INSERT  roles {anon,authenticated}  WITH CHECK (true)   <-- removed here
--     bu_select             SELECT  roles {public}
--     bu_update             UPDATE  roles {public}
--     bu_delete             DELETE  roles {public}
--     Users can read own memberships   SELECT  roles {public}
--     business_users_accept_invitation SELECT  roles {authenticated}
--
--   `bu_insert_self` is the only one that changes the write surface for anon,
--   so it is the only one scoped into this migration. The other five are
--   recorded above for the policy-drift backlog row and left untouched, so
--   this file stays inside its stated scope.
--
-- WHY DROP RATHER THAN TIGHTEN
--
--   Nothing in the client inserts into public.business_users. Every reference
--   in src/ is a SELECT: BusinessRepository.findMembershipsWithRole,
--   CreateBusinessPage (reload after provisioning), AcceptInvitationPage
--   (reload after acceptance), PosPage, SettingsPage. A repo-wide search for
--   `.insert(` on that table returns nothing.
--
--   Both membership-writing flows go through SECURITY DEFINER functions owned
--   by `postgres` (rolbypassrls = true), so they do not consult RLS at all:
--
--     accept_invitation(text)                 -- edge accept-invite-link fallback
--     accept_invitation_membership(uuid,uuid,jsonb)
--
--   and administrative adds are already covered by business_users_admin_write,
--   whose predicate is can_admin_business_data(business_id). Measured as an
--   authenticated owner, an INSERT for a different user passes RLS and is
--   stopped only by the foreign key to auth.users -- i.e. the admin policy is
--   the policy actually doing the work.
--
--   So there is no legitimate client-side INSERT for `bu_insert_self` to
--   serve. Tightening it to auth.uid() = user_id would still let any
--   signed-in user add themselves to any business they can name, at any role.
--   The correct replacement is to remove it and leave the admin policy as the
--   single INSERT path.
--
-- EXPOSURE WHILE IT STOOD
--
--   It is NOT inert, and the reason it looked inert is worth recording.
--
--   For `anon` it IS inert: anon holds no INSERT privilege on the table
--   (has_table_privilege('anon','public.business_users','INSERT') = false), so
--   the policy could not fire. It becomes live for anon the moment a grant is
--   restored -- and restoring grants is exactly what the anon-table-grant item
--   proposes to touch.
--
--   For `authenticated` the grant is present:
--   has_table_privilege('authenticated','public.business_users','INSERT') =
--   TRUE on production, measured 2026-12-06. `bu_insert_self` names
--   {anon, authenticated} with WITH CHECK (true), and RLS admits an INSERT when
--   ANY applicable INSERT policy's check passes -- it does not AND the checks,
--   and it does not pick the "most specific" policy. So this policy on its own
--   admitted any signed-in user into any business at any role, and
--   business_users_admin_write's can_admin_business_data() predicate was
--   bypassed rather than consulted.
--
--   What actually stopped it was the BEFORE INSERT trigger
--   r01_guard_membership_write() (20260926000000_r01_privileged_write_boundaries),
--   which raises 42501 unless the actor is an active owner/admin of the target
--   business. That trigger is installed on production (verified 2026-12-06:
--   r01_membership_write_guard -> r01_guard_membership_write).
--
--   So the write surface was protected by ONE mechanism, not two, and the
--   policy layer was lying about what it permitted. Removing the policy makes
--   the admin predicate the stated rule and leaves the trigger as defence in
--   depth instead of the only line.
--
-- NOTE ON APPLYING
--
--   This is a new version, so `db push` and the GitHub integration both apply
--   it. It is idempotent: DROP POLICY IF EXISTS is a no-op on staging, where
--   the policy does not exist.

-- ---------------------------------------------------------------------------
-- 1. Remove the anon-reachable, unchecked INSERT policy.
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS bu_insert_self ON public.business_users;

-- ---------------------------------------------------------------------------
-- 2. Post-checks. Fail the migration rather than leave a half state.
-- ---------------------------------------------------------------------------

DO $postcheck$
DECLARE
  v_bad TEXT;
BEGIN
  -- (a) No INSERT policy on business_users may name `anon` explicitly.
  --     Grant-independent: an explicit anon policy is wrong on its face.
  --
  --     Deliberately NOT "or PUBLIC". Every repository migration creates these
  --     policies without a TO clause, which means PUBLIC
  --     (20260815000003_phase8b_rls_policies.sql: business_users_admin_write is
  --     `for insert with check (...)` with no TO). Flagging PUBLIC here would
  --     fail on the repo's own admin policy and this migration could never be
  --     applied anywhere. PUBLIC membership is handled by (b) instead.
  SELECT string_agg(p.polname, ', ' ORDER BY p.polname)
    INTO v_bad
    FROM pg_policy p
   WHERE p.polrelid = 'public.business_users'::regclass
     AND p.polcmd IN ('a', '*')
     AND EXISTS (SELECT 1
                   FROM unnest(p.polroles) ro
                   JOIN pg_roles r ON r.oid = ro
                  WHERE r.rolname = 'anon');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      '20270207000000 post-check FAILED: INSERT policy explicitly names anon: %', v_bad;
  END IF;

  -- (b) No INSERT policy may be REACHABLE by anon. Reachable means: the policy
  --     applies to PUBLIC (empty role array) or to anon, AND anon actually
  --     holds INSERT on the table. Either half alone is harmless; together they
  --     are the exposure this migration exists to remove.
  IF has_table_privilege('anon', 'public.business_users', 'INSERT') THEN
    SELECT string_agg(p.polname, ', ' ORDER BY p.polname)
      INTO v_bad
      FROM pg_policy p
     WHERE p.polrelid = 'public.business_users'::regclass
       AND p.polcmd IN ('a', '*')
       AND (0 = ANY (p.polroles)
            OR EXISTS (SELECT 1
                         FROM unnest(p.polroles) ro
                         JOIN pg_roles r ON r.oid = ro
                        WHERE r.rolname = 'anon'));
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION
        '20270207000000 post-check FAILED: INSERT policy reachable by anon (anon holds INSERT): %', v_bad;
    END IF;
  END IF;

  -- (b) The admin INSERT policy must still exist and still carry its predicate.
  --     Dropping bu_insert_self must not have widened or removed this one.
  SELECT pg_get_expr(p.polwithcheck, p.polrelid)
    INTO v_bad
    FROM pg_policy p
   WHERE p.polrelid = 'public.business_users'::regclass
     AND p.polname = 'business_users_admin_write';
  IF v_bad IS NULL OR v_bad NOT LIKE '%can_admin_business_data%' THEN
    RAISE EXCEPTION
      '20270207000000 post-check FAILED: business_users_admin_write is missing or its predicate changed (%).',
      coalesce(v_bad, 'policy absent');
  END IF;

  -- (c) anon must hold no INSERT privilege on the table.
  IF has_table_privilege('anon', 'public.business_users', 'INSERT') THEN
    RAISE EXCEPTION
      '20270207000000 post-check FAILED: anon holds INSERT on public.business_users.';
  END IF;
END
$postcheck$;
