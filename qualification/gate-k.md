# Gate K — Secrets Detection & Elevated-Credential Hygiene

**Status: K1 GREEN · K2–K9 not executed (sequencing: K1 first, then Gate A — one gate per session)**
Executed: 2026-12-04 (UTC, from `date -u`) · Qualifying agent: Arena.ai agent mode, on behalf of release owner Alexander Gremu (roles of record per `waiver-ledger.md`)
Branch/HEAD: `arena/863f6b60-ledgr-react` · Scan ran against full un-shallowed history: **1,158 commits, all refs** (`git fetch --unshallow origin`, 2.6 s; shallow marker removed; tags v1.0.1–v1.0.5) → `qualification/artifacts/K1-00-unshallow.log`

---

## 1. Scanner substitution (recorded, not waived)

The approved scanner **gitleaks** (chosen over trufflehog for offline reproducibility, per the Phase-1 approval §9(g)) **could not be installed in this sandbox**:

- GitHub release binaries 302-redirect to `objects.githubusercontent.com`, outside the sandbox egress allow-list (`github.com`, `api.github.com`, `codeload.github.com`, `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org` only). No tarball downloaded.
- No `go` toolchain for `go install`.
- npm `gitleaks` v1.0.0 vetted and **rejected**: unrelated 2020 project (`github.com/ycjcl868/gitleaks`, description "> custom rules", 6 KB). Never installed.
- PyPI has no gitleaks.

→ Evidence: `qualification/artifacts/K1-01-gitleaks-install.log`.

Per the approval's own instruction ("If install is blocked for any reason, run the manual grep battery immediately anyway — R-02 is the incident path and must not wait on tooling"), **the manual grep battery was executed** and is the K1 scanner of record. This is a documented tool substitution, **not a waiver** (no waiver entry required; nothing waived). `qualification/.gitleaks.toml` is committed so the scan is reproducible once gitleaks runs in CI or on a host with release-asset access.

## 2. Manual battery design

`git grep -IE <pattern> $(git rev-list --all)` over **all 1,158 commits** (every branch, every tag — history-wide, not just HEAD). Ten patterns (P1–P10), run 2026-12-04T09:57:26Z → 10:03:52Z. Battery + aggregate results: `qualification/artifacts/K1-02-manual-battery.log`; per-pattern triage: `K1-03-p2-triage.log`, `K1-04-p9-p10-triage.log`, `K1-05-env-example-triage.log`, `K1-06-canary.log`.

| # | Pattern | Matches | Verdict |
|---|---------|---------|---------|
| P1 | 3-segment JWT `eyJ…​.eyJ…​.sig` | **0** | clean |
| P1b | 2-segment `eyJ…` prefix | **0** | clean |
| P2 | DSN with embedded credentials `postgres://user:pass@` | 6,162 (6 paths) | **all placeholder** — every unique credential pair enumerated: `postgres:password` (3,381), `postgres:postgres` docs examples (1,066), `throwaway:throwaway` test (957), `postgres:${STAGING_DB_PASSWORD}` env expansion (758) → `K1-03` |
| P3 | PEM private-key blocks (`BEGIN … PRIVATE KEY`) | **0** | clean |
| P4 | AWS access-key IDs (`AKIA…`) | **0** | clean |
| P5 | GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`) | **0** | clean |
| P6 | Stripe (`sk_live_`, `rk_live_`) / Anthropic (`sk-ant-`) keys | **0** | clean |
| P7 | Slack tokens (`xox[baprs]-…`) | **0** | clean |
| P8 | Google API keys (`AIza…`) | **0** | clean |
| P9 | secret/password/key/token assignment literals | 86,644 raw (23 paths) | **all false positives**, adjudicated below → `K1-04` |
| P10 | `.env*` files ever committed | only `.env.example`, `server/.env.example` | clean → `K1-05` |

### P9 adjudication (86,644 → 0 live)

| Source | Volume | Disposition |
|--------|--------|-------------|
| `src/i18n/locales/{en,fr,pt,sw,ny}.json` | ~12–13k hits each | UI strings: "Show password", "Confirm new password", "Forgot password?" — 12 unique contents per locale |
| `src/**/__tests__/**`, `tests/**` (18 paths) | rest | synthetic fixtures only: `fake-password`, `fake-db-password`, `fake-management-token`, `r13-synthetic-{cron,webhook,payment,ai}`, `sk-ant-synthetic`, `sbp_test_token`, `test-cron-secret-0123456789`, `test-management-api-token`, `Sup3r-Secret-Pass` (ResendConfirmation password-strength fixture), `Kp7mQx2nRt4w` + `Np4?xKd7Qm2z` (mock `invoke` response payloads in `edgeFunctionErrors.test.ts:171`, `TeamManagementPagePhone{Invite,Errors}` tests — values for Malawian +2659 phone-invite mocks, not credentials for any real account; disclosed here and in `.gitleaks.toml`) |
| `.github/workflows/deploy.yml`, `backup-verify.yml` | — | `${{ secrets.* }}` and shell expansions (`$PROD_SUPABASE_DB_PASSWORD`) only — no literals |
| `supabase/config.toml` | — | `env(OPENAI_API_KEY)` / `env(SUPABASE_AUTH_EXTERNAL_APPLE_SECRET)` indirection only |
| `scripts/verify-backup.sh` | — | `${SOURCE_DB_PASSWORD:-}` expansion only |
| `.github/workflows/*` (others) | — | no literal secret values |

### P10 adjudication

`git log --all --diff-filter=AMR --name-only` shows **exactly two** env-shaped paths in all of history: `.env.example` and `server/.env.example`. Every added line across their full history was enumerated (`K1-05`): all values are `your_*_here` placeholders, `a_long_random_string_*` templates, empty, or documentation comments. No `.env`, `.env.local`, `.env.production` was ever committed.

## 3. Detection canary (fail-for-right-reason proof)

Per approval §9(g), a fake service-role-shaped JWT was planted **in a throwaway clone only** (`/tmp/k1-canary-clone`, local `--depth 1` clone of the real repo) and committed there. The battery P1 pattern **detected it** on the very run (`DETECTED: YES (canary flagged)` — `K1-06`). The planted token was synthetic and disclosed: header `{"alg":"HS256","typ":"JWT"}`, payload `{"sub":"K1-CANARY-DO-NOT-USE","role":"service_role","iss":"synthetic-validation-canary","ref":"FAKE"}`, fake signature. **Cleanup verified**: clone deleted, real repo untouched (`git status` clean of canary files, 0 canary commits in `git log --all`), temp battery files removed (`K1-06` cleanup section). The canary proves the P1 pattern detects a service-role JWT in a commit — a false-negative in the real scan cannot be explained by a broken pattern.

## 4. Verdict

> **K1 = GREEN — no live credential found anywhere in the 1,158-commit history.** No INCIDENT record opened (R-02 stays a standing risk, not an incident). Zero waivers required. One documentation finding registered below. Tool substitution recorded (§1), not waived.

**Findings registered:**
- **K1-F01 (Low, Core register — first Core finding, WP-mapped):** gitleaks is not installed in CI or available to the qualification sandbox; secret scanning currently depends on manual batteries. Recommend (post-qualification WP): add a gitleaks CI job with the committed `.gitleaks.toml` so every PR is scanned by the approved tool, and re-run K1 under gitleaks once release-asset access exists. Evidence: `K1-01`, `.gitleaks.toml` header.

**Waiver-ledger impact:** none (no P0/P1 waiver; no NOT-VERIFIED created by K1).

## 5. Artifact index (K1)

| Artifact | Content |
|----------|---------|
| `K1-00-unshallow.log` | full-history fetch, commit/tag counts, shallow-marker removal |
| `K1-01-gitleaks-install.log` | install attempts and rejections (release redirect, npm fake, PyPI, no go) |
| `K1-02-manual-battery.log` | battery driver, 10 patterns, aggregate match counts, run timestamps |
| `K1-03-p2-triage.log` | DSN credential-pair enumeration, placeholder verdict |
| `K1-04-p9-p10-triage.log` | P9 per-path sampling, fixture context, P10 path enumeration |
| `K1-05-env-example-triage.log` | full `.env.example` contents @ HEAD + every historical added line |
| `K1-06-canary.log` | canary plant, detection, cleanup, real-repo pollution check |
| `../.gitleaks.toml` | committed scanner config for the pending re-run |

**Not executed (next session onward):** K2–K9 (elevated-credential rotation evidence, service-role usage audit, RLS policy-vs-key exposure, JWT secret hygiene, webhook signing secrets, backup credential hygiene, deploy-secret inventory, secret-handling docs). Gate K completes across sessions K1→K9 with the same evidence conventions.