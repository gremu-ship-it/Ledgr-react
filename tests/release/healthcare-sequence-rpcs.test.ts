/**
 * WP-17 (DEF-16): Live PG role-matrix verification for healthcare sequence RPCs:
 *   - next_specimen_barcode(p_business_id) -> lab_station_write
 *   - next_claim_number(p_business_id)     -> billing_station_write
 *   - next_admission_number(p_business_id) -> triage_write
 *
 * Ensures clinical roles succeed even when paired with conservative base roles
 * (`viewer`/`cashier`), while `viewer`, `auditor`, `accountant`, unrelated
 * clinical roles, cross-tenant callers, and `anon` fail with 42501.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';

describe('WP-17 (DEF-16): Healthcare sequence RPC clinical authority matrix', () => {
  let db: Awaited<ReturnType<typeof createDatabaseFixture>>;
  let bizA: string;
  let bizB: string;
  const users: Record<string, string> = {};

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

    const ownerA = await makeUser('owner');
    const ownerB = await makeUser('other_owner');

    await db.client.query(
      "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'service_role', false)",
      [ownerA],
    );
    bizA = (
      await db.client.query(
        "select public.create_business_with_owner('WP17 Clinic A','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;
    await db.client.query(
      "update public.businesses set operating_models = ARRAY['HEALTHCARE']::text[], plan_tier = 'enterprise', plan_expires_at = '2099-01-01'::date where id = $1",
      [bizA],
    );

    await db.client.query(
      "select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'service_role', false)",
      [ownerB],
    );
    bizB = (
      await db.client.query(
        "select public.create_business_with_owner('WP17 Clinic B','HEALTHCARE',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') as id",
      )
    ).rows[0].id;

    for (const role of ['admin', 'accountant', 'auditor', 'viewer'] as const) {
      const uid = await makeUser(role);
      await db.client.query(
        'insert into public.business_users(business_id, user_id, role, clinical_role, is_active) values($1, $2, $3, null, true)',
        [bizA, uid, role],
      );
    }

    const clinicalDefs: Array<[string, string]> = [
      ['medical_director', 'viewer'],
      ['clinician', 'viewer'],
      ['nurse', 'viewer'],
      ['lab_tech', 'viewer'],
      ['radiologist', 'viewer'],
      ['pharmacist', 'viewer'],
      ['reception', 'cashier'],
      ['billing_clerk', 'cashier'],
    ];
    for (const [clinicalRole, baseRole] of clinicalDefs) {
      const uid = await makeUser(clinicalRole);
      await db.client.query(
        'insert into public.business_users(business_id, user_id, role, clinical_role, is_active) values($1, $2, $3, $4, true)',
        [bizA, uid, baseRole, clinicalRole],
      );
    }
  });

  afterAll(async () => {
    await db?.cleanup();
  });

  async function callSeqRpc(fnName: string, actorKey: string): Promise<'ALLOW' | 'DENY'> {
    if (actorKey === 'anon') {
      try {
        await db.asRole('anon', null, `select public.${fnName}($1) as v`, [bizA]);
        return 'ALLOW';
      } catch {
        return 'DENY';
      }
    }
    try {
      const r = await db.asRole('authenticated', users[actorKey], `select public.${fnName}($1) as v`, [bizA]);
      expect(r.rows[0].v).toBeTruthy();
      return 'ALLOW';
    } catch {
      return 'DENY';
    }
  }

  it('next_specimen_barcode enforces lab_station_write (allows lab_tech/clinician/medical_director/owner/admin; denies viewer/auditor/accountant)', async () => {
    for (const allowed of ['owner', 'admin', 'medical_director', 'lab_tech', 'clinician']) {
      expect(await callSeqRpc('next_specimen_barcode', allowed), `expected ALLOW for ${allowed}`).toBe('ALLOW');
    }
    for (const denied of ['viewer', 'auditor', 'accountant', 'billing_clerk', 'nurse', 'reception', 'other_owner', 'anon']) {
      expect(await callSeqRpc('next_specimen_barcode', denied), `expected DENY for ${denied}`).toBe('DENY');
    }
  });

  it('next_claim_number enforces billing_station_write (allows billing_clerk/medical_director/owner/admin; denies viewer/auditor/accountant)', async () => {
    for (const allowed of ['owner', 'admin', 'medical_director', 'billing_clerk']) {
      expect(await callSeqRpc('next_claim_number', allowed), `expected ALLOW for ${allowed}`).toBe('ALLOW');
    }
    for (const denied of ['viewer', 'auditor', 'accountant', 'lab_tech', 'nurse', 'reception', 'other_owner', 'anon']) {
      expect(await callSeqRpc('next_claim_number', denied), `expected DENY for ${denied}`).toBe('DENY');
    }
  });

  it('next_admission_number enforces triage_write (allows nurse/clinician/medical_director/owner/admin; denies viewer/auditor/accountant)', async () => {
    for (const allowed of ['owner', 'admin', 'medical_director', 'nurse', 'clinician']) {
      expect(await callSeqRpc('next_admission_number', allowed), `expected ALLOW for ${allowed}`).toBe('ALLOW');
    }
    for (const denied of ['viewer', 'auditor', 'accountant', 'lab_tech', 'billing_clerk', 'reception', 'other_owner', 'anon']) {
      expect(await callSeqRpc('next_admission_number', denied), `expected DENY for ${denied}`).toBe('DENY');
    }
  });

  it('retains only the 13-argument create_construction_rfi overload after 20270123000000 cleanup (WP-18)', async () => {
    const r = await db.client.query(
      "select pronargs from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_construction_rfi' order by pronargs",
    );
    expect(r.rows.map((row: { pronargs: number }) => Number(row.pronargs))).toEqual([13]);
  });
});
