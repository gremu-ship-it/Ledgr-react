// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const audit = vi.hoisted(() => ({
  findByBusiness: vi.fn(),
  exportAll: vi.fn(),
  verifyChain: vi.fn(),
  getDistinctResourceTypes: vi.fn(),
  getDistinctEventTypes: vi.fn(),
  getDistinctUsers: vi.fn(),
}));

vi.mock('@/dal/repositories/AuditLogRepository', () => ({
  // The page distinguishes a verification failure (which explains itself) from
  // any other error, so the real error class has to exist in the mock too.
  AuditExportIncompleteError: class AuditExportIncompleteError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'AuditExportIncompleteError';
    }
  },
  AuditLogRepository: class {
    findByBusiness = audit.findByBusiness;
    exportAll = audit.exportAll;
    verifyChain = audit.verifyChain;
    getDistinctResourceTypes = audit.getDistinctResourceTypes;
    getDistinctEventTypes = audit.getDistinctEventTypes;
    getDistinctUsers = audit.getDistinctUsers;
  },
}));
vi.mock('@/lib/notifications', () => ({
  pushAuditChainWarning: vi.fn(),
  pushAuditLegacyNotice: vi.fn(),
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
    // The export is its own server round-trip over the FULL filtered set, so it
    // is mocked separately from the on-screen page.
    audit.exportAll.mockResolvedValue({
      rows: [{
        id: 1, occurred_at: '2026-12-04T10:00:00.000Z',
        occurred_at_utc: '2026-12-04T10:00:00.000000Z',
        event_type: 'UPDATE', resource_type: 'invoices',
        resource_id: '20000000-0000-4000-8000-000000000001', resource_ref: 'INV-001',
        user_id: '30000000-0000-4000-8000-000000000001',
        user_email: 'auditor@example.test', notes: null,
        entry_hash: 'abc123456789', prev_hash: null,
      }],
      matches: 1, firstId: 1, lastId: 1, contentSha256: 'checksumabc',
    });
    audit.getDistinctResourceTypes.mockResolvedValue(['invoices']);
    audit.getDistinctEventTypes.mockResolvedValue(['UPDATE']);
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
    expect(pdf).toContain('UNAVAILABLE');
    expect(pdf).not.toContain('Chain verified: YES');

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(blobCalls).toHaveLength(2));
    const csv = String(blobCalls[1][0]);
    // The export states what it covers and carries the checksum, so a reader can
    // tell a complete file from a page of one.
    expect(csv).toContain('checksum_sha256');
    expect(csv).toContain('# entries');
  });

  // The defect this replaced: the export used the rows already on screen (one
  // page of 50) and titled the file with that number. The export must ask the
  // server for everything and use ITS count, not the page's.
  it('exports every matching entry, not the page on screen', async () => {
    renderPage();
    await screen.findByText('INV-001');
    // 50 rows on screen, 4,321 matching server-side.
    audit.exportAll.mockResolvedValue({
      rows: Array.from({ length: 4321 }, (_, i) => ({
        id: i + 1, occurred_at: `2026-12-13T00:00:0${i % 10}Z`,
        occurred_at_utc: `2026-12-13T00:00:0${i % 10}.000000Z`,
        event_type: 'pos_sale', resource_type: 'invoices', resource_id: null,
        resource_ref: `R${i}`, user_id: null, user_email: null,
        notes: null, entry_hash: 'h', prev_hash: null,
      })),
      matches: 4321, firstId: 1, lastId: 4321, contentSha256: 'deadbeef',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(blobCalls).toHaveLength(1));
    const csv = String(blobCalls[0][0]);
    expect(audit.exportAll).toHaveBeenCalledTimes(1);
    expect(csv).toContain('"# entries","4321"');
    expect(csv).toContain('deadbeef');
    // 4,321 data rows plus the provenance block and the header.
    const dataLines = csv.split('\n').filter((l) => /^"\d+",/.test(l));
    expect(dataLines).toHaveLength(4321);
    expect(dataLines.length).toBeGreaterThan(50);
  });

  // The export refuses rather than ships an incomplete file. Both handlers must
  // surface the reason and write NOTHING: a file that looks complete and is not
  // is the defect this whole change exists to prevent.
  it('writes no CSV when the export fails its completeness check', async () => {
    renderPage();
    await screen.findByText('INV-001');
    const { AuditExportIncompleteError } = await import('@/dal/repositories/AuditLogRepository');
    audit.exportAll.mockRejectedValue(new AuditExportIncompleteError(
      'The export holds 1000 of 20240 entries the server declared. '
      + 'Nothing was downloaded — the file would have been incomplete.',
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await screen.findByText(/holds 1000 of 20240 entries/);
    expect(blobCalls).toHaveLength(0);
  });

  it('writes no PDF when the export fails its checksum check', async () => {
    renderPage();
    await screen.findByText('INV-001');
    const { AuditExportIncompleteError } = await import('@/dal/repositories/AuditLogRepository');
    audit.exportAll.mockRejectedValue(new AuditExportIncompleteError(
      'The exported entries do not match the checksum the server declared. '
      + 'Nothing was downloaded — the file would have been incomplete.',
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Export Signed PDF' }));
    await screen.findByText(/do not match the checksum/);
    expect(blobCalls).toHaveLength(0);
  });

  it('surfaces canonical, legacy, invalid, and unclassifiable counts distinctly without blanket verified claims', async () => {
    const notifications = await import('@/lib/notifications');
    audit.findByBusiness.mockResolvedValue({
      data: [
        {
          id: 1, business_id: BUSINESS_ID, occurred_at: '2026-12-01T10:00:00.000Z',
          resource_type: 'invoices', resource_id: '20000000-0000-4000-8000-000000000001',
          resource_ref: 'INV-001', event_type: 'INSERT', user_id: null,
          user_email: 'a@example.test', changed_fields: null, old_values: null,
          new_values: null, notes: null, entry_hash: 'leg11111111', prev_hash: null,
        },
        {
          id: 2, business_id: BUSINESS_ID, occurred_at: '2026-12-02T10:00:00.000Z',
          resource_type: 'invoices', resource_id: '20000000-0000-4000-8000-000000000002',
          resource_ref: 'INV-002', event_type: 'UPDATE', user_id: null,
          user_email: 'a@example.test', changed_fields: null, old_values: null,
          new_values: null, notes: null, entry_hash: 'bad22222222', prev_hash: 'x',
        },
        {
          id: 3, business_id: BUSINESS_ID, occurred_at: '2026-12-03T10:00:00.000Z',
          resource_type: 'invoices', resource_id: '20000000-0000-4000-8000-000000000003',
          resource_ref: 'INV-003', event_type: 'invoice.voided', user_id: null,
          user_email: 'a@example.test', changed_fields: null, old_values: null,
          new_values: null, notes: null, entry_hash: 'unc33333333', prev_hash: 'bad22222222',
        },
        {
          id: 4, business_id: BUSINESS_ID, occurred_at: '2026-12-04T10:00:00.000Z',
          resource_type: 'invoices', resource_id: '20000000-0000-4000-8000-000000000004',
          resource_ref: 'INV-004', event_type: 'INSERT', user_id: null,
          user_email: 'a@example.test', changed_fields: null, old_values: null,
          new_values: null, notes: null, entry_hash: 'can44444444', prev_hash: 'unc33333333',
        },
      ],
      count: 4,
    });
    audit.exportAll.mockResolvedValue({
      rows: [
        {
          id: 1, occurred_at: '2026-12-01T10:00:00.000Z', occurred_at_utc: '2026-12-01T10:00:00.000000Z',
          event_type: 'INSERT', resource_type: 'invoices', resource_id: null, resource_ref: 'INV-001',
          user_id: null, user_email: null, notes: null, entry_hash: 'leg11111111', prev_hash: null,
        },
        {
          id: 2, occurred_at: '2026-12-02T10:00:00.000Z', occurred_at_utc: '2026-12-02T10:00:00.000000Z',
          event_type: 'UPDATE', resource_type: 'invoices', resource_id: null, resource_ref: 'INV-002',
          user_id: null, user_email: null, notes: null, entry_hash: 'bad22222222', prev_hash: 'x',
        },
        {
          id: 3, occurred_at: '2026-12-03T10:00:00.000Z', occurred_at_utc: '2026-12-03T10:00:00.000000Z',
          event_type: 'invoice.voided', resource_type: 'invoices', resource_id: null, resource_ref: 'INV-003',
          user_id: null, user_email: null, notes: null, entry_hash: 'unc33333333', prev_hash: 'bad22222222',
        },
        {
          id: 4, occurred_at: '2026-12-04T10:00:00.000Z', occurred_at_utc: '2026-12-04T10:00:00.000000Z',
          event_type: 'INSERT', resource_type: 'invoices', resource_id: null, resource_ref: 'INV-004',
          user_id: null, user_email: null, notes: null, entry_hash: 'can44444444', prev_hash: 'unc33333333',
        },
      ],
      matches: 4, firstId: 1, lastId: 4, contentSha256: 'checksum1234',
    });
    audit.verifyChain.mockResolvedValue([
      { id: 1, occurred_at: '2026-12-01T10:00:00Z', resource_type: 'invoices', resource_id: null, event_type: 'INSERT', entry_hash: 'leg11111111', prev_hash: null, chain_valid: true, verification_status: 'legacy_verified' },
      { id: 2, occurred_at: '2026-12-02T10:00:00Z', resource_type: 'invoices', resource_id: null, event_type: 'UPDATE', entry_hash: 'bad22222222', prev_hash: 'x', chain_valid: false, verification_status: 'invalid' },
      { id: 3, occurred_at: '2026-12-03T10:00:00Z', resource_type: 'invoices', resource_id: null, event_type: 'invoice.voided', entry_hash: 'unc33333333', prev_hash: 'bad22222222', chain_valid: false, verification_status: 'unclassifiable' },
      { id: 4, occurred_at: '2026-12-04T10:00:00Z', resource_type: 'invoices', resource_id: null, event_type: 'INSERT', entry_hash: 'can44444444', prev_hash: 'unc33333333', chain_valid: true, verification_status: 'canonical_verified' },
    ]);

    renderPage();
    await screen.findByText('INV-001');

    fireEvent.click(screen.getByRole('button', { name: 'Verify Chain' }));
    await screen.findByText(/2 integrity violations detected/);
    expect(screen.getByText(/1 canonical verified · 1 legacy verified · 1 invalid · 1 unclassifiable/)).toBeTruthy();
    expect(screen.getByText(/LEGACY · leg11111/)).toBeTruthy();
    expect(screen.getByText('INVALID')).toBeTruthy();
    expect(screen.getByText('UNCLASSIFIABLE')).toBeTruthy();
    expect(notifications.pushAuditChainWarning).toHaveBeenCalledWith(2, BUSINESS_ID);
    expect(notifications.pushAuditVerified).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Export Signed PDF' }));
    await waitFor(() => expect(blobCalls).toHaveLength(1));
    const pdf = String(blobCalls[0][0]);
    expect(pdf).toContain('Canonical verified: 1 · Legacy verified: 1 · Invalid: 1 · Unclassifiable: 1');
    expect(pdf).toContain('CANONICAL VERIFIED');
    expect(pdf).toContain('LEGACY VERIFIED');
    expect(pdf).toContain('UNCLASSIFIABLE');
    expect(pdf).not.toContain('Digital Signature');
    expect(pdf).not.toContain('Chain verified: YES');

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(blobCalls).toHaveLength(2));
    const csv = String(blobCalls[1][0]);
    expect(csv).toContain('"# verification_state","verified"');
    expect(csv).toContain('"# canonical_verified","1"');
    expect(csv).toContain('"# legacy_verified","1"');
    expect(csv).toContain('"# invalid","1"');
    expect(csv).toContain('"# unclassifiable","1"');
  });

  it('does not show blanket verified banner when legacy pre-cutover entries are present with 0 violations', async () => {
    const notifications = await import('@/lib/notifications');
    audit.verifyChain.mockResolvedValue([
      { id: 1, occurred_at: '2026-12-01T10:00:00Z', resource_type: 'invoices', resource_id: null, event_type: 'UPDATE', entry_hash: 'abc123456789', prev_hash: null, chain_valid: true, verification_status: 'legacy_verified' },
    ]);

    renderPage();
    await screen.findByText('INV-001');

    fireEvent.click(screen.getByRole('button', { name: 'Verify Chain' }));
    await screen.findByText(/Chain includes legacy pre-cutover entries/);
    expect(notifications.pushAuditLegacyNotice).toHaveBeenCalledWith(0, 1, BUSINESS_ID);
    expect(notifications.pushAuditVerified).not.toHaveBeenCalled();
  });
});

describe('AuditLogPage Action filter', () => {
  // The five POS / period event types the audit trail writes but the filter used
  // to have no way to select. Production's audit_log has (had) zero rows for any
  // of them, so an omission here is invisible against real data — which is why
  // this is asserted against the option list, not against what a query returns.
  const PRESENT = [
    'INSERT', 'UPDATE', 'DELETE', 'journal_entry_reversed',
    'pos_refund', 'pos_void', 'period_locked', 'period_unlocked',
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      currentBusiness: {
        role: 'owner',
        business: { id: BUSINESS_ID, name: 'Audit Test Business', base_currency: 'MWK' },
      },
    } as never);
    audit.findByBusiness.mockResolvedValue({ data: [], count: 0 });
    audit.getDistinctResourceTypes.mockResolvedValue([]);
    audit.getDistinctUsers.mockResolvedValue([]);
    audit.verifyChain.mockResolvedValue([]);
  });

  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  const openFilters = async () => {
    renderPage();
    await screen.findByText('Audit Test Business', { exact: false }).catch(() => undefined);
    fireEvent.click(await screen.findByRole('button', { name: /Filters/i }));
    return screen.getByLabelText('Action') as HTMLSelectElement;
  };

  it('lists every event type present in the data, with a readable label', async () => {
    audit.getDistinctEventTypes.mockResolvedValue(PRESENT);
    const select = await openFilters();

    await waitFor(() => expect(select.options).toHaveLength(PRESENT.length + 1));
    const values = [...select.options].map((o) => o.value);
    expect(values[0]).toBe('');
    for (const type of PRESENT) expect(values).toContain(type);

    // Readable labels: a label, not the identifier, and the identifier still
    // travels as the value so the filter matches what the row carries.
    const label = (value: string) =>
      [...select.options].find((o) => o.value === value)?.textContent ?? '';
    expect(label('pos_refund')).toBe('POS refund');
    expect(label('pos_void')).toBe('POS void');
    expect(label('period_locked')).toBe('Period locked');
    expect(label('period_unlocked')).toBe('Period unlocked');
    expect(label('journal_entry_reversed')).toBe('Journal entry reversed');
  });

  it('filters by the value of the type selected, not by its label', async () => {
    audit.getDistinctEventTypes.mockResolvedValue(PRESENT);
    const select = await openFilters();
    await waitFor(() => expect(select.options).toHaveLength(PRESENT.length + 1));

    audit.findByBusiness.mockClear();
    fireEvent.change(select, { target: { value: 'period_locked' } });

    await waitFor(() => expect(audit.findByBusiness).toHaveBeenCalled());
    expect(audit.findByBusiness).toHaveBeenLastCalledWith(
      expect.objectContaining({ eventType: 'period_locked', businessId: BUSINESS_ID }),
    );
  });

  it('does not hide a type the label map has never seen', async () => {
    // A writer added after this file was last edited must still be filterable:
    // the option list comes from the data, and the label falls back to a
    // humanised form of the value.
    audit.getDistinctEventTypes.mockResolvedValue(['pos_sale', 'some_future_event']);
    const select = await openFilters();

    await waitFor(() => expect([...select.options].map((o) => o.value)).toContain('some_future_event'));
    const future = [...select.options].find((o) => o.value === 'some_future_event');
    expect(future?.textContent).toBe('Some Future Event');
  });

  it('shows a type present in the data even when no row is on this page', async () => {
    // The list is a property of the data, not of the page: an event type whose
    // rows all fall on another page must still be selectable.
    audit.getDistinctEventTypes.mockResolvedValue(['pos_void']);
    audit.findByBusiness.mockResolvedValue({ data: [], count: 0 });
    const select = await openFilters();
    await waitFor(() => expect([...select.options].map((o) => o.value)).toEqual(['', 'pos_void']));
  });
});
