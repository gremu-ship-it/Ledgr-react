// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const repository = vi.hoisted(() => ({
  journal: {
    findByIdWithLines: vi.fn(),
    isDocumentControlled: vi.fn(),
    reverse: vi.fn(),
    assignCostCentre: vi.fn(),
  },
  account: { findByBusiness: vi.fn() },
  period: { findById: vi.fn() },
  branch: { findActive: vi.fn() },
  department: { findActive: vi.fn() },
}));

vi.mock('@/lib/repositories', () => ({ repos: repository }));
vi.mock('@/services/journalService', () => ({ nextEntryNumber: vi.fn() }));
vi.mock('@/components/approvals/ApprovalBanner', () => ({
  ApprovalBanner: () => null,
}));

import { JournalEntryDetailModal } from '@/components/dashboard/JournalEntryDetailModal';
import { useAppStore } from '@/store/useAppStore';

const BUSINESS_ID = '10000000-0000-4000-8000-000000000001';
const ENTRY_ID = '20000000-0000-4000-8000-000000000001';

function renderModal() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <JournalEntryDetailModal entryId={ENTRY_ID} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe('JournalEntryDetailModal document-control eligibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      currentUser: { id: '30000000-0000-4000-8000-000000000001' },
      currentBusiness: {
        role: 'owner',
        business: { id: BUSINESS_ID, name: 'Journal Test Business', base_currency: 'MWK' },
      },
    } as never);

    repository.journal.findByIdWithLines.mockResolvedValue({
      entry: {
        id: ENTRY_ID,
        business_id: BUSINESS_ID,
        status: 'posted',
        description: 'Standalone journal correction',
        entry_number: 'JNL-001',
        entry_date: '2026-12-05',
        source_type: 'manual',
        source_id: null,
        branch_id: '40000000-0000-4000-8000-000000000001',
        department_id: null,
        period_id: null,
        reversal_of: null,
        reversed_by: null,
      },
      lines: [],
    });
    repository.account.findByBusiness.mockResolvedValue([]);
    repository.branch.findActive.mockResolvedValue([]);
    repository.department.findActive.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ currentUser: null, currentBusiness: null } as never);
  });

  it('hides Reverse Entry when the one server predicate reports document control', async () => {
    repository.journal.isDocumentControlled.mockResolvedValue(true);
    renderModal();

    await screen.findByText('Standalone journal correction');
    await waitFor(() => expect(repository.journal.isDocumentControlled).toHaveBeenCalledWith(ENTRY_ID));
    expect(screen.queryByRole('button', { name: 'Reverse Entry' })).toBeNull();
  });

  it('shows Reverse Entry only when the one server predicate reports no document control', async () => {
    repository.journal.isDocumentControlled.mockResolvedValue(false);
    renderModal();

    expect(await screen.findByRole('button', { name: 'Reverse Entry' })).toBeTruthy();
    expect(repository.journal.isDocumentControlled).toHaveBeenCalledWith(ENTRY_ID);
  });
});
