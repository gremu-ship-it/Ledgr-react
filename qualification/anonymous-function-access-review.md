# Anonymous function access — preliminary review

**Status: incomplete; not an executable allowlist or an approved deployment.** The principal approved anonymous function access to be denied by default, with a prepared-only migration and rollback. No production mutation has been performed. The complete app and Edge dependency review, exact-signature allowlist, effective ACL preservation, rollback and browser verification are not yet complete.

## Code evidence collected

| Flow | Evidence | Implication for a PostgreSQL `anon` allowlist |
| --- | --- | --- |
| Sign-up | `src/pages/RegisterPage.tsx` calls `supabase.auth.signUp`. | GoTrue API, not itself a public-schema RPC; downstream auth hooks and runtime behaviour still need verification. |
| Login | `src/pages/LoginPage.tsx` calls `supabase.auth.signInWithPassword`. | GoTrue API, not itself a public-schema RPC; browser flow still needs verification. |
| Password recovery | `src/pages/auth/ForgotPasswordPage.tsx` calls `supabase.auth.resetPasswordForEmail`. | GoTrue API, not itself a public-schema RPC; recovery hooks still need verification. |
| Invitation | `src/pages/AcceptInvitationPage.tsx` invokes `accept-invite-link` and falls back to `accept_invitation`. `src/App.tsx` places that route outside the public-only route group. The Edge handler requires a user session and uses the caller JWT for its legacy RPC. `20260926000002_r01_acceptance_current_authority.sql` revokes the RPC from anon and grants it to authenticated/service role. | The direct RPC exists, but evidence so far indicates authenticated execution, not a demonstrated need to grant anon. Verify the browser flow and exact deployed signature. |
| Invoice open | `supabase/functions/invoice-open/index.ts` uses a service-role client and a tracking secret. | Do not infer this Edge Function requires a public-schema anon RPC grant. Verify the full public invoice flow. |
| Edge caller using anon API key | `supabase/functions/ai-chat/index.ts` uses `SUPABASE_ANON_KEY` with the caller's `Authorization` header and calls `ai_context`. | API key alone does not establish the PostgreSQL role: a valid user JWT makes this an authenticated call. Preserve authenticated execute and verify failure behaviour; do not assume it needs anon DB execute. |

This is an initial survey, not proof that there are no other pre-auth calls, implicit hooks, or deployed-only clients.

## Six identifier-taking helpers

Read-only production catalog inspection found authenticated EXECUTE and SECURITY DEFINER on `is_platform_admin(uuid)`, `is_partner_admin(uuid,uuid)`, `is_partner_manager(uuid,uuid)`, `_ledgr_pos_actor_name(uuid)`, `business_partner_id(uuid)`, and `current_partner_ids(uuid)`. Their reviewed bodies accept supplied identifiers without checking that the supplied subject is the caller or in the caller's authorised scope. An authenticated caller can therefore query another subject's admin/partner status, name, or partner identifiers if the relevant identifiers are known. No customer-identifier call was made.

Proposed separate fix: inventory internal policy/command dependencies first; move unbound primitives to a private schema with no API grants, expose only narrowly scoped wrappers that derive the actor from `auth.uid()` and check business/partner authority, and add cross-organisation negative tests plus legitimate workflow tests. Do not merely add `auth.uid()` checks to shared primitives without verifying service/trigger/policy uses.

## Prepared migration safety requirements

Before producing deployable SQL, enumerate exact function signatures and dependencies, preserve effective authenticated access without widening it, include production-only objects and ownership/extension handling, and capture enough per-object grant/default-ACL state for a truthful rollback. PostgreSQL's global default PUBLIC EXECUTE cannot be revoked by a schema-only default-ACL revoke; owner-specific default privileges and cross-schema effects must be considered. The requested browser and full release evidence must pass or be accurately classified before the user applies anything.
