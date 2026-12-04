# Gate A probe iteration log — `gate-a-legs.test.ts` (8 runs)

**Purpose:** transparency record for principal item 7 (reclassification 2026-12-04): the diff across the 8 probe iterations, and confirmation that **expected values were set before the first run**.

**Provenance caveat (honest record):** intermediate file versions were **not committed** — each run overwrote `qualification/artifacts/A-03-gate-a-probes.log` (`>` redirect), and only the final green log plus the final probe source are in git (`284199b`). This log is reconstructed from the session's complete edit history (every change verbatim below). The change set is exhaustive: 6 edit rounds touched the probe; **none touched an `expect()` value or any expected constant**.

## Expected-value prior (item 7 confirmation)

The probe was authored in full **before run 1**, including every expected value:

- File header (authored pre-run-1): documents the design intent — *"The FG product's purchase_price is deliberately set to 999 while its BOM production cost is 400/unit (steel 2×100 + bolt 4×50), so the measured COGS line discriminates production-cost basis (400) from purchase-price fallback (999). **Any deviation is a registered finding, not a probe edit.**"*
- Run 1 itself proves expectations pre-existed: it **passed** L1.3 (22023 ×3, 42501 foreign, anon denied), L1.4 (list-contains-heldId), L1.7 (shift-close → `expired`) — authored expectations firing green — while failing only on seed/role/entry-point plumbing.
- The 8 runs' failures were **always** seed, role, RPC-entry-point, or read-context problems — never an expectation mismatch that was then "adjusted". Zero `expect()` lines appear in any iteration diff below.

## Iteration diffs (reconstructed, verbatim change set)

| Run | Observed result | Failure class (exact error) | Probe-side changes made after this run |
| :-: | :-- | :-- | :-- |
| 1 | **3/10 pass** (L1.3, L1.4, L1.7) | `permission denied for table inventory_balances` (seed helper `n()` ran in leftover RPC role); `permission denied for function post_pos_sale` (EXECUTE revoked from `authenticated`, `20261211000000:398`); `Manufacturing requires an active Enterprise plan.`; L1.2 cascade `expected 'eaf0736f-…' to be ''` (heldId empty because L1.1 seed read failed) | (a) `su()` superuser-restore wrapper inside `n()` and `journalLines()`; (b) retail seed: pending `subscription_payments` row; (c) mfg seed: same with `'enterprise'`; (d) L1.6 + L2.2 sale entry `post_pos_sale` → `post_pos_sale_plan_gated` |
| 2 | **7/10 pass** (all L1 green) | `Manufacturing requires an active Enterprise plan.` (a pending payment row does not activate `businesses.plan_tier`); `chk_inventory_balances_on_hand_nonneg` (WO completion with no FG balance row); `duplicate key … manufacturing_boms_business_id_product_id_version_key` (L2.3 re-inserted BOM version 1) | (e) plan raised via direct `businesses.plan_tier` update in the mfg seed section (first mis-placed against empty `M.business` in the retail section — caught by full-file read, repositioned); (f) FG balance pre-seed (`quantity_on_hand=0`) before WO complete; (g) L2.3 component steel→bolt + BOM version 1→2 |
| 3 | seed fail, **10 skipped** | `Upgrading plan_tier requires a confirmed payment — use the Billing tab to check out.` — direct UPDATE ran under claim role `postgres`; `enforce_plan_tier_change` (`20260726000002:165-177`) only permits raises when `auth.role()='service_role'` | (h) switched to the product's sanctioned path: pending payment + `apply_subscription_payment('success', …)` (SECURITY DEFINER) |
| 4 | seed fail, **10 skipped** | Same `Upgrading plan_tier…` — `apply_subscription_payment`'s internal `businesses` update runs with `auth.role()='authenticated'` (claim not set on this connection), so the trigger refuses even inside SECURITY DEFINER | (i) set claim `service_role` + `set role service_role` (DB-role switch) before the update |
| 5 | seed fail, **10 skipped** | `permission denied for table businesses` — the fixture's `service_role` DB role has **no table grants** (`bootstrap.sql:15`: "Do NOT grant application roles … defaults") | (j) mirrored the repo's own pattern (`manufacturing-bom.test.ts:26-30`, `fixtures.ts:73,100`): keep the superuser DB connection, set only the **claim** to `service_role` (the trigger reads `auth.role()` = claim), update, reset claim; added `[seed] mfg plan: tier=…` evidence log |
| 6 | seed OK from here on (`[seed] mfg plan: tier=enterprise` evidence line appears) | per-run tail of this intermediate run was overwritten by the next run before capture (only the final green log is preserved); seed fix confirmed effective | — |
| 7 | **9/10 pass** | L2.2 `permission denied for table inventory_balances` at the `fgLeft` read (FAIL detail `:314`) — `rpc()` leaves the session as the calling role (M_CASHIER), and the direct SELECT needs superuser | (k) `su()`-wrapped the `fgLeft` read (last change) |
| 8 | **10/10 pass, exit 0** — final green run, log preserved as `A-03-gate-a-probes.log` | none | — |

## What never changed (assertion inventory, all authored pre-run-1)

L1.1 `status='held'`, `cashier_id`, totals 1000, journals/stock untouched (before/after counts); L1.2 same-`heldId` replay + count=1; L1.3 `22023`×3, `42501`, anon denial; L1.4 list-contains + foreign `42501`; L1.5 `resumed` + `resumed_by` + foreign `42501`; L1.6 invoice `paid`/1000/`journal_entry_id`, stock 98, COGS `[1141:600 credit, 5100:600 debit]`; L1.7 `status ≠ 'held'` (expiry trigger); L2.1 WO `completed`, qty 10, FG=10/steel=80/bolt=60, unbalanced-journals=0, posted=2; L2.2 `fgLeft=9`, **COGS=400** (not 999), `[1141:400, 5100:400]`; L2.3 `cancelled` + journals=0.

**Product code, migrations, and test assets were never modified by any iteration** — verifiable at `284199b`: zero tracked-file modifications outside `qualification/`.