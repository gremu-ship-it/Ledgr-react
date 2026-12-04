# Retail/POS — Findings Register

**Vertical:** Retail/POS
**Target of record:** `arena/863f6b60-ledgr-react` @ `7c6731d67296026b2bb4908defbe2ef90bf193fd`
**Created:** 2026-12-04 (`date -u`) — first Retail-register finding, created at first finding per `test-plan.md` §1.9 (binding Phase-1 approval: per-vertical registers with minimum fields ID · severity (locked rubric) · status · evidence pointer · WP mapping).
**Severity rubric (locked):** patient safety > financial integrity > security/privacy > operational/other.

---

## RETAIL-001 — Dormant retail-scenario (asset B) cannot execute: seed stale against `pos_terminals.code NOT NULL` (2026-12-09)

| Field | Value |
| :-- | :-- |
| **ID** | RETAIL-001 |
| **Severity** | **P2 — operational / assurance debt.** No product impact: the migration is deliberate (backfills existing rows, then sets NOT NULL), and every *active* suite that seeds terminals (`tests/release/fixtures.ts#seedFixture` includes `code`; 43/43 mapped R13 suites green in the 2026-12-04 local run) is unaffected. What is broken is the dormant assurance asset itself. |
| **Status** | **OPEN** |
| **Finding** | `tests/retail/retail-scenario.test.ts` (the 12-scenario E2E audit suite, dormant asset B) fails in `beforeAll`: `insert into public.pos_terminals(business_id,name,branch_id)` at line 136 violates `null value in column "code" ... violates not-null constraint`. The spec was authored at `84da39d` (2026-09-27); `20261209000000_pos_registers_and_shifts.sql` (2026-12-09, lines 15–31) added `code text`, backfilled existing rows, and set `NOT NULL` — ten weeks after the spec was written. Because the spec is **never wired into CI** ("This suite is NOT part of the release gate" — its own header), the drift went undetected for ~10 weeks. **R-06 (dormant assurance never executes) materialized in fact.** **Second, independent drift point (found during Gate A execution):** the spec's sale path calls `post_pos_sale(jsonb)` directly, but `20261211000000_pos_phase_6e3.sql:398` **revokes EXECUTE on `post_pos_sale` from `authenticated`** — the client entry point is now the plan-gated wrapper `post_pos_sale_plan_gated` (defined line 336, granted line 397, forwards at line 381), which the active r06-pos spec calls. Even with the terminal `code` fixed, the dormant spec would fail every sale scenario with `permission denied for function post_pos_sale`. |
| **Triage (binding amendment 2: product-defect vs stale-test)** | **STALE TEST (two drift points, both product-evolution-legitimate).** The schema evolution is correct and backfilled; the EXECUTE revocation is a deliberate plan-gating hardening (the wrapper enforces subscription tiers, R10 quota class); the active product-side seeders and specs all reflect the current contracts; the dormant spec was simply not maintained. No product defect is claimed. |
| **Evidence pointer** | `qualification/artifacts/A-01-retail-scenario.log` (full failure, exit=1, 16 tests skipped in beforeAll — executed 2026-12-04T10:35Z, embedded PG 17.10, 239-migration replay); `supabase/migrations/20261209000000_pos_registers_and_shifts.sql:15-31`; `supabase/migrations/20261211000000_pos_phase_6e3.sql:336-398`; `git log -1 84da39d` (spec authorship 2026-09-27T17:11:57Z). |
| **WP mapping** | **Post-qualification WP (not done in-run, per no-fixes-during-qualification):** (1) one-line spec repair — add `code` to the terminal insert in `retail-scenario.test.ts` beforeAll; (2) re-execute the 12 scenarios; (3) CI-wiring recommendation for the retail leg deferred with the rest of the dormant-asset wiring (amendment 2). **Interim coverage:** the retail journey class is carried in Gate A by probe L1 (`qualification/probes/gate-a-legs.test.ts` — held-order lifecycle on the same disposable-fixture pattern, terminal seeded with `code`) plus the green R13 retail families (R06 POS/stock, R08 shifts, POS.*, BILLING.* outcomes in `A-02-r13-default-suite.log`). |
| **Register notes** | This finding does not change NV-05 or any health-register entry. Gate A's A.1 retail row is recorded **FAIL (stale test)** with this triage; the substantive retail-journey evidence rows cite L1 + R13 families separately. |

---

*Register created 2026-12-04 with exactly one finding (RETAIL-001). Subsequent Retail findings append below with `date -u` timestamps.*