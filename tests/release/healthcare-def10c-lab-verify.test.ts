/**
 * Round-3 directive item 1 (DEF-10c) — verified-lab-result overwrite guard,
 * live PG 17.10 (WP-07, P0 patient safety).
 *
 * DEF-10c (docs/audit/health-vertical/defects.md v1.2): `recordLabResult`
 * (src/services/labService.ts:401, exported) rejects verified `lab_order_items`
 * via three layers: a pre-read of `existing?.verified_at`, the stored
 * `verified_at`, and the atomic optimistic-lock predicate `.is('verified_at',
 * null)` on the UPDATE (a concurrent verifier makes the service's UPDATE match
 * zero rows → the service throws "already verified … refresh").
 *
 * Executable boundary (same as DEF-10a): `recordLabResult` persists through
 * supabase-js/PostgREST, which the harness deliberately blocks (setup.ts
 * stubs fetch). What is proven here against the real engine:
 *
 *  T1  the optimistic-lock predicate the service uses —
 *      `UPDATE … WHERE id=$1 AND verified_at IS NULL` — matches exactly one
 *      row before verification and ZERO rows after a concurrent verification,
 *      which is the precise mechanism that makes the service throw.
 *  T2  control: an UPDATE *without* the predicate still overwrites a verified
 *      row → the database itself does not lock verified results; enforcement
 *      lives in the service predicate. Recorded as the enforcement
 *      classification (client/service-side, DB-permissive).
 *  T3  schema facts: `verified_at` exists on both `lab_order_items` and
 *      `lab_orders` (20261230000000), and no verification-related trigger
 *      exists on `lab_order_items` — pinning current behaviour so that adding
 *      a DB-side lock turns this spec RED and forces a register update.
 *
 * Clinical RLS write authority for lab staff is covered separately by
 * healthcare-rbac-rls.test.ts; this spec writes in service context for
 * determinism and tests the verification semantics, not the role matrix.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;

const OWNER = randomUUID();
const PATIENT = randomUUID();
const DAY = new Date().toISOString().slice(0, 10);

let db: Db;
let q: Db['client'];
let business = '';

const su = async () => {
  await q.query(
    "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)",
    [OWNER],
  );
};

/** Seed order+item; returns the item id. */
const seedItem = async (testName: string): Promise<{ order: string; item: string }> => {
  const order = randomUUID();
  const item = randomUUID();
  await q.query(
    `insert into public.lab_orders(id,business_id,visit_id,patient_id,doctor_id,status)
     values($1,$2,$3,$4,$5,'ordered')`,
    [order, business, VISIT, PATIENT, OWNER],
  );
  await q.query(
    `insert into public.lab_order_items(id,lab_order_id,business_id,test_name,test_code,unit_price,result_status)
     values($1,$2,$3,$4,$5,1500,'pending')`,
    [item, order, business, testName, `DEF10C-${testName.toUpperCase().replace(/\W/g, '')}`],
  );
  return { order, item };
};

let VISIT = '';

beforeAll(async () => {
  db = await createDatabaseFixture();
  q = db.client;
  await su();
  await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [
    OWNER, 'def10c-owner@kwacha.mw', JSON.stringify({ full_name: 'DEF-10C Owner' }),
  ]);
  await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [OWNER, 'DEF-10C Owner']);
  const biz = await q.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id",
    ['DEF-10C Clinic Ltd'],
  );
  business = String(biz.rows[0].id);
  await su();
  // create_business_with_owner already inserted the OWNER membership row.
  await q.query(
    `insert into public.patients(id,business_id,mrn,first_name,last_name,date_of_birth,gender)
     values($1,$2,'DEF10C-0001','Test','Patient',date '1985-05-05','male')`,
    [PATIENT, business],
  );
  VISIT = randomUUID();
  await q.query(
    `insert into public.patient_visits(id,business_id,patient_id,visit_number,visit_type,stage,visit_date)
     values($1,$2,$3,'DEF10C-V-1','outpatient','in_lab',current_date)`,
    [VISIT, business, PATIENT],
  );
}, 600000);

afterAll(async () => { if (db) await db.cleanup(); });

describe('DEF-10c — verified lab result overwrite guard (live PG)', () => {
  it('T1: the service optimistic-lock predicate matches 1 row before verification and 0 rows after', async () => {
    await su();
    const { item } = await seedItem('Full Blood Count');

    // Pre-verification: predicate matches exactly the pending row.
    const before = await q.query(
      `update public.lab_order_items
          set result_value='Hb 13.2 g/dL', result_status='normal', completed_at=now(), updated_at=now()
        where id=$1 and verified_at is null`,
      [item],
    );
    expect(before.rowCount).toBe(1);

    // A concurrent verifier stamps verified_at (labService verification path).
    const stamped = await q.query(
      'update public.lab_order_items set verified_at=now(), updated_at=now() where id=$1 and verified_at is null',
      [item],
    );
    expect(stamped.rowCount).toBe(1);

    // Second staff member attempts the same result write: predicate now matches
    // ZERO rows — this is exactly the condition under which recordLabResult
    // throws "already verified by another staff member" (!data → throw).
    const after = await q.query(
      `update public.lab_order_items
          set result_value='tampered', result_status='critical', updated_at=now()
        where id=$1 and verified_at is null`,
      [item],
    );
    expect(after.rowCount).toBe(0);

    const row = (await q.query('select result_value, result_status, verified_at from public.lab_order_items where id=$1', [item])).rows[0];
    expect(row.result_value).toBe('Hb 13.2 g/dL');
    expect(row.result_status).toBe('normal');
    expect(row.verified_at).not.toBeNull();
  });

  it('T2 control: WITHOUT the predicate the DB still overwrites a verified row — enforcement is service-side, not a DB lock', async () => {
    await su();
    const { item } = await seedItem('Liver Panel');
    await q.query(
      `update public.lab_order_items set result_value='ALT 30', result_status='normal', verified_at=now(), updated_at=now() where id=$1`,
      [item],
    );
    const overwrite = await q.query(
      `update public.lab_order_items set result_value='ALT 999 (overwrite)', updated_at=now() where id=$1`,
      [item],
    );
    expect(overwrite.rowCount).toBe(1);
    const row = (await q.query('select result_value from public.lab_order_items where id=$1', [item])).rows[0];
    expect(row.result_value).toBe('ALT 999 (overwrite)');
    // Classification recorded: the database permits overwriting verified
    // results; DEF-10c's protection is the service predicate proven in T1.
    // A DB-side immutability trigger here would be defence-in-depth, not a
    // replacement for T1.
  });

  it('T3 schema facts: verified_at exists on lab_order_items and lab_orders; no verification trigger on lab_order_items', async () => {
    await su();
    const cols = (await q.query(
      `select table_name from information_schema.columns
        where table_schema='public' and column_name='verified_at'
          and table_name in ('lab_order_items','lab_orders')`,
    )).rows as Array<{ table_name: string }>;
    expect(cols.map((r) => r.table_name).sort()).toEqual(['lab_order_items', 'lab_orders']);

    const triggers = (await q.query(
      `select pg_get_triggerdef(t.oid) as def
         from pg_trigger t
        where tgrelid='public.lab_order_items'::regclass and not tgisinternal`,
    )).rows as Array<{ def: string }>;
    const verifyTriggers = triggers.filter((t) => /verif/i.test(t.def));
    expect(verifyTriggers).toHaveLength(0);
  });
});