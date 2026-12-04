/**
 * Round-3 directive item 1 (DEF-09) — visit bill `quantity_dispensed`
 * strictness and consultation-fee gating, live PG 17.10 (WP-12, P1).
 *
 * DEF-09 (docs/audit/health-vertical/defects.md v1.2, split from DEF-19 tax):
 * `buildBillItems` must bill pharmacy lines strictly for
 * `quantity_dispensed > 0` (omitting un-dispensed rows) and gate off the
 * consultation line when `consultationFee <= 0`.
 *
 * Executable boundary: `getPatientVisitBill` reads through supabase-js/
 * PostgREST, which the harness deliberately blocks (setup.ts stubs fetch), so
 * this spec reproduces the EXACT read shapes of getPatientVisitBill
 * (prescriptions → items, lab_orders → items, both `status <> 'cancelled'`,
 * healthService.ts:1826-1856) as SQL against the real engine, feeds the rows
 * through the production mapper contract into the exported pure
 * `buildBillItems` (healthcareService.ts:781), and asserts the resulting bill.
 * Postgres returns `numeric` as string — the same coercion pressure
 * `toNumber()` faces in production — so the dispensed-quantity parsing is
 * exercised for real, not mocked.
 *
 * Tariff resolution (`resolveConsultationTariff`) and the DB-read half of
 * `getPatientVisitBill` remain service-layer; their UI-level coverage belongs
 * to the Gate D4 browser suite. This spec pins the DEF-09 fix logic itself.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';
// Production bill builder, imported unmodified (no shim, no mock).
import { buildBillItems, CONSULTATION_FEE } from '../../src/services/healthcareService';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;

const OWNER = randomUUID();
const PATIENT = randomUUID();

let db: Db;
let q: Db['client'];
let business = '';
let visit = '';

const su = async () => {
  await q.query(
    "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)",
    [OWNER],
  );
};

beforeAll(async () => {
  db = await createDatabaseFixture();
  q = db.client;
  await su();
  await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [
    OWNER, 'def09-owner@kwacha.mw', JSON.stringify({ full_name: 'DEF-09 Owner' }),
  ]);
  await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [OWNER, 'DEF-09 Owner']);
  const biz = await q.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id",
    ['DEF-09 Clinic Ltd'],
  );
  business = String(biz.rows[0].id);
  await su();
  // create_business_with_owner already inserted the OWNER membership row.
  await q.query(
    `insert into public.patients(id,business_id,mrn,first_name,last_name,date_of_birth,gender)
     values($1,$2,'DEF09-0001','Test','Patient',date '1978-09-09','female')`,
    [PATIENT, business],
  );
  visit = randomUUID();
  await q.query(
    `insert into public.patient_visits(id,business_id,patient_id,visit_number,visit_type,stage,visit_date)
     values($1,$2,$3,'DEF09-V-1','outpatient','in_billing',current_date)`,
    [visit, business, PATIENT],
  );

  // One pending prescription: one dispensed line (4 of 10), one NOT dispensed.
  const rx = randomUUID();
  await q.query(
    `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
     values($1,$2,$3,$4,$5,'pending')`,
    [rx, business, visit, PATIENT, OWNER],
  );
  await q.query(
    `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price,quantity_dispensed,is_dispensed)
     values($1,'Amoxicillin','500mg','TDS',5,10,250,4,true),
            ($1,'Metronidazole','400mg','BD',7,5,300,0,false)`,
    [rx],
  );
  // One active lab order with two priced tests; one CANCELLED order that must
  // never reach the bill (mirrors getPatientVisitBill's neq('status','cancelled')).
  const lab = randomUUID();
  await q.query(
    `insert into public.lab_orders(id,business_id,visit_id,patient_id,doctor_id,status)
     values($1,$2,$3,$4,$5,'completed')`,
    [lab, business, visit, PATIENT, OWNER],
  );
  await q.query(
    `insert into public.lab_order_items(lab_order_id,business_id,test_name,unit_price,result_status)
     values($1,$2,'Full Blood Count',1500,'normal'),($1,$2,'Liver Panel',2500,'normal')`,
    [lab, business],
  );
  const cancelled = randomUUID();
  await q.query(
    `insert into public.lab_orders(id,business_id,visit_id,patient_id,doctor_id,status)
     values($1,$2,$3,$4,$5,'cancelled')`,
    [cancelled, business, visit, PATIENT, OWNER],
  );
  await q.query(
    `insert into public.lab_order_items(lab_order_id,business_id,test_name,unit_price,result_status)
     values($1,$2,'Should Never Bill',99999,'pending')`,
    [cancelled, business],
  );
}, 600000);

afterAll(async () => { if (db) await db.cleanup(); });

/** Mirror of getPatientVisitBill's two item reads (healthcareService.ts:1826-1856). */
const readVisitBillInput = async () => {
  await su();
  const rxRows = (await q.query(
    `select pi.medication_name, pi.dosage, pi.quantity, pi.quantity_dispensed, pi.unit_price, pi.is_dispensed
       from public.prescription_items pi
       join public.prescriptions p on p.id = pi.prescription_id
      where p.visit_id = $1 and p.status <> 'cancelled'`,
    [visit],
  )).rows;
  const labRows = (await q.query(
    `select li.test_name, li.unit_price
       from public.lab_order_items li
       join public.lab_orders l on l.id = li.lab_order_id
      where l.visit_id = $1 and l.status <> 'cancelled'`,
    [visit],
  )).rows;
  return {
    prescriptionItems: rxRows as Parameters<typeof buildBillItems>[0]['prescriptionItems'],
    labItems: labRows as Parameters<typeof buildBillItems>[0]['labItems'],
  };
};

describe('DEF-09 — bill quantity_dispensed strictness + consultation gating (live PG data)', () => {
  it('pure builder: default input bills exactly the CONSULTATION_FEE line', () => {
    const items = buildBillItems({});
    expect(items).toHaveLength(1);
    expect(items[0].category).toBe('consultation');
    expect(items[0].total).toBe(CONSULTATION_FEE);
  });

  it('pure builder: consultationFee 0 gates the consultation line off; triageFee only bills when > 0', () => {
    expect(buildBillItems({ consultationFee: 0 })).toHaveLength(0);
    const withTriage = buildBillItems({ consultationFee: 0, triageFee: 2000 });
    expect(withTriage).toHaveLength(1);
    expect(withTriage[0].description).toMatch(/Triage/i);
    expect(withTriage[0].total).toBe(2000);
  });

  it('live-PG rows: un-dispensed prescription line is omitted; dispensed line bills quantity_dispensed × unit_price', async () => {
    const input = await readVisitBillInput();
    const items = buildBillItems(input);

    // Amoxicillin: 4 of 10 dispensed @ 250 → one pharmacy line, total 1000.
    const rx = items.filter((i) => i.category === 'pharmacy');
    expect(rx).toHaveLength(1);
    expect(rx[0].description).toContain('Amoxicillin');
    expect(rx[0].quantity).toBe(4);
    expect(rx[0].unitPrice).toBe(250);
    expect(rx[0].total).toBe(1000);

    // Metronidazole: quantity_dispensed = 0 → strictly omitted.
    expect(items.some((i) => i.description.includes('Metronidazole'))).toBe(false);

    // Both active lab lines bill at their recorded prices; the cancelled
    // order's test never appears.
    const lab = items.filter((i) => i.category === 'laboratory');
    expect(lab).toHaveLength(2);
    expect(lab.reduce((sum, i) => sum + i.total, 0)).toBe(4000);
    expect(items.some((i) => i.description.includes('Should Never Bill'))).toBe(false);

    // Consultation defaulted on (fee undefined → CONSULTATION_FEE), no triage.
    const consult = items.filter((i) => i.category === 'consultation');
    expect(consult).toHaveLength(1);
    expect(consult[0].total).toBe(CONSULTATION_FEE);
    expect(items).toHaveLength(4); // consultation + 1 Rx + 2 lab
  });

  it('live-PG rows with includeConsultation:false shape (fee 0): only clinical service lines remain', async () => {
    const input = await readVisitBillInput();
    const items = buildBillItems({ ...input, consultationFee: 0 });
    expect(items.every((i) => i.category !== 'consultation')).toBe(true);
    expect(items).toHaveLength(3); // 1 Rx + 2 lab
    expect(items.reduce((sum, i) => sum + i.total, 0)).toBe(1000 + 4000);
  });
});