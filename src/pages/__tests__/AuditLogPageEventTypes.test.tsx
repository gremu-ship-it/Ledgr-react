// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * The Action filter's options must come from list_audit_event_types(), never
 * from fetching audit_log.event_type rows.
 *
 * WHY THIS IS A SEPARATE FILE
 *
 *   AuditLogPage.test.tsx mocks AuditLogRepository, so it cannot tell an RPC
 *   from a row fetch — the mock hands back an array either way. That is exactly
 *   the blindness that let a client-side row fetch reach review with every page
 *   test green. Here the repository runs FOR REAL; only the supabase client is
 *   a double, and it records what it was asked for.
 *
 * WHY IT FAILS ON A ROW FETCH RATHER THAN MERELY PASSING ON THE FUNCTION
 *
 *   The two possible sources are given different answers, so the rendered
 *   options reveal which one the page used. The rows carry nine event types,
 *   including ROW_ONLY, which exists in no other answer. The function returns
 *   six, none of them ROW_ONLY. A row-derived list shows ROW_ONLY; a correct
 *   one cannot.
 *
 *   This matters because PostgREST has no DISTINCT and max_rows (1000) caps a
 *   fetch silently: on production's busiest business a row fetch offers 6 of 9
 *   types and leaves 7,740 of 19,924 rows unfilterable.
 */

const BUSINESS_ID = '10000000-0000-4000-8000-000000000001';
const ROW_ONLY = 'row_only_type';
const FROM_QUERY = ['INSERT', 'period_locked', 'pos_refund', 'pos_sale', 'pos_void', 'UPDATE'];

const rec = vi.hoisted(() => {
  const types = [
    'INSERT', 'UPDATE', 'pos_sale', 'pos_refund', 'pos_void',
    'period_locked', 'period_unlocked', 'journal_entry_reversed', 'row_only_type',
  ];
  return {
    rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    rowReads: [] as string[],
    // What a row-fetching implementation would actually receive. Returned from
    // the mocked client too, so that implementation builds a real option list
    // rather than collapsing to nothing -- otherwise the test would fail on an
    // empty dropdown and never reach the assertion that names the defect.
    rowRecords: types.map((event_type, i) => ({
      id: i + 1,
      business_id: '10000000-0000-4000-8000-000000000001',
      occurred_at: '2026-12-04T10:00:00.000Z',
      resource_type: 'invoices',
      resource_id: '20000000-0000-4000-8000-000000000001',
      resource_ref: `INV-00${i + 1}`,
      event_type,
      user_id: '30000000-0000-4000-8000-000000000001',
      user_email: 'auditor@example.test',
      changed_fields: null,
      old_values: null,
      new_values: null,
      notes: null,
      entry_hash: 'abc123456789',
      prev_hash: null,
      ip_address: '127.0.0.1',
      session_id: null,
      user_agent: null,
    })),
  };
});

vi.mock('@/lib/supabase', () => {
  // A PostgREST-shaped chain: filters are pass-through, and a select that is
  // awaited resolves to the fake rows (which is what the row fetch would get).
  const chain = (table: string) => {
    const c: Record<string, unknown> = {};
    const pass = () => c;
    for (const m of ['select', 'eq', 'neq', 'ilike', 'gte', 'lte', 'in', 'or', 'order', 'range', 'limit']) {
      c[m] = pass;
    }
    c.single = () => Promise.resolve({ data: null, error: null });
    c.maybeSingle = () => Promise.resolve({ data: null, error: null });
    c.then = (resolve: (v: unknown) => unknown) => {
      rec.rowReads.push(table);
      return resolve({ data: rec.rowRecords, error: null, count: rec.rowRecords.length });
    };
    return c;
  };
  return {
    supabase: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        rec.rpcCalls.push({ fn, args });
        if (fn === 'list_audit_event_types') {
          return Promise.resolve({ data: FROM_QUERY, error: null });
        }
        return Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } });
      },
      from: (table: string) => chain(table),
    },
  };
});

// The rows the page lists. These are what a row-derived filter would read, so
// they carry the types the function does not return.
vi.mock('@/dal/repositories/AuditLogRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/dal/repositories/AuditLogRepository')>();
  class PageAuditRepository extends actual.AuditLogRepository {
    // The real getDistinctEventTypes is deliberately NOT overridden: that is
    // the code under test. Only the row listing is stubbed.
    async findByBusiness() {
      return { data: rec.rowRecords, count: rec.rowRecords.length };
    }
    async verifyChain() { return []; }
    async getDistinctResourceTypes() { return ['invoices']; }
    async getDistinctUsers() { return []; }
  }
  return { AuditLogRepository: PageAuditRepository };
});

vi.mock('@/lib/notifications', () => ({
  pushAuditChainWarning: vi.fn(),
  pushAuditLegacyNotice: vi.fn(),
  pushAuditVerified: vi.fn(),
}));

import { AuditLogPage } from '@/pages/AuditLogPage';
import { useAppStore } from '@/store/useAppStore';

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

describe("AuditLogPage Action filter's source", () => {
  beforeEach(() => {
    rec.rpcCalls.length = 0;
    rec.rowReads.length = 0;
    useAppStore.setState({
      currentBusiness: {
        role: 'owner',
        business: { id: BUSINESS_ID, name: 'Audit Test Business', base_currency: 'MWK' },
      },
    } as never);
  });

  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  async function openFilters() {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Filters/i }));
    return screen.getByLabelText('Action') as HTMLSelectElement;
  }

  it('offers exactly what list_audit_event_types returns', async () => {
    const select = await openFilters();
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));

    const values = [...select.options].map((o) => o.value).filter(Boolean);
    expect(values, "the filter's options did not come from the function").toEqual(FROM_QUERY);
    expect(rec.rpcCalls.map((c) => c.fn)).toContain('list_audit_event_types');
    expect(rec.rpcCalls.find((c) => c.fn === 'list_audit_event_types')!.args)
      .toEqual({ p_business_id: BUSINESS_ID });
  });

  it('never offers a type that exists only in the fetched rows', async () => {
    // The load-bearing assertion. ROW_ONLY is in the rows and in no other
    // answer, so its presence in the dropdown proves a row-derived list.
    const select = await openFilters();
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));

    const values = [...select.options].map((o) => o.value);
    expect(values, `${ROW_ONLY} reached the filter from the rows`).not.toContain(ROW_ONLY);
  });
});
