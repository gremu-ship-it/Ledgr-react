# Inventory variance trace — Eagle Nova Horizon (2026-11-24)

Business `93851ac2-73ac-4241-b462-ec8d9d663f8b`, MWK.

## Current position

| | |
|---|---|
| Account 1141 Trading Stock (GL) | **21,801,764.30** |
| Stock subledger (`inventory_balances`) | **22,401,764.26** |
| **Variance (subledger − GL)** | **599,999.96** |
| Movement ledger total | 10,752,739.56 |
| Subledger minus movement ledger | **11,649,024.70** |
| Account 2114 Goods Received Not Invoiced | **−55,710,671.00** |

Variance history: 99,999.96 → 7,099,999.99 → 4,372,727.20 → 4,236,363.56 → **599,999.96**.

## The 26 reconciliation entries, one by one

Effect on 1141 per entry (a positive delta is a debit, i.e. inventory increased).
The `Recon total` column is the sum of both lines of the entry — what the
reconciliation button posted — and differs from the 1141 line only in the
seven entries so marked, which credited inventory.

| # | Entry | Date | Recon total | 1141 delta | Cumulative 1141 |
|---|---|---|---|---|---|
| 1 | JNL-20260728223911807-INVADJ | 2026-07-28 | 2,265,500.00 | +2,265,500.00 | 2,265,500.00 |
| 2 | JNL-20260729162542684-INVADJ | 2026-07-29 | 0.56 | +0.56 | 2,265,500.56 |
| 3 | JNL-20260730220229140-INVADJ | 2026-07-30 | 3,459,634.64 | +3,459,634.64 | 5,725,135.20 |
| 4 | JNL-20260803211853294-INVADJ ▼ | 2026-08-03 | 6,720,328.36 | **−6,720,328.36** | −995,193.16 |
| 5 | JNL-20260803231653725-INVADJ | 2026-08-03 | 29,831.00 | +29,831.00 | −965,362.16 |
| 6 | JNL-20260807101350516-INVADJ | 2026-08-07 | 100,000.04 | +100,000.04 | −865,362.12 |
| 7 | JNL-20260811222154359-INVADJ ▼ | 2026-08-12 | 12,909.61 | −12,909.61 | −878,271.73 |
| 8 | JNL-20260811222334951-INVADJ ▼ | 2026-08-12 | 501,389.35 | −501,389.35 | −1,379,661.08 |
| 9 | JNL-20260813091627919-INVADJ ▼ | 2026-08-13 | 5,554.94 | −5,554.94 | −1,385,216.02 |
| 10 | JNL-20260813095105130-INVADJ | 2026-08-13 | 1,888.04 | +1,888.04 | −1,383,327.98 |
| 11 | JNL-20260824092441775-INVADJ | 2026-08-24 | 200,000.09 | +200,000.09 | −1,183,327.89 |
| 12 | JNL-20260901171040241-INVADJ | 2026-09-01 | 82,815.36 | +82,815.36 | −1,100,512.53 |
| 13 | JNL-20260902155204677-INVADJ | 2026-09-02 | 3,400,000.01 | +3,400,000.01 | 2,299,487.48 |
| 14 | JNL-20260909173727157-INVADJ ▼ | 2026-09-09 | 1,248,000.01 | −1,248,000.01 | 1,051,487.47 |
| 15 | JNL-20260912155819849-INVADJ | 2026-09-12 | 0.01 | +0.01 | 1,051,487.48 |
| 16 | JNL-20260912160425880-INVADJ | 2026-09-12 | 4,324.00 | +4,324.00 | 1,055,811.48 |
| 17 | JNL-20260912163957760-INVADJ | 2026-09-12 | 42,814.77 | +42,814.77 | 1,098,626.25 |
| 18 | JNL-20260912170045376-INVADJ | 2026-09-12 | 129,163.95 | +129,163.95 | 1,227,790.20 |
| 19 | JNL-20260917061955772-INVADJ | 2026-09-17 | 0.02 | +0.02 | 1,227,790.22 |
| 20 | JNL-20260924155559432-INVADJ | 2026-09-24 | 123,078.91 | +123,078.91 | 1,350,869.13 |
| 21 | JNL-20260930081516594-INVADJ ▼ | 2026-09-30 | 1,035,459.64 | −1,035,459.64 | 315,409.49 |
| 22 | JNL-20261001065002293-INVADJ ▼ | 2026-10-01 | 5,844.47 | −5,844.47 | 309,565.02 |
| 23 | JNL-20261006100931354-INVADJ | 2026-10-06 | 96,919.35 | +96,919.35 | 406,484.37 |
| 24 | JNL-20261102093559320-INVADJ | 2026-11-02 | 1,189,999.94 | +1,189,999.94 | 1,596,484.31 |
| 25 | JNL-20261123185521915-INVADJ | 2026-11-23 | 2,528,930.00 | +2,528,930.00 | 4,125,414.31 |
| 26 | JNL-20261124142734444-INVADJ | 2026-11-24 | 3,714,285.72 | +3,714,285.72 | **7,839,700.03** |

Totals: **19 entries debited 1141 (17,369,186.41), 7 credited it (−9,529,486.38),
net 7,839,700.03.**

## What the trace proves

**The residue is not in these 26 entries.** Every combination of the 26 was
tested against every variance figure in the history:

| Target | Subsets of the 26 entries that sum to it |
|---|---|
| 99,999.96 (first variance) | **0** |
| 7,099,999.99 | **0** |
| 599,999.96 (current) | **0** |
| −99,999.96 | **0** |

No individual entry, and no group of them, reproduces the residue. A missing or
duplicated reconciliation would show up as an exact subset — it does not. The
599,999.96 therefore originates **outside** the reconciliation entries, in the
subledger they were measuring.

## Why the subledger itself cannot be trusted as the reference

- **71 movements, 42,282,386.00, carry `source_type IS NULL`.** Joined to
  `journal_entries` on `source_id`, **0** of them match a journal. 47 of them are
  purchases with no reference at all (120,175,471 of stock arriving with no
  document), 40 are `adjustment_out` (12,590,657) and 16 `adjustment_in`
  (4,494,632), dated 2026-07-10 → 2026-09-23 — the bulk-import era.
- **The subledger overstates the movement ledger by 11,649,024.70.** It holds
  value the movement ledger never recorded: the 2026-10-10
  `eagle_nova_manure_balance_repair` rewrote balance rows without backfilling
  movements, and 28 balances still disagree with their own movement sums.
- Each reconciliation measured GL against that subledger, so it wrote off
  whatever gap the unsupported stock created. Several made the position worse:
  entry 4 credited 6.72M, then entries 7–9 credited another 0.52M against a
  variance that had already been over-corrected.

## Conclusion

The reconciliation button was structurally unable to fix this: it was fed a
subledger with no documentary basis, and it posted the difference blind. That is
fixed in `20270109000000_require_source_on_stock_movements.sql` (no movement
without a source) and `3ef3396` (no double-post).

**No correction is posted for the 599,999.96.** The figure cannot be attributed
to a transaction, and a visible variance is preferable to a correction that
cannot be explained. To clear it, the business needs to confirm what the 71
legacy bulk-imported movements — and the 11.6M of balance-repair value with no
movement behind it — actually represent.
