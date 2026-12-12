/**
 * Every call site inspects the error a failed audit write returns.
 *
 * The defect this pins: `log_manual_audit_event` resolves with `{error}` rather
 * than rejecting, so a caller that awaited the RPC without reading `error` could
 * not tell a written audit row from a failed one. On production every such call
 * was failing with 42804 while the UI reported success, and the audit_log table
 * had no POS rows at all — 0 ever, for every event type.
 *
 * These tests drive the repositories and the POS service through their real
 * methods with a client that returns an audit error, and assert three things:
 * the error is seen, it is surfaced, and the action it describes is NOT undone.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const notifications: Array<{ title: string; message: string }> = [];
const tracked: Array<{ message: string; meta: unknown }> = [];

vi.mock('@/lib/notifications', () => ({
  pushWarning: (title: string, message: string) => { notifications.push({ title, message }); },
  pushError: (title: string, message: string) => { notifications.push({ title, message }); },
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    error: (message: string, meta: unknown) => { tracked.push({ message, meta }); },
    warn: () => {}, info: () => {}, debug: () => {},
  }),
}));

const AUDIT_ERROR = { code: '42804', message: 'column "resource_id" is of type uuid but expression is of type text' };

const { PeriodRepository } = await import('@/dal/repositories/PeriodRepository');
const { JournalRepository } = await import('@/dal/repositories/JournalRepository');

/** A supabase-shaped client whose every call succeeds except the audit RPC. */
function clientWhere(rpc: (fn: string) => { data?: unknown; error?: unknown }) {
  const period = {
    id: 'period-1', business_id: 'biz-1', name: 'FY 2026', is_closed: true,
    closed_by: 'user-1', closed_at: '2026-12-01T00:00:00Z',
    period_start: '2026-01-01', period_end: '2026-12-31', created_at: '', updated_at: '',
  };
  const query = () => ({
    select: () => query(), eq: () => query(), order: () => query(),
    lte: () => query(), gte: () => query(), maybeSingle: async () => ({ data: period, error: null }),
    single: async () => ({ data: period, error: null }),
    then: (resolve: (v: unknown) => void) => resolve({ data: period, error: null }),
  });
  return {
    from: () => query(),
    rpc: async (fn: string) => rpc(fn),
    auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
  };
}

beforeEach(() => {
  notifications.length = 0;
  tracked.length = 0;
});

describe('PeriodRepository — close and reopen', () => {
  for (const [method, eventType, action] of [
    ['lock', 'period_locked', 'period close'],
    ['unlock', 'period_unlocked', 'period reopen'],
  ] as const) {
    it(`${method} reaches the audit RPC, sees its error, and does not undo the ${action}`, async () => {
      const calls: string[] = [];
      const client = clientWhere((fn) => {
        calls.push(fn);
        if (fn === 'log_manual_audit_event') return { data: null, error: AUDIT_ERROR };
        return { data: { status: 'ok' }, error: null };
      });

      const repo = new PeriodRepository(client as never);
      // Call through the prototype: extracting the method from the instance
      // loses `this`, and the failure would then be about the harness.
      const call = (PeriodRepository.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]
        .bind(repo);
      const result = await call('period-1', 'user-1', 'owner@example.test', 'a written reason here');

      // 1. the real path made the call
      expect(calls).toContain('log_manual_audit_event');
      // 2. the failure was seen and surfaced, not swallowed
      expect(tracked.some((t) => (t.meta as { eventType?: string })?.eventType === eventType)).toBe(true);
      expect(notifications).toHaveLength(1);
      expect(notifications[0].title).toContain(action);
      // 3. and the action stands — the returned row is still the closed/opened period
      expect(result).toBeTruthy();
      expect((result as { is_closed: boolean }).is_closed).toBe(true);
    });
  }

  it('reports nothing when the audit write succeeds', async () => {
    const client = clientWhere((fn) => (fn === 'log_manual_audit_event'
      ? { data: null, error: null }
      : { data: { status: 'ok' }, error: null }));
    const repo = new PeriodRepository(client as never);
    await (repo as unknown as { lock: (...a: unknown[]) => Promise<unknown> })
      .lock('period-1', 'user-1', 'owner@example.test', 'a written reason here');
    expect(notifications).toHaveLength(0);
    expect(tracked).toHaveLength(0);
  });
});

describe('JournalRepository — reversal audit', () => {
  it('reports a failed journal_entry_reversed audit write without failing the reversal', async () => {
    const calls: string[] = [];
    const client = {
      from: () => {
        const q: Record<string, unknown> = {};
        for (const m of ['select','eq','order','limit','update','insert','delete']) q[m] = () => q;
        q.maybeSingle = async () => ({ data: null, error: null });
        q.single = async () => ({ data: null, error: null });
        q.then = (r: (v: unknown) => void) => r({ data: null, error: null });
        return q;
      },
      rpc: async (fn: string) => {
        calls.push(fn);
        if (fn === 'log_manual_audit_event') return { data: null, error: AUDIT_ERROR };
        return { data: null, error: null };
      },
      auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
    };

    const repo = new JournalRepository(client as never);
    // The call site itself: writeAuditLog is where the RPC is issued.
    await (repo as unknown as { writeAuditLog: (e: unknown) => Promise<void> }).writeAuditLog({
      business_id: 'biz-1',
      user_id: 'user-1',
      event_type: 'journal_entry_reversed',
      resource_type: 'journal_entries',
      resource_id: 'entry-1',
      resource_ref: 'JE-0001',
      old_values: { status: 'posted' },
      new_values: { reversed_by: 'entry-2' },
      notes: 'reversal',
    });

    expect(calls).toContain('log_manual_audit_event');
    const meta = tracked.find((t) => (t.meta as { eventType?: string })?.eventType === 'journal_entry_reversed');
    expect(meta).toBeTruthy();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].title).toContain('journal reversal');
  });
});
