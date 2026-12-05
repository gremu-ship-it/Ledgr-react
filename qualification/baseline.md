# Ledgr ERP — Release Qualification · Phase 0: Baseline

| | |
| :-- | :-- |
| **Generated** | 2026-12-04T07:01Z (`date -u`; evidence timestamps 06:51:01Z–07:00:32Z) |
| **Engagement** | Release qualification — core platform + Construction, Manufacturing, Retail/POS, Health & Clinic |
| **Target** | branch `arena/863f6b60-ledgr-react` @ `7c6731d67296026b2bb4908defbe2ef90bf193fd` (HEAD of `main`, merge of PR #388) |
| **Working tree** | clean at start (`git status --porcelain` empty); qualification artifacts added under `qualification/` only |
| **Register of record** | `docs/audit/health-vertical/defects.md` v1.1 (locked SSOT) — As-Of header: `arena/0bc31ffb-ledgr-react` branched from `main` @ `90dd633283a44efe7152c947f61d1cb9cdcaf7e5`, generated 2026-12-03T13:55Z |
| **Phase 0 verdict** | **GREEN — baseline CERTIFIED** (2026-12-04T07:11Z). All 7 checks PASS. The §5 register-drift FAIL was **adjudicated by the engagement principal** ("verify the delta mechanically, absorb whatever it actually contains, then re-anchor and re-lock"); the delta was mechanically verified additive & status-neutral, the register re-anchored to `7c6731d` as **v1.2 (LOCKED)**, and the stale counts absorbed. See **Addendum A**. Gate A may proceed. |

---

## 1. Static & build gates

All commands executed against the target commit in this sandbox. Exit codes captured verbatim.

| # | Check | Command | Result | Exit | Artifact |
| :- | :-- | :-- | :-- | :-: | :-- |
| 1.1 | Dependency install | `npm ci --ignore-scripts --no-audit --no-fund` + `npm rebuild @embedded-postgres/linux-x64` | 681 packages; embedded-PG binary rebuilt (`NPM_CI_DONE`) | 0 | session log (pre-artifact) |
| 1.2 | Typecheck | `npm run typecheck` (`tsc -b`) | PASS | 0 | `qualification/artifacts/01-typecheck.log` |
| 1.3 | Production build | `VITE_SUPABASE_URL=https://placeholder.invalid VITE_SUPABASE_ANON_KEY=placeholder-anon-key-not-a-secret npm run build` | PASS — `✓ built in 2.54s`; PWA `generateSW`, precache 263 entries (6220.93 KiB) | 0 | `qualification/artifacts/02-build.log` |
| 1.4 | Generated-types drift | `node scripts/database/generate-db-types.mjs --check` | PASS — `src/dal/types/database.generated.ts` matches `supabase/migrations/*.sql` | 0 | `qualification/artifacts/04-dbtypes-and-ci-contract.log` |
| 1.5 | CI fail-for-right-reason contract | `node scripts/ci/verify-excluded-audit-failures.mjs` | PASS — 23/23 healthcare audit specs promoted & enabled; 0 excluded specs remain | 0 | `qualification/artifacts/04-dbtypes-and-ci-contract.log` |

**1.3 note (env guard):** `prebuild` runs `scripts/check-env.mjs`, which requires non-empty `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`. Non-secret placeholders were supplied via env for this baseline build only. No real credential was read, written, or committed; the `SKIP_ENV_CHECK` escape hatch was **not** used.

## 2. Default suite (`npm test` → `vitest run`)

**394/394 files passed · 2768/2768 tests passed · exit 0 · duration 265.57s** (start 06:54:43Z, end 06:59:09Z). Artifact: `qualification/artifacts/03-default-suite.log`; per-module breakdown: `qualification/artifacts/03b-suite-per-module.txt`.

All **23/23 promoted healthcare audit specs** (`tests/audit/healthcare/DEF-01` … `DEF-14`, `RECON-01`) executed green inside the default run — consistent with the register's promotion claim; only the aggregate file count moved (see §5).

| Area | Files | Tests |
| :-- | --: | --: |
| `src/lib` | 138 | 1115 |
| `src/services` | 41 | 424 |
| `src/components` | 61 | 366 |
| `src/dal` | 44 | 285 |
| `src/pages` | 45 | 240 |
| `src/offline` | 12 | 104 |
| `src/hooks` | 12 | 102 |
| `src/__tests__` | 15 | 76 |
| `tests/audit` (healthcare) | 23 | 35 |
| `src/config` | 1 | 16 |
| `src/partner` | 1 | 3 |
| `src/i18n` | 1 | 2 |
| **Total** | **394** | **2768** |

## 3. Environment ledger — what can actually execute in this sandbox

Probed live; artifacts `qualification/artifacts/00-environment-probes.log`, `06-embedded-pg-smoke.log`, `06b-embedded-pg-census.log`, `07-chromium-smoke.log`. Runtime: Node v22.22.3, npm 10.9.8.

| Layer | Runtime available | Live-executable? | Declared limitation |
| :-- | :-- | :-: | :-- |
| **PostgreSQL / RLS / triggers / constraints / SECURITY DEFINER RPCs** | Disposable `embedded-postgres` **17.10** (`tests/release/database.mjs`), full replay of all 239 migrations | **YES — executed** (smoke: 239 migrations in 2.3s; see §4) | `auth`/`storage`/`cron`/`net` shimmed per `tests/release/bootstrap.sql`; `pg_cron`/`pg_net` extension installs excluded (3 platform substitutions, logged per-migration); non-root user only; local-only (`assertLocalOnly`) |
| **Browser / PWA / Service Worker / CacheStorage / IndexedDB** | `@sparticuz/chromium` 138.0.2 + `playwright-core` 1.49.1, real headless Chromium | **YES — executed** (`healthcare-pwa-phi-cache.test.ts` 3/3 in 22.4s against built `dist/`) | Backend REST/Auth served by local TLS PostgREST-shaped stub; no real Supabase cloud in the loop |
| **Edge Functions (`supabase/functions/*`)** | `tests/release/edge-loader.mjs` shims + `edge-catalog.ts` | **SHIM ONLY** | Shim fidelity vs the real Deno edge runtime is unproven; NOT VERIFIED until a real functions runtime executes (carried from register) |
| **GoTrue (auth server, JWT minting, invites)** | none | **NO** | Role/claims simulated via `set_config('request.jwt.claim.*')` + `set local role`; live OTP/magic-link/JWT-refresh flows NOT VERIFIED |
| **PostgREST** | local stub only (PWA harness) | **PARTIAL** | No live cloud PostgREST; schema-cache/roles behaviors not exercised against it |
| **Realtime (WAL → WSS, RLS-filtered broadcasts)** | none | **NO** | DEF-11 class remains BLOCKED; staging `realtime` is `db_connected:false` (DEF-18b, write hold) — cannot be fixed or verified from here |
| **Supabase CLI / Docker / Podman** | ABSENT | **NO** | `supabase start` local stack impossible; no container-based reconciliation |
| **gitleaks / trufflehog** | ABSENT | **NO** | Gate K1 history scan must install a scanner (or use an approved API-based scan) — flagged now, not during Gate K |
| **axe-core / lighthouse** | ABSENT | **NO** | Gate E WCAG 2.1 AA passes need a scanner installed at execution time (`--no-save` or dev-dep with approval) |
| **Cloud projects** | prod `hsuhuvuxfuufrlejsatw` ("Ledgr"), staging `bkxzgkurcqvccsdjmqzg` via Supabase connector | **READ-ONLY** | Zero production writes ever; staging writes only with a completed `docs/audit/.../authorization.md` (signatory unresolved — §7) |

## 4. Catalog census at target commit (baseline for Gates C/E)

From the live embedded-PG replay of all 239 migrations at `7c6731d` (artifacts `06`, `06b`):

| Metric | At target `7c6731d` (measured) | Register/live-verification claim (@231 migrations) | Delta & explanation |
| :-- | --: | --: | :-- |
| Migration files | **239** (`20250101000000` → `20270127000000`) | 231 (max `20270119000000`) | +8: WP-08a…WP-19a program migrations `20270120000000`–`20270126000000` + dispatch fix `20270127000000` (PR #387) |
| Public tables (relkind `r`/`p`) | **188** | 187 | +1 = `clinical_consultation_addenda` (`20270125000000`, WP-08b signed-note addenda) |
| Public views | 25 | — (not previously census'd) | new baseline figure |
| `pg_policies` (public) | **458** | 456 | +2 with WP hardening migrations post-census |
| Public functions (`pg_proc`) | **640** | 629 local / 630 staging | +11 with program migrations post-census |
| RLS enabled | 188/188 | — | full coverage retained |
| FORCE RLS | 25 | — (DEF-14 targeted 24 healthcare tables) | +1 net; DEF-14 verification re-runs in Gate D2 |

**Gate C reconciliation flags (carried forward, not resolved here):**
1. Staging carries 6 MCP-created migrations `20261203121602`–`20261203121740` whose **version numbers do not exist in the repo** (same DDL content as repo `20270114000000`–`20270119000000`). Migration-replay identity vs staging must therefore compare **content / `regprocedure` identity**, never version lists or counts.
2. Repo migrations `20270120000000`–`20270127000000` (8 files) are **not yet on staging**; production `Ledgr` sits at `20270113000000`. Gate C/I must state this asymmetry explicitly.
3. The register's "187 tables" Gate C scope is superseded: audit scope at target = **188 tables**.

## 5. Register verification — initial **FAIL (drift)** → **RESOLVED via re-anchor**

> **Resolution (2026-12-04T07:11Z):** The engagement principal adjudicated this FAIL with the instruction *"verify the delta mechanically, absorb whatever it actually contains, then re-anchor and re-lock."* I mechanically verified the `90dd6332..7c6731d6` delta is **additive and status-neutral** (68 commits, 0 files removed, no test weakening, no defect-status change, WP-19b/WP-20 still open), absorbed the stale facts, and **re-anchored + re-locked the register as `v1.2` @ `7c6731d`**. Full evidence: `qualification/artifacts/08`–`18` and `qualification/artifacts/17-delta-verification-verdict.md`. The original FAIL assessment is preserved below for the audit trail. **This check now PASSES.**

| | |
| :-- | :-- |
| Register As-Of | `arena/0bc31ffb-ledgr-react` from `main` @ `90dd6332` (generated 2026-12-03T13:55Z) |
| Qualification target | `7c6731d6` |
| GitHub compare `90dd6332...7c6731d6` | **`ahead_by: 68`, `behind_by: 0`, status `ahead`** — artifact `05-register-drift-delta.log` |
| Files removed in delta | **none** — artifact `05b-drift-removed-files.log` (drift is purely additive) |

**Drift characterization (evidence-based):** the 68 commits are (a) the healthcare program's own WP-01…WP-19a fixes/tests/docs — which the register itself describes as COMPLETE; (b) CI/deploy/seed infrastructure commits; (c) **PR #387** — migration `20270127000000` dispatch fix; (d) **PR #388** — triage-queue feature + `AddToQueueModal.test.tsx`. No commit in the delta contradicts any register defect status (WP-19b and WP-20 remain the only open items and neither is touched by the delta).

**Stale facts in the register, quantified against this baseline:**

| Register claim | Measured at target |
| :-- | :-- |
| Default suite `390/390` files | **394/394** (§2) |
| 231 migrations, max `20270119000000` | **239**, max `20270127000000` (§4) |
| 187 public tables (Gate C scope) | **188** (§4) |
| 456 policies / 629 local functions | **458 / 640** (§4) |

**Adjudication.** The engagement hard rule is unambiguous: *any drift = FAIL before testing starts*. The SSOT register is locked; I will not silently re-anchor it. Phase 0 is therefore **RED** and Gates A–K must not begin until the release owner (or you, as engagement principal) chooses one:

- **(a) Docs-only register re-anchor** — update `defects.md` As-Of to `7c6731d` and correct the five stale counts above, with this baseline as the delta review. Requires explicit approval because the register is locked. *(Recommended: drift is additive, fully characterized, and status-neutral.)*
- **(b) Named release-owner waiver** — record the drift adjudication in the waiver ledger with the owner's name *(the owner placeholder was unresolved when this option list was written; it has since been supplied — see §7 #2 and `qualification/waiver-ledger.md`. This option was **not** taken: the principal chose mechanical verification + re-anchor instead, so **no waiver was exercised**).*
- **(c) Explicit instruction to proceed with drift documented here** — weakest option; conflicts with the hard rule and would itself be logged as a waiver.

## 6. Artifact index (Phase 0)

| Artifact | Content |
| :-- | :-- |
| `qualification/artifacts/00-environment-probes.log` | toolchain & binary probe (`date -u` stamped) |
| `qualification/artifacts/01-typecheck.log` | `tsc -b` exit 0 |
| `qualification/artifacts/02-build.log` | production build + PWA output |
| `qualification/artifacts/03-default-suite.log` | full `vitest run` transcript (394/2768, exit 0) |
| `qualification/artifacts/03b-suite-per-module.txt` | per-module file/test breakdown |
| `qualification/artifacts/04-dbtypes-and-ci-contract.log` | generated-types `--check` + excluded-audit contract |
| `qualification/artifacts/05-register-drift-delta.log` | GitHub compare: 68 commits, full list |
| `qualification/artifacts/05b-drift-removed-files.log` | zero removed files proof |
| `qualification/artifacts/06-embedded-pg-smoke.log` | PG 17.10 replay smoke + census |
| `qualification/artifacts/06b-embedded-pg-census.log` | table-kind / RLS / FORCE-RLS census |
| `qualification/artifacts/07-chromium-smoke.log` | headless-Chromium PWA spec 3/3 |
| `qualification/artifacts/08-delta-verify-summary.log` | ancestry, commit count, PR boundaries, dir-classified diffstat |
| `qualification/artifacts/09-delta-verify-sensitive.log` | vitest.config diff, run.mjs stat, workflows/CI/tests-catalog |
| `qualification/artifacts/10-skip-pattern-hits.log` | weakening-pattern scan of added lines |
| `qualification/artifacts/11-migration-integrity.log` | 14 added / 2 modified migrations, no deletions |
| `qualification/artifacts/12-convergence-coverage.log` | convergent-rewrite proof + harness caveat |
| `qualification/artifacts/13-src-delta-classification.log` | product-code delta scoped by vertical |
| `qualification/artifacts/14-open-item-status.log` | WP-19b/WP-20 status vs delta |
| `qualification/artifacts/15-wp20-wp19b-status.log` | isRpcMissingError base=0→head=4 |
| `qualification/artifacts/16-runmjs-and-release-count.log` | live-gate split + 8 new healthcare release specs |
| `qualification/artifacts/17-delta-verification-verdict.md` | consolidated mechanical-verification verdict |
| `qualification/artifacts/18-testfile-delta-accounting.log` | added-test-file accounting, base vs head counts |

## 7. Open placeholders — awaiting engagement principal

1. ~~**Register drift adjudication**~~ — **RESOLVED**: principal chose mechanical-verify → absorb → re-anchor → re-lock. Done; register is `v1.2` @ `7c6731d`. Gate A unblocked.
2. ~~**Release owner name**~~ — **RESOLVED 2026-12-04T07:16Z**: principal supplied both roles of record — **Release owner: Alexander Gremu** (Developer, Legacy Systems; ship/no-ship; may waive P1 & NOT-VERIFIED in writing with residual-risk acceptance; **may NOT waive P0 or Gate D RED**) and **Security/data-protection owner: Alexander Gremu** (sole waiver authority for Gate D automatic-RED findings, in writing + remediation evidence). Neither role may be held by an AI agent or "session user". Recorded in **`qualification/waiver-ledger.md`** (Roles-of-Record header + Parts 1–3); the Phase 4 report will reproduce the header verbatim. *Note: the principal-supplied recording date `2026/4/12` was **reconciled by the principal to 2026-12-04** (supplied in D/M/Y convention = 4 December 2026, the same calendar day as the ledger-open timestamp); the original string is preserved in the `waiver-ledger.md` header's date-reconciliation note.*
3. ~~**Target confirmation**~~ — **CONFIRMED**: `main` @ `7c6731d` via branch `arena/863f6b60-ledgr-react` is the qualification target of record.
4. **Gate F inputs** — volumes & latency budgets, and confirmation of Malawi context (UTC+2, no DST) — needed before Gate F, not now.
5. **Staging-write authorization** — `docs/audit/.../authorization.md` signatory + window — needed before Gate G drills, not now.

---

## Addendum A — Register-drift adjudication, mechanical delta verification & re-anchor

**Adjudication (engagement principal, 2026-12-04):** *"verify the delta mechanically, absorb whatever it actually contains, then re-anchor and re-lock."* Target of record confirmed: `main` @ `7c6731d`.

**A.1 Mechanical verification of `90dd6332..7c6731d6`** (base fetched locally via `git fetch --deepen=200`; ancestry confirmed; full evidence `08`–`18`, verdict `17`):

| Property | Finding |
| :-- | :-- |
| Commits | **68** (`ahead_by 68`, `behind_by 0`) |
| Files removed | **0** — purely additive |
| `vitest.config.ts` | additive only: +23 healthcare audit-spec includes, **0** excludes |
| Test weakening | `.only`/`.skip`/`.todo`/`xit`/`xdescribe` = **0**; only 2 `.skipIf(!posix)` (Linux-runnable platform gate; `deployFrontendGate` 21 tests green; **0 skipped suite-wide**) |
| Migrations | **14 added** (13 healthcare program + dispatch fix `20270127000000`), **2 modified**, **0 deleted** |
| The 2 modified migrations | `20261028000000_construction_projects.sql`, `20261102000000_remove_legacy_pos_pin_non_retail.sql` — **convergent/idempotency hardening only**; catalog shape unchanged; harness `construction_projects_convergence.test.js` asserts re-apply == clean replay *entry-for-entry* (CI marks it LEGACY-BLOCKED) |
| Product code (`src/`) | healthcare program + queue feature (PR #388) + shared PWA/cache infra; dispatch fix (PR #387) is migration-only |
| Open items | **WP-19b** & **WP-20** still OPEN (`isRpcMissingError` base 0 → head 4; no SMTP/realtime-health repo change) |
| `run.mjs` | default release run now `--exclude`s the 8 `healthcare-*.test.ts` live specs (per-PR vs nightly live-gate split, `f6b7d42`) — **not a disable** |

**Conclusion:** the delta is **additive and status-neutral**; it contradicts no register defect status and weakens no test. Safe to re-anchor.

**A.2 Absorbed (stale facts corrected in the register):**
- Default suite `390/390` → **`394/394` files (`2768` tests)** at target.
- §4 Gate-C table scope `187` → **`188`** (+`clinical_consultation_addenda`).
- Recorded: 2 convergent construction migrations (Gate-C identity by `regprocedure`, never file hash); `run.mjs` live-gate split; WP-19b/WP-20 open; post-register merges PR #387 (dispatch) & PR #388 (queue) with no status change.

**A.3 Re-anchor & re-lock:** `docs/audit/health-vertical/defects.md` bumped **`v1.1` → `v1.2` (LOCKED SSOT)**, As-Of re-anchored to `arena/863f6b60-ledgr-react` @ `7c6731d`, changelog row added, Non-Local Environments + §3 + §4 corrected. **No defect status, severity, or WP manifest state was changed.**

**A.4 Residual caveat carried to Gates C/I:** the 2 convergent migrations mean **migration file hashes at target ≠ hashes staging/prod applied**. Gate C replay-identity must therefore compare by **`regprocedure`/object identity and catalog shape**, and must reconcile staging's 6 MCP-created versions (`20261203121602`–`121740`, absent from the repo) against the repo's 8 unapplied migrations (`20270120000000`–`20270127000000`). Recorded in the register v1.2 Non-Local Environments line.

**A.5 Confirmation — register v1.2 carries the v1.1 amendments (housekeeping 9(c), 2026-12-04T10:17:36Z):** mechanically re-verified — `git diff 7c6731d 2bceb41 -- docs/audit/health-vertical/defects.md` = **10 insertions / 9 deletions**, every hunk purely the v1.1→v1.2 re-anchor (version/As-Of/Generated-At headers, changelog `v1.2` row, `390/390`→`394/394`+`2768`, `187`→`188`, convergent-migration + live-suite wording); **zero defect-status, severity, or WP-manifest changes**; and `git diff 2bceb41 HEAD -- docs/audit/health-vertical/defects.md` = **empty** (register untouched since the v1.2 lock). The same housekeeping item's date-reconciliation note has been applied per the principal's instruction — see `qualification/waiver-ledger.md` header. **9(c) COMPLETE.**

---

*Phase 0 stops here per the one-phase-per-session rule. Repository changes in this phase are **documentation-only**: the addition of `qualification/`, the `v1.2` re-anchor of `docs/audit/health-vertical/defects.md`, and a scoped `.gitignore` negation (`!qualification/artifacts/**`) so engagement evidence is tracked despite the repo's global `*.log` rule (without it, 17 of 19 artifacts were silently untracked). **No product code (`src/`), migration (`supabase/`), test (`tests/`), or CI workflow configuration was modified**, and no defect status was altered.*

---

## Addendum B — BLOCKED(2)→CI-pass: enumeration of every historical CI outcome (amendment 1, recorded 2026-12-04T10:38Z)

**Binding amendment (Phase-1 approval):** *"BLOCKED(2)→CI-pass is itself a finding: register as the first Core-register finding (WP-mapped); enumerate all historical BLOCKED(2) CI outcomes as a `baseline.md` appendix before Gate A completes; flag any never-run-green check in the risk register."* This appendix satisfies the enumeration and the never-run-green flag (risk register **R-13**, `coverage-map.md` §5); the finding is registered as **CORE-001** (`qualification/findings-core.md`). Committed **before Gate A completes**, per the amendment.

### B.1 Mechanism (verified in-repo, 2026-12-04)

1. `tests/release/run.mjs` unconditionally appends a `LEGACY.<spec>` **BLOCKED** outcome for **every** `tests/database/*.test.js` present at the run's tree ("Not executed: fixed/shared bootstrap or alternate legacy replay contract not yet ported"). 21 specs at HEAD; **12** at job introduction; files added monotonically (2026-08-15 → 2026-11-20), **none ever deleted** (`blocked2-git-facts.log`).
2. `tests/release/gate.mjs#evidenceExit`: any FAIL → 1; else any BLOCKED → 2; else PASS → 0. With ≥12 LEGACY BLOCKED always present, **rc=0 is unreachable** — the job can never exit 0.
3. `.github/workflows/ci.yml` (release-evidence job, added `4363e77` 2026-09-22; rc-mapping added `9414c1c` 2026-09-23 "ci: allow BLOCKED evidence gate to pass (FAIL still fails)"): **rc=1 → CI fail; rc=2 → `exit 0` ("documented gate"); rc=0 → pass.** Additionally, the `assertLocalOnly` refusal path (`run.mjs` line 10 — external DB configuration or stray argv → `exit 2`) surfaces as **CI green** since the mapping.

### B.2 Enumeration method and environment constraint

All CI runs since job introduction (`2026-09-22`, commit `4363e77`) through `2026-12-04T09:44Z` were enumerated at **run + job level** via `api.github.com` (`blocked2-jobs-sweep.sh` → `blocked2-jobs.tsv`, 561 rows; run inventory for all workflows: `blocked2-run-inventory-all-workflows.tsv`, 2,629 rows). **Per-run log contents are NOT retrievable from this sandbox**: the job-log endpoint 302-redirects to `*.blob.core.windows.net`, outside the egress allow-list (fetch dies with `EOF`; attempt-1 evidence: `blocked2-ci-sweep.sh|.log`). Per-run BLOCKED counts are therefore derived **structurally**: for each run's `head_sha`, the count of `tests/database/*.test.js` in that tree gives the exact `LEGACY.*` count (488/538 unique trees resolved locally; +35 after fetching `refs/pull/*/head`; **15 unresolved** — fork/deleted heads). All GitHub Actions artifacts (`r13-local-evidence`, `r13-nightly-evidence`) carry 7-day retention (52 metadata rows survive; newest `2026-12-04T09:08:43Z`, evidence.json ≈ 82.7 KB — `blocked2-artifacts.tsv`), and blob contents are egress-blocked regardless.

### B.3 Results — every historical BLOCKED(2) CI outcome

| Window (job = "Isolated release evidence (R13)") | Runs | Job outcomes | BLOCKED(2) semantics |
| :-- | :-: | :-- | :-- |
| **Pre-mapping** (`4363e77` 2026-09-22 → `9414c1c` 2026-09-23T20:38:21Z) | **19** | **19 failure · 0 success** | rc=2 → **CI FAIL** (honest era): every one of these runs was a BLOCKED(2) outcome that correctly failed CI |
| **Post-mapping** (`9414c1c` → 2026-12-04) | **520** | **379 success · 122 failure · 19 cancelled** | **379 BLOCKED(2)→CI-PASS outcomes.** Job success ⇒ the evidence step exited 0 ⇒ run.mjs rc=2 (rc=0 unreachable, B.1) ⇒ mapped to green. Each carried **12–21 never-executed live DB checks** |
| Runs without the job (NO_JOB) | 22 | — | 10 `push`/main + 12 arena-branch PR runs whose heads predate/lack the job — excluded from the counts above |

**Per-run LEGACY count distribution** (523 resolved head trees; `blocked2-headtree-legacy-counts.tsv`): 12×42 · 14×59 · 15×2 · 16×15 · 17×185 · 18×3 · 19×127 · 20×73 · 21×17. The **15 unresolved** head trees cannot be proven ≥1 legacy file from this sandbox; all resolved trees — including every main-line run — are ≥12. Fail-closed treatment: those 15 runs are **not** claimed as all-pass, and the structural argument above does not depend on them (the job's own success still implies rc∈{0,2}; rc=0 would additionally require all 43 mapped suites to have produced evidence artifacts with an empty `tests/database`, contradicted by every resolved tree in the window).

**Never-run-green checks (risk-register flag):** the **21 dormant `tests/database` specs have never executed in CI** — `construction_projects_convergence.test.js` (NV-05, stays OPEN until Gate C executes it per the binding amendment) and its 20 siblings. Gate C executes all 21 for evidence; CI wiring is deferred to a post-qualification WP recommendation (amendment 2). The release-evidence job itself has **never** produced a fully-executed (rc=0) outcome — its 379 green signals all mean "no FAIL among executed checks", never "all checks executed".

### B.4 Disposition

- **Finding:** `qualification/findings-core.md` **CORE-001** (P2 operational/assurance-integrity, OPEN, WP-mapped: interim control = `test-plan.md` §1.6 BLOCKED ≠ qualification PASS; remediation = Gate C execution + post-qualification CI rewiring WP; canary class owner = J6).
- **Risk register:** **R-13** added (`coverage-map.md` §5), alongside R-06 (dormant assurance) and R-12 (canaries, redefined to 8 per amendment 3).
- **Waiver ledger:** unaffected — no waiver exercised; this is a registered finding, not a waiver.
- **Evidence:** `qualification/artifacts/blocked2-{jobs-sweep.sh, jobs-sweep.log, jobs.tsv, run-inventory-all-workflows.tsv, headtree-legacy-counts.tsv, git-facts.log, artifacts.tsv}`; attempt-1 `blocked2-ci-sweep.{sh,log}` (log-egress failure record).

*Addendum B recorded 2026-12-04 (`date -u`), Phase 1.5 amendments, before Gate A completes. No product code, tests, migrations, or CI configuration were modified.*

### B.5 Pre-D controlled legacy-port execution (recorded after the historical snapshot)

**Preservation of the historical record:** B.1–B.4 describe the repository and CI history as it stood when this appendix was recorded. In particular, their blanket `LEGACY.<spec>` and “never executed in CI” statements are not rewritten: no post-change CI run is claimed here.

At this pre-D refresh, the local release harness mapped `legacy-database-ports.test.ts` in `gate.mjs` and ran every one of the 21 standalone `tests/database/*.test.js` sources serially through the owned-fixture adapter. **Pre-D refresh (2026-12-04): 13 PASS / 8 explicit BLOCKED / 0 unclassified**; the per-source record is `qualification/artifacts/R7-legacy-database-ports.json` and the current-contract port matrix is `qualification/legacy-database-porting-triage.md`. The earlier 10 PASS / 11 BLOCKED snapshot is retained as historical evidence. This discharges the former *unattempted local execution* condition, not the then-eight remaining port/reconciliation obligations and not production equivalence.

A historical full `npm run test:release` aggregation emitted exactly those **21** `LEGACY.PORT.*` rows (**13 PASS / 8 BLOCKED**) and **zero** generic `LEGACY.<spec>` fallback/duplicate rows. The sanitized historical inspection is `qualification/artifacts/R7-release-legacy-aggregation.json`; its **pre-Session-2** overall result was **1092 PASS / 2 FAIL / 48 BLOCKED** with command exit **1**, from then-open `MFG.RETEX.OVERRETURN-CLAMP` and decision-pending `R04.FINANCIAL.ASSIGN-COST-CENTRE-COMMAND`. It remains evidence of aggregation behavior, **not** a green release claim.

**Session-2 pre-D refresh (2026-12-04):** after the repository remediations for MFG-001 and CORE-003, a fresh default-profile full aggregation was **1103 PASS / 0 FAIL / 48 BLOCKED** (command exit **2**, BLOCKED-only). The sanitized summary is `qualification/artifacts/R7-release-session2-aggregation.json`; it records the two repaired outcomes as PASS. This historical snapshot predates the deliberate CORE-005 expected-failure extraction.

**Post-D refresh (2026-12-04):** `workflow_accounting.test.js` is no longer a release-evidence BLOCKED row. The strict CORE-005 contract separately requires its exact audit-chain verifier failure, while the release aggregation is **1103 PASS / 0 FAIL / 47 BLOCKED** (exit **2**). Scheduled nightly validates a committed 47-ID allowlist: unknown BLOCKED IDs and allowlisted IDs that no longer remain BLOCKED fail; the reviewed current set does not. Sanitized summary: `qualification/artifacts/R7-release-session2-post-d-aggregation.json`. This remains local disposable evidence, not production equivalence.

---

## Addendum C — Round 4: deploy-posture premise SUPERSEDED + live-on-production snapshot (recorded 2026-12-04T14:18Z)

**C.1 Supersession of A.4's reconciliation task.** A.4 required Gate C to reconcile "staging's 6 MCP-created versions (`20261203121602`–`121740`, absent from the repo)" against "the repo's 8 unapplied migrations (`20270120000000`–`20270127000000`)". **Live-verified 2026-12-04: that task is moot.** Both clouds' `supabase_migrations.schema_migrations` hold exactly **239 rows = the repo's migration files, 1:1** (latest `20270127000000`); no MCP-created versions remain in either ledger; zero unapplied migrations. Application timeline (GitHub Actions `Deploy` workflow): prod received `20270114`–`20270126` at 2026-12-04T04:42:55Z (`workflow_dispatch` run 47268587654, sha `0b65c6e` = PR #386 merge) and `20270127000000` at 09:12:21Z (run 47304338693, sha `7f7d758` = PR #389 merge); staging received all 14 at 05:51:16Z (push run 47276909064, sha `6d9cac5` = PR #387 merge); the PR #385 staging deploy (2026-12-03T20:51:36Z) **failed at "Link & migrate staging database"** (step log unobtainable from the sandbox — results host outside egress). `created_by` is NULL across all rows in both ledgers; attribution rests on CI run metadata only.

**C.2 A.4's replay-identity guidance stands — and is now load-bearing.** Round 4 found prod-side content drift in **both directions**: the 8-arg `create_project`/`update_project` overloads persist on prod although `20261107000000` explicitly DROPs them (staging lacks them) — **R4-F4**; and in-band `sync_invoice_amount_due` (`20260817000000`) is present on staging but **absent from prod** — **R4-F6**. Applied content ≠ repo content is real; Gate C must keep comparing by `regprocedure`/catalog shape, never file hash. *(Round-5 correction, 2026-12-04T15:05:36Z: the R4-F6 half is **withdrawn** — round-5 §2c proved the migration is two-branched and deliberately installs no trigger on prod's GENERATED `amount_due` shape; documented by design, 0/742 rows disagree. R4-F4's direction stands, and round-5 §2d extends the pattern: 10 prod-only trigger functions, none with a repo `CREATE TRIGGER`.)*

**C.3 Deploy posture (current, verified).** Staging: automatic on push to `main`. Production: `workflow_dispatch(environment=production)` or a `v*` tag only. The `Production` GitHub environment has **no required-reviewers rule** (branch-policy only; `can_admins_bypass: true`) — `deploy.yml`'s comment claiming a reviewer gate is false against live configuration (**R4-F5**). All three production dispatches were triggered by user account `gremu-ship-it` — the same account that merged PRs #385–#389 (user account ⇒ no org audit log). Migrations are applied by `scripts/ci/supabase-link-and-push.sh` (`supabase link` + `db push`, per-migration transactions, documented drift-repair that marks remote-only versions `reverted` and re-pushes once).

**C.4 Live-on-production snapshot (round-4).** All 239 migrations applied @ `20270127000000`; both frontends (prod + staging aliases) serve `7f7d758` / target `20270127000000`. **Out-of-band estate, prod-only:** 15 tables (none repo-created, none referenced by `src/`; 2 PHI tables hold 1 clinical row each under a tenant-isolation-BROKEN policy — `OR (auth.uid() IS NOT NULL)`; 11 of 15 grant `anon`+`authenticated` DML incl. TRIGGER), 6 SD functions (incl. anon-executable enumeration oracle `find_user_by_email` and unpinned-search_path `log_table_change`), 5 extra overloads, 10 prod-only trigger functions, `ensure_rls` event trigger. Realtime publishes 7 tables (4 PHI) with DEFAULT replica identity; the prepared-but-not-applied removal migration lives at `qualification/prepared-migrations/` (deliberately outside the db-push path). Incident status: `TRF-0006-CS6S` received; 9-arg RFI overload gone; `construction_rfis` empty; 8/8 services healthy. Findings **R4-F1…R4-F6** routed to principal decision. No product code, tests, live schema, or existing CI jobs were altered; round-4 repo additions are the `.gitignore` env block, the new additive `secret-scan.yml` workflow, and the prepared (unapplied) migration file.

*Full census + evidence: `qualification/round-4-production-reconciliation.md` + `qualification/artifacts/R4-production-reconciliation-live.log`.*
