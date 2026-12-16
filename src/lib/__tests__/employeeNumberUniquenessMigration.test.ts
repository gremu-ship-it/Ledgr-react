import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = 'supabase/migrations/20270301000000_employees_case_insensitive_employee_number.sql';
const CODE = readFileSync(MIGRATION, 'utf8');

describe('20270301000000_employees_case_insensitive_employee_number', () => {
  it('sorts immediately after 20270228000001_employee_branch_command_gates', () => {
    const versions = readdirSync('supabase/migrations')
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => f.split('_')[0]);
    expect(versions.filter((v) => v === '20270301000000')).toHaveLength(1);
    expect(versions.indexOf('20270301000000')).toBe(versions.indexOf('20270228000001') + 1);
  });

  it('preflights duplicates and blanks before enforcing lower(btrim(employee_number)) uniqueness', () => {
    expect(CODE).toContain("GROUP BY business_id, lower(btrim(employee_number, E' \\t\\r\\n\\f\\v'))");
    expect(CODE).toContain("USING ERRCODE = '23505'");
    expect(CODE).toContain("USING ERRCODE = '23514'");
    expect(CODE).toContain('CREATE UNIQUE INDEX IF NOT EXISTS employees_business_employee_number_norm_uidx');
    expect(CODE).toContain("ON public.employees (business_id, lower(btrim(employee_number, E' \\t\\r\\n\\f\\v')))");
    expect(CODE).toContain('CREATE TRIGGER employees_normalize_employee_number');
    expect(CODE).toContain('REVOKE ALL ON FUNCTION public.normalize_employee_number() FROM PUBLIC, anon, authenticated;');
  });
});
