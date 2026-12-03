/**
 * WP-11: Live PG concurrency race 5d (two concurrent admissions to the same bed)
 * and atomic inpatient admit / transfer / discharge RPCs.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

describe('WP-11: Bed allocation uniqueness (race 5d) & atomic inpatient ADT RPCs', () => {
  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let ownerId: string;
  let adminId: string;
  let nurseId: string;
  let doctorId: string;
  let bizId: string;
  let wardId: string;
  let bed1Id: string;
  let bed2Id: string;
  let pat1Id: string;
  let pat2Id: string;
  let pat3Id: string;
  let visit1Id: string;
  let visit2Id: string;
  let visit3Id: string;

  beforeAll(async () => {
    db = await createDatabaseFixture();
    ownerId = randomUUID();
    adminId = randomUUID();
    nurseId = randomUUID();
    doctorId = randomUUID();
    for (const [id, name] of [
      [ownerId, 'WP11 Owner'],
      [adminId, 'WP11 Admin'],
      [nurseId, 'WP11 Nurse'],
      [doctorId, 'WP11 Doctor'],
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
        "select public.create_business_with_owner('WP11 Hospital','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;
    await db.client.query(
      "update public.businesses set operating_models = ARRAY['HEALTHCARE']::text[], plan_tier = 'enterprise', plan_expires_at = '2099-01-01'::date where id = $1",
      [bizId],
    );
    await db.client.query(
      "insert into public.business_users(business_id, user_id, role, clinical_role, is_active) values($1, $2, 'admin', 'medical_director', true), ($1, $3, 'viewer', 'nurse', true), ($1, $4, 'viewer', 'clinician', true)",
      [bizId, adminId, nurseId, doctorId],
    );

    const deptId = (
      await db.client.query("insert into public.departments(business_id, name, code, is_active) values($1, 'Ward Dept', 'WD1', true) returning id", [bizId])
    ).rows[0].id;
    wardId = (
      await db.client.query("insert into public.hospital_wards(business_id, department_id, name, ward_type, is_active) values($1, $2, 'General Ward', 'general', true) returning id", [bizId, deptId])
    ).rows[0].id;
    bed1Id = (
      await db.client.query("insert into public.hospital_beds(business_id, ward_id, bed_number, daily_rate, status) values($1, $2, 'BED-1', 500, 'available') returning id", [bizId, wardId])
    ).rows[0].id;
    bed2Id = (
      await db.client.query("insert into public.hospital_beds(business_id, ward_id, bed_number, daily_rate, status) values($1, $2, 'BED-2', 650, 'available') returning id", [bizId, wardId])
    ).rows[0].id;

    const mkPat = async (mrn: string) =>
      (await db.client.query("insert into public.patients(business_id, mrn, first_name, last_name) values($1, $2, 'Pat', $2) returning id", [bizId, mrn])).rows[0].id as string;
    const mkVisit = async (patId: string, vnum: string) =>
      (await db.client.query("insert into public.patient_visits(business_id, patient_id, visit_number, visit_type, stage, visit_date) values($1, $2, $3, 'emergency', 'with_doctor', current_date) returning id", [bizId, patId, vnum])).rows[0].id as string;

    pat1Id = await mkPat('MRN-WP11-1');
    pat2Id = await mkPat('MRN-WP11-2');
    pat3Id = await mkPat('MRN-WP11-3');
    visit1Id = await mkVisit(pat1Id, 'VIS-WP11-1');
    visit2Id = await mkVisit(pat2Id, 'VIS-WP11-2');
    visit3Id = await mkVisit(pat3Id, 'VIS-WP11-3');
  });

  afterAll(async () => {
    await db?.cleanup();
  });

  it('race 5d: two concurrent bed allocations to the same bed allow exactly one winner', async () => {
    const c2 = await db.createSecondClient();
    const c3 = await db.createSecondClient();
    try {
      const admitRaw = (clientWrap: any, uid: string, patId: string, visId: string, admNum: string) =>
        clientWrap.commitAsRole('authenticated', uid, async (c: any) => {
          const adm = (
            await c.query(
              "insert into public.patient_admissions(business_id, visit_id, patient_id, admission_number, admission_reason, admitting_doctor_id, attending_doctor_id, status) values($1, $2, $3, $4, 'Race 5d', $5, $5, 'admitted') returning id",
              [bizId, visId, patId, admNum, doctorId],
            )
          ).rows[0].id;
          await c.query(
            'insert into public.bed_allocations(business_id, admission_id, bed_id, daily_rate_applied) values($1, $2, $3, 500)',
            [bizId, adm, bed1Id],
          );
          await c.query("update public.hospital_beds set status='occupied', current_admission_id=$1 where id=$2", [adm, bed1Id]);
          return adm;
        });

      const [r1, r2] = await Promise.allSettled([
        admitRaw(c2, ownerId, pat1Id, visit1Id, 'ADM-RACE-1'),
        admitRaw(c3, adminId, pat2Id, visit2Id, 'ADM-RACE-2'),
      ]);

      const winners = [r1, r2].filter((r) => r.status === 'fulfilled');
      const losers = [r1, r2].filter((r) => r.status === 'rejected');
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);

      const activeAllocs = Number(
        (await db.client.query('select count(*)::int as cnt from public.bed_allocations where bed_id = $1 and released_at is null', [bed1Id])).rows[0].cnt,
      );
      expect(activeAllocs).toBe(1);
    } finally {
      await c2.close();
      await c3.close();
    }
  });

  it('ships atomic admit_patient_to_bed, transfer_patient_bed, and discharge_patient RPCs with concurrent bed-race protection', async () => {
    // Nurse admits pat3 to bed2 atomically
    const admRes = await db.commitAsRole('authenticated', nurseId, async (c: any) => {
      return (
        await c.query(
          'select public.admit_patient_to_bed($1, $2, $3, $4, $5, $6, $7) as res',
          [bizId, visit3Id, pat3Id, bed2Id, doctorId, doctorId, 'Observation'],
        )
      ).rows[0].res;
    });
    expect(admRes.id).toBeTruthy();
    expect(admRes.status).toBe('admitted');

    // Allocate a 3rd available bed and transfer pat3 from bed2 -> bed3 atomically
    const bed3Id = (
      await db.client.query("insert into public.hospital_beds(business_id, ward_id, bed_number, daily_rate, status) values($1, $2, 'BED-3', 700, 'available') returning id", [bizId, wardId])
    ).rows[0].id;

    const txRes = await db.commitAsRole('authenticated', nurseId, async (c: any) => {
      return (
        await c.query(
          'select public.transfer_patient_bed($1, $2, $3, $4) as res',
          [bizId, admRes.id, bed3Id, 'Step-down transfer'],
        )
      ).rows[0].res;
    });
    expect(txRes.id).toBe(admRes.id);

    const bed2Row = (await db.client.query('select status, current_admission_id from public.hospital_beds where id=$1', [bed2Id])).rows[0];
    const bed3Row = (await db.client.query('select status, current_admission_id from public.hospital_beds where id=$1', [bed3Id])).rows[0];
    expect(bed2Row.status).toBe('cleaning');
    expect(bed2Row.current_admission_id).toBeNull();
    expect(bed3Row.status).toBe('occupied');
    expect(bed3Row.current_admission_id).toBe(admRes.id);

    // Discharge pat3 atomically
    const disRes = await db.commitAsRole('authenticated', nurseId, async (c: any) => {
      return (
        await c.query(
          'select public.discharge_patient($1, $2, $3, $4, null, false) as res',
          [bizId, admRes.id, 'Recovered', 'stable'],
        )
      ).rows[0].res;
    });
    expect(disRes.status).toBe('discharged');

    const bed3After = (await db.client.query('select status, current_admission_id from public.hospital_beds where id=$1', [bed3Id])).rows[0];
    expect(bed3After.status).toBe('cleaning');
    expect(bed3After.current_admission_id).toBeNull();
  });
});
