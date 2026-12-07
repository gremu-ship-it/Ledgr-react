# Backlog

Rows here are decisions waiting on their owner. None of them is authorised work
yet; each records what is known, what the options are, and what evidence would
settle it. Newest first.

---

## B-01 — Six production-only `business_users` policies: adopt or drop?

**Status:** awaiting owner decision. No code change made.
**Opened:** 2026-12-06.
**Raised by:** the anon-exposure work that became `20270207000000`.

### The gap

Production's `public.business_users` carries **11 policies**. Staging carries
**5**. The 5 are the ones this repository defines, in
`20260815000003_phase8b_rls_policies.sql`:

| policy | cmd | roles | predicate |
| --- | --- | --- | --- |
| `business_users_member_read` | SELECT | public | `user_id = auth.uid() OR is_business_member(business_id)` |
| `business_users_platform_admin_read` | SELECT | public | `is_platform_admin(auth.uid())` |
| `business_users_admin_write` | INSERT | public | `can_admin_business_data(business_id)` |
| `business_users_admin_update` | UPDATE | public | `can_admin_business_data(business_id)` both sides |
| `business_users_admin_delete` | DELETE | public | `can_admin_business_data(business_id)` |

The other **6** exist only on the hosted project. Measured read-only from
`pg_policy` on production, 2026-12-06:

| # | policy | cmd | roles | predicate | git history |
| --- | --- | --- | --- | --- | --- |
| 1 | `bu_insert_self` | INSERT | anon, authenticated | `true` | **none** |
| 2 | `bu_select` | SELECT | public | `user_has_role(business_id,'viewer') OR user_id = auth.uid()` | name appears only in comments |
| 3 | `bu_update` | UPDATE | public | `user_has_role(business_id,'owner')` | **none** |
| 4 | `bu_delete` | DELETE | public | `user_has_role(business_id,'owner')` | **none** |
| 5 | `Users can read own memberships` | SELECT | public | `user_id = auth.uid()` | **none** |
| 6 | `business_users_accept_invitation` | SELECT | authenticated | `user_id = auth.uid()` | name appears only in comments |

Policy 1 is dealt with separately: `20270207000000` drops it. It is listed here
only so the count reconciles (11 → 10 after that migration).

"Git history" is `git log -S"<name>" -- supabase/migrations`. Four of the six
have no commit that ever mentioned the name. The other two are named in comments
describing production shape — in `20260728000010` and `20270204000000` — but no
migration creates them. So these are hand-applied or legacy dashboard objects,
not repository history.

### Why this is a decision and not a cleanup

**Adopting** them means writing them into a migration and accepting
`user_has_role(..., 'owner')` as the write predicate on membership. That is
*narrower* than the repo's `can_admin_business_data` (owner **or** admin): policy
3 and 4 would let an owner edit or delete a membership but silently refuse an
admin who is permitted by `business_users_admin_update`. RLS is OR-ed across
policies, so adopting them does not tighten anything — `business_users_admin_*`
already grants the wider access. Adopting them would add nothing except
fidelity to production's current shape.

**Dropping** them means production and staging converge on the 5 repository
policies. Two risks to settle first:

1. **`20270204000000_read_view_isolation.sql` rebuilds `business_members` as a
   `security_invoker` view over `business_users`.** Its header records that reads
   were verified against production carrying all six of these policies, and
   names `bu_select`, `Users can read own memberships` and
   `business_users_accept_invitation` as part of that read surface. That
   verification does *not* prove those three are load-bearing:
   `business_users_member_read` appears to cover the same rows
   (`user_id = auth.uid() OR is_business_member(business_id)` covers both the
   own-row and the member cases). "Appears to" is the reason this is not done.
2. **`bu_update` / `bu_delete` are owner-only.** Dropping them while
   `business_users_admin_update` / `_admin_delete` remain changes nothing at the
   policy level (OR), but it does remove a second, narrower statement of intent
   that someone may be relying on when reading the catalog.

Neither risk is expensive to retire: a replay with the six removed, then the
`business_members` read path and the team-management page driven against it,
answers risk 1 directly. That is a small, self-contained test — it does not need
production access.

### Options for the owner

- **A — Drop all five.** Converge on the repository's 5. Requires the
  `business_members` read-path test above first. Widens nothing: the admin
  policies already grant what the dropped ones grant or less.
- **B — Adopt all five into a migration.** Preserve production's shape
  verbatim. Adds no access, and commits the repo to `user_has_role(...,
  'owner')` on membership writes, which contradicts the documented team
  contract that admins may manage members.
- **C — Adopt only where they are narrower, drop the rest.** Mixed, and the
  worst of both: two policies would express an intent the other two contradict.

**Recommendation: A**, gated on the `business_members` read-path test. Recorded
here; not started.

### What is NOT in question

`bu_insert_self` (policy 1) is not part of this decision. It granted
`{anon, authenticated}` an unchecked INSERT, and `authenticated` **does** hold
INSERT on the table on production, so it was live rather than inert — RLS admits
an INSERT when any INSERT policy passes, so it bypassed
`business_users_admin_write`'s predicate. Only the `r01_guard_membership_write`
trigger stood in front of it. `20270207000000` removes it and asserts
`business_users_admin_write` is the sole INSERT policy afterwards.
