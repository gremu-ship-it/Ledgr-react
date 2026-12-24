# PR Review Handoff — Healthcare Lifecycle, Pharmacy Safety, and R13

**Date:** 2026-12-21
**Branch:** `arena/3592dff7-ledgr-react`
**Base / current `HEAD`:** `f83458cdaa451a95b796378806a8759a54b48730`
**State at report capture:** The worktree was uncommitted. At that point no commit, push, PR creation, deployment, Stage 2 operation, or target-database verification had been performed. This document is a handoff snapshot; see the follow-up control check below for later repository-policy findings.

> **Release stance: HOLD.** The strict local R13 gate still has 45 `BLOCKED` outcomes. Allowlist membership is an exception-policy check, not a PASS or production approval. No migration listed below is asserted to have been applied to any target.

## Scope and verification boundary

- All database-release tests reported below use disposable local PostgreSQL fixtures, synthetic identities, and the repository's test doubles for Auth/Storage where specified. The `run-r13-isolated.sh` test runs used a verified loopback-only network namespace with IPv4/IPv6 egress denied and DNS negative controls. No customer data was used.
- **At the original 2026-12-21 report capture**, no GitHub Actions run/check, Supabase project/API/Auth/Storage/Edge Function check, Vercel check, production read, migration push, or deployment had been performed. See the dated 2026-12-24 addendum below for later GitHub CI results. Local workflow-policy tests are not actual CI results; local PostgreSQL replay is not deployed Supabase behavior.
- The `LEDGR_R13_LIVE_UUID_SHAPE=1` suite is a **local schema-shape replay**. It is not a connection to a live/production UUID database.
- Historical material is not current verification: the earlier R09.4 investigation references sandbox probes dated 2026-09-23, and an earlier handoff mentioned a five-batch sample with missing product links. Neither was repeated or used as a current target fact. No current target counts or mappings are known.
- **Constraint-exception disclosure:** During this handoff preparation, a one-off temporary `npm install` was used to obtain a YAML parser for local workflow syntax validation. That command may have contacted `registry.npmjs.org`; this was an unintended possible non-local access under the user's instruction. Follow-up CI validation also intentionally ran `npm ci --no-audit --no-fund` against the configured `https://registry.npmjs.org/` registry; npm logs show successful cache-miss package fetches (686 packages installed). This was the locked CI dependency install, not an audit request. No Supabase, Vercel, or target service was queried. `package.json`, `package-lock.json`, and `npm-shrinkwrap.json` remain unchanged.

## Change summary

1. **Healthcare writes and lifecycle:** Clinical patient/visit/order, claims, diagnostics/radiology, and pharmacy write paths move toward retained records and authorized atomic commands. Broad direct table mutation paths are narrowed, branch checks are tightened, and UI/service/repository call sites and generated database types are updated for the command contracts.
2. **Pharmacy receipt, adjustment, and dispense:** New and adjusted batches use explicit product/location identity and idempotent stock commands. Dispensing requires a valid explicit product link, a reconciled active location, sufficient shared-subledger stock, and an open linked prescription item. Stock movements, batch/prescription state, and costed journal effects are intended to commit atomically; errors fail closed rather than being swallowed.
3. **Healthcare catalogue isolation:** Generic product pickers and manufacturing repositories/UI filter healthcare classifications, with database-side guards for direct RPC/PostgREST paths. A separate review workflow is added for explicit service-classification corrections; it does not perform a migration-time reclassification.
4. **Manufacturing and tenant boundaries:** BOM/expense references gain tenant-local constraints while historical cross-tenant exceptions are preserved for review. New manufacturing BOM/work-order/MRP/costing guards reject healthcare-classified products without rewriting historical catalogue/BOM rows.
5. **R13 and CI wiring:** A verified loopback-only namespace wrapper and DNS-denial probe are added; release evidence records the wrapper-provided parent namespace. The CI workflow routes release evidence, legacy database profile commands, and healthcare shape matrices through the wrapper. Local policy tests check this wiring; **CI had not run at the original 2026-12-21 snapshot** (see the 2026-12-24 addendum for later GitHub results).
6. **Final-snapshot validation repair:** The root unit run exposed two static migration-contract assertions: the expected latest migration list omitted `20270330000000`, and the trigger-drop parser did not recognize the migration's line-broken `DROP TRIGGER` statements. The expected migration version was added and the six paired drops were normalized to the parser's same-line form. The final root unit run then passed in full.

## Pending migrations in this worktree — timestamp order

These are the nine new migration files present in the current worktree. They were replayed in disposable local fixtures for tests; **they have not been applied to a target by this handoff**.

| Order | Pending migration file | Scope / review note |
|---:|---|---|
| 1 | `20270322000000_healthcare_clinical_lifecycle_hardening.sql` | Retained clinical records and command-authorized patient/visit lifecycle writes; narrows raw mutation paths and branch-scopes reads. |
| 2 | `20270323000000_healthcare_claim_settlement_atomic_retry.sql` | Replaces broad claim mutation policies with locked, retry-safe claim/settlement commands and scoped reads. |
| 3 | `20270324000000_healthcare_batch_adjustment_atomicity.sql` | Adds nullable `medication_batches.location_id`; introduces idempotent batch adjustment and explicit-location validation. Existing rows are not assigned locations by this migration. |
| 4 | `20270325000000_healthcare_diagnostics_radiology_invariants.sql` | Retains diagnostic source rows, narrows direct writes, and routes lab/radiology mutations through authorized commands. |
| 5 | `20270326000000_healthcare_patient_and_order_command_guards.sql` | Preserves branchless legacy patient identity while tightening patient, diagnostic, procedure, and order command boundaries. |
| 6 | `20270327000000_manufacturing_expense_tenant_boundaries.sql` | Adds tenant-local BOM/expense product boundaries. Historical cross-tenant references are preserved; composite constraints are `NOT VALID` pending reviewed preflight/remediation. |
| **PAUSE** | **After `20270327000000`; before `20270328000000_healthcare_pharmacy_location_and_cogs_hardening.sql`** | **Required hold point. Do not advance through this point without explicit rollout authorization and the preflight/sign-offs below.** |
| 7 | `20270328000000_healthcare_pharmacy_location_and_cogs_hardening.sql` | Fails closed on unreconciled locations/product links; makes costed dispense and COGS effects atomic; changes the receipt RPC contract and removes the legacy overload. Requires physical lot/account reconciliation and client-version compatibility approval. |
| 8 | `20270329000000_healthcare_service_classification_review.sql` | Adds a candidate/review/request/approve/apply path for explicit, row-mapped service classification. No products are reclassified automatically; requester and approver must differ. |
| 9 | `20270330000000_manufacturing_healthcare_catalogue_guards.sql` | Blocks healthcare-classified catalogue products from generic manufacturing BOM/work-order/MRP/costing paths; historical rows are not rewritten and need reviewed exceptions. |

The repository's `supabase/migrations.manifest.json` remains unchanged and records `productionHead: 20270321000000`, generated from a prior recorded source. That value was **not** re-read from a target and is not asserted as the target's current head. Do not regenerate or advance the production-head manifest as part of this PR handoff.

## R13 blocked-check register — 45 remain blocked

Every ID below remains `BLOCKED`. The local allowlist validation confirms only that the current 45 outcomes are explicitly listed; it does not resolve any test, risk, decision, or production-verification requirement. Proposed owners are roles, not assigned people.

### A. Authentication/session service evidence — 4

**IDs:** `AUTH.expired-session`, `AUTH.invalid-login`, `AUTH.logout-revocation`, `AUTH.valid-login`.

- **Release impact:** Real sign-in, expiry, and session revocation are not proven. A mocked `getUser` check is not equivalent to Supabase Auth login/JWT/session behavior.
- **Evidence needed:** Run against an isolated, real Auth service with synthetic accounts and verify valid/invalid login, expiry, logout revocation, and no unauthorized identity mutation. No provider token or customer account should be used.
- **Proposed owner:** Identity/Auth platform owner with Security.

### B. Invitations, recovery tokens, and phone possession — 15

**IDs:** `PRIV.INVITATION`, `PRIV.RECOVERY`, `R02.DEC-02.LEGITIMATE-PHONE-RECOVERY`, `R02.PROVIDER-TOKEN.consumed`, `R02.PROVIDER-TOKEN.expired`, `R02.PROVIDER-TOKEN.identity-changed-after-issuance`, `R02.PROVIDER-TOKEN.invalid`, `R02.PROVIDER-TOKEN.malformed`, `R02.PROVIDER-TOKEN.missing`, `R02.PROVIDER-TOKEN.replay`, `R02.PROVIDER-TOKEN.substituted`, `R02.PROVIDER-TOKEN.valid-own-identity`, `R02.RECOVERY.OTP.FUTURE-VALID-ALLOWS-RECOVERY`, `R02.RECOVERY.OTP.SUBSTITUTED-TARGET-DENIED`, `R02.RECOVERY.OTP.WRONG-DENIED`.

- **Release impact:** Invitation and credential-recovery authority is not verified through a real Auth Admin/Edge path. Phone-only recovery is not implemented: phone possession must not be assumed from a stored number.
- **Decision/evidence needed:** Product and Security approval of the single-owner recovery contract and, if OTP is chosen, provider/cost, enrollment and phone-change/loss flows, token expiry, retry/rate limits, replay protection, auditing, and provider-failure behavior. Then run real isolated Auth/Edge integration cases proving provider-token subject binding, expiry/consumption, invitation lifecycle, and that a verified phone can recover only its server-resolved account. The existing stateful adapters do not prove provider token semantics.
- **Proposed owner:** Identity/Recovery product owner, Security, Auth/Edge platform; Privacy/Legal/Procurement for any SMS provider and phone-data handling.

### C. Branch, membership, profile, and storage authorization — 12

**IDs:** `BRANCH.create`, `BRANCH.cross-branch-admin`, `BRANCH.customers`, `BRANCH.financial`, `BRANCH.inventory`, `BRANCH.modify`, `BRANCH.read`, `BRANCH.reports`, `PRIV.MEMBERSHIP`, `PRIV.PROFILE`, `TENANT.A.storage`, `TENANT.B.storage`.

- **Release impact:** The local R08.7 migration-policy audit identifies unscoped core read/write surfaces as possible cross-branch escape paths: organization-wide writer/read policies affect contacts/customers, invoices, financial tables/views, inventory/stock, and some branch administration. POS shift/terminal subsets are narrower, but do not establish application-wide branch isolation. This is a release risk in the local migration model, **not a current deployed-target observation**. Separately, membership/profile/storage checks are blocked because the migration-only fixture lacks effective grants needed for their positive controls; no blanket grants were added.
- **Evidence/decision needed:** Approve the semantics for assigned-branch, all-branch, and `NULL`-branch rows; reshape and audit direct table/PostgREST access across all affected surfaces; exercise both allowed and denied A1/A2 paths with synthetic users and deployed-equivalent ACL/RLS/Storage semantics. Do not treat missing fixture grants as proof of either allow or deny, and do not add a blanket grant to make a test green.
- **Proposed owner:** Product owner for organization/branch access semantics, Security/RLS owner, and database/platform owner.

### D. AI branch assignment and field permissions — 1

**ID:** `AI.BRANCH`.

- **Release impact:** Durable branch assignment and field-level permission behavior for AI context have no approved contract; a mocked Auth/DB Edge-handler run is not gateway/RLS evidence.
- **Decision/evidence needed:** Approve the branch and field-permission contract, then exercise it through the real isolated Edge/Auth boundary with synthetic branch-scoped users and denied cross-branch cases.
- **Proposed owner:** AI product owner, Security, Edge platform.

### E. Server-side billing quota — 1

**ID:** `BILLING.SERVER-QUOTA`.

- **Release impact:** Concurrent expired-plan/quota requests are not proven to be denied by the canonical server command. The required entitlement/approval contract is not yet approved or implemented; no substitute command was invented.
- **Decision/evidence needed:** Approve the canonical server-side entitlement and approval semantics, implement the command, and test concurrent quota/expiry decisions against the resulting server contract.
- **Proposed owner:** Billing product owner with backend/platform and finance policy owner.

### F. Offline queue identity, browser lifecycle, conflicts, and tabs — 4

**IDs:** `OFFLINE.ACTOR-BINDING`, `OFFLINE.BROWSER`, `OFFLINE.CONFLICT`, `OFFLINE.MULTITAB`.

- **Release impact:** Actor/device binding, user-switch isolation, browser restart/cache behavior, conflict policy, and cross-tab leasing are not all proven by fake IndexedDB or mocked transport. Conflict and device-identity semantics require product decisions.
- **Decision/evidence needed:** Approve durable actor/device identity and conflict-resolution rules; test real browser contexts/workers, IndexedDB/service-worker lifecycle, logout/user-switch behavior, and multi-tab races against those rules.
- **Proposed owner:** Offline/PWA product owner, Security, browser-test/platform owner.

### G. Browser-to-real-server reconciliation and the Phase-B investigation — 2

**IDs:** `R094.BROWSER.SERVER-REVALIDATION`, `R094.BROWSER.SERVER-REVALIDATION.INVESTIGATION`.

- **Release impact:** Client-path/UI and separate local database RPC evidence do not prove browser traffic against real Auth + PostgREST + Edge Functions, including DB-side actor/origin checks, idempotency, and server snapshot validation.
- **Evidence needed:** In an authorized **local** official Supabase-compatible stack, drive a real Chromium session through real JWT/Auth/RLS and Edge Function behavior; prove actor binding, `client_key` idempotency, and snapshot-versus-server revalidation. The investigation artifact records 2026-09-23 capability probes; those are historical only and must not be read as current infrastructure verification.
- **Proposed owner:** R09/Offline product owner, platform/CI owner, Security.

### H. Historical legacy database scenarios not yet ported — 5

**IDs:** `LEGACY.PORT.CONSTRUCTION-PROJECTS-CONVERGENCE`, `LEGACY.PORT.POST-FINANCIAL-JOURNAL-SOURCE-UUID`, `LEGACY.PORT.POSTING-INTEGRITY-MIGRATIONS`, `LEGACY.PORT.RLS-SECURITY`, `LEGACY.PORT.RPC-RECONSTRUCTION`.

- **Release impact:** These historical scenarios are deliberately held rather than counted as passes: their partial-apply/schema assumptions or raw-DML/audit mutation expectations no longer match the current migration/command contracts.
- **Evidence needed:** Port each to the current migration shape and supported commands: construction convergence against current objects; journal UUID/immutability; posting through valid stock commands; RLS through supported command paths; and audit-chain read/verification without mutating the append-only chain. Keep a visible hold until each produces its own passing evidence.
- **Proposed owner:** Release/database harness maintainer with Construction, Finance/Posting, Security/RLS, and Audit domain owners.

### I. Two-connection final-unit POS stock race — 1

**ID:** `R06.POS.STOCK.CONCURRENT`.

- **Release impact:** No faithful two-connection race was executed. The local suite has one database connection per test, so `Promise.all` serializes through that connection; row-lock behavior is analytic evidence only, not a concurrency pass.
- **Evidence needed:** A barrier-controlled test with two independent PostgreSQL connections and synthetic stock, showing exactly one final-unit sale succeeds and the other is denied atomically. Do not claim the current single-connection result proves this.
- **Proposed owner:** Inventory/database concurrency owner and release harness maintainer.

**Count check:** 4 + 15 + 12 + 1 + 1 + 4 + 2 + 5 + 1 = **45 BLOCKED**. None is converted to PASS by the allowlist.

## Authorized rollout prerequisites and hold point

No Stage 2 action was performed. The following is a conditional future runbook; it is **not** permission to execute it.

1. **Authorize the change and target explicitly.** Name the target environment/project, change owner, incident contact, migration window, application version, write-freeze controls, and go/no-go approvers. Only after that authorization may an approved operator read the target migration head and run target-specific read-only checks. No target head was checked in this handoff.
2. **Prove backup and restore readiness before migration.** Produce a target-specific backup/PITR point, record its retention and restore owner, and rehearse restore to an isolated environment. The local `healthcare-backup-restore-drill.test.ts` is local fixture evidence only; it does not prove a target backup or operational restore.
3. **Check client/RPC compatibility.** Migration `20270328000000` replaces the legacy medication receipt RPC overload with explicit product and location arguments. Approve deployment order and compatibility for old/new clients; confirm no running client calls the removed signature. Verify generated types, service arguments, permissions, and retry/idempotency behavior before pharmacy writes are resumed.
4. **Maintain the planned pause.** In the approved migration sequence, stop **after `20270327000000` and before `20270328000000_healthcare_pharmacy_location_and_cogs_hardening.sql`**. Keep pharmacy receipt/dispense writes held through the pause and until migration 28's preconditions are signed off. Migration 24 adds `location_id` nullable; do not treat that column as populated or infer a historical location.
5. **Run the migration-27 read-only tenant preflight before validating its constraints.** Review BOM outputs/components and expense-line products whose business IDs differ. The constraints are `NOT VALID` so historical exceptions are preserved while new writes are constrained. Do not run `VALIDATE CONSTRAINT` until the read-only result is zero and every exception has an owner-approved remediation or an explicit accepted hold.
6. **Physically reconcile pharmacy lots before migration 28 and restart.** For each positive-on-hand batch, reconcile physical count, batch quantity, inventory movement history, and shared inventory subledger independently. Record batch ID, business, branch, product link, location, quantity, cost, and variance evidence. Investigate NULL, inactive, wrong-business, or wrong-branch locations; branchless lots; missing/mismatched product links; and costed lots with missing accounts. Do not use names or branch defaults to assign product or location.
7. **Require explicit product and prescription linkage.** A receipt must supply an explicit same-business active drug catalogue `product_id`. A dispense must have an explicit product link on the batch or prescription item; if both exist they must match, and the resolved product must be active, non-deleted, same-business, and classified as a drug. Prescription state/branch linkage must be valid. Names are not keys, and no product ID may be inferred or written back from a name match.
8. **Assign inventory locations from physical evidence only.** Each positive-stock batch must have an explicit active inventory location in the same business and correct branch. A branchless historical batch must not be assigned a branch store. Any NULL legacy location requires an authorized physical count and the reviewed `reconcile_legacy_medication_batch_location` command with explicit location ID, reason, and idempotency key; current/default stores are not evidence of historical custody.
9. **Approve account mapping per business.** Finance/chart-of-accounts owner must verify the actual active, non-group, non-deleted posting accounts for inventory, COGS, and GRNI against the intended business. The migration contains fallback codes (`1141` inventory, `5100` COGS, `2114` GRNI) when product account IDs are absent; their presence and suitability are not established here. Do not infer accounts from labels or accept a fallback without owner approval. Confirm receipt/dispense journals, stock movement, prescription state, and replay idempotency remain atomic.
10. **Review service-classification candidates before 29.** The migration's candidate query is a template, not a current target result. After explicit authorization, review each candidate by product ID and business, retain evidence/rationale, and map explicitly. Do not infer classification from product name or `operating_models`. Each correction uses the request/approve/apply path with a separate approver; no bulk reclassification is authorized.
11. **Review manufacturing exceptions before 30.** Establish whether any active/historical BOM, work order, MRP demand/recommendation, or costing path references a healthcare-classified product. Decide exception handling before the guards are enabled; migration 30 does not rewrite historical rows.
12. **Rollback/stop criteria.** Before execution, approve a tested restore point, data-preservation/accounting plan, old/new client compatibility plan, pharmacy write freeze, and named stop/go authority. If a preflight or journal/stock invariant fails, stop and keep writes disabled. After any target stock/journal activity, do not attempt an ad hoc down migration or delete ledger rows; choose an owner-approved restore with post-snapshot data accounting or a forward corrective migration. No target rollback has been rehearsed or approved in this handoff.

## Human approval required before deployment

- **Clinical lifecycle (22/25/26):** approve retained-record/delete restrictions, command-only API changes, branchless patient behavior, and compatibility for existing clients/integrations.
- **Claim settlement (23):** approve the changed command/write authority and verify all callers use the transaction-safe command rather than removed broad table writes.
- **Location/adjustment cutover (24):** approve how nullable legacy locations are handled and ensure clients support explicit locations before the changed receipt/adjustment rules.
- **Manufacturing/expense tenant links (27):** review existing cross-tenant rows and the `NOT VALID` interval; no validation or remapping without zero-result preflight and owner disposition.
- **Pharmacy RPC/stock/COGS (28):** approve RPC break/compatibility, pharmacy downtime, physical lot mapping, product/prescription links, location IDs, account IDs, and atomic journal verification.
- **Service classification (29):** approve candidate list and each product mapping with two-person approval; no automatic cleanup.
- **Manufacturing catalogue guards (30):** approve treatment of historical operational references/exceptions and compatibility of BOM/work-order/MRP/costing flows.
- **Release evidence:** disposition all 45 blocked records with named owners and evidence. Allowlist acceptance alone is not authorization to deploy.

## Follow-up repository controls check (2026-12-21)

- The GitHub API reports `main` as `protected: false`; the active branch-rules endpoint returned an empty set. The only repository ruleset returned (`Nthanda`) has `enforcement: disabled`. The classic branch-protection details endpoint returned HTTP 403 (`Resource not accessible by integration`), so no hidden settings are inferred from it.
- The earlier CI implementation could return success for R13 exit `2` after the 45 `BLOCKED` IDs matched the allowlist. The working-tree correction now runs the allowlist validation for inventory/drift and then fails both PR/main and scheduled gates while any `BLOCKED` results remain. An allowlist is not an exception or a PASS. The repository's branch protections remain unverified/absent as recorded above.
- **Code-only PR merge authorization recorded 2026-12-24:** the user stated, “I AUTHORISE THE MERGE, will address the 45 blocked later.” This authorizes merging PR #490 while the 45 remain unresolved, with follow-up required; it does **not** convert them to PASS, disposition or waive them, authorize deployment or migration rollout, change the 27/28 stop, or waive unrelated security/CI failures discovered later. Track their eventual owners, evidence, and closure in a follow-up audit.
- GitHub environment metadata reports no protection rules for `staging`; `Production` has a branch-policy rule but no required-reviewer rule. A manual dispatch is not equivalent to second-person approval.
- The working-tree correction hard-disables both `deploy-staging` and `deploy-production` with `if: ${{ false }}`. Both migration-push paths and all other steps in those jobs (Supabase functions/secrets, cron changes, Vercel/Railway, and verification) are skipped. Dispatch runs only a hold job with no target secrets or token permissions, and it fails visibly; both target jobs are skipped. Other audited paths: backup verification reads a source and restores only to throwaway Postgres; schema-drift and migration-forensics issue read-only checks; staging schema capture is DB-read-only but can commit/push redacted artifacts to its selected branch if manually dispatched; keepalive sends API GETs; the historical inventory-repair workflow is a distinct, manually gated production data mutation; the marketing Pages workflow deploys only website-path changes and cannot apply Supabase migrations. The app Vercel configuration has `main` deployments disabled; provider-side Railway/Render settings and manual operator CLI use were not remotely verified. No dispatch, target-side operation, or remote migration check was performed.

## Independent review in the active checkout

- After the user's code-only merge authorization, fetched PR #490 head `99efa3eedfb4b16a7d595d31fa542ab6dbb0d991` for read-only comparison and checked current `main` at `df5d831df24106593762e6d13956d7b43dc5a085`; merge base is `f83458cdaa451a95b796378806a8759a54b48730`. GitHub reports the PR was `CONFLICTING` before this local merge resolution. The prior `pr-490-resolution` worktree was absent, so the merge was reconstructed on the active branch.
- `tests/release/run.mjs` was the sole conflict. Resolution preserves the PR's explicit timeout classification and uses main's child-execution test for `child.error`, `child.signal`, and nonzero statuses other than `2`. No timeout/missing suite is counted as PASS. Current `node --check` and the full 110-test CI contract suite pass; the wrapper's network-boundary smoke test passed. The full release runner was not re-run in this active checkout because `node_modules` is absent.
- The automatically merged base delta is 129 files, largely the already-landed December UI redesign (shared UI primitives, page styling, CSS, docs) plus the `papaparse`/`es-toolkit` lockfile update; it contains no Supabase migration changes. Those files are already in `main`, not new PR-only behavior. The base's own `UI_UX_AUDIT_DEC_2026.md` explicitly says real-browser visual QA and screen-reader checks remain incomplete; this is a pre-existing base limitation, not something these local contract tests establish.
- `git diff --cached --check` against the new `main` is clean for the PR-specific delta. Comparing the merge index to the old PR head reports 7 trailing-whitespace lines across 4 base-only files (`UI_UX_AUDIT_DEC_2026.md`, `src/index.css`, `src/pages/DashboardPage.tsx`, `src/pages/payroll/PayRunDetailPage.tsx`); these lines came from the already-landed base, so they were not edited as part of this PR resolution.
- CI exit `2` is tested as a failure even when the 45 IDs match the allowlist. The allowlist remains a drift/inventory check only, not a policy exception.
- **Point-in-time note:** At this review's original capture, the merge resolution was still uncommitted and no resulting SHA had been pushed. That state was superseded by the 2026-12-24 integration and GitHub-check addendum below; the PR is still open and has not been merged on GitHub.

## Merge integration and post-push checks (2026-12-24)

- PR #490 was integrated with the updated `main` on the active branch by merge commit `c46657817d82dc4a9887b62103fb87762bb9b442`, with parents PR head `99efa3eedfb4b16a7d595d31fa542ab6dbb0d991` and `main` `df5d831df24106593762e6d13956d7b43dc5a085`. The commit was pushed to `arena/3592dff7-ledgr-react` successfully.
- GitHub reports PR #490 `OPEN`, head `c46657817d82dc4a9887b62103fb87762bb9b442`, `MERGEABLE`, merge state `UNSTABLE`, no review decision, and no merge timestamp. **The PR has not been merged on GitHub.** The user's authorization to merge with 45 BLOCKED outcomes remains recorded, but no waiver was given for the separate CI/security failures below; no `gh pr merge` operation was performed.
- Passing checks on this SHA: `Typecheck, lint, test & build (22.x)`, `Expected-failure contracts`, `Production dependency advisories (high+)`, CodeQL, Analyze (actions/javascript-typescript/python), Vercel PR status contexts, and Vercel Preview Comments. The Vercel statuses do not mean a staging/production release was performed.
- **Isolated release evidence (R13) failed** (run `51572615661`, job `159394746406`). The first repository-shape port, `void_invoice`, exited nonzero; its annotation says the command fails when its columns are text. Later port/matrix steps were skipped. The evidence-retention step also reported no `.cache/r13/**/*.json` files because the job stopped before producing the expected evidence artifact. The annotation does not contain the failing assertion or SQL error. `gh run view --log` could not retrieve the signed log download in this sandbox, so the root cause remains unverified. Do not infer that the remote R13 gate completed or that this is only the 45 BLOCKED result.
- **gitleaks (full history) failed** (run `51572615817`, job `159394746990`); its annotation reports leaked-secret finding(s). The `gitleaks-results.sarif` artifact exists (artifact ID `17760784630`), but the sandbox could not download it; the GitHub annotations expose no finding locations or rule details. No finding was reviewed, classified as a false positive, suppressed, or waived. Treat this as an unresolved security alert until the sanitized report/logs can be reviewed; do not merge by assuming it is benign.
- The local strict R13 result in the table below—**1,221 PASS / 0 FAIL / 45 BLOCKED**—is a separate local snapshot and does not override the later GitHub job failure. All 45 outcomes remain BLOCKED; none was relabeled, waived, or converted to PASS. The 45-outcome follow-up is still required.
- Nightly healthcare live-gate and Supabase Preview were skipped. No staging/production deployment, target-side operation, migration push, production-head update, or Supabase/Vercel target verification occurred.

## Final-snapshot local validation and artifacts

All artifacts below are local, ignored under `.cache/r13`, and not part of the PR unless separately requested. They are not CI job artifacts. The release harness replayed the local migration corpus in disposable PostgreSQL and used synthetic Auth/Storage; no target services were reached.

| Check | Final result | Artifact / scope |
|---|---|---|
| Root unit suite, `npm test -- --reporter=dot` via R13 wrapper | **448/448 files; 3,407/3,407 tests passed**; 289.84 s | `.cache/r13/pr-handoff-final-20261221/unit-tests-final.log` |
| Focused migration-contract tests (`manufacturingFoundationMigration.test.ts`, `migrationInvariants.test.ts`) | **2/2 files; 25/25 passed** | `.cache/r13/pr-handoff-final-20261221/migration-unit-fix.log` |
| App typecheck, `npm run typecheck` | **Passed** with `NODE_OPTIONS=--max-old-space-size=3072`. The default Node heap attempt aborted with an out-of-memory error; this is recorded separately. | `.cache/r13/pr-handoff-final-20261221/app-typecheck-final-heap.log` (pass); `.cache/r13/pr-handoff-final-20261221/app-typecheck-final.log` (default-heap OOM) |
| ESLint, `npm run lint` | **0 errors, 4 warnings** (two generated artifacts and two unused `no-console` suppressions) | `.cache/r13/pr-handoff-final-20261221/lint-final.log` |
| Production build with placeholder Supabase values | **Passed**; 3,752 modules transformed. Existing Vite config, chunk-size, and ineffective dynamic-import warnings remain. Build output was local only. | `.cache/r13/pr-handoff-final-20261221/build-final.log` |
| Release harness TypeScript check | **Passed** (`tsc -p tests/release/tsconfig.json --pretty false`) | `.cache/r13/pr-handoff-final-20261221/release-types-final.log` |
| Local CI policy/execution contract tests | **12/12 passed**. These inspect workflow/policy behavior locally; they are **not an actual GitHub Actions run**. | `.cache/r13/pr-handoff-final-20261221/ci-contract-tests-final.log` |
| Per-PR healthcare gate, repository-shape replay | **5 files / 43 tests passed** | `.cache/r13/healthcare-pr-prfinal-20261221/run.log` |
| Full healthcare matrix, repository-shape replay | **12 files / 72 tests passed**; dispense/stock subset **14/14** | `.cache/r13/healthcare-repo-shape-prfinal-20261221/run.log` |
| Healthcare live-UUID-shape subset (local replay only) | **6 files / 43 tests passed**; dispense/stock subset **14/14** | `.cache/r13/healthcare-live-uuid-shape-prfinal-20261221/run.log` |
| Full strict R13 release-evidence gate | **1,221 PASS / 0 FAIL / 45 BLOCKED**; 306 migration files in the local corpus; 62/62 suite artifacts; 0 missing; no timeout; isolation controls verified. Vitest child exit was 0; the strict evidence command returned **2** because BLOCKED outcomes remain blockers. | `.cache/r13/ledgr-r13-C2aBMu/evidence.json`; full log `.cache/r13/r13-handoff-final-20261221.log` |
| R13 blocked allowlist validation | **45/45 BLOCKED outcomes listed**; status remains BLOCKED | `.cache/r13/pr-handoff-final-20261221/blocked-allowlist-final.log` |
| Current-turn CI/deployment-stop regressions | **19/19 passed**; allowlisted exit 2 still fails; both deployment jobs are hard-disabled and app/backend mutation commands are confined to those jobs | `node --test tests/ci/release-gate-policy.test.mjs tests/ci/release-gate-failure-semantics.test.mjs tests/ci/release-gate-executes.test.mjs` |
| Current full CI contract suite | **110/110 tests passed** | `node --test tests/ci/*.test.mjs` |
| R13 network-wrapper smoke (no release suites run) | **Passed** as UID 1 in a distinct netns; only loopback, empty IPv4/IPv6 routes, TCP loopback positive, external IPv4/IPv6 `ENETUNREACH`, configured DNS no-response | `scripts/ci/run-r13-isolated.sh sh -c 'printf ...'` |
| `git diff --check` | **Passed** | Command result (no output). |

The local R13 gate and local contract tests do not substitute for actual GitHub Actions or deployed Supabase behavior. The later GitHub R13 job failed before completing its port/matrix checks (see the 2026-12-24 addendum). The `productionVerified` evidence field is false. The 45 blocked outcomes remain a release hold.

## Not done / release stop

- No Stage 2 target preflight, stock reconciliation, service-classification candidate query, target migration application, production-head update, target verification, or pharmacy restart.
- The merge commit `c46657817d82dc4a9887b62103fb87762bb9b442` was committed and pushed to the active PR branch; PR #490 itself remains open and unmerged while the separate R13 and gitleaks failures are unresolved. No GitHub PR merge operation was performed.
- No Stage 2 or other target-side operation, migration push, production-head update, staging/production deployment, or Supabase target verification occurred. GitHub PR/check metadata was queried for this addendum; no Supabase or Vercel target-side operation was performed.
- `supabase/migrations.manifest.json` was not changed. Keep the production-head manifest at its prior recorded value until an explicitly authorized target process verifies a new head after actual application.
