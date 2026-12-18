import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_FILE = '20270308000000_reserve_next_document_number_volatility.sql';
const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations', MIGRATION_FILE), 'utf8');

describe('reserve_next_document_number volatility forward migration', () => {
  it('fixes only volatility and asks PostgREST to refresh its function metadata', () => {
    expect(sql).toContain('20270223000000');
    expect(sql).toContain('SQLSTATE 25006');

    // ALTER FUNCTION changes provolatile without replacing the function body,
    // SECURITY DEFINER setting, search_path, owner, comment, or existing grants.
    // The explicit notification avoids relying on an implicit deploy-time
    // PostgREST schema-cache refresh for this metadata change.
    const statements = sql.replace(/^\s*--.*$/gm, '').trim();
    expect(statements).toBe([
      'ALTER FUNCTION public.reserve_next_document_number(uuid, text) VOLATILE;',
      "NOTIFY pgrst, 'reload schema';",
    ].join('\n\n'));
  });
});
