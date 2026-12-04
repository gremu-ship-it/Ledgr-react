# Core Platform — Findings Register

**Vertical:** Core (finance/approval backbone, platform-wide assurance infrastructure)
**Target of record:** `arena/863f6b60-ledgr-react` @ `7c6731d67296026b2bb4908defbe2ef90bf193fd`
**Created:** 2026-12-04 (`date -u`) — first Core-register finding, per the binding Phase-1 approval amendment ("BLOCKED(2)→CI-pass is itself a finding: register as the first Core-register finding, WP-mapped").
**Severity rubric (locked):** patient safety > financial integrity > security/privacy > operational/other.
**Minimum fields (binding):** ID · severity · status · evidence pointer · WP mapping.
**Register discipline:** this register is created at first finding per `test-plan.md` §1.9; health findings remain in `docs/audit/health-vertical/defects.md` v1.2 only.

---

## CORE-001 — R13 release-evidence job structurally passes CI on BLOCKED(2); 21 legacy DB specs never execute in CI

| Field | Value |
| :-- | :-- |
| **ID** | CORE-001 |
| **Severity** | **P2 — operational / assurance-integrity** (locked rubric). Not P1: the pass-mapping is deliberate and documented in `ci.yml` ("documented gate, not a defect"), and no data exposure is implied. Ranked above ordinary P2 because it undermines the trust basis of every green CI signal across all verticals. |
| **Status** | **OPEN** |
| **Finding** | `tests/release/run.mjs` unconditionally emits a `LEGACY.<spec>` **BLOCKED** outcome for every `tests/database/*.test.js` present at the run's tree (12 at job introduction `4363e77` 2026-09-22; **21 at HEAD**; files added monotonically, none ever deleted). `gate.mjs#evidenceExit` returns **2** whenever any BLOCKED and no FAIL. `.github/workflows/ci.yml` (release-evidence job, "Run isolated release evidence") maps **rc=2 → `exit 0`** (since `9414c1c`, 2026-09-23, "ci: allow BLOCKED evidence gate to pass"). Consequences: (1) the job **can never exit 0** — its green UI state means "no FAIL", **not** "all live checks executed"; (2) the **21 legacy DB specs have never run green in CI** (dormant assurance, R-06); (3) the `assertLocalOnly` refusal path (`run.mjs` line 10: external DB configuration or stray args → `exit 2`) **also surfaces as CI green** — an environmental refusal is indistinguishable from a pass in the UI. |
| **Evidence pointer** | `qualification/baseline.md` **Addendum B** (enumeration of all CI runs since 2026-09-22 at run+job level; per-run BLOCKED derivation; log-level non-retrievability recorded as an environment constraint — job logs redirect to `*.blob.core.windows.net`, outside sandbox egress); `qualification/artifacts/blocked2-jobs-sweep.sh|.log`, `blocked2-jobs.tsv`, `blocked2-artifacts.tsv`, attempt-1 `blocked2-ci-sweep.sh|.log`; `ci.yml` lines ~100–115; `tests/release/run.mjs`, `gate.mjs`, `safety.mjs`. |
| **WP mapping** | Interim engagement control: `test-plan.md` §1.6 — BLOCKED(2) is **never** a qualification PASS (recorded as NOT-VERIFIED/BLOCKED with reason). Remediation path: LEGACY.* outcomes carry `remediation: 'R13'`; **Gate C executes all 21 dormant specs** for evidence (binding amendment; triaged product-defect vs stale-test). **CI rewiring (fail-on-BLOCKED or an explicit per-check suppression ledger) is deferred to a post-qualification WP recommendation — not done in-run** (binding amendment). Canary class owner: **J6** (evidence canary, owning gate K/K2). Risk register: **R-13**; related R-06 (dormant assurance), R-12 (canaries). |
| **NV linkage** | NV-05 (`construction_projects_convergence.test.js`, LEGACY-BLOCKED) stays OPEN until executed in Gate C. |

**Disposition rule:** CORE-001 is a qualification finding about the *assurance system*, not a product defect; it does not block any gate verdict by itself, but every gate that consumes R13 evidence must record BLOCKED outcomes as BLOCKED rows (never PASS) per §1.6, and Phase 3 vetting re-checks that no gate silently consumed a BLOCKED result as green.

---

*Register created 2026-12-04 with exactly one finding (CORE-001). Subsequent Core findings append below with `date -u` timestamps.*## K1-F01 — gitleaks not available in CI or the qualification sandbox; manual battery is the scanner of record

| Field | Value |
| :-- | :-- |
| **ID** | K1-F01 |
| **Severity** | **P4 — tooling gap** (locked rubric: documentation/tooling). Not P3: no exposure is implied; the manual battery plus the round-3 canary proof (`K1-R3-canary-P2-P10.log`, 10/10 DETECTED) currently provides equivalent coverage of the committed patterns. |
| **Status** | **OPEN** (registered at Gate K v1, 2026-12-04; round-3 decision appended 2026-12-04T13:54Z per artifact timestamps) |
| **Finding** | The approved scanner gitleaks could not be installed: release assets redirect to `objects.githubusercontent.com` (outside sandbox egress); npm `gitleaks` v1.0.0 is an unrelated 2020 project; no PyPI/Go route. Secret scanning therefore depends on the manual grep battery. Round-3 update: `api.github.com` release metadata IS reachable (latest v8.30.1; asset `gitleaks_8.30.1_linux_x64.tar.gz` confirmed), but the asset host remains outside the allow-list — decision: qualification continues on the manual battery with proven per-pattern detection power; gitleaks CI stays a release-owner WP. |
| **Evidence pointer** | `qualification/gate-k.md` §1, §3b(b); `qualification/artifacts/K1-01-gitleaks-install.log`; `../.gitleaks.toml` header. |
| **WP mapping** | Post-qualification WP: add a gitleaks CI job using the committed `.gitleaks.toml`; re-run K1 under gitleaks once release-asset access exists. No-fixes rule: not done in-run. |

---

## K1-F02 — `.gitignore` omits `.env.development`, `.env.test`, `.env.staging`, `.env.backup`

| Field | Value |
| :-- | :-- |
| **ID** | K1-F02 |
| **Severity** | **P4 — hygiene gap** (locked rubric). Not P3: no live credential exists anywhere in history (K1-05 proves zero committed `.env*` paths beyond the two placeholder templates); this is a prevention gap, not an exposure. |
| **Status** | **OPEN** (registered round-3, 2026-12-04) |
| **Finding** | `git check-ignore -v` at `08830b4`: `.gitignore` lines 28–30 cover `.env`, `.env.local`, `.env.production`; line 14 `*.local` covers `.env.*.local` and `env.local`. **Not covered:** `.env.development`, `.env.test`, `.env.staging`, `.env.backup` — a developer creating any variant with real values gets no ignore protection and could commit it. Mitigating facts: the round-3 ENVKEY canary pattern would flag committed literals, and P10 history scanning is clean. |
| **Evidence pointer** | `qualification/artifacts/K1-R3-check-ignore.log` (per-variant check-ignore output + finding text); `qualification/gate-k.md` §3b(e). |
| **WP mapping** | Release owner's call: add the missing variant lines, or replace `.gitignore` 28–30 with `.env*` + `!.env.example`. No-fixes rule: not done in-run. |

---

*Register created 2026-12-04 with exactly one finding (CORE-001). Subsequent Core findings append below with `date -u` timestamps. K1-F01/K1-F02 appended 2026-12-04 (Gate K round-3).*
