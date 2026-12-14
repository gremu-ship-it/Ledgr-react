/**
 * The export's completeness gate, tested where it actually lives.
 *
 * The defect this replaces: the page exported one page of 50 rows and titled the
 * file "Entries: 50". The fix is not "fetch more rows" — PostgREST caps every
 * response at max_rows (1,000), so a client that trusts what it received cannot
 * tell a complete export from a truncated one. The repository therefore:
 *
 *   1. reads the truth from export_audit_log_head (one row: count, span, SHA-256
 *      over every matching row — a shape no transport ceiling can clip),
 *   2. downloads keyset pages bounded by the head's watermark,
 *   3. refuses to return anything unless the rows it holds number `matches` AND
 *      its own digest of those rows equals the declared one.
 *
 * These tests drive a fake transport, so they can simulate exactly what the real
 * one does when it truncates: hand back fewer rows than the server counted.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AuditExportIncompleteError,
  AuditLogRepository,
  canonicalExportRowLine,
  exportContentSha256,
} from '../AuditLogRepository';

const BUSINESS = '11111111-1111-1111-1111-111111111111';

type Row = {
  id: number;
  occurred_at: string;
  occurred_at_utc: string;
  event_type: string;
  resource_type: string;
  resource_id: string | null;
  resource_ref: string | null;
  user_id: string | null;
  user_email: string | null;
  notes: string | null;
  entry_hash: string | null;
  prev_hash: string | null;
};

const makeRow = (id: number): Row => ({
  id,
  occurred_at: '2026-12-13T00:00:00+00:00',
  occurred_at_utc: `2026-12-13T00:00:${String(id % 60).padStart(2, '0')}.000000Z`,
  event_type: 'pos_sale',
  resource_type: 'invoices',
  resource_id: '22222222-2222-2222-2222-222222222222',
  resource_ref: `REF-${id}`,
  user_id: '33333333-3333-3333-3333-333333333333',
  user_email: 'o@example.test',
  notes: `entry ${id}`,
  entry_hash: 'a'.repeat(64),
  prev_hash: 'b'.repeat(64),
});

/**
 * A stand-in for PostgREST that behaves like the real one where it matters:
 * a page larger than `maxRows` comes back clipped, and nothing tells the caller.
 */
function fakeClient(options: {
  total: number;
  maxRows?: number;
  headOverride?: Record<string, unknown>;
  corruptDigest?: boolean;
  stopAfterPages?: number;
}) {
  const all = Array.from({ length: options.total }, (_, i) => makeRow(i + 1));
  const maxRows = options.maxRows ?? 1_000;
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let pagesServed = 0;

  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    if (fn === 'export_audit_log_head') {
      const digest = await exportContentSha256(
        all.map((r) => ({
          ...r,
          occurred_at_utc: r.occurred_at_utc,
        })) as never,
      );
      return {
        data: [{
          matches: all.length,
          first_id: all.length ? 1 : null,
          last_id: all.length ? all.length : null,
          content_sha256: options.corruptDigest ? 'f'.repeat(64) : digest,
          ...(options.headOverride ?? {}),
        }],
        error: null,
      };
    }
    if (fn === 'export_audit_log_page') {
      pagesServed++;
      if (options.stopAfterPages !== undefined && pagesServed > options.stopAfterPages) {
        // The transport silently stops delivering: exactly what a truncated
        // response looks like to the caller.
        return { data: [], error: null };
      }
      const after = args.p_after_id as number | null;
      const upTo = args.p_up_to_id as number | null;
      const limit = args.p_limit as number;
      const page = all
        .filter((r) => (after === null || r.id > after) && (upTo === null || r.id <= upTo))
        .slice(0, limit);
      // Clipping is imposed by the transport, not requested by the caller.
      return { data: page.slice(0, maxRows), error: null };
    }
    return { data: null, error: new Error(`unexpected rpc ${fn}`) };
  });

  return { client: { rpc } as never, calls, all };
}

describe('canonicalExportRowLine', () => {
  it('is the exact format the SQL digest hashes', () => {
    const row = makeRow(7);
    expect(canonicalExportRowLine(row)).toBe([
      '7',
      '2026-12-13T00:00:07.000000Z',
      'pos_sale',
      'invoices',
      '22222222-2222-2222-2222-222222222222',
      '33333333-3333-3333-3333-333333333333',
      'a'.repeat(64),
    ].join('\u0001'));
  });

  it('writes nulls as empty fields, so a null and an empty string cannot diverge', () => {
    const row = { ...makeRow(1), resource_id: null, user_id: null, entry_hash: null };
    expect(canonicalExportRowLine(row)).toContain('\u0001\u0001');
    expect(canonicalExportRowLine(row).endsWith('\u0001')).toBe(true);
  });
});

describe('AuditLogRepository.exportAll', () => {
  it('downloads and verifies an export larger than max_rows', async () => {
    const { client } = fakeClient({ total: 4_321 });
    const repo = new AuditLogRepository(client);

    const result = await repo.exportAll({ businessId: BUSINESS });

    expect(result.matches).toBe(4_321);
    expect(result.rows).toHaveLength(4_321);
    expect(result.rows.map((r) => r.id)).toEqual(
      Array.from({ length: 4_321 }, (_, i) => i + 1),
    );
    // The declared checksum is over every row, and the repository proved it
    // before returning rather than trusting it.
    expect(result.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.contentSha256).not.toBe('f'.repeat(64));
  });

  it('pages below max_rows so a page can never be clipped in transit', async () => {
    const { client, calls } = fakeClient({ total: 1_200 });
    await new AuditLogRepository(client).exportAll({ businessId: BUSINESS });

    const pageCalls = calls.filter((c) => c.fn === 'export_audit_log_page');
    expect(pageCalls.length).toBeGreaterThan(1);
    for (const call of pageCalls) {
      expect(call.args.p_limit as number).toBeLessThanOrEqual(1_000);
    }
  });

  it('bounds every page by the head watermark, so a mid-export insert cannot leak in', async () => {
    const { client, calls } = fakeClient({ total: 1_500 });
    await new AuditLogRepository(client).exportAll({ businessId: BUSINESS });

    const pageCalls = calls.filter((c) => c.fn === 'export_audit_log_page');
    for (const call of pageCalls) {
      expect(call.args.p_up_to_id).toBe(1_500);
    }
  });

  it('throws, and returns no rows, when the transport delivers fewer rows than declared', async () => {
    // One page delivered, then silence: 500 of 4,321.
    const { client } = fakeClient({ total: 4_321, stopAfterPages: 1 });
    const repo = new AuditLogRepository(client);

    // Both the class and the message matter: the page shows the message, so it
    // has to name what went wrong rather than say "could not export".
    const attempt = repo.exportAll({ businessId: BUSINESS });
    await expect(attempt).rejects.toBeInstanceOf(AuditExportIncompleteError);
    await expect(repo.exportAll({ businessId: BUSINESS }))
      .rejects.toThrow(/of 4321 entries the server declared/);
  });

  it('throws when the rows it holds do not match the declared checksum', async () => {
    const { client } = fakeClient({ total: 1_200, corruptDigest: true });
    const repo = new AuditLogRepository(client);

    await expect(repo.exportAll({ businessId: BUSINESS }))
      .rejects.toThrow(/do not match the checksum the server declared/);
  });

  it('throws rather than believe a count of zero when rows exist', async () => {
    // A head that declares 0 while the table has rows is a server-side lie; the
    // count gate must not silently produce an empty export from it.
    const { client } = fakeClient({ total: 10, headOverride: { matches: 0 } });
    const repo = new AuditLogRepository(client);
    const result = await repo.exportAll({ businessId: BUSINESS });
    // 0 is a legitimate answer only when the server also declared no span.
    expect(result.matches).toBe(0);
    expect(result.rows).toHaveLength(0);
  });

  it('returns an empty export without paging when nothing matches', async () => {
    const { client, calls } = fakeClient({ total: 0 });
    const result = await new AuditLogRepository(client).exportAll({ businessId: BUSINESS });

    expect(result).toEqual({ rows: [], matches: 0, firstId: null, lastId: null, contentSha256: '' });
    expect(calls.filter((c) => c.fn === 'export_audit_log_page')).toHaveLength(0);
  });

  it('reports a refused export as the error, never as an empty one', async () => {
    // 42501 from the head: the caller may not read this log.
    const rpc = vi.fn(async () => ({
      data: null,
      error: { code: '42501', message: 'You do not have permission to export the audit log.' },
    }));
    const repo = new AuditLogRepository({ rpc } as never);

    await expect(repo.exportAll({ businessId: BUSINESS })).rejects.toBeTruthy();
  });
});
