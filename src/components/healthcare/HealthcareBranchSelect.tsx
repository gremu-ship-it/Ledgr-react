import { useTranslation } from 'react-i18next';
import type { HealthcareBranchOption } from '@/services/healthcareBranch';

export function HealthcareBranchSelect({
  branches, value, required, disabled, onChange,
}: {
  branches: HealthcareBranchOption[];
  value: string | null;
  required: boolean;
  disabled?: boolean;
  onChange: (branchId: string) => void;
}) {
  const { t } = useTranslation();
  if (!required) return null;
  return (
    <label className="block text-sm font-medium text-gray-700">
      {t('healthcare.branch.select', 'Healthcare branch')} <span className="text-red-600">*</span>
      <select
        required
        value={value ?? ''}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 disabled:bg-gray-50"
      >
        <option value="">{t('healthcare.branch.choose', 'Select a branch')}</option>
        {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
      </select>
    </label>
  );
}
