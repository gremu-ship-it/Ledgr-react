import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATION_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../supabase/migrations/20270322000000_healthcare_clinical_lifecycle_hardening.sql',
);
const sql = readFileSync(MIGRATION_PATH, 'utf8');
const catalogueSql = sql.slice(sql.indexOf('-- Shared products remain writable'));

describe('healthcare catalogue authorization migration contract', () => {
  it('authorizes only active pharmacist/medical-director members and business administrators', () => {
    expect(catalogueSql).toContain('CREATE OR REPLACE FUNCTION public.can_manage_healthcare_catalogue(');
    expect(catalogueSql).toMatch(/bu\.is_active IS TRUE/i);
    expect(catalogueSql).toMatch(/v_role IN \('owner','admin'\)/i);
    expect(catalogueSql).toMatch(/v_clinical_role IN \('pharmacist','medical_director'\)/i);
    expect(catalogueSql).toMatch(/v_role NOT IN \('viewer','auditor'\)/i);
  });

  it('routes catalogue create and update through business-scoped role-checked RPCs', () => {
    expect(catalogueSql).toContain('CREATE OR REPLACE FUNCTION public.save_healthcare_catalogue_item(');
    expect(catalogueSql).toMatch(/public\.can_manage_healthcare_catalogue\(p_business_id,false\)/i);
    expect(catalogueSql).toMatch(/upper\(model\)='HEALTHCARE'/i);
    expect(catalogueSql).toContain('p_item_id IS NULL');
    expect(catalogueSql).toContain('WHERE id=p_item_id AND business_id=p_business_id');
    expect(catalogueSql).toMatch(/GRANT EXECUTE ON FUNCTION public\.save_healthcare_catalogue_item\(uuid,uuid,jsonb,text\) TO authenticated, service_role/i);
  });

  it('preserves sales tax when an update omits the optional sales_tax_code field', () => {
    const saveStart = catalogueSql.indexOf('CREATE OR REPLACE FUNCTION public.save_healthcare_catalogue_item(');
    const deactivateStart = catalogueSql.indexOf('CREATE OR REPLACE FUNCTION public.deactivate_healthcare_catalogue_item(', saveStart);
    const saveSql = catalogueSql.slice(saveStart, deactivateStart);
    expect(saveSql).toMatch(/IF p_item \? 'sales_tax_code' THEN[\s\S]*?v_sales_tax := COALESCE\(NULLIF\(p_item->>'sales_tax_code',''\)::public\.tax_code,v_product\.sales_tax_code\);[\s\S]*?ELSE\s+v_sales_tax := v_product\.sales_tax_code;\s+END IF;/i);
  });

  it('does not reclassify catalogue products with existing batch, movement or non-zero stock history', () => {
    expect(catalogueSql).toMatch(/healthcare_item_type IS DISTINCT FROM v_kind[\s\S]*?public\.medication_batches[\s\S]*?public\.stock_movements[\s\S]*?public\.inventory_balances[\s\S]*?cannot be reclassified/i);
    expect(catalogueSql).toContain('A healthcare catalogue item with stock history cannot be reclassified');
  });

  it('keeps deactivation administrator-only and rejects direct API writes to catalogue rows', () => {
    expect(catalogueSql).toContain('CREATE OR REPLACE FUNCTION public.deactivate_healthcare_catalogue_item(');
    expect(catalogueSql).toMatch(/public\.can_manage_healthcare_catalogue\(p_business_id,true\)/i);
    expect(catalogueSql).toContain('Only an administrator can deactivate a healthcare catalogue item.');
    expect(catalogueSql).toContain('trg_healthcare_catalogue_mutation_guard');
    expect(catalogueSql).toContain('Healthcare catalogue entries must be changed through authorized catalogue commands.');
    expect(catalogueSql).toMatch(/GRANT EXECUTE ON FUNCTION public\.deactivate_healthcare_catalogue_item\(uuid,uuid\) TO authenticated, service_role/i);
  });
});
