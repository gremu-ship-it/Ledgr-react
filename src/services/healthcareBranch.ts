import { supabase } from '@/lib/supabase';

/** Resolve a trusted branch for a new healthcare record.
 * Branch-bound memberships use their assigned branch. The explicitly global
 * healthcare principals may infer a branch only for a true single-site clinic;
 * unbound ordinary clinical memberships remain unassigned and are denied by
 * can_access_healthcare_branch. */
export async function getAssignedHealthcareBranchId(businessId: string): Promise<string | null> {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!authData.user) throw new Error('Authentication is required.');
  const { data: member, error: memberError } = await supabase
    .from('business_users')
    .select('branch_id, role, clinical_role')
    .eq('business_id', businessId)
    .eq('user_id', authData.user.id)
    .eq('is_active', true)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!member) throw new Error('Active business membership is required.');
  if (member.branch_id) return member.branch_id as string;

  const globallyPrivileged =
    ['owner', 'admin'].includes(String(member.role)) || member.clinical_role === 'medical_director';
  if (!globallyPrivileged) return null;

  const { data: branches, error: branchesError } = await supabase
    .from('branches')
    .select('id')
    .eq('business_id', businessId)
    .eq('is_active', true)
    .is('deleted_at', null)
    .limit(2);
  if (branchesError) throw branchesError;
  if (branches?.length === 1) return branches[0].id as string;
  if (!branches?.length) {
    throw new Error('This healthcare business has no active branch. Configure a branch before creating records.');
  }
  throw new Error('Select a healthcare branch before creating records in this multi-site business.');
}

export interface HealthcareBranchOption {
  id: string;
  name: string;
}

export interface HealthcareBranchSelection {
  branches: HealthcareBranchOption[];
  branchId: string | null;
  requiresSelection: boolean;
  locked: boolean;
}

/** Branch choices for creation UIs; only globally scoped principals get multi-site choice. */
export async function getHealthcareBranchSelection(businessId: string): Promise<HealthcareBranchSelection> {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!authData.user) throw new Error('Authentication is required.');
  const { data: member, error: memberError } = await supabase.from('business_users')
    .select('branch_id, role, clinical_role').eq('business_id', businessId)
    .eq('user_id', authData.user.id).eq('is_active', true).maybeSingle();
  if (memberError) throw memberError;
  if (!member) throw new Error('Active business membership is required.');
  const { data: rows, error: branchError } = await supabase.from('branches')
    .select('id, name').eq('business_id', businessId).eq('is_active', true)
    .is('deleted_at', null).order('name');
  if (branchError) throw branchError;
  const branches = (rows ?? []).map((row) => ({ id: String(row.id), name: String(row.name ?? '') }));
  if (!branches.length) throw new Error('This healthcare business has no active branch. Configure one before creating records.');
  if (member.branch_id) {
    return { branches: branches.filter((branch) => branch.id === member.branch_id), branchId: String(member.branch_id), requiresSelection: false, locked: true };
  }
  const globallyPrivileged = ['owner', 'admin'].includes(String(member.role)) || member.clinical_role === 'medical_director';
  if (globallyPrivileged) {
    return { branches, branchId: branches.length === 1 ? branches[0].id : null, requiresSelection: branches.length > 1, locked: false };
  }
  return { branches: [], branchId: null, requiresSelection: false, locked: true };
}
