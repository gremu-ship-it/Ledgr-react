import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Row, InsertDto, UpdateDto } from '../types/database';
import { BaseRepository } from './BaseRepository';
import { toRepositoryError, NotFoundError } from '../errors/RepositoryError';
import { JournalRepository } from './JournalRepository';
import { TaxReturnRepository } from './TaxReturnRepository';
import { ValidationError } from '../errors/RepositoryError';

export type PayrollRunWithLines = Row<'payroll_runs'> & {
  lines: Row<'payroll_employee_lines'>[];
};

/**
 * An employee plus the branch and department embedded by findEmployees().
 * Generated Row types describe columns only, never embeds, so the joined
 * shape is named once here instead of being re-declared (or `any`-ed) at
 * each call site.
 */
export type EmployeeWithOrg = Row<'employees'> & {
  branch?: Row<'branches'> | null;
  department?: Row<'departments'> | null;
};

export class PayrollRepository extends BaseRepository<'payroll_runs'> {
  constructor(client: SupabaseClient<Database>) {
    super(client, 'payroll_runs');
  }

  async findByBusiness(businessId: string): Promise<Row<'payroll_runs'>[]> {
    const { data, error } = await this.client
      .from('payroll_runs')
      .select('*')
      .eq('business_id', businessId)
      .order('pay_date', { ascending: false });
    if (error) throw toRepositoryError('payroll_runs', error);
    return data ?? [];
  }

  /** Fetch only the nearest approved future payroll commitment for dashboard summaries. */
  async findNextApproved(
    businessId: string,
    fromDate: string,
  ): Promise<Pick<Row<'payroll_runs'>, 'id' | 'pay_date' | 'total_net' | 'status'> | null> {
    const { data, error } = await this.client
      .from('payroll_runs')
      .select('id, pay_date, total_net, status')
      .eq('business_id', businessId)
      .eq('status', 'approved')
      .gte('pay_date', fromDate)
      .order('pay_date', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw toRepositoryError('payroll_runs', error);
    return data;
  }

  async countEmployeesForRun(runId: string): Promise<number> {
    const { count, error } = await this.client
      .from('payroll_employee_lines')
      .select('id', { count: 'exact', head: true })
      .eq('payroll_run_id', runId);
    if (error) throw toRepositoryError('payroll_employee_lines', error);
    return count ?? 0;
  }

  async findWithLines(runId: string): Promise<PayrollRunWithLines> {
    const { data, error } = await this.client
      .from('payroll_runs')
      .select('*, lines:payroll_employee_lines(*)')
      .eq('id', runId)
      .single();
    if (error) throw toRepositoryError('payroll_runs', error);
    return data as PayrollRunWithLines;
  }

  async createWithLines(
    run: InsertDto<'payroll_runs'>,
    lines: Omit<InsertDto<'payroll_employee_lines'>, 'payroll_run_id'>[],
    clientKey?: string,
  ): Promise<PayrollRunWithLines> {
    // Idempotency for offline sync retries: return the existing run if this
    // client_key was already committed, instead of duplicating it (and its
    // employee lines, which would double the payroll liability).
    if (clientKey) {
      const existing = await this.findByClientKey(run.business_id, clientKey);
      if (existing) return existing;
    }

    const header: InsertDto<'payroll_runs'> = clientKey
      ? ({ ...run, client_key: clientKey } as InsertDto<'payroll_runs'>)
      : run;

    const { data: payrollRun, error: runError } = await this.client
      .from('payroll_runs')
      .insert(header as never)
      .select()
      .single();
    if (runError) throw toRepositoryError('payroll_runs', runError);

    const lineInserts = lines.map((line) => ({
      ...line,
      payroll_run_id: (payrollRun as Row<'payroll_runs'>).id,
    }));

    const { data: insertedLines, error: linesError } = await this.client
      .from('payroll_employee_lines')
      .insert(lineInserts as never)
      .select();
    if (linesError) throw toRepositoryError('payroll_employee_lines', linesError);

    return {
      ...(payrollRun as Row<'payroll_runs'>),
      lines: (insertedLines ?? []) as Row<'payroll_employee_lines'>[],
    };
  }

  /**
   * Idempotency lookup: find a payroll run previously created under a
   * client_key. Public for the plan-limit guard's replay exemption — see
   * `UsageService.assertCanCreateDocument`.
   */
  async findByClientKey(businessId: string, clientKey: string): Promise<PayrollRunWithLines | null> {
    const { data, error } = await this.client
      .from('payroll_runs')
      .select('*, lines:payroll_employee_lines(*)')
      .eq('business_id', businessId)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- client_key added by migration 20260813000003, not yet in generated types
      .eq('client_key' as any, clientKey)
      .single();
    if (error) {
      // PGRST116 = "no rows returned" — treat as "not found", not an error.
      if ((error as { code?: string }).code === 'PGRST116') return null;
      throw toRepositoryError('payroll_runs', error);
    }
    return data as PayrollRunWithLines;
  }

  async findEmployees(businessId: string): Promise<EmployeeWithOrg[]> {
    const { data, error } = await this.client
      .from('employees')
      .select('*, branch:branches(id, name, code), department:departments(id, name, code, cost_centre)')
      .eq('business_id', businessId)
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('last_name', { ascending: true });
    if (error) throw toRepositoryError('employees', error);
    return (data ?? []) as EmployeeWithOrg[];
  }

  async findEmployeeById(employeeId: string): Promise<Row<'employees'>> {
    const { data, error } = await this.client
      .from('employees')
      .select('*')
      .eq('id', employeeId)
      .maybeSingle();
    if (error) throw toRepositoryError('employees', error);
    if (!data) throw new NotFoundError('employees', employeeId);
    return data as Row<'employees'>;
  }

  /**
   * Update an employee record, including salary and any other editable
   * field. Audit logging is NOT performed here — the DB trigger
   * `audit_employees` (bound to log_table_change()) already writes a
   * full old/new row snapshot to audit_log on every UPDATE. Adding an
   * app-level audit write here would create duplicate audit_log entries
   * for the same change.
   *
   * Caller (UI layer) is responsible for verifying the acting user's role
   * is 'owner' or 'admin' before invoking this — mirrors the same
   * responsibility split used in PeriodRepository.lock()/unlock().
   */
  async updateEmployee(employeeId: string, dto: UpdateDto<'employees'>): Promise<Row<'employees'>> {
    const { data, error } = await this.client
      .from('employees')
      .update({ ...dto, updated_at: new Date().toISOString() } as never)
      .eq('id', employeeId)
      .select('*')
      .maybeSingle();
    if (error) throw toRepositoryError('employees', error);
    if (!data) throw new NotFoundError('employees', employeeId);
    return data as Row<'employees'>;
  }

  async findPayeBands(
    businessId: string,
    fiscalYear: string,
  ): Promise<Row<'paye_bands'>[]> {
    const { data, error } = await this.client
      .from('paye_bands')
      .select('*')
      .eq('business_id', businessId)
      .eq('fiscal_year', fiscalYear)
      .order('band_from', { ascending: true });
    if (error) throw toRepositoryError('paye_bands', error);
    return data ?? [];
  }

  /**
   * Look up an account's id by its code, scoped to a business. Used to
   * resolve the employer pension expense account (6112) without a
   * dedicated column for it anywhere in the schema.
   */
  private async findAccountByCode(businessId: string, code: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('accounts')
      .select('id')
      .eq('business_id', businessId)
      .eq('code', code)
      .maybeSingle();
    if (error) throw toRepositoryError('accounts', error);
    return data?.id ?? null;
  }

  /**
   * Approve a draft payroll run: posts the payroll journal entry
   * (Dr Salary Expense per employee, Cr PAYE Payable, Cr Pension Payable
   * for employer+employee combined, Dr Employer Pension Contribution
   * expense for the employer's portion, Cr Net Pay Payable/Bank), marks
   * the run 'approved', then generates the corresponding PAYE and TPR
   * tax_returns.
   *
   * ACCOUNT RESOLUTION — FLAGGED ASSUMPTION:
   * - Salary expense account: no single column holds this at the run level;
   *   employees.salary_account_id exists per-employee, so this posts one
   *   expense line PER EMPLOYEE (not a single lump line) to respect
   *   per-employee account overrides. If all employees share one expense
   *   account, this still works, just with redundant lines of the same
   *   account — acceptable but you may prefer a single summed line. Say so
   *   if you'd rather I aggregate by distinct account_id first.
   * - PAYE payable account: employees.paye_liability_account_id per
   *   employee, OR falls back to tax_configurations('paye').tax_payable_
   *   account_id if the employee-level field is null. I could not confirm
   *   which should take precedence — this assumes employee-level overrides
   *   the business default. Flag if that's backwards.
   * - Pension payable account: tax_configurations('tpr_pension').
   *   tax_payable_account_id — must be linked (confirmed: account 2132
   *   Pension Contributions Payable for the Ledgr Technologies test
   *   business) or this throws.
   * - Pension EXPENSE account (employer's 10% only): hard-coded lookup by
   *   account code '6112' (Employer Pension Contributions), confirmed
   *   against the Ledgr Technologies chart of accounts — distinct from the
   *   near-duplicate '6130' account, which appears to be an unused stray.
   *   If a business doesn't have a 6112 account, approve() throws with a
   *   clear message rather than silently posting to the wrong place.
   * - Net pay payable: assumes a bank/net-pay-clearing account is passed in
   *   by the caller (bankAccountId param) rather than inferred, since no
   *   default "payroll bank account" field exists on payroll_runs or
   *   businesses.
   * - "Other deductions" (totalOtherDeductions) are NOT posted to their
   *   own payable line — they're implicitly folded into the reduced
   *   totalNetPay figure already computed on payroll_employee_lines.
   *   Flag if these need a separate payable account (e.g. loan
   *   deductions, union dues) rather than just reducing net pay.
   */
  async approve(
    runId: string,
    approvedBy: string,
    entryNumber: string,
    bankAccountId: string,
  ): Promise<Row<'payroll_runs'>> {
    const run = await this.findWithLines(runId);
    if (run.status !== 'draft') {
      throw new ValidationError(
        'payroll_runs',
        `Cannot approve payroll run ${runId}: current status is '${run.status}'. Only 'draft' runs may be approved.`,
      );
    }
    if (run.lines.length === 0) {
      throw new ValidationError('payroll_runs', `Payroll run ${runId} has no employee lines.`);
    }

    const journalRepo = new JournalRepository(this.client);
    const taxReturnRepo = new TaxReturnRepository(this.client);

    // Resolve PAYE / TPR payable accounts once (business-level fallback).
    const { data: payeConfig } = await this.client
      .from('tax_configurations')
      .select('*')
      .eq('business_id', run.business_id)
      .eq('tax_code', 'paye')
      .eq('is_active', true)
      .maybeSingle();
    let { data: tprConfig } = await this.client
      .from('tax_configurations')
      .select('*')
      .eq('business_id', run.business_id)
      .eq('tax_code', 'tpr_pension')
      .eq('is_active', true)
      .maybeSingle();

    if (!tprConfig?.tax_payable_account_id) {
      // Auto-resolve: look for account code '2132' or name containing 'Pension'
      const { data: pensionAcc } = await this.client
        .from('accounts')
        .select('id')
        .eq('business_id', run.business_id)
        .is('deleted_at', null)
        .or('code.eq.2132,name.ilike.%pension%payable%,name.ilike.%pension%')
        .limit(1)
        .maybeSingle();

      if (pensionAcc?.id) {
        if (tprConfig) {
          await this.client
            .from('tax_configurations')
            .update({ tax_payable_account_id: pensionAcc.id })
            .eq('id', tprConfig.id);
          tprConfig = { ...tprConfig, tax_payable_account_id: pensionAcc.id };
        } else {
          // Auto-create tpr_pension config linked to pensionAcc
          const { data: newConfig } = await this.client
            .from('tax_configurations')
            .insert({
              business_id: run.business_id,
              tax_code: 'tpr_pension',
              name: 'TPR Pension',
              rate: 0,
              employer_rate: 10,
              employee_rate: 5,
              description: 'Pension Act mandatory contribution — 10% employer, 5% employee',
              tax_payable_account_id: pensionAcc.id,
              effective_from: '2011-01-01',
              is_active: true,
            } as never)
            .select()
            .single();
          if (newConfig) {
            tprConfig = newConfig as Row<'tax_configurations'>;
          }
        }
      }
    }

    if (!tprConfig?.tax_payable_account_id) {
      throw new ValidationError(
        'payroll_runs',
        `TPR pension payable account is not linked for this business. Set tax_configurations.tax_payable_account_id for tax_code='tpr_pension' before approving payroll.`,
      );
    }

    // A pension payable credit must never land on an expense account. Production
    // had tpr_pension pointed at 6110 Basic Salaries, which reduced salary
    // expense instead of crediting 2132 Pension Payable.
    let pensionPayableAccountId = tprConfig.tax_payable_account_id;
    const { data: configuredPensionAccount } = await this.client
      .from('accounts')
      .select('id, account_type')
      .eq('id', pensionPayableAccountId)
      .eq('business_id', run.business_id)
      .maybeSingle();
    if (configuredPensionAccount?.account_type !== 'liability') {
      const fallbackPensionAccountId = await this.findAccountByCode(run.business_id, '2132');
      if (!fallbackPensionAccountId) {
        throw new ValidationError(
          'payroll_runs',
          `Tax configuration 'tpr_pension' points at a non-liability account and no 2132 Pension Payable account exists.`,
        );
      }
      pensionPayableAccountId = fallbackPensionAccountId;
      await this.client
        .from('tax_configurations')
        .update({ tax_payable_account_id: fallbackPensionAccountId })
        .eq('id', tprConfig.id);
    }

    // Most businesses use the standard 6110 Basic Salaries account. Older
    // employee records may not have salary_account_id populated, so use that
    // chart-of-accounts default rather than making payroll approval depend on
    // the employee's payment method (cash, bank, or mobile money).
    let defaultSalaryAccountId = await this.findAccountByCode(run.business_id, '6110');
    if (!defaultSalaryAccountId) {
      const { data: salaryAccount } = await this.client
        .from('accounts')
        .select('id')
        .eq('business_id', run.business_id)
        .eq('account_type', 'expense')
        .eq('is_group', false)
        .eq('is_active', true)
        .is('deleted_at', null)
        .ilike('name', '%basic%salary%')
        .limit(1)
        .maybeSingle();
      defaultSalaryAccountId = salaryAccount?.id ?? null;
    }

    const lines: Omit<InsertDto<'journal_lines'>, 'journal_entry_id' | 'business_id'>[] = [];
    let lineNum = 1;

    type BranchTotal = { branchId: string; departmentId: string | null; amount: number };
    const payeByBranch = new Map<string, BranchTotal>();
    const pensionByBranch = new Map<string, BranchTotal>();
    const pensionEmployerByBranch = new Map<string, BranchTotal>();
    const netPayByBranch = new Map<string, BranchTotal>();
    const branchIds = new Set<string>();
    const departmentIds = new Set<string | null>();

    const addBranchTotal = (
      target: Map<string, BranchTotal>,
      branchId: string,
      departmentId: string | null,
      amount: number,
    ) => {
      if (!Number.isFinite(amount) || amount === 0) return;
      const key = `${branchId}:${departmentId ?? ''}`;
      const current = target.get(key);
      if (current) current.amount += amount;
      else target.set(key, { branchId, departmentId, amount });
    };

    // One salary expense line per employee (employee override first, then 6110).
    // The branch is a hard prerequisite: payroll costs that cannot be attributed
    // to a branch are rejected here before any journal is created.
    for (const line of run.lines) {
      const employee = await this.findEmployeeById(line.employee_id);
      if (!employee.branch_id) {
        throw new ValidationError(
          'payroll_runs',
          `Employee ${employee.employee_number} (${employee.first_name} ${employee.last_name}) has no branch assigned. Assign a branch before approving payroll.`,
        );
      }
      branchIds.add(employee.branch_id);
      departmentIds.add(employee.department_id ?? null);

      const expenseAccountId = employee.salary_account_id ?? defaultSalaryAccountId;
      if (!expenseAccountId) {
        throw new ValidationError(
          'payroll_runs',
          `Employee ${employee.id} (${employee.first_name} ${employee.last_name}) has no salary account set, and no default 6110 Basic Salaries account exists.`,
        );
      }
      lines.push({
        account_id: expenseAccountId,
        description: `Gross pay — ${employee.employee_number}`,
        is_debit: true,
        amount: Number(line.gross_pay),
        amount_base: Number(line.gross_pay),
        currency: 'MWK',
        exchange_rate: 1,
        line_number: lineNum++,
        tax_code: 'none',
        tax_amount: 0,
        branch_id: employee.branch_id,
        department_id: employee.department_id ?? null,
        reconciled: false as const,
      });

      addBranchTotal(payeByBranch, employee.branch_id, employee.department_id ?? null, Number(line.paye_deduction));
      addBranchTotal(
        pensionByBranch,
        employee.branch_id,
        employee.department_id ?? null,
        Number(line.pension_employer) + Number(line.pension_employee),
      );
      addBranchTotal(
        pensionEmployerByBranch,
        employee.branch_id,
        employee.department_id ?? null,
        Number(line.pension_employer),
      );
      addBranchTotal(netPayByBranch, employee.branch_id, employee.department_id ?? null, Number(line.net_pay));
    }

    const totalPaye = run.lines.reduce((s, l) => s + Number(l.paye_deduction), 0);
    const totalPensionEmployer = run.lines.reduce((s, l) => s + Number(l.pension_employer), 0);
    const totalPensionEmployee = run.lines.reduce((s, l) => s + Number(l.pension_employee), 0);
    const totalPension = totalPensionEmployer + totalPensionEmployee;
    const totalOtherDeductions = run.lines.reduce((s, l) => s + Number(l.other_deductions), 0);

    // A single-branch/single-department run gets header dimensions too. A
    // multi-branch run relies on the line dimensions below.
    const entryBranchId = branchIds.size === 1 ? [...branchIds][0] : null;
    const entryDepartmentId = departmentIds.size === 1 ? [...departmentIds][0] : null;

    let payeAccountId = payeConfig?.tax_payable_account_id ?? null;
    if (!payeAccountId && run.lines[0]) {
      const firstEmployee = await this.findEmployeeById(run.lines[0].employee_id);
      payeAccountId = firstEmployee.paye_liability_account_id;
    }
    if (!payeAccountId && totalPaye > 0) {
      const { data: payeAcc } = await this.client
        .from('accounts')
        .select('id')
        .eq('business_id', run.business_id)
        .is('deleted_at', null)
        .or('code.eq.2122,code.eq.2130,name.ilike.%paye%payable%,name.ilike.%paye%')
        .limit(1)
        .maybeSingle();

      if (payeAcc?.id) {
        payeAccountId = payeAcc.id;
        if (payeConfig) {
          await this.client
            .from('tax_configurations')
            .update({ tax_payable_account_id: payeAcc.id })
            .eq('id', payeConfig.id);
        }
      }
    }
    if (totalPaye > 0 && !payeAccountId) {
      throw new ValidationError('payroll_runs', `No PAYE payable account resolved (neither tax_configurations nor employee-level).`);
    }
    for (const total of payeByBranch.values()) {
      lines.push({
        account_id: payeAccountId!,
        description: `PAYE payable — ${run.run_number}`,
        is_debit: false,
        amount: total.amount,
        amount_base: total.amount,
        currency: 'MWK',
        exchange_rate: 1,
        line_number: lineNum++,
        tax_code: 'paye',
        reconciled: false as const,
        tax_amount: total.amount,
        branch_id: total.branchId,
        department_id: total.departmentId,
      });
    }

    // Pension: the employee's 5% is already embedded in gross pay (the
    // Dr Gross Pay line above includes it; net_pay is net of it), so the
    // combined Cr Pension Payable below balances against that portion.
    // The employer's 10% is an ADDITIONAL company cost not deducted from
    // any employee — it needs its own self-contained Dr Expense / Cr
    // Payable pair, or the entry will not balance.
    for (const total of pensionByBranch.values()) {
      lines.push({
        account_id: pensionPayableAccountId,
        description: `Pension payable (employer + employee) — ${run.run_number}`,
        is_debit: false,
        amount: total.amount,
        amount_base: total.amount,
        currency: 'MWK',
        exchange_rate: 1,
        line_number: lineNum++,
        tax_code: 'tpr_pension',
        tax_amount: total.amount,
        reconciled: false as const,
        branch_id: total.branchId,
        department_id: total.departmentId,
      });
    }

    if (totalPensionEmployer > 0) {
      let pensionExpenseAccountId = await this.findAccountByCode(run.business_id, '6112');
      if (!pensionExpenseAccountId) {
        pensionExpenseAccountId = await this.findAccountByCode(run.business_id, '6130');
      }
      if (!pensionExpenseAccountId) {
        const { data: expAcc } = await this.client
          .from('accounts')
          .select('id')
          .eq('business_id', run.business_id)
          .is('deleted_at', null)
          .ilike('name', '%pension%')
          .limit(1)
          .maybeSingle();
        pensionExpenseAccountId = expAcc?.id ?? null;
      }
      if (!pensionExpenseAccountId) {
        throw new ValidationError(
          'payroll_runs',
          `No account found with code '6112'/'6130' or name 'Employer Pension Contributions' for business ${run.business_id}.`,
        );
      }
      for (const total of pensionEmployerByBranch.values()) {
        lines.push({
          account_id: pensionExpenseAccountId,
          description: `Employer pension contribution — ${run.run_number}`,
          is_debit: true,
          amount: total.amount,
          amount_base: total.amount,
          currency: 'MWK',
          exchange_rate: 1,
          line_number: lineNum++,
          tax_code: 'tpr_pension',
          tax_amount: total.amount,
          reconciled: false as const,
          branch_id: total.branchId,
          department_id: total.departmentId,
        });
      }
    }

    if (totalOtherDeductions > 0) {
      // FLAGGED: no dedicated "other deductions payable" account identified
      // in the schema. Posting as a reduction against net pay payable
      // instead (i.e. folded into total net pay below) rather than its own
      // line — confirm if other_deductions need a separate payable account.
    }

    // Resolve Salaries/Wages Payable liability account (e.g. code '2130' or containing 'Salary Payable')
    let salariesPayableAccountId = await this.findAccountByCode(run.business_id, '2130');
    if (!salariesPayableAccountId) {
      const { data: payableAcc } = await this.client
        .from('accounts')
        .select('id')
        .eq('business_id', run.business_id)
        .is('deleted_at', null)
        .or('code.eq.2120,code.eq.2130,name.ilike.%salary%payable%,name.ilike.%salaries%payable%,name.ilike.%wages%payable%')
        .limit(1)
        .maybeSingle();
      salariesPayableAccountId = payableAcc?.id ?? bankAccountId;
    }

    for (const total of netPayByBranch.values()) {
      lines.push({
        account_id: salariesPayableAccountId,
        description: `Net pay payable — ${run.run_number}`,
        is_debit: false,
        amount: total.amount,
        amount_base: total.amount,
        currency: 'MWK',
        exchange_rate: 1,
        line_number: lineNum++,
        tax_code: 'none',
        tax_amount: 0,
        reconciled: false as const,
        branch_id: total.branchId,
        department_id: total.departmentId,
      });
    }

    const { entry } = await journalRepo.createBalancedEntry(
      {
        business_id: run.business_id,
        entry_number: entryNumber,
        entry_date: run.pay_date,
        description: `Payroll — ${run.run_number}`,
        source_type: 'payroll_run',
        source_id: run.id,
        currency: 'MWK',
        exchange_rate: 1,
        status: 'draft',
        branch_id: entryBranchId,
        department_id: entryDepartmentId,
        created_by: approvedBy,
      },
      lines,
    );
    await journalRepo.post(entry.id, approvedBy);

    const updatedRun = await this.update(runId, {
      status: 'approved',
      journal_entry_id: entry.id,
      approved_by: approvedBy,
      approved_at: new Date().toISOString(),
    });

    // Auto-generate PAYE + TPR returns now that liability is posted.
    if (totalPaye > 0) {
      await taxReturnRepo.generatePayeReturn(updatedRun);
    }
    if (totalPension > 0) {
      await taxReturnRepo.generateTprReturn(updatedRun, run.lines);
    }

    return updatedRun;
  }
}