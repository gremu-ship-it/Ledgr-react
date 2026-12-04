/**
 * Round-3 directive item 1 (DEF-10a) — live-PG enforcement classification for
 * the prescription allergy/interaction safety override (WP-07, P0).
 *
 * Scope note (honest boundary): `saveVisitPrescription` persists through the
 * supabase-js client (PostgREST over HTTP). The release harness deliberately
 * disables the network (`tests/release/setup.ts` stubs fetch to throw), so the
 * end-to-end service write is NOT executable here — and a shim standing in for
 * PostgREST would be prohibited (shim-only = NOT VERIFIED). What IS executable
 * and what this spec proves, all against production code and the real fixture
 * engine (embedded PostgreSQL 17.10):
 *
 *  1. CLIENT GUARD LOGIC — `assertPrescriptionSafetyConfirmed`
 *     (src/services/healthcareService.ts:575, exported, pure): the exact guard
 *     `saveVisitPrescription` invokes before any write (:1427). Exercised with
 *     the real allergy cross-reactivity catalogue and the real interaction
 *     rules (warfarin + ibuprofen = major).
 *
 *  2. SERVER-SIDE ENFORCEMENT — the round-3 question. A clinician-role claim
 *     (RLS-permitted to write clinical tables) bypasses the UI entirely and
 *     writes an allergy-conflicting prescription with a raw SQL INSERT.
 *     Observed: SQLSTATE 00000, row persists. **DEF-10a's override is
 *     therefore client-side only** — corroborated by schema-fact queries
 *     (no allergy/override/acknowledged columns on prescriptions or
 *     prescription_items; no safety-related trigger) and by the repo-wide grep
 *     of supabase/migrations/* for allergy|safety_override|override_reason|
 *     safetyConfirmed → 0 matches (2026-12-04).
 *
 *     These assertions pin the CURRENT behaviour: if a future migration adds a
 *     server-side safety guard, tests 5–7 go RED and the defect register must
 *     be updated in the same change.
 *
 * Denial assertions follow the standing rule: SQLSTATE + absence of writes
 * (the client-guard denials throw in TypeScript; their database-side proof is
 * the zero-row assertion on `prescriptions`).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM harness helper
import { createDatabaseFixture } from './database.mjs';
// Production guard code, imported unmodified (no shim, no mock).
import { assertPrescriptionSafetyConfirmed } from '../../src/services/healthcareService';

type Db = Awaited<ReturnType<typeof createDatabaseFixture>>;

const OWNER = randomUUID();
const CLINICIAN = randomUUID();
const PATIENT = randomUUID();

let db: Db;
let q: Db['client'];
let business = '';
let visitSeq = 0;

const su = async () => {
  await q.query(
    "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','service_role',false)",
    [OWNER],
  );
};
const asClinician = async () => {
  await q.query(
    "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role','authenticated',false)",
    [CLINICIAN],
  );
};
const sqlStateOf = (err: unknown): string =>
  (err as { code?: string }).code ??
  ((err as Error).message.match(/\b([0-9A-Z]{5})\b/)?.[1] ?? 'UNKNOWN');

/** Seed a fresh visit for the allergic patient; returns its id. */
const newVisit = async (): Promise<string> => {
  const visitId = randomUUID();
  visitSeq += 1;
  await q.query(
    `insert into public.patient_visits(id,business_id,patient_id,visit_number,visit_type,stage,visit_date)
     values($1,$2,$3,$4,'outpatient','registered',current_date)`,
    [visitId, business, PATIENT, `DEF10A-V-${visitSeq}`],
  );
  return visitId;
};

beforeAll(async () => {
  db = await createDatabaseFixture();
  q = db.client;
  await su();
  for (const [id, email, name] of [
    [OWNER, 'def10a-owner@kwacha.mw', 'DEF-10A Owner'],
    [CLINICIAN, 'def10a-clinician@kwacha.mw', 'DEF-10A Clinician'],
  ] as const) {
    await q.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)', [
      id, email, JSON.stringify({ full_name: name }),
    ]);
    await q.query('insert into public.user_profiles(id,full_name) values($1,$2) on conflict(id) do nothing', [id, name]);
  }
  await q.query(
    "select public.create_business_with_owner($1,'R13',null,null,null,false,'MWK','07-01','UTC',null,null,'Malawi',null,null,null,'INV','EXP','PAY') id",
    ['DEF-10A Clinic Ltd'],
  ).then((r) => { business = String(r.rows[0].id); });
  await su();
  // create_business_with_owner already inserted the OWNER membership row.
  // Mirrors healthcare-rbac-rls.test.ts seeding for an assigned clinical role:
  // base 'viewer' + clinical_role 'clinician' retains clinical station access.
  await q.query(
    "insert into public.business_users(business_id,user_id,role,clinical_role,is_active) values($1,$2,'viewer','clinician',true)",
    [business, CLINICIAN],
  );
  // Documented penicillin allergy — same ALLERGY_CLASSES group as amoxicillin
  // (healthcareService.ts:418), so the conflict is guaranteed, not heuristic.
  await q.query(
    `insert into public.patients(id,business_id,mrn,first_name,last_name,date_of_birth,gender,allergies)
     values($1,$2,'DEF10A-0001','Test','Patient',date '1990-01-01','female',ARRAY['Penicillin'])`,
    [PATIENT, business],
  );
}, 600000);

afterAll(async () => { if (db) await db.cleanup(); });

describe('DEF-10a — prescription safety override: client guard + server-side classification (live PG)', () => {
  it('guard: unacknowledged allergy conflict (penicillin × amoxicillin) throws', () => {
    expect(() =>
      assertPrescriptionSafetyConfirmed(['Amoxicillin'], { patientAllergies: ['Penicillin'] }),
    ).toThrow(/Allergy conflict detected/i);
  });

  it('guard: unacknowledged major interaction (warfarin × ibuprofen) throws', () => {
    expect(() =>
      assertPrescriptionSafetyConfirmed(['Warfarin', 'Ibuprofen'], {}),
    ).toThrow(/Drug interaction conflict detected/i);
  });

  it('guard: acknowledged allergy warning WITHOUT a reason still throws — the justification is mandatory (DEF-10a core fix)', () => {
    expect(() =>
      assertPrescriptionSafetyConfirmed(['Amoxicillin'], {
        patientAllergies: ['Penicillin'],
        allergyConfirmed: true,
      }),
    ).toThrow(/override justification is required/i);
  });

  it('guard: acknowledged + ≥3-char reason produces the [Safety Override Confirmed] summary; empty reason throws first', () => {
    const base = { patientAllergies: ['Penicillin'], allergyConfirmed: true };
    expect(() => assertPrescriptionSafetyConfirmed(['Amoxicillin'], { ...base, overrideReason: '  ' })).toThrow(
      /override justification is required/i,
    );
    const out = assertPrescriptionSafetyConfirmed(['Amoxicillin'], {
      ...base,
      overrideReason: 'Documented alternative unavailable; dermatology advised',
    });
    expect(out.overrideSummary).toContain('[Safety Override Confirmed]');
    expect(out.overrideSummary).toMatch(/penicillin/i); // allergen is normalised to lowercase in the flag
    expect(out.overrideSummary).toContain('Reason:');

    // Interaction-only path: confirmation + reason yields an Interaction flag.
    const interaction = assertPrescriptionSafetyConfirmed(['Warfarin', 'Ibuprofen'], {
      interactionConfirmed: true,
      overrideReason: 'Bleeding risk discussed and monitored',
    });
    expect(interaction.overrideSummary).toContain('[Safety Override Confirmed]');
    expect(interaction.overrideSummary).toContain('Interaction:');
  });

  it('guard: no allergy, no interaction → no warnings, no summary (clean prescription untouched)', () => {
    const out = assertPrescriptionSafetyConfirmed(['Paracetamol'], { patientAllergies: ['Penicillin'] });
    expect(out.allergyWarnings).toHaveLength(0);
    expect(out.interactionWarnings).toHaveLength(0);
    expect(out.overrideSummary).toBeNull();
  });

  it('SERVER-SIDE: clinician-role raw SQL INSERT of an allergy-conflicting prescription SUCCEEDS (00000) — no DB safety guard exists', async () => {
    // The round-3 answer as executable evidence. RLS tenant/role boundaries
    // still apply (clinician is entitled to write clinical tables), but the
    // database contains NO clinical safety rule: nothing blocks writing
    // amoxicillin to a documented penicillin-allergic patient outside the UI.
    // If this ever starts failing with a SQLSTATE, a server-side guard was
    // added — update the defect register in the same change.
    const visitId = await newVisit();
    await asClinician();
    const prescriptionId = randomUUID();
    let state = '00000';
    try {
      await q.query(
        `insert into public.prescriptions(id,business_id,visit_id,patient_id,doctor_id,status)
         values($1,$2,$3,$4,$5,'pending')`,
        [prescriptionId, business, visitId, PATIENT, CLINICIAN],
      );
      await q.query(
        `insert into public.prescription_items(prescription_id,medication_name,dosage,frequency,duration_days,quantity,unit_price)
         values($1,'Amoxicillin','500mg','TDS',5,10,250)`,
        [prescriptionId],
      );
    } catch (err) {
      state = sqlStateOf(err);
    }
    expect(state).toBe('00000');
    await su();
    const rows = (await q.query('select status, notes from public.prescriptions where id=$1', [prescriptionId])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('pending');
    expect(rows[0].notes).toBeNull(); // no audit trail — the override note is written client-side only
    const items = (await q.query(
      'select count(*)::int n from public.prescription_items where prescription_id=$1',
      [prescriptionId],
    )).rows[0].n as number;
    expect(items).toBe(1);
  });

  it('schema facts: no allergy/override/acknowledgement/safety column exists on prescriptions or prescription_items', async () => {
    await su();
    const cols = (await q.query(
      `select table_name, column_name from information_schema.columns
        where table_schema='public'
          and table_name in ('prescriptions','prescription_items')
          and (column_name ilike '%allerg%' or column_name ilike '%override%'
               or column_name ilike '%acknowledg%' or column_name ilike '%safety%'
               or column_name ilike '%consent%' or column_name ilike '%interaction%')`,
    )).rows;
    expect(cols).toHaveLength(0);
  });

  it('schema facts: no safety-related trigger on prescriptions or prescription_items', async () => {
    await su();
    const triggers = (await q.query(
      `select tgrelid::regclass::text as tbl, pg_get_triggerdef(t.oid) as def
         from pg_trigger t
        where tgrelid in ('public.prescriptions'::regclass, 'public.prescription_items'::regclass)
          and not tgisinternal`,
    )).rows as Array<{ tbl: string; def: string }>;
    const safetyTriggers = triggers.filter((t) => /allerg|safety|override|acknowledg|interaction/i.test(t.def));
    expect(safetyTriggers).toHaveLength(0);
  });
});