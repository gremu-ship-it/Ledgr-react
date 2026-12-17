/**
 * Client-side mirror of `public.can_access_branch(p_business_id, p_branch_id)`
 * (DEC-03, `20261007000000_p5d_branch_scope_remediation.sql`).
 *
 * PostgreSQL RLS remains the sole enforcement boundary. This helper exists so
 * forms can lock a branch-scoped user's branch or explain a missing assignment
 * before submitting a `NULL` `branch_id` that RLS rejects with 42501.
 */

export const ORG_WIDE_BRANCH_ROLES = new Set<string>([
  'owner',
  'admin',
  'manager',
  'accountant',
  'auditor',
]);

export const ASSIGNED_BRANCH_ROLES = new Set<string>([
  'cashier',
  'stock_clerk',
  'branch_manager',
  'sales_clerk',
  'sales_manager',
  'purchasing_officer',
  'warehouse_worker',
  'customer_service_rep',
]);

export interface BranchScope {
  /** User is restricted to a single branch; `NULL` branch_id is disallowed by RLS. */
  isBranchBound: boolean;
  /** Assigned branch from `business_users.branch_id` when bound, otherwise `null`. */
  lockedBranchId: string | null;
  /** True when the role requires an assigned branch that is missing on the membership. */
  missingRequiredAssignment: boolean;
}

export function resolveBranchScope(
  role: string | null | undefined,
  membershipBranchId: string | null | undefined,
): BranchScope {
  const normalizedRole = role?.trim() ?? '';
  const assignedBranchId = membershipBranchId?.trim() || null;

  if (ORG_WIDE_BRANCH_ROLES.has(normalizedRole)) {
    return {
      isBranchBound: false,
      lockedBranchId: null,
      missingRequiredAssignment: false,
    };
  }

  if (ASSIGNED_BRANCH_ROLES.has(normalizedRole)) {
    return {
      isBranchBound: true,
      lockedBranchId: assignedBranchId,
      missingRequiredAssignment: assignedBranchId === null,
    };
  }

  // Legacy/unlisted roles (e.g. asset_manager, supervisor, data_entry):
  // can_access_branch allows `bu.branch_id IS NULL OR bu.branch_id = p_branch_id`.
  if (assignedBranchId !== null) {
    return {
      isBranchBound: true,
      lockedBranchId: assignedBranchId,
      missingRequiredAssignment: false,
    };
  }

  return {
    isBranchBound: false,
    lockedBranchId: null,
    missingRequiredAssignment: false,
  };
}
