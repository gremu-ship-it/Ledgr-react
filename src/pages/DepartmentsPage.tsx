import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Users2, Plus, MoreVertical, GitBranch, Link2, BedDouble,
  XCircle, Pencil, Loader2, AlertCircle, BarChart3, FolderTree,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { repos } from '@/lib/repositories';
import { isHealthcareBusiness } from '@/lib/healthcare/access';
import { getWardsAndBeds } from '@/services/inpatientService';
import {
  normalizeCentreType,
  wouldCreateDepartmentCycle,
} from '@/lib/departmentPerformance';
import type { Row } from '@/dal/types/database';
import type { DepartmentCentreType } from '@/types/healthcare';

// ── Types ─────────────────────────────────────────────────────────────────────

const CENTRE_TYPES: readonly DepartmentCentreType[] = [
  'department',
  'ward',
  'clinical_unit',
  'diagnostic_unit',
  'support',
];

const CENTRE_TYPE_BADGES: Record<DepartmentCentreType, string> = {
  department: 'bg-slate-100 text-slate-700 border-slate-200',
  ward: 'bg-sky-50 text-sky-700 border-sky-200',
  clinical_unit: 'bg-brand-50 text-brand-700 border-brand-200',
  diagnostic_unit: 'bg-amber-50 text-amber-800 border-amber-200',
  support: 'bg-gray-100 text-gray-600 border-gray-200',
};

interface DepartmentFormData {
  name: string;
  code: string;
  cost_centre: string;
  centre_type: DepartmentCentreType;
  parent_department_id: string;
  branch_id: string;
}

const EMPTY_FORM: DepartmentFormData = {
  name: '',
  code: '',
  cost_centre: '',
  centre_type: 'department',
  parent_department_id: '',
  branch_id: '',
};

// ── Modal ─────────────────────────────────────────────────────────────────────

interface DepartmentModalProps {
  open: boolean;
  editingId?: string | null;
  initial?: DepartmentFormData;
  departments: Row<'departments'>[];
  branches: Row<'branches'>[];
  costCentreCodes: string[];
  healthcareMode: boolean;
  onClose: () => void;
  onSubmit: (data: DepartmentFormData) => void;
  isLoading: boolean;
}

function DepartmentModal(props: DepartmentModalProps) {
  if (!props.open) return null;
  return <DepartmentModalBody {...props} />;
}

function DepartmentModalBody({
  editingId,
  initial,
  departments,
  branches,
  costCentreCodes,
  healthcareMode,
  onClose,
  onSubmit,
  isLoading,
}: DepartmentModalProps) {
  const { t } = useTranslation();
  const [form, setForm] = useState<DepartmentFormData>(initial ?? EMPTY_FORM);

  const parentCandidates = useMemo(
    () =>
      departments.filter((dept) => {
        if (editingId && dept.id === editingId) return false;
        if (
          editingId &&
          wouldCreateDepartmentCycle(departments, editingId, dept.id)
        ) {
          return false;
        }
        return true;
      }),
    [departments, editingId],
  );

  const set =
    (field: keyof DepartmentFormData) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm((f) => ({
        ...f,
        [field]: field === 'cost_centre' ? e.target.value.toUpperCase() : e.target.value,
      }));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
        <h2 className="mb-4 text-base font-semibold text-gray-900">
          {initial ? t('pages.departments.editTitle') : t('pages.departments.newTitle')}
        </h2>

        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-600">
              {t('pages.departments.name')} <span className="text-red-500">*</span>
            </label>
            <input
              value={form.name}
              onChange={set('name')}
              placeholder={
                healthcareMode
                  ? t('pages.departments.namePlaceholderClinic')
                  : t('pages.departments.namePlaceholder')
              }
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                {t('pages.departments.centreType')}
              </label>
              <select
                value={form.centre_type}
                onChange={set('centre_type')}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              >
                {CENTRE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(`pages.departments.centreTypes.${type}`)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                {t('pages.departments.code')}
              </label>
              <input
                value={form.code}
                onChange={set('code')}
                placeholder={t('pages.departments.codePlaceholder')}
                maxLength={10}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm uppercase focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-gray-600">
              {t('pages.departments.parentDepartment')}
            </label>
            <select
              value={form.parent_department_id}
              onChange={set('parent_department_id')}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            >
              <option value="">{t('pages.departments.noParentDepartment')}</option>
              {parentCandidates.map((dept) => (
                <option key={dept.id} value={dept.id}>
                  {dept.name}{dept.cost_centre ? ` [${dept.cost_centre}]` : ''}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-gray-500">
              {t('pages.departments.parentDepartmentHelp')}
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-gray-600">
              {t('pages.departments.costCentre')}
            </label>
            <input
              value={form.cost_centre}
              onChange={set('cost_centre')}
              placeholder={
                healthcareMode
                  ? t('pages.departments.costCentrePlaceholderClinic')
                  : t('pages.departments.costCentrePlaceholder')
              }
              list="department-cost-centre-codes"
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm uppercase focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            />
            <datalist id="department-cost-centre-codes">
              {costCentreCodes.map((code) => (
                <option key={code} value={code} />
              ))}
            </datalist>
            <p className="mt-1 text-xs text-gray-600">{t('pages.departments.costCentreHelp')}</p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-gray-600">
              {t('pages.departments.branchOptional')}
            </label>
            <select
              value={form.branch_id}
              onChange={set('branch_id')}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            >
              <option value="">{t('pages.departments.noSpecificBranch')}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-gray-500">
              {healthcareMode
                ? t('pages.departments.branchHelpClinic')
                : t('pages.departments.branchHelp')}
            </p>
          </div>
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={() => onSubmit(form)}
            disabled={!form.name.trim() || isLoading}
            className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600 disabled:opacity-50"
          >
            {isLoading && <Loader2 size={14} className="animate-spin" />}
            {initial ? t('common.save') : t('pages.departments.create')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function DepartmentsPage() {
  const { t } = useTranslation();
  const currentBusiness = useAppStore((s) => s.currentBusiness?.business ?? null);
  const businessId = currentBusiness?.id;
  const healthcareMode = isHealthcareBusiness(currentBusiness);
  const queryClient = useQueryClient();

  const [modalOpen,   setModalOpen]   = useState(false);
  const [editTarget,  setEditTarget]  = useState<{ id: string; data: DepartmentFormData } | null>(null);
  const [menuOpen,    setMenuOpen]    = useState<string | null>(null);

  const { data: departments = [], isLoading, isError } = useQuery({
    queryKey: ['departments', businessId],
    queryFn: () => repos.department.findByBusiness(businessId!),
    enabled: Boolean(businessId),
  });

  const { data: branches = [] } = useQuery({
    queryKey: ['branches', businessId],
    queryFn: () => repos.branch.findByBusiness(businessId!),
    enabled: Boolean(businessId),
  });

  const { data: wards = [] } = useQuery({
    queryKey: ['healthcare', 'inpatient', 'wards', businessId],
    queryFn: () => getWardsAndBeds(businessId!),
    enabled: Boolean(businessId) && healthcareMode,
  });

  const branchById = useMemo(
    () => new Map<string, Row<'branches'>>((branches ?? []).map((b) => [b.id, b])),
    [branches],
  );
  const departmentById = useMemo(
    () => new Map<string, Row<'departments'>>((departments ?? []).map((d) => [d.id, d])),
    [departments],
  );
  const childrenCountById = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dept of departments) {
      if (dept.parent_department_id) {
        counts.set(dept.parent_department_id, (counts.get(dept.parent_department_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [departments]);

  const wardsByDepartmentId = useMemo(() => {
    const grouped = new Map<string, typeof wards>();
    for (const ward of wards) {
      if (!ward.department_id) continue;
      const bucket = grouped.get(ward.department_id) ?? [];
      bucket.push(ward);
      grouped.set(ward.department_id, bucket);
    }
    return grouped;
  }, [wards]);

  // Sort departments into tree order (parent followed by its children).
  const orderedDepartments = useMemo(() => {
    const byParent = new Map<string, Row<'departments'>[]>();
    const roots: Row<'departments'>[] = [];
    for (const dept of departments) {
      if (dept.parent_department_id && departmentById.has(dept.parent_department_id)) {
        const list = byParent.get(dept.parent_department_id) ?? [];
        list.push(dept);
        byParent.set(dept.parent_department_id, list);
      } else {
        roots.push(dept);
      }
    }
    const result: Array<{ dept: Row<'departments'>; depth: number }> = [];
    const seen = new Set<string>();
    const visit = (dept: Row<'departments'>, depth: number) => {
      if (seen.has(dept.id)) return;
      seen.add(dept.id);
      result.push({ dept, depth });
      for (const child of byParent.get(dept.id) ?? []) {
        visit(child, depth + 1);
      }
    };
    for (const root of roots) visit(root, 0);
    for (const dept of departments) {
      if (!seen.has(dept.id)) visit(dept, 0);
    }
    return result;
  }, [departments, departmentById]);

  const createMutation = useMutation({
    mutationFn: (form: DepartmentFormData) =>
      repos.department.createDepartment({
        business_id: businessId!,
        name: form.name.trim(),
        code: form.code.trim().toUpperCase() || form.name.slice(0, 10).toUpperCase(),
        cost_centre: form.cost_centre.trim() || null,
        centre_type: form.centre_type,
        parent_department_id: form.parent_department_id || null,
        branch_id: form.branch_id || null,
        is_active: true,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['departments', businessId] });
      setModalOpen(false);
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, form }: { id: string; form: DepartmentFormData }) =>
      repos.department.updateDepartment(id, {
        name: form.name.trim(),
        code: form.code.trim().toUpperCase() || undefined,
        cost_centre: form.cost_centre.trim() || null,
        centre_type: form.centre_type,
        parent_department_id: form.parent_department_id || null,
        branch_id: form.branch_id || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['departments', businessId] });
      queryClient.invalidateQueries({ queryKey: ['healthcare', 'inpatient', 'wards', businessId] });
      setEditTarget(null);
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => repos.department.deactivateDepartment(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['departments', businessId] });
    },
  });

  if (!businessId) return null;

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">
            {healthcareMode ? t('pages.departments.clinicTitle') : t('pages.departments.title')}
          </h1>
          <p className="mt-1 text-sm text-gray-500">
            {healthcareMode
              ? t('pages.departments.clinicDescription')
              : t('pages.departments.description')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {healthcareMode ? (
            <Link
              to="/reports?tab=branches"
              className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
            >
              <BarChart3 size={15} />
              {t('pages.departments.viewCostCentrePnl')}
            </Link>
          ) : null}
          <button
            onClick={() => setModalOpen(true)}
            className="flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-600"
          >
            <Plus size={16} />
            {t('pages.departments.create')}
          </button>
        </div>
      </div>

      {healthcareMode ? (
        <div className="mb-4 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                <FolderTree size={16} />
              </span>
              <div>
                <p className="text-sm font-semibold text-gray-800">
                  {t('pages.departments.clinicSummaryTitle')}
                </p>
                <p className="mt-0.5 text-xs text-gray-500">
                  {t('pages.departments.clinicSummaryBody', {
                    costCentres: departments.filter((dept) => dept.cost_centre).length,
                    total: departments.length,
                    wards: wards.filter((ward) => ward.department_id).length,
                    totalWards: wards.length,
                  })}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/healthcare/wards"
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
              >
                <BedDouble size={13} /> {t('pages.departments.manageWards')}
              </Link>
              {branches.length > 0 ? (
                <Link
                  to="/branches"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
                >
                  <GitBranch size={13} /> {t('pages.departments.manageCampuses')}
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* Department list */}
      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl bg-gray-100" />
          ))}
        </div>
      ) : isError ? (
        <div className="flex items-center gap-3 rounded-2xl border border-red-100 bg-red-50 p-5">
          <AlertCircle size={18} className="text-red-500" />
          <p className="text-sm text-red-600">{t('pages.departments.loadError')}</p>
        </div>
      ) : departments.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-gray-200 py-16 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gray-50">
            <Users2 size={22} className="text-gray-300" />
          </div>
          <p className="text-sm font-medium text-gray-500">{t('pages.departments.emptyTitle')}</p>
          <p className="max-w-md text-xs text-gray-600">
            {healthcareMode
              ? t('pages.departments.emptyDescriptionClinic')
              : t('pages.departments.emptyDescription')}
          </p>
          <button
            onClick={() => setModalOpen(true)}
            className="mt-1 flex items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-600"
          >
            <Plus size={13} /> {t('pages.departments.create')}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {orderedDepartments.map(({ dept, depth }) => {
            const branch = dept.branch_id ? branchById.get(dept.branch_id) : undefined;
            const parentDept = dept.parent_department_id
              ? departmentById.get(dept.parent_department_id)
              : undefined;
            const centreType = normalizeCentreType(dept.centre_type);
            const childCount = childrenCountById.get(dept.id) ?? 0;
            const linkedWards = wardsByDepartmentId.get(dept.id) ?? [];

            return (
              <div
                key={dept.id}
                className={`relative rounded-2xl border bg-white p-5 shadow-soft ${
                  depth > 0 ? 'border-brand-100' : 'border-gray-200'
                }`}
              >
                {/* Menu */}
                <div className="absolute right-3 top-3">
                  <button
                    aria-label={t('pages.departments.moreActions', { name: dept.name })}
                    onClick={() => setMenuOpen(menuOpen === dept.id ? null : dept.id)}
                    className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-50 hover:text-gray-600"
                  >
                    <MoreVertical size={15} />
                  </button>
                  {menuOpen === dept.id && (
                    <div className="absolute right-0 top-8 z-10 w-40 rounded-xl border border-gray-100 bg-white py-1 shadow-lg">
                      <button
                        onClick={() => {
                          setEditTarget({
                            id: dept.id,
                            data: {
                              name: dept.name,
                              code: dept.code ?? '',
                              cost_centre: dept.cost_centre ?? '',
                              centre_type: centreType,
                              parent_department_id: dept.parent_department_id ?? '',
                              branch_id: dept.branch_id ?? '',
                            },
                          });
                          setMenuOpen(null);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
                      >
                        <Pencil size={13} /> {t('common.edit')}
                      </button>
                      <button
                        onClick={() => {
                          deactivateMutation.mutate(dept.id);
                          setMenuOpen(null);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2 text-sm text-red-600 hover:bg-red-50"
                      >
                        <XCircle size={13} /> {t('pages.departments.deactivate')}
                      </button>
                    </div>
                  )}
                </div>

                {/* Content */}
                <div className="mb-3 flex items-center gap-3 pr-6">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gray-50">
                    {centreType === 'ward' ? (
                      <BedDouble size={16} className="text-sky-600" />
                    ) : (
                      <Users2 size={16} className="text-gray-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-gray-800">{dept.name}</p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${CENTRE_TYPE_BADGES[centreType]}`}
                      >
                        {t(`pages.departments.centreTypes.${centreType}`)}
                      </span>
                      {dept.code && <span className="text-xs text-gray-500">{dept.code}</span>}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  {parentDept && (
                    <div className="flex items-center gap-1.5 text-xs font-medium text-brand-700">
                      <Link2 size={12} />
                      {t('pages.departments.underParent', { name: parentDept.name })}
                    </div>
                  )}
                  {childCount > 0 && (
                    <div className="flex items-center gap-1.5 text-xs text-gray-500">
                      <FolderTree size={12} />
                      {t('pages.departments.subUnitsCount', { count: childCount })}
                    </div>
                  )}
                  {dept.cost_centre && (
                    <div className="flex items-center gap-2 text-xs text-gray-500">
                      {t('pages.departments.costCentreValue', { value: dept.cost_centre })}
                    </div>
                  )}
                  {linkedWards.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {linkedWards.map((ward) => (
                        <span
                          key={ward.id}
                          className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800"
                        >
                          <BedDouble size={11} />
                          {ward.name} ({ward.beds?.length ?? ward.total_capacity})
                        </span>
                      ))}
                    </div>
                  )}
                  {branch && (
                    <div className="flex items-center gap-2 text-xs text-gray-500">
                      {t('pages.departments.branchValue', { name: branch.name })}
                    </div>
                  )}
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-gray-50 pt-3">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      dept.is_active
                        ? 'bg-emerald-50 text-brand-600'
                        : 'bg-gray-100 text-gray-400'
                    }`}
                  >
                    {dept.is_active ? t('common.active') : t('common.inactive')}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create modal */}
      <DepartmentModal
        open={modalOpen}
        departments={departments}
        branches={branches}
        costCentreCodes={departments
          .map((dept) => dept.cost_centre?.trim() ?? '')
          .filter((code, index, all) => Boolean(code) && all.indexOf(code) === index)}
        healthcareMode={healthcareMode}
        onClose={() => setModalOpen(false)}
        onSubmit={(form) => createMutation.mutate(form)}
        isLoading={createMutation.isPending}
      />

      {/* Edit modal */}
      <DepartmentModal
        open={Boolean(editTarget)}
        editingId={editTarget?.id ?? null}
        initial={editTarget?.data}
        departments={departments}
        branches={branches}
        costCentreCodes={departments
          .map((dept) => dept.cost_centre?.trim() ?? '')
          .filter((code, index, all) => Boolean(code) && all.indexOf(code) === index)}
        healthcareMode={healthcareMode}
        onClose={() => setEditTarget(null)}
        onSubmit={(form) =>
          editTarget && updateMutation.mutate({ id: editTarget.id, form })
        }
        isLoading={updateMutation.isPending}
      />
    </div>
  );
}
