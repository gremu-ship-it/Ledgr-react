import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync(
  'supabase/migrations/20270201000000_journal_document_control_eligibility.sql',
  'utf8',
).toLowerCase();

function bodyAfter(signature: string): string {
  return MIGRATION.split(signature)[1].split('$$;')[0];
}

const privatePredicate = bodyAfter('create or replace function ledgr_private.is_journal_entry_document_controlled');
const reverseJournal = bodyAfter('create or replace function public.reverse_journal_entry');
const publicEligibility = bodyAfter('create or replace function public.is_journal_entry_document_controlled');

const count = (needle: string) => MIGRATION.split(needle).length - 1;

describe('journal document-control eligibility migration', () => {
  it('keeps all lifecycle link inference in one private, read-only predicate', () => {
    expect(MIGRATION).toContain('create or replace function ledgr_private.is_journal_entry_document_controlled');
    expect(privatePredicate).toContain('returns boolean');
    expect(privatePredicate).toContain('stable');
    expect(privatePredicate).toContain('security definer');
    expect(privatePredicate).toContain('from public.invoices');
    expect(privatePredicate).toContain('from public.invoice_payments');
    expect(privatePredicate).toContain('from public.expenses');
    expect(privatePredicate).toContain('from public.expense_payments');
    expect(privatePredicate).not.toMatch(/\b(insert|update|delete)\s+(into|public\.)/);

    // The four source-table rules appear once: only in the private predicate,
    // never separately in the guard or browser-facing wrapper.
    for (const relation of [
      'from public.invoices',
      'from public.invoice_payments',
      'from public.expenses',
      'from public.expense_payments',
    ]) {
      expect(count(relation)).toBe(1);
    }
    expect(reverseJournal).toContain('ledgr_private.is_journal_entry_document_controlled(v_original.id)');
    expect(publicEligibility).toContain('return ledgr_private.is_journal_entry_document_controlled(v_journal.id)');
  });

  it('authorizes the public wrapper without disclosing another organisation journal', () => {
    expect(publicEligibility).toContain('auth.uid()');
    expect(publicEligibility).toContain('public.can_write_financial_data(j.business_id)');
    expect(publicEligibility).toContain('public.can_access_branch(j.business_id, j.branch_id)');
    expect(publicEligibility).toContain('journal entry was not found or is not available for reversal eligibility.');
  });

  it('permits only authenticated server callers, never anon or PUBLIC', () => {
    expect(MIGRATION).toContain(
      'revoke all on function public.is_journal_entry_document_controlled(uuid)\n  from public, anon;',
    );
    expect(MIGRATION).toContain(
      'grant execute on function public.is_journal_entry_document_controlled(uuid)\n  to authenticated, service_role;',
    );
    expect(MIGRATION).toContain(
      'revoke all on function ledgr_private.is_journal_entry_document_controlled(uuid)\n  from public, anon, authenticated, service_role;',
    );
  });
});
