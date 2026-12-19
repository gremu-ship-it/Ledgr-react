import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  member: { branch_id: null as string | null, role: 'owner', clinical_role: null as string | null },
  branches: [{ id: 'b1', name: 'Central' }, { id: 'b2', name: 'North' }],
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    from: (table: string) => {
      const builder: Record<string, unknown> = {};
      Object.assign(builder, {
        select: () => builder, eq: () => builder, is: () => builder, order: () => builder,
        limit: () => builder,
        maybeSingle: async () => ({ data: state.member, error: null }),
        then: (resolve: (result: { data: unknown; error: null }) => unknown) => Promise.resolve(resolve({
          data: table === 'branches' ? state.branches : null, error: null,
        })),
      });
      return builder;
    },
  },
}));
import { getHealthcareBranchSelection } from '../healthcareBranch';

describe('getHealthcareBranchSelection', () => {
  beforeEach(() => {
    state.member = { branch_id: null, role: 'owner', clinical_role: null };
    state.branches = [{ id: 'b1', name: 'Central' }, { id: 'b2', name: 'North' }];
  });
  it('requires a choice for global principals with multiple active branches', async () => {
    await expect(getHealthcareBranchSelection('biz')).resolves.toMatchObject({ requiresSelection: true, branchId: null, locked: false });
  });
  it('silently selects a single active branch and locks branch-bound staff', async () => {
    state.branches = [{ id: 'b1', name: 'Central' }];
    await expect(getHealthcareBranchSelection('biz')).resolves.toMatchObject({ requiresSelection: false, branchId: 'b1' });
    state.member = { branch_id: 'b2', role: 'lab_tech', clinical_role: 'lab_tech' };
    await expect(getHealthcareBranchSelection('biz')).resolves.toMatchObject({ requiresSelection: false, branchId: 'b2', locked: true });
  });
});
