import { useAppStore } from '@/store/useAppStore';
import type { OrganisationCapability } from '@/lib/capabilities/profile';
import { getClinicalRoleConfig, normalizeClinicalRole } from '@/lib/healthcare/roles';

/**
 * All permission booleans derived from the current user's role
 * in the currently selected business.
 *
 * Role hierarchy (highest → lowest):
 *   owner > admin > accountant > payroll_manager > auditor > viewer
 *
 * Reads directly from the Zustand store — no network call needed
 * because the role is already loaded into currentBusiness.role
 * by useAuthListener on login.
 */
export interface Permissions {
  /** True for all roles — every member can read */
  canRead: boolean;

  /** True for owner, admin, accountant. payroll_manager can write payroll only — check canWritePayroll. */
  canWrite: boolean;

  /** True for owner and admin only */
  canDelete: boolean;

  /** True for owner and admin only */
  canManageUsers: boolean;

  /** True for owner only */
  canManageBilling: boolean;

  /** True for all except viewer */
  canExport: boolean;

  /** True for owner, admin, accountant, payroll_manager */
  canWritePayroll: boolean;

  canViewPayroll: boolean;
  canViewReports: boolean;
  canViewInventory: boolean;
  canViewFinance: boolean;

  /** The raw role string — use for role-specific UI labels */
  role: string | null;

  /** True when no business is selected or user has no membership */
  isGuest: boolean;

  /** Granular clinical sub-role when configured on business_users.clinical_role */
  clinicalRole?: string | null;

  /** True when the user can view clinical SOAP notes / diagnoses */
  canReadClinicalNotes?: boolean;

  /** True when the user can author clinical SOAP notes / diagnoses / orders */
  canWriteClinicalNotes?: boolean;
}

const GUEST: Permissions = {
  canRead: false,
  canWrite: false,
  canDelete: false,
  canManageUsers: false,
  canManageBilling: false,
  canExport: false,
  canWritePayroll: false,
  canViewPayroll: false,
  canViewReports: false,
  canViewInventory: false,
  canViewFinance: false,
  role: null,
  isGuest: true,
  clinicalRole: null,
  canReadClinicalNotes: false,
  canWriteClinicalNotes: false,
};

export function usePermissions(): Permissions {
  const currentBusiness = useAppStore((s) => s.currentBusiness);

  if (!currentBusiness) return GUEST;

  const role = currentBusiness.role;
  const clinicalRole = currentBusiness.clinical_role ?? null;

  const base = ((): Permissions => {
    switch (role) {
    case 'owner':
      return {
        canRead: true,
        canWrite: true,
        canDelete: true,
        canManageUsers: true,
        canManageBilling: true,
        canExport: true,
        canWritePayroll: true,
        canViewPayroll: true,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'admin':
      return {
        canRead: true,
        canWrite: true,
        canDelete: true,
        canManageUsers: true,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: true,
        canViewPayroll: true,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'supervisor':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'inventory_manager':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: true,
        canViewFinance: false,
        role,
        isGuest: false,
      };

    case 'data_entry':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: false,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: false,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'sales_clerk':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: false,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: false,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'accountant':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: true,
        canViewPayroll: true,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'payroll_manager':
      return {
        canRead: true,
        canWrite: false,       // write restricted to payroll only
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: true, // this is the exception
        canViewPayroll: true,
        canViewReports: false,
        canViewInventory: false,
        canViewFinance: false,
        role,
        isGuest: false,
      };

    case 'auditor':
      return {
        canRead: true,
        canWrite: false,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'viewer':
      return {
        canRead: true,
        canWrite: false,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: false,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'purchasing_officer':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'warehouse_worker':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: false,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: true,
        canViewFinance: false,
        role,
        isGuest: false,
      };

    case 'sales_manager':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'customer_service_rep':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: false,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: false,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'tax_compliance_officer':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: false,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'treasury_manager':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: false,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'asset_manager':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: false,
        canViewFinance: false,
        role,
        isGuest: false,
      };

    case 'board_member':
      return {
        canRead: true,
        canWrite: false,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'branch_manager':
      return {
        canRead: true,
        canWrite: true,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: true,
        role,
        isGuest: false,
      };

    case 'cashier':
      return {
        canRead: true,
        // NOT a master-data writer: can_write_business_data lists production's
        // 15 roles and this is not one of them. The till's authority is
        // can_operate_pos, which is checked by the POS commands themselves.
        canWrite: false,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: false,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: false,
        canViewFinance: false,
        role,
        isGuest: false,
      };

    case 'manager':
      return {
        canRead: true,
        // NOT a master-data writer: can_write_business_data lists production's
        // 15 roles and this is not one of them. The till's authority is
        // can_operate_pos, which is checked by the POS commands themselves.
        canWrite: false,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: true,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: true,
        canViewInventory: true,
        canViewFinance: false,
        role,
        isGuest: false,
      };

    case 'stock_clerk':
      return {
        canRead: true,
        // NOT a master-data writer: can_write_business_data lists production's
        // 15 roles and this is not one of them. The till's authority is
        // can_operate_pos, which is checked by the POS commands themselves.
        canWrite: false,
        canDelete: false,
        canManageUsers: false,
        canManageBilling: false,
        canExport: false,
        canWritePayroll: false,
        canViewPayroll: false,
        canViewReports: false,
        canViewInventory: true,
        canViewFinance: false,
        role,
        isGuest: false,
      };

    default:
      return GUEST;
    }
  })();

  if (base.isGuest) return GUEST;

  const clinicalProfile = getClinicalRoleConfig(clinicalRole);
  const normalizedClinicalRole = clinicalProfile?.value ?? clinicalRole;
  const isClinicPrivileged = role === 'owner' || role === 'admin';
  const isReadOnlyBaseRole = role === 'viewer' || role === 'auditor';

  const canReadClinicalNotes = clinicalProfile
    ? clinicalProfile.canReadClinicalNotes && role !== 'auditor'
    : ['owner', 'admin'].includes(role);

  const canWriteClinicalNotes = clinicalProfile
    ? clinicalProfile.canWriteClinicalNotes && !isReadOnlyBaseRole
    : ['owner', 'admin'].includes(role);

  if (clinicalProfile && !isClinicPrivileged) {
    const isHealthcareBusiness = currentBusiness.business.operating_models?.includes('HEALTHCARE') ?? false;
    return {
      ...base,
      // Healthcare write access is station-specific; a clinical profile must not
      // elevate a non-writer base role into global write authority.
      canWrite: isHealthcareBusiness ? base.canWrite : (isReadOnlyBaseRole ? false : true),
      canViewFinance: clinicalProfile.canViewFinance,
      canViewInventory: clinicalProfile.canViewInventory,
      canViewReports: clinicalProfile.canViewReports,
      canViewPayroll: false,
      canWritePayroll: false,
      canDelete: false,
      canManageUsers: false,
      canManageBilling: false,
      clinicalRole: normalizedClinicalRole,
      canReadClinicalNotes,
      canWriteClinicalNotes,
    };
  }

  return {
    ...base,
    clinicalRole: normalizedClinicalRole,
    canReadClinicalNotes,
    canWriteClinicalNotes,
  };
}

export type HealthcareStationAction =
  | 'patients_read' | 'patients_write' | 'triage_write'
  | 'procedure_read' | 'procedure_write' | 'lab_read' | 'lab_write' | 'lab_station_write'
  | 'radiology_read' | 'radiology_write' | 'pharmacy_read' | 'pharmacy_write' | 'prescription_write'
  | 'inpatient_read' | 'inpatient_write' | 'billing_read' | 'billing_write' | 'billing_station_write'
  | 'commissions_read' | 'commissions_write';

/** Client-side mirror of can_access_healthcare_station for UI affordances only. */
export function canAccessHealthcareStationForRole(
  action: HealthcareStationAction, role: string | null, clinicalRole?: string | null, isPlatformAdmin = false,
): boolean {
  if (isPlatformAdmin) return true;
  if (!role) return false;
  if (role === 'owner' || role === 'admin') return true;
  const clinical = normalizeClinicalRole(clinicalRole);
  if (!clinical) return false;
  if (action.endsWith('_write') && (role === 'viewer' || role === 'auditor')) return false;
  if (clinical === 'billing_clerk' && !['owner', 'admin', 'accountant', 'sales_clerk'].includes(role)) return false;
  if (clinical === 'medical_director') return true;
  const allowed: Record<HealthcareStationAction, readonly string[]> = {
    patients_read: ['reception','nurse','clinician','lab_tech','radiologist','pharmacist','billing_clerk'],
    patients_write: ['reception','nurse','clinician','billing_clerk'],
    triage_write: ['nurse','clinician'], procedure_read: ['clinician','nurse','billing_clerk'],
    procedure_write: ['clinician','nurse'], lab_read: ['clinician','lab_tech','billing_clerk'],
    lab_write: ['clinician','lab_tech'], lab_station_write: ['clinician','lab_tech'],
    radiology_read: ['clinician','radiologist','billing_clerk'], radiology_write: ['clinician','radiologist'],
    pharmacy_read: ['clinician','pharmacist','billing_clerk'], pharmacy_write: ['pharmacist'],
    prescription_write: ['clinician','medical_director'], inpatient_read: ['clinician','nurse','billing_clerk'],
    inpatient_write: ['clinician','nurse'], billing_read: ['billing_clerk'], billing_write: ['billing_clerk'],
    billing_station_write: ['billing_clerk'], commissions_read: ['billing_clerk'], commissions_write: ['billing_clerk'],
  };
  return allowed[action].includes(clinical);
}

export function useHealthcareStationPermission(action: HealthcareStationAction): boolean {
  const membership = useAppStore((state) => state.currentBusiness);
  const isPlatformAdmin = useAppStore((state) => state.currentUser?.profile?.is_platform_admin === true);
  return canAccessHealthcareStationForRole(action, membership?.role ?? null, membership?.clinical_role, isPlatformAdmin);
}

export function isHealthcarePathAllowedForRole(
  role: string | null,
  path: string,
  clinicalRole?: string | null,
): boolean {
  if (!role) return false;
  const normalized = normalizeClinicalRole(clinicalRole);
  if (role === 'owner' || role === 'admin' || normalized === 'medical_director') return true;
  const profile = getClinicalRoleConfig(normalized);
  if (profile) {
    return profile.allowedStations.includes(path);
  }
  return false;
}

export function isPathAllowedForRole(
  role: string | null,
  path: string,
  clinicalRole?: string | null,
): boolean {
  if (!role) return false;

  // The Support assistant is available to every authenticated role.
  if (path === '/support') return true;
  const isPayrollRoute = path === '/payroll' || path.startsWith('/payroll/');
  const isHealthcareRoute = path === '/healthcare' || path.startsWith('/healthcare/');
  const isCashDepositsPath = path === '/cash-deposits' || path.startsWith('/cash-deposits/');
  const isBudgetPath = path === '/reports/budgets' || path.startsWith('/reports/budgets/');
  const isBankReconciliationPath = path === '/bank-reconciliation/accounts'
    || path === '/bank-reconciliation/reconcile'
    || path === '/bank-reconciliation/statements'
    || path.startsWith('/bank-reconciliation/statements/')
    || path.startsWith('/bank-reconciliation/reconcile/');

  if (role === 'payroll_manager' && isBudgetPath) return false;

  // When a granular clinical_role is assigned to non-owner/non-admin staff,
  // isolate access to their assigned healthcare stations + workspace home + support.
  const clinicalProfile = getClinicalRoleConfig(clinicalRole);
  if (clinicalProfile && role !== 'owner' && role !== 'admin') {
    if (isHealthcareRoute) {
      return isHealthcarePathAllowedForRole(role, path, clinicalProfile.value);
    }
    if (path === '/dashboard') return true;
    if (clinicalProfile.value === 'billing_clerk') {
      return ['/invoices', '/contacts'].includes(path);
    }
    if (clinicalProfile.value === 'medical_director') {
      return (
        path === '/reports' ||
        path.startsWith('/reports/') ||
        ['/invoices', '/contacts', '/cash-forecast'].includes(path)
      );
    }
    // Doctors, nurses, reception, lab techs, radiologists, and pharmacists stay
    // focused inside the clinic workspace — no payroll, GL, tax, or settings.
    return false;
  }

  switch (role) {
    case 'owner':
    case 'admin':
      return true;

    case 'cashier':
      return ['/pos', '/pos/shifts', '/income', '/invoices'].includes(path);

    case 'sales_clerk':
    case 'data_entry':
      return ['/income', '/expenses', '/invoices', '/pos', '/pos/shifts'].includes(path);

    case 'manager':
      // `/manufacturing` is manager-and-above: production planning is a
      // supervisory surface, so stock clerks and cashiers do not get it even
      // though they keep the Supply Chain children they already had.
      // BOM routes (/manufacturing/bom, /manufacturing/production, etc.) share
      // the same authority as the workspace itself.
      if (path.startsWith('/manufacturing') || path.startsWith('/construction') || path.startsWith('/healthcare')) return true;
      return ['/pos', '/pos/shifts', '/pos/reports', '/dashboard', '/income', '/expenses', '/invoices', '/contacts', '/products', '/warehouse', '/transfers', '/reports', '/reports/trial-balance', '/reports/profit-loss', '/reports/balance-sheet', '/reports/cash-flow', '/cash-forecast', '/reports/changes-in-equity', '/reports/revenue-breakdown', '/reports/branch-performance', '/manufacturing'].includes(path);

    case 'stock_clerk':
      return path.startsWith('/construction') || ['/products', '/warehouse', '/transfers', '/healthcare/inventory'].includes(path);

    case 'purchasing_officer':
      return path.startsWith('/construction') || ['/expenses', '/contacts', '/products', '/warehouse', '/transfers', '/dashboard', '/healthcare/inventory'].includes(path);

    case 'warehouse_worker':
      return path.startsWith('/construction') || ['/dashboard', '/products', '/warehouse', '/transfers', '/healthcare/inventory'].includes(path);

    case 'sales_manager':
      return ['/dashboard', '/income', '/expenses', '/invoices', '/contacts', '/products', '/warehouse', '/transfers', '/reports', '/reports/trial-balance', '/reports/profit-loss', '/reports/balance-sheet', '/reports/cash-flow', '/cash-forecast', '/reports/changes-in-equity', '/reports/revenue-breakdown', '/reports/branch-performance', '/pos', '/pos/shifts', '/pos/reports'].includes(path);

    case 'customer_service_rep':
      return ['/dashboard', '/income', '/expenses', '/invoices', '/contacts', '/products', '/pos'].includes(path);

    case 'tax_compliance_officer':
      return ['/dashboard', '/tax', '/reports', '/reports/trial-balance', '/reports/profit-loss', '/reports/balance-sheet', '/reports/cash-flow', '/cash-forecast', '/reports/changes-in-equity', '/reports/revenue-breakdown', '/reports/branch-performance', '/journals', '/accounts', '/income', '/expenses', '/invoices', '/contacts'].includes(path);

    case 'treasury_manager':
      return isCashDepositsPath || isBankReconciliationPath || ['/dashboard', '/accounts', '/capital', '/assets', '/income', '/expenses', '/invoices', '/contacts', '/reports', '/reports/trial-balance', '/reports/profit-loss', '/reports/balance-sheet', '/reports/cash-flow', '/cash-forecast', '/reports/changes-in-equity', '/reports/revenue-breakdown', '/reports/branch-performance'].includes(path);

    case 'asset_manager':
      return ['/dashboard', '/assets', '/capital', '/accounts', '/reports', '/reports/trial-balance', '/reports/profit-loss', '/reports/balance-sheet', '/reports/cash-flow', '/cash-forecast', '/reports/changes-in-equity', '/reports/revenue-breakdown', '/reports/branch-performance'].includes(path);

    case 'board_member':
      if (isPayrollRoute || path === '/settings') return false;
      return true;

    case 'inventory_manager':
      return path.startsWith('/construction') || ['/products', '/warehouse', '/transfers'].includes(path);

    case 'supervisor':
      if (isPayrollRoute || path === '/cash-forecast' || path === '/reports' || path.startsWith('/reports/')) return false;
      return true;

    case 'auditor':
    case 'viewer':
      if (isPayrollRoute) return false;
      return true;

    case 'payroll_manager':
      if (isHealthcareRoute || isCashDepositsPath || isBankReconciliationPath || ['/products', '/warehouse', '/transfers', '/accounts', '/tax', '/assets', '/capital', '/journals', '/periods', '/audit', '/branches', '/locations', '/departments', '/reports', '/reports/trial-balance', '/reports/profit-loss', '/reports/balance-sheet', '/reports/cash-flow', '/cash-forecast', '/reports/changes-in-equity', '/reports/revenue-breakdown', '/reports/branch-performance'].includes(path)) {
        return false;
      }
      return true;

    case 'branch_manager':
      if (isPayrollRoute) return false;
      return true;

    default:
      return true;
  }
}

/**
 * Home path for a role, optionally narrowed by the business's organisation
 * capabilities.
 *
 * The till roles (`cashier`, `manager`) default to `/pos` — but POS is a
 * retail workflow: a construction or service-only business has
 * `pos: false`, so its cashier/manager was being sent home to a page the
 * capability gate immediately rejected. When the caller supplies the
 * organisation-capability predicate (the same one navigation uses,
 * `useOrganisationCapabilityVisibility`), a `/pos` home is downgraded for a
 * business without the `pos` capability. Callers that pass no predicate
 * keep the legacy role-only mapping, byte for byte.
 *
 * The downgrade lands on `/dashboard` only when the role may actually open
 * it. A `manager` can; a `cashier` cannot (`isPathAllowedForRole` confines
 * cashiers to the till, sales documents and support), so sending a cashier
 * "home" to `/dashboard` would make `RoleRoute` bounce them straight back
 * to their home path — `/dashboard` — forever. Cashiers therefore fall
 * back to `/income`, the first surface their role is allowed to use. Role
 * definitions are untouched: cashier and manager stay valid roles for a
 * construction business; only where they land changes.
 *
 * Because the predicate runs through `resolveCapability`, and POS is in
 * ALWAYS_PROFILE_GATED, the downgrade activates on exactly the same terms
 * as the POS nav item and the `/pos` route gate on both kill-switch
 * states: a business whose profile gives it POS keeps `/pos` as a working
 * home page, and one without it never lands there.
 */
export function getHomePathForRole(
  role: string | null,
  isOrgCapabilityEnabled?: (capability: OrganisationCapability) => boolean,
  clinicalRole?: string | null,
): string {
  const clinicalProfile = getClinicalRoleConfig(clinicalRole);
  if (clinicalProfile && role && role !== 'owner' && role !== 'admin') {
    return clinicalProfile.homePath;
  }

  const roleHome = roleHomePath(role);

  if (
    roleHome === '/pos'
    && isOrgCapabilityEnabled
    && !isOrgCapabilityEnabled('pos')
  ) {
    return isPathAllowedForRole(role, '/dashboard') ? '/dashboard' : '/income';
  }

  return roleHome;
}

/** The legacy role-only home mapping, unchanged. */
function roleHomePath(role: string | null): string {
  if (role === 'cashier') return '/pos';
  if (role === 'manager') return '/pos';
  if (role === 'stock_clerk') return '/products';
  if (role === 'sales_clerk' || role === 'data_entry') return '/income';
  if (role === 'inventory_manager' || role === 'warehouse_worker') return '/products';
  if (role === 'purchasing_officer') return '/expenses';
  if (role === 'sales_manager' || role === 'customer_service_rep') return '/invoices';
  if (role === 'tax_compliance_officer') return '/tax';
  if (role === 'treasury_manager') return '/bank-reconciliation/accounts';
  if (role === 'asset_manager') return '/assets';
  if (role === 'board_member') return '/reports/trial-balance';
  return '/dashboard';
}
