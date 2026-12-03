/**
 * WP-09 (+DEF-17): Live PG concurrency races 5a (overlapping scheduled
 * appointments per provider/slot) and 5c (duplicate primary invoice per visit).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

describe('WP-09 (+DEF-17): Concurrent appointment slot & visit invoice races', () => {
  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let ownerId: string;
  let adminId: string;
  let doctorId: string;
  let bizId: string;
  let patientId: string;
  let contactId: string;
  let branchId: string;
  let visitId: string;

  beforeAll(async () => {
    db = await createDatabaseFixture();
    ownerId = randomUUID();
    adminId = randomUUID();
    doctorId = randomUUID();
    for (const [id, name] of [
      [ownerId, 'WP09 Owner'],
      [adminId, 'WP09 Admin'],
      [doctorId, 'WP09 Doctor'],
    ] as const) {
      await db.client.query(
        'insert into auth.users(id, email, raw_user_meta_data) values($1, $2, $3)',
        [id, `${name.toLowerCase().replace(/\s+/g, '-')}@example.invalid`, JSON.stringify({ full_name: name })],
      );
    }

    await db.client.query(
      "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'service_role', false)",
      [ownerId],
    );
    bizId = (
      await db.client.query(
        "select public.create_business_with_owner('WP09 Clinic','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;
    await db.client.query(
      "update public.businesses set operating_models = ARRAY['HEALTHCARE']::text[], plan_tier = 'enterprise', plan_expires_at = '2099-01-01'::date where id = $1",
      [bizId],
    );
    await db.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, is_active) values($1, $2, 'admin', 'medical_director', true), ($1, $3, 'viewer', 'clinician', true)",
      [bizId, adminId, doctorId],
    );

    branchId = (
      await db.client.query("insert into public.branches(business_id, name, code) values($1, 'Main', 'M1') returning id", [bizId])
    ).rows[0].id;
    contactId = (
      await db.client.query(
        "insert into public.contacts(business_id, name, contact_type, is_active, wht_exempt) values($1, 'WP09 Patient', 'customer', true, false) returning id",
        [bizId],
      )
    ).rows[0].id;
    patientId = (
      await db.client.query(
        "insert into public.patients(business_id, mrn, first_name, last_name, gender, date_of_birth, phone) values($1, 'MRN-WP09-1', 'Tadala', 'Banda', 'female', '1993-04-12', '+265991000010') returning id",
        [bizId],
      )
    ).rows[0].id;
    visitId = (
      await db.client.query(
        "insert into public.patient_visits(business_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, 'VIS-WP09-1', 'outpatient', 'in_billing', current_date) returning id",
        [bizId, patientId],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await db?.cleanup();
  });

  it('race 5a: two concurrent bookings for the same doctor and slot allow exactly one winner', async () => {
    const c2 = await db.createSecondClient();
    const c3 = await db.createSecondClient();
    const slotDay = new Date().toISOString().slice(0, 10);

    try {
      const [r1, r2] = await Promise.allSettled([
        c2.commitAsRole('authenticated', ownerId, async (c: any) => {
          return (
            await c.query(
              "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:30', '15:00', 'scheduled', $5) returning id",
              [bizId, patientId, doctorId, slotDay, ownerId],
            )
          ).rows[0].id;
        }),
        c3.commitAsRole('authenticated', adminId, async (c: any) => {
          return (
            await c.query(
              "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:30', '15:00', 'scheduled', $5) returning id",
              [bizId, patientId, doctorId, slotDay, adminId],
            )
          ).rows[0].id;
        }),
      ]);

      const winners = [r1, r2].filter((r) => r.status === 'fulfilled');
      const losers = [r1, r2].filter((r) => r.status === 'rejected');
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);

      // Overlapping partial interval (14:45-15:15) must also be rejected
      await expect(
        c2.commitAsRole('authenticated', ownerId, (c: any) =>
          c.query(
            "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:45', '15:15', 'scheduled', $5)",
            [bizId, patientId, doctorId, slotDay, ownerId],
          ),
        ),
      ).rejects.toThrow();

      // Cancelling the winning appointment frees the slot for rebooking
      const winnerId = (winners[0] as PromiseFulfilledResult<string>).value;
      await c2.commitAsRole('authenticated', ownerId, (c: any) =>
        c.query("update public.healthcare_appointments set status = 'cancelled' where id = $1", [winnerId]),
      );
      await expect(
        c2.commitAsRole('authenticated', ownerId, (c: any) =>
          c.query(
            "insert into public.healthcare_appointments(business_id, patient_id, doctor_id, appointment_date, start_time, end_time, status, created_by) values($1, $2, $3, $4, '14:30', '15:00', 'scheduled', $5) returning id",
            [bizId, patientId, doctorId, slotDay, ownerId],
          ),
        ),
      ).resolves.toBeTruthy();
    } finally {
      await c2.close();
      await c3.close();
    }
  });

  it('race 5c: two concurrent primary invoice inserts for the same visit_id allow exactly one winner', async () => {
    const c2 = await db.createSecondClient();
    const c3 = await db.createSecondClient();
    const day = new Date().toISOString().slice(0, 10);

    try {
      const insertVisitInvoice = (clientWrap: any, uid: string, invNum: string, isCopay = false) =>
        clientWrap.commitAsRole('authenticated', uid, async (c: any) => {
          return (
            await c.query(
              "insert into public.invoices(business_id, contact_id, branch_id, visit_id, is_copay, invoice_type, invoice_number, status, issue_date, due_date, currency, original_currency, exchange_rate, original_amount, functional_currency, functional_amount, subtotal, taxable_amount, discount_amount, discount_percent, vat_amount, wht_amount, total_amount, amount_paid, created_by) values($1, $2, $3, $4, $5, 'sales', $6, 'draft', $7, $7, 'MWK', 'MWK', 1, 50, 'MWK', 50, 50, 50, 0, 0, 0, 0, 50, 0, $8) returning id",
              [bizId, contactId, branchId, visitId, isCopay, invNum, day, uid],
            )
          ).rows[0].id;
        });

      const [r1, r2] = await Promise.allSettled([
        insertVisitInvoice(c2, ownerId, 'INV-WP09-1'),
        insertVisitInvoice(c3, adminId, 'INV-WP09-2'),
      ]);

      const winners = [r1, r2].filter((r) => r.status === 'fulfilled');
      const losers = [r1, r2].filter((r) => r.status === 'rejected');
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);

      // Co-pay split invoice on the same visit is still allowed
      await expect(insertVisitInvoice(c2, ownerId, 'INV-WP09-COPAY', true)).resolves.toBeTruthy();
    } finally {
      await c2.close();
      await c3.close();
    }
  });
});
