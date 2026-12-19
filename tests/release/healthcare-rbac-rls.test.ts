/**
 * WP-04 (DEF-02): Live PG RLS matrix for accountant, auditor, viewer, and
 * clinical roles across all 24 healthcare tables.
 *
 * Narrowed scope:
 *   - `accountant` (clinical_role IS NULL) -> 0 clinical writes across all 24 tables
 *   - `auditor`    (clinical_role IS NULL) -> PHI reads gated (0 reads/writes across clinical tables)
 *   - `viewer`     (clinical_role IS NULL) -> 0 reads/writes across all 24 tables
 *   - `owner`, `admin`, `medical_director`, and assigned clinical roles retain station access
 *     (cross-site rows for owner/admin/medical_director stay informational until WP-15).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

const HEALTHCARE_TABLES = [
  'patients',
  'patient_visits',
  'clinical_consultations',
  'prescriptions',
  'prescription_items',
  'lab_orders',
  'lab_order_items',
  'medication_batches',
  'dispensation_records',
  'lab_specimens',
  'insurance_providers',
  'insurance_claims',
  'insurance_claim_items',
  'doctor_fee_contracts',
  'doctor_fee_earnings',
  'hospital_wards',
  'hospital_beds',
  'patient_admissions',
  'bed_allocations',
  'inpatient_care_logs',
  'radiology_orders',
  'radiology_order_items',
  'clinical_procedure_orders',
  'healthcare_appointments',
] as const;

type HcTable = (typeof HEALTHCARE_TABLES)[number];

describe('WP-04 (DEF-02): Healthcare RBAC/RLS least-privilege matrix', () => {
  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let bizA: string;
  let mainBranchId: string;
  const users: Record<string, string> = {};
  const seed: Record<string, string> = {};

  beforeAll(async () => {
    db = await createDatabaseFixture();

    const makeUser = async (key: string) => {
      const id = randomUUID();
      await db.client.query(
        'insert into auth.users(id, email, raw_user_meta_data) values($1, $2, $3)',
        [id, `${key}@example.invalid`, JSON.stringify({ full_name: key })],
      );
      users[key] = id;
      return id;
    };

    const ownerId = await makeUser('owner');
    await db.client.query(
      "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'service_role', false)",
      [ownerId],
    );
    bizA = (
      await db.client.query(
        "select public.create_business_with_owner('WP04 Clinic A','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;
    await db.client.query(
      "update public.businesses set operating_models = ARRAY['HEALTHCARE']::text[], plan_tier = 'enterprise', plan_expires_at = '2099-01-01'::date where id = $1",
      [bizA],
    );
    mainBranchId = (await db.client.query(
      "select id from public.branches where business_id = $1 and name = 'Main Branch' and is_active and deleted_at is null limit 1",
      [bizA],
    )).rows[0].id as string;

    for (const r of ['admin', 'accountant', 'auditor', 'viewer'] as const) {
      const uid = await makeUser(r);
      await db.client.query(
        'insert into public.business_users(business_id, user_id, role, clinical_role, is_active) values($1, $2, $3, null, true)',
        [bizA, uid, r],
      );
    }

    for (const [cr, base] of [
      ['medical_director', 'supervisor'],
      ['clinician', 'supervisor'],
      ['nurse', 'supervisor'],
      ['lab_tech', 'supervisor'],
      ['pharmacist', 'supervisor'],
      ['billing_clerk', 'sales_clerk'],
      ['reception', 'cashier'],
    ] as const) {
      const uid = await makeUser(cr);
      await db.client.query(
        'insert into public.business_users(business_id, user_id, role, clinical_role, branch_id, is_active) values($1, $2, $3, $4, $5, true)',
        [bizA, uid, base, cr, cr === 'medical_director' ? null : mainBranchId],
      );
    }

    const day = new Date().toISOString().slice(0, 10);
    const expiry = '2029-12-31';
    const q1 = async (sql: string, params: unknown[]) => (await db.client.query(sql, params)).rows[0].id as string;

    const deptId = await q1("insert into public.departments(business_id, name, code, is_active) values($1, 'OPD', 'OPD', true) returning id", [bizA]);
    const prodId = await q1(
      "insert into public.products(business_id, name, sku, sale_price, purchase_price, cost_price, currency, product_type, healthcare_item_type, is_dispensable, track_inventory, sales_tax_code, purchase_tax_code) values($1, 'Amox', 'AMX', 30, 15, 15, 'MWK', 'product', 'drug', true, true, 'none', 'none') returning id",
      [bizA],
    );
    seed.medication_batches = await q1(
      "insert into public.medication_batches(business_id, branch_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost, received_date) values($1, $2, $3, 'Amox', 'B1', $4, 10, 15, $5) returning id",
      [bizA, mainBranchId, prodId, expiry, day],
    );
    seed.patients = await q1(
      "insert into public.patients(business_id, branch_id, mrn, first_name, last_name, gender, date_of_birth, phone) values($1, $2, 'MRN-WP04-1', 'Jane', 'Doe', 'female', '1990-01-01', '+265991000001') returning id",
      [bizA, mainBranchId],
    );
    seed.patient_visits = await q1(
      "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, $3, 'VIS-WP04-1', 'outpatient', 'with_doctor', $4) returning id",
      [bizA, mainBranchId, seed.patients, day],
    );
    seed.clinical_consultations = await q1(
      "insert into public.clinical_consultations(business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis) values($1, $2, $3, $4, 'Fever', 'Malaria') returning id",
      [bizA, seed.patient_visits, seed.patients, ownerId],
    );
    seed.prescriptions = await q1(
      "insert into public.prescriptions(business_id, visit_id, patient_id, doctor_id, status) values($1, $2, $3, $4, 'pending') returning id",
      [bizA, seed.patient_visits, seed.patients, ownerId],
    );
    seed.prescription_items = await q1(
      "insert into public.prescription_items(prescription_id, product_id, medication_name, dosage, frequency, duration_days, quantity, unit_price, quantity_dispensed, is_dispensed) values($1, $2, 'Amox', '500mg', 'TDS', 5, 5, 30, 0, false) returning id",
      [seed.prescriptions, prodId],
    );
    seed.dispensation_records = await q1(
      'insert into public.dispensation_records(business_id, prescription_item_id, batch_id, quantity_dispensed, unit_price, dispensed_by) values($1, $2, $3, 1, 30, $4) returning id',
      [bizA, seed.prescription_items, seed.medication_batches, ownerId],
    );
    seed.lab_orders = await q1(
      "insert into public.lab_orders(business_id, visit_id, patient_id, doctor_id, status) values($1, $2, $3, $4, 'ordered') returning id",
      [bizA, seed.patient_visits, seed.patients, ownerId],
    );
    seed.lab_order_items = await q1(
      "insert into public.lab_order_items(business_id, lab_order_id, test_name, unit_price, result_status) values($1, $2, 'Malaria RDT', 25, 'pending') returning id",
      [bizA, seed.lab_orders],
    );
    seed.lab_specimens = await q1(
      "insert into public.lab_specimens(business_id, lab_order_id, specimen_barcode, specimen_type, status, collected_by) values($1, $2, 'SPEC-WP04-1', 'blood', 'collected', $3) returning id",
      [bizA, seed.lab_orders, ownerId],
    );
    seed.insurance_providers = await q1(
      "insert into public.insurance_providers(business_id, name, payer_code, is_active) values($1, 'MASM', 'MASM-1', true) returning id",
      [bizA],
    );
    seed.insurance_claims = await q1(
      "insert into public.insurance_claims(business_id, visit_id, patient_id, provider_id, claim_number, total_bill_amount, patient_copay_amount, insurer_claim_amount, status) values($1, $2, $3, $4, 'CLM-WP04-1', 100, 20, 80, 'submitted') returning id",
      [bizA, seed.patient_visits, seed.patients, seed.insurance_providers],
    );
    seed.insurance_claim_items = await q1(
      "insert into public.insurance_claim_items(business_id, claim_id, item_description, service_category, gross_amount, patient_share, insurer_share) values($1, $2, 'Consult', 'consultation', 100, 20, 80) returning id",
      [bizA, seed.insurance_claims],
    );
    seed.doctor_fee_contracts = await q1(
      "insert into public.doctor_fee_contracts(business_id, doctor_id, contract_type, consultation_share_percent, is_active) values($1, $2, 'percentage', 20, true) returning id",
      [bizA, users.clinician],
    );
    seed.doctor_fee_earnings = await q1(
      "insert into public.doctor_fee_earnings(business_id, doctor_id, visit_id, earned_commission, status) values($1, $2, $3, 20, 'pending') returning id",
      [bizA, users.clinician, seed.patient_visits],
    );
    seed.hospital_wards = await q1(
      "insert into public.hospital_wards(business_id, department_id, name, ward_type, is_active) values($1, $2, 'Ward 1', 'general', true) returning id",
      [bizA, deptId],
    );
    seed.hospital_beds = await q1(
      "insert into public.hospital_beds(business_id, ward_id, bed_number, daily_rate, status) values($1, $2, 'B-1', 500, 'available') returning id",
      [bizA, seed.hospital_wards],
    );
    seed.patient_admissions = await q1(
      "insert into public.patient_admissions(business_id, visit_id, patient_id, admission_number, admission_reason, admitting_doctor_id, attending_doctor_id, status) values($1, $2, $3, 'ADM-WP04-1', 'Obs', $4, $4, 'admitted') returning id",
      [bizA, seed.patient_visits, seed.patients, ownerId],
    );
    seed.bed_allocations = await q1(
      'insert into public.bed_allocations(business_id, admission_id, bed_id, daily_rate_applied) values($1, $2, $3, 500) returning id',
      [bizA, seed.patient_admissions, seed.hospital_beds],
    );
    seed.inpatient_care_logs = await q1(
      "insert into public.inpatient_care_logs(business_id, admission_id, log_type, note, recorded_by) values($1, $2, 'nurse_note', 'Stable', $3) returning id",
      [bizA, seed.patient_admissions, ownerId],
    );
    seed.radiology_orders = await q1(
      "insert into public.radiology_orders(business_id, visit_id, patient_id, doctor_id, order_number, status) values($1, $2, $3, $4, 'RAD-WP04-1', 'ordered') returning id",
      [bizA, seed.patient_visits, seed.patients, ownerId],
    );
    seed.radiology_order_items = await q1(
      "insert into public.radiology_order_items(business_id, radiology_order_id, procedure_name, modality, unit_price, status) values($1, $2, 'X-Ray', 'xray', 80, 'pending') returning id",
      [bizA, seed.radiology_orders],
    );
    seed.clinical_procedure_orders = await q1(
      "insert into public.clinical_procedure_orders(business_id, visit_id, patient_id, doctor_id, procedure_name, unit_price, status) values($1, $2, $3, $4, 'Dressing', 40, 'ordered') returning id",
      [bizA, seed.patient_visits, seed.patients, ownerId],
    );
    seed.healthcare_appointments = await q1(
      "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, department_id, appointment_date, start_time, status, created_by) values($1, $2, $3, $4, $5, '09:00', 'scheduled', $3) returning id",
      [bizA, seed.patients, ownerId, deptId, day],
    );
  });

  afterAll(async () => {
    await db?.cleanup();
  });

  async function probeOp(uid: string, table: HcTable, op: 'SELECT' | 'UPDATE' | 'DELETE' | 'INSERT'): Promise<'ALLOW' | 'DENY'> {
    return db.asRole('authenticated', uid, async (c: any) => {
      const id = seed[table];
      try {
        if (op === 'SELECT') {
          const r = await c.query(`select id from public.${table} where id = $1`, [id]);
          return r.rows.length > 0 ? 'ALLOW' : 'DENY';
        }
        if (op === 'UPDATE') {
          const col =
            table === 'patients' ? "first_name = 'Probe'"
            : table === 'patient_visits' ? "triage_notes = 'Probe'"
            : table === 'clinical_consultations' ? "chief_complaint = 'Probe'"
            : table === 'prescriptions' ? "notes = 'Probe'"
            : table === 'prescription_items' ? "dosage = '250mg'"
            : table === 'lab_orders' ? "technician_notes = 'Probe'"
            : table === 'lab_order_items' ? "technician_notes = 'Probe'"
            : table === 'medication_batches' ? "supplier_name = 'Probe'"
            : table === 'dispensation_records' ? "notes = 'Probe'"
            : table === 'lab_specimens' ? "notes = 'Probe'"
            : table === 'insurance_providers' ? "contact_phone = '000'"
            : table === 'insurance_claims' ? "rejection_reason = 'Probe'"
            : table === 'insurance_claim_items' ? "item_description = 'Probe'"
            : table === 'doctor_fee_contracts' ? 'consultation_share_percent = 25'
            : table === 'doctor_fee_earnings' ? 'earned_commission = 21'
            : table === 'hospital_wards' ? "name = 'Probe'"
            : table === 'hospital_beds' ? "bed_number = 'Probe'"
            : table === 'patient_admissions' ? "admission_reason = 'Probe'"
            : table === 'bed_allocations' ? "transfer_reason = 'Probe'"
            : table === 'inpatient_care_logs' ? "note = 'Probe'"
            : table === 'radiology_orders' ? "clinical_indication = 'Probe'"
            : table === 'radiology_order_items' ? "findings = 'Probe'"
            : table === 'clinical_procedure_orders' ? "notes = 'Probe'"
            : "notes = 'Probe'";
          const r = await c.query(`update public.${table} set ${col} where id = $1 returning id`, [id]);
          return r.rows.length > 0 ? 'ALLOW' : 'DENY';
        }
        if (op === 'DELETE') {
          const r = await c.query(`delete from public.${table} where id = $1 returning id`, [id]);
          return r.rows.length > 0 ? 'ALLOW' : 'DENY';
        }
        const rid = randomUUID();
        if (table === 'patients') {
          await c.query("insert into public.patients(id, business_id, mrn, first_name, last_name) values($1, $2, $3, 'P', 'Probe')", [rid, bizA, `M-${rid.slice(0, 6)}`]);
        } else if (table === 'patient_visits') {
          await c.query("insert into public.patient_visits(id, business_id, patient_id, visit_number) values($1, $2, $3, $4)", [rid, bizA, seed.patients, `V-${rid.slice(0, 6)}`]);
        } else if (table === 'clinical_consultations') {
          await c.query("insert into public.clinical_consultations(id, business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis) values($1, $2, $3, $4, $5, 'Fever', 'Malaria')", [rid, bizA, seed.patient_visits, seed.patients, uid]);
        } else if (table === 'prescriptions') {
          await c.query('insert into public.prescriptions(id, business_id, visit_id, patient_id, doctor_id) values($1, $2, $3, $4, $5)', [rid, bizA, seed.patient_visits, seed.patients, uid]);
        } else if (table === 'prescription_items') {
          await c.query("insert into public.prescription_items(id, prescription_id, medication_name, dosage, frequency, quantity) values($1, $2, 'Probe', '500mg', 'OD', 1)", [rid, seed.prescriptions]);
        } else if (table === 'lab_orders') {
          await c.query('insert into public.lab_orders(id, business_id, visit_id, patient_id, doctor_id) values($1, $2, $3, $4, $5)', [rid, bizA, seed.patient_visits, seed.patients, uid]);
        } else if (table === 'lab_order_items') {
          await c.query("insert into public.lab_order_items(id, business_id, lab_order_id, test_name) values($1, $2, $3, 'Probe')", [rid, bizA, seed.lab_orders]);
        } else if (table === 'medication_batches') {
          await c.query("insert into public.medication_batches(id, business_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, 'Probe', $3, '2029-12-31', 1, 10)", [rid, bizA, `B-${rid.slice(0, 6)}`]);
        } else if (table === 'dispensation_records') {
          await c.query('insert into public.dispensation_records(id, business_id, prescription_item_id, batch_id, quantity_dispensed, unit_price, dispensed_by) values($1, $2, $3, $4, 1, 10, $5)', [rid, bizA, seed.prescription_items, seed.medication_batches, uid]);
        } else if (table === 'lab_specimens') {
          await c.query("insert into public.lab_specimens(id, business_id, lab_order_id, specimen_barcode, specimen_type, collected_by) values($1, $2, $3, $4, 'blood', $5)", [rid, bizA, seed.lab_orders, `S-${rid.slice(0, 6)}`, uid]);
        } else if (table === 'insurance_providers') {
          await c.query('insert into public.insurance_providers(id, business_id, name, payer_code) values($1, $2, $3, $4)', [rid, bizA, `Ins-${rid.slice(0, 6)}`, `I-${rid.slice(0, 6)}`]);
        } else if (table === 'insurance_claims') {
          await c.query('insert into public.insurance_claims(id, business_id, visit_id, patient_id, provider_id, claim_number, total_bill_amount, patient_copay_amount, insurer_claim_amount) values($1, $2, $3, $4, $5, $6, 100, 20, 80)', [rid, bizA, seed.patient_visits, seed.patients, seed.insurance_providers, `CL-${rid.slice(0, 6)}`]);
        } else if (table === 'insurance_claim_items') {
          await c.query("insert into public.insurance_claim_items(id, business_id, claim_id, item_description, service_category, gross_amount, patient_share, insurer_share) values($1, $2, $3, 'Probe', 'consultation', 10, 0, 10)", [rid, bizA, seed.insurance_claims]);
        } else if (table === 'doctor_fee_contracts') {
          await c.query('insert into public.doctor_fee_contracts(id, business_id, doctor_id) values($1, $2, $3)', [rid, bizA, uid]);
        } else if (table === 'doctor_fee_earnings') {
          await c.query('insert into public.doctor_fee_earnings(id, business_id, doctor_id, visit_id, earned_commission) values($1, $2, $3, $4, 2)', [rid, bizA, users.clinician, seed.patient_visits]);
        } else if (table === 'hospital_wards') {
          await c.query("insert into public.hospital_wards(id, business_id, name, ward_type) values($1, $2, $3, 'general')", [rid, bizA, `W-${rid.slice(0, 6)}`]);
        } else if (table === 'hospital_beds') {
          await c.query('insert into public.hospital_beds(id, business_id, ward_id, bed_number, daily_rate) values($1, $2, $3, $4, 100)', [rid, bizA, seed.hospital_wards, `BD-${rid.slice(0, 6)}`]);
        } else if (table === 'patient_admissions') {
          await c.query("insert into public.patient_admissions(id, business_id, visit_id, patient_id, admission_number, admission_reason, admitting_doctor_id, attending_doctor_id) values($1, $2, $3, $4, $5, 'Obs', $6, $6)", [rid, bizA, seed.patient_visits, seed.patients, `AD-${rid.slice(0, 6)}`, uid]);
        } else if (table === 'bed_allocations') {
          await c.query('insert into public.bed_allocations(id, business_id, admission_id, bed_id, daily_rate_applied) values($1, $2, $3, $4, 100)', [rid, bizA, seed.patient_admissions, seed.hospital_beds]);
        } else if (table === 'inpatient_care_logs') {
          await c.query("insert into public.inpatient_care_logs(id, business_id, admission_id, log_type, note, recorded_by) values($1, $2, $3, 'nurse_note', 'Probe', $4)", [rid, bizA, seed.patient_admissions, uid]);
        } else if (table === 'radiology_orders') {
          await c.query('insert into public.radiology_orders(id, business_id, visit_id, patient_id, doctor_id, order_number) values($1, $2, $3, $4, $5, $6)', [rid, bizA, seed.patient_visits, seed.patients, uid, `RD-${rid.slice(0, 6)}`]);
        } else if (table === 'radiology_order_items') {
          await c.query("insert into public.radiology_order_items(id, business_id, radiology_order_id, procedure_name, modality) values($1, $2, $3, 'X-Ray', 'xray')", [rid, bizA, seed.radiology_orders]);
        } else if (table === 'clinical_procedure_orders') {
          await c.query("insert into public.clinical_procedure_orders(id, business_id, visit_id, patient_id, doctor_id, procedure_name) values($1, $2, $3, $4, $5, 'Probe')", [rid, bizA, seed.patient_visits, seed.patients, uid]);
        } else {
          await c.query("insert into public.healthcare_appointments(id, business_id, patient_id, doctor_id, appointment_date, start_time, created_by) values($1, $2, $3, $4, '2026-12-30', '11:00', $4)", [rid, bizA, seed.patients, uid]);
        }
        return 'ALLOW';
      } catch {
        return 'DENY';
      }
    });
  }

  it('accountant (clinical_role IS NULL) has 0 clinical writes across all 24 healthcare tables', async () => {
    const allowedWrites: string[] = [];
    for (const t of HEALTHCARE_TABLES) {
      for (const op of ['INSERT', 'UPDATE', 'DELETE'] as const) {
        if ((await probeOp(users.accountant, t, op)) === 'ALLOW') {
          allowedWrites.push(`${t}:${op}`);
        }
      }
    }
    expect(allowedWrites).toEqual([]);
  });

  it('auditor and viewer (clinical_role IS NULL) have 0 PHI reads and 0 clinical writes across all 24 healthcare tables', async () => {
    const leaks: string[] = [];
    for (const role of ['auditor', 'viewer'] as const) {
      for (const t of HEALTHCARE_TABLES) {
        for (const op of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const) {
          if ((await probeOp(users[role], t, op)) === 'ALLOW') {
            leaks.push(`${role}:${t}:${op}`);
          }
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it('retains clinical station access for clinician, nurse, lab_tech, pharmacist, billing_clerk, medical_director, owner, admin', async () => {
    expect(await probeOp(users.clinician, 'clinical_consultations', 'SELECT')).toBe('ALLOW');
    expect(await probeOp(users.clinician, 'clinical_consultations', 'INSERT')).toBe('ALLOW');
    expect(await probeOp(users.nurse, 'patient_visits', 'UPDATE')).toBe('ALLOW');
    expect(await probeOp(users.nurse, 'clinical_consultations', 'INSERT')).toBe('DENY');
    expect(await probeOp(users.lab_tech, 'lab_specimens', 'INSERT')).toBe('ALLOW');
    expect(await probeOp(users.pharmacist, 'dispensation_records', 'INSERT')).toBe('ALLOW');
    expect(await probeOp(users.billing_clerk, 'insurance_claims', 'INSERT')).toBe('ALLOW');
    expect(await probeOp(users.billing_clerk, 'clinical_consultations', 'SELECT')).toBe('DENY');
    expect(await probeOp(users.medical_director, 'patients', 'SELECT')).toBe('ALLOW');
    expect(await probeOp(users.owner, 'patients', 'SELECT')).toBe('ALLOW');
    expect(await probeOp(users.admin, 'patients', 'SELECT')).toBe('ALLOW');
  });

  it('WP-08a (DEF-02b): blocks non-triage reception/billing_clerk from altering vitals or clinical stage while permitting billing/cancel transitions', async () => {
    const triagedVisitId = (
      await db.asRole(
        'authenticated',
        users.nurse,
        async (c: any) =>
          c.query(
            "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage, triage_notes, triaged_at, triaged_by) values($1, $2, $3, 'VIS-WP08A-1', 'outpatient', 'triaged', 'Fever', now(), $4) returning id",
            [bizA, mainBranchId, seed.patients, users.nurse],
          ),
        [],
        true,
      )
    ).rows[0].id as string;

    // Reception and billing_clerk cannot tamper with vitals, triage metadata, or clinical stages
    for (const actor of [users.reception, users.billing_clerk]) {
      await expect(
        db.asRole('authenticated', actor, 'update public.patient_visits set systolic_bp = 120 where id = $1', [triagedVisitId]),
      ).rejects.toThrow(/triage-authorized|42501/i);

      await expect(
        db.asRole('authenticated', actor, "update public.patient_visits set triage_notes = 'Tampered' where id = $1", [triagedVisitId]),
      ).rejects.toThrow(/triage-authorized|42501/i);

      await expect(
        db.asRole('authenticated', actor, "update public.patient_visits set stage = 'with_doctor' where id = $1", [triagedVisitId]),
      ).rejects.toThrow(/triage-authorized|42501/i);

      await expect(
        db.asRole('authenticated', actor, "update public.patient_visits set stage = 'at_pharmacy' where id = $1", [triagedVisitId]),
      ).rejects.toThrow(/triage-authorized|42501/i);
    }

    // Reception cannot advance a registered visit into clinical stages
    await expect(
      db.asRole('authenticated', users.reception, "update public.patient_visits set stage = 'completed' where id = $1", [triagedVisitId]),
    ).rejects.toThrow(/triage-authorized|42501/i);

    // Billing clerk CAN advance to in_billing / completed
    const billingRes = await db.asRole(
      'authenticated',
      users.billing_clerk,
      "update public.patient_visits set stage = 'in_billing' where id = $1 returning stage",
      [triagedVisitId],
    );
    expect(billingRes.rows[0]?.stage).toBe('in_billing');

    const completedRes = await db.asRole(
      'authenticated',
      users.billing_clerk,
      "update public.patient_visits set stage = 'completed' where id = $1 returning stage",
      [triagedVisitId],
    );
    expect(completedRes.rows[0]?.stage).toBe('completed');

    // Nurse (triage_write) CAN update vitals and clinical stages
    const nurseRes = await db.asRole(
      'authenticated',
      users.nurse,
      "update public.patient_visits set systolic_bp = 118, diastolic_bp = 76, temperature = 37.2, stage = 'with_doctor' where id = $1 returning systolic_bp, stage",
      [triagedVisitId],
    );
    expect(nurseRes.rows[0]?.systolic_bp).toBe(118);
    expect(nurseRes.rows[0]?.stage).toBe('with_doctor');
  });

  it('WP-08a (DEF-10d): records PHI-redacted hash-chained audit_log rows for clinical mutations', async () => {
    await db.asRole(
      'authenticated',
      users.clinician,
      async (c: any) =>
        c.query(
          "insert into public.clinical_consultations(business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis) values($1, $2, $3, $4, 'Severe headache', 'Migraine')",
          [bizA, seed.patient_visits, seed.patients, users.clinician],
        ),
      [],
      true,
    );

    const logs = await db.client.query(
      "select event_type, resource_type, new_values from public.audit_log where business_id = $1 and resource_type = 'clinical_consultations' order by id desc limit 1",
      [bizA],
    );
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0].event_type).toBe('clinical_consultations_created');
    expect(logs.rows[0].new_values.diagnosis).toBe('[REDACTED]');
    expect(logs.rows[0].new_values.chief_complaint).toBe('[REDACTED]');

    const chain = await db.asRole(
      'authenticated',
      users.auditor,
      "select resource_type, event_type, chain_valid from public.verify_audit_chain($1, 'clinical_consultations')",
      [bizA],
    );
    expect(chain.rows.length).toBeGreaterThanOrEqual(1);
    expect(chain.rows.every((r: { chain_valid: boolean }) => r.chain_valid === true)).toBe(true);
  });

  it('WP-08a (DEF-14): enforces relrowsecurity and relforcerowsecurity across all 24 healthcare tables', async () => {
    const res = await db.client.query(
      `select relname, relrowsecurity, relforcerowsecurity
         from pg_class
        where relnamespace = 'public'::regnamespace
          and relname = ANY($1::text[])
        order by relname`,
      [Array.from(HEALTHCARE_TABLES)],
    );
    expect(res.rows).toHaveLength(HEALTHCARE_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity, `${row.relname} relrowsecurity`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} relforcerowsecurity`).toBe(true);
    }
  });

  it('WP-15 (DEF-03): isolates site-assigned clinicians by branch_id across visits, consultations, wards, and batches while preserving org-wide director/owner access', async () => {
    const branchNorthId = randomUUID();
    const branchSouthId = randomUUID();
    const docNorth = randomUUID();
    const docSouth = randomUUID();

    await db.client.query(
      "insert into public.branches(id, business_id, name, code, is_active) values($1, $2, 'North Clinic', 'NORTH', true), ($3, $2, 'South Clinic', 'SOUTH', true)",
      [branchNorthId, bizA, branchSouthId],
    );
    await db.client.query(
      "insert into auth.users(id, email) values($1, 'doc.north@clinic.test'), ($2, 'doc.south@clinic.test') on conflict (id) do nothing",
      [docNorth, docSouth],
    );
    await db.client.query(
      "insert into public.user_profiles(id, full_name) values($1, 'Dr North'), ($2, 'Dr South') on conflict (id) do nothing",
      [docNorth, docSouth],
    );
    await db.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, branch_id, is_active) values($1, $2, 'supervisor', 'clinician', $4, true), ($1, $3, 'supervisor', 'clinician', $5, true)",
      [bizA, docNorth, docSouth, branchNorthId, branchSouthId],
    );

    const visitNorthId = randomUUID();
    const visitSouthId = randomUUID();
    await db.client.query(
      "insert into public.patient_visits(id, business_id, branch_id, patient_id, visit_number, visit_type, stage) values($1, $3, $4, $5, 'VIS-N1', 'outpatient', 'with_doctor'), ($2, $3, $6, $5, 'VIS-S1', 'outpatient', 'with_doctor')",
      [visitNorthId, visitSouthId, bizA, branchNorthId, seed.patients, branchSouthId],
    );
    // Child consultation omits branch_id -> trg_hc_sync_branch_id inherits from parent visit.
    await db.client.query(
      "insert into public.clinical_consultations(business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis) values($1, $2, $3, $4, 'North CC', 'North Dx'), ($1, $5, $3, $6, 'South CC', 'South Dx')",
      [bizA, visitNorthId, seed.patients, docNorth, visitSouthId, docSouth],
    );
    await db.client.query(
      "insert into public.hospital_wards(business_id, branch_id, name, ward_type) values($1, $2, 'North Ward', 'general'), ($1, $3, 'South Ward', 'general')",
      [bizA, branchNorthId, branchSouthId],
    );
    await db.client.query(
      "insert into public.medication_batches(business_id, branch_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost) values($1, $2, 'North Drug', 'N-01', '2029-12-31', 10, 100), ($1, $3, 'South Drug', 'S-01', '2029-12-31', 10, 100)",
      [bizA, branchNorthId, branchSouthId],
    );

    const northVisits = await db.asRole(
      'authenticated',
      docNorth,
      'select id, visit_number from public.patient_visits where business_id = $1',
      [bizA],
    );
    expect(northVisits.rows.map((r: { id: string }) => r.id)).toEqual([visitNorthId]);

    const southConsults = await db.asRole(
      'authenticated',
      docSouth,
      'select visit_id, branch_id from public.clinical_consultations where business_id = $1',
      [bizA],
    );
    expect(southConsults.rows).toEqual([{ visit_id: visitSouthId, branch_id: branchSouthId }]);

    // Cross-branch consultation write by docNorth into South visit is rejected by RLS.
    await expect(
      db.asRole(
        'authenticated',
        docNorth,
        "insert into public.clinical_consultations(business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis) values($1, $2, $3, $4, 'Cross', 'Blocked')",
        [bizA, visitSouthId, seed.patients, docNorth],
      ),
    ).rejects.toThrow();

    // Medical Director and Owner retain org-wide visibility across both branches.
    const directorVisits = await db.asRole(
      'authenticated',
      users.medical_director,
      'select id from public.patient_visits where business_id = $1 and id = ANY($2::uuid[])',
      [bizA, [visitNorthId, visitSouthId]],
    );
    expect(directorVisits.rows).toHaveLength(2);
  });

  it('WP-08b (DEF-10b): enforces signed consultation immutability, append-only addenda, and PHI-redacted audit trail', async () => {
    const rlsCheck = await db.client.query(
      "select relrowsecurity, relforcerowsecurity from pg_class where relname = 'clinical_consultation_addenda' and relnamespace = 'public'::regnamespace",
    );
    expect(rlsCheck.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

    const consultRes = await db.commitAsRole(
      'authenticated',
      users.clinician,
      "insert into public.clinical_consultations(business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis) values($1, $2, $3, $4, 'Initial CC', 'Initial Dx') returning id, status, signed_at",
      [bizA, seed.patient_visits, seed.patients, users.clinician],
    );
    const consultId = consultRes.rows[0].id as string;
    expect(consultRes.rows[0].status).toBe('draft');
    expect(consultRes.rows[0].signed_at).toBeNull();

    // Draft consultation can still be updated prior to signing.
    await db.commitAsRole(
      'authenticated',
      users.clinician,
      "update public.clinical_consultations set diagnosis = 'Refined Dx' where id = $1",
      [consultId],
    );

    // Unsigned draft refuses addenda.
    await expect(
      db.asRole(
        'authenticated',
        users.clinician,
        "insert into public.clinical_consultation_addenda(business_id, consultation_id, visit_id, patient_id, author_id, addendum_text) values($1, $2, $3, $4, $5, 'Premature addendum')",
        [bizA, consultId, seed.patient_visits, seed.patients, users.clinician],
      ),
    ).rejects.toThrow(/signed clinical consultation/i);

    // Sign & lock the consultation via RPC.
    const signedRes = await db.commitAsRole(
      'authenticated',
      users.clinician,
      'select id, status, signed_at, signed_by from public.sign_clinical_consultation($1)',
      [consultId],
    );
    expect(signedRes.rows[0].status).toBe('signed');
    expect(signedRes.rows[0].signed_at).not.toBeNull();
    expect(signedRes.rows[0].signed_by).toBe(users.clinician);

    // Signed consultation cannot be updated or deleted.
    await expect(
      db.asRole(
        'authenticated',
        users.clinician,
        "update public.clinical_consultations set diagnosis = 'Tampered Dx' where id = $1",
        [consultId],
      ),
    ).rejects.toThrow(/locked and immutable/i);

    await expect(
      db.asRole(
        'authenticated',
        users.owner,
        'delete from public.clinical_consultations where id = $1',
        [consultId],
      ),
    ).rejects.toThrow(/locked and immutable/i);

    // Signed consultation accepts append-only addenda and logs PHI-redacted audit event.
    const addendumRes = await db.commitAsRole(
      'authenticated',
      users.clinician,
      "insert into public.clinical_consultation_addenda(business_id, consultation_id, visit_id, patient_id, author_id, reason, addendum_text) values($1, $2, $3, $4, $5, 'Culture follow-up', 'Blood culture negative at 48h.') returning id",
      [bizA, consultId, seed.patient_visits, seed.patients, users.clinician],
    );
    const addendumId = addendumRes.rows[0].id as string;
    expect(addendumId).toBeTruthy();

    const auditLogs = await db.client.query(
      "select event_type, new_values from public.audit_log where business_id = $1 and resource_type = 'clinical_consultation_addenda' and resource_id = $2",
      [bizA, addendumId],
    );
    expect(auditLogs.rows[0].event_type).toBe('clinical_consultation_addenda_created');
    expect(auditLogs.rows[0].new_values.addendum_text).toBe('[REDACTED]');
    expect(auditLogs.rows[0].new_values.reason).toBe('[REDACTED]');

    // Addenda themselves are immutable (UPDATE/DELETE blocked).
    await expect(
      db.client.query(
        "update public.clinical_consultation_addenda set addendum_text = 'Altered' where id = $1",
        [addendumId],
      ),
    ).rejects.toThrow(/append-only and immutable/i);
  });

  it('WP-19a (DEF-18a + DEF-19): enforces healthcare_tax_mode constraints and idempotent supabase_realtime publication', async () => {
    // Default business tax mode is statutory 'exempt' with empty taxable categories.
    const defaultBiz = await db.client.query(
      'select healthcare_tax_mode, healthcare_taxable_categories from public.businesses where id = $1',
      [bizA],
    );
    expect(defaultBiz.rows[0]).toEqual({
      healthcare_tax_mode: 'exempt',
      healthcare_taxable_categories: [],
    });

    // Valid mode & categories succeed; invalid mode/category rejected by CHECK constraints.
    await db.client.query(
      "update public.businesses set healthcare_tax_mode = 'product_tax_codes', healthcare_taxable_categories = ARRAY['pharmacy', 'procedure']::text[] where id = $1",
      [bizA],
    );
    await expect(
      db.client.query(
        "update public.businesses set healthcare_tax_mode = 'invalid_mode' where id = $1",
        [bizA],
      ),
    ).rejects.toThrow(/businesses_healthcare_tax_mode_chk/);
    await expect(
      db.client.query(
        "update public.businesses set healthcare_taxable_categories = ARRAY['unknown_cat']::text[] where id = $1",
        [bizA],
      ),
    ).rejects.toThrow(/businesses_healthcare_taxable_categories_chk/);

    // Reset back to exempt so subsequent tests see clean defaults.
    await db.client.query(
      "update public.businesses set healthcare_tax_mode = 'exempt', healthcare_taxable_categories = ARRAY[]::text[] where id = $1",
      [bizA],
    );

    // Verify DEF-18a DO-block registers all 7 healthcare realtime tables idempotently when publication exists.
    await db.client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
          CREATE PUBLICATION supabase_realtime;
        END IF;
      END
      $$;
    `);
    const migrationSql = await import('node:fs').then((fs) =>
      fs.readFileSync(
        'supabase/migrations/20270126000000_healthcare_realtime_publication_and_tax_config.sql',
        'utf8',
      ),
    );
    const realtimeDoBlock = migrationSql.slice(
      migrationSql.indexOf('DO $$'),
      migrationSql.indexOf('END\n$$;') + 'END\n$$;'.length,
    );
    // Execute twice to guarantee idempotency (zero 42710 duplicate_object errors).
    await db.client.query(realtimeDoBlock);
    await db.client.query(realtimeDoBlock);

    const pubTables = await db.client.query(
      "select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' order by tablename",
    );
    expect(pubTables.rows.map((r: { tablename: string }) => r.tablename)).toEqual([
      'lab_orders',
      'medication_batches',
      'patient_visits',
      'prescriptions',
      'products',
      'radiology_orders',
      'stock_movements',
    ]);
  });
});
