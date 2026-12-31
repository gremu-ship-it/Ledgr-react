import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION = '20270323000001_healthcare_patient_dsr_export_authorization.sql';

const sql = readFileSync(
  path.resolve(__dirname, '../../../supabase/migrations', MIGRATION),
  'utf8',
);

const normalizedSql = sql.replace(/\s+/g, ' ');

describe('healthcare patient DSR export authorization migration', () => {
  it('uses a separate per-user grant with owner/admin-only grant and revoke commands', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.healthcare_patient_dsr_export_grants');
    expect(sql).toContain("v_role, '') NOT IN ('owner', 'admin')");
    expect(sql).toContain('grant_healthcare_patient_dsr_export');
    expect(sql).toContain('revoke_healthcare_patient_dsr_export');
    expect(sql).toContain('revoked_at = v_now');
    expect(sql).toContain('grant_reason');
    expect(sql).toContain('revoked_reason');
    expect(sql).toContain('p_user_id = v_actor');
    expect(sql).toContain('DSR export permission must be assigned to another active member.');
  });

  it('keeps grant storage read-only to authenticated clients and limits visible rows', () => {
    expect(sql).toContain('REVOKE ALL ON public.healthcare_patient_dsr_export_grants FROM PUBLIC, anon, authenticated');
    expect(sql).toContain('GRANT SELECT ON public.healthcare_patient_dsr_export_grants TO authenticated');
    expect(sql).toContain('user_id = auth.uid() OR public.can_admin_business_data(business_id)');
  });

  it('requires the explicit grant and checks every included healthcare root row against branch access', () => {
    expect(sql).toContain('FROM public.healthcare_patient_dsr_export_grants g');
    expect(sql).toContain('FOR SHARE;');
    expect(sql).toContain('FROM public.patients p');

    for (const table of [
      'patient_visits',
      'clinical_consultations',
      'clinical_consultation_addenda',
      'prescriptions',
      'lab_orders',
      'radiology_orders',
      'clinical_procedure_orders',
      'patient_admissions',
      'insurance_claims',
      'healthcare_appointments',
    ]) {
      expect(sql).toContain(`FROM public.${table} r`);
    }

    expect(normalizedSql).toContain(
      'NOT COALESCE( public.can_access_healthcare_branch(p_business_id, p.branch_id), false )',
    );
    expect(normalizedSql).toContain(
      'NOT COALESCE( public.can_access_healthcare_branch(p_business_id, r.branch_id), false )',
    );
  });

  it('inherits line-item branch access from parents and rejects business attribution mismatches', () => {
    expect(sql).toContain('JOIN public.lab_orders r ON r.id = c.lab_order_id');
    expect(sql).toContain('JOIN public.radiology_orders r ON r.id = c.radiology_order_id');
    expect(sql).toContain('JOIN public.insurance_claims r ON r.id = c.claim_id');
    expect(sql).toContain('c.business_id IS DISTINCT FROM r.business_id');

    expect(sql).toContain('WHERE i.prescription_id = r.id');
    expect(sql).not.toContain(
      'WHERE i.prescription_id = r.id AND i.business_id = p_business_id',
    );

    const branchFunction = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public._healthcare_patient_dsr_branch_access_ok('),
      sql.indexOf('REVOKE ALL ON FUNCTION public._healthcare_patient_dsr_branch_access_ok(uuid, uuid)'),
    );

    const lineItemChecks = branchFunction.slice(
      branchFunction.indexOf('-- These line-item tables'),
      branchFunction.indexOf('-- Additional child records'),
    );
    expect(lineItemChecks).not.toContain('c.branch_id');
    expect(branchFunction).not.toContain('i.business_id');
    expect(branchFunction).not.toContain('i.branch_id');
  });

  it('independently checks the four additional child types against parent business and branch', () => {
    for (const child of [
      'lab_specimens',
      'inpatient_care_logs',
      'bed_allocations',
      'dispensation_records',
    ]) {
      expect(sql).toContain(`'${child}'`);
    }

    const additionalChildPreconditions = sql.slice(
      sql.indexOf('-- These additional patient-owned child records'),
      sql.indexOf('IF cardinality(v_missing) > 0'),
    );

    expect(additionalChildPreconditions).toContain("a.attname = 'branch_id'");
    expect(additionalChildPreconditions).toContain("a.attname = 'business_id'");
    expect(additionalChildPreconditions).toContain(
      "format('public.%s.branch_id', v_name)",
    );
    expect(additionalChildPreconditions).toContain(
      "format('public.%s.business_id', v_name)",
    );

    expect(sql).toContain('FROM public.lab_specimens c');
    expect(sql).toContain('FROM public.inpatient_care_logs c');
    expect(sql).toContain('FROM public.bed_allocations c');
    expect(sql).toContain('FROM public.dispensation_records c');
    expect(sql).toContain('JOIN public.prescription_items i');
    expect(sql).toContain('JOIN public.prescriptions r');
    expect(sql).toContain('c.business_id IS DISTINCT FROM r.business_id');
    expect(normalizedSql).toContain(
      'NOT COALESCE( public.can_access_healthcare_branch(p_business_id, c.branch_id), false )',
    );
  });

  it('checks real parent and child schema columns', () => {
    const identifierPreconditions = sql.slice(
      sql.indexOf('-- Parent and child identifiers used by export joins must exist.'),
      sql.indexOf('-- Line-item branch access is inherited from the parent row.'),
    );

    for (const column of [
      'prescriptions.id',
      'lab_orders.id',
      'patient_admissions.id',
      'prescription_items.id',
    ]) {
      expect(identifierPreconditions).toContain(`'${column}'`);
    }

    const lineItemPreconditions = sql.slice(
      sql.indexOf('-- Line-item branch access is inherited from the parent row.'),
      sql.indexOf('-- These additional patient-owned child records'),
    );

    for (const column of [
      'prescription_items.prescription_id',
      'lab_order_items.business_id',
      'lab_order_items.lab_order_id',
      'radiology_order_items.business_id',
      'radiology_order_items.radiology_order_id',
      'insurance_claim_items.business_id',
      'insurance_claim_items.claim_id',
    ]) {
      expect(lineItemPreconditions).toContain(`'${column}'`);
    }

    const admissionPreconditions = sql.slice(
      sql.indexOf("FOREACH v_name IN ARRAY ARRAY['inpatient_care_logs', 'bed_allocations']"),
      sql.indexOf('IF cardinality(v_missing) > 0'),
    );

    expect(admissionPreconditions).toContain("a.attname = 'admission_id'");
    expect(admissionPreconditions).toContain(
      "format('public.%s.admission_id', v_name)",
    );

    expect(sql).toContain("'public.lab_specimens.lab_order_id'");
    expect(sql).toContain(
      "'public.dispensation_records.prescription_item_id'",
    );

    for (const invalidColumn of [
      'prescription_items.branch_id',
      'prescription_items.business_id',
      'lab_order_items.branch_id',
      'radiology_order_items.branch_id',
      'insurance_claim_items.branch_id',
    ]) {
      expect(sql).not.toContain(`'${invalidColumn}'`);
    }
  });

  it('preserves audit events and audits inside the export transaction before returning the package', () => {
    expect(sql).toContain("'patient_dsr_exported'");
    expect(sql).toContain("'patient_dsr_export_failure_client_reported'");
    expect(sql).toContain("'client_reported_export_failure'");
    expect(sql).toContain("'package_generated'");
    expect(sql).not.toContain("'package_generated_and_returned'");
    expect(sql).toContain('record_healthcare_patient_dsr_export_failure');
    expect(sql).toContain('public._ledgr_audit_append(');
    expect(sql).toContain('PERFORM public._log_healthcare_patient_dsr_export_audit');
    expect(sql).toContain("'patient_dsr_export_permission_granted'");
    expect(sql).toContain("'patient_dsr_export_permission_revoked'");
    expect(sql).toContain('RETURN v_package;');
    expect(sql).toMatch(
      /PERFORM public\._log_healthcare_patient_dsr_export_audit[\s\S]*?RETURN v_package;/,
    );
  });

  it('does not change existing clinical station or role authorization functions', () => {
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.can_access_healthcare_station');
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.can_access_healthcare_branch');
    expect(sql).not.toContain('ALTER TABLE public.business_users');
  });
});
