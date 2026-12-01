# Payroll not appearing under branches — root-cause analysis

**Tenant:** Eagle Nova Horizon Holdings Ltd. (`93851ac2-73ac-4241-b462-ec8d9d663f8b`)
**Environment:** production `hsuhuvuxfuufrlejsatw`
**Report:** Reports → Branch Performance, November 2026
**Date:** 2026-11-28

## 1. Executive summary

The November 2026 payroll journal is complete, posted and balanced, but every
line has `branch_id = NULL`. The Branch Performance report attributes a line to
`journal_lines.branch_id`, then falls back to `journal_entries.branch_id`, and
finally to the synthetic `Unassigned transactions` row. Because both levels were
empty, the whole payroll expense (MWK 2,187,716.66) appeared under Unassigned
instead of under the 14 employee branches/departments.

This is a **write-path defect**, not a report-filter defect. The payroll posting
RPC (`post_pay_run`) never wrote branch or department dimensions on journal
lines. No branch column was missing on the employee records, the report does not
filter out `PAYROLL_JOURNAL`, and there is no holding/subsidiary roll-up that
moves branch expenses to a parent entity.

## 2. Evidence

| Fact | Value |
|---|---|
| Pay run | `8aba42a0-d5fa-44ff-bf5d-068a2eab8a19`, period ending 2026-11-30, status `posted` |
| Journal entry | `b0c995c4-c9b8-49a2-8c45-282a4699120e`, status `posted`, source `payroll` |
| Lines | 6, all `branch_id = NULL`, all `department_id = NULL` |
| Debits | 6110 Basic Salaries 1,988,833.33; 6112 Employer Pension 198,883.33 |
| Credits | 2132 Pension Payable 99,441.67 (employee) + 198,883.33 (employer); 2122 PAYE 126,000.00; 1121 Bank 1,763,391.66 |
| Employees in run | 14; **14/14 have a branch and department** |
| Legacy employee finding | ENHHL-009 (Rahim Imran, terminated) had no branch; his July share was also unassigned |
| Report result before remediation | MWK 2,187,716.66 operating expense under "Unassigned transactions" |
| Report result after remediation | MWK 0 under Unassigned for payroll; 2,187,716.66 allocated across 12 branches |

The run and entry balance exactly:

```
Dr 1,988,833.33 + 198,883.33            = 2,187,716.66
Cr 99,441.67 + 126,000.00 + 198,883.33 + 1,763,391.66 = 2,187,716.66
```

## 3. Causal chain

1. `calculate_pay_run` stored `branch_id`/`department_id` on `pay_run_lines`,
   inherited from `employees`. Those values are present and correct.
2. `post_pay_run` built its journal lines with
   `GROUP BY pc.gl_account_id, pc.code` and inserted into `journal_lines` without
   `branch_id` or `department_id`. It also left the journal header empty.
   PostgreSQL therefore stored `NULL` on every line.
3. `post_financial_journal` (the shared command used by the legacy approval
   path) already accepted a header `p_branch_id`, but did not accept per-line
   dimensions at all. Any caller that posted multiple branches in one entry had
   no way to preserve them.
4. Branch Performance read the posted entry, found no line branch and no header
   branch, and applied the documented fallback to `UNASSIGNED_BRANCH_ID`.
5. The report query itself is correct: it selects posted entries, excludes
   reversed entries and reversals, and does not filter on journal type. The
   `!inner` joins keep the payroll lines. Removing the fallback would have made
   the expense disappear from the report rather than fixing attribution.

## 4. Hypotheses examined

### 4.1 Employees missing `branch_id` — real for a legacy employee, now blocked

All 14 employees in the November run have a branch, so this is not the cause of
the November symptom. It did affect the July 2026 legacy run: **ENHHL-009
(Rahim Imran)** was terminated on 2026-11-08 with `branch_id = NULL`. His July
gross, PAYE, pension and net pay shares were therefore unassignable. His job
title, `Sales Person-Six Miles Shop`, and the other Six Miles sales staff
identify the branch; the remediation assigned him to Six Miles / Sales &
Marketing (see §6.1). The new validation rejects such a run at calculation and
posting time (see §5).

### 4.2 Journal pipeline not propagating `branch_id` — confirmed cause

`post_pay_run` discarded the dimension even though it was available on
`pay_run_lines`. This is the direct cause. The legacy `PayrollRepository.approve`
path was better (it wrote per-employee gross lines) but still aggregated PAYE,
pension and net pay without dimensions, and left employer-pension expense
undimensioned.

### 4.3 Report filtering NULL branches or journal types — ruled out

The report selects `journal_lines.branch_id` and the entry header, includes all
journal sources, and explicitly displays an Unassigned row when both are null.
The expense was visible, just in the wrong row.

### 4.4 Holding/subsidiary roll-up to the parent — ruled out

Branch Performance is a flat per-`branches` report scoped to one `business_id`.
It has no parent-entity mapping and no consolidation step. No line was moved to a
holding entity; the line simply had no branch.

## 5. Fix (prevention)

### 5.1 `calculate_pay_run`

The run now fails with SQLSTATE `23502` if an included employee has no branch,
and `23503` if the branch does not belong to the business. Payroll cannot be
calculated into an unattributable state.

### 5.2 `post_pay_run`

Before any insert it re-validates every included employee's branch and tenant
ownership. It then writes:

- one line per `(gl_account, branch, department)` for earnings, deductions,
  employer pension and net pay, each carrying its own `branch_id` and
  `department_id`;
- header `branch_id`/`department_id` only when the run is single-branch/single
  department (a multi-branch run must not claim one header branch).

### 5.3 `post_financial_journal`

Accept an optional `branch_id` / `department_id` on each element of `p_lines`.
Each is validated against the tenant and preserved in `journal_lines`. This
closes the legacy path and any other command caller.

### 5.4 Legacy `PayrollRepository.approve`

- Hard `ValidationError` when any employee has no branch.
- PAYE, pension (employee + employer), employer pension and net pay are
  aggregated per `(branch, department)`.
- Every line carries both dimensions; the header carries them only when the run
  is single-branch/single-department.
- The pension payable credit is validated as a liability account; a
  misconfigured `tpr_pension` account falls back to 2132 instead of crediting an
  expense account.

### 5.5 Migration

`supabase/migrations/20270106000000_payroll_branch_attribution.sql` replaces the
three functions. It is ordered after the current head and is idempotent
(`create or replace`).

## 6. Data remediation

`scripts/database/remediate-payroll-branch-attribution.sql` splits existing
posted lines in place:

- full-cycle entries: component allocations from
  `pay_run_component_details`, employer-pension payable and net pay from
  `pay_run_lines`;
- legacy entries: every line still missing a branch (gross pay, PAYE, pension
  payable, employer pension, net pay) from `payroll_employee_lines`. The same
  pass reclassifies the legacy pension-payable credit from the misconfigured
  6110 Basic Salaries account to 2132 Pension Payable.

The script keeps every total unchanged, verifies each split against the original
`amount_base`, verifies the entry still balances, and raises (rolling the whole
transaction back) on any mismatch. The only account change is the pension-payable
credit described below; it moves a credit from an expense account to a liability
account without changing the amount. The header is deliberately not rewritten:
`check_journal_balance` refuses updates to a posted journal entry, and the report
reads line dimensions first. It is idempotent: lines that already
have a branch are skipped, and a second run finds nothing to do.

Expected November allocation (verified against production):

| Line | Original | Allocation |
|---|---:|---|
| 6110 Basic Salaries | 1,988,833.33 | 14 branch/department rows |
| 6112 Employer Pension | 198,883.33 | 14 branch/department rows |
| 2132 Pension Payable (employee) | 99,441.67 | 14 rows |
| 2122 PAYE Payable | 126,000.00 | 2 rows (only two branches have PAYE) |
| 2132 Pension Payable (employer) | 198,883.33 | 14 rows |
| 1121 Bank | 1,763,391.66 | 14 rows |

Per-line allocation totals reconcile to the cent with the posted lines. The
legacy entries (July–October 2026) are split the same way; their gross lines in
July/August were also missing a branch. Zero-value PAYE allocations were left in
place as zero lines; they do not affect any report total.

### 6.1 Applied result (production, 2026-11-28)

The remediation was applied in one transaction and verified:

| Entry | Date | Lines after split | Null-branch lines | Balance |
|---|---|---:|---:|---:|
| JNL-20260803211108 | 2026-07-31 | 55 | 0 | 0.00 |
| JNL-20260831-000081 | 2026-08-31 | 55 | 0 | 0.00 |
| JNL-20260930-000493 | 2026-09-30 | 61 | 0 | 0.00 |
| JNL-20261102-001006 | 2026-10-31 | 71 | 0 | 0.00 |
| JNL-20261130-001412 | 2026-11-30 | 72 | 0 | 0.00 |

All posted payroll entries for this tenant now have a branch on every line. The
November Branch Performance expense is allocated across Airwing, Area 49,
Chigwiri, Dowa Turn Off, Head Office, Kameza Round About, Kamwendo, Kawale,
Mpingu, Nakuwawa, Nsungwi and Six Miles; no payroll remains in Unassigned.
ENHHL-009 was assigned to Six Miles / Sales & Marketing, and
`tax_configurations.tpr_pension` was pointed at 2132.

## 7. Secondary finding — TPR payable account points at an expense account

For this tenant, `tax_configurations.tpr_pension.tax_payable_account_id` points
at **6110 Basic Salaries** (`abb5a588-…`, type `expense`). The legacy approval
path credits that account for pension payable, so the October 2026 pension
credit reduced salary expense instead of crediting **2132 Pension Payable**. This
does not affect November (the full-cycle path uses 2132 directly), but it
distorts October's salary expense and any legacy report.

Recommended follow-up, separately from branch attribution:

1. point `tpr_pension` at 2132;
2. review the October legacy entry and reclass its pension-payable credit from
   6110 to 2132 with an adjusting entry or an approved line correction.

The remediation fixed the configuration (now 2132) and reclassified the existing
legacy pension-payable credits; the amount of each entry is unchanged. Any
further tax-return treatment of those credits is an owner/accounting decision.

## 8. Rollout

1. Merge the migration and code; deploy to staging, then production.
2. Run `scripts/database/diagnose-payroll-branch-attribution.sql` before and
   after.
3. Run the remediation script in a single transaction; it rolls back on any
   mismatch.
4. Re-open Branch Performance for November 2026. Unassigned payroll should drop
   from 2,187,716.66 to zero, and each branch's operating expense should include
   its share of 6110/6112.
5. Run one new payroll in a non-production tenant to confirm new lines carry
   dimensions end to end.

## 9. Verification

- `npx --no-install tsc -b` — clean
- `npm run lint` — 0 errors (4 pre-existing warnings)
- `npm test` — 348 files / 2,560 tests passed
- `npm run build` — success
- Release migration replay (`tests/release/vitest.config.ts`, payroll RLS suite)
  — migrations apply and suite tests pass
- Production post-check — all five posted payroll entries have 0 null-branch
  lines and balance 0.00; pension-payable query returns no expense accounts
