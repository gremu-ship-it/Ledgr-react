# Ledgr — Production Deployment & Monitoring

This document describes the complete production-grade deployment and monitoring
pipeline for Ledgr, and the manual one-time setup required in each provider.

## 1. Architecture

| Concern            | Implementation                                                        |
|--------------------|-----------------------------------------------------------------------|
| Frontend           | React + Vite + TypeScript, built and served by **Vercel**             |
| Backend (API)      | **Supabase Edge Functions** (Deno) in `supabase/functions/api`        |
| Database           | **Supabase Postgres** — two fully separate projects (staging/prod)   |
| Auth               | Supabase Auth (shared within each environment's project)             |
| API gateway (opt.) | Optional containerised **Express** service (`server/`) on Railway/Render |
| Error monitoring   | **Sentry** (frontend + backend, anonymised)                           |
| Uptime             | **Better Uptime** pinging `/api/health` (SMS if down > 2 min)         |
| Performance        | **Vercel Web Analytics + Speed Insights** (Core Web Vitals)           |
| Backups            | Weekly automated restore-and-verify of the Supabase dump              |

> **Note on the backend:** the repository's API is implemented as a Supabase
> Edge Function (`supabase/functions/api/index.ts`), not a standalone Express
> service. The Express service in `server/` is provided as a hardened,
> containerised **API gateway** that enforces the same cross-cutting concerns
> (rate limits, security headers, Sentry) and proxies to the Supabase API. It
> is optional — deploy it only if you want a Railway/Render-managed edge in
> front of Supabase. Both paths satisfy the requirements; the Edge Function is
> what deploys by default.

## 2. CI/CD (`.github/workflows/`)

| Workflow            | Trigger                                   | What it does |
|---------------------|-------------------------------------------|--------------|
| `ci.yml`            | PR to `main`, push to `main`              | TypeScript typecheck, ESLint, unit tests (`vitest`), production build; never deploys |
| `deploy.yml`        | `workflow_dispatch` (staging or production) | **Held:** both deployment jobs have `if: ${{ false }}`; dispatch runs no target steps |
| `backup-verify.yml` | weekly cron (Mon 03:17 UTC) + dispatch    | Restore the latest backup to a throwaway Postgres and compare row counts |

**Rollout hold (2026-12-21):** the `deploy-staging` and `deploy-production`
jobs in this branch are hard-disabled with `if: ${{ false }}`. A manual
dispatch runs only a hold job with no target secrets or token permissions; it fails visibly; both target
jobs are skipped before checkout, secret exposure, migration push, Supabase
function/secret changes, Vercel or Railway deployment, and verification. This is a code-level fail-closed stop,
not an approval gate. Do not remove it until a separately approved and tested
staged rollout exists, including the migration 27/28 boundary authorization and
release-blocker disposition.

Merging or pushing to `main` does not trigger `deploy.yml` and cannot apply
migrations. Under this hold, a dispatch also cannot deploy or migrate. Local
or target rollout remains separately on hold.

### Approval controls before any future re-enable
The deploy jobs target GitHub Environments (`staging` and `Production`), but
workflow YAML does not create their protection rules. They are currently
hard-disabled, so environment rules cannot re-enable them. Before a separately
authorized change removes the hold, configure and verify **Required reviewers**
for each selected environment (*Settings → Environments → [environment] →
Required reviewers*), and complete the distinct preflight and
rollout/reconciliation approvals. A manual dispatch is not a second-person
review. On plans without required reviewers, do not describe dispatch
confirmation as equivalent review; use an approved operational control.

### Production releases
Production deployment is currently held: dispatching `Deploy` with
`environment: production` leaves `deploy-production` skipped. Creating or
pushing a version tag does not start a deployment. Re-enable only through a
separately approved, tested staged rollout with verified environment controls.

## 3. Environments & separation

Two independent environments, **never sharing data or credentials**:

- **Staging** — Vercel project `ledgr-staging`, Supabase project `ledgr-staging`
- **Production** — Vercel project `ledgr-production`, Supabase project `ledgr-production`

All environment-specific values are injected at deploy time (see §4). The
staging and production Supabase projects must each run the **same** migrations
from `supabase/migrations/`. The workflow jobs that previously pushed those
migrations are currently hard-disabled; no dispatch in this branch can run
`supabase db push`.

## 4. GitHub repository configuration

> **Current hold:** the deployment jobs are disabled in this branch. The
> troubleshooting and retry instructions below document historical behavior
> and apply only after a separately approved change re-enables a tested rollout.
> A `workflow_dispatch` now skips both target jobs; do not use a retry or dispatch
> as a workaround or as rollout authorization.

### Repository Variables (`Settings → Secrets and variables → Actions → Variables`)
| Variable | Example | Used by |
|----------|---------|---------|
| `VERCEL_ORG_ID` | `team_xxx` | both deploys |
| `VERCEL_PROJECT_ID_STAGING` | `prj_xxx` | staging |
| `VERCEL_PROJECT_ID_PROD` | `prj_yyy` | production |
| `SUPABASE_PROJECT_REF_STAGING` | `abcdef` | staging |
| `SUPABASE_PROJECT_REF_PROD` | `ghijkl` | production |
| `VITE_SUPABASE_URL_STAGING` | `https://abc.supabase.co` | staging build |
| `VITE_SUPABASE_URL_PROD` | `https://ghi.supabase.co` | prod build |
| `APP_URL_STAGING` / `APP_URL_PROD` | `https://staging.ledgr.app` | Edge Function secrets |
| `SENTRY_ORG` | `ledgr` | both |
| `SENTRY_PROJECT_STAGING` / `SENTRY_PROJECT_PROD` | `ledgr-web-staging` / `ledgr-web-prod` | Sentry upload |
| `STAGING_URL` / `PRODUCTION_URL` | `https://staging.ledgr.app` | environment URLs — if unset, `deploy.yml` falls back to `APP_URL_*` then to the default Vercel aliases (`https://ledgr-react-prod.vercel.app` for staging, `https://ledgr-react.vercel.app` for production) so the pre-flight migration guard does not block on a missing variable; set the variable explicitly to silence the fallback notice |
| `RAILWAY_PROJECT_ID_STAGING` / `_PROD` | `proj_xxx` | optional gateway |

### Repository Secrets (`Settings → Secrets and variables → Actions → Secrets`)
| Secret | Used by |
|--------|---------|
| `VERCEL_TOKEN` | Vercel CLI auth (both) |
| `SUPABASE_ACCESS_TOKEN` | Supabase CLI (both) |
| `SUPABASE_DB_PASSWORD_STAGING` / `_PROD` | DB migrations + backup verification; backup verification reuses these credentials rather than requiring a duplicate DB URL secret |
| `VITE_SUPABASE_ANON_KEY_STAGING` / `_PROD` | build |
| `VITE_SENTRY_DSN_STAGING` / `_PROD` | frontend Sentry init |
| `SENTRY_AUTH_TOKEN` | Sentry source-map upload (CI) |
| `SENTRY_DSN_BACKEND_STAGING` / `_PROD` | backend (Edge Function) Sentry |
| `SENDGRID_API_KEY_STAGING` / `_PROD` | Edge Function secrets |
| `SENDGRID_FROM_EMAIL_STAGING` / `_PROD` | Edge Function secrets |
| `ANTHROPIC_API_KEY_STAGING` / `_PROD` | Edge Function secrets |
| `PAYCHANGU_SECRET_KEY_STAGING` / `_PROD` | Edge Function secrets |
| `PAYCHANGU_WEBHOOK_SECRET_STAGING` / `_PROD` | Edge Function secrets |
| `CRON_SECRET_STAGING` / `_PROD` | Edge Function secrets |
| `RAILWAY_TOKEN` | optional gateway deploy (Railway) |

> Frontend-only vars prefixed `VITE_` are baked into the client bundle at build
> time. Non-`VITE_` secrets (e.g. `SENDGRID_API_KEY`) are Edge Function secrets
> set with `supabase secrets set` and are **never** exposed to the browser.

#### Missing Supabase secret — what the error means and how to fix it

Both `deploy.yml` (pre-flight credential check before `supabase link`) and
`backup-verify.yml` fail fast with a message that names the exact missing
value, for example:

```
SUPABASE_DB_PASSWORD_PROD is not configured.
Process completed with exit code 1.
```

That message means the GitHub secret `SUPABASE_DB_PASSWORD_PROD` does not exist
or is empty **where the job can read it**. Fix:

1. Go to **Settings → Secrets and variables → Actions → Secrets** and ensure
   `SUPABASE_DB_PASSWORD_STAGING` and `SUPABASE_DB_PASSWORD_PROD` exist, each
   containing its Supabase project's database password. Repository-level
   secrets are visible to every workflow and every environment, so adding them
   here (as the tables above assume) is the simplest and most robust fix.
2. If you prefer environment-scoped secrets (**Settings → Environments**), the
   secret must be set on the exact environment the job targets: `staging` for
   the staging deploy, and `Production` for the production deploy and for the
   weekly production backup verification. A secret on any other environment
   (e.g. a `Preview – …` environment) is **not** visible to those jobs.
3. Also confirm `SUPABASE_ACCESS_TOKEN` (secret) and the `SUPABASE_PROJECT_REF_STAGING`
   / `SUPABASE_PROJECT_REF_PROD` variables still exist; the same pre-flight
   check names them if they do not.
4. Re-run the failed workflow via `workflow_dispatch`.

Both database-password secrets were confirmed working on 2026-08-20 (production
release `v1.0.1`) and 2026-08-23 (last successful staging deploy); the same
workflow versions began failing on 2026-09-08 with **no intervening repository
change**. That points to the GitHub secrets — or the Supabase database
passwords they wrap — having been rotated, removed, or rescoped since then.
Re-entering the current database passwords in step 1 is the fix.

#### `PRODUCTION_URL is not configured; refusing to migrate without a verifiable live frontend URL.`

`deploy.yml`'s pre-flight step checks `FRONTEND_LIVE_URL` (derived from `vars.PRODUCTION_URL` for production, `vars.STAGING_URL` for staging) before running the irreversible `supabase db push`. If the variable is empty the job failed with this error and the database was never migrated — the release is safely blocked but no frontend ships.

**Fix (2026-10-18 resilient fallback):** `deploy.yml` now falls back automatically:

```
PRODUCTION_URL → APP_URL_PROD → https://ledgr-react.vercel.app
STAGING_URL    → APP_URL_STAGING → https://ledgr-react-prod.vercel.app
```

so a missing `PRODUCTION_URL` no longer blocks the deploy — the fallback Vercel alias is used and the job logs a `::notice::` naming the URL. The same applies to staging. To silence the notice and lock the canonical URL, set the repository variable explicitly:

* GitHub → **Settings → Secrets and variables → Actions → Variables → New variable**
* `PRODUCTION_URL = https://ledgr-react.vercel.app` (or your custom `https://app.ledgr.app`)
* `STAGING_URL = https://ledgr-react-prod.vercel.app` (or your custom `https://staging.ledgr.app`)

If you use a custom domain, also set `APP_URL_PROD` / `APP_URL_STAGING` to the same origin (they are consumed as Edge Function secrets and for CORS). After separately approving the operation, re-run the workflow via **Actions → Deploy → Run workflow** choosing `production`. The pre-flight now prints `Frontend live URL for production: …` so you can confirm which URL was resolved without opening the deploy log's environment URL field.

#### `Unexpected error retrieving remote project status: {"message":"Unauthorized"}`

If the password guards pass but `supabase link` fails with this message
(seen in `deploy.yml`'s *Link & migrate …* step and in `backup-verify.yml`'s
*Resolve source database connection* step), the problem is the **access
token**, not the DB password:

```
Unexpected error retrieving remote project status: {"message":"Unauthorized"}
Try rerunning the command with --debug to troubleshoot the error.
```

`supabase link` first calls the Supabase **Management API** to look up the
project, and that call is authenticated by the `SUPABASE_ACCESS_TOKEN` secret.
`401 Unauthorized` means the stored token is expired, revoked, or belongs to an
account that can no longer see the projects. Fix:

1. Open the Supabase dashboard → **Account → Access Tokens**
   (https://supabase.com/dashboard/account/tokens). If the existing token was
   rotated or revoked, generate a new one.
2. Update the `SUPABASE_ACCESS_TOKEN` secret under **Settings → Secrets and
   variables → Actions** (or the same environment scope where it currently
   lives). The account that owns the token must have access to **both** the
   staging and production Supabase projects.
3. Sanity-check it before re-running:
   ```bash
   curl -s https://api.supabase.com/v1/projects \
     -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN"   # 401 => token is bad
   ```
4. Re-run the failed workflow. An expired `SUPABASE_ACCESS_TOKEN` also
   surfaces as an unexplained "Process completed with exit code 1" on
   `deploy.yml`'s *Link & migrate …* step, so refresh it whenever Supabase
   credentials have been rotated.

#### Edge Function bundling: `toomanyrequests: Data limit exceeded`

If *Deploy Edge Functions* fails while pulling
`public.ecr.aws/supabase/edge-runtime` with Docker exit 125, the failure is an
image-registry quota/rate limit, not an error in `accept-invite-link` or a
migration failure. Both deployment jobs use `supabase functions deploy --use-api`
to bundle server-side, avoiding the runner's Docker image pull. Keep
`--no-verify-jwt` and the explicit project ref: this changes bundling only, not
function authentication or the deployment target.

If migrations already succeeded and the release manifest reports
**MIXED-VERSION — FRONTEND NOT UPDATED**, do **not** roll back or repair migration
history. Merge the workflow fix, then run **Deploy → Run workflow** from the
updated `main`, choosing `staging` (or the affected environment). Re-running an
old failed run uses its old workflow and will not pick up this fix. Already
recorded migrations are skipped; functions are redeployed before the frontend.
Confirm the new release manifest reports `RELEASED` and the frontend version
check succeeds. Do not bypass the Edge Function failure gate to force a frontend
deploy.

#### Paused ("INACTIVE") Supabase projects block deploys and backups

When the token is valid, verify each project CI targets is actually running.
The Management API returns `"status":"ACTIVE_HEALTHY"` for a running project
and `"status":"INACTIVE"` for a **paused** one:

```bash
curl -s https://api.supabase.com/v1/projects \
  -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN"
```

A paused project fails mid-deploy (or backup) with connection/link errors even
with correct credentials, because its database is not accepting connections.
Projects on the free plan auto-pause after ~7 days without activity — a staging
project with no successful deploys for a couple of weeks is exactly what gets
caught. Check the mapping before re-running:

- `SUPABASE_PROJECT_REF_PROD` must point at the **ACTIVE_HEALTHY** production
  project.
- `SUPABASE_PROJECT_REF_STAGING` must point at the staging project — resume it
  first if it shows `INACTIVE`: Supabase dashboard → the project → **Restore**
  (takes a few minutes). Pausing does **not** reset the database password, so
  `SUPABASE_DB_PASSWORD_STAGING` still applies after resume.

If any configured ref points at an abandoned/paused project (e.g. an unused
auto-created one), update the GitHub variable to the correct project's ref.

#### `failed to connect to postgres ... timeout: context deadline exceeded`

If `supabase link` succeeds ("Finished supabase link") but `supabase db push`
fails with:

```
Connecting to remote database...
failed to connect to postgres: failed to connect to `host=....pooler.supabase.com ...`: failed to receive message (timeout: context deadline exceeded)
```

…the CLI reached the Management API (so the access token and project ref are
fine) but could not open a database connection through the pooler. In order of
likelihood:

1. **The project is unresponsive.** The database is up but not accepting
   pooled connections — this is also how a Supabase-side incident surfaces
   (e.g. the "Unresponsive Projects" incident of 2026-09-10/11, during which
   Supabase's own guidance was to restart still-affected projects). Fix:
   Supabase dashboard → the project → **General settings → Restart project**,
   wait for it to report healthy, then re-run the workflow.
2. **The project is paused.** Same symptom, different cause — see the previous
   section. `deploy.yml` now checks the project status before linking and
   fails fast with a "project is PAUSED" error in this case.
3. **A transient pooler/network blip** between the GitHub runner and Supabase.
   `deploy.yml` retries `link` and transient `db push` failures (3 attempts
   with backoff), so one-off blips can go green on their own. Deterministic
   schema failures stop immediately and preserve the server's error context. Both steps are idempotent, so retrying is safe.
4. **Database network restrictions or a disabled pooler.** In the Supabase
   dashboard → Database → Network restrictions / Pooler, confirm the pooler
   is enabled and GitHub Actions runner traffic is allowed.

Before re-running, glance at https://status.supabase.com — if an incident is
open, restarting the project (step 1) is still the fastest path back to green.

#### `Remote migration versions not found in local migrations directory`

`supabase link` finishes but `supabase db push` aborts with:

```
Connecting to remote database...
Remote migration versions not found in local migrations directory.
Make sure your local git repo is up-to-date. If the error persists, try repairing the migration history table:

supabase migration repair --status reverted <version>

And update local migrations to match remote database:

supabase db pull
```

The remote history table (`supabase_migrations.schema_migrations`) records a
migration version that has no file under `supabase/migrations/` in the commit
being deployed — the database is **ahead of the checkout**. That happens when
somebody pushed to the project from another working copy: typically a
feature-branch migration applied to a shared project before its PR merged.
Concrete example (2026-09 stock-count incident): the
`20260925000001_stock_movement_balance_delta_trigger.sql` hotfix was pushed to
the production project directly, and PR #167 merged the same file into `main`
minutes later — every CI run checked out a `main` commit without the file, so
the next production deploy aborted here. Note that `--include-all` does not
help: it only permits older **local** files to apply out of order; it does not
satisfy versions that exist remotely but not locally.

`scripts/ci/supabase-link-and-push.sh` (used by both environments since this
fix) handles it automatically: it detects the drift signature in the push
output, marks exactly the reported remote-only versions `reverted` — which
rewrites the history table only, no schema object is touched — and pushes
again. Versions that do have a local file at the checked-out commit are never
touched (they still count as applied). When the corresponding file lands in
the repo later, its next push simply applies and records it. One repair per
deploy run, loudly logged as `::warning::` lines naming each version.

Set `SUPABASE_MIGRATION_AUTO_REPAIR=0` (job env) to disable the auto-repair:
the script then fails fast and prints the manual commands —
`supabase migration repair --status reverted <version…>`, or `supabase db pull`
if the remote database should become the source of truth instead.

#### `duplicate key value violates unique constraint "schema_migrations_pkey"`

`supabase link` finishes but `supabase db push` aborts after the **first
applied file of the run** with:

```
Applying migration 20260926000001_r01_acceptance_current_authority.sql...
ERROR: duplicate key value violates unique constraint "schema_migrations_pkey" (SQLSTATE 23505)
Key (version)=(20260926000001) already exists.
At statement: 15
INSERT INTO supabase_migrations.schema_migrations(version, name, statements) VALUES($1, $2, $3)
```

`supabase_migrations.schema_migrations` is keyed by the **version prefix** of the
file name, so two files sharing a prefix can never both be recorded: the CLI
applies the second file and then collides inserting its history row. This is
deterministic — every retry reproduces it byte for byte — so the retry loop
cannot clear it, and the generic "the database is likely unresponsive" message
sends the reader to the Supabase dashboard instead of the repository. This is
what blocked the staging deploy on 2026-09-24 (`20260926000001` and
`20261003000000` each held two files after a large merge).

Fix: rename the **newer** file of each colliding pair to a free version that
keeps its position in the replay order — never rename a file whose version is
already recorded remotely (that turns into the drift case above). Do not rename
an applied migration. The deploy script now refuses to run when it detects two
files sharing a version prefix, and reports the colliding files by name instead
of retrying; `src/lib/__tests__/migrationInvariants.test.ts` fails the fast CI
suite for the same reason.

#### `project_status_log already exists` / SQLSTATE 42P07 annotations

Do not drop, rename or mark the migration applied from this annotation alone.
Inspect the raw PostgreSQL `ERROR:` line and the complete failing migration.
`20261028000000_construction_projects.sql` already uses `CREATE TABLE IF NOT
EXISTS` for the audit table. Its harmless `NOTICE: relation
"project_status_log" already exists, skipping` used to trigger the wrapper's
hardcoded 42P07 annotation when a **different** statement or connection failed.
That reporting defect is reproducible; the production annotation alone does
not establish the underlying server error or ownership of the live relation.

The wrapper now ignores notices when classifying errors, reports the actual
SQLSTATE/message/statement, and keeps retries for known transient conditions.
On a schema failure it optionally adds a read-only catalog report to the job
summary; diagnostic failure remains UNKNOWN and cannot mask the push failure.

Before another production push, run **Migration forensics (read-only)** against
`production` once the workflow is available, or run
`scripts/database/diagnose-project-status-log.sql` in the affected project's SQL
editor. These inspect owner, object kind, defaults, constraints and FK actions,
indexes, RLS/policies, grants, triggers, dependencies, RPC types and migration
history without changing anything. The pending migration sources fail closed
on an incompatible audit core instead of silently attaching construction
policies/writes to an unrelated object. Missing constraints are not repaired
automatically. Matching names or columns is not an ownership approval, and
recorded migrations skip edited source.

Owner-supplied catalogs subsequently identified the specific construction
variant: `public.projects.lifecycle_state`, the construction audit/procurement/
BOQ/valuation/retention FKs, and project RPCs returning the existing table's row
type. The prepared pending-source correction checks this footprint before an
in-place lifecycle-column/table rename and preserves the existing row/FK/type
identities. BOQ/valuation replays also verify pre-existing schemas before reusing
them; mismatches fail closed rather than repairing or moving unknown objects.
A populated disposable replica passes all nine pending files after the reported
head `20261027000000` (133 recorded versions). This is **not** a production apply
or proof of the unavailable original PostgreSQL error. Production sets
`SUPABASE_MIGRATION_AUTO_REPAIR=0`, so an unexpected history mismatch stops for
owner review too. No migration is marked applied: recorded versions still skip
edited text. Review/staging validation and
an approved controlled production deployment remain required.

See **docs/database/database-operations.md §13** for the full review checklist,
source hashes, pending-versus-recorded behavior, and recovery boundaries. Live
production ownership/equivalence and a successful deployment still require
verification; local fixtures cannot establish them.

## 5. Vercel setup

1. Create two projects (`ledgr-staging`, `ledgr-production`) and link them to
   this repository.
2. Set `VERCEL_ORG_ID` and the two `VERCEL_PROJECT_ID_*` in GitHub variables.
3. Generate a Vercel **Access Token** → store as `VERCEL_TOKEN` secret.
4. (Optional but recommended) Configure the project's own environment variables
   for staging/prod as a fallback; `deploy.yml` also injects them via
   `--build-env`.
5. Add custom domains (e.g. `staging.ledgr.app`, `app.ledgr.app`).

The `api/health.ts` serverless function is deployed automatically (Vercel picks
up the `api/` directory). The SPA rewrite in `vercel.json` explicitly excludes
`/api/*` so the function is reachable.

### Core Web Vitals (Vercel Analytics)
- Web Analytics + Speed Insights are wired in `src/main.tsx` via
  `@vercel/analytics` and `@vercel/speed-insights`.
- Enable **Analytics** and **Speed Insights** in each Vercel project's dashboard
  (or they auto-collect once the packages are present).

## 6. Supabase setup (two projects)

For **each** environment:

1. Create a new Supabase project (distinct Org/region is fine).
2. Note the Project Ref → `SUPABASE_PROJECT_REF_*` and the DB password →
   `SUPABASE_DB_PASSWORD_*`.
3. **Do not apply migrations to staging or production during the current rollout hold.** Both `deploy.yml` jobs are hard-disabled. A future staged rollout requires separate approval, tested preflight and stop criteria, migration-27/28 boundary authorization, and disposition of the release blockers. Local disposable PostgreSQL testing is not target authorization or target-state evidence.
4. Do not set hosted Edge Function secrets or deploy hosted functions as a workaround for the disabled workflow. These are deployment mutations and remain on hold with the frontend, gateway, cron, and migration steps. After an independently approved re-enable, verify the OPTIONS/CORS checks and environment-specific secrets as part of the approved plan.

The public API rate-limit table is `public.api_usage` (`supabase/migrations/20250724_api_usage.sql`).
The Edge Function fixes a prior bug (it now uses the correct `api_key` text
column) and enforces **100 req/min per API key** and **10 req/min per client IP**
unauthenticated.

### Auth email (signup confirmation) — required for every project

A new business owner registers at `/register`; Supabase Auth must email them a
confirmation link that lands on `/create-business`. **`supabase/config.toml`
does not configure the hosted projects** — the settings below live in the
dashboard and must be verified on **both** staging and production, or owners
report "no confirmation link" while signup appears to succeed. Triage order
for that report:

1. **Confirm email is ON** — Authentication → Sign In / Providers → Email →
   *Confirm email*. Off means no email is ever sent (the local mirror of this
   is `[auth.email] enable_confirmations` in `supabase/config.toml`).
2. **Custom SMTP is configured** — Authentication → Emails → SMTP Settings.
   Without it, mail goes through Supabase's built-in mailer, which is
   rate-limited to a few emails/hour for testing: the first business gets its
   link, later ones are silently throttled (`over_email_send_rate_limit` in
   Authentication → Logs). Configure SendGrid (`smtp.sendgrid.net:587`, user
   `apikey`, password = the existing `SENDGRID_API_KEY`), sender
   `support@ledgr.app` / "Ledgr", and **verify that sender/domain in SendGrid**
   or the mail bounces. Then raise Authentication → Rate Limits → email
   sending rate now that SMTP is on.
3. **Site URL + Redirect URLs allow the app origin** — Authentication → URL
   Configuration. Site URL = the environment's app origin
   (`https://ledgr-react.vercel.app` prod, staging equivalent). Redirect URLs
   must include `<origin>/**` for every deployed origin — the app passes
   `emailRedirectTo=<origin>/create-business` (and invite/password-reset
   equivalents); a non-allow-listed URL is silently replaced with the Site
   URL, so the link lands somewhere useless. The canonical list is
   `additional_redirect_urls` in `supabase/config.toml` — copy it into the
   dashboard.
4. **Verify end-to-end**: register with a fresh inbox, confirm the email
   arrives from the Ledgr sender, and that the link lands signed-in on
   `/create-business`. Already-registered addresses intentionally receive no
   new email — the app now detects that case (`identities: []`) and directs
   the owner to sign in / reset their password instead.

## 7. Sentry (anonymised)

- **Frontend** (`@sentry/react` in `src/main.tsx`): initialised only when
  `VITE_SENTRY_DSN` is set; `sendDefaultPii: false` and a `beforeSend` scrubber
  strip cookies/extra. A non-PII user id (Supabase auth uuid) is attached on
  login via `Sentry.setUser`.
- **Backend** (`@sentry/deno` in `supabase/functions/api/index.ts`): initialised
  when `SENTRY_DSN` is set; `sendDefaultPii: false`; user context is the
  non-PII API-key uuid.
- **Optional gateway** (`@sentry/node` in `server/src/index.ts`): same policy.
- Source maps are uploaded by the Sentry Vite plugin during the Vercel build
  (guarded by `SENTRY_AUTH_TOKEN` + `SENTRY_ORG` + `SENTRY_PROJECT_*`).

Create two Sentry projects (staging/prod) per app and paste the DSNs into the
secrets above.

## 8. Better Uptime (uptime + SMS)

1. Create a monitor in Better Uptime pointing at
   `https://<your-domain>/api/health` (the Vercel serverless function).
2. Set check frequency to **every 1 minute**.
3. Configure the **SMS** integration and an alert policy that pages you when the
   monitor is **down for more than 2 minutes** (Better Uptime's default
   "alert after 2 failed checks" ≈ 2 minutes at 1-min frequency).
4. (Optional) Also monitor the Supabase function health directly:
   `https://<ref>.supabase.co/functions/v1/api/api/health`.

The `/api/health` endpoint is intentionally excluded from rate limiting so
uptime pings always succeed.

## 9. Backup verification (`backup-verify.yml`)

Every Monday 03:17 UTC (or manually) the workflow:

1. Resolves the selected project's **session-pooler** endpoint with `supabase
   link`, using the same credentials as `deploy.yml`.
2. Spins up a **throwaway** `postgres:17` container (GitHub service container).
3. `pg_dump`s the selected environment's `public` schema over TLS.
4. Restores it into the throwaway DB.
5. Compares row counts for a core table list (`TABLES`) between source and
   restored.
6. Fails the run on any mismatch, so bad backups are caught before they matter.

No duplicate `SUPABASE_DB_URL_*` secret is needed. The workflow reuses
`SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF_STAGING` / `_PROD`, and
`SUPABASE_DB_PASSWORD_STAGING` / `_PROD` that are already required by the
staging/production deployment jobs. The session pooler is IPv4-reachable from
GitHub-hosted runners and keeps the database password out of the endpoint URL.
If database network restrictions are enabled, allow GitHub Actions runner
traffic to the project's session-pooler connection.

`TABLES` (in `backup-verify.yml`, with the same default inside
`scripts/verify-backup.sh`) must only reference tables that exist as
migration-created tables. Historical mistakes: `payroll_employees` (the schema
calls it `employees`), `inventory_items` (stock lives in `inventory_balances`),
and `subscriptions` (created out-of-band in production only — absent from
migrations, so staging verification would fail on it; billing is tracked in
`subscription_payments`). A listed table that the source dump does not contain
is skipped with a `::warning::` rather than failing the run, so one stale name
cannot keep the whole verification red.

## 10. Rate limiting & security headers

| Control | Where |
|--------|-------|
| 100 req/min authenticated | `supabase/functions/api/index.ts` (`api_usage` per API key) |
| 10 req/min unauthenticated | same file, per client IP (`x-forwarded-for`) |
| CSP / HSTS / X-Frame-Options / X-Content-Type-Options / Referrer-Policy / Permissions-Policy | `vercel.json` (all non-`/api` responses) **and** the API function's `response()` helper (all API responses) **and** `server/src/index.ts` (helmet) if the gateway is used |
| `/api/health` | `api/health.ts` (Vercel) + `/health` in the Edge Function |

## 11. Local development

```bash
# Frontend
cp .env.example .env          # fill VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
npm install
npm run dev

# Tests / lint / typecheck
npm test
npm run lint
npm run typecheck

# Optional Express gateway (needs a Supabase API base URL)
cd server
cp .env.example .env
npm install
npm run dev                   # http://localhost:3000/api/health
# Production gateway deployments must set REDIS_URL. It is the shared,
# atomic rate-limit store; the gateway intentionally refuses to start in
# APP_ENV=production without it.
```

## 12. Files added/changed by this setup

- `.github/workflows/ci.yml` — typecheck/lint/test/build on PR + main
- `.github/workflows/deploy.yml` — manual-dispatch shell retained, but staging and production jobs are hard-disabled during the healthcare rollout hold
- `.github/workflows/backup-verify.yml` — weekly backup restore & verify
- `scripts/verify-backup.sh` — restore + row-count comparison
- `vercel.json` — SPA security headers (excludes `/api`)
- `api/health.ts` — uptime endpoint
- `vite.config.ts` — Sentry source-map upload (guarded)
- `src/main.tsx` — Sentry + Vercel Analytics/Speed Insights
- `supabase/functions/api/index.ts` — `/health`, security headers, 10/100 rate limits, Sentry
- `src/lib/__tests__/formatters.test.ts`, `vitest.config.ts` — unit tests
- `server/` + `Dockerfile` + `railway.json` + `render.yaml` + `docker-compose.yml` — optional Express gateway
