// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const audit = vi.hoisted(() => ({
  findByBusiness: vi.fn(),
  verifyChain: vi.fn(),
  getDistinctResourceTypes: vi.fn(),
  getDistinctUsers: vi.fn(),
}));

vi.mock('@/dal/repositories/AuditLogRepository', () => ({
  AuditLogRepository: class {
    findByBusiness = audit.findByBusiness;
    verifyChain = audit.verifyChain;
    getDistinctResourceTypes = audit.getDistinctResourceTypes;
    getDistinctUsers = audit.getDistinctUsers;
  },
}));
vi.mock('@/lib/notifications', () => ({
  pushAuditChainWarning: vi.fn(),
  pushAuditVerified: vi.fn(),
}));

import { AuditLogPage } from '@/pages/AuditLogPage';
import { useAppStore } from '@/store/useAppStore';

const BUSINESS_ID = '10000000-0000-4000-8000-000000000001';

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AuditLogPage />
    </QueryClientProvider>,
  );
}

describe('AuditLogPage verification failures', () => {
  const blobCalls: unknown[][] = [];
  const originalBlob = globalThis.Blob;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      currentBusiness: {
        role: 'owner',
        business: { id: BUSINESS_ID, name: 'Audit Test Business', base_currency: 'MWK' },
      },
    } as never);

    audit.findByBusiness.mockResolvedValue({
      data: [{
        id: 1,
        business_id: BUSINESS_ID,
        occurred_at: '2026-12-04T10:00:00.000Z',
        resource_type: 'invoices',
        resource_id: '20000000-0000-4000-8000-000000000001',
        resource_ref: 'INV-001',
        event_type: 'UPDATE',
        user_id: '30000000-0000-4000-8000-000000000001',
        user_email: 'auditor@example.test',
        changed_fields: ['status'],
        old_values: { status: 'draft' },
        new_values: { status: 'sent' },
        notes: null,
        entry_hash: 'abc123456789',
        prev_hash: null,
      }],
      count: 1,
    });
    audit.getDistinctResourceTypes.mockResolvedValue(['invoices']);
    audit.getDistinctUsers.mockResolvedValue([]);
    audit.verifyChain.mockRejectedValue(new Error('verifier unavailable'));

    blobCalls.length = 0;
    class CapturedBlob {
      constructor(parts: unknown[]) {
        blobCalls.push(parts);
      }
    }
    globalThis.Blob = CapturedBlob as unknown as typeof Blob;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:audit-log'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    globalThis.Blob = originalBlob;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: originalCreateObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: originalRevokeObjectURL,
    });
    vi.restoreAllMocks();
  });

  it('reports unavailable verification and exports that state without a false success claim', async () => {
    renderPage();
    await screen.findByText('INV-001');

    fireEvent.click(screen.getByRole('button', { name: 'Verify Chain' }));
    await screen.findByText('Verification unavailable');

    fireEvent.click(screen.getByRole('button', { name: 'Export Signed PDF' }));
    await waitFor(() => expect(blobCalls).toHaveLength(1));
    const pdf = String(blobCalls[0][0]);
    expect(pdf).toContain('Chain verification: UNAVAILABLE');
    expect(pdf).not.toContain('Chain verified: YES');

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(blobCalls).toHaveLength(2));
    const csv = String(blobCalls[1][0]);
    expect(csv).toContain('"unavailable"');
  });
});
