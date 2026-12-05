# R7 legacy database-spec execution / porting triage

**Current evidence:** 2026-12-04 UTC

**Scope:** all 21 historical `tests/database/*.test.js` standalone scripts

**Environment:** local-only, disposable Embedded PostgreSQL fixtures; no cloud connection, DDL/DML, deployment, configuration write, or secret retrieval.

## Method

`tests/release/legacy-database-runner.mjs` executes one historical source at a time. It rejects ambient external database configuration, allocates an owned temporary fixture directory and ephemeral loopback ports, uses a transient CommonJS copy only where needed under the repository ESM package setting, and removes the owned fixture afterward. The runner snapshots/restores the Embedded PostgreSQL `pg_cron`/`pg_net` stub files because several historical fixtures write those platform-extension stand-ins.

The corresponding `tests/release/legacy-database-ports.test.ts` manifest covers the ordinary release-evidence sources. It records a **PASS** only when the focused assertion bundle completes in that controlled local layer. A nonzero historical script is **BLOCKED**, not relabeled as a product failure or suppressed, when its known pre-current-contract fixture/assumption diverges. Raw child output is not retained as qualification evidence.

`workflow_accounting.test.js` is deliberately different: it is owned by the strict `CORE-005` expected-failure contract. That contract invokes the same local runner and requires the exact `verify_audit_chain marked … rows invalid` audit-chain reason with a nonzero exit. A pass, timeout/setup failure, signal, wrong exit code, or different failure text fails CI. It is therefore not a release-evidence BLOCKED row and cannot disappear as a generic missing-port fallback.

**Current post-D result:** all **21/21** sources remain locally executed: **13 PASS / 7 release BLOCKED / 1 strict CORE-005 expected failure / 0 unclassified**. The pre-D 13/8 evidence remains a historical snapshot. Current post-D aggregation is **1103 PASS / 0 FAIL / 47 BLOCKED** (exit 2), with CORE-005 separately verified as red-for-the-required-reason and the 47-ID nightly allowlist current: `qualification/artifacts/R7-release-session2-post-d-aggregation.json`.

> A PASS below means the historical script's focused assertion bundle completed in the controlled local fixture. It is not a production-equivalence claim and does not convert the legacy fixture's broad-grant setup into a current R13 authorization certification.

## Result matrix

| Historical source | Controlled result | Current disposition |
|---|---:|---|
| `backfill_reconcile_inventory.test.js` | **PASS** — 16/16 | Retained as controlled legacy regression coverage. |
| `construction_projects_convergence.test.js` | **BLOCKED** — 2/12 | Its partial-apply cut marker and foreign-shape assumptions no longer match current migration text; the simulation must be rebuilt before interpreting convergence assertions. **NV-05 remains OPEN.** |
| `cron_jobs_apply.test.js` | **PASS** — 14/14 | Retained as controlled legacy regression coverage. |
| `cron_placeholder_sweep.test.js` | **PASS** — 7/7 | Retained as controlled legacy regression coverage. |
| `inventory_movement_integrity.test.js` | **PASS** | Retained focused migration regression coverage. |
| `paye_reference.test.js` | **PASS** — 10/10 | Retained as controlled legacy regression coverage. |
| `phase10_2_subtype_repair.test.js` | **PASS** — 8/8 | Retained as controlled legacy regression coverage. |
| `phase10_integrity.test.js` | **PASS** — 11/11 | Ported through the current `post_financial_journal` command; retains numbering, reconciliation, hostile-input, and stock assertions without raw journal DML. |
| `phase10_remediation.test.js` | **BLOCKED** | Old mutable-invoice-line and removable-column setup conflicts with later immutable/approval controls and dependent current views; update the fixture contract. |
| `pos_sale_rpc.test.js` | **PASS** — 17/17 | Ported through the current Retail/Growth plan, terminal/branch, command-opened shift, catalogue pricing, H-2 arithmetic, and `post_pos_sale_plan_gated` contract. |
| `post_financial_journal_source_uuid.test.js` | **BLOCKED** | Held-back historical reproduction conflicts with later journal casting and immutable-posted-entry behavior; recast it against current command behavior. |
| `posting_integrity_migrations.test.js` | **BLOCKED** | A derived-UUID fixture now reaches the current non-negative inventory balance guard; rebuild through valid stock commands. |
| `profit_loss_reversal_filter.test.js` | **PASS** | Retained focused migration regression coverage. |
| `public_api_table_convergence.test.js` | **PASS** — 17/17 | Retained as controlled legacy regression coverage. |
| `quick_save_rpc_source_uuid.test.js` | **PASS** — 7/7 | Ported to the current TEXT → UUID → TEXT source-id contract, reconnecting/replanning after each shape change and asserting journal/stock linkage. |
| `rls_security.test.js` | **BLOCKED** — 45/50 | Direct-DML assumptions now meet approval, source-audit, and command-only protections; replace them with supported-command authorization checks. |
| `rpc_reconstruction.test.js` | **BLOCKED** | Historical audit-chain manipulation is rejected by current append-only audit enforcement; port it to inspect, rather than mutate, the current chain. |
| `stock_movement_balance_trigger.test.js` | **PASS** — 31/31 | Retained as controlled legacy regression coverage. |
| `storage_reconstruction.test.js` | **PASS** — 8/8 | Retained as controlled legacy regression coverage. |
| `view_reconstruction.test.js` | **BLOCKED** | The ageing assertion fixes a historic date that no longer agrees with the local clock; make the fixture clock-relative. |
| `workflow_accounting.test.js` | **STRICT EXPECTED FAILURE — CORE-005** | Current command-journal and trigger-derived-stock legs run, then the authoritative `verify_audit_chain` marks fresh synthetic rows invalid. The dedicated contract requires exit 1 plus `FAIL audit chain :: verify_audit_chain marked … rows invalid (…)`; a pass, unrelated crash, or wrong reason fails CI. It is not release BLOCKED accounting, but it remains an open writer/verifier product defect pending reconciliation. |

## Consequence for CORE-001

The former blanket `LEGACY.<spec>` BLOCKED rows have been replaced with controlled per-source outcomes in the release evidence flow. This resolves the **"never attempted"** part of the historical inventory: all 21 sources now execute locally under owned isolation. It does **not** close CORE-001:

1. **Seven** ordinary legacy scripts still need an intentional current-contract port; their release BLOCKED rows remain visible and force `evidenceExit` to return 2.
2. `workflow_accounting.test.js` is not merely a fixture port: its fresh-replay audit-verifier divergence is now separately owned by a strict **CORE-005 expected-failure contract**. It must be reconciled by a product decision/change before it can pass. The contract must not narrow the check, suppress invalid rows, or substitute a private verifier for `verify_audit_chain`.
3. The ordinary PR/main release-evidence job retains its documented `rc=2 → green` mapping, while scheduled nightly now verifies a committed 47-ID allowlist and fails unknown or stale BLOCKED rows. Known reviewed BLOCKED rows are intentionally non-failing in that nightly verifier.
4. No standalone historical result establishes production equivalence.

No product migration, policy, runtime behavior, cloud data, or cloud configuration was changed during this porting triage.
