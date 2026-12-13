import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../types/database';
import { AuditLogRepository } from '../AuditLogRepository';

/**
 * The Action filter's options must come from `list_audit_event_types()`, never
 * from fetching `audit_log.event_type` rows.
 *
 * WHY THIS TEST EXISTS SEPARATELY FROM AuditLogPage.test.tsx
 *
 *   That suite mocks the repository, so it is blind to how the repository asks
 *   the database for the list: `vi.mocked(getDistinctEventTypes)` returns an
 *   array whether the implementation calls an RPC or fetches a thousand rows.
 *   It is exactly the blindness that let a client-side row fetch reach review —
 *   the page tests were green the whole time.
 *
 *   This test refuses the mock. It drives the REAL repository against a client
 *   that records what was asked of it, and it fails if the list is produced any
 *   other way.
 *
 * WHY THE ROW FETCH IS NOT MERELY SUBOPTIMAL
 *
 *   PostgREST has no DISTINCT, so `.select('event_type')` transfers every
 *   matching row and max_rows (1000 in supabase/config.toml) silently cuts the
 *   result off. Measured on production: the busiest business holds 19,924 audit
 *   rows carrying 9 event types, and the first 1,000 rows carry 6 — so a row
 *   fetch offers 6 of 9 and gives no sign it has omitted anything. Two of the
 *   three it drops (UPDATE, journal_entry_reversed) were in the hardcoded list
 *   this filter replaced, so the row fetch is a regression, not an improvement.
 */

interface RpcCall {
  fn: string;
  args: Record<string, unknown>;
}

/** A client that records RPCs and table reads and answers both. */
function recordingClient(rows: Array<{ event_type: string }>, rpcList: string[]) {
  const rpcCalls: RpcCall[] = [];
  const tableReads: string[] = [];

  const client = {
    rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      const result =
        fn === 'list_audit_event_types'
          ? { data: rpcList, error: null }
          : { data: null, error: { message: `unexpected rpc ${fn}` } };
      return Promise.resolve(result);
    }),
    from: vi.fn((table: string) => {
      tableReads.push(table);
      // The PostgREST chain the row fetch would traverse. Terminal `.order()`
      // resolves to the rows, which is what supabase-js does for a select.
      const chain: Record<string, unknown> = {};
      const pass = () => chain;
      chain.select = pass;
      chain.eq = pass;
      chain.order = () => Promise.resolve({ data: rows, error: null });
      chain.limit = () => Promise.resolve({ data: rows, error: null });
      chain.then = (resolve: (v: unknown) => unknown) =>
        resolve({ data: rows, error: null });
      return chain;
    }),
  };

  return { client, rpcCalls, tableReads };
}

describe("the Action filter's options come from the function, not a row fetch", () => {
  it('asks the database for the list with list_audit_event_types(business_id)', async () => {
    const { client, rpcCalls } = recordingClient([], ['pos_sale', 'UPDATE']);
    const repo = new AuditLogRepository(client as unknown as SupabaseClient<Database>);

    await repo.getDistinctEventTypes('b1');

    const call = rpcCalls.find((c) => c.fn === 'list_audit_event_types');
    expect(call, 'getDistinctEventTypes did not call list_audit_event_types').toBeDefined();
    expect(call!.args).toEqual({ p_business_id: 'b1' });
  });

  it('never reads audit_log rows to build the list', async () => {
    const { client, tableReads } = recordingClient(
      [{ event_type: 'INSERT' }, { event_type: 'pos_sale' }],
      ['INSERT', 'pos_sale'],
    );
    const repo = new AuditLogRepository(client as unknown as SupabaseClient<Database>);

    await repo.getDistinctEventTypes('b1');

    // The assertion that would have caught the row-fetching implementation:
    // every row it transfers is a row it might be truncating away.
    expect(tableReads, 'getDistinctEventTypes read audit_log rows').toEqual([]);
    expect(client.from).not.toHaveBeenCalled();
  });

  it('returns what the function returns, without deduplicating it client-side', async () => {
    // A client-side Set is the tell of the row-fetching shape: it only exists
    // because the database could not do the DISTINCT. The function already
    // returns distinct, sorted values, so the repository must pass them through.
    const { client } = recordingClient([], ['INSERT', 'UPDATE', 'pos_sale']);
    const repo = new AuditLogRepository(client as unknown as SupabaseClient<Database>);

    await expect(repo.getDistinctEventTypes('b1')).resolves.toEqual([
      'INSERT',
      'UPDATE',
      'pos_sale',
    ]);
  });

  it('surfaces a refusal rather than an empty filter', async () => {
    // 42501 from the guard must reach the caller as an error. If it were
    // swallowed into [], the UI would show a filter with no options and no
    // warning, which is indistinguishable from a business with no audit rows.
    const client = {
      rpc: vi.fn(() =>
        Promise.resolve({ data: null, error: { message: 'insufficient_privilege', code: '42501' } }),
      ),
      from: vi.fn(),
    };
    const repo = new AuditLogRepository(client as unknown as SupabaseClient<Database>);

    await expect(repo.getDistinctEventTypes('b1')).rejects.toThrow();
  });
});
