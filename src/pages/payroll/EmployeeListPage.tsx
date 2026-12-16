import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { AlertTriangle, Plus, RotateCcw, Search, Upload } from 'lucide-react';
import { ImportEmployeesModal } from '@/components/payroll/ImportEmployeesModal';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { TableSkeleton } from '@/components/ui/Skeleton';
import { repos } from '@/lib/repositories';
import { usePermissions } from '@/hooks/usePermissions';
import { useAppStore } from '@/store/useAppStore';
import { formatDate, formatMoney, employeeDisplayName, text } from './employeeUtils';

const PAGE_SIZE = 25;
type StatusFilter = '' | 'active' | 'on_leave' | 'terminated' | 'suspended';

const statusStyles: Record<Exclude<StatusFilter, ''>, string> = {
  active: 'bg-emerald-50 text-emerald-700',
  on_leave: 'bg-amber-50 text-amber-700',
  terminated: 'bg-gray-100 text-gray-700',
  suspended: 'bg-red-50 text-red-700',
};

export function EmployeeListPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { role } = usePermissions();
  const currentBusiness = useAppStore((state) => state.currentBusiness);
  const businessId = currentBusiness?.business?.id ?? '';
  const currency = currentBusiness?.business?.base_currency ?? 'MWK';
  // Only roles the database treats as branch-bound (`payroll_manager` with an
  // assigned branch) are scoped to one branch; owner/admin/accountant stay
  // organisation-wide even when `business_users.branch_id` is populated.
  const branchBoundId = role === 'payroll_manager' ? (currentBusiness?.branch_id ?? null) : null;
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('');
  const [branchId, setBranchId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [page, setPage] = useState(1);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importedNumbersByBusiness, setImportedNumbersByBusiness] = useState<Record<string, string[]>>({});
  const sessionImportedNumbers = new Set(importedNumbersByBusiness[businessId] ?? []);

  const effectiveBranchId = branchBoundId ?? (branchId || undefined);

  const employeesQuery = useQuery({
    queryKey: ['payroll-employees', businessId, { search, status, branchId: effectiveBranchId ?? '', departmentId, page, pageSize: PAGE_SIZE }],
    enabled: Boolean(businessId),
    queryFn: () => repos.payrollFullCycle.getEmployees(businessId, {
      search,
      status: status || undefined,
      branchId: effectiveBranchId,
      departmentId: departmentId || undefined,
      page,
      pageSize: PAGE_SIZE,
    }),
  });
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
  const visibleBranches = branchBoundId
    ? branches.filter((branch) => branch.id === branchBoundId)
    : branches;
  const departments = Array.isArray(departmentsQuery.data) ? departmentsQuery.data : [];
  const hasBranches = branches.length > 0;
  const hasFilters = Boolean(search.trim() || status || (!branchBoundId && branchId) || departmentId);
  const resetFilters = () => {
    setSearch('');
    setStatus('');
    setBranchId('');
    setDepartmentId('');
    setPage(1);
  };

  const rows = Array.isArray(employeesQuery.data?.rows) ? employeesQuery.data.rows : [];
  const totalPages = Math.max(1, Math.ceil((employeesQuery.data?.count ?? 0) / PAGE_SIZE));
  const openEmployee = (id: unknown) => navigate(`/payroll/employees/${encodeURIComponent(String(id))}`);

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{t('payroll.employees')}</h1>
          <p className="mt-1 text-sm text-gray-600">{t('payroll.employeeDirectoryDescription')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setShowImportModal(true)}>
            <Upload className="h-4 w-4" aria-hidden="true" />
            {t('payroll.importCsv')}
          </Button>
          <Button onClick={() => navigate('/payroll/employees/new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {t('payroll.addEmployee')}
          </Button>
        </div>
      </header>

      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm" aria-label={t('payroll.employeeDirectoryFilters')}>
        <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
          <label className="relative min-w-56 flex-1">
            <span className="sr-only">{t('payroll.searchEmployees')}</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(1); }}
              placeholder={t('payroll.searchEmployees')}
              className="h-10 w-full rounded-lg border border-gray-300 bg-white pl-9 pr-3 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-600">
            <span className="shrink-0">{t('payroll.branch')}</span>
            <select
              value={branchBoundId ?? branchId}
              disabled={Boolean(branchBoundId)}
              onChange={(event) => { setBranchId(event.target.value); setPage(1); }}
              className="h-10 min-w-40 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50 disabled:text-gray-700"
            >
              {!branchBoundId && <option value="">{t('payroll.allBranches')}</option>}
              {!branchBoundId && <option value="unassigned">{t('payroll.unassignedBranch')}</option>}
              {visibleBranches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}{branch.code ? ` (${branch.code})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-600">
            <span className="shrink-0">{t('payroll.department')}</span>
            <select
              value={departmentId}
              onChange={(event) => { setDepartmentId(event.target.value); setPage(1); }}
              className="h-10 min-w-44 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            >
              <option value="">{t('payroll.allDepartments')}</option>
              <option value="unassigned">{t('payroll.unassignedDepartment')}</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>
                  {department.name}{department.cost_centre ? ` · ${department.cost_centre}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-600">
            <span className="shrink-0">{t('payroll.status')}</span>
            <select
              value={status}
              onChange={(event) => { setStatus(event.target.value as StatusFilter); setPage(1); }}
              className="h-10 min-w-36 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            >
              <option value="">{t('payroll.allStatuses')}</option>
              <option value="active">{t('payroll.statusActive')}</option>
              <option value="on_leave">{t('payroll.statusOnLeave')}</option>
              <option value="terminated">{t('payroll.statusTerminated')}</option>
              <option value="suspended">{t('payroll.statusSuspended')}</option>
            </select>
          </label>
          {hasFilters && (
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">
                {t('payroll.filteredView')}
              </span>
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {t('payroll.resetFilters')}
              </Button>
            </div>
          )}
        </div>
      </section>

      {employeesQuery.isError && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{t('payroll.employeeLoadFailed')}</p>
      )}

      {employeesQuery.isPending ? <TableSkeleton rows={6} /> : rows.length === 0 ? (
        <EmptyState
          title={hasFilters ? t('payroll.noEmployeesMatch') : t('payroll.noEmployeesYet')}
          description={hasFilters ? t('payroll.adjustEmployeeFilters') : t('payroll.noEmployeesDescription')}
          actionLabel={!hasFilters ? t('payroll.addEmployee') : undefined}
          onAction={!hasFilters ? () => navigate('/payroll/employees/new') : undefined}
          secondaryLabel={!hasFilters ? t('payroll.importCsv') : undefined}
          onSecondary={!hasFilters ? () => setShowImportModal(true) : undefined}
          variant={hasFilters ? 'search' : 'finance'}
        />
      ) : (
        <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th scope="col" className="px-4 py-3">{t('payroll.employee')}</th>
                  <th scope="col" className="px-4 py-3">{t('payroll.branch')}</th>
                  <th scope="col" className="px-4 py-3">{t('payroll.department')}</th>
                  <th scope="col" className="px-4 py-3">{t('payroll.jobTitle')}</th>
                  <th scope="col" className="px-4 py-3">{t('payroll.hireDate')}</th>
                  <th scope="col" className="px-4 py-3">{t('payroll.grossSalary')}</th>
                  <th scope="col" className="px-4 py-3">{t('payroll.status')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((employee) => {
                  const employeeId = String(employee.id ?? '');
                  const employeeStatus = text(employee.status, 'active') as Exclude<StatusFilter, ''>;
                  const statusStyle = statusStyles[employeeStatus] ?? statusStyles.active;
                  return (
                    <tr
                      key={employeeId}
                      onClick={() => employeeId && openEmployee(employeeId)}
                      onKeyDown={(event) => {
                        if ((event.key === 'Enter' || event.key === ' ') && employeeId) {
                          event.preventDefault();
                          openEmployee(employeeId);
                        }
                      }}
                      tabIndex={0}
                      className="cursor-pointer outline-none hover:bg-gray-50 focus-visible:bg-gray-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
                      aria-label={t('payroll.openEmployee', { name: employeeDisplayName(employee) })}
                    >
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span className="block font-medium text-gray-900">{employeeDisplayName(employee) || text(employee.employee_number, '—')}</span>
                        <span className="mt-0.5 block text-xs text-gray-500">{text(employee.employee_number, '—')}</span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        {employee.branch_id
                          ? <span className="text-gray-700">{text((employee.branch as { name?: unknown } | undefined)?.name, '—')}</span>
                          : hasBranches ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-gray-500">—</span>
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                {t('payroll.noBranchPayrollBlock')}
                              </span>
                            </div>
                          ) : <span className="text-gray-500">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-gray-700">{text((employee.department_rel as { name?: unknown } | undefined)?.name ?? employee.department, '—')}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-gray-700">{text(employee.job_title, '—')}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-gray-700">{formatDate(employee.hire_date ?? employee.start_date, i18n.language)}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 font-medium text-gray-900">{formatMoney(employee.gross_salary, currency, i18n.language)}</td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${statusStyle}`}>
                          {t(`payroll.status${employeeStatus === 'on_leave' ? 'OnLeave' : employeeStatus.charAt(0).toUpperCase() + employeeStatus.slice(1)}`)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-4 py-3 text-sm text-gray-600">
            <span>{t('payroll.employeeCount', { count: employeesQuery.data?.count ?? 0 })}</span>
            <div className="flex items-center gap-3">
              <span>{t('payroll.pageOf', { page, total: totalPages })}</span>
              <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} aria-label={t('payroll.previousPage')}>
                {t('payroll.previous')}
              </Button>
              <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))} aria-label={t('payroll.nextPage')}>
                {t('payroll.next')}
              </Button>
            </div>
          </footer>
        </section>
      )}

      {showImportModal && businessId && (
        <ImportEmployeesModal
          businessId={businessId}
          lockedBranchId={branchBoundId}
          sessionImportedNumbers={sessionImportedNumbers}
          onEmployeesImported={(numbers) => {
            setImportedNumbersByBusiness((prev) => {
              const merged = new Set(prev[businessId] ?? []);
              for (const n of numbers) merged.add(n);
              return { ...prev, [businessId]: [...merged] };
            });
          }}
          onClose={() => setShowImportModal(false)}
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: ['payroll-employees', businessId] });
          }}
        />
      )}
    </main>
  );
}
