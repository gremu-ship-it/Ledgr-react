import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { JournalRepository } from '../JournalRepository';
import { ValidationError } from '../../errors/RepositoryError';
import type { Database, Row } from '../../types/database';

const LIFECYCLE_REFUSAL =
  'This journal is controlled by an invoice or supplier bill and cannot be reversed on its own. ' +
  'For a POS sale, use POS Void or Refund. For a non-POS invoice or supplier bill, ' +
  'the safe atomic document-void or payment-reversal action is not available yet.';

/**
 * The database guard is the authority. This repository-level regression pins
 * the client boundary too: a refusal from the one generic RPC stops reverse()
 * immediately, before it can perform its historical client-side payment,
 * source-document, stock, or audit follow-up writes.
 */
describe('JournalRepository lifecycle reversal refusal', () => {
  it('does no follow-up repository work after the server refuses a document-controlled journal', async () => {
    const original = {
      id: 'journal-1',
      business_id: 'business-1',
      status: 'posted',
      reversed_by: null,
      reversal_of: null,
    } as unknown as Row<'journal_entries'>;
    const maybeSingle = vi.fn().mockResolvedValue({ data: original, error: null });
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn((table: string) => {
      if (table !== 'journal_entries') {
        throw new Error(`reverse() made an unexpected follow-up query to ${table}`);
      }
      return { select };
    });
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '55000', message: LIFECYCLE_REFUSAL },
    });
    const client = { from, rpc } as unknown as SupabaseClient<Database>;
    const repo = new JournalRepository(client);

    let refusal: unknown;
    try {
      await repo.reverse(
        'journal-1',
        'JNL-REV-1',
        '2026-12-05',
        'actor-1',
        'Synthetic lifecycle refusal',
      );
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(ValidationError);
    expect((refusal as Error).message).toBe(LIFECYCLE_REFUSAL);
    expect((refusal as Error).message).not.toContain('Database error in journal_entries:');

    // The one read is the pre-RPC status check. No findByIdWithLines(),
    // payment lookup/back-out, document void, stock reversal, or audit write
    // may run after the rejected RPC.
    expect(from).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith('journal_entries');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('reverse_journal_entry', {
      p_original_id: 'journal-1',
      p_entry_number: 'JNL-REV-1',
      p_reversal_date: '2026-12-05',
      p_reason: 'Synthetic lifecycle refusal',
    });
  });

  it('uses the one read-only server predicate for document-control eligibility', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    const repo = new JournalRepository({ rpc } as unknown as SupabaseClient<Database>);

    await expect(repo.isDocumentControlled('journal-controlled-1')).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('is_journal_entry_document_controlled', {
      p_journal_entry_id: 'journal-controlled-1',
    });
  });
});
