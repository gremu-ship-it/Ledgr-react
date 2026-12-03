import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20270111000000_healthcare_departments_wards_cost_centres.sql',
);

describe('healthcare departments & wards cost centres migration', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('adds parent_department_id and centre_type to departments idempotently', () => {
    expect(sql).toContain('ALTER TABLE public.departments');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS parent_department_id UUID');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS centre_type TEXT NOT NULL DEFAULT');
    expect(sql).toContain('departments_centre_type_check');
    expect(sql).toContain('departments_no_self_parent_check');
  });

  it('links hospital_wards, invoice_lines, and products to departments', () => {
    expect(sql).toContain('ALTER TABLE public.hospital_wards');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS department_id UUID');
    expect(sql).toContain('ALTER TABLE public.invoice_lines');
    expect(sql).toContain('ALTER TABLE public.products');
    expect(sql).toContain('idx_hospital_wards_department');
    expect(sql).toContain('idx_invoice_lines_department');
    expect(sql).toContain('idx_products_department');
  });
});
