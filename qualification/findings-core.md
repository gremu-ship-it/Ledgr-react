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

*Register created 2026-12-04 with exactly one finding (CORE-001). Subsequent Core findings append below with `date -u` timestamps.*