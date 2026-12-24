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
  let mainLocationId: string;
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
    mainLocationId = await q1(
      "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'WP04 Pharmacy Store',false,true) returning id",
      [bizA, mainBranchId],
    );

    const deptId = await q1("insert into public.departments(business_id, name, code, is_active) values($1, 'OPD', 'OPD', true) returning id", [bizA]);
    const prodId = await q1(
      "insert into public.products(business_id, name, sku, sale_price, purchase_price, cost_price, currency, product_type, healthcare_item_type, is_dispensable, track_inventory, sales_tax_code, purchase_tax_code) values($1, 'Amox', 'AMX', 30, 15, 15, 'MWK', 'product', 'drug', true, true, 'none', 'none') returning id",
      [bizA],
    );
    seed.medication_batches = await q1(
      "insert into public.medication_batches(business_id, branch_id, location_id, product_id, medication_name, batch_number, expiry_date, quantity_on_hand, unit_cost, received_date) values($1, $2, $3, $4, 'Amox', 'B1', $5, 10, 15, $6) returning id",
      [bizA, mainBranchId, mainLocationId, prodId, expiry, day],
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
    // Clinical mutations are exposed through station commands rather than raw table writes.
    expect(await probeOp(users.nurse, 'patient_visits', 'UPDATE')).toBe('DENY');
    expect(await probeOp(users.nurse, 'clinical_consultations', 'INSERT')).toBe('DENY');
    expect(await probeOp(users.lab_tech, 'lab_specimens', 'INSERT')).toBe('DENY');
    expect(await probeOp(users.pharmacist, 'dispensation_records', 'INSERT')).toBe('DENY');
    expect(await probeOp(users.pharmacist, 'dispensation_records', 'UPDATE')).toBe('DENY');
    expect(await probeOp(users.pharmacist, 'dispensation_records', 'DELETE')).toBe('DENY');
    expect(await probeOp(users.billing_clerk, 'insurance_claims', 'INSERT')).toBe('DENY');
    expect(await probeOp(users.billing_clerk, 'clinical_consultations', 'SELECT')).toBe('DENY');
    expect(await probeOp(users.medical_director, 'patients', 'SELECT')).toBe('ALLOW');
    expect(await probeOp(users.owner, 'patients', 'SELECT')).toBe('ALLOW');
    expect(await probeOp(users.admin, 'patients', 'SELECT')).toBe('ALLOW');
  });

  it('WP-08a (DEF-02b): routes triage and lifecycle writes through commands and blocks unauthorized direct updates', async () => {
    const triagedVisitId = (
      await db.client.query(
        "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, $3, 'VIS-WP08A-1', 'outpatient', 'registered', current_date) returning id",
        [bizA, mainBranchId, seed.patients],
      )
    ).rows[0].id as string;

    // The API cannot bypass the triage and stage commands, even for roles with station access.
    for (const actor of [users.reception, users.billing_clerk, users.nurse]) {
      await expect(
        db.asRole('authenticated', actor, 'update public.patient_visits set systolic_bp = 120 where id = $1', [triagedVisitId]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        db.asRole('authenticated', actor, "update public.patient_visits set stage = 'with_doctor' where id = $1", [triagedVisitId]),
      ).rejects.toMatchObject({ code: '42501' });
    }

    const triage = await db.commitAsRole('authenticated', users.nurse, async (c: any) =>
      c.query(
        'select public.record_healthcare_triage($1,$2,$3,$4::jsonb,$5,$6) as visit',
        [bizA, triagedVisitId, 'urgent', JSON.stringify({ systolic_bp: 118, diastolic_bp: 76, temperature: 37.2 }), 'Fever', users.nurse],
      ),
    );
    expect(triage.rows[0].visit.stage).toBe('triaged');
    expect(triage.rows[0].visit.systolic_bp).toBe(118);

    const withDoctor = await db.commitAsRole('authenticated', users.clinician,
      'select public.advance_healthcare_visit_stage($1,$2,$3) as visit', [bizA, triagedVisitId, 'with_doctor']);
    expect(withDoctor.rows[0].visit.stage).toBe('with_doctor');

    const inBilling = await db.commitAsRole('authenticated', users.billing_clerk,
      'select public.advance_healthcare_visit_stage($1,$2,$3) as visit', [bizA, triagedVisitId, 'in_billing']);
    expect(inBilling.rows[0].visit.stage).toBe('in_billing');

    // Billing cannot close a visit until linked invoices have been finalized and settled.
    await expect(
      db.asRole('authenticated', users.billing_clerk,
        'select public.advance_healthcare_visit_stage($1,$2,$3)', [bizA, triagedVisitId, 'completed']),
    ).rejects.toMatchObject({ code: '23514' });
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

  it('DEF-HEALTHCARE-DELETE: patient and visit hard deletes fail without cascading away linked clinical records', async () => {
    const visitBefore = await db.client.query(
      'select id, patient_id from public.patient_visits where id=$1 and business_id=$2',
      [seed.patient_visits, bizA],
    );
    const patientBefore = await db.client.query(
      'select id from public.patients where id=$1 and business_id=$2',
      [seed.patients, bizA],
    );
    expect(visitBefore.rows).toHaveLength(1);
    expect(patientBefore.rows).toHaveLength(1);

    await expect(db.client.query(
      'delete from public.patient_visits where id=$1 and business_id=$2',
      [seed.patient_visits, bizA],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.client.query(
      'delete from public.patients where id=$1 and business_id=$2',
      [seed.patients, bizA],
    )).rejects.toMatchObject({ code: '42501' });

    expect((await db.client.query(
      'select count(*)::int as count from public.patient_visits where id=$1 and patient_id=$2',
      [seed.patient_visits, seed.patients],
    )).rows[0].count).toBe(1);
    expect((await db.client.query(
      'select count(*)::int as count from public.lab_orders where visit_id=$1',
      [seed.patient_visits],
    )).rows[0].count).toBe(1);
  });

  it('DEF-HEALTHCARE-HISTORY: retains branch history and refuses implicit patient or visit transfer', async () => {
    const destinationBranchId = (await db.client.query(
      "insert into public.branches(business_id,name,code,is_active) values($1,'Transfer destination','TRANSFER',true) returning id",
      [bizA],
    )).rows[0].id as string;
    const patientId = (await db.client.query(
      "insert into public.patients(business_id,branch_id,mrn,first_name,last_name) values($1,$2,$3,'Transfer','Patient') returning id",
      [bizA, mainBranchId, `MRN-TRANSFER-${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;
    const visitId = (await db.client.query(
      "insert into public.patient_visits(business_id,branch_id,patient_id,visit_number,visit_type,stage) values($1,$2,$3,$4,'outpatient','registered') returning id",
      [bizA, mainBranchId, patientId, `VIS-TRANSFER-${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;

    await expect(db.commitAsRole('authenticated', users.owner,
      'select public.save_healthcare_patient($1,$2,$3,$4::jsonb)',
      [bizA, patientId, destinationBranchId, JSON.stringify({ first_name: 'Transfer', last_name: 'Patient' })],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.client.query(
      'update public.patient_visits set branch_id=$2 where id=$1', [visitId, destinationBranchId],
    )).rejects.toMatchObject({ code: '42501' });

    expect((await db.client.query(
      'select branch_id from public.patients where id=$1', [patientId],
    )).rows[0].branch_id).toBe(mainBranchId);
    expect((await db.client.query(
      'select branch_id from public.patient_visits where id=$1', [visitId],
    )).rows[0].branch_id).toBe(mainBranchId);
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.patient_visits where patient_id=$1 and branch_id=$2',
      [patientId, mainBranchId],
    )).rows[0].count)).toBe(1);
  });

  it('DEF-HEALTHCARE-CATALOGUE: pharmacist/director command rights and admin-only deactivation cannot be bypassed by table writes', async () => {
    const existingDrug = (await db.client.query(
      "select id, name from public.products where business_id=$1 and healthcare_item_type='drug' and sku='AMX' limit 1",
      [bizA],
    )).rows[0];
    expect(existingDrug).toBeTruthy();
    await db.client.query(
      "update public.businesses set operating_models=ARRAY['HEALTHCARE','RETAIL']::text[] where id=$1",
      [bizA],
    );

    // The migration-only fixture intentionally omits Supabase's default
    // public-table ACLs. Record the effective local table/RPC privileges rather
    // than treating this synthetic grant profile as deployed PostgREST evidence.
    const effectiveAcl = (await db.client.query(`
      select has_table_privilege('authenticated','public.products','INSERT') as auth_insert,
             has_table_privilege('authenticated','public.products','UPDATE') as auth_update,
             has_table_privilege('service_role','public.products','INSERT') as service_insert,
             has_function_privilege('authenticated','public.save_healthcare_catalogue_item(uuid,uuid,jsonb,text)','EXECUTE') as auth_rpc,
             has_function_privilege('service_role','public.save_healthcare_catalogue_item(uuid,uuid,jsonb,text)','EXECUTE') as service_rpc,
             has_function_privilege('anon','public.save_healthcare_catalogue_item(uuid,uuid,jsonb,text)','EXECUTE') as anon_rpc
    `)).rows[0];
    expect(effectiveAcl).toEqual({
      auth_insert: false, auth_update: false, service_insert: false,
      auth_rpc: true, service_rpc: true, anon_rpc: false,
    });

    const stockReclassification = await db.asRole('authenticated', users.pharmacist,
      'select public.save_healthcare_catalogue_item($1,$2,$3::jsonb,$4)',
      [bizA, existingDrug.id, JSON.stringify({
        name: existingDrug.name, healthcare_item_type: 'supply', sale_price: 30,
        purchase_price: 15, track_inventory: true, is_active: true,
      }), 'MWK'],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(stockReclassification.code).toBe('23514');
    expect((await db.client.query('select healthcare_item_type from public.products where id=$1', [existingDrug.id])).rows[0].healthcare_item_type).toBe('drug');

    const rawUpdate = await db.asRole('authenticated', users.pharmacist,
      "update public.products set name='Direct bypass attempt' where id=$1 returning id", [existingDrug.id]
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawUpdate.code === '42501' || rawUpdate.rowCount === 0).toBe(true);
    expect((await db.client.query('select name from public.products where id=$1', [existingDrug.id])).rows[0].name).toBe(existingDrug.name);

    const payload = (name: string) => JSON.stringify({
      name, healthcare_item_type: 'supply', sku: 'WP04-CLINIC-GLOVE', unit_of_measure: 'box',
      sale_price: 120, purchase_price: 80, track_inventory: true, is_active: true,
    });
    const created = await db.commitAsRole('authenticated', users.pharmacist,
      'select public.save_healthcare_catalogue_item($1,NULL::uuid,$2::jsonb,$3) as item',
      [bizA, payload('Clinical gloves'), 'MWK']);
    const itemId = created.rows[0].item.id as string;
    expect(created.rows[0].item.healthcare_item_type).toBe('supply');

    const updated = await db.commitAsRole('authenticated', users.medical_director,
      'select public.save_healthcare_catalogue_item($1,$2,$3::jsonb,$4) as item',
      [bizA, itemId, payload('Clinical gloves - revised'), 'MWK']);
    expect(updated.rows[0].item.name).toBe('Clinical gloves - revised');

    const genericProductId = (await db.client.query(
      "insert into public.products(business_id,name,sku,product_type,unit_of_measure,currency,sale_price,cost_price,purchase_price,track_inventory,sales_tax_code,purchase_tax_code) values($1,'Retail-only stock','WP04-RETAIL-ONLY','product','box','MWK',10,4,4,true,'none','none') returning id",
      [bizA],
    )).rows[0].id as string;
    await expect(db.asRole('authenticated', users.pharmacist,
      'select public.save_healthcare_catalogue_item($1,$2,$3::jsonb,$4)',
      [bizA, genericProductId, payload('Retail-only stock'), 'MWK'],
    )).rejects.toMatchObject({ code: 'P0002' });
    const rawGenericConversion = await db.asRole('authenticated', users.pharmacist,
      "update public.products set healthcare_item_type='drug' where id=$1 returning id", [genericProductId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawGenericConversion.code === '42501' || rawGenericConversion.rowCount === 0).toBe(true);
    expect((await db.client.query(
      'select healthcare_item_type from public.products where id=$1', [genericProductId],
    )).rows[0].healthcare_item_type).toBeNull();

    // Reclassification is allowed only while the item has no batch, movement,
    // or non-zero stock history; existing drug history was denied above.
    const reclassified = await db.commitAsRole('authenticated', users.pharmacist,
      'select public.save_healthcare_catalogue_item($1,$2,$3::jsonb,$4) as item',
      [bizA, itemId, JSON.stringify({
        name: 'Clinical gloves - service', healthcare_item_type: 'service',
        sale_price: 120, purchase_price: 80, is_active: true,
      }), 'MWK']);
    expect(reclassified.rows[0].item.healthcare_item_type).toBe('service');
    expect(reclassified.rows[0].item.product_type).toBe('service');

    for (const actor of [users.pharmacist, users.medical_director]) {
      await expect(db.asRole('authenticated', actor,
        'select public.deactivate_healthcare_catalogue_item($1,$2)', [bizA, itemId]
      )).rejects.toMatchObject({ code: '42501' });
    }
    const rawDelete = await db.asRole('authenticated', users.admin,
      'delete from public.products where id=$1 returning id', [itemId]
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawDelete.code === '42501' || rawDelete.rowCount === 0).toBe(true);
    expect((await db.client.query('select is_active from public.products where id=$1', [itemId])).rows[0].is_active).toBe(true);

    const deactivated = await db.commitAsRole('authenticated', users.admin,
      'select public.deactivate_healthcare_catalogue_item($1,$2) as item', [bizA, itemId]);
    expect(deactivated.rows[0].item.is_active).toBe(false);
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
    // A legacy branchless patient can have visits at multiple sites; a branch-bound patient cannot.
    const branchlessPatientId = (
      await db.client.query(
        "insert into public.patients(business_id, branch_id, mrn, first_name, last_name) values($1, null, 'MRN-WP15-BRANCHLESS', 'Branchless', 'Patient') returning id",
        [bizA],
      )
    ).rows[0].id as string;

    const visitNorthId = randomUUID();
    const visitSouthId = randomUUID();
    await db.client.query(
      "insert into public.patient_visits(id, business_id, branch_id, patient_id, visit_number, visit_type, stage) values($1, $3, $4, $5, 'VIS-N1', 'outpatient', 'with_doctor'), ($2, $3, $6, $5, 'VIS-S1', 'outpatient', 'with_doctor')",
      [visitNorthId, visitSouthId, bizA, branchNorthId, branchlessPatientId, branchSouthId],
    );
    // Child consultation omits branch_id -> trg_hc_sync_branch_id inherits from parent visit.
    await db.client.query(
      "insert into public.clinical_consultations(business_id, visit_id, patient_id, doctor_id, chief_complaint, diagnosis) values($1, $2, $3, $4, 'North CC', 'North Dx'), ($1, $5, $3, $6, 'South CC', 'South Dx')",
      [bizA, visitNorthId, branchlessPatientId, docNorth, visitSouthId, docSouth],
    );
    await db.client.query(
      "insert into public.hospital_wards(business_id, branch_id, name, ward_type) values($1, $2, 'North Ward', 'general'), ($1, $3, 'South Ward', 'general')",
      [bizA, branchNorthId, branchSouthId],
    );
    const northLocationId = (await db.client.query(
      "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'North Store',true,true) returning id",
      [bizA, branchNorthId],
    )).rows[0].id as string;
    const southLocationId = (await db.client.query(
      "insert into public.inventory_locations(business_id,branch_id,name,is_default,is_active) values($1,$2,'South Store',true,true) returning id",
      [bizA, branchSouthId],
    )).rows[0].id as string;
    await db.client.query(
      "insert into public.medication_batches(business_id,branch_id,location_id,medication_name,batch_number,expiry_date,quantity_on_hand,unit_cost) values($1,$2,$3,'North Drug','N-01','2029-12-31',10,100),($1,$4,$5,'South Drug','S-01','2029-12-31',10,100)",
      [bizA, branchNorthId, northLocationId, branchSouthId, southLocationId],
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
        [bizA, visitSouthId, branchlessPatientId, docNorth],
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

    // A branch-local clinician cannot see or update a branchless patient whose
    // retained history spans sites. An org-wide owner can update demographics
    // without reassigning that patient or either historical visit.
    const branchlessPatientRead = await db.asRole(
      'authenticated', docNorth,
      'select id from public.patients where id=$1', [branchlessPatientId],
    );
    expect(branchlessPatientRead.rows).toHaveLength(0);
    await expect(db.asRole('authenticated', docNorth,
      'select public.save_healthcare_patient($1,$2,NULL,$3::jsonb)',
      [bizA, branchlessPatientId, JSON.stringify({ first_name: 'Legacy', last_name: 'Updated' })],
    )).rejects.toMatchObject({ code: '42501' });

    const branchlessUpdate = await db.commitAsRole('authenticated', users.owner,
      'select public.save_healthcare_patient($1,$2,NULL,$3::jsonb) as patient',
      [bizA, branchlessPatientId, JSON.stringify({ first_name: 'Legacy', last_name: 'Updated' })],
    );
    expect(branchlessUpdate.rows[0].patient).toMatchObject({
      id: branchlessPatientId, branch_id: null, first_name: 'Legacy', last_name: 'Updated',
    });
    const retainedBranchHistory = await db.client.query(
      'select branch_id from public.patient_visits where patient_id=$1 order by branch_id',
      [branchlessPatientId],
    );
    expect(retainedBranchHistory.rows.map((row: { branch_id: string }) => row.branch_id).sort())
      .toEqual([branchNorthId, branchSouthId].sort());

    // A branch-bound patient cannot be attached to a visit at another branch.
    await expect(db.client.query(
      "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage) values($1,$2,$3,'VIS-BRANCH-MISMATCH','outpatient','registered')",
      [bizA, branchNorthId, seed.patients],
    )).rejects.toMatchObject({ code: '42501' });

    // A visit cannot point at a patient owned by a different business, even when
    // both referenced branch and patient IDs are otherwise valid.
    const businessB = (await db.client.query(
      "select public.create_business_with_owner('WP15 Clinic B','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
    )).rows[0].id as string;
    const branchB = (await db.client.query(
      "insert into public.branches(business_id,name,code,is_active) values($1,'Clinic B','B1',true) returning id",
      [businessB],
    )).rows[0].id as string;
    await expect(db.client.query(
      "insert into public.patient_visits(business_id, branch_id, patient_id, visit_number, visit_type, stage) values($1,$2,$3,'VIS-CROSS-BUSINESS','outpatient','registered')",
      [businessB, branchB, seed.patients],
    )).rejects.toMatchObject({ code: '23503' });
  });

  it('DEF-HEALTHCARE-PROCEDURE-RPC: authorized procedure writers use atomic commands, not direct DML, and cannot forge completion attribution', async () => {
    await expect(db.asRole('authenticated', users.clinician,
      "insert into public.clinical_procedure_orders(business_id,branch_id,visit_id,patient_id,doctor_id,procedure_name,unit_price,status) values($1,$2,$3,$4,$5,'Raw procedure',0,'ordered')",
      [bizA, mainBranchId, seed.patient_visits, seed.patients, users.clinician],
    )).rejects.toMatchObject({ code: '42501' });

    const created = await db.commitAsRole('authenticated', users.clinician,
      'select public.create_clinical_procedure_order($1,$2,$3,$4,$5,$6,$7,$8,$9) as procedure_order',
      [bizA, seed.patient_visits, seed.patients, users.clinician,
        'Procedure command coverage', null, 'other', 15, 'Authorized RPC'],
    );
    const procedureId = created.rows[0].procedure_order.id as string;
    expect(created.rows[0].procedure_order.status).toBe('ordered');

    const rawUpdate = await db.asRole('authenticated', users.clinician,
      "update public.clinical_procedure_orders set notes='raw bypass' where id=$1 returning id", [procedureId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }),
      (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawUpdate.code === '42501' || rawUpdate.rowCount === 0).toBe(true);

    await expect(db.asRole('authenticated', users.clinician,
      'select public.complete_clinical_procedure_order($1,$2,$3)',
      [bizA, procedureId, users.owner],
    )).rejects.toMatchObject({ code: '42501' });

    const completed = await db.commitAsRole('authenticated', users.clinician,
      'select public.complete_clinical_procedure_order($1,$2,NULL) as procedure_order',
      [bizA, procedureId],
    );
    expect(completed.rows[0].procedure_order).toMatchObject({
      id: procedureId, status: 'completed', performed_by: users.clinician,
    });
  });

  it('DEF-HEALTHCARE-PRESCRIPTION-RPC: authorized clinicians author prescriptions through commands and cannot forge dispensing state with table writes', async () => {
    const visitId = (await db.client.query(
      'insert into public.patient_visits(business_id,branch_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,$4,\'outpatient\',\'with_doctor\',current_date) returning id',
      [bizA, mainBranchId, seed.patients, `VIS-RX-CMD-${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;

    await expect(db.asRole('authenticated', users.clinician,
      'insert into public.prescriptions(business_id,visit_id,patient_id,doctor_id,status) values($1,$2,$3,$4,\'pending\')',
      [bizA, visitId, seed.patients, users.clinician],
    )).rejects.toMatchObject({ code: '42501' });

    const saved = await db.commitAsRole('authenticated', users.clinician,
      'select public.save_visit_prescription($1,$2,$3,$4,$5,$6::jsonb,NULL) as prescription',
      [bizA, visitId, seed.patients, users.clinician, 'Command-only prescription',
        JSON.stringify([{ medication_name: 'Test medicine', dosage: '1 tablet', frequency: 'once', quantity: 1 }])],
    );
    const prescription = saved.rows[0].prescription;
    const itemId = prescription.items[0].id as string;
    expect(prescription.status).toBe('pending');

    const rawHeaderUpdate = await db.asRole('authenticated', users.clinician,
      "update public.prescriptions set status='dispensed' where id=$1 returning id", [prescription.id],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }),
      (error: any) => ({ rowCount: null, code: error.code }));
    const rawItemUpdate = await db.asRole('authenticated', users.clinician,
      'update public.prescription_items set is_dispensed=true, quantity_dispensed=1 where id=$1 returning id', [itemId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }),
      (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawHeaderUpdate.code === '42501' || rawHeaderUpdate.rowCount === 0).toBe(true);
    expect(rawItemUpdate.code === '42501' || rawItemUpdate.rowCount === 0).toBe(true);
    const persistedDispenseState = (await db.client.query(
      'select p.status,i.is_dispensed,i.quantity_dispensed from public.prescriptions p join public.prescription_items i on i.prescription_id=p.id where p.id=$1',
      [prescription.id],
    )).rows[0];
    expect(persistedDispenseState).toMatchObject({ status: 'pending', is_dispensed: false });
    expect(Number(persistedDispenseState.quantity_dispensed)).toBe(0);
  });

  it('DEF-HEALTHCARE-DISPENSATION-WRITES: denies raw dispense DML but permits only the matching pharmacy journal link', async () => {
    const dispensationId = randomUUID();
    await db.client.query(
      'insert into public.dispensation_records(id,business_id,branch_id,prescription_item_id,batch_id,quantity_dispensed,unit_price,dispensed_by) values($1,$2,$3,$4,$5,1,30,$6)',
      [dispensationId, bizA, mainBranchId, seed.prescription_items, seed.medication_batches, users.pharmacist],
    );
    const accounts = await db.client.query(
      "select id,code from public.accounts where business_id=$1 and code in ('1141','5100') and is_active and not is_group and deleted_at is null",
      [bizA],
    );
    const accountByCode = new Map((accounts.rows as Array<{ id: string; code: string }>).map((row) => [row.code, row.id]));
    expect(accountByCode.has('1141') && accountByCode.has('5100')).toBe(true);
    const journalEntryId = (await db.client.query(
      "select public._ledgr_post_entry_keyed($1,$2,current_date,$3,'dispensation',$4,'MWK',1,$5,NULL,$6::jsonb) as id",
      [bizA, `dispense:${dispensationId}:cogs`, `Dispensation ${dispensationId.slice(0, 8)}`, dispensationId, mainBranchId,
        JSON.stringify([
          { account_id: accountByCode.get('5100'), description: 'Test dispense COGS', is_debit: true, amount: 1, amount_base: 1, branch_id: mainBranchId },
          { account_id: accountByCode.get('1141'), description: 'Test pharmacy inventory', is_debit: false, amount: 1, amount_base: 1, branch_id: mainBranchId },
        ])],
    )).rows[0].id as string;

    await expect(db.asRole('authenticated', users.pharmacist,
      "update public.dispensation_records set notes='forged' where id=$1 returning id", [dispensationId],
    )).rejects.toMatchObject({ code: '42501' });
    const rawDelete = await db.asRole('authenticated', users.pharmacist,
      'delete from public.dispensation_records where id=$1 returning id', [dispensationId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }),
      (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawDelete.code === '42501' || rawDelete.rowCount === 0).toBe(true);
    await expect(db.asRole('service_role', null,
      "update public.dispensation_records set notes='service forged' where id=$1", [dispensationId],
    )).rejects.toMatchObject({ code: '42501' });
    const persistedDispensation = (await db.client.query(
      'select id, journal_entry_id, quantity_dispensed from public.dispensation_records where id=$1', [dispensationId],
    )).rows[0];
    expect(persistedDispensation).toMatchObject({ id: dispensationId, journal_entry_id: null });
    expect(Number(persistedDispensation.quantity_dispensed)).toBe(1);

    const linked = await db.commitAsRole('authenticated', users.pharmacist,
      'update public.dispensation_records set journal_entry_id=$1 where id=$2 and business_id=$3 returning journal_entry_id',
      [journalEntryId, dispensationId, bizA],
    );
    expect(linked.rows[0].journal_entry_id).toBe(journalEntryId);
    await expect(db.asRole('authenticated', users.pharmacist,
      'update public.dispensation_records set journal_entry_id=NULL where id=$1', [dispensationId],
    )).rejects.toMatchObject({ code: '42501' });
  });

  it('DEF-HEALTHCARE-ORDER-STAGE: prevents prescription, lab, and procedure order creation/replacement on closed or admitted visits', async () => {
    const patientId = seed.patients;
    const terminalStages = ['completed', 'cancelled', 'admitted'] as const;
    const terminalVisits: string[] = [];
    for (const stage of terminalStages) {
      const visitId = (await db.client.query(
        'insert into public.patient_visits(business_id,branch_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,$4,$5,$6,current_date) returning id',
        [bizA, mainBranchId, patientId, `VIS-ORDER-${stage}-${randomUUID().slice(0, 8)}`, 'outpatient', stage],
      )).rows[0].id as string;
      terminalVisits.push(visitId);

      await expect(db.asRole('authenticated', users.clinician,
        'select public.save_visit_prescription($1,$2,$3,$4,$5,$6::jsonb,$7)',
        [bizA, visitId, patientId, users.clinician, 'Terminal-order probe',
          JSON.stringify([{ medication_name: 'Test medicine', dosage: '1 tablet', frequency: 'once', quantity: 1 }]), null],
      )).rejects.toMatchObject({ code: '23514' });

      await expect(db.asRole('authenticated', users.clinician,
        'select public.save_visit_lab_order($1,$2,$3,$4,$5,$6::jsonb)',
        [bizA, visitId, patientId, users.clinician, 'Terminal-order probe',
          JSON.stringify([{ test_name: 'Test panel', unit_price: 0 }])],
      )).rejects.toMatchObject({ code: '23514' });

      await expect(db.asRole('authenticated', users.clinician,
        'select public.create_clinical_procedure_order($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [bizA, visitId, patientId, users.clinician, 'Terminal procedure probe', null, 'other', 0, null],
      )).rejects.toMatchObject({ code: '23514' });
    }

    const persistedOrders = await db.client.query(
      `select
         (select count(*)::int from public.prescriptions where visit_id=any($1::uuid[])) as prescriptions,
         (select count(*)::int from public.lab_orders where visit_id=any($1::uuid[])) as lab_orders,
         (select count(*)::int from public.clinical_procedure_orders where visit_id=any($1::uuid[])) as procedures`,
      [terminalVisits],
    );
    expect(persistedOrders.rows[0]).toEqual({ prescriptions: 0, lab_orders: 0, procedures: 0 });
  });

  it('DEF-HEALTHCARE-ORDER-UPDATE-STAGE: blocks terminal-visit replacements and status-changing payload edits while allowing authorized completion', async () => {
    const visitId = (await db.client.query(
      "insert into public.patient_visits(business_id,branch_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,$4,'outpatient','registered',current_date) returning id",
      [bizA, mainBranchId, seed.patients, `VIS-ORDER-UPDATE-${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;

    const prescriptionResult = await db.commitAsRole('authenticated', users.clinician,
      'select public.save_visit_prescription($1,$2,$3,$4,$5,$6::jsonb,NULL) as prescription',
      [bizA, visitId, seed.patients, users.clinician, 'Original prescription',
        JSON.stringify([{ medication_name: 'Test medicine', dosage: '1 tablet', frequency: 'once', quantity: 1 }])],
    );
    const prescription = prescriptionResult.rows[0].prescription;
    const labResult = await db.commitAsRole('authenticated', users.clinician,
      'select public.save_visit_lab_order($1,$2,$3,$4,$5,$6::jsonb) as lab_order',
      [bizA, visitId, seed.patients, users.clinician, 'Original indication',
        JSON.stringify([{ test_name: 'Original panel', unit_price: 0 }])],
    );
    const labOrder = labResult.rows[0].lab_order;
    const procedureResult = await db.commitAsRole('authenticated', users.clinician,
      'select public.create_clinical_procedure_order($1,$2,$3,$4,$5,$6,$7,$8,$9) as procedure_order',
      [bizA, visitId, seed.patients, users.clinician, 'Original procedure', null, 'other', 0, 'Original note'],
    );
    const procedure = procedureResult.rows[0].procedure_order;

    // Use the database owner only to set up the terminal state: the public
    // lifecycle command correctly refuses to close visits with open diagnostics.
    await db.client.query("update public.patient_visits set stage='cancelled' where id=$1", [visitId]);

    await expect(db.asRole('authenticated', users.clinician,
      'select public.save_visit_prescription($1,$2,$3,$4,$5,$6::jsonb,NULL)',
      [bizA, visitId, seed.patients, users.clinician, 'Replacement prescription',
        JSON.stringify([{ medication_name: 'Different medicine', dosage: '2 tablets', frequency: 'once', quantity: 2 }])],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.asRole('authenticated', users.clinician,
      'select public.save_visit_lab_order($1,$2,$3,$4,$5,$6::jsonb)',
      [bizA, visitId, seed.patients, users.clinician, 'Replacement indication',
        JSON.stringify([{ test_name: 'Replacement panel', unit_price: 0 }])],
    )).rejects.toMatchObject({ code: '23514' });

    await expect(db.client.query(
      "update public.prescriptions set status='dispensed', notes='forged with status change' where id=$1",
      [prescription.id],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.client.query(
      "update public.lab_orders set status='cancelled', clinical_indication='forged with status change' where id=$1",
      [labOrder.id],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.client.query(
      "update public.clinical_procedure_orders set status='completed', notes='forged with status change' where id=$1",
      [procedure.id],
    )).rejects.toMatchObject({ code: '23514' });

    const completed = await db.commitAsRole('authenticated', users.clinician,
      'select public.complete_clinical_procedure_order($1,$2,NULL) as procedure_order',
      [bizA, procedure.id],
    );
    expect(completed.rows[0].procedure_order).toMatchObject({ id: procedure.id, status: 'completed', performed_by: users.clinician });
    expect((await db.client.query(
      'select p.notes as prescription_notes, l.clinical_indication, po.notes as procedure_notes from public.prescriptions p join public.lab_orders l on l.visit_id=p.visit_id join public.clinical_procedure_orders po on po.visit_id=p.visit_id where p.id=$1 and l.id=$2 and po.id=$3',
      [prescription.id, labOrder.id, procedure.id],
    )).rows[0]).toEqual({
      prescription_notes: 'Original prescription',
      clinical_indication: 'Original indication',
      procedure_notes: 'Original note',
    });
  });

  it('DEF-HEALTHCARE-RADIOLOGY: order creation rolls back atomically and completed reports reject raw or changed-input writes', async () => {
    const patientId = (await db.client.query(
      "insert into public.patients(business_id,branch_id,mrn,first_name,last_name) values($1,$2,$3,'Radiology','Patient') returning id",
      [bizA, mainBranchId, `MRN-RAD-${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;
    const visitId = (await db.client.query(
      "insert into public.patient_visits(business_id,branch_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,$4,'outpatient','with_doctor',current_date) returning id",
      [bizA, mainBranchId, patientId, `VIS-RAD-${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;
    const invalidItems = JSON.stringify([
      { modality: 'xray', procedureName: 'Chest X-Ray', unitPrice: 150 },
      { modality: 'unsupported', procedureName: 'Invalid scan', unitPrice: 20 },
    ]);
    await expect(db.asRole('authenticated', users.clinician,
      'select public.create_radiology_order($1,$2,$3,$4,$5::jsonb,$6,$7)',
      [bizA, visitId, patientId, users.clinician, invalidItems, 'Rollback probe', 'routine'],
    )).rejects.toMatchObject({ code: '22023' });
    expect(Number((await db.client.query(
      'select count(*)::int as count from public.radiology_orders where business_id=$1 and visit_id=$2',
      [bizA, visitId],
    )).rows[0].count)).toBe(0);
    expect((await db.client.query(
      'select stage,has_pending_radiology from public.patient_visits where id=$1',
      [visitId],
    )).rows[0]).toEqual({ stage: 'with_doctor', has_pending_radiology: false });

    const validItems = JSON.stringify([{ modality: 'xray', procedureName: 'Chest X-Ray', unitPrice: 150 }]);
    const created = await db.commitAsRole('authenticated', users.clinician,
      'select public.create_radiology_order($1,$2,$3,$4,$5::jsonb,$6,$7) as result',
      [bizA, visitId, patientId, users.clinician, validItems, 'Clinical review', 'routine'],
    );
    const order = created.rows[0].result;
    const itemId = order.items[0].id as string;
    expect(order.status).toBe('ordered');
    expect(order.items).toHaveLength(1);
    expect((await db.client.query(
      'select stage,has_pending_radiology from public.patient_visits where id=$1',
      [visitId],
    )).rows[0]).toEqual({ stage: 'in_radiology', has_pending_radiology: true });

    const rawReportWrite = await db.asRole('authenticated', users.clinician,
      "update public.radiology_order_items set findings='raw bypass' where id=$1 returning id", [itemId]
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(rawReportWrite.code === '42501' || rawReportWrite.rowCount === 0).toBe(true);

    const report = await db.commitAsRole('authenticated', users.clinician,
      'select public.record_radiology_findings($1,$2,$3,$4,$5,$6::jsonb,$7,$8) as result',
      [bizA, itemId, 'No focal air-space opacity', 'No acute cardiopulmonary finding', null, '[]', users.clinician, users.clinician],
    );
    expect(report.rows[0].result.item.status).toBe('completed');
    expect(report.rows[0].result.order_completed).toBe(true);
    await expect(db.asRole('authenticated', users.clinician,
      'select public.record_radiology_findings($1,$2,$3,$4,$5,$6::jsonb,$7,$8)',
      [bizA, itemId, 'Changed findings', 'Changed impression', null, '[]', users.clinician, users.clinician],
    )).rejects.toMatchObject({ code: '23514' });
    await expect(db.asRole('authenticated', users.clinician,
      "select public.update_radiology_order_status($1,$2,'cancelled')", [bizA, order.id],
    )).rejects.toMatchObject({ code: '23514' });

    const completedItemUpdate = await db.asRole('authenticated', users.clinician,
      "update public.radiology_order_items set findings='raw completed edit' where id=$1 returning id", [itemId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(completedItemUpdate.code === '42501' || completedItemUpdate.rowCount === 0).toBe(true);
    const completedItemDelete = await db.asRole('authenticated', users.clinician,
      'delete from public.radiology_order_items where id=$1 returning id', [itemId],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(completedItemDelete.code === '42501' || completedItemDelete.rowCount === 0).toBe(true);
    const completedParentUpdate = await db.asRole('authenticated', users.clinician,
      "update public.radiology_orders set status='cancelled' where id=$1 returning id", [order.id],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(completedParentUpdate.code === '42501' || completedParentUpdate.rowCount === 0).toBe(true);
    const completedParentDelete = await db.asRole('authenticated', users.clinician,
      'delete from public.radiology_orders where id=$1 returning id', [order.id],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(completedParentDelete.code === '42501' || completedParentDelete.rowCount === 0).toBe(true);

    // Even privileged SQL that bypasses RLS cannot mutate a terminal report
    // or move/delete its parent after sign-off.
    await expect(db.client.query(
      "update public.radiology_order_items set findings='owner overwrite' where id=$1", [itemId],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.client.query(
      'update public.radiology_order_items set radiology_order_id=$2 where id=$1', [itemId, randomUUID()],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.client.query(
      'delete from public.radiology_order_items where id=$1', [itemId],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.client.query(
      "update public.radiology_orders set status='ordered' where id=$1", [order.id],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.client.query(
      'update public.radiology_orders set visit_id=$2 where id=$1', [order.id, randomUUID()],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(db.client.query(
      'delete from public.radiology_orders where id=$1', [order.id],
    )).rejects.toMatchObject({ code: '42501' });

    const persisted = (await db.client.query(
      'select findings, impression, status from public.radiology_order_items where id=$1', [itemId],
    )).rows[0];
    expect(persisted).toEqual({
      findings: 'No focal air-space opacity',
      impression: 'No acute cardiopulmonary finding',
      status: 'completed',
    });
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
