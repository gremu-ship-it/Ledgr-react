import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getHealthcareBranchSelection } from '@/services/healthcareBranch';

export function useHealthcareBranchSelection(businessId: string | null) {
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['healthcare', 'branch-selection', businessId],
    queryFn: () => getHealthcareBranchSelection(businessId as string),
    enabled: Boolean(businessId),
    staleTime: 60_000,
  });
  const selectedIsAvailable = query.data?.branches.some((branch) => branch.id === selectedBranchId) ?? false;
  const branchId = query.data?.requiresSelection
    ? (selectedIsAvailable ? selectedBranchId : null)
    : (query.data?.branchId ?? null);
  return {
    branches: query.data?.branches ?? [],
    branchId,
    requiresSelection: query.data?.requiresSelection ?? false,
    locked: query.data?.locked ?? true,
    isLoading: query.isLoading,
    error: query.error,
    setBranchId: setSelectedBranchId,
  };
}
