import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATION_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../supabase/migrations/20270326000000_healthcare_patient_and_order_command_guards.sql',
);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('healthcare patient and order command guard migration contract', () => {
  it('allows branchless patient updates only for an existing row and organization-wide branch access', () => {
    const saveStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.save_healthcare_patient(');
    const stageStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.healthcare_order_visit_stage_guard(', saveStart);
    const saveSql = sql.slice(saveStart, stageStart);
    expect(saveSql).toMatch(/IF v_branch_id IS NULL THEN[\s\S]*?IF p_patient_id IS NULL OR NOT public\.can_access_healthcare_branch\(p_business_id,NULL\) THEN/i);
    expect(saveSql).toContain('branch_id = v_branch_id');
    expect(saveSql).toContain('GRANT EXECUTE ON FUNCTION public.save_healthcare_patient(uuid,uuid,uuid,jsonb) TO authenticated, service_role');
  });

  it('serializes new or replacement clinical orders against terminal/admitted visit transitions', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.healthcare_order_visit_stage_guard()');
    expect(sql).toMatch(/FROM public\.patient_visits pv[\s\S]*?WHERE pv\.id = v_visit_id AND pv\.business_id = v_business_id\s+FOR UPDATE/i);
    expect(sql).toMatch(/v_stage IN \('completed','cancelled','admitted'\)/i);
    for (const table of ['prescriptions', 'lab_orders', 'clinical_procedure_orders']) {
      expect(sql).toMatch(new RegExp(`CREATE TRIGGER trg_healthcare_order_visit_stage_guard\\s+BEFORE INSERT OR UPDATE OR DELETE ON public\\.${table}`, 'i'));
    }
  });

  it('keeps workflow-only status transitions but stage-checks status changes that also edit authored order fields', () => {
    expect(sql).toMatch(/NEW\.status IS NOT DISTINCT FROM OLD\.status[\s\S]*?WHEN 'prescriptions' THEN[\s\S]*?to_jsonb\(NEW\) - ARRAY\['status','dispensed_at','dispensed_by','updated_at'\][\s\S]*?WHEN 'lab_orders' THEN[\s\S]*?to_jsonb\(NEW\) - ARRAY\['status','verified_at','verified_by','updated_at'\][\s\S]*?WHEN 'clinical_procedure_orders' THEN[\s\S]*?to_jsonb\(NEW\) - ARRAY\['status','performed_by','performed_at','updated_at'\]/i);
    expect(sql).toContain('Clinical order identity, tenant, branch and visit are immutable.');
  });

  it('retains procedure reads but removes direct DML policies and rejects raw client mutations', () => {
    expect(sql).toMatch(/tablename = 'clinical_procedure_orders'[\s\S]*?DROP POLICY IF EXISTS/i);
    expect(sql).toContain('CREATE POLICY clinical_procedure_orders_select');
    expect(sql).not.toMatch(/CREATE POLICY [^;]*clinical_procedure_orders_write/i);
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.healthcare_clinical_procedure_order_mutation_guard()');
    expect(sql).toContain("current_user IN ('anon','authenticated','service_role')");
    expect(sql).toContain('A procedure completion must be attributed to the signed-in user.');
  });

  it('removes raw prescription and dispensation writes while retaining the narrow pharmacy journal-link update', () => {
    expect(sql).toContain('CREATE POLICY prescriptions_select');
    expect(sql).toContain('CREATE POLICY prescription_items_select');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.healthcare_prescription_mutation_guard()');
    expect(sql).toContain('CREATE POLICY dispensation_records_link_journal');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.healthcare_dispensation_record_mutation_guard()');
    expect(sql).toContain("to_jsonb(NEW) - 'journal_entry_id'");
    expect(sql).toContain("je.source_type = 'dispensation'");
    expect(sql).toContain("je.source_id::text = OLD.id::text");
    expect(sql).toContain("je.posting_key = 'dispense:' || OLD.id::text || ':cogs'");
    expect(sql).toContain("je.status = 'posted'");
    expect(sql).toContain("current_user = 'service_role'");
    expect(sql).toContain('Dispensation details are immutable; only the pharmacy COGS journal link may be added.');
  });
});
