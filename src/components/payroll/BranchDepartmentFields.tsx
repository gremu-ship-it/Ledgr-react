import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { repos } from '@/lib/repositories';

export interface EmployeeAttribution {
  branch_id: string;
  department_id: string;
}

interface BranchDepartmentFieldsProps {
  businessId: string;
  value: EmployeeAttribution;
  onChange: (patch: Partial<EmployeeAttribution>) => void;
  /** Branch the signed-in user is scoped to, when their membership has one. */
  lockedBranchId?: string | null;
}

/**
 * Branch and department for an employee record.
 *
 * Branch is required whenever the business has at least one active branch —
 * the same rule `calculate_pay_run` enforces with 23502. Department is always
 * optional and never blocks a pay run.
 *
 * A branch-bound user (business_users.branch_id set) may only pick that branch;
 * the rest are not offered, and the field is shown as read-only rather than as
 * an empty choice that would be refused on save.
 */
export function BranchDepartmentFields({ businessId, value, onChange, lockedBranchId }: BranchDepartmentFieldsProps) {
  const { t } = useTranslation();

  const branchesQuery = useQuery({
    queryKey: ['branches', businessId],
    enabled: Boolean(businessId),
    queryFn: () => repos.branch.findActive(businessId),
  });
  const departmentsQuery = useQuery({
    queryKey: ['departments', businessId],
    enabled: Boolean(businessId),
    queryFn: () => repos.department.findActive(businessId),
  });

  const branches = Array.isArray(branchesQuery.data) ? branchesQuery.data : [];
  const departments = Array.isArray(departmentsQuery.data) ? departmentsQuery.data : [];
  const branchRequired = !lockedBranchId && branches.length > 0;
  const options = lockedBranchId ? branches.filter((branch) => branch.id === lockedBranchId) : branches;

  // A branch-bound user has exactly one choice, so it is already the answer:
  // prefill it rather than showing a disabled empty control they cannot fix.
  // The form's own guard would otherwise refuse their save for a blank field.
  useEffect(() => {
    if (lockedBranchId && value.branch_id !== lockedBranchId) {
      onChange({ branch_id: lockedBranchId });
    }
    // onChange is a stable setter passed by the page; re-running on identity
    // change would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockedBranchId, value.branch_id]);

  const inputClass = 'h-10 w-full rounded-lg border border-[#D5DFE6] bg-white px-3 text-sm text-[#283746] outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

  // Wait for the real option list before painting the control. A <select>
  // that mounts with its intended value but no matching option silently
  // resets to "", which for a branch-bound user would look like "no branch"
  // on a field they cannot edit.
  if (branchesQuery.isPending) {
    return (
      <div className="grid gap-4 sm:grid-cols-2" aria-busy="true">
        <div className="h-10 animate-pulse rounded-lg bg-[#F3F6F8]" />
        <div className="h-10 animate-pulse rounded-lg bg-[#F3F6F8]" />
      </div>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="block space-y-1.5">
        <span className="text-sm font-medium text-[#526B80]">
          {t('payroll.branch')}{branchRequired && <span className="ml-1 text-red-600" aria-hidden="true">*</span>}
        </span>
        <select
          aria-label={t('payroll.branch')}
          value={lockedBranchId ?? value.branch_id}
          disabled={Boolean(lockedBranchId)}
          onChange={(event) => onChange({ branch_id: event.target.value })}
          className={`${inputClass} disabled:bg-gray-50 disabled:text-gray-700`}
        >
          {!branchRequired && !lockedBranchId && <option value="">{t('payroll.noBranch')}</option>}
          {branchRequired && <option value="">{t('payroll.selectBranch')}</option>}
          {options.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branch.name}{branch.code ? ` (${branch.code})` : ''}
            </option>
          ))}
        </select>
        {branchRequired && value.branch_id === '' && (
          <span className="block text-xs text-amber-700">{t('payroll.branchRequiredHint')}</span>
        )}
        {lockedBranchId && (
          <span className="block text-xs text-[#778795]">{t('payroll.branchLockedHint')}</span>
        )}
      </label>

      <label className="block space-y-1.5">
        <span className="text-sm font-medium text-[#526B80]">{t('payroll.department')}</span>
        <select
          aria-label={t('payroll.departmentSelect')}
          value={value.department_id}
          onChange={(event) => onChange({ department_id: event.target.value })}
          className={inputClass}
        >
          <option value="">{t('payroll.noDepartment')}</option>
          {departments.map((department) => (
            <option key={department.id} value={department.id}>{department.name}</option>
          ))}
        </select>
        <span className="block text-xs text-[#778795]">{t('payroll.departmentOptionalHint')}</span>
      </label>
    </div>
  );
}
