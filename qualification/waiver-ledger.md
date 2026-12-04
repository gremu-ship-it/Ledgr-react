# Ledgr ERP — Release Qualification: Waiver & NOT-VERIFIED Ledger

**Engagement:** Release qualification of Ledgr ERP (core platform + Construction, Manufacturing, Retail/POS, Health & Clinic).
**Target of record:** branch `arena/863f6b60-ledgr-react` @ `7c6731d67296026b2bb4908defbe2ef90bf193fd` (HEAD of `main`, merge of PR #388).
**Register of record:** `docs/audit/health-vertical/defects.md` **v1.2 (LOCKED SSOT)**, re-anchored to `7c6731d`.
**Baseline:** `qualification/baseline.md` — **Phase 0 GREEN** (certified 2026-12-04).
**Ledger opened:** 2026-12-04T07:16:55Z (`date -u`, authoritative UTC clock).

> This ledger is the single source of truth for (1) every waiver exercised during qualification and (2) every item left **NOT VERIFIED** with a declared reason. Phase 4 (`qualification/qualification-report.md`) reproduces the **Roles of Record** header below verbatim and summarizes the populated tables. It is maintained by the qualification agent; **no waiver is effective until recorded here with a named human owner's written authorization.**

---

## Roles of Record (appointment header)

**Appointment date (recorded):** **2026-12-04** — by **Alexander Gremu**. Received and durably recorded by the qualification agent at **2026-12-04T07:16:55Z** (`date -u`, authoritative UTC clock).

> **Date-reconciliation note (principal).** *"Date reconciliation (principal): the appointment recording date `2026/4/12` was supplied in D/M/Y convention and means 4 December 2026 (2026-12-04), the same calendar day as the ledger-open timestamp. Record the appointment date as 2026-12-04 with this note."* — **Alexander Gremu, release owner & security/data-protection owner of record.** Applied by the qualification agent at 2026-12-04T10:17:36Z (`date -u`). The originally supplied string `2026/4/12` is preserved within this note for the audit trail; this closes the reconciliation the header had expressly reserved to the principal.

| Role | Holder | Authority |
| :-- | :-- | :-- |
| **Release owner of record** | **Alexander Gremu** — Developer, Legacy Systems | Ship / no-ship decisions for Ledgr ERP. **May** waive **P1** and **NOT-VERIFIED** items **in writing with residual-risk acceptance**. **May NOT** waive **P0**, and **may NOT** waive a **Gate D RED**. |
| **Security / data-protection owner of record** | **Alexander Gremu** — Developer | **Sole waiver authority** for **Gate D automatic-RED** findings (PHI / financial exposure, credential leaks). Waiver requires **written authorization + remediation evidence**. |

**Hard governance constraint (applies to both roles):** **Neither role may be held by an AI agent or by a "session user."** The qualification agent records, executes, and reports; it **never** acts as a waiver authority, never self-appoints an owner, and never treats the conversational "session user" as the owner of record. A waiver is effective only when this ledger cites the named human owner above and their written authorization. This is consistent with the engagement's fail-closed rule: **PHI / financial exposure to an unauthorized principal is an automatic RED that the release owner alone cannot waive** — only the security / data-protection owner may waive it, in writing, with remediation evidence.

---

## Part 1 — Waiver ledger

*One row per waiver. A waiver is **effective** only when Status = `EFFECTIVE`, the Owner is a named human role-holder from the header above, and the Written Authorization reference points to a durable artifact. Rows with Status `REQUESTED` / `DENIED` / `EXPIRED` are recorded for audit but do **not** clear a gate.*

| ID | Date (UTC) | Gate / Check | Finding (ID + one-line) | Severity | Waiver Type | Owner (role + name) | Written Auth Reference | Residual-Risk Acceptance | Remediation Evidence (if Gate D) | Status |
| :-- | :-- | :-- | :-- | :-: | :-- | :-- | :-- | :-- | :-- | :-: |
| — | — | — | *No waivers exercised to date.* | — | — | — | — | — | — | — |

**Waiver-type vocabulary:** `P1-WAIVER` (release owner) · `NOT-VERIFIED-WAIVER` (release owner) · `GATE-D-RED-WAIVER` (security/data-protection owner, sole authority).

---

## Part 2 — NOT-VERIFIED ledger

*One row per item that could not be executed against a live engine in this environment, with the declared reason and the layer that would be required to close it. Carried from `qualification/baseline.md` §3 (environment ledger) and the register's NOT-VERIFIED disclosures. An item moves to `CLOSED` only when a live-executable run produces a passing artifact referenced in the row.*

| ID | Date opened (UTC) | Layer / Item | Reason NOT VERIFIED | Runtime required to close | Owner of the gap | Status |
| :-- | :-- | :-- | :-- | :-- | :-- | :-: |
| NV-01 | 2026-12-04 | Supabase Edge Functions (`supabase/functions/*`: `ai-chat`, `send-invoice`, `invoice-open`, `process-invoice-automation`, clinical invite/RBAC, `api`, webhooks, `export-my-data`, …) | Only `tests/release/edge-loader.mjs` shims executed; real Deno edge runtime unavailable in sandbox | Disposable cloud Supabase stack (or real functions runtime) | Security/infra (WP-19b adjacent) | OPEN |
| NV-02 | 2026-12-04 | GoTrue auth server (live JWT minting, invite/OTP/magic-link, `auth.uid()`/role-claim refresh, session revocation) | No live GoTrue; role claims simulated via `set_config('request.jwt.claim.*')` + `set local role` | Real Supabase GoTrue | Security/infra | OPEN |
| NV-03 | 2026-12-04 | Supabase Realtime WAL→WSS broadcasts with RLS-filtered payloads (`DEF-11`, `DEF-18b`) | No Realtime server; staging `realtime` is `db_connected:false` / `replication_connected:false`, `pg_publication_tables` = 0 rows (write hold) | Real Supabase Realtime + staging replication health (WP-19b) | Ops/infra (WP-19b) | OPEN |
| NV-04 | 2026-12-04 | PostgREST (live cloud REST/schema-cache/roles behavior) | Only local TLS PostgREST-shaped stub in the PWA harness | Real Supabase PostgREST | Security/infra | OPEN |
| NV-05 | 2026-12-04 | `tests/database/construction_projects_convergence.test.js` (convergent-migration replay parity) | Harness exists but `run.mjs` marks `tests/database/*` LEGACY-BLOCKED — not executed in the CI default path | Port harness into an executed release suite, or run manually against disposable PG | Qualification agent (Gate C) | OPEN |
| NV-06 | 2026-12-04 | SMTP delivery (`ENV-SMTP-01`: `smtp_host: null` on staging & prod; staging `site_url` points at prod origin) | Ops/infra configuration item; not a repo-executable check | Configured + live-tested SMTP on staging AND prod (WP-19b) | Ops/infra (WP-19b) | OPEN |
| NV-07 | 2026-12-04 | Dormant retail 12-scenario audit chain (`tests/retail/retail-scenario.test.ts`, 16 tests) — opened at Gate A | Asset executed this gate and FAILED in `beforeAll` (stale vs two legitimate product evolutions: `pos_terminals.code` NOT NULL, `20261209000000`; `post_pos_sale` EXECUTE revoked → `post_pos_sale_plan_gated`, `20261211000000`) — triaged **stale test**, registered RETAIL-001 (P2, `qualification/findings-retail.md`). **UPDATE 1 (2026-12-04):** fixture repaired in a separate isolated commit `2d8a621` (seed + terminal `code` + 7× wrapper swap; assertions byte-identical) and re-executed: **14/16 pass, exit 1** (`A-06-retail-scenario-repaired.log`). The 2 failures were stale *expectations* vs the wrapper's pre-validation — registered RETAIL-002 (P2). **UPDATE 2 / CLOSURE (2026-12-04, round 2):** principal approved **option (a)** — assert SQLSTATE + zero writes, no message text — implemented in isolated commit `fc8d200`; full re-run **16/16 PASS, exit 0** (`qualification/artifacts/A-07-retail-scenario-option-a.log`). RETAIL-001 and RETAIL-002 CLOSED; passing artifact referenced in this row per the ledger rule. CI wiring remains a post-qualification WP recommendation (binding amendment 2: not done in-run; R-06 stays a standing risk until wired). | ~~Principal adjudication~~ → DONE (`fc8d200`); CI wiring = post-qual WP | Qualification agent | **CLOSED** (2026-12-04) |
| NV-08 | 2026-12-04 | **Production restore drill** (health-vertical backup/restore) — opened at Gate A reclassification | The Gate A drill that DID execute (`healthcare-backup-restore-drill`, A-05 1/1) is a **local export/restore parity drill**: 25 healthcare tables JSON-exported (modeling `dataBackupService.ts` + `verify-backup.sh` coverage) and restored into a second independent embedded PG 17.10 database with 100% row-count/data parity. The **production (or staging) restore drill is NOT RUN** — it requires an authorized environment window; `authorization.md` is incomplete (local-only constraint stands). Per principal directive 2026-12-04 the Gate A drill is labelled *local export/restore* and the production drill is recorded NOT RUN under a human owner. | Human owner (Alexander Gremu) executes a restore drill on an authorized staging/production backup with a written record; then this row closes. **Per principal directive 2026-12-04 item 3: the DEF-12 recovery stays an OPEN P0 on the Health register until this drill is done by a human — this row is its closure path; Health's verdict is blocked by it (Part 3 rule 2; `gate-a-reclassification.md` §11.3).** | Human owner (release owner) | OPEN |
| NV-09 | 2026-12-04 | **Construction progress-certificate → retention → invoice → payment E2E chain** — opened at Gate A reclassification | Mandated Gate A "new work" leg, **NOT RUN** (fail-closed): no live asset executes the business chain. Existing coverage is schema/RPC-level (`20261031000000`/`20261031000001`, `create_valuation` / `create_certificate_from_valuation` / `generate_invoice_from_valuation`) with green T1 unit specs (`constructionValuationsMigration`, `paymentCertificatesMigration`, `constructionExistingSchemaConvergence` — inside 394f/2768t) and migration-convergence CPA families (82 PASS, schema-identity not business journey). T1 is not live-engine journey evidence. Construction vertical verdict: **NOT VERIFIED** (`qualification/gate-a-reclassification.md` §4). | Build + execute the E2E probe (project → valuation → certificate → retention ledger → invoice → payment, asserting ledger rows, GL, numbering) against embedded PG; or written acceptance of T1 coverage + this NOT-RUN record | Qualification agent (follow-up session) | OPEN |
| NV-10 | 2026-12-04 | **Cross-branch isolation family (8 surfaces)** — `BRANCH.read` / `create` / `modify` / `reports` / `inventory` / `customers` / `financial` / `cross-branch-admin` stubs in `tests/release/database.test.ts` | Round-4 item 7: principal offered real replacing tests **or** a NOT-VERIFIED listing; **NOT VERIFIED chosen**. The stubs cite audited, demonstrated escape paths: core tables carry org-wide `is_business_member` / `can_write_*` policies with no branch predicate (R08.7 audit; `20260728000008` loops), so real replacing tests would either assert isolation the schema does not enforce (false PASS) or fail against known org-wide policies (suite-semantics change). Branch-scoped policy reshaping + a signed NULL-branch row-semantics contract (DEC-03 extension) is a product/policy decision outside this engagement. Proven branch-scoped coverage is unaffected and stays: R08 POS-shift family (`can_access_branch` SELECT), `post_pos_sale` server-side scope, `pos_terminals` admin sealed (one-sided). Per-surface citations of record: the `BRANCH_AUDIT` strings. | Branch-scoped policy reshaping + signed contract, then real two-org tests per surface | Product/Security (policy decision) → Qualification agent (tests) | OPEN — **registered as finding CORE-002** in `qualification/findings-core.md` (round-5 item 4, 2026-12-04T15:05:36Z); **Core verdict NOT VERIFIED** pending the principal's branch-isolation decision |

---

## Part 3 — Governance rules (encoding the appointment)

1. **Ship / no-ship** is decided by the **release owner** (Alexander Gremu). The agent reports gates and risks; it does not decide ship/no-ship.
2. **P0 findings are not waivable** by the release owner. A P0 that is open blocks the verdict regardless of waiver.
3. **Gate D RED** (confirmed PHI / financial exposure to an unauthorized principal, or credential leak) is an **automatic RED**. The **release owner may NOT waive it.** Only the **security / data-protection owner** (Alexander Gremu) may waive it, **in writing, with remediation evidence** recorded in Part 1.
4. **P1 and NOT-VERIFIED** items may be waived by the **release owner in writing with residual-risk acceptance** (Part 1, `P1-WAIVER` / `NOT-VERIFIED-WAIVER`).
5. **No AI agent / session-user authority.** The qualification agent maintains this ledger and executes gates; it cannot be, appoint, or stand in for either role-holder.
6. **Fail closed.** Any gate that cannot be executed against a live engine is recorded **NOT VERIFIED** (Part 2), never silently passed. A silently-passing canary invalidates its gate (Gate J).
7. **Dates** are taken from `date -u` and are monotonic. The principal-supplied appointment recording date (string `2026/4/12`) was **reconciled by the principal to 2026-12-04** (D/M/Y convention = 4 December 2026 — see the header's date-reconciliation note); the agent's own timestamps are separate and authoritative for ordering.

---

*End of ledger header. Parts 1 and 2 are populated as gates execute. Phase 4 reproduces the Roles-of-Record header above in `qualification/qualification-report.md`.*
