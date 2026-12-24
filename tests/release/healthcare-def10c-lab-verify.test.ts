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
 *  T1  a sequential SQL probe of the optimistic-lock predicate the service
 *      uses — `UPDATE … WHERE id=$1 AND verified_at IS NULL` — matches exactly
 *      one row before a verification stamp and ZERO rows afterward. This is
 *      not an overlapping-session lab race.
 *  T2  a direct SQL UPDATE that omits the service predicate is rejected by
 *      the new verified-result mutation trigger, and the persisted result is
 *      unchanged. This deliberately uses the fixture owner session to bypass
 *      RLS and isolate the database invariant itself.
 *  T3  schema facts: `verified_at` exists on both `lab_order_items` and
 *      `lab_orders`, and the healthcare lab-item mutation guard is installed.
 *
 * The fixture is embedded PostgreSQL with synthetic Auth rows and claim GUCs;
 * it is not Supabase Auth/PostgREST. Authenticated-role direct-table and
 * command tests are covered by healthcare-hardening-boundaries.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;

const OWNER = randomUUID();
const PATIENT = randomUUID();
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

    // A sequential test write stamps verified_at (labService verification path).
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

  it('T2: the database guard rejects overwrites of a verified result even when the client omits the service predicate', async () => {
    await su();
    const { item } = await seedItem('Liver Panel');
    await q.query(
      `update public.lab_order_items set result_value='ALT 30', result_status='normal', verified_at=now(), updated_at=now() where id=$1`,
      [item],
    );
    await expect(
      q.query(
        `update public.lab_order_items set result_value='ALT 999 (overwrite)', updated_at=now() where id=$1`,
        [item],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const row = (await q.query('select result_value, result_status, verified_at from public.lab_order_items where id=$1', [item])).rows[0];
    expect(row.result_value).toBe('ALT 30');
    expect(row.result_status).toBe('normal');
    expect(row.verified_at).not.toBeNull();
  });

  it('T5: verified orders, items and specimens reject direct update, delete, reparent and unfinalize paths', async () => {
    await su();
    const { order, item } = await seedItem('Finality Panel');
    const otherVisit = randomUUID();
    const otherOrder = randomUUID();
    const specimen = randomUUID();
    await q.query(
      "insert into public.patient_visits(id,business_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,'DEF10C-V-OTHER','outpatient','in_lab',current_date)",
      [otherVisit, business, PATIENT],
    );
    await q.query(
      "insert into public.lab_orders(id,business_id,visit_id,patient_id,doctor_id,status) values($1,$2,$3,$4,$5,'ordered')",
      [otherOrder, business, otherVisit, PATIENT, OWNER],
    );
    await q.query(
      "insert into public.lab_specimens(id,business_id,lab_order_id,specimen_barcode,specimen_type,status,collected_at,collected_by) values($1,$2,$3,'DEF10C-FINALITY','blood','collected',now(),$4)",
      [specimen, business, order, OWNER],
    );
    await q.query(
      'update public.lab_order_items set result_value=$2,result_status=\'normal\',verified_at=now(),technician_id=$3,updated_at=now() where id=$1',
      [item, '5.4 mmol/L', OWNER],
    );
    await q.query(
      "update public.lab_orders set status='completed',verified_at=now(),verified_by=$2,updated_at=now() where id=$1",
      [order, OWNER],
    );

    // PostgREST-facing role has read-only diagnostic table policies; it cannot
    // overwrite or delete a signed result directly.
    const apiUpdate = await db.asRole('authenticated', OWNER,
      "update public.lab_order_items set result_value='api overwrite' where id=$1 returning id", [item],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(apiUpdate.code === '42501' || apiUpdate.rowCount === 0).toBe(true);
    const apiDelete = await db.asRole('authenticated', OWNER,
      'delete from public.lab_order_items where id=$1 returning id', [item],
    ).then((result: any) => ({ rowCount: result.rowCount, code: null }), (error: any) => ({ rowCount: null, code: error.code }));
    expect(apiDelete.code === '42501' || apiDelete.rowCount === 0).toBe(true);

    // Superuser SQL bypasses RLS but still executes the migration's mutation
    // triggers, isolating the database invariant for each prohibited change.
    await expect(q.query(
      "update public.lab_order_items set result_value='owner overwrite' where id=$1", [item],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'delete from public.lab_order_items where id=$1', [item],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'update public.lab_order_items set lab_order_id=$2 where id=$1', [item, otherOrder],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'update public.lab_order_items set verified_at=null where id=$1', [item],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'update public.lab_orders set visit_id=$2 where id=$1', [order, otherVisit],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'update public.lab_orders set verified_at=null where id=$1', [order],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'delete from public.lab_orders where id=$1', [order],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'update public.lab_specimens set lab_order_id=$2 where id=$1', [specimen, otherOrder],
    )).rejects.toMatchObject({ code: '42501' });
    await expect(q.query(
      'delete from public.lab_specimens where id=$1', [specimen],
    )).rejects.toMatchObject({ code: '42501' });

    expect((await q.query(
      'select result_value,verified_at from public.lab_order_items where id=$1', [item],
    )).rows[0]).toMatchObject({ result_value: '5.4 mmol/L' });
    expect((await q.query(
      'select status,verified_at,visit_id from public.lab_orders where id=$1', [order],
    )).rows[0]).toMatchObject({ status: 'completed', visit_id: VISIT });
    expect(Number((await q.query(
      'select count(*)::int as count from public.lab_specimens where id=$1 and lab_order_id=$2', [specimen, order],
    )).rows[0].count)).toBe(1);
  });

  it('T4: only the authenticated verifier can be recorded as the lab technician and completion is atomic', async () => {
    await su();
    const branch = randomUUID();
    const patient = randomUUID();
    const visit = randomUUID();
    const order = randomUUID();
    const item = randomUUID();
    await q.query(
      "insert into public.branches(id,business_id,name,code,is_active) values($1,$2,'DEF10C Branch','DEF10C',true)",
      [branch, business],
    );
    await q.query(
      "insert into public.patients(id,business_id,branch_id,mrn,first_name,last_name) values($1,$2,$3,$4,'Verification','Patient')",
      [patient, business, branch, `DEF10C-${randomUUID().slice(0, 8)}`],
    );
    await q.query(
      "insert into public.patient_visits(id,business_id,branch_id,patient_id,visit_number,visit_type,stage,visit_date) values($1,$2,$3,$4,$5,'outpatient','in_lab',current_date)",
      [visit, business, branch, patient, `DEF10C-V-${randomUUID().slice(0, 8)}`],
    );
    await q.query(
      "insert into public.lab_orders(id,business_id,branch_id,visit_id,patient_id,doctor_id,status) values($1,$2,$3,$4,$5,$6,'ordered')",
      [order, business, branch, visit, patient, OWNER],
    );
    await q.query(
      "insert into public.lab_order_items(id,business_id,lab_order_id,test_name,test_code,unit_price,result_value,result_status,completed_at) values($1,$2,$3,'Glucose','DEF10C-GLUCOSE',100,'5.1 mmol/L','normal',now())",
      [item, business, order],
    );

    const otherActor = randomUUID();
    await expect(db.asRole('authenticated', OWNER,
      'select public.verify_lab_order($1,$2,$3)', [business, order, otherActor]
    )).rejects.toMatchObject({ code: '42501' });
    expect((await q.query(
      'select status,verified_at from public.lab_orders where id=$1', [order],
    )).rows[0]).toEqual({ status: 'ordered', verified_at: null });

    const verified = await db.commitAsRole('authenticated', OWNER,
      'select public.verify_lab_order($1,$2,$3) as result', [business, order, OWNER]);
    expect(verified.rows[0].result.status).toBe('completed');
    const finalOrder = (await q.query(
      'select status,verified_by,verified_at from public.lab_orders where id=$1', [order],
    )).rows[0];
    expect(finalOrder.status).toBe('completed');
    expect(finalOrder.verified_by).toBe(OWNER);
    expect(finalOrder.verified_at).not.toBeNull();
    const finalItem = (await q.query(
      'select technician_id,verified_at,result_value,result_status from public.lab_order_items where id=$1', [item],
    )).rows[0];
    expect(finalItem.technician_id).toBe(OWNER);
    expect(finalItem.verified_at).not.toBeNull();
    expect(finalItem.result_value).toBe('5.1 mmol/L');
    expect(finalItem.result_status).toBe('normal');
  });

  it('T3 schema facts: verified_at exists on lab_order_items and lab_orders; item mutation guard is installed', async () => {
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
    const mutationGuards = triggers.filter((t) => /healthcare_lab_item_mutation_guard/i.test(t.def));
    expect(mutationGuards).toHaveLength(1);
  });
});