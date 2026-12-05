# Manufacturing — Findings Register (qualification)

**Vertical:** Manufacturing
**Created:** 2026-12-04 (RESUME Session 2, item 5) — first manufacturing register; opened by the exception/correction-path investigation the principal directed for MRP and returns.
**Severity rubric (locked):** patient safety > financial integrity > security/privacy > operational/other.
**Register boundary:** the Manufacturing **GREEN (local scope)** qualification wording and the 7/7 workflow coverage live in `qualification/gate-a-reclassification.md` (verdict table; §11.5). MFG-001 is closed for repository remediation; that local status does not claim a production deployment. This register carries manufacturing findings and classified observations only.
**Evidence layer for this register:** `tests/release/manufacturing-exception-correction.test.ts` — 15 gate-registered probes on an isolated PostgreSQL 17 full migration replay, synthetic tenant, and authenticated `identities.A_owner` RPC calls (the non-member negative uses `identities.B_owner`; refusal transactions roll back). Historical measurement: 14/14 PASS under the old "clamp succeeds" assertion, then 13 PASS / 1 FAIL when `MFG.RETEX.OVERRETURN-CLAMP` was correctly re-pinned. **Session 2 current result:** default **15/15 PASS** and `LEDGR_R13_LIVE_UUID_SHAPE=1` **15/15 PASS**, including the new two-connection cumulative-over-return probe. Sanitized evidence: `qualification/artifacts/R7-manufacturing-exception-correction.json` and `qualification/artifacts/R7-manufacturing-exception-correction-live-uuid.json`. No production/staging mutation occurred.

---

## MFG-001 — Historical material-return over-consumption defect (repository remediation closed)

| Field | Value |
| :-- | :-- |
| **ID** | MFG-001 |
| **Severity** | **P1 — financial integrity.** Reclassified by the principal on 2026-12-04. An authorized writer can create inventory and reduce WIP beyond the net material actually consumed; balanced debit/credit legs do not make the overstatement safe. |
| **Status** | **CLOSED — repository remediation verified locally; production deployment is not implied.** Session 2 installs the guard through `20270202000000_guard_mfg_material_return_net_consumption.sql`: an above-net-consumption return refuses with SQLSTATE `22023` before every write, and the work-order plus component-line locks serialise independent submissions. |
| **Finding** | **Historical vulnerable definition:** `manufacturing_wo_record_return` in `20261105000001_manufacturing_work_orders.sql:1146–1231` validated quantity > 0, WO lifecycle, component membership, and period-open — but **never compared the return quantity against net consumption**. Its counter silently floored with `GREATEST(...)` while stock and the journal posted the full requested quantity. The RPC is the security boundary (SECURITY DEFINER, granted to authenticated), so a UI-side cap would not have closed the contract. **Current definition:** `20270202000000_guard_mfg_material_return_net_consumption.sql` supersedes that function with component/work-order locks, a pre-write `22023` net-consumption guard, and direct subtraction only after the guard. |
| **Measured** | Synthetic WO, component purchase price 10, baseline stock 10: consume 6 → stock 4 (WIP +60 / RM −60). Return 10 — **4 more than consumed — succeeds**: counter → 0 (clamped), stock → 14 (**4 above the pre-consumption baseline; inventory created from nothing**), journal balanced 100/100 at the full 10 × 10, one return transaction of qty 10 recorded. Net for the WO/component: WIP net **credit 40** (production cost credited beyond debited → COGS understated), RM net **+40** (inventory overstated by 4 units never issued). A third inconsistent number also results: `actual_quantity_consumed` = 0 while 6 were consumed and 10 "returned". |
| **Evidence** | Historical observation: `20261105000001:1146–1231` had no cap check; a 10-unit return after consuming 6 changed `{consumed:6, stock:4, transactions:0, journals:0}` to `{consumed:0, stock:14, transactions:1, journals:1}`. Current evidence: `tests/release/manufacturing-exception-correction.test.ts` → `MFG.RETEX.OVERRETURN-CLAMP` now observes SQLSTATE `22023` with the consumed counter, stock, material transactions, return journals **and audit-log count** unchanged. `MFG.RETEX.CONCURRENT-OVERRETURN` uses two independent PostgreSQL connections with distinct valid run correlation ids: one 4-unit return commits from a 6-unit balance; the waiting second 4-unit return re-reads 2 and refuses `22023`. `MFG.RETEX.REFUSALS` retains completed-WO refusal; `MFG.RETEX.DOUBLE-RETURN` and `MFG.RETCOR.CANCEL-AFTER-RETURN` retain normal partial/cancellation-netting coverage. **Real PostgreSQL 17 full replay:** default **15/15 PASS** and `LEDGR_R13_LIVE_UUID_SHAPE=1` **15/15 PASS**. Sanitized artifacts: `qualification/artifacts/R7-manufacturing-exception-correction.json` and `qualification/artifacts/R7-manufacturing-exception-correction-live-uuid.json`. |
| **Accepted remediation / acceptance** | **Option (a), implemented in Session 2:** `20270202000000_guard_mfg_material_return_net_consumption.sql` locks the work order and exact component line, reads `actual_quantity_consumed` as the current net consumption, and rejects `p_quantity > net_consumed` with SQLSTATE `22023` **before every write**. The command now subtracts directly only after that check; the old silent `GREATEST(..., 0)` clamp is gone. Default and live-UUID real-PostgreSQL runs pass the single over-return, two-connection cumulative-over-return, completed-WO refusal, normal partial-return, and cancellation-netting acceptance paths above. No costing-policy change was made: the existing `products.purchase_price` valuation remains untouched. |

## OBS-MFG-1 — No RPC-level reversal of a mistaken material return — **NOT a finding**

| Field | Value |
| :-- | :-- |
| **Classification** | **Not a finding.** Recorded 2026-12-04 (RESUME Session 2 item 5); classified against the locked rubric: design-consistent correction model, no defect. |
| **Observation** | There is no "undo return" RPC. The correction paths are (1) a fresh consumption — netting works through new movements/journals, and (2) WO cancellation, whose reversal is transaction-netted (`SUM(consume) − SUM(return)` per component, `:1376–1390`). This matches the vertical's stated model: "nothing UPDATEs a posted entry, so reversals are new reversing entries" (`:26`). **Measured** (`MFG.RETCOR.CANCEL-AFTER-RETURN`, PASS): consume 10 → return 4 → cancel reverses the net 6, stock returns to the pre-consumption baseline 10, reversal journal balanced 60/60, WO ends `cancelled` with `completed_quantity` 0 and consumed counter reset; a second cancel is a silent idempotent no-op (no double reversal, transaction count stays 3). |

## OBS-MFG-2 — MRP conversion is one-way; a converted recommendation stays `converted` even if its WO is later cancelled — **NOT a finding**

| Field | Value |
| :-- | :-- |
| **Classification** | **Not a finding.** Recorded 2026-12-04 (item 5); operational workflow note, no data-integrity or financial impact. |
| **Observation** | `convert_mrp_recommendation` (`20261124000000_manufacturing_mrp.sql:324–383`) is terminal by design: the status CHECK is `open|dismissed|converted`, conversion refuses anything but an open make rec (:346 "Only open make recommendations can be converted"; unknown id → P0002 :342), and cancelling the generated WO does not free the recommendation. Runs are immutable point-in-time snapshots (run_number increments); a cancelled WO drops out of the active-supply netting, so a **fresh MRP run regenerates the demand correctly** — the documented correction loop. The superseded-BOM guard forces the same loop when a BOM version changes: a stale rec refuses conversion with "Run MRP again before converting" (:358) — **measured** (`MFG.MRPEX.SUPERSEDED-BOM-RERUN`, PASS: v1 archived by v2 activation, stale rec refused 22023, re-run produces v2 recs that convert to a draft WO at the net quantity, stale rec stays `open`). Residual operational note for planners (not a defect): stale `converted` recs pointing at cancelled WOs remain visible in old runs; re-running MRP is the correction. Conversion guards otherwise measured sound (`MFG.MRPEX.CONVERT-GUARDS`, PASS: buy rec / double-convert / dismissed rec / unknown id all refused with the expected SQLSTATEs; valid conversion links both sides and creates the draft WO at the net quantity). |

## OBS-MFG-3 — Recommendation dismissal has no dedicated RPC, but is properly gated — **NOT a finding** (resolves the open question from the investigation)

| Field | Value |
| :-- | :-- |
| **Classification** | **Not a finding.** Recorded 2026-12-04 (item 5); the investigation's earlier concern ("dismissal bypasses the `_mfg_wo_writer` role gate") is **resolved — the gate exists, via two independent mechanisms**. |
| **Observation** | Dismissal is a direct table UPDATE (no RPC), gated by (1) the RLS writer policy `manufacturing_mrp_recommendations_writer_update` USING/WITH CHECK `_manufacturing_bom_writer(business_id)` — owner/admin/manager only (`20261120000000_manufacturing_bom_schema.sql:180`), effectively equivalent to `_mfg_wo_writer`; and (2) a **column-level GRANT** restricting authenticated UPDATE on the recommendations table to `(status, dismissed_at, dismissed_by)` only (`20261124000000:86–88`). **Measured** (`MFG.MRPEX.DISMISS-COLUMN-GRANT`, PASS): a writer dismisses successfully; tampering with `net_requirement` is refused **42501** (column grant); a dismissed rec refuses conversion (22023); and dismissal does not suppress planning — a fresh run still produces open recs for the same demand. The column grant is the stronger control: even an owner/admin/manager cannot edit recommendation quantities through the table. |

## OBS-MFG-4 — No user-level idempotency on material returns/consumption — **NOT a finding** (design-consistent)

| Field | Value |
| :-- | :-- |
| **Classification** | **Not a finding.** Recorded 2026-12-04 (item 5); event-sourced design, same posture across the WO command family. |
| **Observation** | Each return/consumption call creates a distinct transaction; the journal idempotency key includes the transaction id (`mfg_wo:<wo>:return:<txn_id>`), so journal *replay* is protected, but two separate submissions post twice. **Measured** (`MFG.RETEX.DOUBLE-RETURN`, PASS): two returns of 4 each post twice (two transactions, stock in twice, counter decremented twice). That is correct for the legitimate case — **multiple partial returns of the same component are a normal manufacturing event**; the RPC cannot distinguish a double-click from a second partial return without a client-supplied key. Double-submit protection is a client concern, consistent with `record_consumption`/`record_run` posture across the vertical. Recorded so the absence is on the record, not as a defect. |

---

## Positive evidence recorded by the new suite (no finding — guards verified working)

`tests/release/manufacturing-exception-correction.test.ts`: historical behavior run 14/14 PASS; after the approved MFG-001 assertion change it correctly exposed a 13/14 run with `MFG.RETEX.OVERRETURN-CLAMP` failing. **Current Session-2 implementation:** 15/15 PASS in both default and live-UUID real-PostgreSQL profiles, including that repaired assertion and the two-connection cumulative-over-return probe. The remaining correction-path probes are green:

- **MRP validation/refusals** (`MFG.MRPEX.HORIZON-AND-LIMITS`, `DEMAND-VALIDATION`, `AUTH-REFUSED`, `DEPTH-LIMIT`): inverted horizon, >365-day span, non-array demand, >500 demand lines, inactive/foreign product, qty ≤ 0, out-of-horizon dates — all refused 22023 with the documented messages and **no run persisted**; a non-member actor is refused 42501 ("You are not a member of this business."); a 22-product BOM chain (worklist depth 21) is refused by the depth-20 guard with no run persisted; the first valid run is `run_number` 1.
- **MRP netting boundaries** (`ZERO-STOCK-NETTING`, `FULL-COVERAGE-AND-EMPTY`): zero stock + zero supply nets demand 5 → make 5 (BOM-linked) + buy 10 (null bom_id), run counts 2/1/1; demand fully covered by stock persists a run with **zero** recommendations and zero counts; empty demand likewise (net ≤ 0 never yields a rec; runs are immutable snapshots either way).
- **Return refusals** (`MFG.RETEX.REFUSALS`): qty ≤ 0, unknown WO (P0002), non-component product, draft, cancelled, and completed WOs all refuse with the expected SQLSTATEs and messages; the completed-WO case retains the post-completion lifecycle boundary alongside MFG-001's now-closed net-consumption invariant.
- **Period guard** (`MFG.RETEX.PERIOD-CLOSED`): with a closed period covering today, both consumption and return refuse 22023 "period-closed" (the shared `_ledgr_assert_period_open` guard); owner reopen (written reason ≥ 10 chars, `reopen_accounting_period`) restores both operations — the guard is period-driven, not stateful. (Note: `close_accounting_period` refuses a period that has not ended, so the probe forces the closed flag directly to exercise the shared guard rather than the close RPC.)
- **Cancellation is the canonical correction path** (`MFG.RETCOR.CANCEL-AFTER-RETURN`): see OBS-MFG-1 — netted reversal, balanced journal, idempotent second cancel.

---

## Session 1 disposition record (2026-12-04 UTC)

| Register reference | Settled decision | Status and planned closing session |
| :-- | :-- | :-- |
| **MFG-001** | **P1 financial-integrity finding.** A material return above the component's net consumption must be refused before any write; it must not clamp, partially post, or create a compensating entry. The accepted refusal contract is SQLSTATE `22023`, zero writes, component/work-order locking for cumulative concurrency, and preservation after completion. | **CLOSED (repository remediation only)** — Session **2** implementation and live-PostgreSQL acceptance/race coverage are complete: default **15/15** and `LEDGR_R13_LIVE_UUID_SHAPE=1` **15/15**. Production has not been modified by this session. |

---

## Session 2 implementation record — complete

MFG-001 is implemented by `20270202000000_guard_mfg_material_return_net_consumption.sql`. Its acceptance ran on real PostgreSQL in both the default profile and `LEDGR_R13_LIVE_UUID_SHAPE=1`: **15/15 PASS in each profile**. The two-connection race uses distinct valid production-run correlation ids and proves that one return commits while the cumulative over-return is refused. This is local repository evidence only; no production/staging mutation, migration application, or data correction occurred.
