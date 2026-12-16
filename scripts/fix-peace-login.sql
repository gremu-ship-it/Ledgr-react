-- ============================================================================
-- Grant user@example.com supervisor access to the two Customer Org businesses.
--
-- HOW TO RUN
--   Supabase Dashboard > SQL Editor > New query > paste this file > Run.
--   (The SQL editor runs as service role, which is what these functions need.)
--
-- PREREQUISITE
--   Migrations 20260728000003 and 20260728000004 must be applied first, since
--   they define diagnose_user_login() and set_user_business_access(). Apply via
--   `supabase db push`, or paste those two migrations into the SQL editor and
--   run them once.
--
-- This script is idempotent — safe to run more than once.
-- ============================================================================


-- ── 1. BEFORE: why is he locked out? ────────────────────────────────────────
-- Look at the 'visible_memberships' row. If it says 0 of N are visible, that
-- is the login failure: he authenticates fine, then has no business to enter.
select * from diagnose_user_login('user@example.com');


-- ── 2. Grant supervisor on both Customer Org businesses ─────────────────────
-- Additive: this does NOT touch any other membership he may have.
-- If you want him restricted to ONLY these two, add  p_revoke_others => true
-- (that variant still refuses to leave him with zero businesses).
select * from set_user_business_access(
  'user@example.com',
  array[
    '00000000-0000-4000-8000-000000000002',  -- Customer Org B
    '00000000-0000-4000-8000-000000000001'   -- Customer Org A
  ]::uuid[],
  'supervisor'
);


-- ── 3. Make sure his email is confirmed ─────────────────────────────────────
-- Dashboard-created users are only auto-confirmed if "Auto Confirm User" was
-- ticked. Without this, signInWithPassword returns "Email not confirmed" and
-- the app shows "Your email address is not yet verified" — a real login block,
-- separate from the membership problem above. No-op if already confirmed.
update auth.users
   set email_confirmed_at = coalesce(email_confirmed_at, now())
 where lower(email) = 'user@example.com';


-- ── 4. AFTER: confirm the fix ───────────────────────────────────────────────
-- Expect: email_confirmed = OK, and visible_memberships = 2 of 2, listing
-- Customer Org B and Customer Org A, both role=supervisor, both status OK.
select * from diagnose_user_login('user@example.com');


-- ============================================================================
-- WHAT HE SHOULD SEE AFTER THIS
--   - Signs in and lands on /dashboard (supervisor's home path).
--   - A business switcher in the header with both Customer Org businesses; the first
--     one is auto-selected.
--   - Supervisor can read, create and edit records and export, but cannot
--     delete, manage users, or manage billing. /payroll and /reports are
--     hidden and redirect to /dashboard. That is by design in
--     src/hooks/usePermissions.ts — if he needs reports, use a role such as
--     'admin' or 'board_member' instead, or adjust the supervisor rules.
--
-- NOTE ON THE OTHER MIGRATION
--   20260728000001's legacy assignment RPC is now DROPPED by
--   migration 20260728000004. It hardcoded
--   00000000-0000-4000-8000-000000000003 as a "blocked business" when that
--   UUID is actually this user's auth ID, and it deactivated every membership
--   outside the two Customer Org businesses. set_user_business_access() used above is
--   its safe replacement: additive by default, and it will not leave anyone
--   with zero businesses.
-- ============================================================================
