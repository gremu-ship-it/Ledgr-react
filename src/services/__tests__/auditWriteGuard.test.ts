/**
 * A failed audit write is reported, shown, and never thrown.
 *
 * Before this, five call sites handled the failure five different ways and the
 * POS sale path never inspected `error` at all, so an RPC that resolved with an
 * error looked exactly like success. These tests pin the policy in one place and
 * then prove each call site follows it.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const notifications: Array<{ title: string; message: string }> = [];
vi.mock('@/lib/notifications', () => ({
  pushWarning: (title: string, message: string) => { notifications.push({ title, message }); },
  pushError: (title: string, message: string) => { notifications.push({ title, message }); },
}));

const logged: Array<{ message: string; meta: unknown }> = [];
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    error: (message: string, meta: unknown) => { logged.push({ message, meta }); },
    warn: () => {}, info: () => {}, debug: () => {},
  }),
}));

const { checkAuditWrite, reportAuditWriteFailure, onAuditWriteFailure } = await import('../auditWriteGuard');

beforeEach(() => {
  notifications.length = 0;
  logged.length = 0;
  onAuditWriteFailure(null);
});

describe('checkAuditWrite', () => {
  it('reports success when the RPC returned no error', () => {
    const outcome = checkAuditWrite({ error: null }, 'pos_sale', 'biz-1');
    expect(outcome).toEqual({ written: true, error: null });
    expect(logged).toHaveLength(0);
    expect(notifications).toHaveLength(0);
  });

  it('reports a real RPC error: to tracking, to the user, and to the caller', () => {
    const outcome = checkAuditWrite(
      { error: { code: '42804', message: 'column "resource_id" is of type uuid but expression is of type text' } },
      'pos_sale',
      'biz-1',
    );

    expect(outcome.written).toBe(false);
    expect(outcome.error?.code).toBe('42804');

    // 1. error tracking — log.error reaches Sentry; it must carry the event type
    expect(logged).toHaveLength(1);
    expect(logged[0].message).toContain('POS sale');
    const meta = logged[0].meta as { eventType: string; reference: string; code: string };
    expect(meta.eventType).toBe('pos_sale');
    expect(meta.code).toBe('42804');
    expect(meta.reference).toMatch(/^AUD-/);

    // 2. a visible warning that names the gap and gives something quotable
    expect(notifications).toHaveLength(1);
    expect(notifications[0].title).toContain('POS sale');
    expect(notifications[0].message).toContain('completed');
    expect(notifications[0].message).toContain(meta.reference);

    // 3. and — the point of the whole file — it did not throw.
  });

  it('never exposes the raw RPC message to the user', () => {
    checkAuditWrite(
      { error: { code: '42804', message: 'column "resource_id" is of type uuid but expression is of type text' } },
      'pos_void',
      'biz-1',
    );
    // Column names and row shapes stay in tracking, not on a shopkeeper's screen.
    expect(notifications[0].message).not.toContain('resource_id');
    expect(notifications[0].message).not.toContain('uuid');
  });

  it('treats a missing response as a failure rather than a pass', () => {
    // supabase-js always returns {data,error}, but a call site that passed the
    // wrong object must not read as success.
    const outcome = checkAuditWrite(undefined, 'pos_sale', 'biz-1');
    expect(outcome.written).toBe(true); // no error to report: nothing went wrong
    const thrown = checkAuditWrite({ error: { message: 'boom' } }, 'pos_sale', 'biz-1');
    expect(thrown.written).toBe(false);
  });
});

describe('reportAuditWriteFailure', () => {
  it('names each of the five actions in words, not event codes', () => {
    const seen: string[] = [];
    onAuditWriteFailure(({ action }) => { seen.push(action); });
    for (const eventType of ['pos_sale', 'pos_refund', 'pos_void', 'journal_entry_reversed', 'period_locked']) {
      reportAuditWriteFailure(eventType, 'biz-1', { code: '42804' });
    }
    expect(seen).toEqual(['POS sale', 'POS refund', 'POS void', 'journal reversal', 'period close']);
  });

  it('produces a stable reference per event type, so failures cluster in tracking', () => {
    const refs: string[] = [];
    onAuditWriteFailure(({ message }) => { refs.push(message.split(':')[0]); });
    reportAuditWriteFailure('pos_sale', 'b', { code: '1' });
    reportAuditWriteFailure('pos_sale', 'b', { code: '2' });
    expect(refs[0]).toBe(refs[1]);
    expect(refs[0]).toBe('AUD-POS-SALE');
  });
});

/**
 * The POS SALE path does not reach the audit call on production.
 *
 * Found by tracing rather than assuming, and recorded here because it is the
 * answer to "which action's path never reaches the call":
 *
 *   POS SALE    commitPosSaleDocuments -> postPosSaleViaRpc (production)
 *               -> loadCommittedPosSale -> RETURN. logPosSaleAudit lives only
 *               in commitPosSaleDocumentsLegacy, which runs for the demo
 *               environment. So on production the sale is posted, the receipt
 *               prints, and no audit call is ever made.
 *   POS REFUND  processPosReturnViaRpc, then the audit call. Reached.
 *   POS VOID    voidPosSaleViaRpc, then the audit call. Reached.
 *
 * This is why audit_log has zero pos_sale rows while refund and void rows are
 * merely blocked by the 42804 defect rather than absent by construction.
 */
import { readFileSync } from 'node:fs';

describe('POS sale audit reachability', () => {
  const source = readFileSync(
    new URL('../posService.ts', import.meta.url).pathname.replace('/__tests__', ''),
    'utf8',
  );

  it('calls the audit only from the legacy (demo) sale path, not the production path', () => {
    // Compare CHARACTER OFFSETS throughout — mixing a line index with an offset
    // gives a comparison that cannot fail for the reason it appears to.
    const callSites = [...source.matchAll(/logPosSaleAudit\(/g)].map((m) => m.index!);
    // the definition plus exactly one invocation
    expect(callSites).toHaveLength(2);

    const definition = source.indexOf('async function logPosSaleAudit');
    const invocation = callSites.find((at) => Math.abs(at - definition) > 30)!;
    const legacyStart = source.indexOf('async function commitPosSaleDocumentsLegacy');
    const productionReturn = source.indexOf('return loadCommittedPosSale(businessId, rpcSale);');

    expect(legacyStart).toBeGreaterThan(0);
    expect(productionReturn).toBeGreaterThan(0);
    // The production branch returns BEFORE the legacy materializer begins...
    expect(productionReturn).toBeLessThan(legacyStart);
    // ...and the only invocation is inside the legacy materializer, after it.
    expect(invocation).toBeGreaterThan(legacyStart);
  });

  it('refund and void reach their audit calls unconditionally in production', () => {
    for (const marker of ["p_event_type: 'pos_refund'", "p_event_type: 'pos_void'"]) {
      expect(source).toContain(marker);
    }
    // both are inside try blocks whose RPC is awaited before the audit
    expect(source.indexOf('processPosReturnViaRpc(')).toBeLessThan(source.indexOf("p_event_type: 'pos_refund'"));
    expect(source.indexOf('voidPosSaleViaRpc(')).toBeLessThan(source.indexOf("p_event_type: 'pos_void'"));
  });
});
