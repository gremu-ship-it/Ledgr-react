# Mechanical Delta Verification — `90dd6332`..`7c6731d6` (register re-anchor basis)

**Verified:** 2026-12-04T07:11:16Z (`date -u`) · **Method:** local `git` after `git fetch --deepen=200 origin main` (base `90dd633` now present locally; ancestry confirmed) + GitHub compare API cross-check.
**Supporting raw artifacts:** `05`–`05b` (API compare), `08`–`16` (local git probes).

## Verdict: delta is ADDITIVE and STATUS-NEUTRAL. Safe to re-anchor the register.

| # | Property checked | Result | Evidence |
| :- | :-- | :-- | :-- |
| 1 | Base is ancestor of head | **TRUE** | `git merge-base --is-ancestor` → 0 (`08`) |
| 2 | Commit count | **68** (`ahead_by 68, behind_by 0`) | `git rev-list --count` + API (`05`,`08`) |
| 3 | Files removed in delta | **NONE** (purely additive) | API status filter (`05b`) |
| 4 | `vitest.config.ts` change | **Additive only** — adds 23 `tests/audit/healthcare/*` includes; **zero** `exclude` added | diff (`09`) |
| 5 | Test-weakening scan (added lines) | `.only`=0 · `.skip(`=0 · `.todo(`=0 · `xit(`=0 · `xdescribe(`=0 · `.skipIf(`=2 | `10` |
| 6 | The 2 `.skipIf(!posix)` | Platform gate for **shell-script** tests (`deployFrontendGate.test.ts`); `posix = platform !== 'win32'` → **TRUE on Linux → they RUN**. Suite shows `deployFrontendGate (21 tests)` green; **zero skipped tests suite-wide** | `10`, `03` |
| 7 | Migrations | **14 added** (13 healthcare program `20270120000000`–`20270126000000` + dispatch fix `20270127000000`); **2 modified** | `11` |
| 8 | The 2 modified migrations | `20261028000000_construction_projects.sql` + `20261102000000_remove_legacy_pos_pin_non_retail.sql` — **convergence/idempotency hardening only** (guarded DDL + `DO $converged$` re-assertion; `DROP TABLE IF EXISTS` scratch). **No change to resulting catalog shape.** | `12` |
| 9 | Convergence proof | `tests/database/construction_projects_convergence.test.js` reproduces 3 DB states and asserts re-apply is **entry-for-entry identical to a clean replay** (= Gate C `regprocedure` identity property). **Caveat:** lives in `tests/database/`, which `run.mjs` marks **LEGACY-BLOCKED (not executed in CI default path)**. | `12` |
| 10 | Product code (`src/`) scope | Healthcare program + queue feature (PR #388: `AddToQueueModal`, `TriageStation`, `clinicalFlowService`) + shared PWA/cache infra (`cacheWipe`, `swApiCachePolicy`, `queryPersister`, `useAppStore`, `usePermissions`, regenerated `database.generated.ts`). Dispatch fix (PR #387) = **migration-only**, no `src/` change. | `13` |
| 11 | Typed-schema consistency | `database.generated.ts` regenerated; `generate-db-types.mjs --check` **PASS** at target | `04`, `13` |
| 12 | Open-item status | **WP-20 STILL OPEN** — `isRpcMissingError` count base `90dd633`=0 → head `7c6731d`=4 (introduced by DEF-04d shim during WP work; removal still pending). **WP-19b STILL OPEN** — no SMTP/realtime-health repo change. | `14`,`15` |
| 13 | `run.mjs` change | Default `npm run test:release` now `--exclude tests/release/healthcare-*.test.ts` (the documented per-PR vs nightly **live-gate split**, `f6b7d42`). **Not a disable** — healthcare live specs run in a dedicated job. All **8** healthcare release specs are **NEW** in this delta (base had 0). | `16` |

## Facts the register must absorb on re-anchor

1. **Default suite count:** `390/390` → **`394/394` files (`2768` tests)** at target.
2. **Public-table count (§4 Gate C scope):** `187` → **`188`** (+`clinical_consultation_addenda`, `20270125000000`).
3. **As-Of commit:** `90dd6332` → **`7c6731d6`** (qualification target of record).
4. **Two construction migrations rewritten to convergent form** (`20261028000000`, `20261102000000`): file hashes now differ from what staging/prod applied, but **catalog identity is preserved** (convergence harness proves entry-for-entry replay parity). **Gate C must compare by `regprocedure`/object identity, never by migration file hash.**
5. **`run.mjs` excludes healthcare live specs from the default release run** — Gate A/D live execution must invoke `tests/release/healthcare-*.test.ts` directly or via the nightly live-gate job.
6. **Post-register merges with no status change:** PR #387 (dispatch fix `20270127000000`) and PR #388 (triage-queue feature). Neither closes WP-19b or WP-20, nor alters any DEF status.

## Not weakened / not touched
- No product migration was deleted; the 2 edits are idempotency guards, not DDL regressions.
- No test was skipped, todo'd, `.only`'d, or removed.
- No defect status was contradicted by the delta.
