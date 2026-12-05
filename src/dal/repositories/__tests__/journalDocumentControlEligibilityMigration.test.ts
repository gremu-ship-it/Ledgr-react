import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync(
  'supabase/migrations/20270201000000_journal_document_control_eligibility.sql',
  'utf8',
).toLowerCase();

const functionBody = MIGRATION
  .split('create or replace function public.is_journal_entry_document_controlled')[1]
  .split('$$;')[0];

describe('journal document-control eligibility migration', () => {
  it('keeps document-control inference in one read-only, server-authorized predicate', () => {
    expect(MIGRATION).toContain('create or replace function public.is_journal_entry_document_controlled');
    expect(MIGRATION).toContain('returns boolean');
    expect(MIGRATION).toContain('stable');
    expect(MIGRATION).toContain('security definer');
    expect(MIGRATION).toContain('auth.uid()');
    expect(MIGRATION).toContain('can_write_financial_data(v_journal.business_id)');
    expect(MIGRATION).toContain('can_access_branch(v_journal.business_id, v_journal.branch_id)');
    expect(MIGRATION).toContain('from public.invoices');
    expect(MIGRATION).toContain('from public.invoice_payments');
    expect(MIGRATION).toContain('from public.expenses');
    expect(MIGRATION).toContain('from public.expense_payments');
    expect(functionBody).not.toMatch(/\b(insert|update|delete)\s+(into|public\.)/);
  });

  it('permits only authenticated server callers, never anon or PUBLIC', () => {
    expect(MIGRATION).toContain(
      'revoke all on function public.is_journal_entry_document_controlled(uuid)\n  from public, anon;',
    );
    expect(MIGRATION).toContain(
      'grant execute on function public.is_journal_entry_document_controlled(uuid)\n  to authenticated, service_role;',
    );
  });
});
