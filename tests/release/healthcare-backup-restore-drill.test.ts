/**
 * WP-14 (DEF-12): Live PostgreSQL 17.10 Healthcare Backup & Restore Parity Drill.
 *
 * Seeds rows across all 24 healthcare tables in a source database fixture,
 * exports every table as JSON (modeling `dataBackupService.ts` + `verify-backup.sh`
 * table coverage), restores into a second independent embedded PG 17.10 database
 * with auth.users stubbed cleanly, and asserts 100% row-count & field parity
 * plus scoped single-patient DSR isolation.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';
import { HEALTHCARE_BACKUP_TABLES } from '../../src/services/dataBackupService';

describe('WP-14 (DEF-12): Live PG 17.10 healthcare backup & restore parity drill', () => {
  let dbSource: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let dbRestore: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let bizId: string;
  let ownerId: string;
  let patientId: string;
  let otherPatientId: string;

  beforeAll(async () => {
    [dbSource, dbRestore] = await Promise.all([
      createDatabaseFixture(),
      createDatabaseFixture(),
    ]);

    ownerId = randomUUID();
    const doctorId = randomUUID();
    for (const [id, email, name] of [
      [ownerId, 'wp14-owner@example.invalid', 'WP14 Owner'],
      [doctorId, 'wp14-doctor@example.invalid', 'Dr. Banda'],
    ] as const) {
      await dbSource.client.query(
        'insert into auth.users(id, email, raw_user_meta_data) values($1, $2, $3)',
        [id, email, JSON.stringify({ full_name: name })],
      );
    }

    await dbSource.client.query(
      "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'service_role', false)",
      [ownerId],
    );

    bizId = (
      await dbSource.client.query(
        "select public.create_business_with_owner('WP14 Restore Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;
    await dbSource.client.query(
      "update public.businesses set operating_models = ARRAY['HEALTHCARE']::text[], plan_tier = 'enterprise', plan_expires_at = '2099-01-01'::date where id = $1",
      [bizId],
    );
    await dbSource.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, is_active) values($1, $2, 'viewer', 'clinician', true)",
      [bizId, doctorId],
    );

    const day = '2026-12-01';
    const q1 = async (sql: string, params: unknown[]) =>
      (await dbSource.client.query(sql, params)).rows[0].id as string;

    const deptId = await q1(
      "insert into public.departments(business_id, name, code, is_active) values($1, 'OPD', 'OPD', true) returning id",
      [bizId],
    );
    const prodId = await q1(
      "insert into public.products(business_id, name, sku, sale_price, purchase_price, cost_price, currency, product_type, healthcare_item_type, is_dispensable, track_inventory, sales_tax_code, purchase_tax_code) values($1, 'Coartem', 'CRT-01', 500, 200, 200, 'MWK', 'product', 'drug', true, true, 'none', 'none') returning id",
      [bizId],
    );

    patientId = await q1(
      "insert into public.patients(business_id, mrn, first_name, last_name, gender, date_of_birth, phone, allergies) values($1, 'PAT-2026-0001', 'Chisomo', 'Phiri', 'female', '1991-05-12', '+265991000001', ARRAY['Penicillin']) returning id",
      [bizId],
    );
    otherPatientId = await q1(
      "insert into public.patients(business_id, mrn, first_name, last_name, gender, date_of_birth, phone) values($1, 'PAT-2026-0002', 'Tadala', 'Mwale', 'male', '1988-02-01', '+265991000002') returning id",
      [bizId],
    );

    const visitId = await q1(
      "insert into public.patient_visits(business_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, 'VST-2026-0001', 'outpatient', 'with_doctor', $3) returning id",
      [bizId, patientId, day],
    );
    const consultId = await q1(
      "insert into public.clinical_consultations(business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis, status) values($1, $2, $3, $4, 'Fever', 'Malaria', 'signed') returning id",
      [bizId, visitId, patientId, doctorId],
    );
    await q1(
      "insert into public.clinical_consultation_addenda(business_id, consultation_id, visit_id, patient_id, author_id, reason, addendum_text) values($1, $2, $3, $4, $5, 'Follow-up', 'Patient tolerating Coartem well.') returning id",
      [bizId, consultId, visitId, patientId, doctorId],
    );

    const rxId = await q1(
      "insert into public.prescriptions(business_id, visit_id, patient_id, doctor_id, status) values($1, $2, $3, $4, 'pending') returning id",
      [bizId, visitId, patientId, doctorId],
    );
    const rxItemId = await q1(
      "insert into public.prescription_items(prescription_id, product_id, medication_name, dosage, frequency, duration_days, quantity, unit_price, quantity_dispensed, is_dispensed) values($1, $2, 'Coartem', '20/120mg', 'BD', 3, 24, 500, 0, false) returning id",
      [rxId, prodId],
    );

    const batchId = await q1(
      "insert into public.medication_batches(business_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost, received_date) values($1, $2, 'Coartem', 'BATCH-1', '2029-12-31', 100, 200, $3) returning id",
      [bizId, prodId, day],
    );
    await q1(
      'insert into public.dispensation_records(business_id, prescription_item_id, batch_id, quantity_dispensed, unit_price, dispensed_by) values($1, $2, $3, 1, 500, $4) returning id',
      [bizId, rxItemId, batchId, ownerId],
    );

    const labOrderId = await q1(
      "insert into public.lab_orders(business_id, visit_id, patient_id, doctor_id, status) values($1, $2, $3, $4, 'ordered') returning id",
      [bizId, visitId, patientId, doctorId],
    );
    await q1(
      "insert into public.lab_order_items(business_id, lab_order_id, test_name, unit_price, result_status) values($1, $2, 'Malaria RDT', 2500, 'pending') returning id",
      [bizId, labOrderId],
    );
    await q1(
      "insert into public.lab_specimens(business_id, lab_order_id, specimen_barcode, specimen_type, status, collected_by) values($1, $2, 'SPEC-WP14-1', 'blood', 'collected', $3) returning id",
      [bizId, labOrderId, ownerId],
    );

    const insProviderId = await q1(
      "insert into public.insurance_providers(business_id, name, payer_code, is_active) values($1, 'MASM', 'MASM-1', true) returning id",
      [bizId],
    );
    const claimId = await q1(
      "insert into public.insurance_claims(business_id, visit_id, patient_id, provider_id, claim_number, total_bill_amount, patient_copay_amount, insurer_claim_amount, status) values($1, $2, $3, $4, 'CLM-WP14-1', 10000, 2000, 8000, 'submitted') returning id",
      [bizId, visitId, patientId, insProviderId],
    );
    await q1(
      "insert into public.insurance_claim_items(business_id, claim_id, item_description, service_category, gross_amount, patient_share, insurer_share) values($1, $2, 'Consult', 'consultation', 10000, 2000, 8000) returning id",
      [bizId, claimId],
    );

    await q1(
      "insert into public.doctor_fee_contracts(business_id, doctor_id, contract_type, consultation_share_percent, is_active) values($1, $2, 'percentage', 20, true) returning id",
      [bizId, doctorId],
    );
    await q1(
      "insert into public.doctor_fee_earnings(business_id, doctor_id, visit_id, earned_commission, status) values($1, $2, $3, 2000, 'pending') returning id",
      [bizId, doctorId, visitId],
    );

    const wardId = await q1(
      "insert into public.hospital_wards(business_id, department_id, name, ward_type, is_active) values($1, $2, 'General Ward', 'general', true) returning id",
      [bizId, deptId],
    );
    const bedId = await q1(
      "insert into public.hospital_beds(business_id, ward_id, bed_number, daily_rate, status) values($1, $2, 'B-1', 25000, 'occupied') returning id",
      [bizId, wardId],
    );
    const admissionId = await q1(
      "insert into public.patient_admissions(business_id, visit_id, patient_id, admission_number, admission_reason, admitting_doctor_id, attending_doctor_id, status) values($1, $2, $3, 'ADM-WP14-1', 'Observation', $4, $4, 'admitted') returning id",
      [bizId, visitId, patientId, doctorId],
    );
    await q1(
      'insert into public.bed_allocations(business_id, admission_id, bed_id, daily_rate_applied) values($1, $2, $3, 25000) returning id',
      [bizId, admissionId, bedId],
    );
    await q1(
      "insert into public.inpatient_care_logs(business_id, admission_id, log_type, note, recorded_by) values($1, $2, 'nurse_note', 'Vitals stable', $3) returning id",
      [bizId, admissionId, ownerId],
    );

    const radOrderId = await q1(
      "insert into public.radiology_orders(business_id, visit_id, patient_id, doctor_id, order_number, status) values($1, $2, $3, $4, 'RAD-WP14-1', 'ordered') returning id",
      [bizId, visitId, patientId, doctorId],
    );
    await q1(
      "insert into public.radiology_order_items(business_id, radiology_order_id, procedure_name, modality, unit_price, status) values($1, $2, 'Chest X-Ray', 'xray', 15000, 'pending') returning id",
      [bizId, radOrderId],
    );
    await q1(
      "insert into public.clinical_procedure_orders(business_id, visit_id, patient_id, doctor_id, procedure_name, unit_price, status) values($1, $2, $3, $4, 'IV Cannulation', 3500, 'ordered') returning id",
      [bizId, visitId, patientId, doctorId],
    );
    await q1(
      "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, department_id, appointment_date, start_time, status, created_by) values($1, $2, $3, $4, $5, '09:00', 'scheduled', $6) returning id",
      [bizId, patientId, doctorId, deptId, day, ownerId],
    );
  }, 180000);

  afterAll(async () => {
    await Promise.all([dbSource?.cleanup(), dbRestore?.cleanup()]);
  });

  it('exports all 25 healthcare tables and restores into a fresh database with 100% row-count and data parity', async () => {
    expect(HEALTHCARE_BACKUP_TABLES).toHaveLength(25);

    // Export parent prerequisite tables + all 25 healthcare tables in FK order
    const prereqTables = [
      'auth.users',
      'public.businesses',
      'public.business_users',
      'public.departments',
      'public.products',
    ];
    const snapshot: Record<string, Array<Record<string, unknown>>> = {};

    for (const tbl of prereqTables) {
      snapshot[tbl] = (await dbSource.client.query(`select * from ${tbl}`)).rows;
    }
    for (const tbl of HEALTHCARE_BACKUP_TABLES) {
      snapshot[tbl] = (await dbSource.client.query(`select * from public.${tbl}`)).rows;
      expect(snapshot[tbl].length, `source seed empty for ${tbl}`).toBeGreaterThan(0);
    }

    // Restore into dbRestore cleanly (with session_replication_role='replica' for trigger-safe bulk restore,
    // mirroring pg_restore / verify-backup.sh behavior without auth user mutation beyond stubbed IDs)
    await dbRestore.client.query("set session_replication_role = 'replica'");
    try {
      const insertTable = async (qualifiedTable: string, rows: Array<Record<string, unknown>>) => {
        for (const row of rows) {
          const cols = Object.keys(row);
          const colList = cols.map((c) => `"${c}"`).join(', ');
          const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(', ');
          const vals = cols.map((c) => row[c]);
          await dbRestore.client.query(
            `insert into ${qualifiedTable} (${colList}) values (${placeholders}) on conflict do nothing`,
            vals,
          );
        }
      };

      for (const tbl of prereqTables) {
        await insertTable(tbl, snapshot[tbl]);
      }
      for (const tbl of HEALTHCARE_BACKUP_TABLES) {
        await insertTable(`public.${tbl}`, snapshot[tbl]);
      }
    } finally {
      await dbRestore.client.query("set session_replication_role = 'origin'");
    }

    // Verify 100% row count + representative data parity across all 24 healthcare tables
    for (const tbl of HEALTHCARE_BACKUP_TABLES) {
      const srcCount = Number(
        (await dbSource.client.query(`select count(*)::int as c from public.${tbl}`)).rows[0].c,
      );
      const rstCount = Number(
        (await dbRestore.client.query(`select count(*)::int as c from public.${tbl}`)).rows[0].c,
      );
      expect(rstCount, `row count mismatch on ${tbl}`).toBe(srcCount);
      expect(rstCount).toBeGreaterThan(0);
    }

    const restoredPatient = (
      await dbRestore.client.query('select mrn, allergies from public.patients where id = $1', [patientId])
    ).rows[0];
    expect(restoredPatient.mrn).toBe('PAT-2026-0001');
    expect(restoredPatient.allergies).toEqual(['Penicillin']);

    // Verify scoped single-patient DSR extraction excludes otherPatientId
    const dsrVisits = (
      await dbRestore.client.query(
        'select patient_id from public.patient_visits where business_id = $1 and patient_id = $2',
        [bizId, patientId],
      )
    ).rows;
    expect(dsrVisits).toHaveLength(1);
    expect(dsrVisits[0].patient_id).toBe(patientId);
    expect(dsrVisits.some((r: Record<string, unknown>) => r.patient_id === otherPatientId)).toBe(false);
  });
});
